//! The DSPet simulation: animation scheduling, drag/throw physics, work-status
//! sync, sleeping, bubbles, to-dos/reminders, notes, chat memory and AI request
//! orchestration. No I/O happens here except through `store`, which keeps the
//! engine deterministic and easy to test.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::catalog::{Catalog, CatalogSummary};
use crate::config::{Config, Corner};
use crate::content::{self, Lang};
use crate::protocol::{
    AiMessage, BubbleView, ChatView, Command, Outgoing, PetView, PointerCommand, Snapshot,
    StatsView, WindowSize, WorkRowView, WorkView,
};
use crate::rng::Rng;
use crate::store::{ChatMessage, Note, Persisted, Role, SavedPosition, Store, Todo};

const FRAME_MS: u64 = 16;
const DEFAULT_WIDTH: f64 = 1600.0;
const DEFAULT_HEIGHT: f64 = 1000.0;
const GRAVITY: f64 = 1600.0;
const RESTITUTION: f64 = 0.55;
const GROUND_FRICTION: f64 = 3.2;
const SPRING_K: f64 = 300.0;
const SPRING_C: f64 = 28.0;
const MAX_BUBBLE_CHARS: usize = 240;
const MAX_REASONING_CHARS: usize = 100;
const MAX_COMMAND_CHARS: usize = 100;
const MAX_QUESTION_CHARS: usize = 100;
const MAX_MESSAGES: usize = 400;
const MAX_WORK_ROWS: usize = 4;
const WORK_STALE_MS: u64 = 180_000;
const WORK_TERMINAL_TTL_MS: u64 = 10_000;

pub fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WorkStatus {
    #[default]
    Idle,
    Thinking,
    Working,
    Organizing,
    Waiting,
    Success,
    Error,
}

impl WorkStatus {
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value.trim().to_ascii_lowercase().as_str() {
            "idle" | "none" | "stopped" => WorkStatus::Idle,
            "thinking" | "start" | "reasoning" => WorkStatus::Thinking,
            "working" | "tool" | "calling" | "busy" => WorkStatus::Working,
            "organizing" | "result" | "tidying" => WorkStatus::Organizing,
            "waiting" | "approval" | "asked" | "permission" => WorkStatus::Waiting,
            "success" | "done" | "completed" | "succeeded" => WorkStatus::Success,
            "error" | "failed" | "interrupted" => WorkStatus::Error,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            WorkStatus::Idle => "idle",
            WorkStatus::Thinking => "thinking",
            WorkStatus::Working => "working",
            WorkStatus::Organizing => "organizing",
            WorkStatus::Waiting => "waiting",
            WorkStatus::Success => "success",
            WorkStatus::Error => "error",
        }
    }

    pub fn in_progress(self) -> bool {
        matches!(
            self,
            WorkStatus::Thinking
                | WorkStatus::Working
                | WorkStatus::Organizing
                | WorkStatus::Waiting
        )
    }

    fn pool_index(self) -> usize {
        match self {
            WorkStatus::Thinking => 0,
            WorkStatus::Working => 1,
            WorkStatus::Organizing => 2,
            WorkStatus::Waiting => 3,
            WorkStatus::Success => 4,
            WorkStatus::Error => 5,
            WorkStatus::Idle => 0,
        }
    }
}

fn work_bubble_kind(status: WorkStatus) -> &'static str {
    if status == WorkStatus::Waiting {
        "decision"
    } else {
        "status"
    }
}

fn work_status_priority(status: WorkStatus) -> u8 {
    match status {
        WorkStatus::Waiting => 50,
        WorkStatus::Working => 40,
        WorkStatus::Organizing => 35,
        WorkStatus::Thinking => 30,
        _ => 0,
    }
}

fn render_session_bubble(
    lang: Lang,
    status: WorkStatus,
    detail: Option<&str>,
    reasoning: Option<&str>,
    command: Option<&str>,
    question: Option<&str>,
) -> String {
    if status == WorkStatus::Thinking {
        if let Some(reasoning) = reasoning {
            return reasoning.to_owned();
        }
    }
    if status == WorkStatus::Working {
        if let Some(command) = command {
            return command.to_owned();
        }
    }
    if status == WorkStatus::Waiting {
        return content::waiting_bubble(lang, question);
    }
    content::work_bubble(lang, status.as_str(), detail)
}

#[derive(Debug, Clone)]
struct SessionWork {
    id: String,
    title: Option<String>,
    status: WorkStatus,
    detail: Option<String>,
    reasoning: Option<String>,
    command: Option<String>,
    question: Option<String>,
    seq: u64,
    expires_at: Option<u64>,
}

#[derive(Debug, Clone, Default)]
struct WorkState {
    status: WorkStatus,
    detail: Option<String>,
    reasoning: Option<String>,
    command: Option<String>,
    question: Option<String>,
    session_id: Option<String>,
    session_title: Option<String>,
    since: u64,
    sessions: HashMap<String, SessionWork>,
    seq: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum After {
    Idle,
    Resume,
}

#[derive(Debug, Clone)]
enum Mode {
    Idle,
    Acting {
        after: After,
    },
    Moving {
        from: [f64; 2],
        to: [f64; 2],
        start: u64,
        end: u64,
        lead: u64,
        tail: u64,
    },
    Dragging {
        origin: [f64; 2],
        target: [f64; 2],
        vel: [f64; 2],
        rigid: bool,
        samples: Vec<(u64, f64, f64)>,
    },
    Thrown {
        vel: [f64; 2],
    },
    SleepStart,
    SleepLoop,
    SleepWake,
    Working,
}

impl Mode {
    fn name(&self) -> &'static str {
        match self {
            Mode::Idle => "idle",
            Mode::Acting { .. } => "acting",
            Mode::Moving { .. } => "moving",
            Mode::Dragging { .. } => "dragging",
            Mode::Thrown { .. } => "thrown",
            Mode::SleepStart | Mode::SleepLoop | Mode::SleepWake => "sleeping",
            Mode::Working => "working",
        }
    }
}

#[derive(Debug, Clone)]
struct Bubble {
    id: u64,
    kind: String,
    text: String,
    expires_at: Option<u64>,
    persistent: bool,
}

#[derive(Debug, Clone)]
struct Pet {
    id: String,
    name: String,
    primary: bool,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    facing: f64,
    rotate: f64,
    scale: f64,
    anim: String,
    anim_token: u64,
    anim_started: u64,
    anim_duration: u64,
    mode: Mode,
    bubble: Option<Bubble>,
    next_decision_at: u64,
    next_whisper_at: u64,
    next_sleep_talk_at: u64,
    last_click_at: u64,
    last_anim: Option<String>,
    z: u64,
    impact_until: u64,
    impact_cooldown_until: u64,
}

impl Pet {
    fn is_asleep(&self) -> bool {
        matches!(self.mode, Mode::SleepStart | Mode::SleepLoop)
    }

