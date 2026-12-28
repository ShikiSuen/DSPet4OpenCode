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

function bubbleColor(kind) {
    switch (kind) {
        case "thought":
            return "status-info";
        case "status":
            return "accent";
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

function createOverlay(env) {
    const { ui, t } = env;
    const clips = new Map();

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
        if (!current) return;
        clips.delete(petId);
        env.releaseVideo(current.handle);
    }

    function releaseAllClips() {
        for (const petId of Array.from(clips.keys())) releaseClip(petId);
    }

    function ensureClip(pet) {
        const rate = typeof env.videoRate === "function" ? env.videoRate() : 2;
        const current = clips.get(pet.id);
        if (current && current.token === pet.animToken && current.file === pet.file) {
            if (current.rate !== rate) {
                if (typeof env.setVideoRate === "function") env.setVideoRate(current.handle, rate);
                current.rate = rate;
            }
            return current;
        }
        if (current) releaseClip(pet.id);
        const handle = env.openVideo(pet.file);
        if (handle == null) return null;
        const next = { token: pet.animToken, file: pet.file, handle, rate };
        clips.set(pet.id, next);
        return next;
    }

    function viewport() {
        return env.lastViewport;
    }

    function handleDrag(ev, petId) {
        const phase = ev.phase;
        const dx = typeof ev.dx === "number" ? ev.dx : 0;
        const dy = typeof ev.dy === "number" ? ev.dy : 0;
        if (phase === "down") {
            env.drag = { petId, moved: false };
            env.send({ type: "pointer", petId, event: { phase: "drag_down", dx, dy } });
            return;
        }
        if (!env.drag || env.drag.petId !== petId) return;
        if (phase === "move") {
            if (Math.abs(dx) + Math.abs(dy) > 4) env.drag.moved = true;
            env.send({ type: "pointer", petId, event: { phase: "drag_move", dx, dy } });
            return;
        }
        if (phase === "up") {
            const moved = env.drag.moved;
            env.drag = null;
            if (moved) env.suppressClickUntil = Date.now() + 320;
            env.send({
                type: "pointer",
                petId,
                event: { phase: "drag_up", dx, dy, cancelled: ev.cancelled === true },
            });
        }
    }

    function petNode(view, pet, width, height) {
        const x = width > 0 ? clamp(pet.x, 0, Math.max(0, width - pet.w)) : pet.x;
        const y = height > 0 ? clamp(pet.y, 0, Math.max(0, height - pet.h)) : pet.y;
        const cursor = pet.behavior === "dragging" ? "grabbing" : "grab";
        // The host's onDrag handler only runs on standard nodes such as ui.box (ui.frame
        // drops it), while onContextMenu exists only on ui.frame. Nest them: the outer
        // frame handles right-clicks and transforms, the inner box handles press/drag/hover.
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
            [
                ui.box(
                    {
                        key: "dspet-hit-" + pet.id,
                        w: "full",
                        h: "full",
                        cursor,
                        onPress: view.Handler(() => {
                            if (Date.now() < env.suppressClickUntil) return;
                            env.send({ type: "pointer", petId: pet.id, event: { phase: "click" } });
                        }),
                        onDrag: view.Handler((ev) => handleDrag(ev, pet.id)),
                        onHover: view.Handler((ev) => {
                            if (ev.entered) {
                                env.setHovered(pet.id);
                            } else if (env.getHovered() === pet.id) {
                                env.setHovered(null);
                            }
                        }),
                    },
                    [
                        pet.videoId != null
                            ? ui.video({
                                  key: "dspet-clip-" + pet.id + "-" + pet.animToken,
                                  video: pet.videoId,
                                  poster: previewFile(),
                                  w: pet.w,
                                  h: pet.h,
                                  fit: "contain",
                                  playing: true,
                                  muted: true,
                                  loop: true,
                              })
                            : ui.image({
                                  key: "dspet-clip-image-" + pet.id + "-" + pet.animToken,
                                  image: pet.imageId,
                                  w: pet.w,
                                  h: pet.h,
                                  fit: "contain",
                              }),
                    ]
                ),
            ]
        );
    }

    function bubbleNode(pet, width, height) {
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
        let tailDown;
        if (aboveTop >= safeTop) {
            top = aboveTop;
            tailDown = true;
        } else if (belowTop + bubbleH <= height - 8) {
            top = belowTop;
            tailDown = false;
        } else {
            top = clamp(aboveTop, 8, Math.max(8, height - bubbleH - 8));
            tailDown = top + bubbleH <= pet.y;
        }
        const tail = ui.box({
            key: "bubble-tail",
            pin: { left: bubbleW / 2 - 5, top: tailDown ? bubbleH - 9 : -4 },
            w: 10,
            h: 10,
            rotate: 45,
            radius: 2,
            fill: "surface-2",
            border: "border-base",
            borderWidth: 1,
        });
        const body = ui.box(
            {
                key: "bubble-body",
                pin: { left: 0, top: 0 },
                w: bubbleW,
                h: bubbleH,
                fill: "surface-2",
                border: "border-base",
                borderWidth: 1,
                radius: 12,
                shadow: "floating",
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
                        color: "text-strong",
                        w: Math.max(60, bubbleW - padSum - 2),
                        wrap: true,
                        maxLines: 8,
                    }),
                ]),
            ]
        );
        return ui.box(
            {
                key: "dspet-bubble-" + pet.id + "-" + bubble.id,
                pin: { left, top },
                w: bubbleW,
                h: bubbleH,
            },
            [tail, body]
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
                shadow: "raised",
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
            const last = viewport();
            if (last.width !== width || last.height !== height) {
                env.lastViewport = { width, height };
                const next = { width, height };
                task.defer(() => env.send({ type: "viewport", width: next.width, height: next.height }));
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
        if (!useVideo) releaseAllClips();
        const pets = state.pets.map((pet) => {
            if (useVideo) {
                const clip = ensureClip(pet);
                const fallback = env.image(previewFile());
                return Object.assign({}, pet, {
                    videoId: clip ? clip.handle : null,
                    videoStatus: clip ? env.videoStatus(clip.handle) : "missing",
                    imageId: fallback.id,
                    imageStatus: fallback.status,
                });
            }
            const img = env.image(webpFileFor(pet));
            return Object.assign({}, pet, {
                videoId: null,
                videoStatus: "off",
                imageId: img.id,
                imageStatus: img.status,
            });
        });
        const mediaKey = pets
            .map((p) => (p.videoId != null ? "v:" + p.videoStatus : "i:" + p.imageStatus))
            .join(",");
        return view.Memo("dspet-overlay", state.rev + ":" + Math.round(vw) + "x" + Math.round(vh) + ":" + hoverVersion + ":" + dragKey + ":" + mediaKey, () => {
            const layers = [];
            for (const pet of pets) {
                const node = bubbleNode(pet, vw, vh);
                if (node) layers.push(node);
            }
            for (const pet of pets) {
                layers.push(petNode(view, pet, vw, vh));
            }
            const hovered = env.getHovered();
            if (hovered && state.config.showNameOnHover) {
                const pet = pets.find((p) => p.id === hovered);
                if (pet) layers.push(nameTag(view, pet, state, vw, vh));
            }
            return ui.box({ key: "dspet-overlay-root", w: "full", h: "full" }, layers);
        });
    }

    return { render };
}

module.exports = { createOverlay };
