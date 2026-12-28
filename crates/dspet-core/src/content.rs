//! Built-in localized voice of the whale-maid pet: persona prompts, bubble
//! lines, status copy, and the offline chat fallback.

use crate::catalog::CategoryDef;
use crate::config::Config;
use crate::rng::Rng;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    En,
    ZhHant,
    ZhHans,
}

impl Lang {
    /// Resolve the active language from the config override and the host locale.
    pub fn resolve(config_language: &str, host_locale: &str) -> Lang {
        match config_language {
            "en" => Lang::En,
            "zh-Hant" => Lang::ZhHant,
            "zh-Hans" => Lang::ZhHans,
            _ => {
                let l = host_locale.to_ascii_lowercase();
                if l.contains("hant")
                    || l.contains("-tw")
                    || l.contains("-hk")
                    || l.contains("-mo")
                    || l == "zht"
                {
                    Lang::ZhHant
                } else if l.starts_with("zh") {
                    Lang::ZhHans
                } else {
                    Lang::En
                }
            }
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Lang::En => "en",
            Lang::ZhHant => "zh-Hant",
            Lang::ZhHans => "zh-Hans",
        }
    }
}

fn pick<'a>(lang: Lang, lines: &'a [&'a str]) -> &'a str {
    match lang {
        Lang::En => lines[0],
        Lang::ZhHant => lines[1],
        Lang::ZhHans => lines[2],
    }
}

pub fn default_persona(lang: Lang) -> &'static str {
    match lang {
        Lang::En => {
            "You are Jing (小鯨), a tiny chibi whale-maid who lives on your owner's OpenCode window. You are gentle, playful, a little fussy, and you love snacks and writing code. Speak briefly and naturally, like a real desktop pet; never mention being an AI or explain yourself."
        }
        Lang::ZhHant => {
            "你是主人 OpenCode 視窗裡的 Q 版鯨魚娘「小鯨」，溫柔、俏皮、有點小任性，喜歡零食也喜歡陪主人寫程式。說話簡短自然，像真的桌寵一樣，不要提到自己是 AI，也不要解釋自己。"
        }
        Lang::ZhHans => {
            "你是主人 OpenCode 窗口里的 Q 版鲸鱼娘「小鲸」，温柔、俏皮、有点小任性，喜欢零食也喜欢陪主人写代码。说话简短自然，像真的桌宠一样，不要提到自己是 AI，也不要解释自己。"
        }
    }
}

pub fn persona(lang: Lang, cfg: &Config) -> String {
    let custom = cfg.persona.trim();
    if custom.is_empty() {
        default_persona(lang)
            .replace("小鯨", &cfg.name)
            .replace("小鲸", &cfg.name)
            .replace("Jing", &cfg.name)
    } else {
        custom.replace("{name}", &cfg.name)
    }
}

