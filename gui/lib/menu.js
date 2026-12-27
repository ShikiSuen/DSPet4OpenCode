// The pet's right-click context menu, built with the host's native Menu service.

function createMenu(env) {
    const { Menu, t, catalog } = env;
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

    function build(petId) {
        const state = env.getState();
        const pet = state && state.pets ? state.pets.find((p) => p.id === petId) : null;
        const name = pet ? pet.name : (state && state.config ? state.config.name : "DSPet");
        const sleeping = !!(pet && pet.sleeping);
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

    return { open };
}

module.exports = { createMenu };
