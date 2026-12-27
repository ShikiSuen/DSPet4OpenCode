//! Plain-file persistent storage under the plugin's data directory.
//!
//! Files are intentionally human-readable JSON:
//!   config.json   – config plus last dropped position
//!   todos.json    – to-do list
//!   notes.json    – notes
//!   memory.json   – pet chat history

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::Config;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
    pub created_at: u64,
    #[serde(default)]
    pub due_at: Option<u64>,
    #[serde(default)]
    pub completed_at: Option<u64>,
    /// Last time the pet reminded the user about this item.
    #[serde(default)]
    pub last_reminded_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub todo_id: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub role: Role,
    pub text: String,
    pub at: u64,
    /// "ai", "local", or "whisper-fallback".
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedPosition {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Persisted {
    #[serde(default)]
    pub config: Config,
    #[serde(default)]
    pub position: Option<SavedPosition>,
}

pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    fn read_json<T: for<'de> Deserialize<'de>>(&self, name: &str) -> Option<T> {
        let path = self.path(name);
        let bytes = fs::read(&path).ok()?;
        match serde_json::from_slice::<T>(&bytes) {
            Ok(value) => Some(value),
            Err(err) => {
                eprintln!("dspet-core: ignoring corrupt {}: {err}", path.display());
                None
            }
        }
    }

    fn write_json<T: Serialize>(&self, name: &str, value: &T) -> std::io::Result<()> {
        if let Some(parent) = self.dir.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = fs::create_dir_all(parent);
            }
        }
        fs::create_dir_all(&self.dir)?;
        let path = self.path(name);
        let tmp = self.path(&format!(".{name}.tmp"));
        let data = serde_json::to_vec_pretty(value).map_err(std::io::Error::other)?;
        {
            let mut file = fs::File::create(&tmp)?;
            file.write_all(&data)?;
            file.write_all(b"\n")?;
            file.sync_all().ok();
        }
        fs::rename(&tmp, &path)?;
        Ok(())
    }

    pub fn load_persisted(&self) -> Persisted {
        let mut persisted: Persisted = self.read_json("config.json").unwrap_or_default();
        persisted.config.sanitize();
        persisted
    }

    pub fn save_persisted(&self, value: &Persisted) {
        if let Err(err) = self.write_json("config.json", value) {
            eprintln!("dspet-core: failed to save config.json: {err}");
        }
    }

    pub fn load_todos(&self) -> Vec<Todo> {
        self.read_json::<Vec<Todo>>("todos.json")
            .unwrap_or_default()
    }

    pub fn save_todos(&self, todos: &[Todo]) {
        if let Err(err) = self.write_json("todos.json", &todos) {
            eprintln!("dspet-core: failed to save todos.json: {err}");
        }
    }

    pub fn load_notes(&self) -> Vec<Note> {
        self.read_json::<Vec<Note>>("notes.json")
            .unwrap_or_default()
    }

    pub fn save_notes(&self, notes: &[Note]) {
        if let Err(err) = self.write_json("notes.json", &notes) {
            eprintln!("dspet-core: failed to save notes.json: {err}");
        }
    }

    pub fn load_messages(&self) -> Vec<ChatMessage> {
        self.read_json::<Vec<ChatMessage>>("memory.json")
            .unwrap_or_default()
    }

    pub fn save_messages(&self, messages: &[ChatMessage]) {
        if let Err(err) = self.write_json("memory.json", &messages) {
            eprintln!("dspet-core: failed to save memory.json: {err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dspet-store-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn round_trips_state_and_survives_corruption() {
        let dir = temp_dir("roundtrip");
        let store = Store::new(&dir);
        let persisted = Persisted {
            config: Config {
                size: 410.0,
                ..Default::default()
            },
            position: Some(SavedPosition { x: 10.0, y: 20.0 }),
        };
        store.save_persisted(&persisted);
        let loaded = store.load_persisted();
        assert_eq!(loaded.config.size, 410.0);
        assert_eq!(loaded.position.unwrap().x, 10.0);

        fs::write(dir.join("todos.json"), b"{not json").unwrap();
        assert!(store.load_todos().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn saves_and_loads_todos_notes_messages() {
        let dir = temp_dir("collections");
        let store = Store::new(&dir);
        let todo = Todo {
            id: "t1".into(),
            text: "ship it".into(),
            done: false,
            created_at: 1,
            due_at: Some(2),
            completed_at: None,
            last_reminded_at: None,
        };
        store.save_todos(std::slice::from_ref(&todo));
        assert_eq!(store.load_todos()[0].text, "ship it");
        let note = Note {
            id: "n1".into(),
            title: "T".into(),
            body: "B".into(),
            category: "c".into(),
            pinned: false,
            archived: false,
            todo_id: None,
            created_at: 1,
            updated_at: 1,
        };
        store.save_notes(std::slice::from_ref(&note));
        assert_eq!(store.load_notes()[0].title, "T");
        let msg = ChatMessage {
            id: "m1".into(),
            role: Role::User,
            text: "hi".into(),
            at: 3,
            source: None,
        };
        store.save_messages(std::slice::from_ref(&msg));
        assert_eq!(store.load_messages()[0].text, "hi");
        let _ = fs::remove_dir_all(&dir);
    }
}