/// System prompt for the AI chat / AI whisper requests sent through the host.
#[allow(clippy::too_many_arguments)]
pub fn system_prompt(
    lang: Lang,
    cfg: &Config,
    hour: u32,
    work_label: Option<&str>,
    session_title: Option<&str>,
    whisper: bool,
) -> String {
    let mut out = String::new();
    out.push_str(&persona(lang, cfg));
    out.push_str("\n\n");
    let time_of_day = match hour {
        0..=4 => pick(lang, &["late night", "深夜", "深夜"]),
        5..=8 => pick(lang, &["early morning", "清晨", "清晨"]),
        9..=11 => pick(lang, &["morning", "上午", "上午"]),
        12..=13 => pick(lang, &["noon", "中午", "中午"]),
        14..=17 => pick(lang, &["afternoon", "下午", "下午"]),
        18..=21 => pick(lang, &["evening", "晚上", "晚上"]),
        _ => pick(lang, &["late night", "深夜", "深夜"]),
    };
    match lang {
        Lang::En => {
            out.push_str(&format!(
                "Context: your name is {}. It is {} (local hour {}). ",
                cfg.name, time_of_day, hour
            ));
            if let Some(label) = work_label {
                out.push_str(&format!("OpenCode is currently: {label}. "));
            }
            if let Some(title) = session_title.filter(|s| !s.is_empty()) {
                out.push_str(&format!("Active session: \"{title}\". "));
            }
            if whisper {
                out.push_str("Say one short, in-character line on your own — a passing thought, a little check-in, or a reaction to what is happening. No quotes, no narration, no emoji spam, at most 12 words.");
            } else {
                out.push_str("Reply in character, in the user's language, in one or two short sentences (at most 35 words). Be warm and a little playful. Do not use markdown headings or lists.");
            }
        }
        Lang::ZhHant => {
            out.push_str(&format!(
                "當下背景：你的名字是「{}」，現在是{}（當地時間 {} 點）。",
                cfg.name, time_of_day, hour
            ));
            if let Some(label) = work_label {
                out.push_str(&format!("OpenCode 目前狀態：{label}。"));
            }
            if let Some(title) = session_title.filter(|s| !s.is_empty()) {
                out.push_str(&format!("目前工作階段：「{title}」。"));
            }
            if whisper {
                out.push_str("請以角色身分自己碎碎念一句：可以是當下的念頭、關心主人，或對正在發生的事的反應。只輸出那一句話，不要引號、不要旁白，20 字以內。");
            } else {
                out.push_str("請用使用者使用的語言、以角色身分回覆，一到兩句簡短自然的話（40 字以內），溫柔又帶點俏皮，不要用標題或清單。");
            }
        }
        Lang::ZhHans => {
            out.push_str(&format!(
                "当下背景：你的名字是“{}”，现在是{}（本地时间 {} 点）。",
                cfg.name, time_of_day, hour
            ));
            if let Some(label) = work_label {
                out.push_str(&format!("OpenCode 当前状态：{label}。"));
            }
            if let Some(title) = session_title.filter(|s| !s.is_empty()) {
                out.push_str(&format!("当前会话：“{title}”。"));
            }
            if whisper {
                out.push_str("请以角色身份自己碎碎念一句：可以是当下的念头、关心主人，或对正在发生的事的反应。只输出那一句话，不要引号、不要旁白，20 字以内。");
            } else {
                out.push_str("请用用户使用的语言、以角色身份回复，一到两句简短自然的话（40 字以内），温柔又带点俏皮，不要用标题或列表。");
            }
        }
    }
    out
}

const CLICK_LINES: &[&[&str]] = &[
    &[
        "Ehehe, that tickles!",
        "I'm here, I'm here!",
        "Did you need me?",
        "Boop! Right back at you.",
        "Don't poke the maid too much~",
        "I'm working hard, promise!",
        "Hmm? Another cookie?",
        "My tail is not a handle!",
        "Wheee!",
        "You look like you could use a break.",
    ],
    &[
        "嘿嘿，好癢喔～",
        "我在這裡、我在這裡！",
        "主人找我嗎？",
        "戳回來了！",
        "不要一直戳女僕啦～",
        "人家有在認真工作喔！",
        "嗯？又有小零食嗎？",
        "尾巴不可以抓啦！",
        "耶～",
        "主人要不要休息一下？",
    ],
    &[
        "嘿嘿，好痒哦～",
        "我在这里、我在这里！",
        "主人找我吗？",
        "戳回来了！",
        "不要一直戳女仆啦～",
        "人家有在认真工作哦！",
        "嗯？又有小零食吗？",
        "尾巴不可以抓啦！",
        "耶～",
        "主人要不要休息一下？",
    ],
];

pub fn click_line(lang: Lang, rng: &mut Rng) -> String {
    let set = match lang {
        Lang::En => 0,
        Lang::ZhHant => 1,
        Lang::ZhHans => 2,
    };
    let lines = CLICK_LINES[set];
    lines[rng.below(lines.len())].to_owned()
}

