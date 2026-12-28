//! Line-delimited JSON protocol spoken between the Rust engine (`dspet-core
//! serve`) and the OpenCode GUI plugin.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::catalog::CatalogSummary;
use crate::config::Config;
use crate::store::{ChatMessage, Note, Todo};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, Default)]
pub struct WindowSize {
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub scale: Option<f64>,
}

/// Messages from the GUI plugin to the engine.
#[derive(Debug, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Command {
    Hello {
        #[serde(default)]
        now: Option<u64>,
        #[serde(default)]
        locale: Option<String>,
        #[serde(default)]
        hour: Option<u32>,
        #[serde(default)]
        tz_offset_min: Option<i32>,
        #[serde(default)]
        window: Option<WindowSize>,
        #[serde(default)]
        reduced_motion: Option<bool>,
        #[serde(default)]
        platform: Option<String>,
        #[serde(default)]
        options: Option<Value>,
    },
    Viewport {
        width: f64,
        height: f64,
        #[serde(default)]
        scale: Option<f64>,
    },
    SetConfig {
        config: Config,
    },
    PatchConfig {
        patch: Value,
    },
    Pointer {
        #[serde(default)]
        pet_id: Option<String>,
        event: PointerCommand,
    },
    Work {
        status: String,
        #[serde(default)]
        detail: Option<String>,
        #[serde(default)]
        reasoning: Option<String>,
        #[serde(default)]
        command: Option<String>,
        #[serde(default)]
        question: Option<String>,
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        title: Option<String>,
    },
    Action {
        #[serde(default)]
        pet_id: Option<String>,
        action: String,
        #[serde(default)]
        value: Option<Value>,
    },
    Speak {
        #[serde(default)]
        pet_id: Option<String>,
        text: String,
        #[serde(default)]
        duration_ms: Option<u64>,
        #[serde(default)]
        animation: Option<String>,
        #[serde(default)]
        kind: Option<String>,
    },
    ChatSend {
        text: String,
    },
    ChatClear,
    AiResult {
        id: u64,
        ok: bool,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        error: Option<String>,
    },
    TodoAdd {
        text: String,
        #[serde(default)]
        due_at: Option<u64>,
    },
    TodoToggle {
        id: String,
    },
    TodoRemove {
        id: String,
    },
    TodoUpdate {
        id: String,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        due_at: Option<u64>,
        #[serde(default)]
        clear_due: Option<bool>,
    },
    NoteCreate {
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        body: Option<String>,
        #[serde(default)]
        category: Option<String>,
        #[serde(default)]
        todo_id: Option<String>,
    },
    NoteUpdate {
        id: String,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        body: Option<String>,
        #[serde(default)]
        category: Option<String>,
        #[serde(default)]
        todo_id: Option<String>,
        #[serde(default)]
        clear_todo: Option<bool>,
        #[serde(default)]
        pinned: Option<bool>,
        #[serde(default)]
        archived: Option<bool>,
    },
    NoteDelete {
        id: String,
    },
    SetLocale {
        locale: String,
        #[serde(default)]
        hour: Option<u32>,
        #[serde(default)]
        tz_offset_min: Option<i32>,
    },
    Visibility {
        visible: bool,
        #[serde(default)]
        focused: Option<bool>,
    },
    Ping {
        #[serde(default)]
        now: Option<u64>,
    },
    Shutdown,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum PointerCommand {
    Click,
    DragDown {
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
    },
    DragMove {
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
    },
    DragUp {
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
        #[serde(default)]
        cancelled: Option<bool>,
        #[serde(default)]
        snap: Option<bool>,
        #[serde(default)]
        vx: Option<f64>,
        #[serde(default)]
        vy: Option<f64>,
    },
    Hover {
        entered: bool,
    },
    Context {
        x: f64,
        y: f64,
    },
    DismissBubble,
}

/// Messages from the engine to the GUI plugin.
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Outgoing {
    Ready {
        version: String,
        lang: String,
        catalog: CatalogSummary,
    },
    Snapshot {
        snapshot: Box<Snapshot>,
    },
    AiRequest {
        id: u64,
        kind: String,
        system: String,
        messages: Vec<AiMessage>,
        prompt: String,
    },
    Effect {
        name: String,
        data: Value,
    },
    Pong {
        now: u64,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BubbleView {
    pub id: u64,
    pub kind: String,
    pub text: String,
    pub persistent: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetView {
    pub id: String,
    pub name: String,
    pub primary: bool,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub anim: String,
    pub anim_token: u64,
    pub file: String,
    pub duration_ms: u64,
    pub rotate: f64,
    pub scale: f64,
    pub facing: f64,
    pub behavior: String,
    pub sleeping: bool,
    pub z: u64,
    pub bubble: Option<BubbleView>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChatView {
    pub messages: Vec<ChatMessage>,
    pub pending: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsView {
    pub clicks: u64,
    pub animations_played: u64,
    pub todos_done: u64,
    pub notes_count: usize,
    pub awake_since: u64,
    pub backend_pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkRowView {
    pub id: String,
    pub title: String,
    pub status: String,
    pub text: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkView {
    pub status: String,
    pub detail: Option<String>,
    pub session_title: Option<String>,
    pub rows: Vec<WorkRowView>,
    pub busy_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub rev: u64,
    pub now: u64,
    pub lang: String,
    pub pets: Vec<PetView>,
    pub config: Config,
    pub todos: Vec<Todo>,
    pub notes: Vec<Note>,
    pub chat: ChatView,
    pub stats: StatsView,
    pub work: WorkView,
    pub catalog: CatalogSummary,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_commands_with_defaults() {
        let cmd: Command =
            serde_json::from_value(serde_json::json!({"type":"pointer","event":{"phase":"click"}}))
                .unwrap();
        match cmd {
            Command::Pointer {
                pet_id,
                event: PointerCommand::Click,
            } => assert!(pet_id.is_none()),
            other => panic!("unexpected {other:?}"),
        }
        let cmd: Command = serde_json::from_value(serde_json::json!({
            "type":"pointer","petId":"main","event":{"phase":"drag_move","dx":12.5,"dy":-3.0}
        }))
        .unwrap();
        match cmd {
            Command::Pointer {
                pet_id,
                event: PointerCommand::DragMove { dx, dy },
            } => {
                assert_eq!(pet_id.as_deref(), Some("main"));
                assert_eq!(dx, 12.5);
                assert_eq!(dy, -3.0);
            }
            other => panic!("unexpected {other:?}"),
        }
        let cmd: Command = serde_json::from_value(serde_json::json!({
            "type":"work","status":"working","command":"cargo test --workspace"
        }))
        .unwrap();
        match cmd {
            Command::Work {
                status,
                command,
                reasoning,
                question,
                ..
            } => {
                assert_eq!(status, "working");
                assert_eq!(command.as_deref(), Some("cargo test --workspace"));
                assert!(reasoning.is_none());
                assert!(question.is_none());
            }
            other => panic!("unexpected {other:?}"),
        }
        let cmd: Command = serde_json::from_value(serde_json::json!({
            "type":"work","status":"waiting","question":"Which directory should I use?"
        }))
        .unwrap();
        match cmd {
            Command::Work {
                status, question, ..
            } => {
                assert_eq!(status, "waiting");
                assert_eq!(question.as_deref(), Some("Which directory should I use?"));
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn outgoing_is_tagged() {
        let out = Outgoing::Pong { now: 5 };
        let v = serde_json::to_value(out).unwrap();
        assert_eq!(v["type"], "pong");
        assert_eq!(v["now"], 5);
    }
}