    fn anim_end(&self) -> u64 {
        self.anim_started.saturating_add(self.anim_duration)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AiKind {
    Chat,
    Whisper,
}

struct PendingAi {
    kind: AiKind,
    user_text: Option<String>,
}

pub struct Engine {
    catalog: Catalog,
    summary: CatalogSummary,
    config: Config,
    store: Option<Store>,
    window: WindowSize,
    width: f64,
    height: f64,
    now: u64,
    last_tick: u64,
    next_physics_at: u64,
    physics_step: u32,
    tz_offset_min: i32,
    hour: u32,
    locale: String,
    platform: String,
    lang: Lang,
    rng: Rng,
    pets: Vec<Pet>,
    todos: Vec<Todo>,
    notes: Vec<Note>,
    messages: Vec<ChatMessage>,
    pending_ai: HashMap<u64, PendingAi>,
    next_ai_id: u64,
    next_bubble_id: u64,
    next_seq: u64,
    chat_pending: bool,
    chat_error: Option<String>,
    work: WorkState,
    rev: u64,
    dirty: bool,
    outbox: Vec<Outgoing>,
    play_count: u64,
    clicks_total: u64,
    started_at: u64,
    saved_position: Option<SavedPosition>,
    greeted: bool,
    options_applied: bool,
    window_visible: bool,
    window_focused: bool,
    shutdown: bool,
    max_z: u64,
}

impl Engine {
    /// Production constructor: loads persisted config, position, to-dos, notes
    /// and chat memory from `store`.
    pub fn open(catalog: Catalog, store: Store, options: Option<&Value>, seed: u64) -> Engine {
        let now = unix_ms();
        let persisted = store.load_persisted();
        let mut config = persisted.config.clone();
        let mut options_applied = false;
        if let Some(opts) = options {
            if opts.is_object() && !opts.as_object().is_some_and(|o| o.is_empty()) {
                config.apply_patch(opts);
                options_applied = true;
            }
        }
        let mut engine =
            Engine::assemble(catalog, Some(store), config, persisted.position, seed, now);
        engine.options_applied = options_applied;
        if options_applied {
            engine.persist_config();
        }
        engine
    }

    /// Side-effect-free constructor for tests and embedders.
    pub fn new_headless(catalog: Catalog, mut config: Config, seed: u64, now: u64) -> Engine {
        config.sanitize();
        Engine::assemble(catalog, None, config, None, seed, now)
    }

    fn assemble(
        catalog: Catalog,
        store: Option<Store>,
        config: Config,
        saved_position: Option<SavedPosition>,
        seed: u64,
        now: u64,
    ) -> Engine {
        let summary = catalog.summary();
        let lang = Lang::resolve(&config.language, "en");
        let (todos, notes, messages) = match &store {
            Some(store) => (
                store.load_todos(),
                store.load_notes(),
                store.load_messages(),
            ),
            None => (Vec::new(), Vec::new(), Vec::new()),
        };
        let mut engine = Engine {
            catalog,
            summary,
            config,
            store,
            window: WindowSize {
                width: DEFAULT_WIDTH,
                height: DEFAULT_HEIGHT,
                scale: Some(1.0),
            },
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            now,
            last_tick: now,
            next_physics_at: 0,
            physics_step: 0,
            tz_offset_min: 0,
            hour: 12,
            locale: "en".to_owned(),
            platform: String::new(),
            lang,
            rng: Rng::new(seed),
            pets: Vec::new(),
            todos,
            notes,
            messages,
            pending_ai: HashMap::new(),
            next_ai_id: 0,
            next_bubble_id: 0,
            next_seq: 0,
            chat_pending: false,
            chat_error: None,
            work: WorkState {
                status: WorkStatus::Idle,
                ..Default::default()
            },
            rev: 0,
            dirty: false,
            outbox: Vec::new(),
            play_count: 0,
            clicks_total: 0,
            started_at: now,
            saved_position,
            greeted: false,
            options_applied: false,
            window_visible: true,
            window_focused: true,
            shutdown: false,
            max_z: 0,
        };
        engine.sort_todos();
        engine.sort_notes();
        engine.sync_pets(now, true);
        engine
    }

    pub fn version() -> &'static str {
        env!("CARGO_PKG_VERSION")
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    pub fn lang(&self) -> Lang {
        self.lang
    }

    pub fn shutdown_requested(&self) -> bool {
        self.shutdown
    }

    // ---------------------------------------------------------------------
    // Geometry & pet lifecycle
    // ---------------------------------------------------------------------

    fn view_width(&self) -> f64 {
        if self.width >= 200.0 {
            self.width
        } else {
            DEFAULT_WIDTH
        }
    }

    fn view_height(&self) -> f64 {
        if self.height >= 200.0 {
            self.height
        } else {
            DEFAULT_HEIGHT
        }
    }

    fn pet_wh(&self) -> (f64, f64) {
        let w = if self.config.size.is_finite() {
            self.config.size.round()
        } else {
            300.0
        };
        let h = (w * self.catalog.height as f64 / self.catalog.width as f64).round();
        (w, h.max(80.0))
    }

    fn clamp_xy(&self, x: f64, y: f64, w: f64, h: f64) -> (f64, f64) {
        let max_x = (self.view_width() - w).max(0.0);
        let max_y = (self.view_height() - h).max(0.0);
        let x = if x.is_finite() {
            x.clamp(0.0, max_x)
        } else {
            0.0
        };
        let y = if y.is_finite() {
            y.clamp(0.0, max_y)
        } else {
            0.0
        };
        (round2(x), round2(y))
    }

    fn home_for(&self, index: usize, w: f64, h: f64) -> (f64, f64) {
        let width = self.view_width();
        let height = self.view_height();
        let mx = self.config.margin_x;
        let my = self.config.margin_y;
        let corner = self.config.corner;
        let (base_x, base_y) = match corner {
            Corner::TopLeft => (mx, my),
            Corner::TopRight => (width - w - mx, my),
            Corner::BottomLeft => (mx, height - h - my),
            Corner::BottomRight => (width - w - mx, height - h - my),
        };
        let i = index as f64;
        let (x, y) = if index == 0 {
            (base_x, base_y)
        } else {
            let dx = i * (w * 0.55);
            let dy = i * (h * 0.24);
            match corner {
                Corner::TopLeft => (base_x + dx, base_y + dy),
                Corner::TopRight => (base_x - dx, base_y + dy),
                Corner::BottomLeft => (base_x + dx, base_y - dy),
                Corner::BottomRight => (base_x - dx, base_y - dy),
            }
        };
        self.clamp_xy(x, y, w, h)
    }

    fn sync_pets(&mut self, now: u64, initial: bool) {
        let desired = 1usize + self.config.companions as usize;
        let (w, h) = self.pet_wh();
        // Remove extra companions first.
        if self.pets.len() > desired {
            self.pets.truncate(desired);
        }
        // Create missing companions.
        while self.pets.len() < desired {
            let index = self.pets.len();
            let (hx, hy) = self.home_for(index, w, h);
            let name = self.pet_name(index);
            let idle = self.catalog.idle().to_owned();
            let duration = self.anim_duration_ms(&idle).unwrap_or(1000);
            let next_decision = now + self.rng.range_f64(20_000.0, 44_000.0) as u64;
            self.pets.push(Pet {
                id: if index == 0 {
                    "main".to_owned()
                } else {
                    format!("buddy-{}", index + 1)
                },
                name,
                primary: index == 0,
                x: hx,
                y: hy,
                w,
                h,
                facing: 1.0,
                rotate: 0.0,
                scale: 1.0,
                anim: idle.clone(),
                anim_token: 0,
                anim_started: now,
                anim_duration: duration.max(250),
                mode: Mode::Idle,
                bubble: None,
                next_decision_at: next_decision,
                next_whisper_at: now + self.whisper_interval_ms(),
                next_sleep_talk_at: now + self.rng.range_f64(35_000.0, 70_000.0) as u64,
                last_click_at: 0,
                last_anim: Some(idle),
                z: index as u64,
                impact_until: 0,
                impact_cooldown_until: 0,
            });
            self.max_z = self.max_z.max(index as u64);
        }
        // Update names, sizes and (for an initial build) positions.
        for index in 0..self.pets.len() {
            let name = self.pet_name(index);
            let (hx, hy) = self.home_for(index, w, h);
            let saved = if index == 0 && initial {
                self.saved_position.as_ref().map(|p| (p.x, p.y))
            } else {
                None
            };
            let (x, y) = if initial {
                self.clamp_xy(
                    saved.unwrap_or((hx, hy)).0,
                    saved.unwrap_or((hx, hy)).1,
                    w,
                    h,
                )
            } else {
                self.clamp_xy(self.pets[index].x, self.pets[index].y, w, h)
            };
            let pet = &mut self.pets[index];
            pet.name = name;
            pet.w = w;
            pet.h = h;
            pet.x = x;
            pet.y = y;
        }
    }

    fn pet_name(&self, index: usize) -> String {
        if index == 0 {
            self.config.name.clone()
        } else {
            format!("{} · {}", self.config.name, index + 1)
        }
    }

    fn whisper_interval_ms(&self) -> u64 {
        self.config.whisper_interval_min.clamp(1, 1440) as u64 * 60_000
    }

    fn next_local_id(&mut self, prefix: &str, now: u64) -> String {
        self.next_seq += 1;
        format!("{prefix}-{now}-{}", self.next_seq)
    }

    fn next_bubble(&mut self) -> u64 {
        self.next_bubble_id += 1;
        self.next_bubble_id
    }

    fn reset_positions(&mut self, now: u64) {
        self.saved_position = None;
        let (w, h) = self.pet_wh();
        let count = self.pets.len();
        for index in 0..count {
            let (hx, hy) = self.home_for(index, w, h);
            let block = matches!(
                self.pets[index].mode,
                Mode::Dragging { .. } | Mode::Thrown { .. }
            );
            if block {
                continue;
            }
            let idle = self.catalog.idle().to_owned();
            let dur = self.anim_duration_ms(&idle).unwrap_or(1000);
            let pet = &mut self.pets[index];
            pet.x = hx;
            pet.y = hy;
            pet.w = w;
            pet.h = h;
            pet.rotate = 0.0;
            pet.scale = 1.0;
            pet.mode = Mode::Idle;
            pet.bubble = None;
            pet.anim = idle.clone();
            pet.anim_token += 1;
            pet.anim_started = now;
            pet.anim_duration = dur.max(250);
            pet.next_decision_at = now + self.rng.range_f64(20_000.0, 44_000.0) as u64;
            pet.impact_until = 0;
        }
        self.play_count += 1;
        self.persist_config();
        self.dirty = true;
    }

    fn place_for_viewport(&mut self, old_w: f64, old_h: f64, now: u64) {
        let new_w = self.view_width();
        let new_h = self.view_height();
        if (old_w - new_w).abs() < 0.5 && (old_h - new_h).abs() < 0.5 {
            return;
        }
        let (w, h) = self.pet_wh();
        let old_w_saved = self.width;
        let old_h_saved = self.height;
        for index in 0..self.pets.len() {
            // Distance from the pet's old corner-home in the old viewport.
            let old_corner_home = {
                self.width = old_w;
                self.height = old_h;
                let ho = self.home_for(index, w, h);
                self.width = old_w_saved;
                self.height = old_h_saved;
                ho
            };
            let (ox, oy) = (self.pets[index].x, self.pets[index].y);
            let near_home =
                (ox - old_corner_home.0).abs() < 48.0 && (oy - old_corner_home.1).abs() < 48.0;
            let (nx, ny) = if near_home {
                self.home_for(index, w, h)
            } else {
                self.clamp_xy(ox, oy, w, h)
            };
            let pet = &mut self.pets[index];
            if (pet.x - nx).abs() > 0.01 || (pet.y - ny).abs() > 0.01 {
                pet.x = nx;
                pet.y = ny;
                if matches!(pet.mode, Mode::Dragging { .. }) {
                    if let Mode::Dragging { target, origin, .. } = &mut pet.mode {
                        *target = [nx, ny];
                        *origin = [nx, ny];
                    }
                }
                self.dirty = true;
            }
        }
        // Give delayed frame ticks a chance to clamp anything mid-flight.
        let _ = now;
    }

    // ---------------------------------------------------------------------
    // Animation & mode helpers
    // ---------------------------------------------------------------------

    fn uses_mov_playback(&self) -> bool {
        self.platform == "macos" && !self.config.macos_webp
    }

    /// Catalog clip durations target 2× MOV / WebP playback. When the user
    /// disables 2× on the macOS MOV path, the engine must run on 1× timings.
    fn playback_factor(&self) -> u64 {
        if self.uses_mov_playback() && !self.config.macos_mov_2x {
            2
        } else {
            1
        }
    }

    fn anim_duration_ms(&self, anim: &str) -> Option<u64> {
        self.catalog
            .duration_ms(anim)
            .map(|d| d.saturating_mul(self.playback_factor()))
    }

    fn start_anim(&mut self, idx: usize, anim: &str, now: u64) -> bool {
        if self.catalog.animation(anim).is_none() {
            return false;
        }
        let duration = self.anim_duration_ms(anim).unwrap_or(250).max(250);
        let pet = &mut self.pets[idx];
        pet.anim = anim.to_owned();
        pet.anim_token += 1;
        pet.anim_started = now;
        pet.anim_duration = duration;
        pet.last_anim = Some(anim.to_owned());
        self.play_count += 1;
        true
    }

    fn idle_anim(&self) -> &str {
        self.catalog.idle()
    }

    fn finish_to_idle(&mut self, idx: usize, now: u64) {
        let idle = self.idle_anim().to_owned();
        let pet = &mut self.pets[idx];
        if pet.bubble.as_ref().is_some_and(|b| b.persistent) {
            pet.bubble = None;
        }
        pet.rotate = 0.0;
        pet.scale = 1.0;
        pet.impact_until = 0;
        self.start_anim(idx, &idle, now);
        let delay = self.decision_delay();
        let pet = &mut self.pets[idx];
        pet.mode = Mode::Idle;
        pet.next_decision_at = now + delay;
        self.dirty = true;
    }

    fn resume_after_transient(&mut self, idx: usize, now: u64) {
        let status = self.work.status;
        if self.config.work_sync && status.in_progress() && !self.pets[idx].is_asleep() {
            self.enter_work_loop(idx, status, now);
        } else {
            self.finish_to_idle(idx, now);
        }
    }

    fn decision_delay(&mut self) -> u64 {
        if self.config.random_actions || self.config.auto_roam {
            self.rng.range_f64(20_000.0, 44_000.0) as u64
        } else {
            3_600_000
        }
    }

    fn play_transient(&mut self, idx: usize, anim: &str, after: After, now: u64) {
        let started = self.start_anim(idx, anim, now);
        if !started {
            let idle = self.idle_anim().to_owned();
            self.start_anim(idx, &idle, now);
        }
        let pet = &mut self.pets[idx];
        pet.mode = Mode::Acting { after };
        pet.rotate = 0.0;
        pet.scale = 1.0;
        pet.impact_until = 0;
        self.dirty = true;
    }

    fn set_bubble(
        &mut self,
        idx: usize,
        kind: &str,
        text: &str,
        duration_ms: Option<u64>,
        persistent: bool,
        now: u64,
    ) {
        if !self.config.bubbles {
            return;
        }
        let cleaned: String = text
            .chars()
            .map(|c| if c == '\n' || c == '\t' { ' ' } else { c })
            .filter(|c| !c.is_control())
            .collect();
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            return;
        }
        let text = content::truncate_chars(trimmed, MAX_BUBBLE_CHARS);
        let id = self.next_bubble();
        self.pets[idx].bubble = Some(Bubble {
            id,
            kind: kind.to_owned(),
            text,
            expires_at: duration_ms.map(|d| now.saturating_add(d)),
            persistent,
        });
        self.dirty = true;
    }

    fn clear_bubble(&mut self, idx: usize) {
        if self.pets[idx].bubble.take().is_some() {
            self.dirty = true;
        }
    }

    /// Show a one-shot clip, return to idle (or to the work loop when `resume`).
    fn play_clip_with_bubble(
        &mut self,
        idx: usize,
        anim: &str,
        after: After,
        bubble: Option<(&str, String, u64)>,
        now: u64,
    ) {
        self.play_transient(idx, anim, after, now);
        if let Some((kind, text, duration)) = bubble {
            self.set_bubble(idx, kind, &text, Some(duration), false, now);
        }
    }

    fn pick_anim(&mut self, pool: &[String], fallback: &str) -> String {
        let avoid = self.pets.first().and_then(|p| p.last_anim.clone());
        let avoid = avoid.as_deref();
        if let Some(picked) = self.rng.pick_owned(pool, avoid) {
            if self.catalog.exists(&picked) {
                return picked;
            }
        }
        if let Some(any) = pool.iter().find(|id| self.catalog.exists(id)) {
            return any.clone();
        }
        fallback.to_owned()
    }

    // ---------------------------------------------------------------------
    // Commands
    // ---------------------------------------------------------------------

    /// Handle one GUI command. Returns `true` when the process should exit.
    pub fn handle_command(&mut self, cmd: Command, now: u64) -> bool {
        self.now = now;
        if now > self.last_tick {
            // The tick following this command integrates physics with the elapsed dt.
        } else {
            self.last_tick = self.last_tick.min(now);
        }
        match cmd {
            Command::Hello {
                now: hello_now,
                locale,
                hour,
                tz_offset_min,
                window,
                reduced_motion,
                platform,
                options,
            } => {
                let t = hello_now.unwrap_or(now);
                self.now = t;
                self.last_tick = t;
                self.hour = hour.unwrap_or_else(|| {
                    compute_hour(t, tz_offset_min.unwrap_or(self.tz_offset_min))
                });
                if let Some(tz) = tz_offset_min {
                    self.tz_offset_min = tz;
                    if hour.is_none() {
                        self.hour = compute_hour(t, tz);
                    }
                }
                if let Some(loc) = locale {
                    self.locale = loc;
                }
                if let Some(p) = platform {
                    self.platform = p.trim().to_ascii_lowercase();
                }
                if let Some(rm) = reduced_motion {
                    self.config.reduced_motion = rm;
                }
                if let Some(opts) = options {
                    if !self.options_applied
                        && opts.is_object()
                        && !opts.as_object().is_some_and(|o| o.is_empty())
                    {
                        let mut next = self.config.clone();
                        next.apply_patch(&opts);
                        self.options_applied = true;
                        self.apply_config(next, t);
                    }
                }
                if let Some(win) = window {
                    self.apply_window(win, t);
                }
                self.lang = Lang::resolve(&self.config.language, &self.locale);
                self.outbox.push(Outgoing::Ready {
                    version: Engine::version().to_owned(),
                    lang: self.lang.code().to_owned(),
                    catalog: self.summary.clone(),
                });
                if self.config.visible && !self.greeted {
                    self.greeted = true;
                    self.greet(t);
                }
                self.dirty = true;
            }
            Command::Viewport {
                width,
                height,
                scale,
            } => {
                self.apply_window(
                    WindowSize {
                        width,
                        height,
                        scale,
                    },
                    now,
                );
            }
            Command::SetConfig { mut config } => {
                config.sanitize();
                self.apply_config(config, now);
            }
            Command::PatchConfig { patch } => {
                let mut next = self.config.clone();
                next.apply_patch(&patch);
                self.apply_config(next, now);
            }
            Command::Pointer { pet_id, event } => {
                let idx = self.pet_idx(pet_id.as_deref());
                self.handle_pointer(idx, event, now);
            }
            Command::Work {
                status,
                detail,
                reasoning,
                command,
                question,
                session_id,
                title,
            } => {
                self.handle_work(
                    &status, detail, reasoning, command, question, session_id, title, now,
                );
            }
            Command::Action {
                pet_id,
                action,
                value,
            } => {
                let idx = self.pet_idx(pet_id.as_deref());
                self.handle_action(idx, &action, value, now);
            }
            Command::Speak {
                pet_id,
                text,
                duration_ms,
                animation,
                kind,
            } => {
                let idx = self.pet_idx(pet_id.as_deref());
                self.handle_speak(
                    idx,
                    &text,
                    duration_ms,
                    animation.as_deref(),
                    kind.as_deref(),
                    now,
                );
            }
            Command::ChatSend { text } => self.handle_chat_send(&text, now),
            Command::ChatClear => {
                self.messages.clear();
                self.chat_error = None;
                self.save_messages();
                self.dirty = true;
            }
            Command::AiResult {
                id,
                ok,
                text,
                error,
            } => self.handle_ai_result(id, ok, text, error, now),
            Command::TodoAdd { text, due_at } => self.todo_add(&text, due_at, now),
            Command::TodoToggle { id } => self.todo_toggle(&id, now),
            Command::TodoRemove { id } => {
                let before = self.todos.len();
                self.todos.retain(|t| t.id != id);
                if self.todos.len() != before {
                    self.save_todos();
                    self.dirty = true;
                }
            }
            Command::TodoUpdate {
                id,
                text,
                due_at,
                clear_due,
            } => self.todo_update(&id, text, due_at, clear_due.unwrap_or(false), now),
            Command::NoteCreate {
                title,
                body,
                category,
                todo_id,
            } => self.note_create(title, body, category, todo_id, now),
            Command::NoteUpdate {
                id,
                title,
                body,
                category,
                todo_id,
                clear_todo,
                pinned,
                archived,
            } => self.note_update(
                &id,
                title,
                body,
                category,
                todo_id,
                clear_todo.unwrap_or(false),
                pinned,
                archived,
                now,
            ),
            Command::NoteDelete { id } => {
                let before = self.notes.len();
                self.notes.retain(|n| n.id != id);
                if self.notes.len() != before {
                    self.save_notes();
                    self.dirty = true;
                }
            }
            Command::SetLocale {
                locale,
                hour,
                tz_offset_min,
            } => {
                self.locale = locale;
                if let Some(h) = hour {
                    self.hour = h;
                }
                if let Some(tz) = tz_offset_min {
                    self.tz_offset_min = tz;
                    if hour.is_none() {
                        self.hour = compute_hour(now, tz);
                    }
                }
                let next_lang = Lang::resolve(&self.config.language, &self.locale);
                if next_lang != self.lang {
                    self.lang = next_lang;
                    self.dirty = true;
                }
            }
            Command::Visibility { visible, focused } => {
                self.window_visible = visible;
                self.window_focused = focused.unwrap_or(visible);
                if visible {
                    for idx in 0..self.pets.len() {
                        self.pets[idx].next_decision_at = now + self.decision_delay();
                        self.pets[idx].next_whisper_at = now + self.whisper_interval_ms();
                    }
                    for todo in &mut self.todos {
                        if let Some(due) = todo.due_at {
                            if todo
                                .last_reminded_at
                                .is_some_and(|t| now.saturating_sub(t) > 60_000)
                            {
                                // Allow overdue reminders to catch up once the window is back.
                            }
                            let _ = due;
                        }
                    }
                }
            }
            Command::Ping { now: t } => {
                self.outbox.push(Outgoing::Pong {
                    now: t.unwrap_or(now),
                });
            }
            Command::Shutdown => {
                self.shutdown = true;
            }
        }
        self.shutdown
    }

    fn pet_idx(&self, id: Option<&str>) -> usize {
        if let Some(id) = id {
            if let Some(i) = self.pets.iter().position(|p| p.id == id) {
                return i;
            }
        }
        0
    }

    fn apply_window(&mut self, win: WindowSize, now: u64) {
        let new_w = if win.width.is_finite() && win.width >= 200.0 {
            win.width
        } else {
            DEFAULT_WIDTH
        };
        let new_h = if win.height.is_finite() && win.height >= 200.0 {
            win.height
        } else {
            DEFAULT_HEIGHT
        };
        let old_w = self.view_width();
        let old_h = self.view_height();
        self.window = WindowSize {
            width: new_w,
            height: new_h,
            scale: win.scale,
        };
        self.width = new_w;
        self.height = new_h;
        self.place_for_viewport(old_w, old_h, now);
        self.dirty = true;
    }

    fn apply_config(&mut self, mut next: Config, now: u64) {
        next.sanitize();
        let old = self.config.clone();
        let was_visible = old.visible;
        self.config = next;
        let geometry_changed = old.size != self.config.size
            || old.corner != self.config.corner
            || old.margin_x != self.config.margin_x
            || old.margin_y != self.config.margin_y;
        self.sync_pets(now, false);
        if geometry_changed && self.config.visible {
            self.reset_positions(now);
        } else {
            self.dirty = true;
        }
        if old.work_sync && !self.config.work_sync && self.work.status.in_progress() {
            self.work.status = WorkStatus::Idle;
            self.work.detail = None;
            self.work.reasoning = None;
            self.work.command = None;
            self.work.question = None;
            self.work.sessions.clear();
            for idx in 0..self.pets.len() {
                let mode = self.pets[idx].mode.clone();
                let is_sleeping =
                    matches!(mode, Mode::SleepStart | Mode::SleepLoop | Mode::SleepWake);
                let is_flying = matches!(mode, Mode::Dragging { .. } | Mode::Thrown { .. });
                if !is_sleeping
                    && !is_flying
                    && (matches!(mode, Mode::Working)
                        || matches!(
                            mode,
                            Mode::Acting {
                                after: After::Resume
                            }
                        ))
                {
                    self.finish_to_idle(idx, now);
                }
            }
        }
        if old.whisper_interval_min != self.config.whisper_interval_min
            || old.whisper_enabled != self.config.whisper_enabled
        {
            let next_whisper = now + self.whisper_interval_ms();
            for pet in &mut self.pets {
                pet.next_whisper_at = next_whisper;
            }
        }
        if old.random_actions != self.config.random_actions
            || old.auto_roam != self.config.auto_roam
        {
            let delay = self.decision_delay();
            for pet in &mut self.pets {
                if matches!(pet.mode, Mode::Idle) {
                    pet.next_decision_at = now + delay;
                }
            }
        }
        if !self.config.visible {
            // Keep the pet's state machine frozen while hidden, but clear any bubble.
            let delay = now + self.decision_delay();
            let next_whisper = now + self.whisper_interval_ms();
            for pet in &mut self.pets {
                pet.bubble = None;
                pet.next_decision_at = delay;
                pet.next_whisper_at = next_whisper;
            }
        } else if !was_visible {
            self.on_became_visible(now);
        }
        if old.sleep_talk != self.config.sleep_talk || old.bubbles != self.config.bubbles {
            for pet in &mut self.pets {
                pet.next_sleep_talk_at = now + self.rng.range_f64(20_000.0, 45_000.0) as u64;
                if !self.config.bubbles {
                    pet.bubble = None;
                }
            }
        }
        let new_lang = Lang::resolve(&self.config.language, &self.locale);
        if new_lang != self.lang {
            self.lang = new_lang;
            if self.config.visible && self.config.bubbles && self.greeted {
                // Refresh a greeting so the change is visible immediately.
                self.greet(now);
            }
        }
        if self.config.visible && !was_visible && !self.greeted {
            self.greeted = true;
        }
        self.persist_config();
        self.dirty = true;
    }

    fn on_became_visible(&mut self, now: u64) {
        self.greeted = true;
        for idx in 0..self.pets.len() {
            let sleeping = matches!(
                self.pets[idx].mode,
                Mode::SleepStart | Mode::SleepLoop | Mode::SleepWake
            );
            if sleeping {
                continue;
            }
            let delay = self.decision_delay();
            let whisper_at = now + self.whisper_interval_ms();
            {
                let pet = &mut self.pets[idx];
                pet.next_decision_at = now + delay;
                pet.next_whisper_at = whisper_at;
            }
            if self.work.status.in_progress() && self.config.work_sync {
                self.enter_work_loop(idx, self.work.status, now);
            } else if matches!(self.pets[idx].mode, Mode::Idle) {
                self.greet_single(idx, now);
            }
        }
    }

    fn greet(&mut self, now: u64) {
        if !self.config.visible || self.pets.is_empty() {
            return;
        }
        if self.work.status.in_progress() && self.config.work_sync {
            for idx in 0..self.pets.len() {
                if !self.pets[idx].is_asleep() {
                    self.enter_work_loop(idx, self.work.status, now);
                }
            }
            return;
        }
        self.greet_single(0, now);
    }

    fn greet_single(&mut self, idx: usize, now: u64) {
        let line = content::greeting_line(self.lang, &mut self.rng);
        let pool = self.catalog.pools.clicks.clone();
        let anim = self.pick_anim(&pool, "click_wave");
        self.play_clip_with_bubble(idx, &anim, After::Idle, Some(("speech", line, 5500)), now);
    }

    // ---------------------------------------------------------------------
    // Pointer, physics, movement
    // ---------------------------------------------------------------------

    fn handle_pointer(&mut self, idx: usize, event: PointerCommand, now: u64) {
        match event {
            PointerCommand::Click => self.on_click(idx, now),
            PointerCommand::DragDown { dx, dy } => self.on_drag_down(idx, dx, dy, now),
            PointerCommand::DragMove { dx, dy } => self.on_drag_move(idx, dx, dy, now),
            PointerCommand::DragUp {
                dx,
                dy,
                cancelled,
                snap,
                vx,
                vy,
            } => self.on_drag_up(
                idx,
                dx,
                dy,
                cancelled.unwrap_or(false),
                snap.unwrap_or(false),
                vx,
                vy,
                now,
            ),
            PointerCommand::Hover { entered: _ } => {}
            PointerCommand::Context { x: _, y: _ } => {}
            PointerCommand::DismissBubble => self.clear_bubble(idx),
        }
    }

    fn on_click(&mut self, idx: usize, now: u64) {
        let mode = self.pets[idx].mode.clone();
        if matches!(mode, Mode::Dragging { .. } | Mode::Thrown { .. }) {
            return;
        }
        if self.pets[idx].is_asleep() {
            self.wake_up(idx, now);
            return;
        }
        if matches!(mode, Mode::SleepWake) {
            return;
        }
        // Double click: open the chat dialog.
        if now.saturating_sub(self.pets[idx].last_click_at) <= 380 {
            self.pets[idx].last_click_at = 0;
            let pet_id = self.pets[idx].id.clone();
            self.outbox.push(Outgoing::Effect {
                name: "open_chat".to_owned(),
                data: json!({ "petId": pet_id }),
            });
            return;
        }
        self.pets[idx].last_click_at = now;
        self.clicks_total += 1;
        if !self.config.click_reactions {
            return;
        }
        let pool = self.catalog.pools.clicks.clone();
        let anim = self.pick_anim(&pool, "click_wave");
        let line = content::click_line(self.lang, &mut self.rng);
        let after = self.after_for_interaction();
        self.play_clip_with_bubble(idx, &anim, after, Some(("speech", line, 3600)), now);
    }

    fn after_for_interaction(&self) -> After {
        // Always resume: when no work is in progress this settles back to idle.
        After::Resume
    }

    fn on_drag_down(&mut self, idx: usize, dx: f64, dy: f64, now: u64) {
        if self.pets[idx].is_asleep() {
            let line = content::sleep_refuse_line(self.lang, &mut self.rng);
            self.set_bubble(idx, "refuse", &line, Some(3200), false, now);
            return;
        }
        if matches!(self.pets[idx].mode, Mode::Dragging { .. }) {
            return;
        }
        let (w, h) = (self.pets[idx].w, self.pets[idx].h);
        let rigid = self.config.rigid_drag || self.config.reduced_motion;
        let origin = [self.pets[idx].x, self.pets[idx].y];
        let mut target = [self.pets[idx].x + dx, self.pets[idx].y + dy];
        let (tx, ty) = self.clamp_xy(target[0], target[1], w, h);
        target = [tx, ty];
        self.max_z += 1;
        let z = self.max_z;
        let drag_anim = self.catalog.drag().to_owned();
        self.start_anim(idx, &drag_anim, now);
        let pet = &mut self.pets[idx];
        pet.mode = Mode::Dragging {
            origin,
            target,
            vel: [0.0, 0.0],
            rigid,
            samples: vec![(now, origin[0] + dx, origin[1] + dy)],
        };
        pet.bubble = None;
        pet.impact_until = 0;
        pet.z = z;
        self.dirty = true;
        if rigid {
            let pet = &mut self.pets[idx];
            pet.x = target[0];
            pet.y = target[1];
        }
    }

    fn on_drag_move(&mut self, idx: usize, dx: f64, dy: f64, now: u64) {
        let (w, h) = (self.pets[idx].w, self.pets[idx].h);
        let (view_w, view_h) = (self.view_width(), self.view_height());
        let (clamped_dx, clamped_dy) = (dx, dy);
        let pet = &mut self.pets[idx];
        let Mode::Dragging {
            origin,
            target,
            rigid,
            samples,
            ..
        } = &mut pet.mode
        else {
            return;
        };
        let raw_target = [origin[0] + clamped_dx, origin[1] + clamped_dy];
        let max_x = (view_w - w).max(0.0);
        let max_y = (view_h - h).max(0.0);
        *target = [
            round2(raw_target[0].clamp(0.0, max_x)),
            round2(raw_target[1].clamp(0.0, max_y)),
        ];
        samples.push((now, origin[0] + clamped_dx, origin[1] + clamped_dy));
        // Keep only the most recent 200 ms of pointer samples.
        let cutoff = now.saturating_sub(240);
        while samples.len() > 2 && samples[0].0 < cutoff {
            samples.remove(0);
        }
        if *rigid {
            pet.x = target[0];
            pet.y = target[1];
        }
        self.dirty = true;
    }

    #[allow(clippy::too_many_arguments)]
    fn on_drag_up(
        &mut self,
        idx: usize,
        dx: f64,
        dy: f64,
        cancelled: bool,
        snap: bool,
        explicit_vx: Option<f64>,
        explicit_vy: Option<f64>,
        now: u64,
    ) {
        // Apply the final pointer position before computing the release velocity.
        self.on_drag_move(idx, dx, dy, now);
        let Mode::Dragging {
            target, samples, ..
        } = self.pets[idx].mode.clone()
        else {
            return;
        };
        if snap {
            self.pets[idx].x = target[0];
            self.pets[idx].y = target[1];
        }
        let mut vx = 0.0;
        let mut vy = 0.0;
        let explicit_velocity = match (explicit_vx, explicit_vy) {
            (Some(x), Some(y)) if x.is_finite() && y.is_finite() => Some((x, y)),
            _ => None,
        };
        if !cancelled {
            if let Some((x, y)) = explicit_velocity {
                vx = x;
                vy = y;
            } else if samples.len() >= 2 {
                let cutoff = now.saturating_sub(160);
                let recent: Vec<&(u64, f64, f64)> =
                    samples.iter().filter(|s| s.0 >= cutoff).collect();
                if recent.len() >= 2 {
                    let first = recent[0];
                    let last = recent[recent.len() - 1];
                    let dt = last.0.saturating_sub(first.0) as f64 / 1000.0;
                    if dt >= 0.012 {
                        vx = (last.1 - first.1) / dt;
                        vy = (last.2 - first.2) / dt;
                    }
                }
            }
        }
        let speed = (vx * vx + vy * vy).sqrt();
        let power = self.config.throw_power.clamp(0.4, 2.0);
        let max_speed = 2600.0 * power;
        if speed > max_speed && speed > 0.0 {
            vx = vx / speed * max_speed;
            vy = vy / speed * max_speed;
        }
        let (w, h) = (self.pets[idx].w, self.pets[idx].h);
        let (cx, cy) = self.clamp_xy(self.pets[idx].x, self.pets[idx].y, w, h);
        self.pets[idx].x = cx;
        self.pets[idx].y = cy;
        if cancelled || !self.config.allow_throw || speed < 120.0 {
            self.pets[idx].rotate = 0.0;
            self.after_rest(idx, now, true);
            return;
        }
        let drag_anim = self.catalog.drag().to_owned();
        let drag_duration = self.anim_duration_ms(&drag_anim).unwrap_or(1000).max(250);
        let pet = &mut self.pets[idx];
        pet.mode = Mode::Thrown { vel: [vx, vy] };
        pet.anim = drag_anim;
        pet.anim_token += 1;
        pet.anim_started = now;
        pet.anim_duration = drag_duration;
        pet.impact_until = 0;
        pet.impact_cooldown_until = now + 140;
        if self.config.flight_tilt && !self.config.reduced_motion {
            pet.rotate = (vx / 55.0).clamp(-14.0, 14.0);
        }
        self.play_count += 1;
        self.dirty = true;
    }

    fn step_dragging(&mut self, idx: usize, now: u64, dt: f64) {
        let view_w = self.view_width();
        let view_h = self.view_height();
        let pet = &mut self.pets[idx];
        let (w, h) = (pet.w, pet.h);
        let Mode::Dragging {
            target, vel, rigid, ..
        } = &mut pet.mode
        else {
            return;
        };
        let target = *target;
        let max_x = (view_w - w).max(0.0);
        let max_y = (view_h - h).max(0.0);
        let before = (pet.x, pet.y, pet.rotate);
        if *rigid || dt <= 0.0 {
            if *rigid {
                pet.x = target[0];
                pet.y = target[1];
            }
        } else {
            // Sub-step so larger frame gaps stay stable.
            let steps = ((dt / 0.02).ceil() as usize).clamp(1, 4);
            let sub = dt / steps as f64;
            for _ in 0..steps {
                let ax = SPRING_K * (target[0] - pet.x) - SPRING_C * vel[0];
                let ay = SPRING_K * (target[1] - pet.y) - SPRING_C * vel[1];
                vel[0] += ax * sub;
                vel[1] += ay * sub;
                pet.x += vel[0] * sub;
                pet.y += vel[1] * sub;
            }
            pet.x = pet.x.clamp(0.0, max_x);
            pet.y = pet.y.clamp(0.0, max_y);
        }
        let target_rot = if self.config.reduced_motion {
            0.0
        } else {
            (vel[0] / 95.0).clamp(-7.0, 7.0)
        };
        pet.rotate += (target_rot - pet.rotate) * (dt * 12.0).min(1.0);
        let _ = now;
        if (pet.x - before.0).abs() > 0.005
            || (pet.y - before.1).abs() > 0.005
            || (pet.rotate - before.2).abs() > 0.01
        {
            self.dirty = true;
        }
    }

    fn step_thrown(&mut self, idx: usize, now: u64, dt: f64) {
        if dt <= 0.0 {
            return;
        }
        let view_w = self.view_width();
        let view_h = self.view_height();
        let config = self.config.clone();
        let mut impact: Option<[f64; 2]> = None;
        let mut settled = false;
        let mut anim_change_needed = false;
        {
            let pet = &mut self.pets[idx];
            let (w, h) = (pet.w, pet.h);
            let max_x = (view_w - w).max(0.0);
            let max_y = (view_h - h).max(0.0);
            let Mode::Thrown { vel } = &mut pet.mode else {
                return;
            };
            let steps = ((dt / 0.02).ceil() as usize).clamp(1, 4);
            let sub = dt / steps as f64;
            for _ in 0..steps {
                vel[1] += GRAVITY * sub;
                pet.x += vel[0] * sub;
                pet.y += vel[1] * sub;
                // Walls.
                if pet.x < 0.0 {
                    pet.x = 0.0;
                    if vel[0] < 0.0 {
                        if vel[0].abs() > 140.0 {
                            impact = Some([1.0, 0.0]);
                        }
                        vel[0] = -vel[0] * RESTITUTION;
                        vel[1] *= 0.97;
                    }
                } else if pet.x > max_x {
                    pet.x = max_x;
                    if vel[0] > 0.0 {
                        if vel[0].abs() > 140.0 {
                            impact = Some([-1.0, 0.0]);
                        }
                        vel[0] = -vel[0] * RESTITUTION;
                        vel[1] *= 0.97;
                    }
                }
                // Ceiling.
                if pet.y < 0.0 {
                    pet.y = 0.0;
                    if vel[1] < 0.0 {
                        if vel[1].abs() > 160.0 {
                            impact = Some([0.0, 1.0]);
                        }
                        vel[1] = -vel[1] * RESTITUTION;
                        vel[0] *= 0.98;
                    }
                }
                // Floor.
                if pet.y > max_y {
                    pet.y = max_y;
                    if vel[1] > 0.0 {
                        if vel[1].abs() > 180.0 {
                            impact = Some([0.0, -1.0]);
                            vel[1] = -vel[1] * RESTITUTION;
                        } else {
                            vel[1] = 0.0;
                        }
                        vel[0] *= 0.985;
                    }
                }
                let on_ground = (pet.y - max_y).abs() < 0.75 && vel[1].abs() < 40.0;
                if on_ground {
                    if vel[1] > 0.0 {
                        vel[1] = 0.0;
                    }
                    vel[0] *= (-GROUND_FRICTION * sub).exp();
                    if vel[0].abs() < 16.0 {
                        vel[0] = 0.0;
                    }
                }
            }
            if pet.x < 0.0 || pet.x > max_x || pet.y < 0.0 || pet.y > max_y {
                pet.x = pet.x.clamp(0.0, max_x);
                pet.y = pet.y.clamp(0.0, max_y);
            }
            let on_ground = (pet.y - max_y).abs() < 0.9 && vel[1].abs() < 40.0;
            let target_rot = if config.flight_tilt && !config.reduced_motion && !on_ground {
                (vel[0] / 38.0).clamp(-18.0, 18.0)
            } else {
                0.0
            };
            pet.rotate += (target_rot - pet.rotate) * (dt * 10.0).min(1.0);
            if on_ground && vel[0].abs() < 20.0 {
                settled = true;
            }
            // Impact animation ends -> return to the dangling clip while still flying.
            if pet.impact_until > 0 && now >= pet.impact_until {
                pet.impact_until = 0;
                anim_change_needed = true;
            }
        }
        if let Some(dir) = impact {
            if now >= self.pets[idx].impact_cooldown_until && self.pets[idx].impact_until == 0 {
                let pool = self.catalog.pools.impacts.clone();
                if let Some(anim) = self.rng.pick_owned(&pool, None) {
                    if self.catalog.animation(&anim).is_some() {
                        let dur = self.anim_duration_ms(&anim).unwrap_or(250).max(250);
                        let pet = &mut self.pets[idx];
                        pet.anim = anim.clone();
                        pet.anim_token += 1;
                        pet.anim_started = now;
                        pet.anim_duration = dur;
                        pet.last_anim = Some(anim);
                        pet.impact_until = now + dur;
                        pet.impact_cooldown_until = now + 420;
                        self.play_count += 1;
                        let _ = dir;
                    }
                }
            }
        }
        if settled {
            self.after_rest(idx, now, true);
            return;
        }
        if anim_change_needed && self.pets[idx].impact_until == 0 {
            let drag_anim = self.catalog.drag().to_owned();
            let drag_duration = self.anim_duration_ms(&drag_anim).unwrap_or(1000).max(250);
            let pet = &mut self.pets[idx];
            if pet.anim != drag_anim {
                pet.anim = drag_anim;
                pet.anim_token += 1;
                pet.anim_started = now;
                pet.anim_duration = drag_duration;
                self.play_count += 1;
                self.dirty = true;
            }
        }
        self.dirty = true;
    }

    fn after_rest(&mut self, idx: usize, now: u64, save_position: bool) {
        let (w, h) = (self.pets[idx].w, self.pets[idx].h);
        let (cx, cy) = self.clamp_xy(self.pets[idx].x, self.pets[idx].y, w, h);
        let pet = &mut self.pets[idx];
        pet.x = cx;
        pet.y = cy;
        pet.rotate = 0.0;
        pet.scale = 1.0;
        pet.impact_until = 0;
        if save_position && idx == 0 {
            self.saved_position = Some(SavedPosition { x: cx, y: cy });
            self.persist_config();
        }
        self.resume_after_transient(idx, now);
    }

    // ---------------------------------------------------------------------
    // Work status
    // ---------------------------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    fn handle_work(
        &mut self,
        status: &str,
        detail: Option<String>,
        reasoning: Option<String>,
        command: Option<String>,
        question: Option<String>,
        session_id: Option<String>,
        title: Option<String>,
        now: u64,
    ) {
        let Some(status_enum) = WorkStatus::parse(status) else {
            self.outbox.push(Outgoing::Error {
                message: format!("unknown work status: {status}"),
            });
            return;
        };
        let clean_detail = detail
            .map(|d| content::truncate_chars(d.trim(), 32))
            .filter(|d| !d.is_empty());
        let clean_reasoning = if status_enum == WorkStatus::Thinking {
            reasoning
                .map(|r| r.split_whitespace().collect::<Vec<_>>().join(" "))
                .filter(|r| !r.is_empty())
                .map(|r| content::truncate_chars(&r, MAX_REASONING_CHARS))
        } else {
            None
        };
        let clean_command = if status_enum == WorkStatus::Working {
            command
                .map(|c| c.split_whitespace().collect::<Vec<_>>().join(" "))
                .filter(|c| !c.is_empty())
                .map(|c| content::truncate_chars(&c, MAX_COMMAND_CHARS))
        } else {
            None
        };
        let clean_question = if status_enum == WorkStatus::Waiting {
            question
                .map(|q| q.split_whitespace().collect::<Vec<_>>().join(" "))
                .filter(|q| !q.is_empty())
                .map(|q| content::truncate_chars(&q, MAX_QUESTION_CHARS))
        } else {
            None
        };
        let clean_title = title
            .map(|t| content::truncate_chars(t.trim(), 80))
            .filter(|t| !t.is_empty());
        let key = session_id.unwrap_or_else(|| "__default__".to_owned());
        if status_enum == WorkStatus::Idle {
            self.work.sessions.remove(&key);
            self.work.since = now;
            self.sync_work_from_sessions(now);
            return;
        }
        if !self.config.work_sync {
            return;
        }
        self.work.seq = self.work.seq.wrapping_add(1);
        let seq = self.work.seq;
        let previous_title = self
            .work
            .sessions
            .get(&key)
            .and_then(|entry| entry.title.clone());
        let terminal = matches!(status_enum, WorkStatus::Success | WorkStatus::Error);
        let entry = SessionWork {
            id: key.clone(),
            title: clean_title.or(previous_title),
            status: status_enum,
            detail: clean_detail,
            reasoning: clean_reasoning,
            command: clean_command,
            question: clean_question,
            seq,
            expires_at: terminal.then_some(now.saturating_add(WORK_TERMINAL_TTL_MS)),
        };
        self.work.sessions.insert(key, entry);
        self.work.since = now;
        self.sync_work_from_sessions(now);
    }