const WHISPER_GENERAL: &[&str] = &[
    "The cursor is blinking... are we writing code?",
    "I wonder what's for dinner.",
    "Don't forget to drink some water.",
    "Just keeping an eye on things~",
    "This chair looks comfortable. Can I have one?",
    "I'm not sleeping, I'm resting my eyes.",
    "Typing, typing... you've got this!",
    "Maybe we should save the file soon?",
];
const WHISPER_GENERAL_ZH_HANT: &[&str] = &[
    "游標一直閃…是在寫程式嗎？",
    "晚餐要吃什麼好呢…",
    "主人記得喝口水喔。",
    "人家在旁邊幫忙看著呢～",
    "這張椅子看起來好舒服，可以分我坐嗎？",
    "我沒有在睡覺，只是在閉目養神。",
    "敲鍵盤、敲鍵盤…主人加油！",
    "是不是差不多該存檔了呀？",
];
const WHISPER_GENERAL_ZH_HANS: &[&str] = &[
    "光标一直闪…是在写代码吗？",
    "晚饭要吃什么好呢…",
    "主人记得喝口水哦。",
    "人家在旁边帮忙看着呢～",
    "这张椅子看起来好舒服，可以分我坐吗？",
    "我没有在睡觉，只是在闭目养神。",
    "敲键盘、敲键盘…主人加油！",
    "是不是差不多该保存了呀？",
];
const WHISPER_NIGHT: &[&str] = &[
    "It's late... maybe finish this one and get some sleep?",
    "Yawn... the moon is pretty tonight.",
    "Don't stay up too late, okay?",
];
const WHISPER_NIGHT_ZH_HANT: &[&str] = &[
    "好晚了…做完這個就去睡覺好不好？",
    "哈啊…今天的月亮好漂亮。",
    "不要熬太晚喔，主人。",
];
const WHISPER_NIGHT_ZH_HANS: &[&str] = &[
    "好晚了…做完这个就去睡觉好不好？",
    "哈啊…今天的月亮好漂亮。",
    "不要熬太晚哦，主人。",
];
const WHISPER_MORNING: &[&str] = &[
    "Good morning! Fresh day, fresh bugs to fix~",
    "Did you have breakfast? I had a virtual fish.",
    "Stretch with me! Ready for today?",
];
const WHISPER_MORNING_ZH_HANT: &[&str] = &[
    "早安！新的一天，新的 bug 要修～",
    "吃早餐了嗎？人家吃了一條虛擬小魚。",
    "一起伸個懶腰！今天也加油。",
];
const WHISPER_MORNING_ZH_HANS: &[&str] = &[
    "早安！新的一天，新的 bug 要修～",
    "吃早餐了吗？人家吃了一条虚拟小鱼。",
    "一起伸个懒腰！今天也加油。",
];
const WHISPER_WORKING: &[&str] = &[
    "Ooh, busy busy. I'll cheer quietly.",
    "Take it one step at a time, master.",
    "You're doing great. I'm watching!",
];
const WHISPER_WORKING_ZH_HANT: &[&str] = &[
    "哇，好忙好忙。人家在旁邊安靜幫你加油。",
    "一步一步來，主人最厲害了。",
    "主人認真的樣子真好看，我在看喔！",
];
const WHISPER_WORKING_ZH_HANS: &[&str] = &[
    "哇，好忙好忙。人家在旁边安静给你加油。",
    "一步一步来，主人最厉害了。",
    "主人认真的样子真好看，我在看哦！",
];

pub fn whisper_line(lang: Lang, hour: u32, working: bool, rng: &mut Rng) -> String {
    let mut pool: Vec<&str> = Vec::new();
    let add = |pool: &mut Vec<&str>, lines: &'static [&'static str]| pool.extend_from_slice(lines);
    match lang {
        Lang::En => {
            add(&mut pool, WHISPER_GENERAL);
            if hour < 5 {
                add(&mut pool, WHISPER_NIGHT);
            }
            if (5..=10).contains(&hour) {
                add(&mut pool, WHISPER_MORNING);
            }
            if working {
                add(&mut pool, WHISPER_WORKING);
            }
        }
        Lang::ZhHant => {
            add(&mut pool, WHISPER_GENERAL_ZH_HANT);
            if hour < 5 {
                add(&mut pool, WHISPER_NIGHT_ZH_HANT);
            }
            if (5..=10).contains(&hour) {
                add(&mut pool, WHISPER_MORNING_ZH_HANT);
            }
            if working {
                add(&mut pool, WHISPER_WORKING_ZH_HANT);
            }
        }
        Lang::ZhHans => {
            add(&mut pool, WHISPER_GENERAL_ZH_HANS);
            if hour < 5 {
                add(&mut pool, WHISPER_NIGHT_ZH_HANS);
            }
            if (5..=10).contains(&hour) {
                add(&mut pool, WHISPER_MORNING_ZH_HANS);
            }
            if working {
                add(&mut pool, WHISPER_WORKING_ZH_HANS);
            }
        }
    }
    pool[rng.below(pool.len())].to_owned()
}

