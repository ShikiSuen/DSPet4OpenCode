//! User-facing configuration. The same object is persisted in `config.json`,
//! sent to the GUI plugin in every snapshot, edited by the Settings page, and
//! returned from `set_config`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Corner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

impl Corner {
    pub fn as_str(self) -> &'static str {
        match self {
            Corner::TopLeft => "top-left",
            Corner::TopRight => "top-right",
            Corner::BottomLeft => "bottom-left",
            Corner::BottomRight => "bottom-right",
        }
    }

    pub fn parse(value: &str) -> Option<Corner> {
        match value {
            "top-left" => Some(Corner::TopLeft),
            "top-right" => Some(Corner::TopRight),
            "bottom-left" => Some(Corner::BottomLeft),
            "bottom-right" => Some(Corner::BottomRight),
            _ => None,
        }
    }
}

/// Shadow style for the in-window (non-singleton) pet. Bubbles keep their own elevation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PetShadow {
    #[default]
    Blob,
    Drop,
    None,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    /// Show the pet in the OpenCode window.
    pub visible: bool,
    /// Show the pet in its own transparent always-on-top desktop window.
    pub desktop_pet: bool,
    /// Display name used in the UI and by the AI persona.
    pub name: String,
    /// Custom persona prompt. Empty means the localized default.
    pub persona: String,
    /// Display width in logical points; height follows the 16:9 clip aspect.
    pub size: f64,
    /// Corner the pet returns to on start and on "Return home".
    pub corner: Corner,
    pub margin_x: f64,
    pub margin_y: f64,
    /// Let the pet wander around the window on its own.
    pub auto_roam: bool,
    /// Let the pet play random clips from the dsh-pet action pools.
    pub random_actions: bool,
    /// Play a reaction and bubble when clicked.
    pub click_reactions: bool,
    /// Follow OpenCode session activity with work-status clips and bubbles.
    pub work_sync: bool,
    /// Ambient non-work messages: greetings, action lines, sleep talk and automatic
    /// whispers. Off by default; work status, reminders and direct interactions stay on.
    pub chatter_enabled: bool,
    /// Periodic idle chatter (local lines, or AI when `ai_whisper` is on).
    pub whisper_enabled: bool,
    /// Minutes between automatic whispers (1..=1440).
    pub whisper_interval_min: u32,
    /// Send chat messages to the active OpenCode server.
    pub ai_chat: bool,
    /// Generate periodic whispers with the active OpenCode model (costs tokens).
    pub ai_whisper: bool,
    /// Recent chat turns included in AI chat requests (0..=30).
    pub chat_memory_rounds: u32,
    /// Remind about due to-dos with a bubble.
    pub reminders_enabled: bool,
    /// Occasionally mutter in its sleep.
    pub sleep_talk: bool,
    /// Speech and status bubbles.
    pub bubbles: bool,
    /// Follow the host's reduced-motion preference. Set by the GUI.
    pub reduced_motion: bool,
    /// "auto", "en", "zh-Hant" or "zh-Hans".
    pub language: String,
    /// Show the pet's name when hovering.
    pub show_name_on_hover: bool,
    /// On macOS, use the animated WebP fallback instead of HEVC MOV video.
    /// Defaults to true on every Mac because current OpenCode Desktop video
    /// output drops the HEVC alpha plane; users on a fixed host can opt out.
    pub macos_webp: bool,
    /// Play HEVC MOV animations at 2× (48 fps effective). Only affects the
    /// macOS MOV path; WebP assets are already authored with 2× timing and are
    /// unaffected.
    pub macos_mov_2x: bool,
    /// Let a fast drag release throw the pet with physics. Off by default.
    pub allow_throw: bool,
    /// Scale applied to throw velocity (0.4..=2.0).
    pub throw_power: f64,
    /// Use a stiff, immediate drag follow instead of a spring.
    pub rigid_drag: bool,
    /// Tilt the pet while it flies through the air.
    pub flight_tilt: bool,
    /// Shadow style for the in-window (non-singleton) pet.
    pub pet_shadow: PetShadow,
}

