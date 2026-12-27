// Chat, to-do and notes dialogs. All persistent state lives in the Rust engine;
// this module only keeps transient editor/dialog state.

function createDialogs(env) {
    const { ui, t, Dialog, I18n, System } = env;

    // ------------------------------------------------------------------
    // Chat
    // ------------------------------------------------------------------

    function petName() {
        const state = env.getState();
        return state && state.config ? state.config.name : "DSPet";
    }

    function idleClipFile() {
        return (env.catalog && env.catalog.preview) || "assets/preview/idle_breathe.webp";
    }

    function sendChat(raw) {
        const state = env.getState();
        if (!state) return;
        const text = (typeof raw === "string" ? raw : "").trim();
        if (!text || state.chat.pending) return;
        const editor = env.editors.chatInput;
        if (editor.Text().trim() === text) editor.SetText("");
        env.send({ type: "chat_send", text });
        task.defer(() => {
            try {
                editor.Focus();
            } catch {}
        });
    }

    function submitChat(event) {
        const editor = env.editors.chatInput;
        const text = event && typeof event.text === "string" ? event.text : editor.Text();
        sendChat(text);
    }

    async function clearChat() {
        const ok = await Dialog.ConfirmAsync({
            title: t("chat.clear.confirm.title"),
            body: t("chat.clear.confirm.body"),
            confirmLabel: t("chat.clear.confirm.ok"),
            cancelLabel: t("common.cancel"),
            destructive: true,
        });
        if (ok) env.send({ type: "chat_clear" });
    }

    function chatMessageNode(view, msg, index) {
        if (msg.role === "user") {
            return ui.row({ key: "msg-" + msg.id, w: "full", justify: "end" }, [
                ui.box(
                    {
                        key: "bubble-" + msg.id,
                        maxW: 460,
                        px: 12,
                        py: 8,
                        radius: 12,
                        fill: "accent",
                    },
                    [ui.text(msg.text, { key: "text-" + msg.id, size: 13, color: "text-on-accent", wrap: true, selectable: true })]
                ),
            ]);
        }
        const sourceLabel = msg.source === "local" ? t("chat.source.local") : msg.source === "ai" ? t("chat.source.ai") : "";
        return ui.row({ key: "msg-" + msg.id, w: "full", gap: 8, align: "start" }, [
            ui.image({
                key: "avatar-" + msg.id,
                image: env.image(idleClipFile()).id,
                w: 36,
                h: 20,
                fit: "contain",
            }),
            ui.col({ key: "bubble-col-" + msg.id, gap: 2, maxW: 480, shrink: true }, [
                ui.box(
                    {
                        key: "bubble-" + msg.id,
                        px: 12,
                        py: 8,
                        radius: 12,
                        fill: "surface-2",
                        border: "border-weak",
                        borderWidth: 1,
                    },
                    [ui.text(msg.text, { key: "text-" + msg.id, size: 13, color: "text-base", wrap: true, selectable: true })]
                ),
                sourceLabel ? ui.text(sourceLabel, { key: "src-" + msg.id, size: 10, color: "text-weaker" }) : ui.text("", { key: "src-empty-" + msg.id, size: 1 }),
            ]),
        ]);
    }

    function renderChat(view) {
        const name = petName();
        const locale = I18n.Locale();
        const idleImg = env.image(idleClipFile());
        return view.Memo("dspet-chat", (env.getState() ? env.getState().rev : 0) + ":" + locale.id + ":" + env.uiChanged.Version() + ":" + idleImg.status, () => {
            const state = env.getState();
            const header = ui.dialogHeader({
                key: "dspet-chat-header",
                title: t("chat.title", { name }),
                description: t("chat.description", { name }),
                closeLabel: t("common.close"),
            });
            if (!state) {
                return ui.col({ key: "dspet-chat-root", w: "full", h: "full", gap: 12 }, [
                    header,
                    ui.col({ key: "dspet-chat-wait", grow: 1, justify: "center", align: "center" }, [
                        ui.text(t("settings.connecting"), { color: "text-weak" }),
                    ]),
                ]);
            }
            const chat = state.chat;
            const messages = Array.isArray(chat.messages) ? chat.messages : [];
            const pending = chat.pending === true;
            const hasMessages = messages.length > 0;
            const topRow = ui.row({ key: "dspet-chat-top", w: "full", align: "center", gap: 8 }, [
                ui.text(pending ? t("chat.talking") : "", { key: "dspet-chat-mode", size: 11, color: "text-weaker", grow: 1, truncate: true }),
                ui.button({
                    key: "dspet-chat-clear",
                    text: t("chat.clear"),
                    icon: "trash",
                    size: "small",
                    variant: "ghost",
                    disabled: !hasMessages || pending,
                    onPress: view.Handler(() => clearChat()),
                }),
            ]);

            const bodyChildren = [];
            if (!hasMessages) {
                bodyChildren.push(
                    ui.col({ key: "dspet-chat-empty", w: "full", grow: 1, justify: "center", align: "center", gap: 8, py: 20 }, [
                        ui.image({ key: "dspet-chat-empty-pet", image: env.image(idleClipFile()).id, w: 132, h: 74, fit: "contain" }),
                        ui.text(t("chat.empty.title", { name }), { key: "dspet-chat-empty-title", size: 16, weight: "semibold", color: "text-strong", textAlign: "center" }),
                        ui.text(t("chat.empty.body", { name }), {
                            key: "dspet-chat-empty-body",
                            size: 12,
                            color: "text-weak",
                            wrap: true,
                            textAlign: "center",
                            maxW: 430,
                        }),
                        ui.row({ key: "dspet-chat-suggestions", gap: 6, wrap: true, justify: "center" }, [
                            ...[1, 2, 3, 4].map((n) => {
                                const suggestion = t("chat.suggestion." + n);
                                return ui.button({
                                    key: "dspet-chat-suggestion-" + n,
                                    text: suggestion,
                                    size: "small",
                                    variant: "outline",
                                    onPress: view.Handler(() => sendChat(suggestion)),
                                });
                            }),
                        ]),
                    ])
                );
            } else {
                for (let i = 0; i < messages.length; i++) {
                    bodyChildren.push(chatMessageNode(view, messages[i], i));
                }
                if (pending) {
                    bodyChildren.push(
                        ui.row({ key: "dspet-chat-pending", w: "full", gap: 8, align: "center" }, [
                            ui.image({ key: "dspet-chat-pending-pet", image: env.image(idleClipFile()).id, w: 36, h: 20, fit: "contain" }),
                            ui.text(t("chat.thinking", { name }), { key: "dspet-chat-thinking", size: 12, color: "text-weak" }),
                        ])
                    );
                }
            }
            const messagesArea = ui.col(
                {
                    key: "dspet-chat-messages",
                    w: "full",
                    grow: 1,
                    minH: 0,
                    gap: 10,
                    px: 2,
                    py: 4,
                    scrollY: true,
                    stickBottom: true,
                },
                bodyChildren
            );

            const footer = [];
            if (typeof chat.error === "string" && chat.error !== "" && !pending) {
                footer.push(
                    ui.col({ key: "dspet-chat-error", w: "full", gap: 2, px: 10, py: 6, radius: 8, fill: "status-warning-bg" }, [
                        ui.text(t("chat.local_note"), { key: "dspet-chat-error-summary", size: 11, color: "text-base" }),
                        ui.text(chat.error, { key: "dspet-chat-error-detail", size: 10, color: "text-weak", wrap: true, maxLines: 2 }),
                    ])
                );
            }
            footer.push(
                ui.row({ key: "dspet-chat-input-row", w: "full", gap: 8, align: "end" }, [
                    ui.field({
                        key: "dspet-chat-input",
                        editor: env.editors.chatInput,
                        placeholder: t("chat.placeholder", { name }),
                        grow: 1,
                        readOnly: pending,
                        onSubmit: view.Handler((ev) => submitChat(ev)),
                    }),
                    ui.button({
                        key: "dspet-chat-send",
                        text: t("chat.send"),
                        icon: "arrow-up",
                        variant: "primary",
                        disabled: pending,
                        onPress: view.Handler(() => sendChat(env.editors.chatInput.Text())),
                    }),
                ])
            );

            return ui.col({ key: "dspet-chat-root", w: "full", h: "full", gap: 10, minH: 0 }, [
                header,
                topRow,
                messagesArea,
                ...footer,
            ]);
        });
    }

    // ------------------------------------------------------------------
    // To-dos
    // ------------------------------------------------------------------

    const todosUI = { due: "none" };

    function computeDue(kind, now) {
        const date = new Date(now);
        if (kind === "1h") return now + 60 * 60 * 1000;
        if (kind === "3h") return now + 3 * 60 * 60 * 1000;
        if (kind === "3d") return now + 3 * 24 * 60 * 60 * 1000;
        if (kind === "tonight") {
            const t = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 20, 0, 0, 0);
            if (t.getTime() <= now) t.setDate(t.getDate() + 1);
            return t.getTime();
        }
        if (kind === "tomorrow") {
            const t = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 9, 0, 0, 0);
            return t.getTime();
        }
        return null;
    }

    function addTodo() {
        const editor = env.editors.todoText;
        const text = editor.Text().trim();
        if (!text) return;
        const due = computeDue(todosUI.due, Date.now());
        const command = { type: "todo_add", text };
        if (due !== null) command.dueAt = due;
        env.send(command);
        editor.SetText("");
        task.defer(() => {
            try {
                editor.Focus();
            } catch {}
        });
    }

    async function deleteTodo(todo) {
        const ok = await Dialog.ConfirmAsync({
            title: t("todos.delete.title"),
            body: t("todos.delete.body", { text: todo.text }),
            confirmLabel: t("todos.delete.confirm"),
            cancelLabel: t("common.cancel"),
            destructive: true,
        });
        if (ok) env.send({ type: "todo_remove", id: todo.id });
    }

    function renderTodos(view) {
        const locale = I18n.Locale();
        return view.Memo("dspet-todos", (env.getState() ? env.getState().rev : 0) + ":" + todosUI.due + ":" + locale.id + ":" + env.uiChanged.Version(), () => {
            const state = env.getState();
            const name = petName();
            const header = ui.dialogHeader({
                key: "dspet-todos-header",
                title: t("todos.title"),
                description: t("todos.description", { name }),
                closeLabel: t("common.close"),
            });
            if (!state) {
                return ui.col({ key: "dspet-todos-root", w: "full", h: "full", gap: 12 }, [
                    header,
                    ui.col({ key: "dspet-todos-wait", grow: 1, justify: "center", align: "center" }, [
                        ui.text(t("settings.connecting"), { color: "text-weak" }),
                    ]),
                ]);
            }
            const todos = Array.isArray(state.todos) ? state.todos : [];
            const doneCount = todos.filter((todo) => todo.done).length;
            const dueOptions = [
                { value: "none", label: t("todos.due.none") },
                { value: "1h", label: t("todos.due.1h") },
                { value: "3h", label: t("todos.due.3h") },
                { value: "tonight", label: t("todos.due.tonight") },
                { value: "tomorrow", label: t("todos.due.tomorrow") },
                { value: "3d", label: t("todos.due.3d") },
            ];
            const addRow = ui.row({ key: "dspet-todos-add", w: "full", gap: 8, align: "center" }, [
                ui.field({
                    key: "dspet-todo-input",
                    editor: env.editors.todoText,
                    placeholder: t("todos.placeholder"),
                    grow: 1,
                    onSubmit: view.Handler(() => addTodo()),
                }),
                ui.box({ key: "dspet-todo-due-wrap", w: 178 }, [
                    ui.select({
                        key: "dspet-todo-due",
                        value: todosUI.due,
                        options: dueOptions,
                        onChange: view.Handler((ev) => {
                            todosUI.due = typeof ev.value === "string" && ev.value ? ev.value : "none";
                            env.uiChanged.Fire();
                        }),
                    }),
                ]),
                ui.button({
                    key: "dspet-todo-add",
                    text: t("todos.add"),
                    icon: "plus",
                    variant: "primary",
                    onPress: view.Handler(() => addTodo()),
                }),
            ]);

            const statusRow = ui.row({ key: "dspet-todos-status", w: "full", gap: 8, align: "center", justify: "between" }, [
                ui.text(t("todos.count", { done: doneCount, total: todos.length }), {
                    key: "dspet-todos-count",
                    size: 12,
                    color: "text-weak",
                    grow: 1,
                }),
                state.config && state.config.remindersEnabled === false
                    ? ui.text(t("todos.reminders_off"), { key: "dspet-todos-off", size: 11, color: "status-warning" })
                    : ui.text("", { key: "dspet-todos-off-empty", size: 1 }),
            ]);

            let listNode;
            if (todos.length === 0) {
                listNode = ui.col({ key: "dspet-todos-empty", w: "full", grow: 1, justify: "center", align: "center", gap: 8, py: 20 }, [
                    ui.text(t("todos.empty.title"), { key: "dspet-todos-empty-title", size: 16, weight: "semibold", color: "text-strong" }),
                    ui.text(t("todos.empty.body", { name }), {
                        key: "dspet-todos-empty-body",
                        size: 12,
                        color: "text-weak",
                        wrap: true,
                        textAlign: "center",
                        maxW: 380,
                    }),
                ]);
            } else {
                const now = Date.now();
                const rows = todos.map((todo) => {
                    let description = "";
                    if (typeof todo.dueAt === "number" && todo.dueAt > 0) {
                        const when = I18n.Date(todo.dueAt, "monthDayTime");
                        description = todo.done
                            ? when
                            : todo.dueAt < now
                              ? t("todos.due.overdue", { when })
                              : t("todos.due.upcoming", { when });
                    }
                    const overdue = !todo.done && typeof todo.dueAt === "number" && todo.dueAt > 0 && todo.dueAt < now;
                    return ui.row(
                        {
                            key: "todo-" + todo.id,
                            w: "full",
                            gap: 8,
                            align: "center",
                            px: 10,
                            py: 7,
                            radius: 9,
                            fill: todo.done ? "bg-weak" : "surface-2",
                            border: overdue ? "status-danger" : "border-weak",
                            borderWidth: 1,
                        },
                        [
                            ui.box({ key: "todo-main-" + todo.id, grow: 1, minW: 0 }, [
                                ui.checkbox({
                                    key: "todo-check-" + todo.id,
                                    text: todo.text,
                                    description: description || undefined,
                                    checked: todo.done === true,
                                    onChange: view.Handler(() => env.send({ type: "todo_toggle", id: todo.id })),
                                }),
                            ]),
                            ui.iconButton({
                                key: "todo-del-" + todo.id,
                                icon: "trash",
                                help: t("todos.delete.tooltip"),
                                size: "small",
                                variant: "ghost",
                                color: "text-weaker",
                                onPress: view.Handler(() => deleteTodo(todo)),
                            }),
                        ]
                    );
                });
                listNode = ui.col({ key: "dspet-todos-list", w: "full", grow: 1, minH: 0, gap: 6, scrollY: true, py: 2, px: 2 }, rows);
            }

            return ui.col({ key: "dspet-todos-root", w: "full", h: "full", gap: 10, minH: 0 }, [
                header,
                addRow,
                statusRow,
                listNode,
            ]);
        });
    }

    // ------------------------------------------------------------------
    // Notes
    // ------------------------------------------------------------------

    const notesUI = {
        selectedId: null,
        editing: false,
        creating: false,
        filter: "all",
        todoId: "",
        dirty: false,
        savedAt: 0,
        timer: null,
        loading: false,
        pendingCreate: false,
        knownIds: new Set(),
    };

    function loadNoteEditors(note) {
        notesUI.loading = true;
        try {
            env.editors.noteTitle.SetText(note ? note.title || "" : "");
            env.editors.noteBody.SetText(note ? note.body || "" : "");
            env.editors.noteCategory.SetText(note ? note.category || "" : "");
        } finally {
            notesUI.loading = false;
        }
        notesUI.todoId = note && note.todoId ? note.todoId : "";
        notesUI.dirty = false;
    }

    function cancelNoteTimer() {
        if (notesUI.timer) {
            task.cancel(notesUI.timer);
            notesUI.timer = null;
        }
    }

    function flushNoteSave(force) {
        cancelNoteTimer();
        if (!notesUI.dirty) return;
        if (notesUI.creating || !notesUI.selectedId) {
            notesUI.dirty = false;
            return;
        }
        const id = notesUI.selectedId;
        const title = env.editors.noteTitle.Text();
        const body = env.editors.noteBody.Text();
        const category = env.editors.noteCategory.Text();
        const state = env.getState();
        const existing = state ? (state.notes || []).find((n) => n.id === id) : null;
        if (
            !force &&
            existing &&
            existing.title === title &&
            existing.body === body &&
            existing.category === category &&
            (existing.todoId || "") === (notesUI.todoId || "")
        ) {
            notesUI.dirty = false;
            return;
        }
        notesUI.dirty = false;
        notesUI.savedAt = Date.now();
        env.send({
            type: "note_update",
            id,
            title,
            body,
            category,
            todoId: notesUI.todoId || undefined,
            clearTodo: !notesUI.todoId,
        });
    }

    function scheduleNoteSave() {
        if (notesUI.loading) return;
        if (notesUI.creating || !notesUI.selectedId) return;
        notesUI.dirty = true;
        cancelNoteTimer();
        notesUI.timer = task.delay(0.7, () => {
            notesUI.timer = null;
            flushNoteSave(false);
        });
        env.uiChanged.Fire();
    }

    function selectNote(id, edit) {
        flushNoteSave(true);
        cancelNoteTimer();
        const state = env.getState();
        const note = state ? (state.notes || []).find((n) => n.id === id) : null;
        if (!note) return;
        notesUI.selectedId = note.id;
        notesUI.creating = false;
        notesUI.editing = edit === true;
        notesUI.pendingCreate = false;
        loadNoteEditors(note);
        env.uiChanged.Fire();
        if (edit === true) {
            task.defer(() => {
                try {
                    env.editors.noteTitle.Focus();
                } catch {}
            });
        }
    }

    function startNewNote() {
        flushNoteSave(true);
        cancelNoteTimer();
        notesUI.selectedId = null;
        notesUI.creating = true;
        notesUI.editing = true;
        notesUI.pendingCreate = false;
        loadNoteEditors(null);
        env.uiChanged.Fire();
        task.defer(() => {
            try {
                env.editors.noteTitle.Focus();
            } catch {}
        });
    }

    function cancelCreatingNote() {
        notesUI.creating = false;
        notesUI.editing = false;
        notesUI.dirty = false;
        loadNoteEditors(null);
        env.uiChanged.Fire();
    }

    function commitNewNote() {
        const title = env.editors.noteTitle.Text().trim();
        const body = env.editors.noteBody.Text();
        const category = env.editors.noteCategory.Text().trim();
        if (!title && !body.trim() && !category) {
            task.defer(() => {
                try {
                    env.editors.noteTitle.Focus();
                } catch {}
            });
            return;
        }
        notesUI.pendingCreate = true;
        notesUI.creating = false;
        notesUI.editing = false;
        notesUI.dirty = false;
        cancelNoteTimer();
        env.send({
            type: "note_create",
            title: title || undefined,
            body,
            category: category || undefined,
            todoId: notesUI.todoId || undefined,
        });
        env.uiChanged.Fire();
    }

    function finishNoteEditing() {
        flushNoteSave(true);
        notesUI.editing = false;
        env.uiChanged.Fire();
    }

    async function deleteNote(note) {
        const displayTitle = note.title && note.title.trim() ? note.title : t("notes.untitled");
        const ok = await Dialog.ConfirmAsync({
            title: t("notes.delete.title"),
            body: t("notes.delete.body", { title: displayTitle }),
            confirmLabel: t("notes.delete.confirm"),
            cancelLabel: t("common.cancel"),
            destructive: true,
        });
        if (!ok) return;
        cancelNoteTimer();
        if (notesUI.selectedId === note.id) {
            notesUI.selectedId = null;
            notesUI.editing = false;
            notesUI.creating = false;
            loadNoteEditors(null);
        }
        env.send({ type: "note_delete", id: note.id });
        env.uiChanged.Fire();
    }

    function togglePin(note) {
        flushNoteSave(true);
        env.send({ type: "note_update", id: note.id, pinned: !note.pinned });
    }

    function toggleArchive(note) {
        flushNoteSave(true);
        env.send({ type: "note_update", id: note.id, archived: !note.archived });
    }

    function filteredNotes(notes) {
        if (notesUI.filter === "pinned") return notes.filter((n) => n.pinned && !n.archived);
        if (notesUI.filter === "archived") return notes.filter((n) => n.archived);
        return notes.filter((n) => !n.archived);
    }

    function noteListItem(view, note, selected, todoTitle) {
        const title = note.title && note.title.trim() ? note.title : t("notes.untitled");
        const meta = [t("notes.updated", { when: I18n.Date(note.updatedAt, "monthDayTime") })];
        const badges = [];
        if (note.category) badges.push(ui.badge({ key: "badge-cat-" + note.id, text: note.category, variant: "subtle" }));
        if (note.pinned) badges.push(ui.badge({ key: "badge-pin-" + note.id, text: t("notes.pinned"), variant: "accent" }));
        if (note.archived) badges.push(ui.badge({ key: "badge-arch-" + note.id, text: t("notes.archived"), variant: "neutral" }));
        if (note.todoId) badges.push(ui.badge({ key: "badge-todo-" + note.id, text: todoTitle ? "To-do" : "To-do", variant: "success" }));
        return ui.col(
            {
                key: "note-row-" + note.id,
                w: "full",
                gap: 4,
                px: 10,
                py: 8,
                radius: 8,
                selected: selected,
                hover: selected ? "surface-selected" : "surface-hover",
                cursor: "pointer",
                onPress: view.Handler(() => selectNote(note.id, false)),
            },
            [
                ui.text(title, { key: "note-row-title-" + note.id, size: 13, weight: "semibold", color: "text-base", maxLines: 2, wrap: true }),
                badges.length > 0
                    ? ui.row({ key: "note-row-badges-" + note.id, gap: 4, wrap: true, align: "center" }, badges)
                    : ui.text("", { key: "note-row-badges-empty-" + note.id, size: 1 }),
                ui.text(meta[0], { key: "note-row-meta-" + note.id, size: 10, color: "text-weaker", truncate: true }),
            ]
        );
    }

    function renderNotes(view) {
        const locale = I18n.Locale();
        const version =
            (env.getState() ? env.getState().rev : 0) +
            ":" +
            locale.id +
            ":" +
            env.uiChanged.Version() +
            ":" +
            (notesUI.selectedId || "") +
            ":" +
            (notesUI.editing ? "e" : "v") +
            (notesUI.creating ? "c" : "") +
            ":" +
            notesUI.filter +
            ":" +
            notesUI.todoId +
            ":" +
            (notesUI.dirty ? "d" : "s") +
            ":" +
            env.editors.noteTitle.Version() +
            ":" +
            env.editors.noteBody.Version() +
            ":" +
            env.editors.noteCategory.Version() +
            ":" +
            env.image(idleClipFile()).status;
        return view.Memo("dspet-notes", version, () => {
            const state = env.getState();
            const header = ui.dialogHeader({
                key: "dspet-notes-header",
                title: t("notes.title"),
                description: t("notes.description"),
                closeLabel: t("common.close"),
            });
            if (!state) {
                return ui.col({ key: "dspet-notes-root", w: "full", h: "full", gap: 12 }, [
                    header,
                    ui.col({ key: "dspet-notes-wait", grow: 1, justify: "center", align: "center" }, [
                        ui.text(t("settings.connecting"), { color: "text-weak" }),
                    ]),
                ]);
            }
            const notes = Array.isArray(state.notes) ? state.notes : [];
            const todos = Array.isArray(state.todos) ? state.todos : [];
            const visibleNotes = filteredNotes(notes);
            const selected = notesUI.selectedId ? notes.find((n) => n.id === notesUI.selectedId) : null;

            const filterItems = [
                { id: "all", label: t("notes.filter.all") },
                { id: "pinned", label: t("notes.filter.pinned") },
                { id: "archived", label: t("notes.filter.archived") },
            ];
            const left = ui.col(
                {
                    key: "dspet-notes-left",
                    w: 250,
                    minW: 220,
                    h: "full",
                    gap: 8,
                    px: 10,
                    py: 10,
                    radius: 10,
                    fill: "bg-weak",
                },
                [
                    ui.button({
                        key: "dspet-notes-new",
                        text: t("notes.new"),
                        icon: "plus",
                        variant: "primary",
                        size: "small",
                        onPress: view.Handler(() => startNewNote()),
                    }),
                    ui.tabs({
                        key: "dspet-notes-filters",
                        items: filterItems,
                        value: notesUI.filter,
                        variant: "underline",
                        size: "small",
                        onChange: view.Handler((ev) => {
                            notesUI.filter = typeof ev.value === "string" && ev.value ? ev.value : "all";
                            env.uiChanged.Fire();
                        }),
                    }),
                    visibleNotes.length > 0
                        ? ui.col(
                              { key: "dspet-notes-list", w: "full", grow: 1, minH: 0, gap: 4, scrollY: true, py: 2 },
                              visibleNotes.map((note) => {
                                  const todo = note.todoId ? todos.find((todo) => todo.id === note.todoId) : null;
                                  return noteListItem(view, note, selected && selected.id === note.id, todo ? todo.text : "");
                              })
                          )
                        : ui.col({ key: "dspet-notes-list-empty", w: "full", grow: 1, justify: "center", align: "center", gap: 6, px: 8 }, [
                              ui.text(t("notes.empty.title"), { key: "dspet-notes-empty-title", size: 14, weight: "semibold", color: "text-strong", textAlign: "center" }),
                              ui.text(t("notes.empty.body"), {
                                  key: "dspet-notes-empty-body",
                                  size: 11,
                                  color: "text-weak",
                                  wrap: true,
                                  textAlign: "center",
                              }),
                          ]),
                ]
            );

            let right;
            if (notesUI.creating) {
                const canCreate = !!(env.editors.noteTitle.Text().trim() || env.editors.noteBody.Text().trim() || env.editors.noteCategory.Text().trim());
                const todoOptions = [{ value: "", label: t("notes.editor.noTodo") }].concat(
                    todos.map((todo) => ({ value: todo.id, label: todo.text }))
                );
                right = ui.col({ key: "dspet-note-editor", w: "full", grow: 1, minH: 0, h: "full", gap: 8 }, [
                    ui.field({
                        key: "dspet-note-title",
                        editor: env.editors.noteTitle,
                        placeholder: t("notes.editor.title.placeholder"),
                        w: "full",
                    }),
                    ui.row({ key: "dspet-note-meta-row", w: "full", gap: 8, align: "center" }, [
                        ui.field({
                            key: "dspet-note-category",
                            editor: env.editors.noteCategory,
                            placeholder: t("notes.editor.category.placeholder"),
                            grow: 1,
                        }),
                        ui.box({ key: "dspet-note-todo-wrap", w: 210 }, [
                            ui.select({
                                key: "dspet-note-todo",
                                value: notesUI.todoId,
                                options: todoOptions,
                                placeholder: t("notes.editor.todo"),
                                onChange: view.Handler((ev) => {
                                    notesUI.todoId = typeof ev.value === "string" ? ev.value : "";
                                    env.uiChanged.Fire();
                                }),
                            }),
                        ]),
                    ]),
                    ui.field({
                        key: "dspet-note-body",
                        editor: env.editors.noteBody,
                        placeholder: t("notes.editor.body.placeholder"),
                        multiline: true,
                        grow: 1,
                        minH: 0,
                        w: "full",
                    }),
                    ui.row({ key: "dspet-note-editor-actions", w: "full", gap: 8, justify: "end" }, [
                        ui.button({
                            key: "dspet-note-cancel-create",
                            text: t("notes.action.cancel"),
                            size: "small",
                            variant: "ghost",
                            onPress: view.Handler(() => cancelCreatingNote()),
                        }),
                        ui.button({
                            key: "dspet-note-create",
                            text: t("notes.action.create"),
                            icon: "check",
                            size: "small",
                            variant: "primary",
                            disabled: !canCreate,
                            onPress: view.Handler(() => commitNewNote()),
                        }),
                    ]),
                ]);
            } else if (selected && notesUI.editing) {
                const todoOptions = [{ value: "", label: t("notes.editor.noTodo") }].concat(
                    todos.map((todo) => ({ value: todo.id, label: todo.text }))
                );
                right = ui.col({ key: "dspet-note-editor", w: "full", grow: 1, minH: 0, h: "full", gap: 8 }, [
                    ui.field({ key: "dspet-note-title", editor: env.editors.noteTitle, placeholder: t("notes.editor.title.placeholder"), w: "full" }),
                    ui.row({ key: "dspet-note-meta-row", w: "full", gap: 8, align: "center" }, [
                        ui.field({
                            key: "dspet-note-category",
                            editor: env.editors.noteCategory,
                            placeholder: t("notes.editor.category.placeholder"),
                            grow: 1,
                        }),
                        ui.box({ key: "dspet-note-todo-wrap", w: 210 }, [
                            ui.select({
                                key: "dspet-note-todo",
                                value: notesUI.todoId,
                                options: todoOptions,
                                placeholder: t("notes.editor.todo"),
                                onChange: view.Handler((ev) => {
                                    notesUI.todoId = typeof ev.value === "string" ? ev.value : "";
                                    notesUI.dirty = true;
                                    scheduleNoteSave();
                                }),
                            }),
                        ]),
                    ]),
                    ui.field({
                        key: "dspet-note-body",
                        editor: env.editors.noteBody,
                        placeholder: t("notes.editor.body.placeholder"),
                        multiline: true,
                        grow: 1,
                        minH: 0,
                        w: "full",
                    }),
                    ui.row({ key: "dspet-note-editor-actions", w: "full", gap: 8, align: "center" }, [
                        ui.text(notesUI.dirty ? t("notes.saving") : t("notes.saved"), {
                            key: "dspet-note-save-state",
                            size: 11,
                            color: "text-weaker",
                            grow: 1,
                        }),
                        ui.button({
                            key: "dspet-note-done",
                            text: t("notes.action.done"),
                            icon: "check",
                            size: "small",
                            variant: "primary",
                            onPress: view.Handler(() => finishNoteEditing()),
                        }),
                    ]),
                ]);
            } else if (selected) {
                const displayTitle = selected.title && selected.title.trim() ? selected.title : t("notes.untitled");
                const metaBadges = [];
                if (selected.category) metaBadges.push(ui.badge({ key: "note-detail-cat", text: selected.category, variant: "subtle" }));
                if (selected.pinned) metaBadges.push(ui.badge({ key: "note-detail-pin", text: t("notes.pinned"), variant: "accent" }));
                if (selected.archived) metaBadges.push(ui.badge({ key: "note-detail-arch", text: t("notes.archived"), variant: "neutral" }));
                const linkedTodo = selected.todoId ? todos.find((todo) => todo.id === selected.todoId) : null;
                const actions = ui.row({ key: "note-detail-actions", gap: 6, wrap: true, align: "center" }, [
                    ui.button({
                        key: "note-edit",
                        text: t("notes.action.edit"),
                        icon: "edit",
                        size: "small",
                        variant: "outline",
                        onPress: view.Handler(() => selectNote(selected.id, true)),
                    }),
                    ui.button({
                        key: "note-pin",
                        text: t(selected.pinned ? "notes.action.unpin" : "notes.action.pin"),
                        size: "small",
                        variant: "ghost",
                        onPress: view.Handler(() => togglePin(selected)),
                    }),
                    ui.button({
                        key: "note-archive",
                        text: t(selected.archived ? "notes.action.unarchive" : "notes.action.archive"),
                        size: "small",
                        variant: "ghost",
                        onPress: view.Handler(() => toggleArchive(selected)),
                    }),
                    ui.button({
                        key: "note-delete",
                        text: t("notes.action.delete"),
                        icon: "trash",
                        size: "small",
                        variant: "danger",
                        onPress: view.Handler(() => deleteNote(selected)),
                    }),
                ]);
                const metaRows = [];
                metaRows.push(
                    ui.text(t("notes.updated", { when: I18n.Date(selected.updatedAt, "monthDayTime") }), {
                        key: "note-detail-updated",
                        size: 11,
                        color: "text-weaker",
                    })
                );
                if (linkedTodo) {
                    metaRows.push(
                        ui.box(
                            {
                                key: "note-detail-todo",
                                px: 8,
                                py: 3,
                                radius: 6,
                                fill: "status-success-bg",
                                cursor: "pointer",
                                onPress: view.Handler(() => env.openTodos()),
                            },
                            [
                                ui.text(t("notes.linkedTodo", { text: linkedTodo.text }), {
                                    key: "note-detail-todo-text",
                                    size: 11,
                                    color: "status-success",
                                    truncate: true,
                                    maxW: 360,
                                }),
                            ]
                        )
                    );
                }
                const body = selected.body && selected.body.trim();
                right = ui.col({ key: "dspet-note-view", w: "full", grow: 1, minH: 0, h: "full", gap: 8 }, [
                    ui.text(displayTitle, { key: "note-detail-title", size: 20, weight: "bold", color: "text-strong", wrap: true }),
                    ui.row({ key: "note-detail-meta", gap: 8, wrap: true, align: "center" }, [...metaBadges, ...metaRows]),
                    actions,
                    ui.col(
                        { key: "note-detail-body", w: "full", grow: 1, minH: 0, scrollY: true, py: 4, px: 2 },
                        body
                            ? [
                                  ui.markdown({
                                      key: "note-markdown",
                                      source: selected.body,
                                      size: "normal",
                                      selectable: true,
                                      onLink: view.Handler((ev) => {
                                          const href = typeof ev.href === "string" ? ev.href : "";
                                          if (/^https?:\/\//i.test(href)) {
                                              try {
                                                  System.OpenExternal(href);
                                              } catch {}
                                          }
                                      }),
                                  }),
                              ]
                            : [ui.text(t("notes.body.empty"), { key: "note-detail-empty", size: 13, color: "text-weak", wrap: true })]
                    ),
                ]);
            } else {
                right = ui.col(
                    { key: "dspet-note-placeholder", w: "full", grow: 1, h: "full", justify: "center", align: "center", gap: 8 },
                    [
                        ui.image({
                            key: "dspet-note-placeholder-pet",
                            image: env.image(idleClipFile()).id,
                            w: 132,
                            h: 74,
                            fit: "contain",
                        }),
                        ui.text(t("notes.select.title"), { key: "note-placeholder-title", size: 16, weight: "semibold", color: "text-strong" }),
                        ui.text(t("notes.select.body"), { key: "note-placeholder-body", size: 12, color: "text-weak", textAlign: "center" }),
                    ]
                );
            }

            return ui.col({ key: "dspet-notes-root", w: "full", h: "full", gap: 10, minH: 0 }, [
                header,
                ui.row({ key: "dspet-notes-body", w: "full", grow: 1, minH: 0, h: "full", gap: 14 }, [left, right]),
            ]);
        });
    }

    // Editor change listeners (created once).
    env.editors.noteTitle.Changed.Connect(() => scheduleNoteSave());
    env.editors.noteBody.Changed.Connect(() => scheduleNoteSave());
    env.editors.noteCategory.Changed.Connect(() => scheduleNoteSave());

    function onSnapshot(next) {
        const knownBefore = notesUI.knownIds;
        const nextIds = new Set((next.notes || []).map((n) => n.id));
        if (notesUI.pendingCreate) {
            const created = (next.notes || []).find((n) => !knownBefore.has(n.id));
            if (created) {
                notesUI.pendingCreate = false;
                notesUI.selectedId = created.id;
                notesUI.creating = false;
                notesUI.editing = false;
                if (created.archived) notesUI.filter = "archived";
                loadNoteEditors(created);
                env.uiChanged.Fire();
            }
        }
        notesUI.knownIds = nextIds;
        if (notesUI.selectedId && !nextIds.has(notesUI.selectedId) && !notesUI.creating) {
            notesUI.selectedId = null;
            notesUI.editing = false;
            loadNoteEditors(null);
            env.uiChanged.Fire();
        }
    }

    function onNotesDismiss() {
        flushNoteSave(true);
        notesUI.editing = false;
        notesUI.creating = false;
        cancelNoteTimer();
    }

    function selectNoteById(id) {
        selectNote(id, false);
    }

    return {
        renderChat,
        renderTodos,
        renderNotes,
        onSnapshot,
        onNotesDismiss,
        selectNoteById,
        startNewNote,
        focusChat() {
            task.defer(() => {
                try {
                    env.editors.chatInput.Focus();
                } catch {}
            });
        },
        focusTodos() {
            task.defer(() => {
                try {
                    env.editors.todoText.Focus();
                } catch {}
            });
        },
    };
}

module.exports = { createDialogs };