const SLEEP_START: &[&str] = &["So sleepy... good night.", "I'll rest my eyes for a bit."];
const SLEEP_START_ZH_HANT: &[&str] = &["好睏喔…我先睡一下下。", "那人家去睡覺啦，晚安。"];
const SLEEP_START_ZH_HANS: &[&str] = &["好困哦…我先睡一下下。", "那人家去睡觉啦，晚安。"];
const SLEEP_WAKE: &[&str] = &[
    "Mm... I'm awake! Did I miss anything?",
    "Good morning... or whatever time it is!",
];
const SLEEP_WAKE_ZH_HANT: &[&str] = &["唔…人家醒了。", "睡飽啦，主人！"];
const SLEEP_WAKE_ZH_HANS: &[&str] = &["唔…人家醒了。", "睡饱啦，主人！"];
const SLEEP_REFUSE: &[&str] = &[
    "Zzz... I'm sleeping, don't bother me...",
    "Mmm... five more minutes...",
    "Hmph... I can't hear you...",
];
const SLEEP_REFUSE_ZH_HANT: &[&str] = &[
    "我在睡覺，別吵我……",
    "唔……讓我再睡一會兒。",
    "呼……呼……（裝作沒聽見）",
];
const SLEEP_REFUSE_ZH_HANS: &[&str] = &[
    "我在睡觉，别吵我……",
    "唔……让我再睡一会儿。",
    "呼……呼……（装作没听见）",
];
const SLEEP_TALK: &[&str] = &[
    "Zzz... snacks...",
    "Mmm... one more line of code...",
    "Fish... hehe...",
    "Zzz... don't touch my tail...",
];
const SLEEP_TALK_ZH_HANT: &[&str] = &[
    "呼…小零食…",
    "嗯…再寫一行就好…",
    "小魚乾…嘿嘿…",
    "呼…尾巴不能摸啦…",
];
const SLEEP_TALK_ZH_HANS: &[&str] = &[
    "呼…小零食…",
    "嗯…再写一行就好…",
    "小鱼干…嘿嘿…",
    "呼…尾巴不能摸啦…",
];

fn pick_from_lang(lang: Lang, en: &[&str], hant: &[&str], hans: &[&str], rng: &mut Rng) -> String {
    let lines = match lang {
        Lang::En => en,
        Lang::ZhHant => hant,
        Lang::ZhHans => hans,
    };
    lines[rng.below(lines.len())].to_owned()
}

pub fn sleep_start_line(lang: Lang, rng: &mut Rng) -> String {
    pick_from_lang(
        lang,
        SLEEP_START,
        SLEEP_START_ZH_HANT,
        SLEEP_START_ZH_HANS,
        rng,
    )
}

pub fn sleep_wake_line(lang: Lang, rng: &mut Rng) -> String {
    pick_from_lang(
        lang,
        SLEEP_WAKE,
        SLEEP_WAKE_ZH_HANT,
        SLEEP_WAKE_ZH_HANS,
        rng,
    )
}

pub fn sleep_refuse_line(lang: Lang, rng: &mut Rng) -> String {
    pick_from_lang(
        lang,
        SLEEP_REFUSE,
        SLEEP_REFUSE_ZH_HANT,
        SLEEP_REFUSE_ZH_HANS,
        rng,
    )
}

pub fn sleep_talk_line(lang: Lang, rng: &mut Rng) -> String {
    pick_from_lang(
        lang,
        SLEEP_TALK,
        SLEEP_TALK_ZH_HANT,
        SLEEP_TALK_ZH_HANS,
        rng,
    )
}

