// Settings page for DSPet: every control sends the full updated config to the
// Rust engine, which validates, persists and echoes it back in a snapshot.

function createSettings(env) {
    const { ui, t, App, System, I18n } = env;

    function statusLabel(status) {
        switch (status) {
            case "online":
                return t("settings.engine.online");
            case "offline":
                return t("settings.engine.offline");
            case "missing":
                return t("settings.engine.missing");
            case "restarting":
                return t("settings.engine.restarting");
            default:
                return t("settings.engine.starting");
        }
    }

    function engineSection(view) {
        const status = env.sidecarStatus();
        const detail = env.sidecarDetail();
        const program = env.sidecarProgram();
        const rows = [];
        rows.push(
            ui.settingsRow(
                {
                    id: "dspet-engine",
                    title: t("settings.engine.title"),
                    description: t("settings.engine.status", { status: statusLabel(status) }),
                },
                ui.button({
                    key: "dspet-engine-retry",
                    text: t("settings.engine.retry"),
                    icon: "refresh",
                    size: "small",
                    variant: "outline",
                    onPress: view.Handler(() => env.sidecar.retry()),
                })
            )
        );
        if (status === "missing") {
            rows.push(
                ui.col({ key: "dspet-engine-missing", px: 16, py: 10, gap: 6, w: "full" }, [
                    ui.text(t("settings.engine.install_help"), { size: 12, color: "text-weak", wrap: true }),
                ])
            );
        }
        if (detail && (status === "offline" || status === "missing")) {
            rows.push(
                ui.col({ key: "dspet-engine-detail", px: 16, py: 10, w: "full" }, [
                    ui.text(t("settings.engine.detail", { detail }), {
                        size: 12,
                        color: "status-danger",
                        wrap: true,
                        selectable: true,
                    }),
                ])
            );
        }
        const shownProgram = program || env.sidecarCandidates()[0] || "dspet-core";
        rows.push(
            ui.col({ key: "dspet-engine-binary", px: 16, py: 10, gap: 4, w: "full" }, [
                ui.text(t("settings.engine.binary", { path: shownProgram }), {
                    size: 11,
                    lineHeight: 16,
                    color: "text-weaker",
                    mono: true,
                    wrap: true,
                    selectable: true,
                }),
            ])
        );
        return ui.settingsList({ key: "dspet-list-engine", title: t("settings.engine.title") }, rows);
    }

    function build(view) {
        const state = env.getState();
        if (!state) {
            const status = env.sidecarStatus();
            const detail = env.sidecarDetail();
            const parts = [
                ui.settingsList({ key: "dspet-list-connecting", title: t("settings.engine.title") }, [
                    ui.col({ key: "dspet-connecting", px: 16, py: 16, gap: 10, w: "full", align: "start" }, [
                        ui.row({ gap: 8, align: "center" }, [
                            ui.loader({ key: "dspet-loader" }),
                            ui.text(t("settings.connecting"), { color: "text-weak" }),
                        ]),
                        status === "missing"
                            ? ui.text(t("settings.engine.install_help"), { size: 12, color: "text-weak", wrap: true })
                            : detail && status === "offline"
                              ? ui.text(t("settings.engine.detail", { detail }), { size: 12, color: "status-danger", wrap: true })
                              : ui.text("", { size: 1 }),
                        ui.button({
                            key: "dspet-retry-empty",
                            text: t("settings.engine.retry"),
                            icon: "refresh",
                            size: "small",
                            variant: "outline",
                            onPress: view.Handler(() => env.sidecar.retry()),
                        }),
                    ]),
                ]),
            ];
            return ui.col({ key: "dspet-settings", w: "full", gap: 20, pb: 24 }, parts);
        }

        const cfg = state.config;
        const set = (patch) => env.applyConfig(patch);
        const switchRow = (id, titleKey, descKey, key, disabled) =>
            ui.settingsRow(
                { id, title: t(titleKey), description: t(descKey) },
                ui.switch({
                    key: id + "-switch",
                    checked: cfg[key] === true,
                    disabled: disabled === true,
                    onChange: view.Handler((ev) => {
                        if (disabled === true) return;
                        set({ [key]: ev.checked === true });
                    }),
                })
            );
        const sliderRow = (id, titleKey, descKey, key, min, max, step, double) =>
            ui.settingsRow(
                { id, title: t(titleKey), description: t(descKey) },
                ui.box({ key: id + "-wrap", w: 250 }, [
                    ui.slider({
                        key: id + "-slider",
                        value: Number(cfg[key]),
                        min,
                        max,
                        step,
                        showValue: true,
                        onChange: view.Handler((ev) => {
                            const raw = typeof ev.numberValue === "number" ? ev.numberValue : Number(ev.value);
                            if (!Number.isFinite(raw)) return;
                            set({ [key]: double ? raw : Math.round(raw) });
                        }),
                    }),
                ])
            );

        const cornerOptions = [
            { value: "top-left", label: t("settings.corner.topLeft") },
            { value: "top-right", label: t("settings.corner.topRight") },
            { value: "bottom-left", label: t("settings.corner.bottomLeft") },
            { value: "bottom-right", label: t("settings.corner.bottomRight") },
        ];
        const petShadowOptions = [
            { value: "blob", label: t("settings.petShadow.blob") },
            { value: "drop", label: t("settings.petShadow.drop") },
            { value: "none", label: t("settings.petShadow.none") },
        ];
        const general = ui.settingsList({ key: "dspet-list-general", title: t("settings.section.general") }, [
            switchRow("dspet-visible", "settings.visible.title", "settings.visible.description", "visible"),
            switchRow("dspet-desktop-pet", "settings.desktopPet.title", "settings.desktopPet.description", "desktopPet"),
            ui.settingsRow(
                { id: "dspet-name", title: t("settings.name.title"), description: t("settings.name.description") },
                ui.row({ key: "dspet-name-controls", gap: 8, align: "center" }, [
                    ui.box({ key: "dspet-name-field", w: 220 }, [
                        ui.field({
                            key: "dspet-name-input",
                            editor: env.editors.name,
                            placeholder: t("settings.name.placeholder"),
                            w: "full",
                            onSubmit: view.Handler(() => env.saveName()),
                        }),
                    ]),
                    ui.button({
                        key: "dspet-name-save",
                        text: t("common.save"),
                        icon: "check",
                        size: "small",
                        variant: "outline",
                        onPress: view.Handler(() => env.saveName()),
                    }),
                ])
            ),
            sliderRow("dspet-size", "settings.size.title", "settings.size.description", "size", 160, 640, 10, false),
            ui.settingsRow(
                { id: "dspet-corner", title: t("settings.corner.title"), description: t("settings.corner.description") },
                ui.box({ key: "dspet-corner-select", w: 180 }, [
                    ui.select({
                        key: "dspet-corner-control",
                        value: cfg.corner,
                        options: cornerOptions,
                        onChange: view.Handler((ev) => {
                            if (typeof ev.value === "string") set({ corner: ev.value });
                        }),
                    }),
                ])
            ),
        ]);

        const hostReduced = App.ReducedMotion();
        const appearanceRows = [
            switchRow("dspet-reduced-motion", "settings.reducedMotion.title", "settings.reducedMotion.description", "reducedMotion", hostReduced),
        ];
        if (env.platform === "macos") {
            appearanceRows.push(
                switchRow("dspet-macos-webp", "settings.macosWebp.title", "settings.macosWebp.description", "macosWebp"),
                switchRow("dspet-macos-mov-2x", "settings.macosMov2x.title", "settings.macosMov2x.description", "macosMov2x")
            );
        }
        appearanceRows.push(
            switchRow("dspet-show-name", "settings.showName.title", "settings.showName.description", "showNameOnHover"),
            switchRow("dspet-rigid-drag", "settings.rigidDrag.title", "settings.rigidDrag.description", "rigidDrag"),
            switchRow("dspet-allow-throw", "settings.allowThrow.title", "settings.allowThrow.description", "allowThrow"),
            switchRow("dspet-flight-tilt", "settings.flightTilt.title", "settings.flightTilt.description", "flightTilt"),
            ui.settingsRow(
                { id: "dspet-pet-shadow", title: t("settings.petShadow.title"), description: t("settings.petShadow.description") },
                ui.box({ key: "dspet-pet-shadow-select", w: 180 }, [
                    ui.select({
                        key: "dspet-pet-shadow-control",
                        value: cfg.petShadow,
                        options: petShadowOptions,
                        onChange: view.Handler((ev) => {
                            if (typeof ev.value === "string") set({ petShadow: ev.value });
                        }),
                    }),
                ])
            ),
            sliderRow("dspet-throw-power", "settings.throwPower.title", "settings.throwPower.description", "throwPower", 0.4, 2.0, 0.1, true)
        );
        const appearance = ui.settingsList({ key: "dspet-list-appearance", title: t("settings.section.appearance") }, appearanceRows);

        const behavior = ui.settingsList({ key: "dspet-list-behavior", title: t("settings.section.behavior") }, [
            switchRow(
                "dspet-auto-roam",
                "settings.autoRoam.title",
                cfg.desktopPet ? "settings.autoRoam.desktopPet" : "settings.autoRoam.description",
                "autoRoam",
                cfg.desktopPet === true
            ),
            switchRow("dspet-random-actions", "settings.randomActions.title", "settings.randomActions.description", "randomActions"),
            switchRow("dspet-click-reactions", "settings.clickReactions.title", "settings.clickReactions.description", "clickReactions"),
            switchRow("dspet-chatter-enabled", "settings.chatterEnabled.title", "settings.chatterEnabled.description", "chatterEnabled"),
            switchRow("dspet-bubbles", "settings.bubbles.title", "settings.bubbles.description", "bubbles"),
            switchRow("dspet-work-sync", "settings.workSync.title", "settings.workSync.description", "workSync"),
        ]);

        const ai = [
            ui.settingsList({ key: "dspet-list-ai", title: t("settings.section.ai") }, [
                switchRow("dspet-whisper-enabled", "settings.whisperEnabled.title", "settings.whisperEnabled.description", "whisperEnabled", cfg.chatterEnabled !== true),
                sliderRow("dspet-whisper-interval", "settings.whisperInterval.title", "settings.whisperInterval.description", "whisperIntervalMin", 1, 60, 1, false),
                switchRow("dspet-ai-chat", "settings.aiChat.title", "settings.aiChat.description", "aiChat"),
                switchRow("dspet-ai-whisper", "settings.aiWhisper.title", "settings.aiWhisper.description", "aiWhisper", cfg.chatterEnabled !== true),
                sliderRow("dspet-memory-rounds", "settings.memoryRounds.title", "settings.memoryRounds.description", "chatMemoryRounds", 0, 20, 1, false),
                switchRow("dspet-sleep-talk", "settings.sleepTalk.title", "settings.sleepTalk.description", "sleepTalk", cfg.chatterEnabled !== true),
            ]),
            ui.settingsList({ key: "dspet-list-persona", title: t("settings.persona.title") }, [
                ui.col({ key: "dspet-persona-block", px: 16, py: 14, gap: 8, w: "full" }, [
                    ui.text(t("settings.persona.description"), { size: 12, color: "text-weak", wrap: true }),
                    ui.field({
                        key: "dspet-persona-input",
                        editor: env.editors.persona,
                        multiline: true,
                        w: "full",
                        placeholder: t("settings.persona.placeholder"),
                        onSubmit: view.Handler(() => env.savePersona()),
                    }),
                    ui.row({ key: "dspet-persona-actions", gap: 8, justify: "end" }, [
                        ui.button({
                            key: "dspet-persona-reset",
                            text: t("settings.persona.reset"),
                            size: "small",
                            variant: "ghost",
                            onPress: view.Handler(() => env.savePersona("")),
                        }),
                        ui.button({
                            key: "dspet-persona-save",
                            text: t("settings.persona.save"),
                            icon: "check",
                            size: "small",
                            variant: "primary",
                            onPress: view.Handler(() => env.savePersona()),
                        }),
                    ]),
                ]),
            ]),
        ];

        const reminders = ui.settingsList({ key: "dspet-list-reminders", title: t("settings.section.reminders") }, [
            switchRow("dspet-reminders-enabled", "settings.remindersEnabled.title", "settings.remindersEnabled.description", "remindersEnabled"),
        ]);

        const quickButtons = [
            ui.button({ key: "qa-home", text: t("settings.actions.home"), icon: "reset", size: "small", variant: "outline", onPress: view.Handler(() => env.action("reset_position")) }),
            ui.button({ key: "qa-whisper", text: t("settings.actions.whisper"), icon: "comment", size: "small", variant: "outline", onPress: view.Handler(() => env.action("whisper")) }),
            ui.button({ key: "qa-chat", text: t("settings.actions.chat"), icon: "speech-bubble", size: "small", variant: "outline", onPress: view.Handler(() => env.openChat()) }),
            ui.button({ key: "qa-todos", text: t("settings.actions.todos"), icon: "checklist", size: "small", variant: "outline", onPress: view.Handler(() => env.openTodos()) }),
            ui.button({ key: "qa-notes", text: t("settings.actions.notes"), icon: "file-document", size: "small", variant: "outline", onPress: view.Handler(() => env.openNotes()) }),
            ui.button({ key: "qa-sleep", text: t("settings.actions.sleep"), icon: "clock", size: "small", variant: "outline", onPress: view.Handler(() => env.action("toggle_sleep")) }),
        ];

        const stats = state.stats || {};
        const statRow = (key, label, value) =>
            ui.settingsRow(
                { id: "dspet-stat-" + key, title: label },
                ui.text(String(value), { key: "dspet-stat-value-" + key, weight: "semibold", tabular: true, color: "text-base" })
            );
        const catalogInfo = state.catalog || {};
        const preset = catalogInfo.presetLabel || catalogInfo.preset || "whale-maid";

        const data = [
            ui.settingsList({ key: "dspet-list-actions", title: t("settings.section.data") }, [
                ui.settingsRow(
                    {
                        id: "dspet-dataDir",
                        title: t("settings.dataDir.title"),
                        description: t("settings.dataDir.description"),
                    },
                    ui.row({ key: "dspet-data-controls", gap: 8, align: "center" }, [
                        ui.text(env.dataDir, {
                            key: "dspet-data-path",
                            size: 11,
                            mono: true,
                            color: "text-weak",
                            maxW: 300,
                            truncate: true,
                        }),
                        ui.button({
                            key: "dspet-data-reveal",
                            text: t("settings.reveal"),
                            icon: "folder",
                            size: "small",
                            variant: "outline",
                            onPress: view.Handler(() => {
                                try {
                                    System.Reveal(env.dataDir);
                                } catch (err) {
                                    env.Console.Warn("DSPet reveal failed", String(err));
                                }
                            }),
                        }),
                    ])
                ),
            ]),
            ui.settingsList({ key: "dspet-list-quick", title: t("settings.actions.title") }, [
                ui.box({ key: "dspet-quick-wrap", px: 16, py: 12, w: "full" }, [
                    ui.row({ key: "dspet-quick-row", w: "full", gap: 8, wrap: true }, quickButtons),
                ]),
            ]),
            ui.settingsList({ key: "dspet-list-stats", title: t("settings.stats.title") }, [
                ui.settingsRow(
                    { id: "dspet-stat-catalog", title: t("settings.stats.catalog") },
                    ui.text(t("settings.stats.catalog.value", { preset, count: catalogInfo.count || 0 }), {
                        key: "dspet-stat-catalog-value",
                        size: 12,
                        color: "text-weak",
                    })
                ),
                statRow("clicks", t("settings.stats.clicks"), stats.clicks || 0),
                statRow("animations", t("settings.stats.animations"), stats.animationsPlayed || 0),
                statRow("todos", t("settings.stats.todos"), stats.todosDone || 0),
                statRow("notes", t("settings.stats.notes"), stats.notesCount || 0),
                statRow("backend", t("settings.stats.backend"), stats.backendPid ? "PID " + stats.backendPid : "—"),
            ]),
            ui.settingsList({ key: "dspet-list-about", title: t("settings.about.title") }, [
                ui.col({ key: "dspet-about-body", px: 16, py: 14, gap: 4, w: "full" }, [
                    ui.text(
                        t("settings.about.body", {
                            version: env.APP_VERSION,
                            engine: env.engineVersion(),
                        }),
                        { size: 12, color: "text-weak", wrap: true }
                    ),
                ]),
            ]),
        ];

        return ui.col({ key: "dspet-settings", w: "full", gap: 20, pb: 24 }, [
            engineSection(view),
            general,
            appearance,
            behavior,
            ...ai,
            reminders,
            ...data,
        ]);
    }

    function render(view) {
        const state = env.getState();
        const version = state
            ? state.rev + ":" + env.uiChanged.Version() + ":" + env.sidecarStatus() + ":" + I18n.Locale().id
            : "nostate:" + env.uiChanged.Version() + ":" + env.sidecarStatus() + ":" + I18n.Locale().id;
        return view.Memo("dspet-settings", version, () => build(view));
    }

    return { render };
}

module.exports = { createSettings };
