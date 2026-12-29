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
    const serverEventSubs = [];
    let workSeq = 0;
    let lastWorkReconcileAt = 0;
    let lastSidecarStatus = "";
    let desktopAutoRoamCleared = false;
    let sidecar = null;
    let ai = null;
    let overlay = null;
    let settingsPage = null;
    let dialogs = null;
    let menu = null;
    let localized = [];
    const DESKTOP_WINDOW_ID = "desktop-pet";
    const DESKTOP_DEFAULT_SIZE = { width: 460, height: 620 };
    const DESKTOP_MIN_WIDTH = 160;
    const DESKTOP_MIN_HEIGHT = 120;
    const DESKTOP_PAD = 8;
    const DESKTOP_TOP_MARGIN = 32;
    const DESKTOP_NAME_TAG_BOTTOM = 36;
    const DESKTOP_TILT_DEG = 18;
    const DESKTOP_DRAG_LAG_X = 56;
    const DESKTOP_DRAG_LAG_Y = 150;
    const thisWindowId = safeCall(() => System.RandomId(), "") || String(Date.now()) + ":" + Math.random();
    let desktopWindowRegistered = false;
    let desktopWindowOpen = false;
    let desktopPos = null;
    let desktopSize = { width: DESKTOP_DEFAULT_SIZE.width, height: DESKTOP_DEFAULT_SIZE.height };
    let desktopLocal = null;
    let desktopDragPressPos = null;
    let desktopDragOrigin = null;
    let desktopDragGrab = null;
    let desktopDragSim = null;
    let desktopDragVisual = null;
    let desktopDragging = false;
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
                const relX = desktopLocal ? x - desktopLocal.x : x;
                const relY = desktopLocal ? y - desktopLocal.y : y;
                menu.openDesktop(petId, relX, relY);
                return;
            }
            menu.open(petId, x, y);
        },
        desktopWindowMode: () => desktopWindowActive(),
        desktopSupported: () => desktopSupported(),
        desktopPetLocal: () => (desktopLocal ? { x: desktopLocal.x, y: desktopLocal.y } : null),
        desktopPetRotate: () =>
            desktopDragging && desktopDragSim && Number.isFinite(desktopDragSim.rotate)
                ? desktopDragSim.rotate
                : null,
        desktopEngineViewport: () => desktopEngineViewport(),
        beginDesktopDrag: (x, y) => beginDesktopDrag(x, y),
        desktopDragMove: (dx, dy) => desktopDragMove(dx, dy),
        desktopDragRelease: (dx, dy) => desktopDragRelease(dx, dy),
        syncDesktopMenuLayout: () => {
            if (!desktopWindowOpen || desktopDragging || !desktopLeader || !desktopRequested()) return;
            const pet = state && Array.isArray(state.pets) ? state.pets[0] : null;
            if (pet) syncDesktopPet(pet);
        },
        renderDesktopMenu: (view, width, height, pet) =>
            menu ? menu.renderDesktop(view, width, height, pet) : null,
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
        return (
            !desktopSuspendedForShow &&
            !!(state && state.config && state.config.visible && state.config.desktopPet && desktopSupported())
        );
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

    function desktopWorkRect() {
        const display = primaryDisplay();
        return display
            ? logicalWorkRect(display)
            : { x: 0, y: 0, w: desktopSize.width, h: desktopSize.height };
    }

    function desktopEngineViewport() {
        const work = desktopWorkRect();
        return { width: work.w, height: work.h };
    }

    function desktopPadMetrics(pet) {
        const rad = (DESKTOP_TILT_DEG * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const w = pet ? pet.w : 0;
        const h = pet ? pet.h : 0;
        return {
            extraX: Math.max(0, (w * c + h * s - w) / 2),
            extraY: Math.max(0, (w * s + h * c - h) / 2),
        };
    }

    function desktopAnchorLocal(pet) {
        const w = pet ? pet.w : 0;
        const h = pet ? pet.h : 0;
        return {
            x: Math.max(0, (desktopSize.width - w) / 2),
            y: Math.max(0, (desktopSize.height - h) / 2),
        };
    }

    function desktopContentMetrics(pet, work) {
        const ext = desktopPadMetrics(pet);
        const bubble =
            overlay && typeof overlay.desktopBubbleSize === "function"
                ? overlay.desktopBubbleSize(pet, work.w)
                : null;
        const menuSize =
            menu &&
            typeof menu.isDesktopOpen === "function" &&
            menu.isDesktopOpen() &&
            typeof menu.desktopMenuSize === "function"
                ? menu.desktopMenuSize()
                : null;
        const topSpace = Math.max(ext.extraY + DESKTOP_TOP_MARGIN, bubble ? bubble.h + 54 : 0);
        const bottomSpace = Math.max(ext.extraY + DESKTOP_PAD, DESKTOP_NAME_TAG_BOTTOM);
        const bottomBound = pet.h + bottomSpace;
        let width = Math.ceil(
            2 *
                Math.max(
                    pet.w / 2 + ext.extraX + DESKTOP_PAD,
                    bubble ? bubble.w / 2 + DESKTOP_PAD : 0,
                    DESKTOP_MIN_WIDTH / 2
                )
        );
        let height = Math.ceil(topSpace + bottomBound);
        if (menuSize) {
            width = Math.max(width, Math.ceil(menuSize.width + 16));
            height = Math.max(height, Math.ceil(menuSize.height + 16));
        }
        const maxW = Math.max(80, Math.floor(work.w));
        const maxH = Math.max(80, Math.floor(work.h));
        width = Math.max(Math.min(DESKTOP_MIN_WIDTH, maxW), Math.min(width, maxW));
        height = Math.max(Math.min(DESKTOP_MIN_HEIGHT, maxH), Math.min(height, maxH));
        return { width, height, bottomBound };
    }

    // Content-driven aux window layout. The window stays anchored around the pet (centered
    // horizontally, extending upward from the pet's bottom) and resizes to fit the current
    // bubble/menu, while the pet's screen position stays fixed. Work-area clamping falls back
    // to sliding the pet inside the window via desktopLocal.
    function desktopGeometryForPet(pet, screenX, screenY) {
        if (!pet) return null;
        const work = desktopWorkRect();
        const metrics = desktopContentMetrics(pet, work);
        const sx = clampNumber(
            screenX,
            work.x,
            work.x + Math.max(0, work.w - pet.w)
        );
        const sy = clampNumber(
            screenY,
            work.y,
            work.y + Math.max(0, work.h - pet.h)
        );
        const anchorX = sx + pet.w / 2;
        const anchorY = sy + metrics.bottomBound;
        const minWinX = work.x;
        const maxWinX = work.x + Math.max(0, work.w - metrics.width);
        const minWinY = work.y;
        const maxWinY = work.y + Math.max(0, work.h - metrics.height);
        const rawWinX = anchorX - metrics.width / 2;
        const rawWinY = anchorY - metrics.height;
        const winX = Math.round(clampNumber(rawWinX, minWinX, Math.max(minWinX, maxWinX)));
        const winY = Math.round(clampNumber(rawWinY, minWinY, Math.max(minWinY, maxWinY)));
        const localX = clampNumber(sx - winX, 0, Math.max(0, metrics.width - pet.w));
        const localY = clampNumber(sy - winY, 0, Math.max(0, metrics.height - pet.h));
        return {
            pos: { x: winX, y: winY },
            size: { width: metrics.width, height: metrics.height },
            local: { x: localX, y: localY },
        };
    }

    function resetDesktopDrag() {
        desktopDragging = false;
        desktopDragPressPos = null;
        desktopDragOrigin = null;
        desktopDragGrab = null;
        desktopDragSim = null;
        desktopDragVisual = null;
    }

    function beginDesktopDrag(pointerX, pointerY) {
        desktopDragging = true;
        desktopDragPressPos = desktopPos ? { x: desktopPos.x, y: desktopPos.y } : null;
        const pet = state && Array.isArray(state.pets) ? state.pets[0] : null;
        desktopDragOrigin = pet ? { x: pet.x, y: pet.y } : null;
        const petW = pet ? pet.w : 0;
        const petH = pet ? pet.h : 0;
        desktopDragGrab = {
            x: Number.isFinite(pointerX) ? clampNumber(pointerX, 0, petW) : petW / 2,
            y: Number.isFinite(pointerY) ? clampNumber(pointerY, 0, petH) : petH / 2,
        };
        const now = Date.now();
        const origin = desktopDragOrigin || { x: 0, y: 0 };
        desktopDragSim = {
            x: origin.x,
            y: origin.y,
            vx: 0,
            vy: 0,
            rotate: pet && Number.isFinite(pet.rotate) ? pet.rotate : 0,
            targetX: origin.x,
            targetY: origin.y,
            lastAt: now,
            samples: [{ t: now, x: origin.x, y: origin.y }],
        };
        desktopDragVisual = { x: origin.x, y: origin.y };
    }

    // Rune reports pointer travel in current aux-window coordinates. Add the window displacement
    // since the press to recover the cumulative pointer delta in work-area/screen coordinates.
    function desktopDragCumulative(dx, dy) {
        const shiftX = desktopDragPressPos && desktopPos ? desktopPos.x - desktopDragPressPos.x : 0;
        const shiftY = desktopDragPressPos && desktopPos ? desktopPos.y - desktopDragPressPos.y : 0;
        return {
            dx: (Number.isFinite(dx) ? dx : 0) + shiftX,
            dy: (Number.isFinite(dy) ? dy : 0) + shiftY,
        };
    }

    function desktopDragAdvance(delta) {
        const origin = desktopDragOrigin;
        const sim = desktopDragSim;
        if (!origin || !sim) return null;
        const targetX = origin.x + delta.dx;
        const targetY = origin.y + delta.dy;
        const now = Date.now();
        let dt = (now - sim.lastAt) / 1000;
        sim.lastAt = now;
        if (!Number.isFinite(dt) || dt < 0) dt = 0;
        if (dt > 0.05) dt = 0.05;
        const cfg = state && state.config ? state.config : null;
        const reduced = !!(cfg && cfg.reducedMotion);
        const rigid = !!(cfg && (cfg.rigidDrag || cfg.reducedMotion));
        if (rigid) {
            if (dt > 0) {
                const steps = Math.max(1, Math.min(4, Math.ceil(dt / 0.02)));
                const sub = dt / steps;
                for (let i = 0; i < steps; i++) {
                    sim.rotate += (0 - sim.rotate) * Math.min(sub * 12, 1);
                }
            }
            sim.x = targetX;
            sim.y = targetY;
            sim.vx = 0;
            sim.vy = 0;
        } else if (dt > 0) {
            const steps = Math.max(1, Math.min(4, Math.ceil(dt / 0.02)));
            const sub = dt / steps;
            for (let i = 0; i < steps; i++) {
                const ax = 300 * (targetX - sim.x) - 28 * sim.vx;
                const ay = 300 * (targetY - sim.y) - 28 * sim.vy;
                sim.vx += ax * sub;
                sim.vy += ay * sub;
                sim.x += sim.vx * sub;
                sim.y += sim.vy * sub;
                // Match the engine's dragging tilt: spring horizontal velocity, not pointer speed.
                const targetRot = reduced ? 0 : clampNumber(sim.vx / 95, -7, 7);
                sim.rotate += (targetRot - sim.rotate) * Math.min(sub * 12, 1);
            }
        }
        sim.targetX = targetX;
        sim.targetY = targetY;
        sim.samples.push({ t: now, x: targetX, y: targetY });
        const cutoff = now - 240;
        while (sim.samples.length > 2 && sim.samples[0].t < cutoff) sim.samples.shift();

        const pet = state && Array.isArray(state.pets) ? state.pets[0] : null;
        const local = desktopLocal || desktopAnchorLocal(pet);
        const grab = desktopDragGrab || { x: pet ? pet.w / 2 : 0, y: pet ? pet.h / 2 : 0 };
        const safe = 8;
        const minLagX = Math.max(-DESKTOP_DRAG_LAG_X, -local.x - grab.x + safe);
        const maxLagX = Math.min(
            DESKTOP_DRAG_LAG_X,
            desktopSize.width - local.x - grab.x - safe
        );
        const minLagY = Math.max(-DESKTOP_DRAG_LAG_Y, -local.y - grab.y + safe);
        const maxLagY = Math.min(
            DESKTOP_DRAG_LAG_Y,
            desktopSize.height - local.y - grab.y - safe
        );
        const lagX = clampNumber(targetX - sim.x, Math.min(minLagX, maxLagX), Math.max(minLagX, maxLagX));
        const lagY = clampNumber(targetY - sim.y, Math.min(minLagY, maxLagY), Math.max(minLagY, maxLagY));
        return { x: targetX - lagX, y: targetY - lagY, rotate: sim.rotate };
    }

    function applyDesktopDragVisual(visual) {
        if (!desktopWindowOpen || !Windows || !desktopPos || !desktopLocal || !visual) return false;
        const pet = state && Array.isArray(state.pets) ? state.pets[0] : null;
        const petW = pet ? pet.w : 0;
        const petH = pet ? pet.h : 0;
        const W = desktopSize.width;
        const H = desktopSize.height;
        const work = desktopWorkRect();
        const sx = clampNumber(
            work.x + visual.x,
            work.x,
            work.x + Math.max(0, work.w - petW)
        );
        const sy = clampNumber(
            work.y + visual.y,
            work.y,
            work.y + Math.max(0, work.h - petH)
        );
        const minWinX = work.x;
        const maxWinX = work.x + Math.max(0, work.w - W);
        const minWinY = work.y;
        const maxWinY = work.y + Math.max(0, work.h - H);
        const winX = Math.round(clampNumber(sx - desktopLocal.x, minWinX, Math.max(minWinX, maxWinX)));
        const winY = Math.round(clampNumber(sy - desktopLocal.y, minWinY, Math.max(minWinY, maxWinY)));
        if (winX !== desktopPos.x || winY !== desktopPos.y) {
            desktopPos = { x: winX, y: winY };
            try {
                Windows.Open(DESKTOP_WINDOW_ID, {
                    x: desktopPos.x,
                    y: desktopPos.y,
                    width: W,
                    height: H,
                });
            } catch (err) {
                Console.Warn("DSPet desktop window move failed:", String(err));
            }
        }
        // Once the aux window reaches a work-area edge it cannot move further; slide the pet
        // inside the window so vertical/horizontal drags still reach the whole work area.
        const nextLocalX = clampNumber(sx - winX, 0, Math.max(0, W - petW));
        const nextLocalY = clampNumber(sy - winY, 0, Math.max(0, H - petH));
        let localChanged = false;
        if (nextLocalX !== desktopLocal.x || nextLocalY !== desktopLocal.y) {
            desktopLocal = { x: nextLocalX, y: nextLocalY };
            localChanged = true;
        }
        return localChanged;
    }

    function desktopDragMove(dx, dy) {
        if (!desktopDragging || !desktopDragOrigin || !desktopDragSim) return false;
        const delta = desktopDragCumulative(dx, dy);
        const prevRotate = desktopDragSim.rotate;
        const visual = desktopDragAdvance(delta);
        if (!visual) return false;
        desktopDragVisual = visual;
        const localChanged = applyDesktopDragVisual(visual);
        // Re-render only when the visible tilt (or local offset) moved; keeps the held drag's tree
        // keyed while letting the sprite tilt with the spring velocity like non-singleton pets.
        if (
            localChanged ||
            Math.abs((visual.rotate || 0) - (prevRotate || 0)) > 0.02
        ) {
            try {
                uiChanged.Fire();
            } catch {}
        }
        return true;
    }

    function desktopDragRelease(dx, dy) {
        if (!desktopDragging || !desktopDragOrigin || !desktopDragSim) {
            resetDesktopDrag();
            return null;
        }
        const origin = desktopDragOrigin;
        const sim = desktopDragSim;
        const delta = desktopDragCumulative(dx, dy);
        const visual = desktopDragAdvance(delta) || desktopDragVisual || { x: origin.x, y: origin.y };
        desktopDragVisual = visual;
        const localChanged = applyDesktopDragVisual(visual);
        if (localChanged) {
            try {
                uiChanged.Fire();
            } catch {}
        }
        let vx = 0;
        let vy = 0;
        const now = Date.now();
        const cutoff = now - 160;
        const recent = sim.samples.filter((s) => s.t >= cutoff);
        if (recent.length >= 2) {
            const first = recent[0];
            const last = recent[recent.length - 1];
            const dt = (last.t - first.t) / 1000;
            if (dt >= 0.012) {
                vx = (last.x - first.x) / dt;
                vy = (last.y - first.y) / dt;
            }
        }
        const result = {
            dx: visual.x - origin.x,
            dy: visual.y - origin.y,
            vx,
            vy,
        };
        resetDesktopDrag();
        return result;
    }

    function syncDesktopViewport() {
        if (!desktopWindowOpen) return;
        const vp = desktopEngineViewport();
        if (!(vp.width >= 200 && vp.height >= 200)) return;
        if (env.lastViewport.width !== vp.width || env.lastViewport.height !== vp.height) {
            env.lastViewport = { width: vp.width, height: vp.height };
            send({ type: "viewport", width: vp.width, height: vp.height });
        }
    }

    function desktopWindowFocused() {
        if (!Windows || typeof Windows.List !== "function") return false;
        try {
            const info = (Windows.List() || []).find((w) => w && w.id === DESKTOP_WINDOW_ID);
            return !!(info && info.open && info.focused);
        } catch {
            return false;
        }
    }

    function syncDesktopPet(pet) {
        if (!desktopWindowOpen || !Windows || !desktopPos || !pet || desktopDragging) return false;
        const work = desktopWorkRect();
        const layout = desktopGeometryForPet(pet, work.x + pet.x, work.y + pet.y);
        if (!layout) return false;
        const sizeChanged =
            layout.size.width !== desktopSize.width || layout.size.height !== desktopSize.height;
        const posChanged = layout.pos.x !== desktopPos.x || layout.pos.y !== desktopPos.y;
        const localChanged =
            !desktopLocal ||
            layout.local.x !== desktopLocal.x ||
            layout.local.y !== desktopLocal.y;
        // On current official hosts every Windows.Open update (even a pure position/size
        // update) is documented to focus the auxiliary window. While the pet window is not
        // focused (user typing in the composer or another app), defer geometry-changing
        // updates so idle bubbles cannot steal focus; Windows.Changed re-applies the layout
        // once the window regains focus.
        if ((sizeChanged || posChanged) && !desktopWindowFocused()) return false;
        if (sizeChanged) desktopSize = layout.size;
        if (localChanged) desktopLocal = layout.local;
        if (posChanged) desktopPos = layout.pos;
        if (sizeChanged || posChanged) {
            try {
                Windows.Open(DESKTOP_WINDOW_ID, {
                    x: desktopPos.x,
                    y: desktopPos.y,
                    width: desktopSize.width,
                    height: desktopSize.height,
                });
            } catch (err) {
                Console.Warn("DSPet desktop window move failed:", String(err));
            }
        }
        return sizeChanged || posChanged || localChanged;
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
            const work = desktopWorkRect();
            const pet = state && Array.isArray(state.pets) ? state.pets[0] : null;
            const initial = pet ? desktopGeometryForPet(pet, work.x + pet.x, work.y + pet.y) : null;
            const width = initial ? initial.size.width : DESKTOP_DEFAULT_SIZE.width;
            const height = initial ? initial.size.height : DESKTOP_DEFAULT_SIZE.height;
            const opts = { width, height, alwaysOnTop: true, clickThrough: false };
            if (initial) {
                opts.x = initial.pos.x;
                opts.y = initial.pos.y;
            } else if (!desktopPos && display) {
                // Rune reports display geometry in physical pixels while WindowOpenOptions
                // expects logical desktop points; convert with the display scale.
                const fallbackWork = logicalWorkRect(display);
                opts.x = Math.round(fallbackWork.x + fallbackWork.w - width - 24);
                opts.y = Math.round(fallbackWork.y + 24);
            } else if (desktopPos) {
                opts.x = desktopPos.x;
                opts.y = desktopPos.y;
            }
            try {
                Windows.Open(DESKTOP_WINDOW_ID, opts);
                if (typeof opts.x === "number" && typeof opts.y === "number") {
                    desktopPos = { x: opts.x, y: opts.y };
                }
                desktopSize = { width, height };
                desktopLocal = initial ? initial.local : null;
                desktopWindowOpen = true;
                syncDesktopViewport();
                if (pet) syncDesktopPet(pet);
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
            desktopLocal = null;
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
        const normalized =
            patch.desktopPet === true ? Object.assign({}, patch, { autoRoam: false }) : patch;
        send({ type: "patch_config", patch: normalized });
        if (normalized.workSync === false) {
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
        for (const sub of serverEventSubs) {
            try {
                if (sub.connection) sub.connection.Disconnect();
            } catch {}
        }
        serverEventSubs.length = 0;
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
        } else if (id === "toggle-desktop-pet") {
            const enabled = !!(state.config && state.config.desktopPet);
            applyConfig({ desktopPet: !enabled });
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

    function handleEffect(name) {
        if (name === "open_chat") {
            openChat();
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
        if (cfg.desktopPet && cfg.autoRoam) {
            // Robustness for an older engine binary: desktop/singleton mode never roams.
            if (!desktopAutoRoamCleared) {
                desktopAutoRoamCleared = true;
                send({ type: "patch_config", patch: { autoRoam: false } });
            }
        } else if (!cfg.autoRoam) {
            desktopAutoRoamCleared = false;
        }
        if (dialogs) dialogs.onSnapshot(snapshot, prev);
        const resubscribed = ensureServerEventSubscriptions();
        if (!prev || (prev.config && prev.config.workSync !== cfg.workSync)) {
            if (!cfg.workSync) {
                clearSessionWork();
            } else {
                syncAllSessions(true);
            }
        } else if (resubscribed) {
            syncAllSessions(false);
        } else {
            const nowMs = Date.now();
            if (!desktopDragging && nowMs - lastWorkReconcileAt >= 4000) {
                lastWorkReconcileAt = nowMs;
                syncAllSessions(false);
            }
        }
        syncDesktopWindow();
        if (desktopWindowOpen) {
            syncDesktopViewport();
            const pet = state && Array.isArray(state.pets) ? state.pets[0] : null;
            if (pet) syncDesktopPet(pet);
        }
        // A snapshot mid-drag must not re-render the aux window (Rune cancels a held drag when
        // its tree rebuilds). syncDesktopPet already moved the window to the engine position.
        if (!desktopDragging) changed.Fire();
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
                handleEffect(message.name);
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
    }

    function sessionListAll() {
        try {
            return Sessions.List({ server: "*" }) || [];
        } catch {
            return [];
        }
    }

    function sessionStatusActive(status) {
        return (
            status === "thinking" ||
            status === "working" ||
            status === "organizing" ||
            status === "waiting"
        );
    }

    // Fallback driven by the host's Sessions service instead of Server.OnEvent. In singleton
    // mode the server-event subscription can detach or miss an execution start; applying the
    // current `busy`/`status` here keeps the pet from staying idle forever.
    function applySessionPresence(session) {
        if (!session || !session.id || !state || !workSyncOn()) return;
        const serverId = session.serverId || "local";
        if (session.parentId) return;
        if (!shouldTrackSession(serverId, session.id)) return;
        const entry = ensureSession(serverId, session.id, session.title);
        if (typeof session.title === "string" && session.title.trim()) {
            entry.title = session.title.trim();
        }
        const waiting =
            session.status === "waiting-permission" || session.status === "waiting-question";
        if (waiting) {
            if (entry.status !== "waiting") sendSessionWork(entry, "waiting");
            return;
        }
        if (session.busy) {
            if (entry.status === "waiting" || !sessionStatusActive(entry.status)) {
                sendSessionWork(entry, "thinking");
            }
            return;
        }
        if (sessionStatusActive(entry.status)) {
            // The execution lifecycle events normally settle these; settle here when this
            // window missed the stream so the pet returns to idle.
            sendSessionWork(entry, "idle");
        }
    }

    function syncAllSessions(force) {
        if (!state || !workSyncOn()) return;
        for (const session of sessionListAll()) {
            if (!session || !session.id) continue;
            if (session.parentId) continue;
            const serverId = session.serverId || "local";
            if (!shouldTrackSession(serverId, session.id)) continue;
            const entry = ensureSession(serverId, session.id, session.title);
            applySessionPresence(session);
            if (force && entry.status !== "idle") {
                sendSessionWork(entry, entry.status, true);
            }
        }
    }

    function bindServerEvent(sub) {
        try {
            if (sub.connection && sub.connection.Connected !== false) return true;
            if (sub.connection) {
                try {
                    sub.connection.Disconnect();
                } catch {}
                sub.connection = null;
            }
            sub.signal = Server.OnEvent(sub.prefix, { allServers: true });
            sub.connection = sub.signal.Connect(sub.handler);
            return true;
        } catch (err) {
            Console.Warn("DSPet event subscription failed:", sub.prefix, String(err));
            return false;
        }
    }

    function connectServerEvent(prefix, handler) {
        const sub = { prefix, handler, signal: null, connection: null };
        serverEventSubs.push(sub);
        bindServerEvent(sub);
        return sub;
    }

    function ensureServerEventSubscriptions() {
        let restored = false;
        for (const sub of serverEventSubs) {
            let connected = false;
            try {
                connected = !!(sub.connection && sub.connection.Connected !== false);
            } catch {
                connected = false;
            }
            if (!connected && bindServerEvent(sub)) restored = true;
        }
        return restored;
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
            { id: "dspet-work-sync", title: t("settings.workSync.title"), keywords: "work status opencode activity sync" },
            { id: "dspet-chatter-enabled", title: t("settings.chatterEnabled.title"), keywords: "chatter greeting action line sleep talk whisper non-work" },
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
                width: DESKTOP_DEFAULT_SIZE.width,
                height: DESKTOP_DEFAULT_SIZE.height,
                minWidth: 64,
                minHeight: 64,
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
        if (visible === true) {
            ensureServerEventSubscriptions();
            syncAllSessions(false);
        }
    });
    App.ReducedMotionChanged.Connect((reduced) => {
        send({ type: "patch_config", patch: { reducedMotion: reduced === true } });
    });

    Sessions.Changed.Connect((session) => {
        ensureServerEventSubscriptions();
        applySessionPresence(session);
    });

    connectServerEvent("session.execution.", onSessionEvent);
    connectServerEvent("session.tool.", onSessionEvent);
    connectServerEvent("session.reasoning.", onSessionEvent);
    connectServerEvent("permission.", onPermissionEvent);
    connectServerEvent("form.", onFormEvent);

    if (Windows && Windows.Changed && typeof Windows.Changed.Connect === "function") {
        Windows.Changed.Connect((id) => {
            if (id !== DESKTOP_WINDOW_ID || !desktopWindowOpen) return;
            ensureServerEventSubscriptions();
            const focused = desktopWindowFocused();
            if (focused) {
                const pet = state && Array.isArray(state.pets) ? state.pets[0] : null;
                if (pet && syncDesktopPet(pet)) {
                    try {
                        changed.Fire();
                    } catch {}
                }
            }
            if (!menu || !menu.isDesktopOpen || !menu.isDesktopOpen()) return;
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
