// Talks to the active OpenCode server for pet chat and AI whispers.
// Every request uses a temporary, hidden session which is deleted afterwards,
// so the pet never leaks sessions or accumulates unbounded model context.

function createAi(deps) {
    const { Server, Sessions, Composer, Console } = deps;
    const hiddenSessions = new Set();

    function activeDirectory() {
        try {
            const routed = Sessions.Routed();
            if (routed && typeof routed.directory === "string" && routed.directory !== "") return routed.directory;
        } catch {}
        try {
            const dir = Composer.Directory();
            if (typeof dir === "string") return dir;
        } catch {}
        return "";
    }

    function hideSession(id) {
        hiddenSessions.add(id);
        try {
            Sessions.SetOwner(id, { badge: "Pet", hideFromList: true });
        } catch {}
    }

    function forgetHiddenSession(id) {
        hiddenSessions.delete(id);
    }

    function requestOptions(directory, timeout) {
        const opts = {};
        if (directory) opts.directory = directory;
        if (timeout) opts.timeout = timeout;
        return opts;
    }

    async function createSession(directory) {
        const body = { title: "DSPet chat" };
        if (directory) body.location = { directory };
        const res = await Server.RequestAsync("POST", "/api/session", body, requestOptions(directory, 30));
        if (!res.ok) throw new Error(res.error || "Could not create a pet chat session (HTTP " + res.status + ")");
        const root = res.json && typeof res.json === "object" ? res.json : {};
        const data = root.data && typeof root.data === "object" ? root.data : root;
        const id = data.id;
        if (typeof id !== "string" || id === "") throw new Error("The server created a session without an id");
        hideSession(id);
        return id;
    }

    async function deleteSession(id, directory) {
        try {
            await Server.RequestAsync("DELETE", "/api/session/" + encodeURIComponent(id), undefined, requestOptions(directory, 15));
        } catch {}
    }

    function partText(value) {
        if (!value) return "";
        if (typeof value === "string") return value;
        if (Array.isArray(value)) {
            return value
                .map((part) => {
                    if (!part || typeof part !== "object") return "";
                    if (typeof part.text === "string" && (part.type === "text" || part.type === "output_text" || part.type === undefined)) return part.text;
                    if (part.type === "text" && part.text && typeof part.text.value === "string") return part.text.value;
                    return "";
                })
                .filter(Boolean)
                .join("\n");
        }
        if (typeof value.text === "string") return value.text;
        if (value.text && typeof value.text.value === "string") return value.text.value;
        return "";
    }

    function messageRole(item) {
        if (!item || typeof item !== "object") return "";
        if (typeof item.role === "string") return item.role;
        if (item.info && typeof item.info.role === "string") return item.info.role;
        if (item.type === "assistant" || item.type === "user" || item.type === "system") return item.type;
        return "";
    }

    function messageText(item) {
        if (!item || typeof item !== "object") return "";
        if (item.type === "assistant") {
            const fromContent = partText(item.content);
            if (fromContent) return fromContent;
        }
        if (Array.isArray(item.parts)) {
            const fromParts = partText(item.parts);
            if (fromParts) return fromParts;
        }
        if (typeof item.text === "string") return item.text;
        if (item.content !== undefined) {
            const fromContent = partText(item.content);
            if (fromContent) return fromContent;
        }
        return "";
    }

    function listMessageItems(json) {
        if (!json) return [];
        if (Array.isArray(json)) return json;
        if (Array.isArray(json.data)) return json.data;
        if (Array.isArray(json.messages)) return json.messages;
        if (json.data && Array.isArray(json.data.messages)) return json.data.messages;
        return [];
    }

    // Prefer assistant text after the last user message (this turn); fall back
    // to the newest assistant text in the list.
    function extractReply(json, sentText) {
        const items = listMessageItems(json);
        if (items.length === 0) return "";
        let lastUser = -1;
        for (let i = items.length - 1; i >= 0; i--) {
            if (messageRole(items[i]) === "user") {
                lastUser = i;
                break;
            }
        }
        let collected = [];
        if (lastUser >= 0) {
            for (let i = lastUser + 1; i < items.length; i++) {
                if (messageRole(items[i]) === "assistant") {
                    const text = messageText(items[i]).trim();
                    if (text) collected.push(text);
                }
            }
        }
        if (collected.length > 0) return collected.join("\n").trim();
        for (let i = items.length - 1; i >= 0; i--) {
            if (messageRole(items[i]) === "assistant") {
                const text = messageText(items[i]).trim();
                if (text) return text;
            }
        }
        // Some servers return the prompt echo only; if our text was found in the
        // last message itself and it is not the prompt, accept it.
        const last = items[items.length - 1];
        const lastText = messageText(last).trim();
        if (lastText && lastText !== (sentText || "").trim()) return lastText;
        return "";
    }

    async function readMessages(id, directory) {
        const res = await Server.RequestAsync(
            "GET",
            "/api/session/" + encodeURIComponent(id) + "/message?order=asc&limit=100",
            undefined,
            requestOptions(directory, 30)
        );
        if (!res.ok) return { ok: false, error: res.error || "Could not read the reply (HTTP " + res.status + ")" };
        return { ok: true, json: res.json };
    }

    async function waitAndRead(id, directory, sentText) {
        let waited = false;
        try {
            const wait = await Server.RequestAsync(
                "POST",
                "/api/experimental/session/" + encodeURIComponent(id) + "/wait",
                {},
                requestOptions(directory, 180)
            );
            waited = wait.ok;
            if (!wait.ok && wait.status !== 404 && wait.status !== 405 && wait.status !== 501) {
                if (wait.status === 0) return { ok: false, error: wait.error || "The server did not answer" };
            }
        } catch (err) {
            waited = false;
        }
        if (waited) {
            const got = await readMessages(id, directory);
            if (!got.ok) return got;
            let reply = extractReply(got.json, sentText);
            if (!reply) {
                // Some servers resolve wait slightly before the transcript lands.
                await task.wait(0.35);
                const again = await readMessages(id, directory);
                if (again.ok) reply = extractReply(again.json, sentText);
            }
            if (!reply) return { ok: false, error: "The model returned no text" };
            return { ok: true, text: reply };
        }
        // Fallback for servers without the experimental wait route: poll.
        const deadline = Date.now() + 150_000;
        let lastError = "";
        while (Date.now() < deadline) {
            await task.wait(1.0);
            const got = await readMessages(id, directory);
            if (!got.ok) {
                lastError = got.error || "";
                continue;
            }
            const reply = extractReply(got.json, sentText);
            if (reply) return { ok: true, text: reply };
        }
        return { ok: false, error: lastError || "The model took too long to answer" };
    }

    function buildPrompt(request) {
        const system = typeof request.system === "string" ? request.system.trim() : "";
        const prompt = typeof request.prompt === "string" ? request.prompt.trim() : "";
        if (request.kind === "whisper") {
            return (system ? system + "\n\n" : "") + prompt;
        }
        const history = Array.isArray(request.messages) ? request.messages : [];
        const lines = [];
        for (const msg of history) {
            if (!msg || typeof msg.content !== "string") continue;
            const role = msg.role === "assistant" ? "Pet" : "User";
            lines.push(role + ": " + msg.content);
        }
        let text = "";
        if (system) text += system + "\n\n";
        if (lines.length > 0) text += "Recent conversation:\n" + lines.join("\n") + "\n\n";
        text += "User: " + prompt;
        return text;
    }

    async function ask(request) {
        if (!Server.IsLive()) {
            return { id: request.id, ok: false, error: "OpenCode server is offline" };
        }
        const directory = activeDirectory();
        const text = buildPrompt(request);
        let id = "";
        try {
            id = await createSession(directory);
            const prompt = await Server.RequestAsync(
                "POST",
                "/api/session/" + encodeURIComponent(id) + "/prompt",
                { text },
                requestOptions(directory, 45)
            );
            if (!prompt.ok) {
                const detail = prompt.error || (prompt.text ? String(prompt.text).slice(0, 180) : "");
                return { id: request.id, ok: false, error: detail || "The server refused the prompt (HTTP " + prompt.status + ")" };
            }
            const result = await waitAndRead(id, directory, text);
            return { id: request.id, ok: !!result.ok, text: result.ok ? result.text : undefined, error: result.ok ? undefined : result.error };
        } catch (err) {
            return { id: request.id, ok: false, error: String((err && err.message) || err) };
        } finally {
            if (id) {
                await deleteSession(id, directory);
                forgetHiddenSession(id);
            }
            Console.Log("DSPet AI request", request.id, request.kind, "finished");
        }
    }

    return { ask, isHiddenSession: (id) => hiddenSessions.has(String(id || "")) };
}

module.exports = { createAi };
