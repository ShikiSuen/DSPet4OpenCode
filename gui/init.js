// DSPet — a whale-maid desktop pet addon for OpenCode Desktop.
// Window half: launches the Rust engine (`dspet-core`) and renders the pet,
// settings, dialogs, context menu and OpenCode activity integration.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const catalog = require("./data/catalog.json");
const { createSidecar } = require("./lib/sidecar");
const { createAi } = require("./lib/ai");
const { createOverlay } = require("./lib/overlay");
const { createSettings } = require("./lib/settings");
const { createDialogs } = require("./lib/dialogs");
const { createMenu } = require("./lib/menu");

const VERSION = "0.1.0";
const REASONING_PREFIX_CHARS = 100;
const TOOL_COMMAND_PREFIX_CHARS = 100;
const QUESTION_PREFIX_CHARS = 100;

module.exports = plugin.defineWindow((ctx) => {
    const I18n = ctx.GetService("I18n");
    const App = ctx.GetService("App");
    const System = ctx.GetService("System");
    const Process = ctx.GetService("Process");
    const Dialog = ctx.GetService("Dialog");
    const Menu = ctx.GetService("Menu");
    const Toast = ctx.GetService("Toast");
    const Layout = ctx.GetService("Layout");
    const Audio = ctx.GetService("Audio");
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Composer = ctx.GetService("Composer");
    const Console = ctx.GetService("Console");
    const Images = ctx.GetService("Images");
    const Video = ctx.GetService("Video");
    const Store = ctx.GetService("Store");
    const Windows = ctx.GetService("Windows");

    const changed = ctx.CreateSignal();
    const uiChanged = ctx.CreateSignal();
    const hoverChanged = ctx.CreateSignal();
    const menuChanged = ctx.CreateSignal();

    const t = (key, args) => I18n.T(key, args);
    const localeId = () => {
        try {
            return I18n.Locale().id || "en";
        } catch {
            return "en";
        }
    };
    const localeTag = () => {
        try {
            return I18n.Locale().tag || localeId();
        } catch {
            return "en";
        }
    };
    const dataDir = (() => {
        try {
            return App.PluginDataDir() || "";
        } catch {
            return "";
        }
    })();
    const platformId = safeCall(() => App.Platform, "");

    let state = null;
    let engineInfo = null;
    let hoveredPet = null;
    let lastSyncedName = null;
    let lastSyncedPersona = null;
    const sessionStates = new Map();
    let workSeq = 0;
    let sessionsPrimed = false;
    let lastSidecarStatus = "";
    let sidecar = null;
    let ai = null;
    let overlay = null;
    let settingsPage = null;
    let dialogs = null;
    let menu = null;
    let localized = [];
    const DESKTOP_WINDOW_ID = "desktop-pet";
    const desktopWindowSize = { width: 460, height: 620 };
    const thisWindowId = safeCall(() => System.RandomId(), "") || String(Date.now()) + ":" + Math.random();
    let desktopWindowRegistered = false;
    let desktopWindowOpen = false;
    let desktopPos = null;
    let desktopLocal = null;
    let desktopDragLocal0 = null;
    let desktopMovePending = null;
    let desktopMoveTimer = null;
    let desktopLeader = false;
    let leaderStore = null;
    let desktopSuspendedForShow = false;

    const env = {
        ctx,
        ui,
        I18n,
        App,
        System,
        Process,
        Dialog,
        Menu,
        Toast,
        Layout,
        Audio,
        Server,
        Sessions,
        Composer,
        Console,
        catalog,
        VERSION,
        APP_VERSION: VERSION,
        dataDir,
        changed,
        uiChanged,
        hoverChanged,
        menuChanged,
        editors: {
            name: ctx.CreateEditor(""),
            persona: ctx.CreateEditor(""),
            chatInput: ctx.CreateEditor(""),
            todoText: ctx.CreateEditor(""),
            noteTitle: ctx.CreateEditor(""),
            noteBody: ctx.CreateEditor(""),
            noteCategory: ctx.CreateEditor(""),
        },
        lastViewport: { width: 0, height: 0 },
        drag: null,
        suppressClickUntil: 0,
        t,
        localeId,
        hasMessage: (key) => {
            try {
                return I18n.Has(key);
            } catch {
                return false;
            }
        },
        getState: () => state,
        getHovered: () => hoveredPet,
        setHovered: (id) => {
            if (hoveredPet !== id) {
                hoveredPet = id;
                hoverChanged.Fire();
            }
        },
        send: (command) => send(command),
        action: (name, petId, value) => send({ type: "action", petId, action: name, value }),
        applyConfig: (patch) => applyConfig(patch),
        saveName: () => saveName(),
        savePersona: (value) => savePersona(value),
        openChat: () => openChat(),
        openTodos: () => openTodos(),
        openNotes: (noteId) => openNotes(noteId),
        openContextMenu: (petId, x, y) => {
            if (!menu) return;
            if (desktopWindowActive()) {
                menu.openDesktop(petId, x, y);
                return;
            }
            menu.open(petId, x, y);
        },
        desktopWindowMode: () => desktopWindowActive(),
        desktopPetLocal: () => (desktopLocal ? { x: desktopLocal.x, y: desktopLocal.y } : null),
        beginDesktopDrag: () => beginDesktopDrag(),
        queueDesktopWindowMove: (dx, dy) => queueDesktopWindowMove(dx, dy),
        finishDesktopDrag: (dx, dy) => finishDesktopDrag(dx, dy),
        renderDesktopMenu: (view, width, height) => (menu ? menu.renderDesktop(view, width, height) : null),
        runMenuAction: (petId, id) => handleMenuAction(petId, id),
        sidecarStatus: () => (sidecar ? sidecar.status() : "starting"),
        sidecarDetail: () => (sidecar ? sidecar.detail() : ""),
        sidecarProgram: () => (sidecar ? sidecar.program() : ""),
        sidecarCandidates: () => (sidecar ? sidecar.candidates() : []),
        engineVersion: () => (engineInfo && engineInfo.version ? engineInfo.version : "—"),
        image: (file) => {
            const id = Images.Load(file);
            const imgState = Images.State(id);
            return { id, status: (imgState && imgState.status) || "loading" };
        },
        platform: platformId,
        useVideo: () => useMovVideo(),
        videoRate: () => movPlaybackRate(),
        setVideoRate: (handle, rate) => {
            if (!Video || handle == null || typeof Video.SetRate !== "function") return;
            try {
                Video.SetRate(handle, rate);
            } catch {}
        },
        openVideo: (file) => {
            if (!Video) return null;
            try {
                const handle = Video.Open(file, { playing: true, muted: true, loop: true });
                if (handle != null && typeof Video.SetRate === "function") {
                    Video.SetRate(handle, movPlaybackRate());
                }
                return handle;
            } catch {
                return null;
            }
        },
        releaseVideo: (handle) => {
            if (!Video || handle == null) return;
            try {
                Video.Release(handle);
            } catch {}
        },
        videoStatus: (handle) => {
            if (!Video || handle == null) return "missing";
            try {
                const videoState = Video.State(handle);
                return (videoState && videoState.status) || "loading";
            } catch {
                return "failed";
            }
        },
    };

    function desktopSupported() {
        return !!(Windows && desktopWindowRegistered);
    }

    function desktopRequested() {
        return !desktopSuspendedForShow && !!(state && state.config && state.config.desktopPet && desktopSupported());
    }

    function desktopWindowActive() {
        return desktopRequested();
    }

    function logicalWorkRect(display) {
        const scale = display && typeof display.scale === "number" && display.scale > 0 ? display.scale : 1;
        return {
            x: display.workX / scale,
            y: display.workY / scale,
            w: display.workWidth / scale,
            h: display.workHeight / scale,
        };
    }

    function desktopHomeLocal(pet) {
        const w = pet ? pet.w : 0;
        const h = pet ? pet.h : 0;
        const homeX = pet ? clampNumber(pet.x, 0, Math.max(0, desktopWindowSize.width - w)) : 0;
        const homeY = pet ? clampNumber(pet.y, 0, Math.max(0, desktopWindowSize.height - h)) : 0;
        return { x: homeX, y: homeY };
    }

    // Keep the aux window itself inside the work area (macOS clamps windows at the screen
    // top/left), and let the pet slide inside the window near edges so it can still reach
    // every point of the work area.
    function desktopLayoutForPetScreen(screenX, screenY) {
        const pet = state && Array.isArray(state.pets) ? state.pets[0] : null;
        const W = desktopWindowSize.width;
        const H = desktopWindowSize.height;
        const petW = pet ? pet.w : 0;
        const petH = pet ? pet.h : 0;
        const maxLocalX = Math.max(0, W - petW);
        const maxLocalY = Math.max(0, H - petH);
        const home = desktopHomeLocal(pet);
        const display = primaryDisplay();
        const work = display ? logicalWorkRect(display) : { x: 0, y: 0, w: 0, h: 0 };
        const minScreenX = work.x;
        const maxScreenX = work.x + Math.max(0, work.w - petW);
        const minScreenY = work.y;
        const maxScreenY = work.y + Math.max(0, work.h - petH);
        const sx = clampNumber(screenX, minScreenX, Math.max(minScreenX, maxScreenX));
        const sy = clampNumber(screenY, minScreenY, Math.max(minScreenY, maxScreenY));
        const minWinX = work.x;
        const maxWinX = work.x + Math.max(0, work.w - W);
        const minWinY = work.y;
        const maxWinY = work.y + Math.max(0, work.h - H);
        const rawWinX = clampNumber(sx - home.x, minWinX, Math.max(minWinX, maxWinX));
        const rawWinY = clampNumber(sy - home.y, minWinY, Math.max(minWinY, maxWinY));
        const winX = Math.round(rawWinX);
        const winY = Math.round(rawWinY);
        const localX = clampNumber(sx - winX, 0, maxLocalX);
        const localY = clampNumber(sy - winY, 0, maxLocalY);
        return {
            pos: { x: winX, y: winY },
            local: { x: localX, y: localY },
        };
    }

    function cancelDesktopMoveTimer() {
        if (desktopMoveTimer) {
            try {
                task.cancel(desktopMoveTimer);
            } catch {}
            desktopMoveTimer = null;
        }
        desktopMovePending = null;
    }

    function resetDesktopDrag() {
        cancelDesktopMoveTimer();
        desktopDragLocal0 = null;
    }

    function beginDesktopDrag() {
        cancelDesktopMoveTimer();
        desktopDragLocal0 = desktopLocal ? { x: desktopLocal.x, y: desktopLocal.y } : null;
    }

    function applyDesktopDragMove(dx, dy) {
        if (!desktopWindowOpen || !Windows || !desktopPos || !desktopLocal) return false;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
        // Rune reports drag dx/dy in window points relative to the current auxiliary-window
        // origin. The pet's screen target is the current window origin plus the pet's local
        // position at drag start plus that residual; this stays exact even when the window
        // hits a screen edge and the pet has to slide inside the window instead.
        const anchor = desktopDragLocal0 || desktopLocal;
        const targetScreenX = desktopPos.x + anchor.x + dx;
        const targetScreenY = desktopPos.y + anchor.y + dy;
        const layout = desktopLayoutForPetScreen(targetScreenX, targetScreenY);
        const movedWindow = layout.pos.x !== desktopPos.x || layout.pos.y !== desktopPos.y;
        const movedLocal = layout.local.x !== desktopLocal.x || layout.local.y !== desktopLocal.y;
        if (movedWindow) {
            desktopPos = layout.pos;
            try {
                Windows.Open(DESKTOP_WINDOW_ID, { x: desktopPos.x, y: desktopPos.y });
            } catch (err) {
                Console.Warn("DSPet desktop window move failed:", String(err));
            }
        }
        if (movedLocal) {
            desktopLocal = layout.local;
            try {
                uiChanged.Fire();
            } catch {}
        }
        return true;
    }

    function queueDesktopWindowMove(dx, dy) {
        if (!desktopWindowOpen || !Windows || !desktopPos) return false;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
        desktopMovePending = { dx, dy };
        if (desktopMoveTimer) return true;
        // One window move per frame. Pointer events queued before the next parent poll all
        // share the same auxiliary-window origin; coalescing them keeps the residual dx/dy
        // model exact instead of applying each residual against a still-unmoved window.
        desktopMoveTimer = task.delay(0, () => {
            desktopMoveTimer = null;
            const pending = desktopMovePending;
            desktopMovePending = null;
            if (!pending || !desktopWindowOpen) return;
            applyDesktopDragMove(pending.dx, pending.dy);
        });
        return true;
    }

    function finishDesktopDrag(dx, dy) {
        // The Up event carries the pointer travel relative to the OS window as it stands at
        // release; the aux window may still be applying the last requested move, so applying
        // this residual again would overshoot. Flush only the latest Move residual, if any.
        const pending = desktopMovePending;
        cancelDesktopMoveTimer();
        if (!desktopWindowOpen || !Windows || !desktopPos || !desktopLocal) {
            desktopDragLocal0 = null;
            return false;
        }
        const ok = pending ? applyDesktopDragMove(pending.dx, pending.dy) : true;
        desktopDragLocal0 = null;
        return ok;
    }

    function clampNumber(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    function primaryDisplay() {
        if (!Windows || typeof Windows.Displays !== "function") return null;
        try {
            const displays = Windows.Displays() || [];
            return displays.find((d) => d && d.primary) || displays[0] || null;
        } catch {
            return null;
        }
    }

    function syncDesktopWindow() {
        if (!desktopSupported()) return;
        const shouldOpen = desktopRequested() && desktopLeader;
        if (shouldOpen && !desktopWindowOpen) {
            const display = primaryDisplay();
            const width = desktopWindowSize.width;
            const height = desktopWindowSize.height;
            const opts = { width, height, alwaysOnTop: true, clickThrough: false };
            if (!desktopPos && display) {
                // Rune reports display geometry in physical pixels while WindowOpenOptions
                // expects logical desktop points; convert with the display scale.
                const work = logicalWorkRect(display);
                opts.x = Math.round(work.x + work.w - width - 24);
                opts.y = Math.round(work.y + 24);
                desktopPos = { x: opts.x, y: opts.y };
            } else if (desktopPos) {
                opts.x = desktopPos.x;
                opts.y = desktopPos.y;
            }
            try {
                Windows.Open(DESKTOP_WINDOW_ID, opts);
                if (typeof opts.x === "number" && typeof opts.y === "number") {
                    desktopPos = { x: opts.x, y: opts.y };
                }
                desktopWindowOpen = true;
            } catch (err) {
                Console.Warn("DSPet desktop window open failed:", String(err));
            }
        } else if (!shouldOpen && desktopWindowOpen) {
            resetDesktopDrag();
            if (menu && typeof menu.closeDesktop === "function") menu.closeDesktop();
            try {
                Windows.Close(DESKTOP_WINDOW_ID);
            } catch {}
            desktopWindowOpen = false;
        }
    }

    function readDesktopLeader() {
        if (!leaderStore) return null;
        try {
            return leaderStore.Get();
        } catch {
            return null;
        }
    }

    function claimDesktopLeader() {
        if (!leaderStore) return;
        try {
            leaderStore.Set({ id: thisWindowId, ts: Date.now() });
        } catch {}
    }

    function applyDesktopLeader(id) {
        const next = id === thisWindowId;
        if (next !== desktopLeader) {
            desktopLeader = next;
            syncDesktopWindow();
        }
    }

    function initDesktopLeader() {
        if (!desktopSupported()) return;
        try {
            leaderStore = Store.Memory("desktopLeader", { id: "", ts: 0 });
            leaderStore.Changed.Connect((value) => {
                const id = value && typeof value.id === "string" ? value.id : "";
                if (id) {
                    applyDesktopLeader(id);
                    return;
                }
                // The previous leader disposed. Claim the freed slot so the desktop pet moves
                // to an open window without waiting for a timed poll.
                desktopLeader = true;
                claimDesktopLeader();
                syncDesktopWindow();
            });
            const current = readDesktopLeader();
            const id = current && typeof current.id === "string" ? current.id : "";
            if (!id || id === thisWindowId) {
                desktopLeader = true;
                claimDesktopLeader();
            } else {
                desktopLeader = false;
            }
        } catch (err) {
            leaderStore = null;
            desktopLeader = true;
        }
        syncDesktopWindow();
    }

    function useMovVideo() {
        if (platformId !== "macos") return false;
        const cfg = state && state.config;
        return !(cfg && cfg.macosWebp === true);
    }

    function movPlaybackRate() {
        const cfg = state && state.config;
        return cfg && cfg.macosMov2x === false ? 1 : 2;
    }

    function send(command) {
        if (!sidecar) return false;
        return sidecar.send(command) === true;
    }

    function sendViewportNow() {
        const vp = env.lastViewport;
        if (vp && vp.width >= 200 && vp.height >= 200) {
            send({ type: "viewport", width: vp.width, height: vp.height });
        }
    }

    function safeCall(fn, fallback) {
        try {
            const value = fn();
            return value === undefined || value === null ? fallback : value;
        } catch {
            return fallback;
        }
    }

    function applyConfig(patch) {
        if (!state || !patch || typeof patch !== "object") return;
        send({ type: "patch_config", patch });
        if (patch.workSync === false) {
            clearSessionWork();
        }
    }

    function saveName() {
        if (!state) return;
        const name = env.editors.name.Text().trim();
        if (!name) {
            env.editors.name.SetText(state.config.name || "DSPet");
            return;
        }
        applyConfig({ name });
    }

    function savePersona(value) {
        if (!state) return;
        if (typeof value === "string") {
            env.editors.persona.SetText(value);
            applyConfig({ persona: value });
            return;
        }
        applyConfig({ persona: env.editors.persona.Text() });
    }

    // ------------------------------------------------------------------
    // Dialogs & menu actions
    // ------------------------------------------------------------------

    function openChat() {
        Dialog.Open("chat");
        dialogs.focusChat();
    }

    function openTodos() {
        Dialog.Open("todos");
        dialogs.focusTodos();
    }

    function openNotes(noteId) {
        Dialog.Open("notes");
        if (typeof noteId === "string" && noteId) {
            dialogs.selectNoteById(noteId);
            return;
        }
        const current = state;
        if (!current) return;
        const notes = Array.isArray(current.notes) ? current.notes : [];
        if (notes.length === 0) return;
        const first = notes.find((n) => !n.archived) || notes[0];
        dialogs.selectNoteById(first.id);
    }

    function openCodeUrlScheme() {
        const channel = safeCall(() => App.Channel, "prod");
        if (channel === "beta") return "opencode-rune-beta";
        if (channel === "local") return "opencode-local";
        return "opencode";
    }

    function openCodeBundleId() {
        const channel = safeCall(() => App.Channel, "prod");
        if (channel === "beta") return "anomaly.opencode-rune.beta";
        if (channel === "dev") return "ai.opencode.desktop.dev";
        if (channel === "local") return "ai.opencode.desktop.local";
        return "ai.opencode.desktop";
    }

    function spawnDetached(program, args) {
        try {
            const handle = Process.Spawn({ program, args, detached: true });
            if (handle && handle.Exited && typeof handle.Exited.Connect === "function") {
                handle.Exited.Connect((exit) => {
                    if (exit && (exit.error || (typeof exit.code === "number" && exit.code !== 0))) {
                        Console.Warn("DSPet show OpenCode failed", exit.error || "exit " + exit.code);
                    }
                });
            }
        } catch (err) {
            Console.Warn("DSPet show OpenCode failed", String(err));
        }
    }

    function suspendDesktopWindowForShow() {
        if (!desktopWindowOpen || !Windows) return false;
        desktopSuspendedForShow = true;
        resetDesktopDrag();
        if (menu && typeof menu.closeDesktop === "function") menu.closeDesktop();
        try {
            Windows.Close(DESKTOP_WINDOW_ID);
        } catch {}
        desktopWindowOpen = false;
        return true;
    }

    function resumeDesktopWindowAfterShow() {
        if (!desktopSuspendedForShow) return;
        desktopSuspendedForShow = false;
        syncDesktopWindow();
    }

    function showOpenCodeWindow() {
        if (platformId === "web") return;
        const url = openCodeUrlScheme() + "://console/authorized?window=dspet-bring-front";
        if (platformId === "macos") {
            // `open -b <bundle>` drives AppKit's reopen path. A visible desktop-pet aux window
            // counts as a visible window, which keeps AppKit from restoring a minimized main
            // window, so close the aux window for the reopen and bring it back shortly after
            // (syncDesktopWindow uses the saved desktopPos).
            const suspended = suspendDesktopWindowForShow();
            spawnDetached("/usr/bin/open", ["-b", openCodeBundleId()]);
            task.delay(0.15, () => spawnDetached("/usr/bin/open", [url]));
            if (suspended) task.delay(0.45, resumeDesktopWindowAfterShow);
            return;
        }
        if (platformId === "windows") {
            spawnDetached("cmd.exe", ["/C", "start", "", url]);
        } else {
            spawnDetached("xdg-open", [url]);
        }
    }

    function handleMenuAction(petId, id) {
        if (!state) return;
        if (id === "show-window") {
            showOpenCodeWindow();
        } else if (id === "chat") {
            openChat();
        } else if (id === "whisper") {
            env.action("whisper", petId);
        } else if (id === "random") {
            env.action("random_action", petId);
        } else if (id.startsWith("anim:")) {
            env.action("play", petId, id.slice("anim:".length));
        } else if (id === "todos") {
            openTodos();
        } else if (id === "notes") {
            openNotes();
        } else if (id === "sleep") {
            env.action("sleep", petId);
        } else if (id === "wake") {
            env.action("wake", petId);
        } else if (id === "home") {
            env.action("reset_position", petId);
        } else if (id === "hide") {
            env.action("hide", petId);
            const name = (state.config && state.config.name) || "DSPet";
            Toast.Show({
                title: t("toast.hidden.title", { name }),
                description: t("toast.hidden.body", { name }),
                duration: 10,
                icon: "outline-eye-slash",
                actions: [
                    {
                        label: t("toast.hidden.action"),
                        variant: "primary",
                        run: () => env.action("show"),
                    },
                ],
            });
        } else if (id === "settings") {
            Layout.OpenSettings("dspet");
        }
    }

    function handleEffect(name, data) {
        if (name === "open_chat") {
            openChat();
            return;
        }
        if (name === "sound") {
            const kind = data && data.kind;
            if (kind === "click" && state && state.config && state.config.sound) {
                task.spawn(async () => {
                    try {
                        await Audio.PlayFileAsync("assets/sound/click-duck.wav", { volume: 0.35 });
                    } catch (err) {
                        Console.Warn("DSPet click sound failed", String(err));
                    }
                });
            }
        }
    }

    function handleAiRequest(message) {
        const id = message.id;
        task.spawn(async () => {
            let result = { ok: false, text: null, error: "AI is not available" };
            try {
                result = await ai.ask(message);
            } catch (err) {
                result = { ok: false, text: null, error: String((err && err.message) || err) };
            }
            send({
                type: "ai_result",
                id,
                ok: result && result.ok === true,
                text: result && result.ok ? result.text : null,
                error: result && !result.ok ? result.error || "AI request failed" : null,
            });
        });
    }

    // ------------------------------------------------------------------
    // Engine messages
    // ------------------------------------------------------------------

    function handleSnapshot(snapshot) {
        const prev = state;
        state = snapshot;
        if (!snapshot || !snapshot.config) return;
        const cfg = snapshot.config;
        if (lastSyncedName !== cfg.name && !env.editors.name.Focused()) {
            env.editors.name.SetText(cfg.name || "");
            lastSyncedName = cfg.name;
        }
        if (lastSyncedPersona !== cfg.persona && !env.editors.persona.Focused()) {
            env.editors.persona.SetText(cfg.persona || "");
            lastSyncedPersona = cfg.persona;
        }
        if (dialogs) dialogs.onSnapshot(snapshot, prev);
        if (!prev || (prev.config && prev.config.workSync !== cfg.workSync)) {
            if (!cfg.workSync) {
                clearSessionWork();
            } else {
                primeSessions();
                syncAllSessions(true);
            }
        }
        syncDesktopWindow();
        if (desktopWindowOpen && !desktopLocal) {
            const pet = state && Array.isArray(state.pets) ? state.pets[0] : null;
            if (
                pet &&
                pet.w <= desktopWindowSize.width &&
                pet.h <= desktopWindowSize.height &&
                pet.x >= 0 &&
                pet.y >= 0 &&
                pet.x <= desktopWindowSize.width - pet.w + 0.01 &&
                pet.y <= desktopWindowSize.height - pet.h + 0.01
            ) {
                // The first snapshot can predate the desktop viewport update; wait for a
                // local position that fits the aux window before anchoring the pet inside it.
                desktopLocal = desktopHomeLocal(pet);
            }
        }
        changed.Fire();
    }

    function handleEngineMessage(message) {
        if (!message || typeof message !== "object") return;
        switch (message.type) {
            case "ready":
                engineInfo = message;
                // The overlay may have measured the window before the engine's stdin
                // was ready; make sure the real viewport reaches the fresh engine.
                sendViewportNow();
                uiChanged.Fire();
                break;
            case "snapshot":
                handleSnapshot(message.snapshot);
                break;
            case "ai_request":
                handleAiRequest(message);
                break;
            case "effect":
                handleEffect(message.name, message.data);
                break;
            case "error":
                Console.Warn("DSPet engine error:", message.message || "unknown error");
                break;
            case "pong":
                break;
            default:
                break;
        }
    }

    // ------------------------------------------------------------------
    // OpenCode activity → pet work status (all sessions)
    // ------------------------------------------------------------------

    function workSyncOn() {
        return !!(state && state.config && state.config.workSync);
    }

    function truncatePrefix(text, maxChars) {
        const clean = String(text || "").replace(/\s+/g, " ").trim();
        if (!clean) return "";
        const chars = Array.from(clean);
        if (chars.length <= maxChars) return clean;
        return chars.slice(0, maxChars - 1).join("").trimEnd() + "…";
    }

    function sessionKey(serverId, sessionId) {
        return String(serverId || "local") + ":" + String(sessionId || "");
    }

    function eventServerId(event, data) {
        const candidates = [event && event.serverId, event && event.server, data && data.serverId, data && data.server];
        for (const candidate of candidates) {
            if (typeof candidate === "string" && candidate) return candidate;
        }
        return "local";
    }

    function sessionInfo(serverId, sessionId) {
        try {
            return Sessions.Get(sessionId, serverId || undefined);
        } catch {
            return null;
        }
    }

    function shouldTrackSession(serverId, sessionId) {
        if (!sessionId) return false;
        if (ai && typeof ai.isHiddenSession === "function" && ai.isHiddenSession(sessionId)) return false;
        const info = sessionInfo(serverId, sessionId);
        if (!info) return true;
        if (info.parentId) return false;
        if (info.title === "DSPet chat") return false;
        return true;
    }

    function ensureSession(serverId, sessionId, title) {
        const key = sessionKey(serverId, sessionId);
        let entry = sessionStates.get(key);
        if (!entry) {
            entry = {
                key,
                serverId: serverId || "local",
                sessionId: sessionId || "",
                title: typeof title === "string" ? title : "",
                status: "idle",
                detail: null,
                reasoningKey: "",
                reasoningText: "",
                reasoningTruncated: false,
                commandText: "",
                questionText: "",
                toolNames: new Map(),
                sig: "",
            };
            sessionStates.set(key, entry);
        } else if (typeof title === "string" && title) {
            entry.title = title;
        }
        return entry;
    }

    function updateSessionMeta(entry) {
        const info = sessionInfo(entry.serverId, entry.sessionId);
        if (info && typeof info.title === "string" && info.title.trim()) {
            entry.title = info.title.trim();
        }
        return entry.title;
    }

    function resetSessionPreviews(entry, reasoningToo) {
        if (reasoningToo !== false) {
            entry.reasoningKey = "";
            entry.reasoningText = "";
            entry.reasoningTruncated = false;
        }
        entry.commandText = "";
        entry.questionText = "";
    }

    function rememberToolName(entry, data) {
        const id = typeof data.id === "string" ? data.id : "";
        const name = typeof data.name === "string" ? data.name.trim().toLowerCase() : "";
        if (id && name) {
            entry.toolNames.delete(id);
            entry.toolNames.set(id, name);
            if (entry.toolNames.size > 128) {
                const oldest = entry.toolNames.keys().next().value;
                if (oldest !== undefined) entry.toolNames.delete(oldest);
            }
        }
        if (name) return name;
        return id ? entry.toolNames.get(id) || "" : "";
    }

    function forgetToolName(entry, data) {
        const id = typeof data.id === "string" ? data.id : "";
        if (id) entry.toolNames.delete(id);
    }

    function toolCommandText(name, input) {
        if (!input || typeof input !== "object" || Array.isArray(input)) return "";
        const tool = String(name || "").toLowerCase();
        const command = input.command;
        if (typeof command === "string" && (tool === "shell" || tool === "bash" || tool === "")) {
            return command;
        }
        return "";
    }

    function formQuestionText(data) {
        const form = data && data.form && typeof data.form === "object" ? data.form : null;
        if (!form) return "";
        const parts = [];
        const fields = Array.isArray(form.fields) ? form.fields : [];
        for (const field of fields) {
            if (!field || typeof field !== "object") continue;
            const description = typeof field.description === "string" ? field.description.trim() : "";
            const title = typeof field.title === "string" ? field.title.trim() : "";
            const text = description || title;
            if (text) parts.push(text);
        }
        if (parts.length > 0) return parts.join(" / ");
        return typeof form.title === "string" ? form.title.trim() : "";
    }

    function permissionQuestionText(data) {
        if (!data || typeof data !== "object") return "";
        const message = typeof data.message === "string" ? data.message.trim() : "";
        if (message) return message;
        const action = typeof data.action === "string" ? data.action.trim() : "";
        const resources = Array.isArray(data.resources)
            ? data.resources
                  .filter((value) => typeof value === "string" && value.trim() !== "")
                  .map((value) => value.trim())
            : [];
        if (action && resources.length > 0) return action + ": " + resources.join(", ");
        return action || resources.join(", ");
    }

    function reasoningEventKey(data) {
        return String(data.assistantMessageID || "") + ":" + String(data.ordinal ?? 0);
    }

    function appendReasoningDelta(entry, key, delta) {
        if (key !== entry.reasoningKey) {
            entry.reasoningKey = key;
            entry.reasoningText = "";
            entry.reasoningTruncated = false;
        }
        if (entry.reasoningTruncated || typeof delta !== "string" || delta === "") return;
        const merged = (entry.reasoningText + delta).replace(/\s+/g, " ").trimStart();
        const chars = Array.from(merged);
        if (chars.length > REASONING_PREFIX_CHARS) {
            const trimmed = Array.from(merged.trimEnd());
            if (trimmed.length > REASONING_PREFIX_CHARS) {
                entry.reasoningText = trimmed.slice(0, REASONING_PREFIX_CHARS).join("");
                entry.reasoningTruncated = true;
                return;
            }
        }
        entry.reasoningText = merged;
    }

    function reasoningPrefix(entry) {
        const clean = entry.reasoningText.replace(/\s+/g, " ").trim();
        if (!clean) return "";
        return entry.reasoningTruncated ? clean + "…" : clean;
    }

    function sendSessionWork(entry, status, force) {
        if (!state || !workSyncOn()) return;
        const nextStatus = status || entry.status || "idle";
        entry.status = nextStatus;
        const title = updateSessionMeta(entry) || "";
        const reasoning = nextStatus === "thinking" ? reasoningPrefix(entry) : "";
        const command = nextStatus === "working" ? entry.commandText : "";
        const question = nextStatus === "waiting" ? entry.questionText : "";
        const sig = [nextStatus, entry.key, title, state.lang || "", reasoning, command, question].join("|");
        if (!force && sig === entry.sig) return;
        entry.sig = sig;
        send({
            type: "work",
            status: nextStatus,
            reasoning: reasoning || undefined,
            command: command || undefined,
            question: question || undefined,
            sessionId: entry.key,
            title: title || undefined,
        });
    }

    function removeSessionWork(entry) {
        if (!entry) return;
        if (workSyncOn() && entry.status !== "idle") {
            send({ type: "work", status: "idle", sessionId: entry.key, title: entry.title || undefined });
        }
        sessionStates.delete(entry.key);
    }

    function clearSessionWork() {
        if (workSyncOn()) {
            for (const key of sessionStates.keys()) {
                send({ type: "work", status: "idle", sessionId: key });
            }
        }
        sessionStates.clear();
        sessionsPrimed = false;
    }

    function sessionListAll() {
        try {
            return Sessions.List({ server: "*" }) || [];
        } catch {
            return [];
        }
    }

    function primeSessions() {
        if (sessionsPrimed) return;
        sessionsPrimed = true;
        for (const session of sessionListAll()) {
            if (!session || !session.id) continue;
            if (session.parentId) continue;
            const serverId = session.serverId || "local";
            if (!shouldTrackSession(serverId, session.id)) continue;
            ensureSession(serverId, session.id, session.title);
        }
    }

    function syncAllSessions(force) {
        if (!state || !workSyncOn()) return;
        primeSessions();
        for (const session of sessionListAll()) {
            if (!session || !session.id) continue;
            if (session.parentId) continue;
            const serverId = session.serverId || "local";
            if (!shouldTrackSession(serverId, session.id)) continue;
            const entry = ensureSession(serverId, session.id, session.title);
            const waiting = session.status === "waiting-permission" || session.status === "waiting-question";
            if (waiting && !entry.status.includes("waiting")) {
                entry.status = "waiting";
                sendSessionWork(entry, "waiting", force);
            } else if (session.busy && entry.status === "idle") {
                sendSessionWork(entry, waiting ? "waiting" : "thinking", force);
            } else if (force) {
                sendSessionWork(entry, entry.status, true);
            }
        }
    }

    function sessionFromEvent(event) {
        const data = event && event.data && typeof event.data === "object" ? event.data : {};
        const sid = eventSessionId(data);
        if (!sid) return null;
        const serverId = eventServerId(event, data);
        if (!shouldTrackSession(serverId, sid)) return null;
        return ensureSession(serverId, sid);
    }

    function eventSessionId(data) {
        if (!data || typeof data !== "object") return "";
        if (typeof data.sessionID === "string") return data.sessionID;
        if (data.form && typeof data.form === "object" && typeof data.form.sessionID === "string") return data.form.sessionID;
        return "";
    }

    function onSessionEvent(event) {
        if (!event || typeof event !== "object") return;
        const data = event.data && typeof event.data === "object" ? event.data : {};
        if (!state || !workSyncOn()) return;
        const entry = sessionFromEvent(event);
        if (!entry) return;
        switch (event.type) {
            case "session.execution.started":
                resetSessionPreviews(entry, true);
                sendSessionWork(entry, "thinking");
                break;
            case "session.reasoning.started":
                resetSessionPreviews(entry, true);
                entry.reasoningKey = reasoningEventKey(data);
                sendSessionWork(entry, "thinking");
                break;
            case "session.reasoning.delta":
                appendReasoningDelta(entry, reasoningEventKey(data), data.delta);
                sendSessionWork(entry, "thinking");
                break;
            case "session.reasoning.ended":
                if (reasoningEventKey(data) === entry.reasoningKey) {
                    resetSessionPreviews(entry, true);
                    sendSessionWork(entry, "thinking");
                }
                break;
            case "session.tool.input.started":
                rememberToolName(entry, data);
                break;
            case "session.tool.called": {
                resetSessionPreviews(entry, true);
                const name = rememberToolName(entry, data);
                entry.commandText = truncatePrefix(toolCommandText(name, data.input), TOOL_COMMAND_PREFIX_CHARS);
                sendSessionWork(entry, "working");
                break;
            }
            case "session.tool.success":
                resetSessionPreviews(entry, true);
                forgetToolName(entry, data);
                sendSessionWork(entry, "organizing");
                break;
            case "session.tool.failed":
                resetSessionPreviews(entry, true);
                forgetToolName(entry, data);
                sendSessionWork(entry, "working");
                break;
            case "session.execution.succeeded":
                resetSessionPreviews(entry, true);
                entry.toolNames.clear();
                sendSessionWork(entry, "success");
                break;
            case "session.execution.failed":
                resetSessionPreviews(entry, true);
                entry.toolNames.clear();
                sendSessionWork(entry, "error");
                break;
            case "session.execution.interrupted":
                resetSessionPreviews(entry, true);
                entry.toolNames.clear();
                removeSessionWork(entry);
                break;
            default:
                break;
        }
    }

    function onPermissionEvent(event) {
        if (!event || !state || !workSyncOn()) return;
        const data = event.data && typeof event.data === "object" ? event.data : {};
        if (event.type === "permission.asked") {
            const entry = sessionFromEvent(event);
            if (!entry) return;
            resetSessionPreviews(entry, true);
            entry.questionText = truncatePrefix(permissionQuestionText(data), QUESTION_PREFIX_CHARS);
            sendSessionWork(entry, "waiting");
        }
    }

    function onFormEvent(event) {
        if (!event || !state || !workSyncOn()) return;
        const data = event.data && typeof event.data === "object" ? event.data : {};
        if (event.type === "form.created") {
            const entry = sessionFromEvent(event);
            if (!entry) return;
            resetSessionPreviews(entry, true);
            entry.questionText = truncatePrefix(formQuestionText(data), QUESTION_PREFIX_CHARS);
            sendSessionWork(entry, "waiting");
        }
    }

    // ------------------------------------------------------------------
    // Registration
    // ------------------------------------------------------------------

    function registerLocalized() {
        for (const handle of localized) {
            try {
                handle.Withdraw();
            } catch {}
        }
        localized = [];
        const add = (contribution) => localized.push(contribution);

        add(
            ctx.AddCommand({
                id: "toggle",
                title: t("commands.toggle.title"),
                description: t("commands.toggle.description"),
                keywords: "dspet pet whale maid hide show toggle 寵物 鲸鱼娘 鯨魚娘",
                bind: "mod+alt+p",
                slash: { name: "pet" },
                run: () => {
                    if (!state) return false;
                    return send({ type: "action", action: "toggle_visible" });
                },
            })
        );
        add(
            ctx.AddCommand({
                id: "chat",
                title: t("commands.chat.title"),
                description: t("commands.chat.description"),
                keywords: "dspet pet chat talk whale maid 聊天",
                slash: { name: "pet-chat" },
                run: () => {
                    openChat();
                },
            })
        );
        add(
            ctx.AddCommand({
                id: "whisper",
                title: t("commands.whisper.title"),
                description: t("commands.whisper.description"),
                keywords: "dspet pet whisper say mutter 碎碎念",
                slash: { name: "pet-whisper" },
                run: () => {
                    env.action("whisper");
                },
            })
        );
        add(
            ctx.AddCommand({
                id: "todos",
                title: t("commands.todos.title"),
                description: t("commands.todos.description"),
                keywords: "dspet pet todo todos checklist remind 待辦 待办",
                slash: { name: "pet-todo", arguments: true },
                run: (input) => {
                    const text = typeof input === "string" ? input.trim() : "";
                    if (text) send({ type: "todo_add", text });
                    openTodos();
                },
            })
        );
        add(
            ctx.AddCommand({
                id: "notes",
                title: t("commands.notes.title"),
                description: t("commands.notes.description"),
                keywords: "dspet pet note notes markdown memo 筆記 笔记",
                slash: { name: "pet-note", arguments: true },
                run: (input) => {
                    const text = typeof input === "string" ? input.trim() : "";
                    if (text) {
                        const firstLine = text.split(/\r?\n/)[0].trim().slice(0, 80);
                        send({ type: "note_create", title: firstLine, body: text });
                    }
                    openNotes();
                },
            })
        );
        add(
            ctx.AddCommand({
                id: "sleep",
                title: t("commands.sleep.title"),
                description: t("commands.sleep.description"),
                keywords: "dspet pet sleep wake nap 睡覺 睡觉",
                slash: { name: "pet-sleep" },
                run: () => {
                    env.action("toggle_sleep");
                },
            })
        );
        add(
            ctx.AddCommand({
                id: "action",
                title: t("commands.action.title"),
                description: t("commands.action.description"),
                keywords: "dspet pet action animation random play 動作 动作",
                slash: { name: "pet-action" },
                run: () => {
                    env.action("random_action");
                },
            })
        );
        add(
            ctx.AddCommand({
                id: "home",
                title: t("commands.home.title"),
                description: t("commands.home.description"),
                keywords: "dspet pet home corner position reset 回到角落",
                run: () => {
                    env.action("reset_position");
                },
            })
        );
        add(
            ctx.AddCommand({
                id: "settings",
                title: t("commands.settings.title"),
                description: t("commands.settings.description"),
                keywords: "dspet pet settings preferences options 設定 设置",
                run: () => {
                    Layout.OpenSettings("dspet");
                },
            })
        );

        const entries = [
            { id: "dspet-engine", title: t("settings.engine.title"), keywords: "engine rust sidecar process offline retry" },
            { id: "dspet-visible", title: t("settings.visible.title"), keywords: "show hide summon visible" },
            { id: "dspet-name", title: t("settings.name.title"), keywords: "name rename pet" },
            { id: "dspet-size", title: t("settings.size.title"), keywords: "size scale width big small" },
            { id: "dspet-corner", title: t("settings.corner.title"), keywords: "corner position home" },
            { id: "dspet-companions", title: t("settings.companions.title"), keywords: "companions clones extra pets" },
            { id: "dspet-work-sync", title: t("settings.workSync.title"), keywords: "work status opencode activity sync" },
            { id: "dspet-ai-chat", title: t("settings.aiChat.title"), keywords: "ai chat model opencode" },
            { id: "dspet-ai-whisper", title: t("settings.aiWhisper.title"), keywords: "ai whisper chatter tokens" },
            { id: "dspet-reminders-enabled", title: t("settings.remindersEnabled.title"), keywords: "todo reminders due" },
            { id: "dspet-dataDir", title: t("settings.dataDir.title"), keywords: "data folder json config notes todos" },
        ];
        if (platformId === "macos") {
            entries.push(
                {
                    id: "dspet-macos-webp",
                    title: t("settings.macosWebp.title"),
                    keywords: "webp mov video hevc animation performance intel apple silicon",
                },
                {
                    id: "dspet-macos-mov-2x",
                    title: t("settings.macosMov2x.title"),
                    keywords: "mov video 2x speed fast 48fps animation",
                }
            );
        }
        add(
            ctx.AddSettingsPage({
                id: "dspet",
                title: t("title"),
                description: t("settings.description"),
                icon: "dspet:logo",
                entries,
                render: (view, props) => {
                    if (!settingsPage) return null;
                    return settingsPage.render(view, props);
                },
            })
        );
    }

    // ------------------------------------------------------------------
    // Build helpers & wire modules
    // ------------------------------------------------------------------

    overlay = createOverlay(env);
    settingsPage = createSettings(env);
    dialogs = createDialogs(env);
    menu = createMenu(env);
    ai = createAi({ Server, Sessions, Composer, Console });

    function buildHello() {
        const now = Date.now();
        return {
            type: "hello",
            now,
            locale: localeTag(),
            hour: new Date(now).getHours(),
            tzOffsetMin: -new Date(now).getTimezoneOffset(),
            window: {
                width: env.lastViewport.width || 0,
                height: env.lastViewport.height || 0,
                scale: 1,
            },
            reducedMotion: safeCall(() => App.ReducedMotion(), false) === true,
            platform: platformId,
            options: ctx.options && typeof ctx.options === "object" ? ctx.options : {},
        };
    }

    sidecar = createSidecar({
        Process,
        Console,
        dataDir,
        platform: platformId,
        binaryOption: ctx.options && typeof ctx.options.binary === "string" ? ctx.options.binary : undefined,
        buildHello,
        onMessage: handleEngineMessage,
        onStatus: (status, detail) => {
            const previous = lastSidecarStatus;
            lastSidecarStatus = status;
            uiChanged.Fire();
            if (status !== previous && (status === "missing" || status === "offline")) {
                const description =
                    status === "missing"
                        ? t("engine.failed.missing")
                        : t("engine.failed.offline", { detail: detail || "" });
                Toast.Show({
                    title: t("engine.failed.title"),
                    description,
                    variant: "error",
                    duration: 12,
                    icon: "warning",
                });
            }
        },
    });
    env.sidecar = sidecar;

    // Slot, titlebar, dialogs and localized contributions.
    if (Windows) {
        try {
            ctx.AddWindow({
                id: DESKTOP_WINDOW_ID,
                title: "DSPet",
                width: desktopWindowSize.width,
                height: desktopWindowSize.height,
                minWidth: 180,
                minHeight: 180,
                resizable: false,
                alwaysOnTop: true,
                frameless: true,
                transparent: true,
                clickThrough: false,
                render: (view, props) => overlay.render(view, props),
                onClose: () => {
                    desktopWindowOpen = false;
                },
            });
            desktopWindowRegistered = true;
        } catch (err) {
            Console.Warn("DSPet desktop window registration failed:", String(err));
        }
    }
    ctx.AddSlot({
        id: "pet",
        at: "window.overlay",
        order: 50,
        render: (view, props) => {
            if (desktopWindowActive()) return null;
            return overlay.render(view, props);
        },
    });
    ctx.AddTitlebarItem({
        id: "pet",
        alwaysInTitlebar: true,
        show: () => {
            const cfg = state && state.config;
            const visible = !!(cfg && cfg.visible);
            const label = visible && cfg ? cfg.name || "DSPet" : t("title");
            return {
                label,
                title: t("titlebar.tooltip"),
                icon: "dspet:logo",
                pressed: visible,
            };
        },
        run: () => {
            send({ type: "action", action: "toggle_visible" });
        },
    });
    ctx.AddDialog({
        id: "chat",
        size: "large",
        hideScrollbar: true,
        render: (view) => dialogs.renderChat(view),
    });
    ctx.AddDialog({
        id: "todos",
        size: "large",
        hideScrollbar: true,
        render: (view) => dialogs.renderTodos(view),
    });
    ctx.AddDialog({
        id: "notes",
        size: "x-large",
        hideScrollbar: true,
        render: (view) => dialogs.renderNotes(view),
        onDismiss: () => {
            if (dialogs) dialogs.onNotesDismiss();
        },
    });
    registerLocalized();

    // Host events.
    I18n.Changed.Connect(() => {
        send({ type: "set_locale", locale: localeTag(), hour: new Date().getHours(), tzOffsetMin: -new Date().getTimezoneOffset() });
        registerLocalized();
        changed.Fire();
        uiChanged.Fire();
    });
    App.VisibilityChanged.Connect((visible) => {
        send({ type: "visibility", visible: visible === true, focused: visible === true ? undefined : false });
    });
    App.ReducedMotionChanged.Connect((reduced) => {
        send({ type: "patch_config", patch: { reducedMotion: reduced === true } });
    });

    Sessions.Changed.Connect((session) => {
        if (!session || !session.id) return;
        const serverId = session.serverId || "local";
        if (session.parentId) return;
        if (!shouldTrackSession(serverId, session.id)) return;
        const key = sessionKey(serverId, session.id);
        const entry = sessionStates.get(key);
        if (entry) {
            if (typeof session.title === "string" && session.title.trim()) entry.title = session.title.trim();
            if (workSyncOn()) {
                const waiting = session.status === "waiting-permission" || session.status === "waiting-question";
                if (waiting && entry.status !== "waiting") {
                    sendSessionWork(entry, "waiting");
                } else if (session.busy && entry.status === "idle") {
                    sendSessionWork(entry, waiting ? "waiting" : "thinking");
                } else if (!session.busy && (entry.status === "thinking" || entry.status === "working" || entry.status === "organizing" || entry.status === "waiting")) {
                    // The execution lifecycle events normally settle these; keep a safety net for
                    // sessions that finished while this window missed the stream.
                } else {
                    sendSessionWork(entry, entry.status);
                }
            }
        }
    });

    Server.OnEvent("session.execution.", { allServers: true }).Connect(onSessionEvent);
    Server.OnEvent("session.tool.", { allServers: true }).Connect(onSessionEvent);
    Server.OnEvent("session.reasoning.", { allServers: true }).Connect(onSessionEvent);
    Server.OnEvent("permission.", { allServers: true }).Connect(onPermissionEvent);
    Server.OnEvent("form.", { allServers: true }).Connect(onFormEvent);

    if (Windows && Windows.Changed && typeof Windows.Changed.Connect === "function") {
        Windows.Changed.Connect((id) => {
            if (id !== DESKTOP_WINDOW_ID || !desktopWindowOpen || !menu) return;
            if (!menu.isDesktopOpen || !menu.isDesktopOpen()) return;
            let focused = false;
            try {
                const info = (Windows.List() || []).find((w) => w && w.id === DESKTOP_WINDOW_ID);
                focused = !!(info && info.open && info.focused);
            } catch {}
            if (!focused) menu.closeDesktop();
        });
    }

    ctx.Disposing.Connect(() => {
        if (leaderStore) {
            try {
                const current = leaderStore.Get();
                if (current && current.id === thisWindowId) leaderStore.Set({ id: "", ts: 0 });
            } catch {}
        }
        resetDesktopDrag();
        if (menu && typeof menu.closeDesktop === "function") menu.closeDesktop();
        try {
            if (desktopWindowOpen && Windows) Windows.Close(DESKTOP_WINDOW_ID);
        } catch {}
        desktopWindowOpen = false;
        try {
            if (sidecar) sidecar.stop();
        } catch {}
    });

    // Go.
    initDesktopLeader();
    sidecar.start();
});
