# DSPet sidecar 協定（`dspet-core serve`）

`dspet-core serve --data-dir <dir>` 透過 stdin 接收**每行一個 JSON 物件**的命令，透過 stdout 輸出每行一個 JSON 事件；stderr 只寫人類可讀的日誌（插件會前綴 `DSPet engine:` 顯示）。UTF-8、LF 換行。

- **命令**的欄位使用 camelCase（`petId`、`dueAt`、`sessionId`、`durationMs`、`tzOffsetMin`、`reducedMotion`、`clearDue`、`todoId`、`clearTodo`）。
- **事件**以 `type` 區分：`ready`、`snapshot`、`ai_request`、`effect`、`pong`、`error`。
- 每個命令處理完、以及每次計時器醒來後，只要狀態有變化（dirty），引擎會送出一份完整 `snapshot`，`rev` 遞增 1。物理模擬中（拖曳／飛行／移動）每 16 ms（約 60 Hz）一份。

## 啟動序列

GUI 以 `ProcessSpec.stdin` 送入第一行 `hello`（並保持 stdin 開啟）：

```json
{"type":"hello","now":1798397847562,"locale":"zh-Hant","hour":20,"tzOffsetMin":480,
 "window":{"width":1280,"height":800,"scale":2},"reducedMotion":false,
 "platform":"macos","options":{}}
```

引擎回傳：

```json
{"type":"ready","version":"0.1.0","lang":"zh-Hant",
 "catalog":{"version":1,"count":115,"width":640,"height":360,"preset":"whale-maid","presetLabel":"鯨魚娘 / Whale Maid"}}
{"type":"snapshot","snapshot":{ ... }}
```

`ready` 只代表引擎就緒；第一份 `snapshot` 通常緊接在後。`hello` 的 `now` 會成為引擎當前時間；若時鐘差距過大會讓初始動畫立刻到期，所以 GUI 傳 `Date.now()`。

## 命令一覽

### 視窗與設定

| type | 欄位 | 說明 |
| --- | --- | --- |
| `hello` | `now?`, `locale?`, `hour?`, `tzOffsetMin?`, `window? {width,height,scale?}`, `reducedMotion?`, `platform?`, `options?` | 初始化/重新同步；`options` 首次會合併進設定；第一次且可見時播放歡迎招呼 |
| `viewport` | `width`, `height`, `scale?` | 視窗尺寸改變；貼近角落的寵物跟著新角落，其餘夾回視窗內 |
| `set_config` | `config`（完整 Config 物件） | 取代設定（會 sanitize、必要時重設位置、寫入 `config.json`） |
| `patch_config` | `patch`（部分 Config） | 在現有設定上合併部分欄位（GUI 設定頁使用，避免連續操作互相覆蓋） |
| `set_locale` | `locale`, `hour?`, `tzOffsetMin?` | 介面語言／時區改變；重算氣泡語言 |
| `visibility` | `visible`, `focused?` | 視窗隱藏時暫停模擬與計時器，回來時重排時間 |
| `ping` | `now?` | 回 `pong {now}` |
| `shutdown` | — | 離開迴圈 |

### 指標

```json
{"type":"pointer","petId":"main","event":{"phase":"click"}}
{"type":"pointer","petId":"main","event":{"phase":"drag_down","dx":0,"dy":0}}
{"type":"pointer","petId":"main","event":{"phase":"drag_move","dx":-120.5,"dy":30}}
{"type":"pointer","petId":"main","event":{"phase":"drag_up","dx":-200,"dy":45,"cancelled":false}}
{"type":"pointer","petId":"main","event":{"phase":"drag_up","dx":-120,"dy":30,"cancelled":false,"snap":true,"vx":-650,"vy":120}}
{"type":"pointer","event":{"phase":"dismiss_bubble"}}
{"type":"pointer","event":{"phase":"hover","entered":true}}
```

- `dx`／`dy` 是**自按下以來的累積指標位移**（Rune `onDrag` 的 `dx`,`dy`，相對按下點）。`drag_up` 會再套用最後位置後依最近 160 ms 樣本算速度；可選 `snap: true` 會先把寵物放到最後目標位置再判斷釋放，桌面 singleton 用它把 JS 模擬的拖曳位置同步回引擎；可選 `vx`／`vy`（logical points／秒）可覆寫樣本速度（桌面拖曳在 JS 端模擬彈簧與速度，拖曳期間不送 `drag_move`）。
- `click`：雙擊判定（380 ms 內）→ `effect: open_chat`；否則播放點擊回應。
- `drag_*`：睡眠中會被拒絕；正常時進入 `Dragging`（播放拖曳動畫）→ 放開時只有 `allowThrow` 開啟且速度足夠才會進入 `Thrown`，否則直接放下。
- `hover`／`context` 目前只為協定完整性，引擎不動作（滑鼠懸停與右鍵選單由 GUI 直接處理）。