    fn sync_work_from_sessions(&mut self, now: u64) {
        self.work
            .sessions
            .retain(|_, entry| entry.expires_at.is_none_or(|expires| now < expires));
        let mut primary: Option<SessionWork> = None;
        for entry in self
            .work
            .sessions
            .values()
            .filter(|entry| entry.status.in_progress())
        {
            let replace = match &primary {
                None => true,
                Some(current) => {
                    let a = work_status_priority(entry.status);
                    let b = work_status_priority(current.status);
                    a > b || (a == b && entry.seq > current.seq)
                }
            };
            if replace {
                primary = Some(entry.clone());
            }
        }
        if primary.is_none() {
            for entry in self.work.sessions.values() {
                if primary
                    .as_ref()
                    .is_none_or(|current| entry.seq > current.seq)
                {
                    primary = Some(entry.clone());
                }
            }
        }
        let new_status = primary
            .as_ref()
            .map_or(WorkStatus::Idle, |entry| entry.status);
        let new_detail = primary.as_ref().and_then(|entry| entry.detail.clone());
        let new_reasoning = primary.as_ref().and_then(|entry| entry.reasoning.clone());
        let new_command = primary.as_ref().and_then(|entry| entry.command.clone());
        let new_question = primary.as_ref().and_then(|entry| entry.question.clone());
        let new_session_id = primary.as_ref().map(|entry| entry.id.clone());
        let new_title = primary.as_ref().and_then(|entry| entry.title.clone());
        let prev_status = self.work.status;
        let prev_had_content = self.work.detail.is_some()
            || self.work.reasoning.is_some()
            || self.work.command.is_some()
            || self.work.question.is_some();
        let status_changed = prev_status != new_status;
        let changed = status_changed
            || self.work.detail != new_detail
            || self.work.reasoning != new_reasoning
            || self.work.command != new_command
            || self.work.question != new_question;
        self.work.status = new_status;
        self.work.detail = new_detail;
        self.work.reasoning = new_reasoning;
        self.work.command = new_command;
        self.work.question = new_question;
        if let Some(sid) = new_session_id {
            self.work.session_id = Some(sid);
        }
        if let Some(title) = new_title {
            self.work.session_title = Some(title);
        }
        if new_status == WorkStatus::Idle {
            if prev_status != WorkStatus::Idle || prev_had_content {
                for idx in 0..self.pets.len() {
                    let mode = self.pets[idx].mode.clone();
                    let resume_acting = matches!(
                        mode,
                        Mode::Acting {
                            after: After::Resume
                        }
                    );
                    if matches!(mode, Mode::Working) || resume_acting {
                        if matches!(mode, Mode::SleepStart | Mode::SleepLoop | Mode::SleepWake) {
                            continue;
                        }
                        self.finish_to_idle(idx, now);
                    }
                }
                self.dirty = true;
            }
            return;
        }
        if !self.config.work_sync {
            return;
        }
        if !self.config.visible || self.pets.is_empty() {
            self.dirty = true;
            return;
        }
        for idx in 0..self.pets.len() {
            let mode = self.pets[idx].mode.clone();
            if matches!(mode, Mode::SleepStart | Mode::SleepLoop | Mode::SleepWake) {
                continue;
            }
            if matches!(mode, Mode::Dragging { .. } | Mode::Thrown { .. }) {
                continue;
            }
            if new_status.in_progress() {
                if matches!(mode, Mode::Idle | Mode::Moving { .. }) {
                    self.enter_work_loop(idx, new_status, now);
                } else if matches!(mode, Mode::Working) {
                    if status_changed {
                        self.enter_work_loop(idx, new_status, now);
                    } else if changed {
                        self.update_work_bubble(idx, now);
                    }
                }
            } else if status_changed || changed {
                let pool = self.catalog.pools.work_status.clone();
                let anim = pool
                    .get(new_status.pool_index())
                    .filter(|id| self.catalog.exists(id))
                    .cloned()
                    .unwrap_or_else(|| self.idle_anim().to_owned());
                self.play_transient(idx, &anim, After::Resume, now);
                let text = content::work_bubble(self.lang, new_status.as_str(), None);
                self.set_bubble(idx, "status", &text, Some(10_000), false, now);
            }
        }
        self.dirty = true;
    }

