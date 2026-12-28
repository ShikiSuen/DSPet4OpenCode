//! `dspet-core` sidecar.
//!
//! Usage:
//!   dspet-core serve --data-dir <dir> [--catalog <file>]
//!   dspet-core demo [--locale zh-Hant] [--width 1400] [--height 900]
//!   dspet-core --version

use std::io::{self, BufRead, BufWriter, Write};
use std::path::PathBuf;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use serde_json::json;

use dspet_core::catalog::Catalog;
use dspet_core::config::Config;
use dspet_core::engine::{unix_ms, Engine};
use dspet_core::protocol::{Command, Outgoing, WindowSize};
use dspet_core::store::Store;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        None | Some("serve") => {
            let code = match run_serve(&args[args.first().map(|_| 1).unwrap_or(0)..]) {
                Ok(()) => 0,
                Err(err) => {
                    eprintln!("dspet-core: {err}");
                    1
                }
            };
            std::process::exit(code);
        }
        Some("demo") => {
            let code = match run_demo(&args[1..]) {
                Ok(()) => 0,
                Err(err) => {
                    eprintln!("dspet-core: {err}");
                    1
                }
            };
            std::process::exit(code);
        }
        Some("--version" | "-V" | "version") => {
            println!("dspet-core {}", Engine::version());
        }
        Some("--help" | "-h" | "help") => print_help(),
        Some(other) => {
            eprintln!("dspet-core: unknown command {other:?}\n");
            print_help();
            std::process::exit(2);
        }
    }
}

fn print_help() {
    println!(
        "dspet-core {} – Rust engine for the DSPet OpenCode Desktop pet\n\n\
         USAGE:\n  \
           dspet-core serve --data-dir <dir> [--catalog <catalog.json>]\n  \
           dspet-core demo [--locale <locale>] [--width <n>] [--height <n>] [--seed <n>]\n  \
           dspet-core --version\n\n\
         `serve` speaks newline-delimited JSON on stdin/stdout (see docs/PROTOCOL.md).",
        Engine::version()
    );
}

fn arg_value<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|i| args.get(i + 1))
        .map(String::as_str)
}

fn load_catalog(args: &[String]) -> Result<Catalog, String> {
    match arg_value(args, "--catalog") {
        Some(path) => {
            let json = std::fs::read_to_string(path).map_err(|e| format!("read {path}: {e}"))?;
            Catalog::from_json(&json).map_err(|e| format!("parse {path}: {e}"))
        }
        None => Ok(Catalog::embedded().clone()),
    }
}

fn default_data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("DSPET_DATA_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join(".local").join("share").join("dspet")
}

fn run_serve(args: &[String]) -> Result<(), String> {
    let catalog = load_catalog(args)?;
    let data_dir = arg_value(args, "--data-dir")
        .map(PathBuf::from)
        .unwrap_or_else(default_data_dir);
    let store = Store::new(data_dir.clone());
    let seed = unix_ms() ^ (std::process::id() as u64).rotate_left(17);
    let mut engine = Engine::open(catalog, store, None, seed);
    eprintln!(
        "dspet-core {} serving data={}",
        Engine::version(),
        data_dir.display()
    );

    // Reader thread: forwards stdin lines (and EOF) to the simulation loop.
    let (tx, rx) = mpsc::channel::<Option<String>>();
    thread::Builder::new()
        .name("dspet-stdin".to_owned())
        .spawn(move || {
            let stdin = io::stdin();
            let mut locked = stdin.lock();
            let mut buf = String::new();
            loop {
                buf.clear();
                match locked.read_line(&mut buf) {
                    Ok(0) => {
                        let _ = tx.send(None);
                        break;
                    }
                    Ok(_) => {
                        let line = buf.trim_end_matches(['\r', '\n']).to_owned();
                        if !line.is_empty() && tx.send(Some(line)).is_err() {
                            break;
                        }
                    }
                    Err(err) => {
                        eprintln!("dspet-core: stdin read error: {err}");
                        let _ = tx.send(None);
                        break;
                    }
                }
            }
        })
        .map_err(|e| format!("spawn stdin reader: {e}"))?;

    let stdout = io::stdout();
    let mut out = BufWriter::new(stdout.lock());
    let mut alive = true;

    while alive {
        let now = unix_ms();
        let wait_ms = match engine.next_deadline() {
            Some(deadline) => deadline.saturating_sub(now).clamp(1, 1_000),
            None => 1_000,
        };
        match rx.recv_timeout(Duration::from_millis(wait_ms)) {
            Ok(Some(line)) => match serde_json::from_str::<Command>(&line) {
                Ok(cmd) => {
                    let t = unix_ms();
                    let _ = engine.handle_command(cmd, t);
                    let t2 = unix_ms();
                    engine.tick(t2);
                }
                Err(err) => {
                    emit(
                        &mut out,
                        &[Outgoing::Error {
                            message: format!("bad command: {err}"),
                        }],
                    )?;
                }
            },
            Ok(None) => break, // stdin closed: the host half is gone.
            Err(mpsc::RecvTimeoutError::Timeout) => {
                engine.tick(unix_ms());
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        let outgoing = engine.take_outgoing();
        if !outgoing.is_empty() {
            emit(&mut out, &outgoing)?;
        }
        if engine.shutdown_requested() {
            alive = false;
        }
    }
    Ok(())
}

fn emit(out: &mut BufWriter<io::StdoutLock<'_>>, messages: &[Outgoing]) -> Result<(), String> {
    for message in messages {
        let line = serde_json::to_string(message).map_err(|e| format!("encode outgoing: {e}"))?;
        writeln!(out, "{line}").map_err(|e| format!("write stdout: {e}"))?;
    }
    out.flush().map_err(|e| format!("flush stdout: {e}"))?;
    Ok(())
}

fn run_demo(args: &[String]) -> Result<(), String> {
    let catalog = load_catalog(args)?;
    let locale = arg_value(args, "--locale").unwrap_or("en").to_owned();
    let width = arg_value(args, "--width")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(1400.0);
    let height = arg_value(args, "--height")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(900.0);
    let seed = arg_value(args, "--seed")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(42);
    let now = unix_ms();
    let mut engine = Engine::new_headless(catalog, Config::default(), seed, now);
    let _ = engine.handle_command(
        Command::Hello {
            now: Some(now),
            locale: Some(locale),
            hour: Some(12),
            tz_offset_min: Some(0),
            window: Some(WindowSize {
                width,
                height,
                scale: Some(1.0),
            }),
            reduced_motion: Some(false),
            platform: None,
            options: None,
        },
        now,
    );
    engine.tick(now);
    let snapshot = engine.snapshot();
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "type": "snapshot",
            "snapshot": snapshot,
        }))
        .map_err(|e| e.to_string())?
    );
    Ok(())
}