### 工作狀態

```json
{"type":"work","status":"thinking","reasoning":"They want a regression test for the reset rule. A fake clock…","sessionId":"ses_...","title":"Fix login"}
{"type":"work","status":"working","command":"cargo test --workspace","sessionId":"ses_...","title":"Fix login"}
{"type":"work","status":"waiting","question":"Which directory should the tests live in?…","sessionId":"ses_...","title":"Fix login"}
```

`status`：`idle`、`thinking`、`working`、`organizing`、`waiting`、`success`、`error`（也接受 `result`、`tool`、`approval`、`done`、`failed` 等別名）。GUI 現在以 `sessionId` 傳複合鍵（例如 `local:ses_...`）區分各 session；沒有 `sessionId` 時沿用 `__default__` 單一槽（相容舊資料）。同一 session 的更新取代舊 row；`idle` 移除該 session。`detail` 可省略。`reasoning` 僅在 `thinking` 時使用：GUI 會把目前 reasoning block 的前 100 字（連續空白摺疊、截斷加 `…`）送來；`command` 僅在 `working` 時使用：GUI 會把目前執行的 shell／bash 命令字串前 100 字送來；`question` 僅在 `waiting` 時使用：GUI 會把 `form.created` 的問題內容或 `permission.asked` 的提示前 100 字送來。引擎以最新 seq 排序，Snapshot 的 `work.rows` 最多輸出最近 4 個 session（title／status／text／kind），`work.busyCount` 為非終止狀態（thinking／working／organizing／waiting）的 session 總數；整體 `work.status` 取進行中 session 中優先序最高者（waiting > working > organizing > thinking），沒有進行中時取最新終止 row（`success`／`error` 留存 10 秒）。`waiting` row 的 kind 為 `decision`，由 GUI 以半透明橙底、白字顯示。更新同一整體狀態的內容只換氣泡文字，不重播工作動畫；`success`／`error` 是一次性動畫 + 10 秒氣泡。睡眠中忽略。

### 動作

```json
{"type":"action","petId":"main","action":"play","value":"fidget_code"}
{"type":"action","action":"random_action"}
{"type":"action","action":"toggle_sleep"}
{"type":"action","action":"reset_position"}
{"type":"action","action":"toggle_visible"}
{"type":"action","action":"whisper"}
```

| action | 說明 |
| --- | --- |
| `play`（或 `animate`） | `value` 為動畫 id；不存在回 `error` |
| `random_action`（`next`、`action`） | 立即從隨機動作池抽一段 |
| `sleep`／`wake`／`toggle_sleep` | 睡覺／起床 |
| `reset_position`（`home`） | 所有寵物回到設定的角落，清除儲存位置 |
| `dismiss_bubble` | 清除該寵物目前的氣泡 |
| `whisper` | 立刻碎碎念（`aiWhisper` 開啟時走 AI） |
| `hide`／`show`／`toggle_visible` | 隱藏／顯示寵物 |
| `clear_whisper_timer` | 把下次自動碎碎念重設為一個週期後 |

### 說話、聊天與 AI

```json
{"type":"speak","petId":"main","text":"主人加油！","durationMs":6500,"animation":"click_wave","kind":"speech"}
{"type":"chat_send","text":"今天吃什麼好？"}
{"type":"chat_clear"}
{"type":"ai_result","id":3,"ok":true,"text":"吃火鍋吧！","error":null}
```

- `speak`：`durationMs` 預設 6500；`0` 表示不顯示氣泡；`animation` 可選；睡眠中會改成拒絕台詞。`kind` 預設 `speech`。
- `chat_send`：若 `aiChat=true`，先加入 user 訊息並發出 `ai_request`，`chat.pending=true`；否則立即用本機台詞回覆。睡眠中拒絕。若已有請求進行中，回覆 `chat.error` 並不新增訊息。
- `ai_result`：由 GUI 在完成 `ai_request` 後送回。成功 → 加入 assistant 訊息（`source:"ai"`）並顯示氣泡＋動作；失敗 → `chat.error` 記下原因，加入本機回覆（`source:"local"`）。`kind:"whisper"` 的結果不寫入聊天記錄，只顯示碎碎念氣泡與動畫（失敗改用本機碎碎念；若已睡著則丟棄）。
- `chat_clear`：清空訊息與錯誤。

