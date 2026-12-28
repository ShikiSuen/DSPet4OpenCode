#!/usr/bin/env python3
"""Build the DSPet animation pack from dsh-pet's HEVC-alpha MOV assets.

The animation clips are HEVC-with-Alpha `.mov` files (640x360, 24 fps) from
the MIT-licensed dsh-pet-mov mirror of PC2005-cloud/dsh-pet's whale-maid
preset.  OpenCode Desktop plays them through `ui.video` on macOS with native
AVFoundation alpha support and full resolution.  This script copies the clips
into `gui/assets/anim/`, probes their durations, and writes
`gui/data/catalog.json`, which is shared by the Rust engine and the GUI plugin.

The `--source` option may be repeated and accepts either a directory of `.mov`
files or a dsh-pet-mov checkout (its `mov/` subdirectory is used).  A small
handful of newer clips may be absent from the mirror; pre-encoded copies
already committed under `gui/assets/anim/` are kept and included when their
source is unavailable.

For non-macOS platforms OpenCode uses animated WebP via `ui.image`.  Each
animation also records a compact 16x12 alpha-cell mask (`hitRows`) from its WebP
fallback (when `ffmpeg` is available) so the desktop pet window can pass clicks
through the sprite's transparent pixels.  Pass
`--webm-source` pointing at dsh-pet's original `assets/webm/` directory to
sample the original 24 fps at 6 fps (every 4th frame, frame-dropped) and store
it at 12 fps (2x playback speed, duration halved) with WebP q30 into the sibling
`.webp` files.  Existing WebP files are reused unless `--force` is given.

Usage:
    python3 scripts/build_assets.py \
        --source /path/to/dsh-pet-mov \
        --webm-source /path/to/dsh-pet/assets/webm \
        --out gui

Requires `ffprobe` on PATH (and `ffmpeg` when transcoding WebP).  The generated
assets are checked in, so this only needs to run when the animation set changes.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import filecmp
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

# source clip name (without .webm) -> (slug, english label)
ANIMATIONS: dict[str, tuple[str, str]] = {
    # core
    "待机呼吸休闲": ("idle_breathe", "Idle breathing"),
    "东张西望": ("turn_look_around", "Look around"),
    "被鼠标拖拽悬空反馈": ("drag_dangle", "Dangling while dragged"),
    "碰撞回应-眩晕扶额": ("impact_dizzy", "Dizzy bump"),
    # click reactions
    "点击回应-开心跃动": ("click_happy", "Happy hop"),
    "点击回应-害羞惊讶": ("click_shy", "Shy surprise"),
    "点击回应-傲娇生气": ("click_pout", "Tsundere pout"),
    "点击回应-挠痒咯咯笑": ("click_tickle", "Tickle giggle"),
    "点击回应-元气挥手": ("click_wave", "Energetic wave"),
    # movement
    "螃蟹走路": ("move_crab_walk", "Crab walk"),
    "原地漂浮踏步": ("move_float_march", "Floating march"),
    "原地左转奔跑": ("move_run_loop", "Running"),
    # whispers
    "碎碎念-擦桌碎碎念": ("whisper_wipe", "Wiping while muttering"),
    "碎碎念-发呆碎碎念": ("whisper_spaced_out", "Spaced out muttering"),
    "碎碎念-对屏碎碎念": ("whisper_screen", "Muttering at the screen"),
    # work status
    "工作状态-思考冒泡": ("work_thinking", "Thinking bubbles"),
    "工作状态-忙碌点按": ("work_working", "Busy tapping"),
    "工作状态-清点归档": ("work_organizing", "Sorting and filing"),
    "工作状态-原地踱步张望": ("work_waiting", "Pacing and waiting"),
    "工作状态-雀跃庆祝": ("work_success", "Celebrating"),
    "工作状态-垂头叹气冒汗": ("work_error", "Sighing in defeat"),
    # balance states
    "余额-钱袋满溢": ("balance_full", "Purse overflowing"),
    "余额-金袋叮当": ("balance_rich", "Golden purse jingling"),
    "余额-钱袋如常": ("balance_normal", "Purse as usual"),
    "余额-数金皱眉": ("balance_low", "Counting coins, worried"),
    "余额-袋空如洗": ("balance_empty", "Empty purse"),
    "余额-分文不剩": ("balance_zero", "Not a penny left"),
    # sleep
    "睡觉-开始": ("sleep_start", "Falling asleep"),
    "睡觉-循环": ("sleep_loop", "Sleeping"),
    "睡觉-起来": ("sleep_wake", "Waking up"),
    # fidget / small actions
    "悠闲哼歌": ("fidget_hum", "Humming happily"),
    "超大伸懒腰": ("fidget_stretch", "Big stretch"),
    "原地敲击桌面互动": ("fidget_tap_desk", "Tapping the desk"),
    "原地重力下蹲压缩": ("fidget_squat", "Squatting under gravity"),
    "哈欠连天": ("fidget_yawn", "Yawning"),
    "原地小憩沉眠": ("fidget_doze", "Catnap"),
    "女仆屈膝礼仪": ("fidget_curtsy", "Maid curtsy"),
    "被吓一跳": ("fidget_startle", "Startled"),
    "小幅度原地360度旋转展示": ("fidget_spin", "Little spin"),
    "偷吃零食被抓住": ("fidget_caught_snacking", "Caught snacking"),
    "用鲸鱼尾巴拍打地面": ("fidget_tail_slap", "Tail slap"),
    "打瞌睡被惊醒": ("fidget_doze_wake", "Jolted awake"),
    "照镜子": ("fidget_mirror", "Looking in the mirror"),
    "整体换装试色": ("fidget_try_dresses", "Trying on outfits"),
    "轻快记录": ("fidget_jot", "Jotting notes"),
    "写代码": ("fidget_code", "Writing code"),
    "摇扇纳凉": ("fidget_fan", "Cooling off with a fan"),
    "晨间刷牙": ("fidget_brush_teeth", "Morning toothbrushing"),
    # play
    "原地专心玩魔方": ("play_rubiks", "Solving a Rubik's cube"),
    "原地蹲下玩玩具汽车": ("play_toy_car", "Playing with a toy car"),
    "鲸鱼吐泡泡特效": ("play_bubbles", "Blowing bubbles"),
    "原地跳跃抓碎头顶物品": ("play_jump_smash", "Jump and smash"),
    "玩游戏气急败坏": ("play_gamer_rage", "Gamer rage"),
    "玩水枪": ("play_water_gun", "Water gun"),
    "小提琴演奏": ("play_violin", "Playing violin"),
    "蓝鲸现世": ("play_blue_whale", "Blue whale appears"),
    "优雅女仆舞": ("play_maid_dance", "Elegant maid dance"),
    "轻快摇摆舞": ("play_sway_dance", "Breezy sway dance"),
    "可爱宅舞": ("play_otaku_dance", "Cute otaku dance"),
    "吹气球": ("play_balloon", "Blowing up a balloon"),
    "动物环绕": ("play_animals", "Animals gathering round"),
    "放风筝": ("play_kite", "Flying a kite"),
    "拆礼物": ("play_gift", "Opening a gift"),
    "变鸽子": ("play_doves", "Turning into doves"),
    "扑克魔术": ("play_cards", "Card magic"),
    "抽陀螺": ("play_top", "Spinning a top"),
    "吹笛子": ("play_flute", "Playing the flute"),
    "蝴蝶蜜蜂环绕头顶开花": ("play_butterflies", "Butterflies and blossoms"),
    "撸猫": ("play_cat", "Petting a cat"),
    "凭空生花": ("play_flowers", "Flowers from thin air"),
    "骑木马": ("play_hobby_horse", "Riding a hobby horse"),
    "三球抛接": ("play_juggle", "Juggling three balls"),
    "踢毽子": ("play_shuttlecock", "Kicking a shuttlecock"),
    "下五子棋": ("play_gomoku", "Playing gomoku"),
    "荡秋千": ("play_swing", "On a swing"),
    # food
    "吃白饭": ("food_rice_plain", "Eating plain rice"),
    "大口吃零食": ("food_snack", "Munching snacks"),
    "吃Token": ("food_token", "Eating tokens"),
    "吃早餐": ("food_breakfast", "Breakfast"),
    "吃午餐": ("food_lunch", "Lunch"),
    "吃晚餐": ("food_dinner", "Dinner"),
    "吃冰淇淋融化": ("food_icecream", "Melting ice cream"),
    "吃大闸蟹": ("food_crab", "Eating crab"),
    "吃糖葫芦": ("food_tanghulu", "Eating tanghulu"),
    "吃长寿面": ("food_noodles", "Longevity noodles"),
    "吃西瓜": ("food_watermelon", "Watermelon"),
    "涮火锅": ("food_hotpot", "Hot pot"),
    # seasonal
    "被落叶淹没": ("season_leaves", "Buried in autumn leaves"),
    "中秋赏月吃月饼": ("season_midautumn", "Mid-Autumn mooncakes"),
    "堆雪人": ("season_snowman", "Building a snowman"),
    "放烟花": ("season_fireworks", "Setting off fireworks"),
    "吃粽子": ("season_zongzi", "Eating zongzi"),
    "吃年糕": ("season_niangao", "Eating rice cakes"),
    "吃青团": ("season_qingtuan", "Eating qingtuan"),
    "吃腊八粥": ("season_labacongee", "Laba porridge"),
    "吃重阳糕": ("season_chongyangcake", "Chongyang cake"),
    "收红包": ("season_redpacket", "Receiving a red packet"),
    "写福字": ("season_fu", "Writing a blessing"),
    "穿针乞巧": ("season_qixi_needle", "Qixi needle threading"),
    "舞狮头": ("season_lion_dance", "Lion dance"),
    "讨糖南瓜灯": ("season_halloween", "Trick-or-treat pumpkin"),
    "插茱萸赏菊": ("season_chrysanthemum", "Chrysanthemums and dogwood"),
    "放河灯": ("season_river_lantern", "River lantern"),
    "萌化小幽灵": ("season_ghost", "Cute little ghost"),
    "装点圣诞树": ("season_christmas", "Decorating a Christmas tree"),
    "放孔明灯": ("season_sky_lantern", "Sky lantern"),
    "吃汤圆": ("season_tangyuan", "Eating tangyuan"),
    "吃饺子": ("season_dumpling", "Eating dumplings"),
    # text
    "是啊，吃什么": ("text_what_to_eat", "So... what shall we eat?"),
    "深度思考碎碎念": ("text_deep_thought", "Deep thoughts"),
    # baifan extras
    "开心小跑": ("extra_happy_run", "Happy trot"),
    "侧身急躁跑": ("extra_impatient_run", "Impatient side-run"),
    "期待开饭": ("extra_expect_meal", "Waiting for dinner"),
    "吃饭·碗饭": ("extra_eat_bowl", "Eating a bowl of rice"),
    "吃饭团": ("extra_eat_riceball", "Eating a rice ball"),
}

CATEGORIES = [
    {"id": "fidget", "weight": 20, "label": "小动作", "labelEn": "Fidgets"},
    {"id": "play", "weight": 20, "label": "玩耍", "labelEn": "Play"},
    {"id": "food", "weight": 16, "label": "吃什么", "labelEn": "Food"},
    {"id": "seasonal", "weight": 14, "label": "时节", "labelEn": "Seasonal"},
    {"id": "text", "weight": 10, "label": "文字", "labelEn": "Text"},
]

POOLS = {
    "idle": ["idle_breathe"],
    "turn": ["turn_look_around"],
    "drag": ["drag_dangle"],
    "impacts": ["impact_dizzy"],
    "clicks": ["click_happy", "click_shy", "click_pout", "click_tickle", "click_wave"],
    "moves": ["move_crab_walk", "move_float_march", "move_run_loop"],
    "whisper": ["whisper_wipe", "whisper_spaced_out", "whisper_screen"],
    "workStatus": [
        "work_thinking",
        "work_working",
        "work_organizing",
        "work_waiting",
        "work_success",
        "work_error",
    ],
    "balance": [
        "balance_full",
        "balance_rich",
        "balance_normal",
        "balance_low",
        "balance_empty",
        "balance_zero",
    ],
    "sleepStart": ["sleep_start"],
    "sleepLoop": ["sleep_loop"],
    "sleepWake": ["sleep_wake"],
    "baifan": [
        "extra_happy_run",
        "extra_impatient_run",
        "extra_expect_meal",
        "extra_eat_bowl",
        "extra_eat_riceball",
    ],
}

MOVE_PARAMS = {
    "move_crab_walk": {"minDist": 60, "maxDist": 240, "margin": 20, "leadSec": 2.0, "tailSec": 2.0},
    "move_float_march": {"minDist": 40, "maxDist": 120, "margin": 20, "leadSec": 2.0, "tailSec": 2.0},
    "move_run_loop": {"minDist": 120, "maxDist": 320, "margin": 20, "leadSec": 1.75, "tailSec": 4.8},
}

WIDTH = 640
HEIGHT = 360
HIT_COLS = 16
HIT_ROWS = 12
HIT_ALPHA = 16
FPS = 24
PLAYBACK_SPEED = 2
WEBP_FPS = 12
WEBP_SAMPLE_FPS = 6
WEBP_SAMPLE_STEP = FPS // WEBP_SAMPLE_FPS
WEBP_QUALITY = 30
PREVIEW = "assets/preview/idle_breathe.webp"


def hit_rows(webp: Path) -> str:
    """Return a compact 16x12 union alpha mask for a WebP clip as hex rows."""
    if not webp.exists():
        return ""
    try:
        raw = subprocess.check_output(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(webp),
                "-vf",
                f"alphaextract,scale={HIT_COLS}:{HIT_ROWS}:flags=area",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "gray",
                "-",
            ],
            stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    frame_size = HIT_COLS * HIT_ROWS
    cells = [False] * frame_size
    for offset in range(0, len(raw) - frame_size + 1, frame_size):
        frame = raw[offset : offset + frame_size]
        for index, value in enumerate(frame):
            if value > HIT_ALPHA:
                cells[index] = True
    rows = []
    for y in range(HIT_ROWS):
        bits = 0
        for x in range(HIT_COLS):
            if cells[y * HIT_COLS + x]:
                bits |= 1 << x
        rows.append(f"{bits:04x}")
    return "".join(rows)


def belong_to_pools(slug: str) -> list[str]:
    out = []
    for pool, ids in POOLS.items():
        if slug in ids:
            out.append(pool)
    return out


def category_of(slug: str) -> str:
    prefix = slug.split("_", 1)[0]
    return {
        "idle": "core",
        "turn": "core",
        "drag": "core",
        "impact": "core",
        "click": "click",
        "move": "move",
        "whisper": "whisper",
        "work": "work",
        "balance": "balance",
        "sleep": "sleep",
        "fidget": "fidget",
        "play": "play",
        "food": "food",
        "season": "seasonal",
        "text": "text",
        "extra": "extra",
    }.get(prefix, "extra")


def probe_duration(clip: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nw=1:nk=1",
            str(clip),
        ],
        text=True,
        stderr=subprocess.DEVNULL,
    ).strip()
    return float(out)


def resolve_sources(raw_sources: list[str]) -> dict[str, Path]:
    clips: dict[str, Path] = {}
    for raw in raw_sources:
        base = Path(raw).expanduser().resolve()
        if not base.is_dir():
            print(f"source directory not found: {base}", file=sys.stderr)
            continue
        directory = base / "mov" if (base / "mov").is_dir() else base
        found = sorted(directory.glob("*.mov"))
        if not found:
            print(f"no .mov clips found in {directory}", file=sys.stderr)
            continue
        for clip in found:
            if clip.stem in ANIMATIONS:
                clips[clip.stem] = clip
            else:
                print(f"warning: unmapped clip skipped: {clip.name}", file=sys.stderr)
    return clips


def copy_clip(source: Path, dest: Path, force: bool) -> bool:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if (
        not force
        and dest.exists()
        and dest.stat().st_size == source.stat().st_size
        and filecmp.cmp(source, dest, shallow=False)
    ):
        return False
    if source.resolve() != dest.resolve():
        shutil.copy2(source, dest)
    return True


def transcode_webp(source: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".tmp.webp")
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-c:v",
            "libvpx-vp9",
            "-i",
            str(source),
            "-vf",
            f"select='not(mod(n,{WEBP_SAMPLE_STEP}))',setpts=N/({WEBP_FPS}*TB),scale={WIDTH}:{HEIGHT}:flags=lanczos",
            "-fps_mode",
            "passthrough",
            "-c:v",
            "libwebp_anim",
            "-lossless",
            "0",
            "-q:v",
            str(WEBP_QUALITY),
            "-compression_level",
            "6",
            "-loop",
            "0",
            "-an",
            "-f",
            "webp",
            str(tmp),
        ],
        check=True,
    )
    os.replace(tmp, dest)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--source",
        action="append",
        required=True,
        help="directory of dsh-pet-mov .mov files (or its checkout); repeatable",
    )
    ap.add_argument(
        "--webm-source",
        help="dsh-pet assets/webm directory for transcoding non-macOS WebP fallbacks",
    )
    ap.add_argument("--out", required=True, help="gui directory to write into")
    ap.add_argument("--force", action="store_true", help="copy clips / re-encode WebP even if identical")
    ap.add_argument("--jobs", type=int, default=min(8, os.cpu_count() or 4))
    args = ap.parse_args()

    out = Path(args.out).expanduser().resolve()
    anim_dir = out / "assets" / "anim"
    data_dir = out / "data"
    anim_dir.mkdir(parents=True, exist_ok=True)
    data_dir.mkdir(parents=True, exist_ok=True)

    sources = resolve_sources(args.source)
    if not sources:
        print("no mapped .mov clips found in any source", file=sys.stderr)
        return 1

    copied = 0
    for name, source in sources.items():
        slug, _ = ANIMATIONS[name]
        if copy_clip(source, anim_dir / f"{slug}.mov", args.force):
            copied += 1
    print(f"copied {copied} of {len(sources)} available clips ...")

    webm_dir = Path(args.webm_source).expanduser().resolve() if args.webm_source else None
    webm_clips: dict[str, Path] = {}
    if webm_dir and webm_dir.is_dir():
        for clip in sorted(webm_dir.glob("*.webm")):
            if clip.stem in ANIMATIONS:
                webm_clips[clip.stem] = clip
    elif webm_dir:
        print(f"webm source directory not found: {webm_dir}", file=sys.stderr)

    webp_jobs = []
    for name, (slug, _) in ANIMATIONS.items():
        source = webm_clips.get(name)
        dest = anim_dir / f"{slug}.webp"
        if source and (args.force or not dest.exists() or dest.stat().st_size == 0):
            webp_jobs.append((source, dest))
    if webp_jobs:
        print(
            f"transcoding {len(webp_jobs)} WebP fallback clips at {WIDTH}x{HEIGHT} "
            f"(sample {WEBP_SAMPLE_FPS} fps -> play {WEBP_FPS} fps, q{WEBP_QUALITY}) ..."
        )

        def work(item):
            source, dest = item
            try:
                transcode_webp(source, dest)
                return None
            except Exception as exc:  # noqa: BLE001
                return f"{dest.stem}: {exc}"

        failures = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs) as pool:
            for index, error in enumerate(pool.map(work, webp_jobs), 1):
                if error:
                    failures.append(error)
                    print(f"  [{index}/{len(webp_jobs)}] FAILED {error}", file=sys.stderr)
                elif index % 10 == 0 or index == len(webp_jobs):
                    print(f"  [{index}/{len(webp_jobs)}] encoded")
        if failures:
            print(f"{len(failures)} WebP clip(s) failed; catalog not written", file=sys.stderr)
            return 1

    animations = {}
    missing: list[str] = []
    missing_webp: list[str] = []
    for name, (slug, label_en) in ANIMATIONS.items():
        dest = anim_dir / f"{slug}.mov"
        if not dest.exists():
            missing.append(name)
            continue
        webp_dest = anim_dir / f"{slug}.webp"
        if not webp_dest.exists():
            missing_webp.append(name)
        duration = probe_duration(dest) / PLAYBACK_SPEED
        animations[slug] = {
            "id": slug,
            "file": f"assets/anim/{slug}.mov",
            "webp": f"assets/anim/{slug}.webp",
            "source": name,
            "label": name,
            "labelEn": label_en,
            "category": category_of(slug),
            "pools": belong_to_pools(slug),
            "durationMs": int(round(duration * 1000)),
            "width": WIDTH,
            "height": HEIGHT,
            "hitRows": hit_rows(webp_dest),
            "bytes": dest.stat().st_size,
        }
    if missing:
        print(f"warning: clips without a .mov asset were skipped: {missing}", file=sys.stderr)
    if missing_webp:
        print(f"warning: clips without a WebP fallback: {missing_webp}", file=sys.stderr)

    for cat in CATEGORIES:
        cat["actions"] = [
            slug
            for name, (slug, _) in ANIMATIONS.items()
            if category_of(slug) == cat["id"] and slug in animations
        ]

    catalog = {
        "version": 1,
        "generator": "scripts/build_assets.py",
        "preset": "whale-maid",
        "presetLabel": "鯨魚娘 / Whale Maid",
        "preview": PREVIEW,
        "width": WIDTH,
        "height": HEIGHT,
        "fps": FPS * PLAYBACK_SPEED,
        "webpFps": WEBP_FPS,
        "animations": animations,
        "pools": POOLS,
        "categories": CATEGORIES,
        "animationWeights": {"idle": 10, "turn": 5, "move": 5},
        "moveParams": {
            slug: {
                **params,
                "leadSec": round(params["leadSec"] / PLAYBACK_SPEED, 4),
                "tailSec": round(params["tailSec"] / PLAYBACK_SPEED, 4),
            }
            for slug, params in MOVE_PARAMS.items()
        },
        "sleepSets": [{"start": ["sleep_start"], "loop": ["sleep_loop"], "wake": ["sleep_wake"]}],
    }
    (data_dir / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    total = sum(a["bytes"] for a in animations.values())
    webp_total = sum(
        (anim_dir / f"{a['id']}.webp").stat().st_size
        for a in animations.values()
        if (anim_dir / f"{a['id']}.webp").exists()
    )
    print(
        f"wrote {len(animations)} animations (MOV {total / 1024 / 1024:.1f} MiB, "
        f"WebP {webp_total / 1024 / 1024:.1f} MiB) and data/catalog.json"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