/// Every macOS build defaults to WebP.
///
/// OpenCode Desktop's live macOS player requests NV12 pixel buffers from
/// `AVPlayerItemVideoOutput`, which has no alpha plane; HEVC-with-Alpha MOV
/// therefore renders a black rectangle behind the pet in real windows.
/// Users on a host whose player preserves alpha can opt into MOV with
/// `macosWebp: false`.
pub fn default_macos_webp_for(os: &str) -> bool {
    os == "macos"
}

fn default_macos_webp() -> bool {
    default_macos_webp_for(std::env::consts::OS)
}

impl Default for Config {
    fn default() -> Self {
        Self {
            visible: true,
            desktop_pet: false,
            name: "小鯨".to_owned(),
            persona: String::new(),
            size: 300.0,
            corner: Corner::TopRight,
            margin_x: 28.0,
            margin_y: 180.0,
            auto_roam: false,
            random_actions: true,
            click_reactions: false,
            work_sync: true,
            chatter_enabled: false,
            whisper_enabled: true,
            whisper_interval_min: 4,
            ai_chat: true,
            ai_whisper: false,
            chat_memory_rounds: 8,
            reminders_enabled: true,
            sleep_talk: true,
            bubbles: true,
            reduced_motion: false,
            language: "auto".to_owned(),
            show_name_on_hover: true,
            macos_webp: default_macos_webp(),
            macos_mov_2x: true,
            allow_throw: false,
            throw_power: 1.0,
            rigid_drag: false,
            flight_tilt: true,
            pet_shadow: PetShadow::Blob,
        }
    }
}

impl Config {
    /// Clamp every numeric field and normalize strings. Returns true when the
    /// config changed.
    pub fn sanitize(&mut self) -> bool {
        let before = self.clone();
        self.name = clean_line(&self.name, 40);
        if self.name.is_empty() {
            self.name = "小鯨".to_owned();
        }
        // Persona can be long, but keep memory bounded.
        if self.persona.chars().count() > 2000 {
            self.persona = self.persona.chars().take(2000).collect();
        }
        self.size = match self.size {
            n if n.is_finite() => n.clamp(160.0, 720.0),
            _ => 300.0,
        };
        self.margin_x = clamp_finite(self.margin_x, 0.0, 4000.0, 28.0);
        self.margin_y = clamp_finite(self.margin_y, 0.0, 4000.0, 180.0);
        if self.desktop_pet {
            // The singleton desktop window moves via OS window placement; roaming there is
            // deliberately disabled (and keeps focus-safe plugin hosts quiet).
            self.auto_roam = false;
        }
        self.whisper_interval_min = self.whisper_interval_min.clamp(1, 1440);
        self.chat_memory_rounds = self.chat_memory_rounds.min(30);
        self.throw_power = clamp_finite(self.throw_power, 0.4, 2.0, 1.0);
        self.language = match self.language.trim() {
            "" | "auto" => "auto".to_owned(),
            "en" => "en".to_owned(),
            "zh-Hant" | "zht" | "zh-TW" => "zh-Hant".to_owned(),
            "zh-Hans" | "zh" | "zh-CN" => "zh-Hans".to_owned(),
            _ => "auto".to_owned(),
        };
        *self != before
    }

    /// Apply a partial JSON object on top of this config. Unknown keys are
    /// ignored; recognized keys are replaced, then sanitized.
    pub fn apply_patch(&mut self, patch: &serde_json::Value) {
        let Ok(serde_json::Value::Object(map)) =
            serde_json::from_value::<serde_json::Value>(patch.clone())
        else {
            return;
        };
        if map.is_empty() {
            return;
        }
        if let Ok(mut base) = serde_json::to_value(&*self) {
            if let Some(obj) = base.as_object_mut() {
                for (k, v) in map {
                    obj.insert(k, v);
                }
            }
            if let Ok(next) = serde_json::from_value::<Config>(base) {
                *self = next;
                self.sanitize();
            }
        }
    }
}

fn clamp_finite(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback
    }
}

