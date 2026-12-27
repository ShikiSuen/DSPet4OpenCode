// Manages the `dspet-core` Rust sidecar process and its JSON-lines protocol.

/**
 * @param {object} deps
 * @param {any} deps.Process
 * @param {any} deps.Console
 * @param {string} deps.dataDir
 * @param {string} deps.platform
 * @param {string | undefined} deps.binaryOption
 * @param {() => any} deps.buildHello
 * @param {(message: any) => void} deps.onMessage
 * @param {(status: string, detail: string) => void} deps.onStatus
 */
function createSidecar(deps) {
    const { Process, Console, dataDir, platform, binaryOption, buildHello, onMessage, onStatus } = deps;
    const exe = platform === "windows" ? "dspet-core.exe" : "dspet-core";
    /** @type {string[]} */
    const candidates = [];
    const add = (value) => {
        if (typeof value === "string" && value.trim() !== "" && !candidates.includes(value)) {
            candidates.push(value.trim());
        }
    };
    add(binaryOption);
    if (dataDir) add(dataDir.replace(/[\\/]+$/, "") + "/bin/" + exe);
    add(exe);

    let disposed = false;
    let ready = false;
    let status = "starting";
    let lastError = "";
    let restarts = 0;
    let current = null;
    let retryTimer = null;
    let buffer = "";
    let stderrTail = "";

    function setStatus(next, detail) {
        status = next;
        if (detail !== undefined) lastError = detail;
        try {
            onStatus(status, lastError);
        } catch (err) {
            Console.Warn("DSPet status callback failed", String(err));
        }
    }

    function handleLine(line) {
        const trimmed = line.trim();
        if (!trimmed) return;
        let message;
        try {
            message = JSON.parse(trimmed);
        } catch (err) {
            Console.Warn("DSPet engine wrote invalid JSON:", trimmed.slice(0, 200));
            return;
        }
        if (current && message && message.type === "ready" && !current.ready) {
            current.ready = true;
            ready = true;
            restarts = 0;
            setStatus("online", "");
            try {
                onMessage(message);
            } catch (err) {
                Console.Error("DSPet ready handler failed", String(err));
            }
            return;
        }
        if (!current || !current.ready) return;
        try {
            onMessage(message);
        } catch (err) {
            Console.Error("DSPet message handler failed", String(err));
        }
    }

    function onStdout(chunk) {
        buffer += chunk;
        if (buffer.length > 16 * 1024 * 1024) {
            Console.Warn("DSPet engine output buffer overflow; resetting");
            buffer = "";
            return;
        }
        let index = buffer.indexOf("\n");
        while (index >= 0) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            handleLine(line);
            index = buffer.indexOf("\n");
        }
    }

    function scheduleRestart() {
        if (disposed) return;
        restarts += 1;
        if (restarts > 3) {
            setStatus("offline", "engine crashed repeatedly");
            return;
        }
        setStatus("restarting");
        if (retryTimer) task.cancel(retryTimer);
        retryTimer = task.delay(1.2 * restarts, () => {
            retryTimer = null;
            if (!disposed && !current) boot(0);
        });
    }

    function boot(index) {
        if (disposed) return;
        if (index >= candidates.length) {
            const hint = stderrTail.trim();
            setStatus("missing", hint || lastError || "dspet-core binary not found");
            return;
        }
        const program = candidates[index];
        buffer = "";
        stderrTail = "";
        let proc;
        let hello;
        try {
            hello = JSON.stringify(buildHello()) + "\n";
            proc = Process.Spawn({
                program,
                args: ["serve", "--data-dir", dataDir],
                stdin: hello,
                keepStdin: true,
            });
        } catch (err) {
            lastError = String((err && err.message) || err);
            boot(index + 1);
            return;
        }
        const session = { proc, program, ready: false, stopping: false, index };
        current = session;
        ready = false;
        setStatus(index === 0 ? "starting" : "starting");

        proc.Output.Connect((stream, chunk) => {
            if (current !== session) return;
            const text = String(chunk);
            if (stream === "stderr") {
                stderrTail = (stderrTail + text).slice(-2000);
                Console.Warn("DSPet engine:", text.trim());
                return;
            }
            onStdout(text);
        });

        proc.Exited.Connect((exit) => {
            if (current !== session) return;
            current = null;
            const wasReady = session.ready;
            ready = false;
            buffer = "";
            if (disposed || session.stopping) return;
            const why = (exit && (exit.error || (exit.code !== undefined ? "exit code " + exit.code : ""))) || "process ended";
            if (!wasReady) {
                const tail = stderrTail.trim();
                lastError = tail ? tail : why;
                Console.Warn("DSPet engine candidate failed:", program, lastError);
                boot(index + 1);
                return;
            }
            Console.Warn("DSPet engine exited:", why);
            setStatus("offline", why);
            scheduleRestart();
        });

        // The initial Hello travels through ProcessSpec.stdin so the host writes it
        // once the child's stdin pipe is actually open. Later commands use Write.
    }

    return {
        start() {
            boot(0);
        },
        stop() {
            disposed = true;
            if (retryTimer) {
                task.cancel(retryTimer);
                retryTimer = null;
            }
            const session = current;
            current = null;
            ready = false;
            if (session) {
                session.stopping = true;
                try {
                    session.proc.Write(JSON.stringify({ type: "shutdown" }) + "\n");
                } catch {}
                try {
                    session.proc.Kill();
                } catch {}
            }
        },
        retry() {
            if (disposed) return;
            if (retryTimer) {
                task.cancel(retryTimer);
                retryTimer = null;
            }
            restarts = 0;
            const session = current;
            if (session) {
                current = null;
                session.stopping = true;
                try {
                    session.proc.Kill();
                } catch {}
            }
            ready = false;
            setStatus("starting", "");
            boot(0);
        },
        send(command) {
            const session = current;
            if (!session || !session.ready) return false;
            try {
                return session.proc.Write(JSON.stringify(command) + "\n");
            } catch (err) {
                Console.Warn("DSPet command write failed:", String(err));
                return false;
            }
        },
        isReady() {
            return ready;
        },
        status() {
            return status;
        },
        detail() {
            return lastError;
        },
        program() {
            return current ? current.program : "";
        },
        candidates() {
            return candidates.slice();
        },
    };
}

module.exports = { createSidecar };