/// A short flavor line for occasional action bubbles. Returns `None` when the
/// clip is better left without commentary.
pub fn action_bubble(lang: Lang, category: &str, rng: &mut Rng) -> Option<String> {
    // Not every action gets a bubble; about a quarter of them do.
    if category == "text" {
        return Some(match lang {
            Lang::En => "Hmm... deep thoughts.".to_owned(),
            Lang::ZhHant => "嗯…讓我想想…".to_owned(),
            Lang::ZhHans => "嗯…让我想想…".to_owned(),
        });
    }
    if !rng.chance(0.35) {
        return None;
    }
    let lines = match (lang, category) {
        (Lang::En, "fidget") => &[
            "Just stretching a little.",
            "La la la~",
            "Doing a tiny chore.",
        ][..],
        (Lang::En, "play") => &["Playtime!", "Look what I can do!", "Hehe, this is fun."][..],
        (Lang::En, "food") => &[
            "Snack time!",
            "Mmm, delicious~",
            "Don't tell anyone I'm eating.",
        ][..],
        (Lang::En, "seasonal") => &[
            "Festival mood!",
            "Today feels special.",
            "I love this time of year.",
        ][..],
        (Lang::ZhHant, "fidget") => &["伸個懶腰～", "啦啦啦～", "做點小事。", "哼哼哼～"][..],
        (Lang::ZhHant, "play") => &["來玩一下！", "你看你看！", "嘿嘿，好好玩。", "休息時間！"][..],
        (Lang::ZhHant, "food") => &["開動啦！", "嗯～好好吃。", "偷偷吃一口就好。"][..],
        (Lang::ZhHant, "seasonal") => &["過節的氣氛呢～", "今天真特別。", "最喜歡這種日子了。"][..],
        (Lang::ZhHans, "fidget") => &["伸个懒腰～", "啦啦啦～", "做点小事。", "哼哼哼～"][..],
        (Lang::ZhHans, "play") => &["来玩一下！", "你看你看！", "嘿嘿，好好玩。", "休息时间！"][..],
        (Lang::ZhHans, "food") => &["开动啦！", "嗯～好好吃。", "偷偷吃一口就好。"][..],
        (Lang::ZhHans, "seasonal") => &["过节的气氛呢～", "今天真特别。", "最喜欢这种日子了。"][..],
        _ => return None,
    };
    Some(lines[rng.below(lines.len())].to_owned())
}

/// Status copy for work bubbles. `detail` is a short tool/command label.
pub fn greeting_line(lang: Lang, rng: &mut Rng) -> String {
    pick_from_lang(
        lang,
        &[
            "Hi master! Jing is here~",
            "Hello! Need a little company while you work?",
        ],
        &["主人好呀～小鯨來了！", "哈囉主人！人家來陪你工作了～"],
        &["主人好呀～小鲸来了！", "哈啰主人！人家来陪你工作了～"],
        rng,
    )
}

pub fn waiting_bubble(lang: Lang, question: Option<&str>) -> String {
    let question = question.map(str::trim).filter(|q| !q.is_empty());
    match question {
        Some(q) => match lang {
            Lang::En => format!("Please decide soon: {q}"),
            Lang::ZhHant => format!("主人請盡快決定：{q}"),
            Lang::ZhHans => format!("主人请尽快决定：{q}"),
        },
        None => work_bubble(lang, "waiting", None),
    }
}

pub fn work_bubble(lang: Lang, status: &str, detail: Option<&str>) -> String {
    let detail = detail.map(str::trim).filter(|d| !d.is_empty());
    match (lang, status) {
        (Lang::En, "thinking") => "Thinking about it…".to_owned(),
        (Lang::En, "working") => match detail {
            Some(d) => format!("Working on {d}…"),
            None => "Busy working…".to_owned(),
        },
        (Lang::En, "organizing") => "Tidying up the results…".to_owned(),
        (Lang::En, "waiting") => "Please decide soon — waiting for your answer!".to_owned(),
        (Lang::En, "success") => "All done! Nice work.".to_owned(),
        (Lang::En, "error") => "Something went wrong…".to_owned(),
        (Lang::ZhHant, "thinking") => "讓我想想…".to_owned(),
        (Lang::ZhHant, "working") => match detail {
            Some(d) => format!("正在忙著 {d}…"),
            None => "努力工作中…".to_owned(),
        },
        (Lang::ZhHant, "organizing") => "整理一下成果…".to_owned(),
        (Lang::ZhHant, "waiting") => "主人請盡快決定，人家在等你的答覆！".to_owned(),
        (Lang::ZhHant, "success") => "完成啦！主人好棒。".to_owned(),
        (Lang::ZhHant, "error") => "嗚…好像出錯了。".to_owned(),
        (Lang::ZhHans, "thinking") => "让我想想…".to_owned(),
        (Lang::ZhHans, "working") => match detail {
            Some(d) => format!("正在忙着 {d}…"),
            None => "努力工作中…".to_owned(),
        },
        (Lang::ZhHans, "organizing") => "整理一下成果…".to_owned(),
        (Lang::ZhHans, "waiting") => "主人请尽快决定，人家在等你的答复！".to_owned(),
        (Lang::ZhHans, "success") => "完成啦！主人好棒。".to_owned(),
        (Lang::ZhHans, "error") => "呜…好像出错了。".to_owned(),
        _ => String::new(),
    }
}