### 待辦

```json
{"type":"todo_add","text":"買牛奶","dueAt":1798400000000}
{"type":"todo_toggle","id":"t-1798398244824-1"}
{"type":"todo_remove","id":"t-1798398244824-1"}
{"type":"todo_update","id":"t-...","text":"買豆漿","dueAt":1798400000000}
{"type":"todo_update","id":"t-...","clearDue":true}
```

### 筆記

```json
{"type":"note_create","title":"Weekend plan","body":"- buy snacks","category":"life","todoId":"t-..."}
{"type":"note_update","id":"n-...","title":"...","body":"...","category":"...","todoId":"t-...","clearTodo":false,"pinned":true,"archived":false}
{"type":"note_delete","id":"n-..."}
```

`note_update` 只更新有提供的欄位（`clearTodo:true` 可解除關聯）；`pinned`／`archived` 可單獨送。`note_create` 若 `title` 為空會取正文第一行；`todoId` 不存在會被忽略。

## 事件與快照

### `ai_request`

```json
{"type":"ai_request","id":3,"kind":"chat",
 "system":"你是主人 OpenCode 視窗裡的 Q 版鯨魚娘「小鯨」…",
 "messages":[{"role":"user","content":"..."},{"role":"assistant","content":"..."}],
 "prompt":"今天吃什麼好？"}
```

`kind` 為 `"chat"` 或 `"whisper"`。`messages` 不包含目前這句，最多 `chatMemoryRounds * 2` 則；`whisper` 的 `messages` 固定為空陣列。GUI 依此建立暫存 session、送出、等待、讀回，然後以相同 `id` 回傳 `ai_result`。

### `effect`

```json
{"type":"effect","name":"open_chat","data":{"petId":"main"}}
```

GUI 收到 `open_chat` 開啟聊天窗。

### `snapshot` 範例（節錄）

```json
{
  "type": "snapshot",
  "snapshot": {
    "rev": 12,
    "now": 1798397847562,
    "lang": "zh-Hant",
    "pets": [
      {
        "id": "main", "name": "小鯨", "primary": true,
        "x": 952, "y": 180, "w": 300, "h": 169,
        "anim": "work_working", "animToken": 7,
        "file": "assets/anim/work_working.mov", "durationMs": 5021,
        "rotate": 0, "scale": 1, "facing": 1,
        "behavior": "working", "sleeping": false, "z": 0,
        "bubble": {"id": 4, "kind": "status", "text": "努力工作中…", "persistent": true}
      }
    ],
    "config": { "visible": true, "desktopPet": false, "name": "小鯨", "size": 300, "corner": "top-right", "marginX": 28, "marginY": 180, "companions": 0, "autoRoam": false, "randomActions": true, "clickReactions": true, "workSync": true, "whisperEnabled": true, "whisperIntervalMin": 4, "aiChat": true, "aiWhisper": false, "chatMemoryRounds": 8, "remindersEnabled": true, "sleepTalk": true, "bubbles": true, "reducedMotion": false, "language": "auto", "showNameOnHover": true, "macosWebp": true, "macosMov2x": true, "allowThrow": false, "throwPower": 1.0, "rigidDrag": false, "flightTilt": true, "petShadow": "blob", "persona": "" },
    "todos": [
      { "id": "t-...", "text": "買牛奶", "done": false, "createdAt": 1798398000000, "dueAt": 1798400000000, "completedAt": null, "lastRemindedAt": null }
    ],
    "notes": [
      { "id": "n-...", "title": "Weekend plan", "body": "...", "category": "life", "pinned": false, "archived": false, "todoId": null, "createdAt": 1798398000000, "updatedAt": 1798398000000 }
    ],
    "chat": { "messages": [ { "id": "m-...", "role": "user", "text": "hi", "at": 1798398000000, "source": null } ], "pending": false, "error": null },
    "stats": { "clicks": 3, "animationsPlayed": 24, "todosDone": 1, "notesCount": 1, "awakeSince": 1798397800000, "backendPid": 12345 },
    "work": {
      "status": "waiting", "detail": null, "sessionTitle": "Fix login",
      "busyCount": 5,
      "rows": [
        { "id": "local:ses_...", "title": "Fix login", "status": "waiting", "kind": "decision",
          "text": "Please decide soon: Which directory should the tests live in?" }
      ]
    },
    "catalog": { "version": 1, "count": 115, "width": 640, "height": 360, "preset": "whale-maid", "presetLabel": "鯨魚娘 / Whale Maid" }
  }
}
```