fn clean_line(value: &str, max_chars: usize) -> String {
    value
        .chars()
        .filter(|c| !c.is_control() || *c == ' ')
        .take(max_chars)
        .collect::<String>()
        .trim()
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_sane_and_idempotent() {
        let mut c = Config::default();
        assert!(!c.sanitize());
        assert_eq!(c.corner, Corner::TopRight);
        assert!(!c.auto_roam);
        assert!(!c.allow_throw);
        assert!(!c.chatter_enabled);
        assert!(c.visible);
    }

    #[test]
    fn throw_defaults_off_and_can_be_enabled() {
        let legacy: Config = serde_json::from_str(r#"{"name":"Legacy"}"#).unwrap();
        assert!(!legacy.allow_throw);
        let mut c = Config::default();
        c.apply_patch(&serde_json::json!({"allowThrow": true}));
        assert!(c.allow_throw);
        c.apply_patch(&serde_json::json!({"allowThrow": false}));
        assert!(!c.allow_throw);
    }

    #[test]
    fn chatter_defaults_off_and_can_be_enabled() {
        let legacy: Config = serde_json::from_str(r#"{"name":"Legacy"}"#).unwrap();
        assert!(!legacy.chatter_enabled);
        let mut c = Config::default();
        c.apply_patch(&serde_json::json!({"chatterEnabled": true}));
        assert!(c.chatter_enabled);
        c.apply_patch(&serde_json::json!({"chatterEnabled": false}));
        assert!(!c.chatter_enabled);
    }

    #[test]
    fn sanitize_clamps_bad_values() {
        let mut c = Config {
            size: 9999.0,
            whisper_interval_min: 0,
            throw_power: 50.0,
            margin_x: f64::NAN,
            language: "klingon".into(),
            ..Default::default()
        };
        assert!(c.sanitize());
        assert_eq!(c.size, 720.0);
        assert_eq!(c.whisper_interval_min, 1);
        assert_eq!(c.throw_power, 2.0);
        assert_eq!(c.margin_x, 28.0);
        assert_eq!(c.language, "auto");
    }

    #[test]
    fn macos_webp_defaults_by_architecture() {
        assert!(default_macos_webp_for("macos"));
        assert!(!default_macos_webp_for("linux"));
        assert!(!default_macos_webp_for("windows"));
        let default = Config::default();
        assert_eq!(
            default.macos_webp,
            default_macos_webp_for(std::env::consts::OS)
        );
        // Existing config.json files without the new field pick the same
        // architecture-dependent default.
        let legacy: Config = serde_json::from_str(r#"{"name":"Legacy"}"#).unwrap();
        assert_eq!(legacy.macos_webp, default.macos_webp);
    }

    #[test]
    fn desktop_pet_forces_auto_roam_off() {
        let mut c = Config::default();
        c.apply_patch(&serde_json::json!({"desktopPet": true, "autoRoam": true}));
        assert!(c.desktop_pet);
        assert!(!c.auto_roam);
        c.apply_patch(&serde_json::json!({"desktopPet": false, "autoRoam": true}));
        assert!(!c.desktop_pet);
        assert!(c.auto_roam);
    }

    #[test]
    fn pet_shadow_defaults_to_blob_and_accepts_all_styles() {
        let legacy: Config = serde_json::from_str(r#"{"name":"Legacy"}"#).unwrap();
        assert_eq!(legacy.pet_shadow, PetShadow::Blob);
        let mut c = Config::default();
        for (value, expected) in [
            ("drop", PetShadow::Drop),
            ("none", PetShadow::None),
            ("blob", PetShadow::Blob),
        ] {
            c.apply_patch(&serde_json::json!({ "petShadow": value }));
            assert_eq!(c.pet_shadow, expected);
        }
    }

    #[test]
    fn partial_patch_keeps_other_fields() {
        let mut c = Config::default();
        c.apply_patch(&serde_json::json!({"size": 420, "autoRoam": false, "bogus": 1}));
        assert_eq!(c.size, 420.0);
        assert!(!c.auto_roam);
        assert_eq!(c.name, "小鯨");
    }
}