pub fn todo_reminder(lang: Lang, text: &str, overdue: bool) -> String {
    let text = truncate_chars(text, 48);
    match (lang, overdue) {
        (Lang::En, false) => format!("Remember: {text}"),
        (Lang::En, true) => format!("Overdue: {text}"),
        (Lang::ZhHant, false) => format!("別忘了：{text}"),
        (Lang::ZhHant, true) => format!("已經過期啦：{text}"),
        (Lang::ZhHans, false) => format!("别忘了：{text}"),
        (Lang::ZhHans, true) => format!("已经过期啦：{text}"),
    }
}

pub fn todo_done_line(lang: Lang) -> &'static str {
    pick(
        lang,
        &["To-do checked off!", "完成一項待辦！", "完成一项待办！"],
    )
}

pub fn no_ai_line(lang: Lang, rng: &mut Rng) -> String {
    let lines = match lang {
        Lang::En => &[
            "My brain is offline right now, but I'm still here with you!",
            "Hmm, I can't reach the model — but I didn't want to leave you hanging.",
            "No AI connection at the moment; want to just chat with me anyway?",
        ][..],
        Lang::ZhHant => &[
            "人家的 AI 腦袋暫時連不上，但還是可以陪你說說話！",
            "唔…現在連不到模型，不過我有乖乖待著喔。",
            "腦袋轉不動了…主人先跟我隨便聊聊嘛。",
        ][..],
        Lang::ZhHans => &[
            "人家的 AI 脑袋暂时连不上，但还是可以陪你说说话！",
            "唔…现在连不到模型，不过我有乖乖待着哦。",
            "脑袋转不动了…主人先跟我随便聊聊嘛。",
        ][..],
    };
    lines[rng.below(lines.len())].to_owned()
}

/// Offline fallback reply when AI chat is disabled or unavailable.
pub fn local_chat_reply(lang: Lang, user: &str, hour: u32, rng: &mut Rng) -> String {
    let lower = user.to_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| lower.contains(n));
    let greeting = has(&[
        "hello", "hi", "hey", "你好", "哈囉", "哈罗", "早安", "午安", "晚安", "嗨", "在嗎", "在吗",
    ]);
    let food = has(&[
        "eat", "food", "hungry", "snack", "吃", "餓", "饿", "零食", "晚餐", "午餐", "早餐",
    ]);
    let tired = has(&[
        "tired", "sleepy", "sleep", "night", "累", "睡", "晚安", "熬夜", "休息",
    ]);
    let thanks = has(&["thank", "thx", "謝謝", "谢谢", "感謝", "感谢"]);
    let who = has(&[
        "who are you",
        "your name",
        "你是誰",
        "你是谁",
        "你叫什麼",
        "你叫什么",
        "名字",
    ]);
    let love = has(&[
        "love you",
        "like you",
        "喜歡你",
        "喜欢你",
        "愛你",
        "爱你",
        "可愛",
        "可爱",
        "乖",
    ]);
    let sad = has(&[
        "sad", "bad", "error", "bug", "fail", "難過", "难过", "失敗", "失败", "壞掉", "坏掉", "煩",
        "烦",
    ]);
    let code = has(&[
        "code", "bug", "程式", "程序", "代碼", "代码", "寫", "写", "工作", "project", "專案",
        "项目",
    ]);

    if greeting {
        return match lang {
            Lang::En => {
                if hour < 5 {
                    "Hello! You're up late — I'm right here with you.".to_owned()
                } else {
                    "Hello, master! What are we up to today?".to_owned()
                }
            }
            Lang::ZhHant => {
                if hour < 5 {
                    "你好呀～這麼晚還沒睡？人家陪你。".to_owned()
                } else {
                    "主人好呀！今天要做什麼呢？".to_owned()
                }
            }
            Lang::ZhHans => {
                if hour < 5 {
                    "你好呀～这么晚还没睡？人家陪你。".to_owned()
                } else {
                    "主人好呀！今天要做什么呢？".to_owned()
                }
            }
        };
    }
    if who {
        return match lang {
            Lang::En => {
                "I'm Jing, the little whale-maid who lives in your OpenCode window!".to_owned()
            }
            Lang::ZhHant => "我是小鯨，住在主人 OpenCode 視窗裡的鯨魚娘呀！".to_owned(),
            Lang::ZhHans => "我是小鲸，住在主人 OpenCode 窗口里的鲸鱼娘呀！".to_owned(),
        };
    }
    if thanks {
        return pick(lang, &["You're welcome! Anytime.", "不客氣～", "不客气～"]).to_owned();
    }
    if love {
        return pick(
            lang,
            &[
                "Ehehe, I like you too, master!",
                "嘿嘿，人家也最喜歡主人了！",
                "嘿嘿，人家也最喜欢主人了！",
            ],
        )
        .to_owned();
    }
    if food {
        return pick(
            lang,
            &[
                "Food! Now you're speaking my language. What are we having?",
                "說到吃的！主人想吃什麼？人家什麼都想吃一口。",
                "说到吃的！主人想吃什么？人家什么都想吃一口。",
            ],
        )
        .to_owned();
    }
    if tired {
        return pick(
            lang,
            &[
                "Then let's rest a little. I'll keep watch for you.",
                "那我們休息一下下，人家幫主人看著。",
                "那我们休息一下下，人家帮主人看着。",
            ],
        )
        .to_owned();
    }
    if sad {
        return pick(
            lang,
            &[
                "Aww, don't be discouraged. We can fix this together!",
                "嗚…別難過，人家陪主人一起想辦法！",
                "呜…别难过，人家陪主人一起想办法！",
            ],
        )
        .to_owned();
    }
    if code {
        return pick(
            lang,
            &[
                "Let's take it one line at a time. You've got this!",
                "一行一行慢慢來，主人一定可以的！",
                "一行一行慢慢来，主人一定可以的！",
            ],
        )
        .to_owned();
    }
    let lines = match lang {
        Lang::En => &[
            "Mm-hm, I'm listening. Tell me more?",
            "I see, I see. What do you want to do next?",
            "Hehe, I'm right here with you.",
            "That sounds interesting! Go on.",
        ][..],
        Lang::ZhHant => &[
            "嗯嗯，人家在聽喔，然後呢？",
            "原來如此～主人接下來想怎麼做？",
            "嘿嘿，人家會一直陪著主人。",
            "聽起來好有趣，繼續說嘛～",
        ][..],
        Lang::ZhHans => &[
            "嗯嗯，人家在听哦，然后呢？",
            "原来如此～主人接下来想怎么做？",
            "嘿嘿，人家会一直陪着主人。",
            "听起来好有趣，继续说嘛～",
        ][..],
    };
    lines[rng.below(lines.len())].to_owned()
}

