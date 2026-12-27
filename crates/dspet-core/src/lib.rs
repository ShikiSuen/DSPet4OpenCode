//! DSPet core: the Rust engine behind the DSPet OpenCode Desktop addon.
//!
//! The crate compiles to a library (for tests and embedders) and the
//! `dspet-core` sidecar binary, which speaks newline-delimited JSON over
//! stdin/stdout with the GUI plugin in `gui/`.

pub mod catalog;
pub mod config;
pub mod content;
pub mod engine;
pub mod protocol;
pub mod rng;
pub mod store;

pub use catalog::Catalog;
pub use config::{Config, Corner};
pub use engine::{unix_ms, Engine, WorkStatus};
pub use protocol::{Command, Outgoing, Snapshot};
