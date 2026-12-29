//! End-to-end check of the `dspet-core serve` JSON-lines protocol.

use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

use serde_json::{json, Value};

#[test]
fn serve_handshakes_and_answers_pointer_commands() {
    let dir = std::env::temp_dir().join(format!(
        "dspet-cli-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_dspet-core"))
        .args(["serve", "--data-dir", dir.to_str().unwrap()])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn dspet-core");
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut lines = BufReader::new(stdout).lines();

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    let hello = json!({
        "type": "hello",
        "now": now,
        "locale": "en",
        "hour": 12,
        "tzOffsetMin": 0,
        "window": { "width": 1200, "height": 800, "scale": 1 },
        "reducedMotion": false,
        "options": { "clickReactions": true }
    });
    writeln!(stdin, "{hello}").unwrap();
    stdin.flush().unwrap();

    let mut saw_ready = false;
    let mut saw_snapshot = false;
    for _ in 0..6 {
        if saw_ready && saw_snapshot {
            break;
        }
        let line = lines.next().expect("engine output").unwrap();
        let value: Value = serde_json::from_str(&line).expect("valid JSON line");
        match value["type"].as_str() {
            Some("ready") => {
                saw_ready = true;
                assert_eq!(value["version"], "0.1.0");
                assert_eq!(value["catalog"]["preset"], "whale-maid");
                assert!(value["catalog"]["count"].as_u64().unwrap() >= 110);
            }
            Some("snapshot") => {
                saw_snapshot = true;
                assert_eq!(value["snapshot"]["pets"][0]["id"], "main");
                assert_eq!(value["snapshot"]["pets"][0]["behavior"], "acting");
                assert_eq!(value["snapshot"]["config"]["name"], "小鯨");
            }
            _ => {}
        }
    }
    assert!(
        saw_ready && saw_snapshot,
        "expected ready and snapshot after hello"
    );

    let click = json!({
        "type": "pointer",
        "petId": "main",
        "event": { "phase": "click" }
    });
    writeln!(stdin, "{click}").unwrap();
    stdin.flush().unwrap();

    let mut clicked = false;
    for _ in 0..8 {
        let line = lines.next().expect("engine output after click").unwrap();
        let value: Value = serde_json::from_str(&line).expect("valid JSON line");
        if value["type"] == "snapshot" && value["snapshot"]["stats"]["clicks"] == 1 {
            clicked = true;
            let bubble = &value["snapshot"]["pets"][0]["bubble"];
            assert!(bubble["text"].as_str().is_some_and(|s| !s.is_empty()));
            break;
        }
    }
    assert!(clicked, "click produced a snapshot with clicks = 1");

    writeln!(stdin, "{{\"type\":\"shutdown\"}}").unwrap();
    stdin.flush().unwrap();
    drop(stdin);
    let status = child.wait().expect("engine exits");
    assert!(status.success());
    let _ = std::fs::remove_dir_all(&dir);
}