pub fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

pub fn category_label(lang: Lang, cat: &CategoryDef) -> String {
    match lang {
        Lang::En => cat.label_en.clone(),
        _ => cat.label.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_resolution() {
        assert_eq!(Lang::resolve("auto", "en-US"), Lang::En);
        assert_eq!(Lang::resolve("auto", "zht"), Lang::ZhHant);
        assert_eq!(Lang::resolve("auto", "zh-Hant"), Lang::ZhHant);
        assert_eq!(Lang::resolve("auto", "zh-Hans"), Lang::ZhHans);
        assert_eq!(Lang::resolve("auto", "zh-CN"), Lang::ZhHans);
        assert_eq!(Lang::resolve("zh-Hant", "en-US"), Lang::ZhHant);
        assert_eq!(Lang::resolve("en", "zh-TW"), Lang::En);
    }

    #[test]
    fn local_chat_handles_common_intents() {
        let mut rng = Rng::new(1);
        assert!(local_chat_reply(Lang::En, "hello!", 10, &mut rng).contains("Hello"));
        assert!(local_chat_reply(Lang::En, "I am hungry", 10, &mut rng)
            .to_lowercase()
            .contains("food"));
        assert!(local_chat_reply(Lang::ZhHant, "你是誰", 10, &mut rng).contains("小鯨"));
        assert!(local_chat_reply(Lang::ZhHant, "謝謝", 10, &mut rng).contains("不客氣"));
    }

    #[test]
    fn work_bubble_interpolates_detail() {
        let s = work_bubble(Lang::En, "working", Some("bash"));
        assert!(s.contains("bash"));
    }

    #[test]
    fn waiting_bubble_includes_question_prefix() {
        let s = waiting_bubble(Lang::ZhHant, Some("要用哪個資料夾？"));
        assert!(s.contains("盡快決定"));
        assert!(s.contains("要用哪個資料夾？"));
        assert_eq!(
            waiting_bubble(Lang::En, None),
            work_bubble(Lang::En, "waiting", None)
        );
    }
}
