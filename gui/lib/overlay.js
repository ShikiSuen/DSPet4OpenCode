// Renders the always-on-top pet layer inside the window.overlay shell slot:
// HEVC-alpha MOV clips on macOS (ui.video) / animated WebP on other platforms
// (ui.image), speech/status bubbles, hover name tag, and pointer input.

function clamp(value, min, max) {
    if (max < min) return min;
    return Math.min(max, Math.max(min, value));
}

function charWidth(ch, fontSize) {
    const code = ch.codePointAt(0) || 0;
    if (code > 0x2e7f) return fontSize; // CJK and full-width punctuation
    if (ch === " ") return fontSize * 0.32;
    if (/[ilI.,:;'!|]/.test(ch)) return fontSize * 0.3;
    if (/[MW@#%&]/.test(ch)) return fontSize * 0.82;
    return fontSize * 0.56;
}

function isWide(ch) {
    const code = ch.codePointAt(0) || 0;
    return code > 0x2e7f;
}

function estimateBubble(text, fontSize, maxInner) {
    const paragraphs = String(text || "").split(/\r?\n/);
    let lines = 0;
    let widest = 0;
    for (const para of paragraphs) {
        // Greedy word wrap for space-separated scripts; per-character wrap for CJK.
        let lineWidth = 0;
        let index = 0;
        while (index < para.length) {
            let tokenWidth = 0;
            if (isWide(para[index]) || para[index] === " ") {
                tokenWidth = charWidth(para[index], fontSize);
                index += 1;
            } else {
                while (index < para.length && !isWide(para[index]) && para[index] !== " ") {
                    tokenWidth += charWidth(para[index], fontSize);
                    index += 1;
                }
                // Keep trailing spaces with the word so the measured width includes
                // inter-word spacing; Rune breaks lines at those spaces.
                while (index < para.length && para[index] === " ") {
                    tokenWidth += charWidth(para[index], fontSize);
                    index += 1;
                }
            }
            if (lineWidth > 0 && lineWidth + tokenWidth > maxInner) {
                widest = Math.max(widest, lineWidth);
                lines += 1;
                lineWidth = tokenWidth;
            } else {
                lineWidth += tokenWidth;
            }
        }
        widest = Math.max(widest, lineWidth);
        lines += 1;
    }
    return { lines: Math.max(1, lines), widest: Math.min(maxInner, Math.ceil(widest)) };
}

const HIT_COLS = 16;
const HIT_ROWS = 12;
const hitGridCache = new Map();

function parseHitRows(rows) {
    if (typeof rows !== "string" || rows.length !== (HIT_COLS / 4) * HIT_ROWS) return null;
    const rects = [];
    for (let y = 0; y < HIT_ROWS; y++) {
        const bits = parseInt(rows.slice(y * 4, y * 4 + 4), 16);
        let x = 0;
        while (x < HIT_COLS) {
            if ((bits & (1 << x)) === 0) {
                x += 1;
                continue;
            }
            const x0 = x;
            while (x < HIT_COLS && (bits & (1 << x)) !== 0) x += 1;
            rects.push([x0, y, x, y + 1]);
        }
    }
    return rects;
}

function petHitRects(pet, anim, animations) {
    const def = animations ? animations[anim] : null;
    const rows = def && typeof def.hitRows === "string" ? def.hitRows : "";
    let grid = hitGridCache.get(rows);
    if (grid === undefined) {
        grid = parseHitRows(rows);
        hitGridCache.set(rows, grid);
    }
    if (!grid || grid.length === 0) {
        return [{ left: 0, top: 0, w: pet.w, h: pet.h }];
    }
    return grid.map(([x0, y0, x1, y1]) => ({
        left: (pet.w * x0) / HIT_COLS,
        top: (pet.h * y0) / HIT_ROWS,
        w: (pet.w * (x1 - x0)) / HIT_COLS,
        h: (pet.h * (y1 - y0)) / HIT_ROWS,
    }));
}

function bubbleColor(kind) {
    switch (kind) {
        case "thought":
            return "status-info";
        case "status":
            return "accent";
        case "decision":
            return "#ffffffff";
        case "reminder":
            return "status-warning";
        case "sleep":
            return "status-info";
        case "refuse":
            return "text-weaker";
        case "todo":
            return "status-success";
        case "chat":
        case "speech":
        default:
            return "accent";
    }
}

function bubbleTextColor(kind) {
    // Decision bubbles use the same theme-aware text color as standard bubbles; the orange
    // tint is laid over the standard bubble surface below.
    return "text-strong";
}

function bubbleFill(kind) {
    return kind === "decision" ? "#ff8c00bf" : "surface-2";
}

function bubbleBorder(kind) {
    return kind === "decision" ? "#ffb24dcc" : "border-base";
}

function bubbleDecisionUnderlay(kind) {
    // A decision bubble keeps its translucent orange tint, but sits on the same theme-aware
    // surface as an ordinary bubble so it reads correctly in both light and dark modes.
    return kind === "decision" ? "surface-2" : null;
}

function bubbleTailNode(ui, bubble, bubbleW, bubbleH, left, top, pet) {
    const fill = bubbleFill(bubble.kind);
    const border = bubbleBorder(bubble.kind);
    const underlay = bubbleDecisionUnderlay(bubble.kind);
    const petCenterX = pet.x + pet.w / 2;
    const petCenterY = pet.y + pet.h / 2;
    const bubbleRight = left + bubbleW;
    const bubbleBottom = top + bubbleH;
    const dx = petCenterX < left ? petCenterX - left : petCenterX > bubbleRight ? petCenterX - bubbleRight : 0;
    const dy = petCenterY < top ? petCenterY - top : petCenterY > bubbleBottom ? petCenterY - bubbleBottom : 0;
    let direction;
    if (dx === 0 && dy === 0) {
        const ox = petCenterX - (left + bubbleW / 2);
        const oy = petCenterY - (top + bubbleH / 2);
        if (Math.abs(oy) >= Math.abs(ox)) direction = oy >= 0 ? "down" : "up";
        else direction = ox >= 0 ? "right" : "left";
    } else if (Math.abs(dy) >= Math.abs(dx)) {
        direction = dy > 0 ? "down" : "up";
    } else {
        direction = dx > 0 ? "right" : "left";
    }

    // The tail is an outlined spike drawn with ui.canvas so the outline really
    // comes out of the bubble toward the pet instead of being a detached diamond.
    const vertical = direction === "down" || direction === "up";
    const halfBase = vertical ? 8 : 6;
    const cross = 20;
    const along = 13;
    const center = cross / 2;
    const extend = 10;
    const t = 1 / (extend + 1); // 1px overlap inside the body, then 10px outside.
    const lo = center - halfBase * (1 - t);
    const hi = center + halfBase * (1 - t);
    let pin;
    let w;
    let h;
    let polygon;
    let outline;
    if (direction === "down") {
        const anchor = clamp(petCenterX - left, Math.min(20, bubbleW / 2), Math.max(Math.min(20, bubbleW / 2), bubbleW - Math.min(20, bubbleW / 2)));
        w = cross;
        h = along;
        pin = { left: anchor - cross / 2, top: bubbleH - 2 };
        polygon = [[center - halfBase, 1], [center + halfBase, 1], [center, 12]];
        outline = [[lo, 2], [center, 12], [hi, 2]];
    } else if (direction === "up") {
        const anchor = clamp(petCenterX - left, Math.min(20, bubbleW / 2), Math.max(Math.min(20, bubbleW / 2), bubbleW - Math.min(20, bubbleW / 2)));
        w = cross;
        h = along;
        pin = { left: anchor - cross / 2, top: -11 };
        polygon = [[center - halfBase, 12], [center + halfBase, 12], [center, 1]];
        outline = [[lo, 11], [center, 1], [hi, 11]];
    } else if (direction === "left") {
        const margin = Math.min(18, bubbleH / 2);
        const anchor = clamp(petCenterY - top, margin, Math.max(margin, bubbleH - margin));
        w = along;
        h = cross;
        pin = { left: -11, top: anchor - cross / 2 };
        polygon = [[12, center - halfBase], [12, center + halfBase], [1, center]];
        outline = [[11, lo], [1, center], [11, hi]];
    } else {
        const margin = Math.min(18, bubbleH / 2);
        const anchor = clamp(petCenterY - top, margin, Math.max(margin, bubbleH - margin));
        w = along;
        h = cross;
        pin = { left: bubbleW - 2, top: anchor - cross / 2 };
        polygon = [[1, center - halfBase], [1, center + halfBase], [12, center]];
        outline = [[2, lo], [12, center], [2, hi]];
    }
    const shapes = [];
    if (underlay) {
        shapes.push({ kind: "polygon", points: polygon, fill: underlay });
    }
    shapes.push(
        { kind: "polygon", points: polygon, fill },
        { kind: "polyline", points: outline, color: border, width: 1, cap: "round", join: "round" }
    );
    return ui.canvas({
        key: "bubble-tail",
        pin,
        w,
        h,
        viewBox: [w, h],
        shapes,
    });
}

function createOverlay(env) {
    const { ui, t } = env;
    const clips = new Map();
    const pendingClips = new Map();
    const imageClips = new Map();

    function desktopMode() {
        return typeof env.desktopWindowMode === "function" && env.desktopWindowMode() === true;
    }

    function petShadowStyle() {
        const state = env.getState();
        const style = state && state.config ? state.config.petShadow : "";
        return style === "drop" || style === "none" ? style : "blob";
    }

    function mediaShadow() {
        // `drop` relies on the host's media alpha-silhouette shadow support; until the upstream
        // feature request is implemented the host ignores/does not draw this shadow.
        return !desktopMode() && petShadowStyle() === "drop" ? "floating" : undefined;
    }

    function previewFile() {
        return (env.catalog && env.catalog.preview) || "assets/preview/idle_breathe.webp";
    }

    function videoMode() {
        return typeof env.useVideo === "function" ? env.useVideo() === true : true;
    }

    function webpFileFor(pet) {
        const anim = env.catalog && env.catalog.animations && env.catalog.animations[pet.anim];
        if (anim && typeof anim.webp === "string" && anim.webp) return anim.webp;
        return String(pet.file || "").replace(/\.mov$/i, ".webp");
    }

    function releaseClip(petId) {
        const current = clips.get(petId);
        if (current) {
            clips.delete(petId);
            env.releaseVideo(current.handle);
        }
        const pending = pendingClips.get(petId);
        if (pending) {
            pendingClips.delete(petId);
            env.releaseVideo(pending.handle);
        }
    }

    function releaseVideoClips() {
        for (const petId of Array.from(clips.keys())) releaseClip(petId);
        for (const petId of Array.from(pendingClips.keys())) releaseClip(petId);
    }

    function releaseAllClips() {
        releaseVideoClips();
        imageClips.clear();
    }

    function clipMatches(clip, pet) {
        return !!(clip && clip.token === pet.animToken && clip.file === pet.file);
    }

    function ensureClip(pet) {
        const rate = typeof env.videoRate === "function" ? env.videoRate() : 2;
        const current = clips.get(pet.id);
        if (clipMatches(current, pet)) {
            if (current.rate !== rate) {
                if (typeof env.setVideoRate === "function") env.setVideoRate(current.handle, rate);
                current.rate = rate;
            }
            return Object.assign({}, current, {
                status: env.videoStatus(current.handle),
                pendingKey: "",
            });
        }
        let pending = pendingClips.get(pet.id);
        if (!clipMatches(pending, pet)) {
            if (pending) env.releaseVideo(pending.handle);
            const handle = env.openVideo(pet.file);
            if (handle == null) {
                pendingClips.delete(pet.id);
                if (current) {
                    return Object.assign({}, current, {
                        status: env.videoStatus(current.handle),
                        pendingKey: "",
                    });
                }
                return null;
            }
            pending = { token: pet.animToken, file: pet.file, handle, rate };
            pendingClips.set(pet.id, pending);
        }
        if (pending.rate !== rate) {
            if (typeof env.setVideoRate === "function") env.setVideoRate(pending.handle, rate);
            pending.rate = rate;
        }
        const pendingStatus = env.videoStatus(pending.handle);
        const ready = pendingStatus === "ready" || pendingStatus === "playing" || pendingStatus === "ended";
        if (ready) {
            if (current) env.releaseVideo(current.handle);
            pendingClips.delete(pet.id);
            clips.set(pet.id, pending);
            return Object.assign({}, pending, { status: pendingStatus, pendingKey: "" });
        }
        if (pendingStatus === "failed") {
            if (current) {
                env.releaseVideo(pending.handle);
                pendingClips.delete(pet.id);
                return Object.assign({}, current, {
                    status: env.videoStatus(current.handle),
                    pendingKey: "",
                });
            }
            pendingClips.delete(pet.id);
            clips.set(pet.id, pending);
            return Object.assign({}, pending, { status: pendingStatus, pendingKey: "" });
        }
        // Keep the previous clip on screen until the new video is ready; rendering the
        // still-loading handle would replace the pet with its static poster (or nothing).
        if (current) {
            return Object.assign({}, current, {
                status: env.videoStatus(current.handle),
                pendingKey: pending.token + ":" + pending.file + ":" + pendingStatus,
            });
        }
        return Object.assign({}, pending, {
            status: pendingStatus,
            pendingKey: pending.token + ":" + pending.file + ":" + pendingStatus,
        });
    }

    function imagePet(pet) {
        const targetFile = webpFileFor(pet);
        const target = env.image(targetFile);
        const prev = imageClips.get(pet.id);
        if (target.status === "loaded") {
            const shown = { token: pet.animToken, file: targetFile, imageId: target.id };
            imageClips.set(pet.id, shown);
            return Object.assign({}, pet, {
                videoId: null,
                videoStatus: "off",
                renderedToken: shown.token,
                imageId: shown.imageId,
                imageStatus: target.status,
                mediaPending: "",
            });
        }
        if (prev) {
            const old = env.image(prev.file);
            if (old.status !== "failed") {
                imageClips.set(pet.id, {
                    token: prev.token,
                    file: prev.file,
                    imageId: old.id,
                });
                return Object.assign({}, pet, {
                    videoId: null,
                    videoStatus: "off",
                    renderedToken: prev.token,
                    imageId: old.id,
                    imageStatus: old.status,
                    mediaPending: target.id + ":" + target.status + ":" + pet.animToken,
                });
            }
            imageClips.delete(pet.id);
        }
        // First load (or a broken previous image): show the lightweight preview until the
        // requested clip finishes decoding instead of an empty transparent frame.
        const placeholder = env.image(previewFile());
        return Object.assign({}, pet, {
            videoId: null,
            videoStatus: "off",
            renderedToken: 0,
            imageId: placeholder.id,
            imageStatus: placeholder.status,
            mediaPending: target.id + ":" + target.status + ":" + pet.animToken,
        });
    }

    function viewport() {
        return env.lastViewport;
    }

    function handleDrag(ev, petId, hitAnim) {
        const phase = ev.phase;
        const dx = typeof ev.dx === "number" ? ev.dx : 0;
        const dy = typeof ev.dy === "number" ? ev.dy : 0;
        const desktop = desktopMode();
        if (phase === "down") {
            env.drag = { petId, moved: false, travel: 0, hitAnim: hitAnim || "" };
            if (desktop && typeof env.beginDesktopDrag === "function") env.beginDesktopDrag(ev.x, ev.y);
            env.send({ type: "pointer", petId, event: { phase: "drag_down", dx: desktop ? 0 : dx, dy: desktop ? 0 : dy } });
            return;
        }
        if (!env.drag || env.drag.petId !== petId) return;
        if (phase === "move") {
            if (desktop) {
                // Drive the aux window and spring in JS; do not send drag_move to the engine.
                // Any sidecar response runs script code and legacy-redraws the aux window on top
                // of this gesture callback, rebuilding its tree mid-drag and cancelling Rune's
                // held drag.
                env.drag.travel = (env.drag.travel || 0) + Math.abs(dx) + Math.abs(dy);
                if (env.drag.travel > 4) env.drag.moved = true;
                if (typeof env.desktopDragMove === "function") env.desktopDragMove(dx, dy);
            } else {
                if (Math.abs(dx) + Math.abs(dy) > 4) env.drag.moved = true;
                env.send({ type: "pointer", petId, event: { phase: "drag_move", dx, dy } });
            }
            return;
        }
        if (phase === "up") {
            if (desktop && Math.abs(dx) + Math.abs(dy) > 4) env.drag.moved = true;
            const moved = env.drag.moved;
            let releaseDx = dx;
            let releaseDy = dy;
            let releaseVx;
            let releaseVy;
            if (desktop) {
                const release =
                    typeof env.desktopDragRelease === "function" ? env.desktopDragRelease(dx, dy) : null;
                if (release) {
                    releaseDx = release.dx;
                    releaseDy = release.dy;
                    releaseVx = release.vx;
                    releaseVy = release.vy;
                } else {
                    releaseDx = 0;
                    releaseDy = 0;
                }
            }
            env.drag = null;
            if (moved) env.suppressClickUntil = Date.now() + 320;
            env.send({
                type: "pointer",
                petId,
                event: {
                    phase: "drag_up",
                    dx: releaseDx,
                    dy: releaseDy,
                    cancelled: ev.cancelled === true,
                    snap: desktop ? true : undefined,
                    vx: desktop ? releaseVx : undefined,
                    vy: desktop ? releaseVy : undefined,
                },
            });
        }
    }

    function petShadowNode(pet, width, height) {
        if (desktopMode() || width <= 0 || height <= 0) return null;
        const x = clamp(pet.x, 0, Math.max(0, width - pet.w));
        const y = clamp(pet.y, 0, Math.max(0, height - pet.h));
        return ui.canvas({
            key: "dspet-pet-shadow-" + pet.id,
            pin: { left: x + pet.w * 0.18, top: y + pet.h * 0.8 },
            w: pet.w * 0.64,
            h: pet.h * 0.16,
            viewBox: [100, 100],
            shapes: [
                {
                    kind: "circle",
                    center: [50, 50],
                    radius: 50,
                    gradient: {
                        kind: "radial",
                        center: [50, 50],
                        radius: 50,
                        stops: [
                            { offset: 0, color: "#00000059" },
                            { offset: 0.55, color: "#00000033" },
                            { offset: 1, color: "#00000000" },
                        ],
                    },
                },
            ],
        });
    }

    function petNode(view, pet, width, height) {
        const x = width > 0 ? clamp(pet.x, 0, Math.max(0, width - pet.w)) : pet.x;
        const y = height > 0 ? clamp(pet.y, 0, Math.max(0, height - pet.h)) : pet.y;
        const cursor = pet.behavior === "dragging" ? "grabbing" : "grab";
        const desktop = desktopMode();
        const frozenAnim =
            env.drag && env.drag.petId === pet.id && typeof env.drag.hitAnim === "string" && env.drag.hitAnim
                ? env.drag.hitAnim
                : "";
        const hitAnim = frozenAnim || pet.anim;
        const onPress = view.Handler(() => {
            if (Date.now() < env.suppressClickUntil) return;
            env.send({ type: "pointer", petId: pet.id, event: { phase: "click" } });
        });
        const onDrag = view.Handler((ev) => handleDrag(ev, pet.id, hitAnim));
        const onHover = view.Handler((ev) => {
            if (ev.entered) {
                env.setHovered(pet.id);
            } else if (env.getHovered() === pet.id) {
                env.setHovered(null);
            }
        });
        const media =
            pet.videoId != null
                ? ui.video({
                      key: "dspet-clip-" + pet.id + "-" + (pet.renderedToken != null ? pet.renderedToken : pet.animToken),
                      video: pet.videoId,
                      poster: previewFile(),
                      w: pet.w,
                      h: pet.h,
                      fit: "contain",
                      shadow: mediaShadow(),
                      playing: true,
                      muted: true,
                      loop: true,
                  })
                : ui.image({
                      key: "dspet-clip-image-" + pet.id + "-" + (pet.renderedToken != null ? pet.renderedToken : pet.animToken),
                      image: pet.imageId,
                      w: pet.w,
                      h: pet.h,
                      fit: "contain",
                      shadow: mediaShadow(),
                  });
        // The host's onDrag handler only runs on standard nodes such as ui.box (ui.frame
        // drops it), while onContextMenu exists only on ui.frame. Nest them: the outer
        // frame handles right-clicks and transforms, the inner silhouette boxes handle
        // press/drag/hover. In both the desktop window and the in-window overlay, only the
        // sprite's alpha silhouette cells are interactive so transparent pixels do not
        // intercept clicks meant for other UI or windows underneath.
        const children = [];
        children.push(ui.box({ key: "dspet-clip-box-" + pet.id, w: "full", h: "full" }, [media]));
        const rects = petHitRects(
            pet,
            hitAnim,
            env.catalog && env.catalog.animations ? env.catalog.animations : null
        );
        rects.forEach((rect, index) => {
            children.push(
                ui.box(
                    {
                        key: "dspet-hit-" + pet.id + "-" + index,
                        pin: { left: rect.left, top: rect.top },
                        w: rect.w,
                        h: rect.h,
                        cursor,
                        onPress,
                        onDrag,
                        onHover,
                    },
                    []
                )
            );
        });
        return ui.frame(
            {
                key: "dspet-pet-" + pet.id,
                pin: { left: x, top: y },
                w: pet.w,
                h: pet.h,
                rotate: pet.rotate || 0,
                scale: pet.scale || 1,
                role: "button",
                label: pet.name,
                onContextMenu: view.Handler((ev) => {
                    const point = {
                        x: typeof ev.x === "number" ? ev.x : x + pet.w / 2,
                        y: typeof ev.y === "number" ? ev.y : y + pet.h / 2,
                    };
                    env.openContextMenu(pet.id, point.x, point.y);
                }),
            },
            children
        );
    }

    function workRowColor(row) {
        switch (row.status) {
            case "waiting":
                return row.kind === "decision" ? "#ffffffff" : "status-warning";
            case "working":
            case "organizing":
                return "accent";
            case "thinking":
                return "status-info";
            case "success":
                return "status-success";
            case "error":
                return "status-danger";
            default:
                return "accent";
        }
    }

    function measureWorkVstackBox(pet, state, availableWidth) {
        const bubble = pet.bubble;
        const work = state && state.work;
        if (!bubble || !work || !Array.isArray(work.rows) || work.rows.length === 0) return null;
        if (bubble.kind !== "status" && bubble.kind !== "decision") return null;
        const rows = work.rows.slice(0, 4);
        const busyCount = typeof work.busyCount === "number" ? work.busyCount : 0;
        const showFooter = busyCount > 4;
        const maxBubbleByWindow = Math.max(140, Math.min(availableWidth - 16, 340));
        const minW = Math.min(220, maxBubbleByWindow);
        const bubbleW = clamp(pet.w * 1.35, minW, maxBubbleByWindow);
        const padX = 12;
        const padY = 9;
        const innerW = Math.max(80, bubbleW - padX * 2);
        const titleH = 16;
        const bodyLineH = 15;
        const rowGap = 5;
        const sepH = 1;
        const footerH = 15;
        let contentH = 0;
        for (const row of rows) {
            const body = String(row.text || "").trim();
            const lines = body ? Math.min(2, estimateBubble(body, 11, innerW).lines) : 0;
            contentH += titleH + (lines > 0 ? rowGap + lines * bodyLineH : 0);
        }
        contentH += Math.max(0, rows.length - 1) * (sepH + rowGap * 2);
        if (showFooter) contentH += sepH + rowGap * 2 + footerH;
        return { w: bubbleW, h: Math.max(40, padY * 2 + contentH) };
    }

    function measurePlainBubbleBox(pet, bubble, availableWidth) {
        const fontSize = clamp(Math.round(pet.w * 0.056), 13, 16);
        const lineHeight = Math.round(fontSize * 1.38);
        const dotSize = 6;
        const maxBubbleByWindow = Math.max(140, Math.min(availableWidth - 16, 320));
        const maxW = Math.min(clamp(pet.w * 1.2, 230, 320), maxBubbleByWindow);
        const basePadX = 12;
        const baseDotLead = 12;
        const baseDotSpace = 15;
        const basePadSum = basePadX + baseDotLead + baseDotSpace;
        const probe = estimateBubble(bubble.text, fontSize, Math.max(80, maxW - basePadSum - 2));
        const multi = probe.lines > 1;
        const padX = multi ? 18 : basePadX;
        const dotLead = multi ? 16 : baseDotLead;
        const gap = multi ? 10 : 8;
        const dotSpace = multi ? dotSize + gap : baseDotSpace;
        const padSum = padX + dotLead + dotSpace;
        const padY = multi ? 12 : 8;
        const extraW = multi ? 8 : 6;
        const metrics = multi ? estimateBubble(bubble.text, fontSize, Math.max(80, maxW - padSum - 2)) : probe;
        return {
            w: clamp(metrics.widest + padSum + extraW, 128, maxW),
            h: Math.max(36, metrics.lines * lineHeight + padY * 2 + 2),
        };
    }

    function desktopBubbleSize(pet, availableWidth) {
        const state = env.getState();
        if (!state || !pet || !pet.bubble) return null;
        const width = Math.max(160, Number.isFinite(availableWidth) ? availableWidth : 460);
        return measureWorkVstackBox(pet, state, width) || measurePlainBubbleBox(pet, pet.bubble, width);
    }

    function workVstackNode(pet, state, width, height) {
        const bubble = pet.bubble;
        const work = state && state.work;
        if (!bubble || !work || !Array.isArray(work.rows) || work.rows.length === 0) return null;
        if (bubble.kind !== "status" && bubble.kind !== "decision") return null;
        const rows = work.rows.slice(0, 4);
        const busyCount = typeof work.busyCount === "number" ? work.busyCount : 0;
        const showFooter = busyCount > 4;
        const maxBubbleByWindow = Math.max(140, Math.min(width - 16, 340));
        const minW = Math.min(220, maxBubbleByWindow);
        const bubbleW = clamp(pet.w * 1.35, minW, maxBubbleByWindow);
        const padX = 12;
        const padY = 9;
        const innerW = Math.max(80, bubbleW - padX * 2);
        const titleSize = 12;
        const titleH = 16;
        const bodySize = 11;
        const bodyLineH = 15;
        const rowGap = 5;
        const sepH = 1;
        const footerH = 15;
        let contentH = 0;
        const measured = rows.map((row) => {
            const title = String(row.title || "").trim() || String(row.id || "") || t("state.working");
            const body = String(row.text || "").trim();
            const lines = body ? Math.min(2, estimateBubble(body, bodySize, innerW).lines) : 0;
            const rowH = titleH + (lines > 0 ? rowGap + lines * bodyLineH : 0);
            contentH += rowH;
            return { row, title, body, rowH };
        });
        contentH += Math.max(0, rows.length - 1) * (sepH + rowGap * 2);
        if (showFooter) contentH += sepH + rowGap * 2 + footerH;
        const bubbleH = Math.max(40, padY * 2 + contentH);
        const petCenterX = pet.x + pet.w / 2;
        const left = clamp(petCenterX - bubbleW / 2, 8, Math.max(8, width - bubbleW - 8));
        const aboveTop = pet.y - bubbleH - 10;
        const belowTop = pet.y + pet.h + 10;
        const safeTop = Math.min(44, Math.max(8, height * 0.06));
        let top;
        if (aboveTop >= safeTop) {
            top = aboveTop;
        } else if (belowTop + bubbleH <= height - 8) {
            top = belowTop;
        } else {
            top = clamp(aboveTop, 8, Math.max(8, height - bubbleH - 8));
        }
        const kind = rows.some((row) => row.kind === "decision") ? "decision" : "status";
        const fill = bubbleFill(kind);
        const border = bubbleBorder(kind);
        const underlay = bubbleDecisionUnderlay(kind);
        const titleColor = bubbleTextColor(kind);
        const bodyColor = "text-base";
        const sepColor = kind === "decision" ? "#ffffff33" : "border-weak";
        const children = [];
        measured.forEach((item, index) => {
            if (index > 0) {
                children.push(
                    ui.box({
                        key: "work-row-sep-" + index,
                        w: "full",
                        h: sepH,
                        fill: sepColor,
                    })
                );
            }
            const parts = [
                ui.row({ key: "work-row-head-" + index, w: "full", gap: 6, align: "center" }, [
                    ui.box({
                        key: "work-row-dot-" + index,
                        w: 5,
                        h: 5,
                        radius: 2.5,
                        fill: workRowColor(item.row),
                    }),
                    ui.text(item.title, {
                        key: "work-row-title-" + index,
                        size: titleSize,
                        lineHeight: titleH,
                        weight: "bold",
                        color: titleColor,
                        w: innerW - 11,
                        noWrap: true,
                        truncate: true,
                    }),
                ]),
            ];
            if (item.body) {
                parts.push(
                    ui.text(item.body, {
                        key: "work-row-body-" + index,
                        size: bodySize,
                        lineHeight: bodyLineH,
                        color: bodyColor,
                        w: innerW,
                        wrap: true,
                        maxLines: 2,
                    })
                );
            }
            children.push(ui.col({ key: "work-row-" + index, w: "full", gap: rowGap }, parts));
        });
        if (showFooter) {
            children.push(
                ui.box({
                    key: "work-footer-sep",
                    w: "full",
                    h: sepH,
                    fill: sepColor,
                }),
                ui.text(t("work.runningSessions", { count: busyCount }), {
                    key: "work-footer",
                    size: 11,
                    lineHeight: footerH,
                    weight: "semibold",
                    color: "text-weak",
                    w: innerW,
                    noWrap: true,
                    truncate: true,
                })
            );
        }
        const tail = bubbleTailNode(ui, { kind }, bubbleW, bubbleH, left, top, pet);
        const body = ui.box(
            {
                key: "bubble-body",
                pin: { left: 0, top: 0 },
                w: bubbleW,
                h: bubbleH,
                fill,
                border,
                borderWidth: 1,
                radius: 12,
                shadow: desktopMode() ? undefined : "floating",
                px: padX,
                py: padY,
            },
            [ui.col({ key: "work-vstack", w: "full", h: "full", gap: rowGap }, children)]
        );
        const layers = [];
        if (underlay) {
            layers.push(
                ui.box({
                    key: "bubble-underlay",
                    pin: { left: 0, top: 0 },
                    w: bubbleW,
                    h: bubbleH,
                    fill: underlay,
                    radius: 12,
                })
            );
        }
        layers.push(body, tail);
        return ui.box(
            {
                key: "dspet-bubble-" + pet.id + "-" + bubble.id,
                pin: { left, top },
                w: bubbleW,
                h: bubbleH,
            },
            layers
        );
    }

    function bubbleNode(pet, state, width, height) {
        const vstack = workVstackNode(pet, state, width, height);
        if (vstack) return vstack;
        const bubble = pet.bubble;
        if (!bubble) return null;
        const fontSize = clamp(Math.round(pet.w * 0.056), 13, 16);
        const lineHeight = Math.round(fontSize * 1.38);
        const dotSize = 6;
        const maxBubbleByWindow = Math.max(140, Math.min(width - 16, 320));
        const maxW = Math.min(clamp(pet.w * 1.2, 230, 320), maxBubbleByWindow);
        // Single-line bubbles already read well. Wrapped bubbles look cramped with the
        // same padding, so they get extra inner padding and a slightly wider dot lead;
        // the bubble grows by the same amount, keeping the text’s line breaks stable.
        const basePadX = 12;
        const baseDotLead = 12;
        const baseDotSpace = 15;
        const basePadSum = basePadX + baseDotLead + baseDotSpace;
        const probe = estimateBubble(bubble.text, fontSize, Math.max(80, maxW - basePadSum - 2));
        const multi = probe.lines > 1;
        const padX = multi ? 18 : basePadX;
        const dotLead = multi ? 16 : baseDotLead;
        const gap = multi ? 10 : 8;
        const dotSpace = multi ? dotSize + gap : baseDotSpace;
        const padSum = padX + dotLead + dotSpace;
        const padY = multi ? 12 : 8;
        const extraW = multi ? 8 : 6;
        const metrics = multi ? estimateBubble(bubble.text, fontSize, Math.max(80, maxW - padSum - 2)) : probe;
        const bubbleW = clamp(metrics.widest + padSum + extraW, 128, maxW);
        const bubbleH = Math.max(36, metrics.lines * lineHeight + padY * 2 + 2);
        const petCenterX = pet.x + pet.w / 2;
        const left = clamp(petCenterX - bubbleW / 2, 8, Math.max(8, width - bubbleW - 8));
        const aboveTop = pet.y - bubbleH - 10;
        const belowTop = pet.y + pet.h + 10;
        const safeTop = Math.min(44, Math.max(8, height * 0.06));
        let top;
        if (aboveTop >= safeTop) {
            top = aboveTop;
        } else if (belowTop + bubbleH <= height - 8) {
            top = belowTop;
        } else {
            top = clamp(aboveTop, 8, Math.max(8, height - bubbleH - 8));
        }
        const tail = bubbleTailNode(ui, bubble, bubbleW, bubbleH, left, top, pet);
        const body = ui.box(
            {
                key: "bubble-body",
                pin: { left: 0, top: 0 },
                w: bubbleW,
                h: bubbleH,
                fill: bubbleFill(bubble.kind),
                border: bubbleBorder(bubble.kind),
                borderWidth: 1,
                radius: 12,
                shadow: desktopMode() ? undefined : "floating",
                pl: dotLead,
                pr: padX,
                py: padY,
            },
            [
                ui.row({ key: "bubble-row", w: "full", h: "full", gap, align: "center" }, [
                    ui.box({
                        key: "bubble-dot",
                        w: dotSize,
                        h: dotSize,
                        radius: dotSize / 2,
                        fill: bubbleColor(bubble.kind),
                    }),
                    ui.text(bubble.text, {
                        key: "bubble-text",
                        size: fontSize,
                        lineHeight,
                        color: bubbleTextColor(bubble.kind),
                        w: Math.max(60, bubbleW - padSum - 2),
                        wrap: true,
                        maxLines: 8,
                    }),
                ]),
            ]
        );
        const layers = [];
        const underlay = bubbleDecisionUnderlay(bubble.kind);
        if (underlay) {
            layers.push(
                ui.box({
                    key: "bubble-underlay",
                    pin: { left: 0, top: 0 },
                    w: bubbleW,
                    h: bubbleH,
                    fill: underlay,
                    radius: 12,
                })
            );
        }
        layers.push(body, tail);
        return ui.box(
            {
                key: "dspet-bubble-" + pet.id + "-" + bubble.id,
                pin: { left, top },
                w: bubbleW,
                h: bubbleH,
            },
            layers
        );
    }

    function statusSuffix(pet, state) {
        if (pet.sleeping) return t("state.sleeping");
        if (pet.behavior === "dragging" || pet.behavior === "thrown") return t("state.dragging");
        if (pet.behavior === "working") {
            const status = state.work && state.work.status;
            if (status === "thinking") return t("state.thinking");
            if (status === "waiting") return t("state.waiting");
            return t("state.working");
        }
        return "";
    }

    function nameTag(view, pet, state, width, height) {
        const suffix = statusSuffix(pet, state);
        const text = suffix ? pet.name + " · " + suffix : pet.name;
        const fontSize = 11;
        let textW = 0;
        for (const ch of text) textW += charWidth(ch, fontSize);
        const w = clamp(Math.ceil(textW) + 24, 56, Math.min(280, Math.max(120, width - 16)));
        const h = 22;
        const cx = clamp(pet.x + pet.w / 2, w / 2 + 6, Math.max(w / 2 + 6, width - w / 2 - 6));
        const below = pet.y + pet.h + 8;
        const top = below + h <= height - 6 ? below : Math.max(6, pet.y - h - 8);
        return ui.box(
            {
                key: "dspet-name-tag",
                pin: { left: cx - w / 2, top },
                w,
                h,
                px: 10,
                radius: 11,
                fill: "surface-2",
                border: "border-base",
                borderWidth: 1,
                shadow: desktopMode() ? undefined : "raised",
                align: "center",
                justify: "center",
            },
            [ui.text(text, { key: "dspet-name-tag-text", size: fontSize, color: "text-base", noWrap: true, truncate: true })]
        );
    }

    function render(view, props) {
        const width = props && typeof props.width === "number" && props.width > 0 ? props.width : 0;
        const height = props && typeof props.height === "number" && props.height > 0 ? props.height : 0;
        if (width > 0 && height > 0) {
            let vpWidth = width;
            let vpHeight = height;
            if (desktopMode() && typeof env.desktopEngineViewport === "function") {
                const vp = env.desktopEngineViewport();
                if (vp && typeof vp.width === "number" && typeof vp.height === "number" && vp.width > 0 && vp.height > 0) {
                    vpWidth = vp.width;
                    vpHeight = vp.height;
                }
            }
            const last = viewport();
            if (last.width !== vpWidth || last.height !== vpHeight) {
                env.lastViewport = { width: vpWidth, height: vpHeight };
                // Send synchronously: an auxiliary desktop window renders outside the
                // main window's task queue, where task.defer callbacks do not run.
                env.send({ type: "viewport", width: vpWidth, height: vpHeight });
            }
        }
        const state = env.getState();
        if (!state || !state.config.visible || !state.pets || state.pets.length === 0) {
            releaseAllClips();
            return null;
        }
        const vw = width > 0 ? width : env.lastViewport.width;
        const vh = height > 0 ? height : env.lastViewport.height;
        const hoverVersion = env.hoverChanged.Version();
        const dragKey = env.drag ? env.drag.petId + ":" + (env.drag.moved ? "1" : "0") : "";
        // macOS plays HEVC-alpha MOV through managed Video handles; other platforms
        // use animated WebP through Images. Include async media status in the memo
        // version so loading/failure fallbacks can redraw.
        const useVideo = videoMode();
        if (!useVideo) releaseVideoClips();
        const desktop =
            desktopMode();
        const desktopLocal =
            desktop && typeof env.desktopPetLocal === "function" ? env.desktopPetLocal() : null;
        const desktopRotate =
            desktop && typeof env.desktopPetRotate === "function" ? env.desktopPetRotate() : null;
        const pets = state.pets.map((pet, index) => {
            const positioned =
                desktop && index === 0
                    ? Object.assign(
                          {},
                          pet,
                          desktopLocal ? { x: desktopLocal.x, y: desktopLocal.y } : null,
                          desktopRotate != null ? { rotate: desktopRotate } : null
                      )
                    : pet;
            if (useVideo) {
                const clip = ensureClip(positioned);
                const fallback = env.image(previewFile());
                return Object.assign({}, positioned, {
                    videoId: clip ? clip.handle : null,
                    videoStatus: clip ? clip.status || env.videoStatus(clip.handle) : "missing",
                    renderedToken: clip ? clip.token : positioned.animToken,
                    mediaPending: clip && clip.pendingKey ? clip.pendingKey : "",
                    imageId: fallback.id,
                    imageStatus: fallback.status,
                });
            }
            return imagePet(positioned);
        });
        const mediaKey = pets
            .map((p) =>
                p.videoId != null
                    ? "v:" + p.videoStatus + ":" + p.mediaPending
                    : "i:" + p.imageStatus + ":" + p.mediaPending
            )
            .join(",");
        const menuVersion = env.menuChanged && typeof env.menuChanged.Version === "function" ? env.menuChanged.Version() : 0;
        const uiVersion = env.uiChanged && typeof env.uiChanged.Version === "function" ? env.uiChanged.Version() : 0;
        const desktopLocalKey = desktopLocal ? desktopLocal.x + "," + desktopLocal.y : "";
        const desktopRotateKey = desktopRotate != null ? desktopRotate.toFixed(2) : "";
        return view.Memo(
            "dspet-overlay",
            state.rev + ":" + Math.round(vw) + "x" + Math.round(vh) + ":" + hoverVersion + ":" + dragKey + ":" + mediaKey + ":m" + menuVersion + ":u" + uiVersion + ":d" + desktopLocalKey + ":r" + desktopRotateKey,
            () => {
                const layers = [];
                for (const pet of pets) {
                    const node = bubbleNode(pet, state, vw, vh);
                    if (node) layers.push(node);
                }
                if (!desktop && state.config.petShadow !== "drop" && state.config.petShadow !== "none") {
                    for (const pet of pets) {
                        const shadow = petShadowNode(pet, vw, vh);
                        if (shadow) layers.push(shadow);
                    }
                }
                for (const pet of pets) {
                    layers.push(petNode(view, pet, vw, vh));
                }
                const hovered = env.getHovered();
                if (hovered && state.config.showNameOnHover) {
                    const pet = pets.find((p) => p.id === hovered);
                    if (pet) layers.push(nameTag(view, pet, state, vw, vh));
                }
                if (typeof env.renderDesktopMenu === "function") {
                    const menuNode = env.renderDesktopMenu(view, vw, vh, desktop ? pets[0] : null);
                    if (menuNode) layers.push(menuNode);
                }
                return ui.box({ key: "dspet-overlay-root", w: "full", h: "full" }, layers);
            }
        );
    }

    return { render, desktopBubbleSize };
}

module.exports = { createOverlay };