    fn work_rows(&self, now: u64) -> (Vec<WorkRowView>, usize) {
        let mut entries: Vec<&SessionWork> = self
            .work
            .sessions
            .values()
            .filter(|entry| entry.expires_at.is_none_or(|expires| now < expires))
            .collect();
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.seq));
        let busy_count = entries
            .iter()
            .filter(|entry| entry.status.in_progress())
            .count();
        let rows = entries
            .into_iter()
            .take(MAX_WORK_ROWS)
            .map(|entry| WorkRowView {
                id: entry.id.clone(),
                title: entry.title.clone().unwrap_or_default(),
                status: entry.status.as_str().to_owned(),
                text: render_session_bubble(
                    self.lang,
                    entry.status,
                    entry.detail.as_deref(),
                    entry.reasoning.as_deref(),
                    entry.command.as_deref(),
                    entry.question.as_deref(),
                ),
                kind: work_bubble_kind(entry.status).to_owned(),
            })
            .collect();
        (rows, busy_count)
    }
    fn enter_work_loop(&mut self, idx: usize, status: WorkStatus, now: u64) {
        let pool = self.catalog.pools.work_status.clone();
        let anim = pool
            .get(status.pool_index())
            .filter(|id| self.catalog.exists(id))
            .cloned()
            .unwrap_or_else(|| self.idle_anim().to_owned());
        self.start_anim(idx, &anim, now);
        let pet = &mut self.pets[idx];
        pet.mode = Mode::Working;
        pet.rotate = 0.0;
        pet.scale = 1.0;
        pet.impact_until = 0;
        let text = self.work_bubble_text(status);
        self.set_bubble(idx, work_bubble_kind(status), &text, None, true, now);
        self.dirty = true;
    }

    fn work_bubble_text(&self, status: WorkStatus) -> String {
        render_session_bubble(
            self.lang,
            status,
            self.work.detail.as_deref(),
            self.work.reasoning.as_deref(),
            self.work.command.as_deref(),
            self.work.question.as_deref(),
        )
    }

    fn update_work_bubble(&mut self, idx: usize, now: u64) {
        let text = self.work_bubble_text(self.work.status);
        let kind = work_bubble_kind(self.work.status);
        self.set_bubble(idx, kind, &text, None, true, now);
    }

    fn work_label(&self) -> Option<String> {
        if self.work.status == WorkStatus::Idle {
            None
        } else if self.work.status == WorkStatus::Working {
            if let Some(d) = &self.work.detail {
                return Some(format!("working on {d}"));
            }
            Some("working".to_owned())
        } else {
            Some(self.work.status.as_str().to_owned())
        }
    }

    // ---------------------------------------------------------------------
    // Sleep, whispers, speech
    // ---------------------------------------------------------------------

    fn start_sleep(&mut self, idx: usize, now: u64) {
        if self.pets[idx].is_asleep() || matches!(self.pets[idx].mode, Mode::SleepWake) {
            return;
        }
        let sets = self.catalog.sleep_sets();
        let set = sets[self.rng.below(sets.len())].clone();
        let anim = self.pick_from_pool_nonempty(&set.start, "sleep_start");
        self.start_anim(idx, &anim, now);
        {
            let pet = &mut self.pets[idx];
            pet.mode = Mode::SleepStart;
            pet.rotate = 0.0;
            pet.scale = 1.0;
            pet.impact_until = 0;
        }
        let line = content::sleep_start_line(self.lang, &mut self.rng);
        self.set_bubble(idx, "sleep", &line, Some(4200), false, now);
        self.pets[idx].next_whisper_at = now + self.whisper_interval_ms();
        self.dirty = true;
    }

    fn wake_up(&mut self, idx: usize, now: u64) {
        if matches!(self.pets[idx].mode, Mode::SleepWake | Mode::Idle)
            && !self.pets[idx].is_asleep()
        {
            return;
        }
        let sets = self.catalog.sleep_sets();
        let set = &sets[self.rng.below(sets.len())];
        let anim = self.pick_from_pool_nonempty(&set.wake, "sleep_wake");
        self.start_anim(idx, &anim, now);
        {
            let pet = &mut self.pets[idx];
            pet.mode = Mode::SleepWake;
            pet.rotate = 0.0;
            pet.scale = 1.0;
        }
        let line = content::sleep_wake_line(self.lang, &mut self.rng);
        self.set_bubble(idx, "sleep", &line, Some(3600), false, now);
        self.pets[idx].next_whisper_at = now + self.whisper_interval_ms();
        self.dirty = true;
    }

    fn pick_from_pool_nonempty(&mut self, pool: &[String], fallback: &str) -> String {
        self.rng
            .pick_owned(pool, None)
            .filter(|id| self.catalog.exists(id))
            .or_else(|| pool.iter().find(|id| self.catalog.exists(id)).cloned())
            .unwrap_or_else(|| fallback.to_owned())
    }

    fn has_pending_whisper(&self) -> bool {
        self.pending_ai.values().any(|p| p.kind == AiKind::Whisper)
    }

    fn whisper_cue(&self) -> String {
        match self.lang {
            Lang::En => "Say your line now.".to_owned(),
            Lang::ZhHant => "現在說一句吧。".to_owned(),
            Lang::ZhHans => "现在说一句吧。".to_owned(),
        }
    }

    fn local_whisper(&mut self, idx: usize, now: u64) {
        let working = self.work.status.in_progress();
        let line = content::whisper_line(self.lang, self.hour, working, &mut self.rng);
        let pool = self.catalog.pools.whisper.clone();
        let anim = self.pick_anim(&pool, "whisper_screen");
        self.play_clip_with_bubble(
            idx,
            &anim,
            After::Resume,
            Some(("thought", line, 6500)),
            now,
        );
    }

    fn request_ai_whisper(&mut self, now: u64) -> bool {
        if self.has_pending_whisper() {
            return false;
        }
        self.next_ai_id += 1;
        let id = self.next_ai_id;
        self.pending_ai.insert(
            id,
            PendingAi {
                kind: AiKind::Whisper,
                user_text: None,
            },
        );
        let system = content::system_prompt(
            self.lang,
            &self.config,
            self.hour,
            self.work_label().as_deref(),
            self.work.session_title.as_deref(),
            true,
        );
        self.outbox.push(Outgoing::AiRequest {
            id,
            kind: "whisper".to_owned(),
            system,
            messages: Vec::new(),
            prompt: self.whisper_cue(),
        });
        let _ = now;
        true
    }

    fn start_auto_whisper(&mut self, idx: usize, now: u64) {
        if self.config.ai_whisper {
            if !self.request_ai_whisper(now) {
                // A previous whisper is still in flight; try again shortly.
                self.pets[idx].next_whisper_at = now + 10_000;
            }
        } else {
            self.local_whisper(idx, now);
        }
    }

    fn handle_speak(
        &mut self,
        idx: usize,
        text: &str,
        duration_ms: Option<u64>,
        animation: Option<&str>,
        kind: Option<&str>,
        now: u64,
    ) {
        if self.pets[idx].is_asleep() {
            let line = content::sleep_refuse_line(self.lang, &mut self.rng);
            self.set_bubble(idx, "refuse", &line, Some(3200), false, now);
            return;
        }
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        let kind = kind.unwrap_or("speech");
        let duration = duration_ms.unwrap_or(6500);
        if duration > 0 {
            self.set_bubble(idx, kind, text, Some(duration), false, now);
        }
        if let Some(anim) = animation {
            if self.catalog.exists(anim) {
                self.play_transient(idx, anim, After::Resume, now);
            }
        }
    }

    // ---------------------------------------------------------------------
    // Actions
    // ---------------------------------------------------------------------

    fn handle_action(&mut self, idx: usize, action: &str, value: Option<Value>, now: u64) {
        match action {
            "play" | "animate" => {
                let anim = value.as_ref().and_then(Value::as_str).unwrap_or("").trim();
                if anim.is_empty() || !self.catalog.exists(anim) {
                    self.outbox.push(Outgoing::Error {
                        message: format!("unknown animation: {anim}"),
                    });
                    return;
                }
                if self.pets[idx].is_asleep() {
                    let line = content::sleep_refuse_line(self.lang, &mut self.rng);
                    self.set_bubble(idx, "refuse", &line, Some(3200), false, now);
                    return;
                }
                self.play_transient(idx, anim, After::Resume, now);
            }
            "random_action" | "next" | "action" => {
                if self.pets[idx].is_asleep() {
                    let line = content::sleep_refuse_line(self.lang, &mut self.rng);
                    self.set_bubble(idx, "refuse", &line, Some(3200), false, now);
                    return;
                }
                if matches!(
                    self.pets[idx].mode,
                    Mode::Dragging { .. } | Mode::Thrown { .. }
                ) {
                    return;
                }
                self.start_random_action(idx, now);
            }
            "sleep" => self.start_sleep(idx, now),
            "wake" => {
                if self.pets[idx].is_asleep() {
                    self.wake_up(idx, now);
                }
            }
            "toggle_sleep" => {
                if self.pets[idx].is_asleep() {
                    self.wake_up(idx, now);
                } else {
                    self.start_sleep(idx, now);
                }
            }
            "reset_position" | "home" => {
                if !matches!(
                    self.pets[idx].mode,
                    Mode::Dragging { .. } | Mode::Thrown { .. }
                ) {
                    self.reset_positions(now);
                }
            }
            "dismiss_bubble" => self.clear_bubble(idx),
            "whisper" => {
                if self.pets[idx].is_asleep() {
                    let line = content::sleep_refuse_line(self.lang, &mut self.rng);
                    self.set_bubble(idx, "refuse", &line, Some(3200), false, now);
                    return;
                }
                if self.config.ai_whisper {
                    if !self.request_ai_whisper(now) {
                        // Already waiting: nothing more to do this instant.
                    }
                } else {
                    self.local_whisper(idx, now);
                }
            }
            "hide" => {
                let mut next = self.config.clone();
                next.visible = false;
                self.apply_config(next, now);
            }
            "show" => {
                let mut next = self.config.clone();
                next.visible = true;
                self.apply_config(next, now);
            }
            "toggle_visible" => {
                let mut next = self.config.clone();
                next.visible = !next.visible;
                self.apply_config(next, now);
            }
            "clear_whisper_timer" => {
                let next_whisper = now + self.whisper_interval_ms();
                for pet in &mut self.pets {
                    pet.next_whisper_at = next_whisper;
                }
            }
            other => {
                self.outbox.push(Outgoing::Error {
                    message: format!("unknown action: {other}"),
                });
            }
        }
    }

    fn start_random_action(&mut self, idx: usize, now: u64) {
        if !self.config.random_actions || self.catalog.categories.is_empty() {
            return;
        }
        let mut total: u32 = 0;
        for c in &self.catalog.categories {
            if !c.actions.is_empty() {
                total += c.weight.max(1);
            }
        }
        if total == 0 {
            return;
        }
        let mut roll = self.rng.below(total as usize) as u32;
        let mut chosen = None;
        for c in &self.catalog.categories {
            if c.actions.is_empty() {
                continue;
            }
            let weight = c.weight.max(1);
            if roll < weight {
                chosen = Some(c.clone());
                break;
            }
            roll -= weight;
        }
        let Some(cat) = chosen else { return };
        let avoid = self.pets[idx].last_anim.clone();
        let mut pool: Vec<String> = cat
            .actions
            .iter()
            .filter(|id| self.catalog.exists(id))
            .cloned()
            .collect();
        if pool.is_empty() {
            return;
        }
        if pool.len() > 1 {
            if let Some(a) = avoid.as_deref() {
                pool.retain(|id| id != a);
            }
        }
        let anim = pool[self.rng.below(pool.len())].clone();
        let after = if self.work.status.in_progress() {
            After::Resume
        } else {
            After::Idle
        };
        self.play_transient(idx, &anim, after, now);
        if let Some(line) = content::action_bubble(self.lang, &cat.id, &mut self.rng) {
            self.set_bubble(idx, "speech", &line, Some(3600), false, now);
        }
        self.dirty = true;
    }

    fn decide(&mut self, idx: usize, now: u64) {
        if self.pets[idx].is_asleep() || matches!(self.pets[idx].mode, Mode::SleepWake) {
            return;
        }
        if matches!(self.pets[idx].mode, Mode::Working) {
            return;
        }
        if self.config.work_sync && self.work.status.in_progress() {
            self.enter_work_loop(idx, self.work.status, now);
            return;
        }
        let reduced = self.config.reduced_motion;
        let can_roam = self.config.auto_roam && !reduced;
        let mut total: u32 = self.catalog.animation_weights.idle;
        if can_roam {
            total += self.catalog.animation_weights.turn;
            total += self.catalog.animation_weights.r#move;
        }
        let categories_ok = self.config.random_actions;
        if categories_ok {
            for c in &self.catalog.categories {
                if !c.actions.is_empty() {
                    total += c.weight.max(1);
                }
            }
        }
        if total == 0 {
            let delay = self.decision_delay();
            self.pets[idx].next_decision_at = now + delay;
            return;
        }
        let mut roll = self.rng.below(total as usize) as u32;
        let idle_w = self.catalog.animation_weights.idle;
        if roll < idle_w {
            // Linger in idle and try again later.
            let delay = self.decision_delay();
            self.pets[idx].next_decision_at = now + delay;
            return;
        }
        roll -= idle_w;
        if can_roam {
            let turn_w = self.catalog.animation_weights.turn;
            if roll < turn_w {
                let pool = self.catalog.pools.turn.clone();
                let anim = self.pick_anim(&pool, "turn_look_around");
                self.pets[idx].facing *= -1.0;
                let after = if self.work.status.in_progress() {
                    After::Resume
                } else {
                    After::Idle
                };
                self.play_transient(idx, &anim, after, now);
                return;
            }
            roll -= turn_w;
            let move_w = self.catalog.animation_weights.r#move;
            if roll < move_w {
                self.start_move(idx, now, reduced);
                return;
            }
            roll -= move_w;
        }
        if categories_ok && !self.catalog.categories.is_empty() {
            let mut chosen = None;
            for c in &self.catalog.categories {
                if c.actions.is_empty() {
                    continue;
                }
                let weight = c.weight.max(1);
                if roll < weight {
                    chosen = Some(c.clone());
                    break;
                }
                roll -= weight;
            }
            if let Some(cat) = chosen {
                let mut pool: Vec<String> = cat
                    .actions
                    .iter()
                    .filter(|id| self.catalog.exists(id))
                    .cloned()
                    .collect();
                if pool.is_empty() {
                    let delay = self.decision_delay();
                    self.pets[idx].next_decision_at = now + delay;
                    return;
                }
                if pool.len() > 1 {
                    if let Some(last) = self.pets[idx].last_anim.clone() {
                        pool.retain(|id| *id != last);
                    }
                }
                let anim = pool[self.rng.below(pool.len())].clone();
                self.play_transient(idx, &anim, After::Idle, now);
                if let Some(line) = content::action_bubble(self.lang, &cat.id, &mut self.rng) {
                    self.set_bubble(idx, "speech", &line, Some(3600), false, now);
                }
                return;
            }
        }
        let delay = self.decision_delay();
        self.pets[idx].next_decision_at = now + delay;
    }

    fn start_move(&mut self, idx: usize, now: u64, reduced: bool) {
        if reduced {
            return;
        }
        let pool = self.catalog.pools.moves.clone();
        let anim = self.pick_anim(&pool, "move_crab_walk");
        let factor = self.playback_factor() as f64;
        let duration = self.anim_duration_ms(&anim).unwrap_or(10_000).max(1000);
        let params = self.catalog.move_params(&anim);
        let lead = ((params.lead_sec * factor * 1000.0) as u64).min(duration / 2);
        let tail = ((params.tail_sec * factor * 1000.0) as u64).min(duration / 2);
        let (lead, tail) = if lead + tail + 200 > duration {
            (duration / 6, duration / 6)
        } else {
            (lead, tail)
        };
        let (w, h) = (self.pets[idx].w, self.pets[idx].h);
        let scale = (w / 462.0).clamp(0.55, 1.7);
        let min_d = params.min_dist * scale;
        let max_d = (params.max_dist * scale).max(min_d);
        let dist = self.rng.range_f64(min_d, max_d);
        let angle = self.rng.range_f64(0.0, std::f64::consts::TAU);
        let pad_x = params.margin.clamp(0.0, 120.0).min(self.view_width() * 0.2);
        let pad_y: f64 = 6.0;
        let min_x = pad_x.min((self.view_width() - w).max(0.0) / 2.0);
        let max_x = (self.view_width() - w - pad_x).max(min_x);
        let min_y = pad_y.min((self.view_height() - h).max(0.0) / 2.0);
        let max_y = (self.view_height() - h - pad_y).max(min_y);
        let mut tx = (self.pets[idx].x + angle.cos() * dist).clamp(min_x, max_x);
        let mut ty = (self.pets[idx].y + angle.sin() * dist).clamp(min_y, max_y);
        if ((tx - self.pets[idx].x).powi(2) + (ty - self.pets[idx].y).powi(2)).sqrt() < 18.0 {
            tx = if tx + min_d <= max_x {
                tx + min_d
            } else {
                (tx - min_d).max(min_x)
            };
            ty = (self.pets[idx].y + 24.0).clamp(min_y, max_y);
        }
        let from = [self.pets[idx].x, self.pets[idx].y];
        let to = [round2(tx), round2(ty)];
        let start = now;
        let end = start + duration;
        self.start_anim(idx, &anim, now);
        {
            let pet = &mut self.pets[idx];
            pet.mode = Mode::Moving {
                from,
                to,
                start,
                end,
                lead,
                tail,
            };
            pet.bubble = None;
            pet.rotate = 0.0;
            pet.scale = 1.0;
            if (to[0] - from[0]).abs() > 4.0 {
                pet.facing = if to[0] >= from[0] { 1.0 } else { -1.0 };
            }
        }
        self.dirty = true;
    }

    fn step_moving(&mut self, idx: usize, now: u64, mode: Mode) {
        let Mode::Moving {
            from,
            to,
            start,
            end,
            lead,
            tail,
        } = mode
        else {
            return;
        };
        let move_start = start.saturating_add(lead);
        let move_end = end.saturating_sub(tail).max(move_start + 1);
        let t = if now <= move_start {
            0.0
        } else if now >= move_end {
            1.0
        } else {
            (now - move_start) as f64 / (move_end - move_start) as f64
        };
        // Smoothstep ease-in-out.
        let e = t * t * (3.0 - 2.0 * t);
        let x = round2(from[0] + (to[0] - from[0]) * e);
        let y = round2(from[1] + (to[1] - from[1]) * e);
        let pet = &mut self.pets[idx];
        if (pet.x - x).abs() > 0.005 || (pet.y - y).abs() > 0.005 {
            pet.x = x;
            pet.y = y;
        }
        if now >= end {
            self.finish_to_idle(idx, now);
        } else {
            self.dirty = true;
        }
    }

    // ---------------------------------------------------------------------
    // Chat & AI
    // ---------------------------------------------------------------------

    fn save_messages(&mut self) {
        if self.messages.len() > MAX_MESSAGES {
            let drain = self.messages.len() - MAX_MESSAGES;
            self.messages.drain(0..drain);
        }
        if let Some(store) = &self.store {
            store.save_messages(&self.messages);
        }
    }

    fn handle_chat_send(&mut self, raw: &str, now: u64) {
        let text = raw.trim();
        if text.is_empty() {
            return;
        }
        let text: String = text.chars().take(2000).collect();
        if self.pets.first().is_some_and(Pet::is_asleep) {
            let idx = 0;
            let line = content::sleep_refuse_line(self.lang, &mut self.rng);
            self.set_bubble(idx, "refuse", &line, Some(3200), false, now);
            return;
        }
        if self.chat_pending {
            self.chat_error = Some("Still waiting for the previous reply…".to_owned());
            self.dirty = true;
            return;
        }
        self.chat_error = None;
        let user_id = self.next_local_id("m", now);
        self.messages.push(ChatMessage {
            id: user_id,
            role: Role::User,
            text: text.clone(),
            at: now,
            source: None,
        });
        self.save_messages();
        if self.config.ai_chat {
            self.start_chat_ai(&text, now);
        } else {
            let reply = content::local_chat_reply(self.lang, &text, self.hour, &mut self.rng);
            self.push_assistant_reply(&reply, "local", now);
        }
        self.dirty = true;
    }

    fn start_chat_ai(&mut self, user_text: &str, now: u64) {
        self.next_ai_id += 1;
        let id = self.next_ai_id;
        self.pending_ai.insert(
            id,
            PendingAi {
                kind: AiKind::Chat,
                user_text: Some(user_text.to_owned()),
            },
        );
        self.chat_pending = true;
        let rounds = self.config.chat_memory_rounds as usize;
        let history_end = self.messages.len().saturating_sub(1); // exclude the just-added user message
        let take = (rounds * 2).min(history_end);
        let history = if take == 0 {
            Vec::new()
        } else {
            self.messages[history_end - take..history_end]
                .iter()
                .map(|m| AiMessage {
                    role: match m.role {
                        Role::User => "user".to_owned(),
                        Role::Assistant => "assistant".to_owned(),
                    },
                    content: m.text.clone(),
                })
                .collect()
        };
        let system = content::system_prompt(
            self.lang,
            &self.config,
            self.hour,
            self.work_label().as_deref(),
            self.work.session_title.as_deref(),
            false,
        );
        self.outbox.push(Outgoing::AiRequest {
            id,
            kind: "chat".to_owned(),
            system,
            messages: history,
            prompt: user_text.to_owned(),
        });
        let _ = now;
        self.dirty = true;
    }

    fn push_assistant_reply(&mut self, reply: &str, source: &str, now: u64) {
        let reply = reply.trim();
        if reply.is_empty() {
            return;
        }
        let reply: String = reply.chars().take(2000).collect();
        let id = self.next_local_id("m", now);
        self.messages.push(ChatMessage {
            id,
            role: Role::Assistant,
            text: reply.clone(),
            at: now,
            source: Some(source.to_owned()),
        });
        self.save_messages();
        if self.config.visible && !self.pets.is_empty() {
            let pool = self.catalog.pools.clicks.clone();
            let anim = self.pick_anim(&pool, "click_wave");
            self.play_clip_with_bubble(0, &anim, After::Resume, Some(("chat", reply, 9000)), now);
        }
    }

    fn play_whisper_reply(&mut self, text: &str, now: u64) {
        if !self.config.visible || self.pets.is_empty() || self.pets[0].is_asleep() {
            return;
        }
        let idx = 0;
        let pool = self.catalog.pools.whisper.clone();
        let anim = self.pick_anim(&pool, "whisper_screen");
        self.play_clip_with_bubble(
            idx,
            &anim,
            After::Resume,
            Some(("thought", text.to_owned(), 7000)),
            now,
        );
    }

    fn handle_ai_result(
        &mut self,
        id: u64,
        ok: bool,
        text: Option<String>,
        error: Option<String>,
        now: u64,
    ) {
        let Some(pending) = self.pending_ai.remove(&id) else {
            return;
        };
        match pending.kind {
            AiKind::Chat => {
                self.chat_pending = false;
                let user_text = pending.user_text.unwrap_or_default();
                let reply = text.unwrap_or_default().trim().to_owned();
                if ok && !reply.is_empty() {
                    self.chat_error = None;
                    self.push_assistant_reply(&reply, "ai", now);
                } else {
                    let err = error
                        .filter(|e| !e.trim().is_empty())
                        .unwrap_or_else(|| "AI request failed".to_owned());
                    self.chat_error = Some(content::truncate_chars(&err, 240));
                    let reply =
                        content::local_chat_reply(self.lang, &user_text, self.hour, &mut self.rng);
                    self.push_assistant_reply(&reply, "local", now);
                }
                self.dirty = true;
            }
            AiKind::Whisper => {
                let reply = text.unwrap_or_default().trim().to_owned();
                if ok && !reply.is_empty() {
                    self.play_whisper_reply(&reply, now);
                } else {
                    self.local_whisper(0, now);
                }
                self.dirty = true;
            }
        }
    }

    // ---------------------------------------------------------------------
    // To-dos & notes
    // ---------------------------------------------------------------------

    fn save_todos(&self) {
        if let Some(store) = &self.store {
            store.save_todos(&self.todos);
        }
    }

    fn save_notes(&self) {
        if let Some(store) = &self.store {
            store.save_notes(&self.notes);
        }
    }

    fn persist_config(&self) {
        if let Some(store) = &self.store {
            store.save_persisted(&Persisted {
                config: self.config.clone(),
                position: self.saved_position.clone(),
            });
        }
    }

    fn sort_todos(&mut self) {
        self.todos.sort_by(|a, b| {
            a.done.cmp(&b.done).then_with(|| {
                if a.done {
                    // Most recently completed first.
                    b.completed_at
                        .unwrap_or(0)
                        .cmp(&a.completed_at.unwrap_or(0))
                        .then_with(|| a.created_at.cmp(&b.created_at))
                } else {
                    match (a.due_at, b.due_at) {
                        (Some(x), Some(y)) => {
                            x.cmp(&y).then_with(|| a.created_at.cmp(&b.created_at))
                        }
                        (Some(_), None) => std::cmp::Ordering::Less,
                        (None, Some(_)) => std::cmp::Ordering::Greater,
                        (None, None) => a.created_at.cmp(&b.created_at),
                    }
                }
            })
        });
    }

    fn sort_notes(&mut self) {
        self.notes.sort_by(|a, b| {
            b.pinned
                .cmp(&a.pinned)
                .then_with(|| b.updated_at.cmp(&a.updated_at))
                .then_with(|| a.created_at.cmp(&b.created_at))
                .then_with(|| a.id.cmp(&b.id))
        });
    }

    fn todo_add(&mut self, raw: &str, due_at: Option<u64>, now: u64) {
        let text: String = raw.trim().chars().take(240).collect();
        if text.is_empty() {
            return;
        }
        let id = self.next_local_id("t", now);
        self.todos.push(Todo {
            id,
            text,
            done: false,
            created_at: now,
            due_at: due_at.filter(|d| *d > 0),
            completed_at: None,
            last_reminded_at: None,
        });
        self.sort_todos();
        self.save_todos();
        self.dirty = true;
    }

    fn todo_toggle(&mut self, id: &str, now: u64) {
        let mut became_done = false;
        let mut missing = true;
        for todo in &mut self.todos {
            if todo.id == id {
                missing = false;
                todo.done = !todo.done;
                if todo.done {
                    todo.completed_at = Some(now);
                    became_done = true;
                } else {
                    todo.completed_at = None;
                    // Re-arm reminders after reopening.
                    todo.last_reminded_at = None;
                }
                break;
            }
        }
        if missing {
            return;
        }
        self.sort_todos();
        self.save_todos();
        if became_done && self.config.visible && !self.pets.is_empty() {
            let idx = 0;
            let line = content::todo_done_line(self.lang).to_owned();
            let after = self.after_for_interaction();
            self.set_bubble(idx, "todo", &line, Some(3200), false, now);
            let _ = after;
        }
        self.dirty = true;
    }

    fn todo_update(
        &mut self,
        id: &str,
        text: Option<String>,
        due_at: Option<u64>,
        clear_due: bool,
        now: u64,
    ) {
        let mut changed = false;
        for todo in &mut self.todos {
            if todo.id == id {
                if let Some(t) = text {
                    let t: String = t.trim().chars().take(240).collect();
                    if !t.is_empty() && t != todo.text {
                        todo.text = t;
                        todo.last_reminded_at = None;
                        changed = true;
                    }
                }
                if clear_due {
                    if todo.due_at.take().is_some() {
                        todo.last_reminded_at = None;
                        changed = true;
                    }
                } else if let Some(d) = due_at.filter(|d| *d > 0) {
                    if todo.due_at != Some(d) {
                        todo.due_at = Some(d);
                        todo.last_reminded_at = None;
                        changed = true;
                    }
                }
                break;
            }
        }
        let _ = now;
        if changed {
            self.sort_todos();
            self.save_todos();
            self.dirty = true;
        }
    }

    fn todo_exists(&self, id: &str) -> bool {
        self.todos.iter().any(|t| t.id == id)
    }

    fn tick_reminders(&mut self, now: u64) {
        if !self.config.reminders_enabled || !self.config.visible {
            return;
        }
        let mut chosen: Option<(usize, String)> = None;
        for (i, todo) in self.todos.iter().enumerate() {
            if todo.done {
                continue;
            }
            let Some(due) = todo.due_at else { continue };
            let Some(latest) = latest_reminder_at(todo, due, now) else {
                continue;
            };
            if todo.last_reminded_at.is_some_and(|last| last >= latest) {
                continue;
            }
            chosen = Some((i, todo.text.clone()));
            break;
        }
        let Some((ti, text)) = chosen else { return };
        // One visible, awake pet speaks; prefer the primary pet.
        let speaker = if !self.pets.is_empty() && !self.pets[0].is_asleep() {
            Some(0)
        } else {
            self.pets.iter().position(|p| !p.is_asleep())
        };
        let Some(si) = speaker else { return };
        let overdue = self.todos[ti].due_at.is_some_and(|d| now > d);
        let line = content::todo_reminder(self.lang, &text, overdue);
        self.todos[ti].last_reminded_at = Some(now);
        self.save_todos();
        self.set_bubble(si, "reminder", &line, Some(15_000), false, now);
        self.dirty = true;
    }

    fn note_create(
        &mut self,
        title: Option<String>,
        body: Option<String>,
        category: Option<String>,
        todo_id: Option<String>,
        now: u64,
    ) {
        let body: String = body.unwrap_or_default().chars().take(20_000).collect();
        let mut title = title
            .unwrap_or_default()
            .trim()
            .chars()
            .take(120)
            .collect::<String>();
        if title.is_empty() {
            let derived = body
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .unwrap_or("Untitled");
            title = derived.chars().take(60).collect();
        }
        if title.is_empty() {
            title = "Untitled".to_owned();
        }
        let category: String = category
            .unwrap_or_default()
            .trim()
            .chars()
            .take(32)
            .collect();
        let todo_id = todo_id.filter(|id| self.todo_exists(id));
        let id = self.next_local_id("n", now);
        self.notes.push(Note {
            id,
            title,
            body,
            category,
            pinned: false,
            archived: false,
            todo_id,
            created_at: now,
            updated_at: now,
        });
        self.sort_notes();
        self.save_notes();
        self.dirty = true;
    }

    #[allow(clippy::too_many_arguments)]
    fn note_update(
        &mut self,
        id: &str,
        title: Option<String>,
        body: Option<String>,
        category: Option<String>,
        todo_id: Option<String>,
        clear_todo: bool,
        pinned: Option<bool>,
        archived: Option<bool>,
        now: u64,
    ) {
        let todo_valid = todo_id
            .as_deref()
            .filter(|id| self.todo_exists(id))
            .map(str::to_owned);
        let mut changed = false;
        for note in &mut self.notes {
            if note.id != id {
                continue;
            }
            if let Some(t) = title {
                let t: String = t.trim().chars().take(120).collect();
                if note.title != t {
                    note.title = t;
                    changed = true;
                }
            }
            if let Some(b) = body {
                let b: String = b.chars().take(20_000).collect();
                if note.body != b {
                    note.body = b;
                    changed = true;
                }
            }
            if let Some(c) = category {
                let c: String = c.trim().chars().take(32).collect();
                if note.category != c {
                    note.category = c;
                    changed = true;
                }
            }
            if clear_todo {
                if note.todo_id.take().is_some() {
                    changed = true;
                }
            } else if todo_valid.is_some() && note.todo_id != todo_valid {
                note.todo_id = todo_valid;
                changed = true;
            }
            if let Some(p) = pinned {
                if note.pinned != p {
                    note.pinned = p;
                    changed = true;
                }
            }
            if let Some(a) = archived {
                if note.archived != a {
                    note.archived = a;
                    changed = true;
                }
            }
            if changed {
                note.updated_at = now;
            }
            break;
        }
        if changed {
            self.sort_notes();
            self.save_notes();
            self.dirty = true;
        }
    }

    // ---------------------------------------------------------------------
    // Tick, deadlines, and outgoing messages
    // ---------------------------------------------------------------------

    /// Advance timers, physics and animation transitions to `now`.
    pub fn tick(&mut self, now: u64) {
        let dt = if now > self.last_tick {
            ((now - self.last_tick).min(64)) as f64 / 1000.0
        } else {
            0.0
        };
        self.last_tick = now;
        self.now = now;
        self.hour = compute_hour(now, self.tz_offset_min);
        let had_expired_work = self
            .work
            .sessions
            .values()
            .any(|entry| entry.expires_at.is_some_and(|expires| now >= expires));
        if had_expired_work {
            self.sync_work_from_sessions(now);
        }
        if self.config.work_sync
            && self.work.status.in_progress()
            && now.saturating_sub(self.work.since) > WORK_STALE_MS
        {
            self.work.sessions.clear();
            self.sync_work_from_sessions(now);
        }
        if !self.config.visible || !self.window_visible {
            return;
        }
        let count = self.pets.len();
        for idx in 0..count {
            self.tick_pet(idx, now, dt);
        }
        self.tick_reminders(now);
        let moving = self.pets.iter().any(|p| {
            matches!(
                p.mode,
                Mode::Dragging { .. } | Mode::Thrown { .. } | Mode::Moving { .. }
            )
        });
        if !moving {
            self.next_physics_at = 0;
            self.physics_step = 0;
        } else if self.next_physics_at == 0 {
            self.next_physics_at = now + 17;
            self.physics_step = 1;
        } else {
            // 17, 17, 16 ms averages 16.667 ms (60 Hz) without drifting when a wake is late.
            const STEPS: [u64; 3] = [17, 17, 16];
            let step = STEPS[(self.physics_step % 3) as usize];
            let mut next = self.next_physics_at + step;
            while next <= now {
                next += 16;
            }
            self.next_physics_at = next;
            self.physics_step = self.physics_step.wrapping_add(1);
        }
    }

    fn tick_pet(&mut self, idx: usize, now: u64, dt: f64) {
        // Expire non-persistent bubbles.
        let expired = self.pets[idx]
            .bubble
            .as_ref()
            .is_some_and(|b| !b.persistent && b.expires_at.is_some_and(|e| now >= e));
        if expired {
            self.pets[idx].bubble = None;
            self.dirty = true;
        }
        // Periodic whispers take precedence over a random-action decision.
        if self.config.whisper_enabled && self.pets[idx].next_whisper_at <= now {
            match self.pets[idx].mode {
                Mode::Idle => {
                    self.pets[idx].next_whisper_at = now + self.whisper_interval_ms();
                    self.start_auto_whisper(idx, now);
                }
                Mode::SleepStart | Mode::SleepLoop | Mode::SleepWake => {
                    self.pets[idx].next_whisper_at = now + self.whisper_interval_ms();
                }
                _ => {
                    self.pets[idx].next_whisper_at = now + 8_000;
                }
            }
        }
        let mode = self.pets[idx].mode.clone();
        match mode {
            Mode::Idle => {
                if now >= self.pets[idx].next_decision_at {
                    self.decide(idx, now);
                }
            }
            Mode::Acting { after } => {
                if now >= self.pets[idx].anim_end() {
                    match after {
                        After::Idle => self.finish_to_idle(idx, now),
                        After::Resume => self.resume_after_transient(idx, now),
                    }
                }
            }
            Mode::Moving { .. } => self.step_moving(idx, now, mode),
            Mode::Dragging { .. } => self.step_dragging(idx, now, dt),
            Mode::Thrown { .. } => self.step_thrown(idx, now, dt),
            Mode::SleepStart => {
                if now >= self.pets[idx].anim_end() {
                    let sets = self.catalog.sleep_sets();
                    let set = sets[self.rng.below(sets.len())].clone();
                    let anim = self.pick_from_pool_nonempty(&set.loop_, "sleep_loop");
                    self.start_anim(idx, &anim, now);
                    self.pets[idx].mode = Mode::SleepLoop;
                    self.pets[idx].next_sleep_talk_at =
                        now + self.rng.range_f64(35_000.0, 70_000.0) as u64;
                    self.dirty = true;
                }
            }
            Mode::SleepLoop => {
                if self.config.sleep_talk
                    && self.config.bubbles
                    && now >= self.pets[idx].next_sleep_talk_at
                {
                    let line = content::sleep_talk_line(self.lang, &mut self.rng);
                    self.set_bubble(idx, "sleep", &line, Some(5200), false, now);
                    self.pets[idx].next_sleep_talk_at =
                        now + self.rng.range_f64(35_000.0, 75_000.0) as u64;
                }
            }
            Mode::SleepWake => {
                if now >= self.pets[idx].anim_end() {
                    self.resume_after_transient(idx, now);
                }
            }
            Mode::Working => {
                // A stuck tool event should not keep the pet in "working" forever.
                let stale = now.saturating_sub(self.work.since) > WORK_STALE_MS;
                if stale || !self.work.status.in_progress() {
                    if self.work.status.in_progress() {
                        self.work.sessions.clear();
                        self.work.status = WorkStatus::Idle;
                        self.work.detail = None;
                        self.work.reasoning = None;
                        self.work.command = None;
                        self.work.question = None;
                    }
                    if !self.pets[idx].is_asleep() {
                        self.finish_to_idle(idx, now);
                    }
                }
            }
        }
    }

    /// Earliest time something needs a tick, if anything is scheduled.
    pub fn next_deadline(&self) -> Option<u64> {
        if !self.config.visible || !self.window_visible {
            return None;
        }
        let mut deadline: Option<u64> = None;
        let mut add = |t: u64| {
            deadline = Some(match deadline {
                Some(d) => d.min(t),
                None => t,
            });
        };
        let now = self.now;
        for pet in &self.pets {
            match pet.mode {
                Mode::Dragging { .. } | Mode::Thrown { .. } | Mode::Moving { .. } => {
                    let next = if self.next_physics_at == 0 {
                        now + FRAME_MS
                    } else {
                        self.next_physics_at
                    };
                    add(next.max(now + 1));
                }
                Mode::Acting { .. } | Mode::SleepStart | Mode::SleepWake => add(pet.anim_end()),
                Mode::Idle => add(pet.next_decision_at),
                Mode::SleepLoop => {
                    if self.config.sleep_talk && self.config.bubbles {
                        add(pet.next_sleep_talk_at);
                    }
                }
                Mode::Working => add(self.work.since + WORK_STALE_MS),
            }
            if let Some(b) = &pet.bubble {
                if !b.persistent {
                    if let Some(e) = b.expires_at {
                        add(e.max(now + 1));
                    }
                }
            }
            if self.config.whisper_enabled {
                add(pet.next_whisper_at.max(now + 1));
            }
        }
        for entry in self.work.sessions.values() {
            if let Some(expires) = entry.expires_at {
                add(expires.max(now + 1));
            }
        }
        if self.config.reminders_enabled {
            for todo in &self.todos {
                if todo.done {
                    continue;
                }
                if let Some(due) = todo.due_at {
                    if let Some(next) = next_todo_deadline(todo, due, now) {
                        add(next.max(now + 1));
                    }
                }
            }
        }
        deadline.map(|d| d.max(now + 1))
    }

    /// Drain queued messages: queued side effects/AI requests, then at most one
    /// fresh snapshot when state changed.
    pub fn take_outgoing(&mut self) -> Vec<Outgoing> {
        let mut out = std::mem::take(&mut self.outbox);
        if self.dirty {
            self.dirty = false;
            self.rev += 1;
            out.push(Outgoing::Snapshot {
                snapshot: Box::new(self.snapshot()),
            });
        }
        out
    }

    pub fn snapshot(&self) -> Snapshot {
        let pets = if self.config.visible && self.window_visible {
            let mut pets: Vec<&Pet> = self.pets.iter().collect();
            pets.sort_by_key(|p| p.z);
            pets.into_iter().map(|p| self.pet_view(p)).collect()
        } else {
            Vec::new()
        };
        Snapshot {
            rev: self.rev,
            now: self.now,
            lang: self.lang.code().to_owned(),
            pets,
            config: self.config.clone(),
            todos: self.todos.clone(),
            notes: self.notes.clone(),
            chat: ChatView {
                messages: self
                    .messages
                    .iter()
                    .rev()
                    .take(120)
                    .cloned()
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect(),
                pending: self.chat_pending,
                error: self.chat_error.clone(),
            },
            stats: StatsView {
                clicks: self.clicks_total,
                animations_played: self.play_count,
                todos_done: self.todos.iter().filter(|t| t.done).count() as u64,
                notes_count: self.notes.len(),
                awake_since: self.started_at,
                backend_pid: Some(std::process::id()),
            },
            work: {
                let (rows, busy_count) = self.work_rows(self.now);
                WorkView {
                    status: self.work.status.as_str().to_owned(),
                    detail: self.work.detail.clone(),
                    session_title: self.work.session_title.clone(),
                    rows,
                    busy_count,
                }
            },
            catalog: self.summary.clone(),
        }
    }

    fn pet_view(&self, pet: &Pet) -> PetView {
        let file = self
            .catalog
            .file_of(&pet.anim)
            .unwrap_or("assets/anim/idle_breathe.mov")
            .to_owned();
        PetView {
            id: pet.id.clone(),
            name: pet.name.clone(),
            primary: pet.primary,
            x: round2(pet.x),
            y: round2(pet.y),
            w: round2(pet.w),
            h: round2(pet.h),
            anim: pet.anim.clone(),
            anim_token: pet.anim_token,
            file,
            duration_ms: pet.anim_duration,
            rotate: round2(pet.rotate),
            scale: round2(pet.scale),
            facing: pet.facing,
            behavior: pet.mode.name().to_owned(),
            sleeping: pet.is_asleep(),
            z: pet.z,
            bubble: pet.bubble.as_ref().map(|b| BubbleView {
                id: b.id,
                kind: b.kind.clone(),
                text: b.text.clone(),
                persistent: b.persistent,
            }),
        }
    }

    // Read-only accessors used by tests and embedders.
    pub fn pet_count(&self) -> usize {
        self.pets.len()
    }

    pub fn todos(&self) -> &[Todo] {
        &self.todos
    }

    pub fn notes(&self) -> &[Note] {
        &self.notes
    }

    pub fn messages(&self) -> &[ChatMessage] {
        &self.messages
    }

    pub fn work_status(&self) -> WorkStatus {
        self.work.status
    }
}

