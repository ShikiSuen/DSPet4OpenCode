// The pet's context menu. The in-window overlay uses the host's native Menu service;
// the separate desktop window draws the same menu inside its own transparent window
// because a native menu anchored to the parent window cannot open outside that window.

function createMenu(env) {
    const { ui, Menu, t, catalog } = env;
    const zh = () => {
        const id = env.localeId();
        return id === "zh" || id === "zht";
    };

    function animTitle(id) {
        const anim = catalog.animations[id];
        if (!anim) return id;
        return zh() ? anim.label || anim.source : anim.labelEn || anim.source || id;
    }

    function animItems(ids) {
        return ids
            .filter((id) => catalog.animations[id])
            .map((id) => ({ id: "anim:" + id, title: animTitle(id) }));
    }

    function submenu(titleKey, ids) {
        const items = animItems(ids);
        if (items.length === 0) return null;
        return { id: "group:" + titleKey, title: t(titleKey), children: items };
    }

    function build(petId, desktopOnly) {
        const state = env.getState();
        const pet = state && state.pets ? state.pets.find((p) => p.id === petId) : null;
        const name = pet ? pet.name : state && state.config ? state.config.name : "DSPet";
        const sleeping = !!(pet && pet.sleeping);
        const desktopPet = !!(state && state.config && state.config.desktopPet);
        const canDesktop = typeof env.desktopSupported !== "function" || env.desktopSupported();
        const pools = catalog.pools || {};
        const children = [];
        const basics = []
            .concat(pools.idle || [])
            .concat(pools.turn || [])
            .concat(pools.clicks || [])
            .concat(pools.drag || [])
            .concat(pools.impacts || []);
        const groups = [
            submenu("menu.group.basics", basics),
            submenu("menu.group.movement", pools.moves || []),
            submenu("menu.group.whispers", pools.whisper || []),
            submenu("menu.group.work", pools.workStatus || []),
            submenu("menu.group.balance", pools.balance || []),
            submenu("menu.group.sleep", []
                .concat(pools.sleepStart || [])
                .concat(pools.sleepLoop || [])
                .concat(pools.sleepWake || [])),
            submenu("menu.group.special", pools.baifan || []),
        ];
        for (const cat of catalog.categories || []) {
            const key = "menu.group." + cat.id;
            const title = env.hasMessage(key) ? t(key) : zh() ? cat.label : cat.labelEn || cat.id;
            const items = animItems(cat.actions || []);
            if (items.length > 0) {
                groups.push({ id: "group:" + cat.id, title, children: items });
            }
        }
        const animChildren = [
            { id: "random", title: t("menu.random"), icon: "refresh" },
            { kind: "separator" },
        ].concat(groups.filter(Boolean));

        if (desktopOnly) {
            children.push({ id: "show-window", title: t("menu.showWindow"), icon: "monitor" });
            children.push({ kind: "separator" });
        }
        children.push({ id: "chat", title: t("menu.chat", { name }), icon: "speech-bubble" });
        children.push({ id: "whisper", title: t("menu.whisper"), icon: "comment" });
        children.push({ id: "animations", title: t("menu.animations"), icon: "bubble-5", children: animChildren });
        children.push({ kind: "separator" });
        children.push({ id: "todos", title: t("menu.todos"), icon: "checklist" });
        children.push({ id: "notes", title: t("menu.notes"), icon: "file-document" });
        children.push({ kind: "separator" });
        children.push({
            id: sleeping ? "wake" : "sleep",
            title: sleeping ? t("menu.wake") : t("menu.sleep"),
            icon: sleeping ? "refresh" : "clock",
        });
        children.push({ id: "home", title: t("menu.home"), icon: "reset" });
        if (canDesktop) {
            children.push({
                id: "toggle-desktop-pet",
                title: desktopPet ? t("menu.desktopPet.off") : t("menu.desktopPet.on"),
                icon: "monitor",
            });
        }
        children.push({ id: "hide", title: t("menu.hide"), icon: "outline-eye-slash" });
        children.push({ kind: "separator" });
        children.push({ id: "settings", title: t("menu.settings"), icon: "settings-gear" });
        return { label: name, items: children };
    }

    function open(petId, x, y) {
        const state = env.getState();
        const pet = state && state.pets ? state.pets.find((p) => p.id === petId) : null;
        const name = pet ? pet.name : "DSPet";
        const built = build(petId);
        task.spawn(async () => {
            try {
                const picked = await Menu.OpenAsync({
                    x,
                    y,
                    label: name,
                    minWidth: 220,
                    items: built.items,
                });
                if (picked) env.runMenuAction(petId, picked);
            } catch (err) {
                env.Console.Warn("DSPet context menu failed", String(err));
            }
        });
    }

    // ------------------------------------------------------------------
    // Desktop-window menu (drawn inside the aux window itself)
    // ------------------------------------------------------------------

    let desktop = null;

    function notifyDesktopMenu() {
        if (typeof env.syncDesktopMenuLayout === "function") env.syncDesktopMenuLayout();
        if (env.menuChanged && typeof env.menuChanged.Fire === "function") env.menuChanged.Fire();
    }

    function closeDesktop() {
        if (!desktop) return false;
        desktop = null;
        notifyDesktopMenu();
        return true;
    }

    function openDesktop(petId, x, y) {
        const built = build(petId, true);
        desktop = {
            petId,
            x: Number.isFinite(x) ? x : 0,
            y: Number.isFinite(y) ? y : 0,
            root: { title: built.label || "", items: built.items },
            stack: [],
        };
        notifyDesktopMenu();
    }

    function isDesktopOpen() {
        return !!desktop;
    }

    function currentPage() {
        if (!desktop) return null;
        return desktop.stack.length > 0 ? desktop.stack[desktop.stack.length - 1] : desktop.root;
    }

    function chooseDesktop(item, view) {
        if (!desktop) return;
        if (Array.isArray(item.children) && item.children.length > 0) {
            desktop.stack.push({ title: item.title, items: item.children });
            notifyDesktopMenu();
            return;
        }
        const petId = desktop.petId;
        const id = item.id;
        closeDesktop();
        if (id) env.runMenuAction(petId, id);
    }

    function popDesktopPage() {
        if (!desktop || desktop.stack.length === 0) return;
        desktop.stack.pop();
        notifyDesktopMenu();
    }

    function desktopRow(view, item, index, hasChildren, isBack) {
        const children = [];
        if (isBack) {
            children.push(
                ui.text("← " + t("menu.back"), {
                    key: "dspet-desktop-menu-back-text-" + index,
                    size: 13,
                    lineHeight: 16,
                    tracking: -0.04,
                    color: "text-chrome",
                    grow: 1,
                    minW: 0,
                    noWrap: true,
                    truncate: true,
                })
            );
        } else {
            if (item.icon) {
                children.push(
                    ui.icon(item.icon, {
                        key: "dspet-desktop-menu-icon-" + index,
                        size: 16,
                        color: "icon-strong",
                    })
                );
            }
            children.push(
                ui.text(item.title, {
                    key: "dspet-desktop-menu-title-" + index,
                    size: 13,
                    lineHeight: 16,
                    tracking: -0.04,
                    color: "text-chrome",
                    grow: 1,
                    minW: 0,
                    noWrap: true,
                    truncate: true,
                })
            );
            if (hasChildren) {
                children.push(
                    ui.icon("chevron-right", {
                        key: "dspet-desktop-menu-chevron-" + index,
                        size: 16,
                        color: "icon-weak",
                    })
                );
            }
        }
        return ui.row(
            {
                key: "dspet-desktop-menu-row-" + index + "-" + (isBack ? "back" : item.id || "item"),
                w: "full",
                h: 28,
                pl: 12,
                pr: 6,
                gap: 8,
                align: "center",
                radius: 4,
                hover: "surface-selected",
                cursor: "pointer",
                role: "button",
                label: isBack ? t("menu.back") : item.title,
                onPress: view.Handler(() => {
                    if (isBack) popDesktopPage();
                    else chooseDesktop(item, view);
                }),
            },
            children
        );
    }

    function pageContentHeight(page, stackLen) {
        const rowH = 28;
        const sepSpace = 9;
        let contentH = 4;
        if (stackLen > 0) contentH += rowH + sepSpace;
        for (const item of page.items || []) {
            contentH += item.kind === "separator" ? sepSpace : rowH;
        }
        return contentH;
    }

    function desktopMenuSize() {
        if (!desktop) return null;
        const heights = [pageContentHeight(desktop.root, 0)];
        const page = currentPage();
        if (page && page !== desktop.root) heights.push(pageContentHeight(page, desktop.stack.length));
        return { width: 236, height: Math.max(...heights) };
    }

    function renderDesktop(view, width, height, pet) {
        if (!desktop || width <= 0 || height <= 0) return null;
        const page = currentPage();
        if (!page) return null;
        const margin = 8;
        const panelW = Math.min(236, Math.max(140, width - margin * 2));
        const rowH = 28;
        const sepSpace = 9;
        const padX = 2;
        const padY = 2;
        const rows = [];
        let contentH = padY * 2;
        let index = 0;
        if (desktop.stack.length > 0) {
            rows.push(desktopRow(view, null, index, false, true));
            contentH += rowH;
            rows.push(ui.box({ key: "dspet-desktop-menu-back-sep", w: "full", h: 1, my: 4, fill: "border-weak" }));
            contentH += sepSpace;
            index += 1;
        }
        for (const item of page.items || []) {
            if (item.kind === "separator") {
                rows.push(
                    ui.box({
                        key: "dspet-desktop-menu-sep-" + index,
                        w: "full",
                        h: 1,
                        my: 4,
                        fill: "border-weak",
                    })
                );
                contentH += sepSpace;
            } else {
                const hasChildren = Array.isArray(item.children) && item.children.length > 0;
                rows.push(desktopRow(view, item, index, hasChildren, false));
                contentH += rowH;
            }
            index += 1;
        }
        const maxPanelH = Math.max(120, height - margin * 2);
        const panelH = Math.min(contentH, maxPanelH);
        // `desktop.x/y` is relative to the pet's top-left so the menu stays anchored when the
        // dynamic aux window is resized or moved around the pet.
        const petX = pet && Number.isFinite(pet.x) ? pet.x : 0;
        const petY = pet && Number.isFinite(pet.y) ? pet.y : 0;
        const anchorX = petX + desktop.x;
        const anchorY = petY + desktop.y;
        const panelX = clamp(anchorX - panelW - 8, margin, Math.max(margin, width - panelW - margin));
        const panelY = clamp(
            Math.min(anchorY - 8, height - margin - panelH),
            margin,
            Math.max(margin, height - panelH - margin)
        );
        const list = ui.col(
            {
                key: "dspet-desktop-menu-list",
                w: "full",
                h: Math.max(40, panelH - padY * 2),
                scrollY: contentH > panelH,
            },
            rows
        );
        const panel = ui.box(
            {
                key: "dspet-desktop-menu-panel",
                pin: { left: Math.round(panelX), top: Math.round(panelY) },
                w: panelW,
                h: panelH,
                px: padX,
                py: padY,
                radius: 6,
                fill: "surface-1",
                border: "border-base",
                borderWidth: 1,
                clip: 6,
                role: "menu",
                label: page.title || "",
                onPress: view.Handler(() => {}),
            },
            [list]
        );
        const backdrop = ui.frame({
            key: "dspet-desktop-menu-backdrop",
            direction: "box",
            pin: { left: 0, top: 0 },
            w: "full",
            h: "full",
            onPress: view.Handler(() => closeDesktop()),
            onContextMenu: view.Handler(() => closeDesktop()),
        });
        return ui.box({ key: "dspet-desktop-menu", w: "full", h: "full" }, [backdrop, panel]);
    }

    function clamp(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    return { open, openDesktop, closeDesktop, isDesktopOpen, renderDesktop, desktopMenuSize };
}

module.exports = { createMenu };