- `pets` 依 `z` 排序；`config.visible=false` 或視窗不可見時為空陣列。
- `behavior`：`idle`、`acting`、`moving`、`dragging`、`thrown`、`sleeping`、`working`。
- `bubble.kind`：`speech`、`chat`、`thought`、`status`、`decision`、`reminder`、`sleep`、`refuse`、`todo`。
- `chat.messages` 送出最近 120 則（由舊到新）；完整 400 則保存在 `memory.json`。
- `work.sessionTitle` 只用於 AI prompt 的背景；畫面由 `work.rows` 的 VStack 呈現（最多 4 row；`busyCount > 4` 時 GUI 顯示 footer）。

### `pong`／`error`

```json
{"type":"pong","now":1798397847562}
{"type":"error","message":"unknown work status: napping"}
```

## 資料檔案

`<data>/plugin-data/dspet/`：

- **config.json**
  ```json
  { "config": { /* Config，camelCase，同上 snapshot.config */ }, "position": { "x": 420.5, "y": 310 } }
  ```
  `position` 為主寵上次拖放/甩出後落定的位置；`reset_position` 會設回 `null`。`companions > 0` 時，同伴位置不持久化，每次啟動以主寵角落為基準排列。
- **todos.json**：`Todo[]`（欄位同 snapshot.todos，含 `lastRemindedAt`，重啟後不重複提醒已發過的里程碑）。
- **notes.json**：`Note[]`。
- **memory.json**：`ChatMessage[]`（最近 400 則；`role` 為 `user`／`assistant`，`source` 為 `ai`／`local` 或 null）。

所有 JSON 寫入為原子替換（`.name.tmp` → rename）；讀到損壞 JSON 時該檔案以空資料處理並在 stderr 警告。

## 動畫目錄（`gui/data/catalog.json`）

由 `scripts/build_assets.py` 產生，Rust 以 `include_str!` 編進二進位，GUI 以 `require("./data/catalog.json")` 讀取：

```json
{
  "version": 1, "preset": "whale-maid", "presetLabel": "鯨魚娘 / Whale Maid",
  "preview": "assets/preview/idle_breathe.webp",
  "width": 640, "height": 360, "fps": 48, "webpFps": 12,
  "animations": {
    "idle_breathe": {
      "id": "idle_breathe", "file": "assets/anim/idle_breathe.mov",
      "webp": "assets/anim/idle_breathe.webp",
      "source": "待机呼吸休闲", "label": "待机呼吸休闲", "labelEn": "Idle breathing",
      "category": "core", "pools": ["idle"], "durationMs": 5021,
      "width": 640, "height": 360, "bytes": 658964
    }
  },
  "pools": { "idle": ["idle_breathe"], "turn": ["turn_look_around"], "drag": ["drag_dangle"], "impacts": ["impact_dizzy"], "clicks": ["..."], "moves": ["..."], "whisper": ["..."], "workStatus": ["..."], "balance": ["..."], "sleepStart": ["..."], "sleepLoop": ["..."], "sleepWake": ["..."], "baifan": ["..."] },
  "categories": [{ "id": "fidget", "weight": 20, "label": "小动作", "labelEn": "Fidgets", "actions": ["fidget_hum", "..."] }],
  "animationWeights": { "idle": 10, "turn": 5, "move": 5 },
  "moveParams": { "move_crab_walk": { "minDist": 60, "maxDist": 240, "margin": 20, "leadSec": 1.0, "tailSec": 1.0 } },
  "sleepSets": [{ "start": ["sleep_start"], "loop": ["sleep_loop"], "wake": ["sleep_wake"] }]
}
```

`durationMs` 是 2× 播放後的有效長度（毫秒，約為原始 MOV 長度的一半）；`file` 是相對插件資料夾的 HEVC-alpha `.mov` 路徑（macOS 由 `Video.Open` 開 handle、`Video.SetRate(handle, 2)`、`ui.video` 播放）；`webp` 是同解析度（640×360）、6 fps 取樣後以 12 fps 時間戳播放（2×、時長減半）、q30 的 animated WebP fallback（非 macOS 由 `ui.image` 播放）；`preview` 是相對插件資料夾的預覽圖，供對話框與 macOS 影片載入時使用 `Images.Load`。`fps` 是 MOV 等效播放率 48；`webpFps` 是 WebP 播放率 12。`hello.platform` 用於引擎判斷是否走 macOS MOV 路徑；`config.macosMov2x=false` 只會把 macOS MOV 路徑的有效時長與移動參數還原成 1×，WebP 路徑不變。