/// Local hour (0..23) for an epoch-ms timestamp and an offset east of UTC in minutes.
pub fn compute_hour(now_ms: u64, tz_offset_min: i32) -> u32 {
    let total_min = (now_ms / 60_000) as i64 + tz_offset_min as i64;
    total_min.div_euclid(60).rem_euclid(24) as u32
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn latest_reminder_at(todo: &Todo, due: u64, now: u64) -> Option<u64> {
    const MIN: u64 = 60_000;
    const HOUR: u64 = 60 * MIN;
    const DAY: u64 = 24 * HOUR;
    let created = todo.created_at.min(due);
    if now > due.saturating_add(7 * DAY) {
        return None;
    }
    let pre = [
        due.saturating_sub(24 * HOUR),
        due.saturating_sub(12 * HOUR),
        due.saturating_sub(4 * HOUR),
        due.saturating_sub(HOUR),
        due.saturating_sub(20 * MIN),
        due.saturating_sub(5 * MIN),
    ];
    let mut best: Option<u64> = None;
    for t in pre {
        if t <= now && t >= created {
            best = Some(best.map_or(t, |b| b.max(t)));
        }
    }
    if now >= due && due >= created {
        best = Some(best.map_or(due, |b| b.max(due)));
    }
    if now > due && now <= due.saturating_add(7 * DAY) {
        let after = now - due;
        let t = if after <= DAY {
            let k = (after / (30 * MIN)).min(48);
            due + k * 30 * MIN
        } else {
            let k = ((after - DAY) / (6 * HOUR)).min(24);
            due + DAY + k * 6 * HOUR
        };
        if t <= now && t >= created {
            best = Some(best.map_or(t, |b| b.max(t)));
        }
    }
    best
}

fn next_todo_deadline(todo: &Todo, due: u64, now: u64) -> Option<u64> {
    const MIN: u64 = 60_000;
    const HOUR: u64 = 60 * MIN;
    const DAY: u64 = 24 * HOUR;
    let created = todo.created_at.min(due);
    if now > due.saturating_add(7 * DAY) {
        return None;
    }
    let latest = latest_reminder_at(todo, due, now);
    if let Some(l) = latest {
        if todo.last_reminded_at.is_none_or(|last| last < l) {
            return Some(now + 1_000);
        }
    }
    let pre = [
        due.saturating_sub(24 * HOUR),
        due.saturating_sub(12 * HOUR),
        due.saturating_sub(4 * HOUR),
        due.saturating_sub(HOUR),
        due.saturating_sub(20 * MIN),
        due.saturating_sub(5 * MIN),
    ];
    if now < due {
        for t in pre {
            if t > now && t >= created {
                return Some(t);
            }
        }
        if due > now && due >= created {
            return Some(due);
        }
        return None;
    }
    let after = now - due;
    if after < DAY {
        let k = after / (30 * MIN) + 1;
        if k <= 48 {
            return Some(due + k * 30 * MIN);
        }
    }
    let k = ((after.saturating_sub(DAY)) / (6 * HOUR)) + 1;
    if k <= 24 {
        Some(due + DAY + k * 6 * HOUR)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_engine() -> Engine {
        // Make tests independent of the wall clock. Config::default() has visible = true.
        let cfg = Config::default();
        Engine::new_headless(Catalog::embedded().clone(), cfg, 12345, 1_700_000_000_000)
    }

    fn hello(engine: &mut Engine, now: u64) {
        engine.handle_command(
            Command::Hello {
                now: Some(now),
                locale: Some("en".into()),
                hour: Some(12),
                tz_offset_min: Some(0),
                window: Some(WindowSize {
                    width: 1400.0,
                    height: 900.0,
                    scale: Some(1.0),
                }),
                reduced_motion: Some(false),
                platform: Some("macos".into()),
                options: None,
            },
            now,
        );
        engine.tick(now);
    }

    #[test]
    fn starts_with_one_idle_pet_at_top_right() {
        let engine = test_engine();
        assert_eq!(engine.pet_count(), 1);
        let snap = engine.snapshot();
        let pet = &snap.pets[0];
        assert_eq!(pet.id, "main");
        assert_eq!(pet.behavior, "idle");
        assert_eq!(pet.anim, "idle_breathe");
        // Default window 1600 wide, size 300, margin 28.
        assert_eq!(pet.x, 1600.0 - 300.0 - 28.0);
        assert_eq!(pet.y, 180.0);
        assert_eq!(pet.h, 169.0);
    }

    #[test]
    fn hello_greets_and_sets_viewport() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let snap = engine.snapshot();
        let pet = &snap.pets[0];
        assert_eq!(pet.x, 1400.0 - 300.0 - 28.0);
        assert_eq!(pet.behavior, "acting");
        assert!(pet.bubble.is_some(), "greeting bubble");
        assert!(pet.file.starts_with("assets/anim/"));
        assert_eq!(snap.lang, "en");
    }

    #[test]
    fn click_plays_reaction_and_double_click_opens_chat() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        // Let the greeting finish.
        let until = now + 15_000;
        engine.tick(until);
        let _ = engine.take_outgoing();
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::Click,
            },
            until + 100,
        );
        engine.tick(until + 100);
        let _ = engine.take_outgoing();
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "acting");
        assert_eq!(snap.stats.clicks, 1);
        assert!(matches!(snap.pets[0].anim.as_str(), s if s.starts_with("click_")));
        // Second click within 380 ms opens chat.
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::Click,
            },
            until + 300,
        );
        engine.tick(until + 300);
        let out = engine.take_outgoing();
        assert!(out
            .iter()
            .any(|m| matches!(m, Outgoing::Effect { name, .. } if name == "open_chat")));
    }

    #[test]
    fn drag_and_throw_moves_pet_and_returns_to_idle() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        engine.config.allow_throw = true;
        let start = now + 20_000;
        engine.tick(start);
        let _ = engine.take_outgoing();
        let x0 = engine.snapshot().pets[0].x;
        // Drag left 300 points over 150 ms.
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragDown { dx: 0.0, dy: 0.0 },
            },
            start,
        );
        engine.tick(start);
        let _ = engine.take_outgoing();
        for step in 1..=5 {
            let t = start + step * 30;
            let dx = -60.0 * step as f64;
            engine.handle_command(
                Command::Pointer {
                    pet_id: Some("main".into()),
                    event: PointerCommand::DragMove { dx, dy: 20.0 },
                },
                t,
            );
            engine.tick(t);
            let _ = engine.take_outgoing();
        }
        let t_up = start + 160;
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragUp {
                    dx: -300.0,
                    dy: 20.0,
                    cancelled: None,
                    snap: None,
                    vx: None,
                    vy: None,
                },
            },
            t_up,
        );
        engine.tick(t_up);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "thrown");
        assert!(snap.pets[0].x < x0 - 100.0);
        // Let physics settle.
        let mut t = t_up;
        for _ in 0..300 {
            t += 33;
            engine.tick(t);
            engine.take_outgoing();
            if engine.snapshot().pets[0].behavior == "idle" {
                break;
            }
        }
        let snap = engine.snapshot();
        assert_eq!(
            snap.pets[0].behavior, "idle",
            "pet should settle after throwing"
        );
        assert_eq!(snap.pets[0].rotate, 0.0);
    }

    #[test]
    fn drag_release_without_motion_just_drops() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragDown { dx: 0.0, dy: 0.0 },
            },
            t,
        );
        engine.tick(t);
        let _ = engine.take_outgoing();
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragUp {
                    dx: 0.0,
                    dy: 0.0,
                    cancelled: Some(false),
                    snap: None,
                    vx: None,
                    vy: None,
                },
            },
            t + 80,
        );
        engine.tick(t + 80);
        let snap = engine.snapshot();
        assert_ne!(snap.pets[0].behavior, "thrown");
        assert_eq!(snap.pets[0].behavior, "idle");
    }

    #[test]
    fn drag_up_snap_places_pet_at_target() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragDown { dx: 0.0, dy: 0.0 },
            },
            t,
        );
        engine.tick(t);
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragMove { dx: 20.0, dy: 10.0 },
            },
            t + 40,
        );
        engine.tick(t + 40);
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragUp {
                    dx: 20.0,
                    dy: 10.0,
                    cancelled: Some(true),
                    snap: Some(true),
                    vx: None,
                    vy: None,
                },
            },
            t + 60,
        );
        engine.tick(t + 60);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].x, 1092.0);
        assert_eq!(snap.pets[0].y, 190.0);
    }

    #[test]
    fn drag_up_explicit_velocity_throws() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        engine.config.allow_throw = true;
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragDown { dx: 0.0, dy: 0.0 },
            },
            t,
        );
        engine.tick(t);
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragUp {
                    dx: 0.0,
                    dy: 0.0,
                    cancelled: Some(false),
                    snap: Some(true),
                    vx: Some(-700.0),
                    vy: Some(0.0),
                },
            },
            t + 20,
        );
        engine.tick(t + 20);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "thrown");
        assert!(snap.pets[0].rotate < 0.0, "flight tilt follows explicit vx");
    }

    #[test]
    fn drag_up_with_throw_disabled_drops_without_flying() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();
        let x0 = engine.snapshot().pets[0].x;
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragDown { dx: 0.0, dy: 0.0 },
            },
            t,
        );
        engine.tick(t);
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragMove { dx: 120.0, dy: 0.0 },
            },
            t + 70,
        );
        engine.tick(t + 70 + 150);
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::DragUp {
                    dx: 120.0,
                    dy: 0.0,
                    cancelled: Some(false),
                    snap: Some(true),
                    vx: Some(-900.0),
                    vy: Some(0.0),
                },
            },
            t + 230,
        );
        engine.tick(t + 230);
        let snap = engine.snapshot();
        assert_ne!(snap.pets[0].behavior, "thrown");
        assert_eq!(snap.pets[0].behavior, "idle");
        assert_eq!(snap.pets[0].rotate, 0.0);
        assert!(snap.pets[0].x < x0 + 119.0 && snap.pets[0].x >= x0);
    }

    #[test]
    fn work_status_switches_animations_and_bubbles() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();
        engine.handle_command(
            Command::Work {
                status: "thinking".into(),
                detail: None,
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: Some("Fix login".into()),
            },
            t,
        );
        engine.tick(t);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "working");
        assert_eq!(snap.pets[0].anim, "work_thinking");
        let b = snap.pets[0].bubble.as_ref().unwrap();
        assert!(b.persistent);
        assert!(b.text.to_lowercase().contains("think"));
        assert_eq!(snap.work.session_title.as_deref(), Some("Fix login"));

        engine.handle_command(
            Command::Work {
                status: "working".into(),
                detail: Some("bash".into()),
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t + 500,
        );
        engine.tick(t + 500);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].anim, "work_working");
        assert!(snap.pets[0].bubble.as_ref().unwrap().text.contains("bash"));

        engine.handle_command(
            Command::Work {
                status: "success".into(),
                detail: None,
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t + 1000,
        );
        engine.tick(t + 1000);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "acting");
        assert_eq!(snap.pets[0].anim, "work_success");
        assert!(!snap.pets[0].bubble.as_ref().unwrap().persistent);
        // After the success clip it returns to idle; bubble survives until 10s.
        engine.tick(t + 1000 + 12_000);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "idle");
        assert!(
            snap.pets[0].bubble.is_none(),
            "bubble should expire after 10s"
        );
    }

    #[test]
    fn thinking_bubble_tracks_reasoning_prefix_without_restarting_anim() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();

        engine.handle_command(
            Command::Work {
                status: "thinking".into(),
                detail: None,
                reasoning: Some("First\n   thought ".into()),
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t,
        );
        engine.tick(t);
        let snap = engine.snapshot();
        let first_token = snap.pets[0].anim_token;
        assert_eq!(snap.pets[0].anim, "work_thinking");
        assert_eq!(snap.pets[0].bubble.as_ref().unwrap().text, "First thought");

        let long_text = "x".repeat(140);
        engine.handle_command(
            Command::Work {
                status: "thinking".into(),
                detail: None,
                reasoning: Some(long_text),
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t + 100,
        );
        engine.tick(t + 100);
        let snap = engine.snapshot();
        assert_eq!(
            snap.pets[0].anim_token, first_token,
            "reasoning updates must not restart the work animation"
        );
        let text = &snap.pets[0].bubble.as_ref().unwrap().text;
        assert_eq!(text.chars().count(), 100);
        assert!(text.ends_with('…'));

        engine.handle_command(
            Command::Work {
                status: "working".into(),
                detail: Some("bash".into()),
                reasoning: Some("ignored while working".into()),
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t + 200,
        );
        engine.tick(t + 200);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].anim, "work_working");
        assert_eq!(
            snap.pets[0].bubble.as_ref().unwrap().text,
            content::work_bubble(engine.lang(), "working", Some("bash"))
        );

        engine.handle_command(
            Command::Work {
                status: "thinking".into(),
                detail: None,
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t + 300,
        );
        engine.tick(t + 300);
        let snap = engine.snapshot();
        assert_eq!(
            snap.pets[0].bubble.as_ref().unwrap().text,
            content::work_bubble(engine.lang(), "thinking", None)
        );
    }

    #[test]
    fn working_bubble_tracks_command_prefix_without_restarting_anim() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();

        engine.handle_command(
            Command::Work {
                status: "working".into(),
                detail: None,
                reasoning: None,
                command: Some("cargo\n  test   --workspace".into()),
                question: None,
                session_id: None,
                title: None,
            },
            t,
        );
        engine.tick(t);
        let snap = engine.snapshot();
        let first_token = snap.pets[0].anim_token;
        assert_eq!(snap.pets[0].anim, "work_working");
        let bubble = snap.pets[0].bubble.as_ref().unwrap();
        assert_eq!(bubble.text, "cargo test --workspace");
        assert_eq!(bubble.kind, "status");

        let long_command = format!("cargo test {}", "x".repeat(140));
        engine.handle_command(
            Command::Work {
                status: "working".into(),
                detail: None,
                reasoning: None,
                command: Some(long_command),
                question: None,
                session_id: None,
                title: None,
            },
            t + 100,
        );
        engine.tick(t + 100);
        let snap = engine.snapshot();
        assert_eq!(
            snap.pets[0].anim_token, first_token,
            "command updates must not restart the work animation"
        );
        let text = &snap.pets[0].bubble.as_ref().unwrap().text;
        assert_eq!(text.chars().count(), 100);
        assert!(text.ends_with('…'));

        engine.handle_command(
            Command::Work {
                status: "organizing".into(),
                detail: None,
                reasoning: None,
                command: Some("ignored after the tool finishes".into()),
                question: None,
                session_id: None,
                title: None,
            },
            t + 200,
        );
        engine.tick(t + 200);
        let snap = engine.snapshot();
        let bubble = snap.pets[0].bubble.as_ref().unwrap();
        assert_eq!(
            bubble.text,
            content::work_bubble(engine.lang(), "organizing", None)
        );
    }

    #[test]
    fn waiting_bubble_uses_decision_kind_and_urgent_copy() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();

        engine.handle_command(
            Command::Work {
                status: "waiting".into(),
                detail: None,
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t,
        );
        engine.tick(t);
        let snap = engine.snapshot();
        let first_token = snap.pets[0].anim_token;
        let bubble = snap.pets[0].bubble.as_ref().unwrap();
        assert_eq!(snap.pets[0].anim, "work_waiting");
        assert_eq!(bubble.kind, "decision");
        assert_eq!(
            bubble.text,
            content::work_bubble(engine.lang(), "waiting", None)
        );

        let long_question = format!("Which directory should I use?\n  {}", "x".repeat(140));
        engine.handle_command(
            Command::Work {
                status: "waiting".into(),
                detail: None,
                reasoning: None,
                command: None,
                question: Some(long_question),
                session_id: None,
                title: None,
            },
            t + 100,
        );
        engine.tick(t + 100);
        let snap = engine.snapshot();
        assert_eq!(
            snap.pets[0].anim_token, first_token,
            "question updates must not restart the work animation"
        );
        let bubble = snap.pets[0].bubble.as_ref().unwrap();
        assert_eq!(bubble.kind, "decision");
        let normalized = format!("Which directory should I use? {}", "x".repeat(140));
        let expected_question = content::truncate_chars(&normalized, 100);
        assert_eq!(expected_question.chars().count(), 100);
        assert_eq!(
            bubble.text,
            content::waiting_bubble(engine.lang(), Some(&expected_question))
        );
        assert!(bubble.text.ends_with('…'));
    }

    #[test]
    fn work_rows_keep_latest_four_sessions_and_busy_count() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();

        for index in 0..5 {
            let key = format!("local:s{index}");
            engine.handle_command(
                Command::Work {
                    status: if index == 4 {
                        "waiting".into()
                    } else {
                        "working".into()
                    },
                    detail: None,
                    reasoning: None,
                    command: (index != 4).then(|| format!("cargo test {index}")),
                    question: (index == 4).then(|| "Which test should run?".into()),
                    session_id: Some(key),
                    title: Some(format!("Session {index}")),
                },
                t + index as u64 * 100,
            );
        }
        engine.tick(t + 1000);
        let snap = engine.snapshot();
        assert_eq!(snap.work.status, "waiting");
        assert_eq!(snap.work.busy_count, 5);
        assert_eq!(snap.work.rows.len(), 4);
        assert_eq!(snap.work.rows[0].title, "Session 4");
        assert_eq!(snap.work.rows[0].kind, "decision");
        assert_eq!(snap.work.rows[0].status, "waiting");
        assert!(snap.work.rows[0].text.contains("Which test should run?"));
        assert_eq!(snap.work.rows[1].title, "Session 3");
        assert_eq!(snap.work.rows[3].title, "Session 1");
        assert_eq!(snap.work.rows[1].text, "cargo test 3");
    }

    #[test]
    fn macos_mov_speed_toggle_scales_animation_timing() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();

        let mut cfg = engine.config().clone();
        cfg.macos_webp = false;
        cfg.macos_mov_2x = false;
        cfg.auto_roam = false;
        cfg.random_actions = false;
        engine.handle_command(Command::SetConfig { config: cfg }, t);
        engine.tick(t);
        engine.handle_command(
            Command::Action {
                pet_id: Some("main".into()),
                action: "play".into(),
                value: Some(json!("click_wave")),
            },
            t + 100,
        );
        engine.tick(t + 100);
        assert_eq!(engine.snapshot().pets[0].anim, "click_wave");
        // 1x MOV: catalog's half-length duration doubles to ~10.04 s.
        engine.tick(t + 6_000);
        assert_eq!(engine.snapshot().pets[0].behavior, "acting");
        engine.tick(t + 10_500);
        assert_eq!(engine.snapshot().pets[0].behavior, "idle");

        // 2x MOV finishes in the catalog's half-length (~5.02 s).
        let mut cfg = engine.config().clone();
        cfg.macos_mov_2x = true;
        let t2 = t + 11_000;
        engine.handle_command(Command::SetConfig { config: cfg }, t2);
        engine.tick(t2);
        engine.handle_command(
            Command::Action {
                pet_id: Some("main".into()),
                action: "play".into(),
                value: Some(json!("click_wave")),
            },
            t2 + 100,
        );
        engine.tick(t2 + 100);
        engine.tick(t2 + 5_500);
        assert_eq!(engine.snapshot().pets[0].behavior, "idle");

        // WebP stays on its authored 2x timing even with macosMov2x off.
        let mut cfg = engine.config().clone();
        cfg.macos_webp = true;
        cfg.macos_mov_2x = false;
        let t3 = t2 + 6_000;
        engine.handle_command(Command::SetConfig { config: cfg }, t3);
        engine.tick(t3);
        engine.handle_command(
            Command::Action {
                pet_id: Some("main".into()),
                action: "play".into(),
                value: Some(json!("click_wave")),
            },
            t3 + 100,
        );
        engine.tick(t3 + 100);
        engine.tick(t3 + 5_500);
        assert_eq!(engine.snapshot().pets[0].behavior, "idle");
    }

    #[test]
    fn click_during_work_resumes_work_loop() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        engine.take_outgoing();
        engine.handle_command(
            Command::Work {
                status: "working".into(),
                detail: Some("edit".into()),
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t,
        );
        engine.tick(t);
        engine.take_outgoing();
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::Click,
            },
            t + 500,
        );
        engine.tick(t + 500);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "acting");
        assert!(snap.pets[0].anim.starts_with("click_"));
        // Wait past the click clip (<= ~10s) and expect the work loop to return.
        engine.tick(t + 500 + 12_000);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "working");
        assert_eq!(snap.pets[0].anim, "work_working");
        assert!(snap.pets[0].bubble.as_ref().unwrap().persistent);
    }

    #[test]
    fn sleep_blocks_interactions_and_wakes() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        engine.take_outgoing();
        engine.handle_command(
            Command::Action {
                pet_id: Some("main".into()),
                action: "sleep".into(),
                value: None,
            },
            t,
        );
        engine.tick(t);
        let snap = engine.snapshot();
        assert!(snap.pets[0].sleeping);
        assert_eq!(snap.pets[0].anim, "sleep_start");
        // Work events are ignored while asleep.
        engine.handle_command(
            Command::Work {
                status: "working".into(),
                detail: None,
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t + 1000,
        );
        let snap = engine.snapshot();
        assert!(snap.pets[0].sleeping);
        assert!(snap.pets[0].anim.starts_with("sleep_"));
        // Speaking is refused.
        engine.handle_command(
            Command::Speak {
                pet_id: None,
                text: "hello".into(),
                duration_ms: None,
                animation: None,
                kind: None,
            },
            t + 1200,
        );
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].bubble.as_ref().unwrap().kind, "refuse");
        // Click wakes up.
        let wake_t = t + 2000;
        engine.handle_command(
            Command::Pointer {
                pet_id: Some("main".into()),
                event: PointerCommand::Click,
            },
            wake_t,
        );
        engine.tick(wake_t);
        let snap = engine.snapshot();
        assert!(!snap.pets[0].sleeping);
        assert_eq!(snap.pets[0].anim, "sleep_wake");
        // After wake clip finishes, the pet is idle.
        // The session is still working, so the pet resumes the work loop.
        engine.tick(wake_t + 12_000);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "working");
        assert_eq!(snap.pets[0].anim, "work_working");
        // Once the session goes idle, so does the pet.
        engine.handle_command(
            Command::Work {
                status: "idle".into(),
                detail: None,
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            wake_t + 12_100,
        );
        engine.tick(wake_t + 12_100);
        let snap = engine.snapshot();
        assert_eq!(snap.pets[0].behavior, "idle");
        assert_eq!(snap.pets[0].anim, "idle_breathe");
    }

    #[test]
    fn sleep_talk_and_whispers_fire_on_schedule() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        engine.take_outgoing();
        // Wait for auto whisper while idle (default interval 4 min).
        let due = t + 4 * 60_000 + 100;
        engine.tick(due);
        let snap = engine.snapshot();
        assert!(snap.pets[0].bubble.is_some());
        assert!(snap.pets[0].anim.starts_with("whisper_"));
        // Sleep and let a dream line appear.
        engine.handle_command(
            Command::Action {
                pet_id: None,
                action: "sleep".into(),
                value: None,
            },
            due + 20_000,
        );
        engine.tick(due + 20_000);
        engine.tick(due + 20_000 + 12_000); // finish start clip, enter loop
        engine.tick(due + 20_000 + 90_000);
        let snap = engine.snapshot();
        assert!(snap.pets[0].sleeping);
        assert_eq!(snap.pets[0].anim, "sleep_loop");
        assert!(snap.pets[0].bubble.is_some());
    }

    #[test]
    fn todos_add_toggle_remove_and_remind() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        engine.take_outgoing();
        let due = t + 60 * 60 * 1000; // one hour from now
        engine.handle_command(
            Command::TodoAdd {
                text: "buy milk".into(),
                due_at: Some(due),
            },
            t,
        );
        assert_eq!(engine.todos().len(), 1);
        let id = engine.todos()[0].id.clone();
        // Reminder fires at due - 1h milestone.
        let remind_t = due - 60 * 60 * 1000 + 100;
        engine.tick(remind_t);
        let snap = engine.snapshot();
        let b = snap.pets[0].bubble.as_ref().expect("todo reminder bubble");
        assert_eq!(b.kind, "reminder");
        assert!(b.text.contains("buy milk"));
        // Toggle done.
        engine.handle_command(Command::TodoToggle { id: id.clone() }, remind_t + 100);
        engine.tick(remind_t + 100);
        let snap = engine.snapshot();
        assert!(snap.todos[0].done);
        assert_eq!(snap.stats.todos_done, 1);
        // Add and remove.
        engine.handle_command(
            Command::TodoAdd {
                text: "second".into(),
                due_at: None,
            },
            remind_t + 200,
        );
        let id2 = engine
            .todos()
            .iter()
            .find(|t| t.text == "second")
            .unwrap()
            .id
            .clone();
        engine.handle_command(Command::TodoRemove { id: id2 }, remind_t + 300);
        assert!(!engine.todos().iter().any(|t| t.text == "second"));
        // Reopen first; reminders rearm.
        engine.handle_command(Command::TodoToggle { id }, remind_t + 400);
        assert!(!engine.todos()[0].done);
    }

    #[test]
    fn reminder_milestones_are_spaced() {
        let now = 1_000_000_000_000u64;
        let due = now + 3 * 3_600_000;
        let todo = Todo {
            id: "t".into(),
            text: "x".into(),
            done: false,
            created_at: now,
            due_at: Some(due),
            completed_at: None,
            last_reminded_at: None,
        };
        // 3h before due: the 4h milestone is before creation, so no reminder yet.
        assert_eq!(latest_reminder_at(&todo, due, now), None);
        // At due - 1h + tiny: the -1h milestone is latest.
        assert_eq!(
            latest_reminder_at(&todo, due, due - 3_600_000 + 1),
            Some(due - 3_600_000)
        );
        // 10 minutes after due: latest is due + 0 (or the 10m mark? 30m grid → due itself).
        assert_eq!(latest_reminder_at(&todo, due, due + 10 * 60_000), Some(due));
        // 1h after due: due + 2 * 30m.
        assert_eq!(
            latest_reminder_at(&todo, due, due + 3_600_000),
            Some(due + 3_600_000)
        );
        // 2 days after due: 6h grid after first day.
        let t = due + 2 * 86_400_000;
        let got = latest_reminder_at(&todo, due, t).unwrap();
        assert!(got <= t && t - got < 6 * 3_600_000);
        // After 7 days: no more reminders.
        assert_eq!(
            latest_reminder_at(&todo, due, due + 7 * 86_400_000 + 1),
            None
        );
    }

    #[test]
    fn notes_crud_links_and_orders() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        engine.take_outgoing();
        engine.handle_command(
            Command::TodoAdd {
                text: "ship".into(),
                due_at: None,
            },
            t,
        );
        let todo_id = engine.todos()[0].id.clone();
        engine.handle_command(
            Command::NoteCreate {
                title: Some("Plan".into()),
                body: Some("step 1".into()),
                category: Some("work".into()),
                todo_id: Some(todo_id.clone()),
            },
            t + 1,
        );
        engine.handle_command(
            Command::NoteCreate {
                title: Some("Other".into()),
                body: None,
                category: None,
                todo_id: None,
            },
            t + 2,
        );
        assert_eq!(engine.notes().len(), 2);
        let plan_id = engine
            .notes()
            .iter()
            .find(|n| n.title == "Plan")
            .unwrap()
            .id
            .clone();
        assert_eq!(
            engine.notes()[0].title,
            "Other",
            "most recently updated unpinned first"
        );
        // Pin the plan.
        engine.handle_command(
            Command::NoteUpdate {
                id: plan_id.clone(),
                title: None,
                body: Some("step 1\nstep 2".into()),
                category: None,
                todo_id: None,
                clear_todo: None,
                pinned: Some(true),
                archived: None,
            },
            t + 50,
        );
        assert_eq!(engine.notes()[0].title, "Plan");
        assert_eq!(engine.notes()[0].body, "step 1\nstep 2");
        assert_eq!(engine.notes()[0].todo_id.as_deref(), Some(todo_id.as_str()));
        // Clear link and archive.
        engine.handle_command(
            Command::NoteUpdate {
                id: plan_id.clone(),
                title: Some("".into()),
                body: None,
                category: None,
                todo_id: None,
                clear_todo: Some(true),
                pinned: None,
                archived: Some(true),
            },
            t + 60,
        );
        let n = engine.notes().iter().find(|n| n.id == plan_id).unwrap();
        assert!(n.todo_id.is_none());
        assert!(n.archived);
        // Delete.
        engine.handle_command(Command::NoteDelete { id: plan_id }, t + 70);
        assert_eq!(engine.notes().len(), 1);
    }

    #[test]
    fn chat_falls_back_locally_and_uses_ai_when_enabled() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        engine.take_outgoing();
        // AI chat is on by default: sending emits AiRequest.
        engine.handle_command(
            Command::ChatSend {
                text: "hello".into(),
            },
            t,
        );
        engine.tick(t);
        let out = engine.take_outgoing();
        let req = out.iter().find_map(|m| match m {
            Outgoing::AiRequest {
                id, kind, prompt, ..
            } => Some((*id, kind.clone(), prompt.clone())),
            _ => None,
        });
        let (req_id, kind, prompt) = req.expect("AI request");
        assert_eq!(kind, "chat");
        assert_eq!(prompt, "hello");
        assert!(engine.snapshot().chat.pending);
        // Answer from AI.
        engine.handle_command(
            Command::AiResult {
                id: req_id,
                ok: true,
                text: Some("Hi there!".into()),
                error: None,
            },
            t + 500,
        );
        engine.tick(t + 500);
        let snap = engine.snapshot();
        assert!(!snap.chat.pending);
        assert_eq!(snap.chat.messages.len(), 2);
        assert_eq!(snap.chat.messages[1].role, Role::Assistant);
        assert_eq!(snap.chat.messages[1].text, "Hi there!");
        assert_eq!(snap.pets[0].bubble.as_ref().unwrap().text, "Hi there!");
        // Failure falls back to a local reply and surfaces the error.
        engine.handle_command(
            Command::ChatSend {
                text: "hi again".into(),
            },
            t + 1000,
        );
        engine.take_outgoing();
        let req_id = engine.next_ai_id;
        engine.handle_command(
            Command::AiResult {
                id: req_id,
                ok: false,
                text: None,
                error: Some("offline".into()),
            },
            t + 1500,
        );
        engine.tick(t + 1500);
        let snap = engine.snapshot();
        assert_eq!(snap.chat.error.as_deref(), Some("offline"));
        assert_eq!(
            snap.chat.messages.last().unwrap().source.as_deref(),
            Some("local")
        );
        // With AI off, replies are immediate and no request is emitted.
        let mut config = engine.config().clone();
        config.ai_chat = false;
        engine.handle_command(Command::SetConfig { config }, t + 2000);
        engine.tick(t + 2000);
        engine.take_outgoing();
        engine.handle_command(
            Command::ChatSend {
                text: "thank you".into(),
            },
            t + 2100,
        );
        let out = engine.take_outgoing();
        assert!(!out.iter().any(|m| matches!(m, Outgoing::AiRequest { .. })));
        let last = engine.messages().last().unwrap();
        assert_eq!(last.role, Role::Assistant);
        assert_eq!(last.source.as_deref(), Some("local"));
    }

    #[test]
    fn config_changes_resize_and_add_companions() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        engine.take_outgoing();
        let mut cfg = engine.config().clone();
        cfg.size = 240.0;
        cfg.companions = 2;
        cfg.corner = Corner::BottomLeft;
        cfg.margin_x = 30.0;
        cfg.margin_y = 40.0;
        engine.handle_command(Command::SetConfig { config: cfg }, t);
        engine.tick(t);
        let snap = engine.snapshot();
        assert_eq!(snap.pets.len(), 3);
        assert_eq!(snap.pets[0].w, 240.0);
        assert_eq!(snap.pets[0].x, 30.0);
        assert_eq!(snap.pets[0].y, 900.0 - snap.pets[0].h - 40.0);
        assert_eq!(snap.pets[1].id, "buddy-2");
        assert_eq!(snap.pets[2].id, "buddy-3");
        assert!(snap.pets[1].name.contains('2'));
        // Back to one companion.
        let mut cfg = snap.config.clone();
        cfg.companions = 1;
        engine.handle_command(Command::SetConfig { config: cfg }, t + 10);
        assert_eq!(engine.pet_count(), 2);
    }

    #[test]
    fn invisible_pet_emits_no_views_and_keeps_work() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        engine.take_outgoing();
        let mut cfg = engine.config().clone();
        cfg.visible = false;
        engine.handle_command(
            Command::SetConfig {
                config: cfg.clone(),
            },
            t,
        );
        engine.tick(t);
        let snap = engine.snapshot();
        assert!(snap.pets.is_empty());
        assert!(engine.next_deadline().is_none());
        // Work updates are accepted while hidden.
        engine.handle_command(
            Command::Work {
                status: "working".into(),
                detail: Some("bash".into()),
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t + 100,
        );
        // Show again: the work loop appears instead of a greeting.
        cfg.visible = true;
        engine.handle_command(Command::SetConfig { config: cfg }, t + 200);
        engine.tick(t + 200);
        let snap = engine.snapshot();
        assert_eq!(snap.pets.len(), 1);
        assert_eq!(snap.pets[0].behavior, "working");
        assert_eq!(snap.pets[0].anim, "work_working");
    }

    #[test]
    fn throw_power_affects_distance() {
        let now = 1_700_000_000_000;
        let throw_and_measure = |power: f64| -> f64 {
            let mut e = test_engine();
            hello(&mut e, now);
            let t = now + 20_000;
            e.tick(t);
            e.take_outgoing();
            let mut cfg = e.config().clone();
            cfg.allow_throw = true;
            cfg.throw_power = power;
            cfg.corner = Corner::TopLeft;
            cfg.margin_x = 400.0;
            cfg.margin_y = 300.0;
            e.handle_command(Command::SetConfig { config: cfg }, t);
            e.tick(t);
            e.take_outgoing();
            let start = t + 20;
            e.handle_command(
                Command::Pointer {
                    pet_id: Some("main".into()),
                    event: PointerCommand::DragDown { dx: 0.0, dy: 0.0 },
                },
                start,
            );
            e.tick(start);
            e.take_outgoing();
            for step in 1..=5 {
                let tt = start + step * 30;
                e.handle_command(
                    Command::Pointer {
                        pet_id: Some("main".into()),
                        event: PointerCommand::DragMove {
                            dx: 40.0 * step as f64,
                            dy: 0.0,
                        },
                    },
                    tt,
                );
                e.tick(tt);
                e.take_outgoing();
            }
            let up = start + 160;
            e.handle_command(
                Command::Pointer {
                    pet_id: Some("main".into()),
                    event: PointerCommand::DragUp {
                        dx: 200.0,
                        dy: 0.0,
                        cancelled: None,
                        snap: None,
                        vx: None,
                        vy: None,
                    },
                },
                up,
            );
            e.tick(up);
            e.take_outgoing();
            // Measure 450 ms into the flight, before either throw reaches the right wall.
            for step in 1..=13 {
                e.tick(up + step * 33);
                e.take_outgoing();
            }
            e.snapshot().pets[0].x
        };
        let low = throw_and_measure(0.4);
        let high = throw_and_measure(2.0);
        assert!(
            high > low + 60.0,
            "stronger throw should travel farther: low={low} high={high}"
        );
    }

    #[test]
    fn ai_whisper_requests_model_and_plays_the_reply() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();
        let mut cfg = engine.config().clone();
        cfg.ai_whisper = true;
        cfg.whisper_enabled = true;
        cfg.whisper_interval_min = 1;
        cfg.random_actions = false;
        cfg.auto_roam = false;
        engine.handle_command(Command::SetConfig { config: cfg }, t);
        engine.tick(t);
        let _ = engine.take_outgoing();
        let due = t + 60_000 + 50;
        engine.tick(due);
        let out = engine.take_outgoing();
        let (id, kind) = out
            .iter()
            .find_map(|m| match m {
                Outgoing::AiRequest {
                    id,
                    kind,
                    prompt,
                    system,
                    ..
                } => {
                    assert!(!prompt.is_empty());
                    assert!(system.to_lowercase().contains("whisper") || system.contains("line"));
                    Some((*id, kind.clone()))
                }
                _ => None,
            })
            .expect("an AI whisper request");
        assert_eq!(kind, "whisper");
        engine.handle_command(
            Command::AiResult {
                id,
                ok: true,
                text: Some("Snack time!".into()),
                error: None,
            },
            due + 500,
        );
        engine.tick(due + 500);
        let snap = engine.snapshot();
        assert!(snap.pets[0].anim.starts_with("whisper_"));
        let bubble = snap.pets[0].bubble.as_ref().expect("AI whisper bubble");
        assert_eq!(bubble.text, "Snack time!");
        assert_eq!(bubble.kind, "thought");
    }

    #[test]
    fn turning_work_sync_off_returns_working_pet_to_idle() {
        let mut engine = test_engine();
        let now = 1_700_000_000_000;
        hello(&mut engine, now);
        let t = now + 20_000;
        engine.tick(t);
        let _ = engine.take_outgoing();
        engine.handle_command(
            Command::Work {
                status: "working".into(),
                detail: Some("bash".into()),
                reasoning: None,
                command: None,
                question: None,
                session_id: None,
                title: None,
            },
            t,
        );
        engine.tick(t);
        assert_eq!(engine.snapshot().pets[0].behavior, "working");
        let mut cfg = engine.config().clone();
        cfg.work_sync = false;
        engine.handle_command(Command::SetConfig { config: cfg }, t + 100);
        engine.tick(t + 100);
        let snap = engine.snapshot();
        assert_eq!(engine.work_status(), WorkStatus::Idle);
        assert_eq!(snap.pets[0].behavior, "idle");
    }

    #[test]
    fn open_persists_config_todos_notes_and_chat_memory() {
        let dir = std::env::temp_dir().join(format!(
            "dspet-engine-persist-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let now = unix_ms();
        let mut engine = Engine::open(Catalog::embedded().clone(), Store::new(&dir), None, 11);
        engine.handle_command(
            Command::Hello {
                now: Some(now),
                locale: Some("en".into()),
                hour: Some(10),
                tz_offset_min: Some(0),
                window: Some(WindowSize {
                    width: 1200.0,
                    height: 800.0,
                    scale: Some(1.0),
                }),
                reduced_motion: Some(false),
                platform: None,
                options: None,
            },
            now,
        );
        engine.tick(now);
        let t = now + 1000;
        let mut cfg = engine.config().clone();
        cfg.name = "Mochi".into();
        cfg.companions = 1;
        cfg.corner = Corner::BottomRight;
        cfg.ai_chat = false;
        cfg.margin_x = 40.0;
        cfg.margin_y = 60.0;
        engine.handle_command(Command::SetConfig { config: cfg }, t);
        engine.handle_command(
            Command::TodoAdd {
                text: "persist me".into(),
                due_at: Some(t + 3_600_000),
            },
            t + 1,
        );
        engine.handle_command(
            Command::NoteCreate {
                title: Some("Journal".into()),
                body: Some("hello".into()),
                category: Some("life".into()),
                todo_id: None,
            },
            t + 2,
        );
        engine.handle_command(
            Command::ChatSend {
                text: "thank you".into(),
            },
            t + 3,
        );
        engine.tick(t + 4);
        drop(engine);

        let reopened = Engine::open(Catalog::embedded().clone(), Store::new(&dir), None, 12);
        let snap = reopened.snapshot();
        assert_eq!(snap.config.name, "Mochi");
        assert_eq!(snap.config.companions, 1);
        assert_eq!(snap.config.corner, Corner::BottomRight);
        assert_eq!(snap.pets.len(), 2);
        assert_eq!(snap.todos.len(), 1);
        assert_eq!(snap.todos[0].text, "persist me");
        assert_eq!(snap.notes.len(), 1);
        assert_eq!(snap.notes[0].title, "Journal");
        assert_eq!(snap.chat.messages.len(), 2);
        assert_eq!(snap.chat.messages[1].source.as_deref(), Some("local"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
