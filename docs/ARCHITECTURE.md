# DSPet 架構

DSPet 是「Rust 引擎 sidecar + OpenCode Desktop GUI 插件」的組合。這個文件說明兩邊如何溝通、狀態如何流動，以及為什麼做了某些取捨。

```text
┌──────────────────────── OpenCode Desktop 視窗 ────────────────────────┐
│  gui/init.js（視窗半側，window.overlay slot）                          │
│   ├─ lib/overlay.js   渲染鯨魚娘（ui.video）、氣泡、懸停名牌、指標事件  │
│   ├─ lib/menu.js      Menu.OpenAsync 原生右鍵選單（含 115 段動畫子選單） │
│   ├─ lib/settings.js  Settings → DSPet 設定頁                           │
│   ├─ lib/dialogs.js   聊天 / 待辦 / 筆記對話框                           │
│   ├─ lib/ai.js        透過 Server 服務呼叫目前 OpenCode 伺服器           │
│   └─ lib/sidecar.js   Process.Spawn + JSON-lines 協定 + 路徑重試        │
│            │ stdin（命令）                      ▲ stdout（事件）        │
│            ▼                                    │                       │
│   dspet-core serve --data-dir <PluginDataDir>                           │
│   ├─ engine.rs   狀態機、物理、提醒、氣泡、聊天、AI 請求、快照           │
│   ├─ catalog.rs  include_str!(gui/data/catalog.json)                    │
│   ├─ config.rs   設定型別、白名單與 clamp                                │
│   ├─ content.rs  三語台詞、人設、AI system prompt、離線回覆              │
│   ├─ protocol.rs 命令／事件／快照 schema                                 │
│   ├─ store.rs    config.json / todos.json / notes.json / memory.json    │
│   └─ rng.rs      splitmix64 決定性隨機                                   │
└────────────────────────────────────────────────────────────────────────┘
```

## 1. 為什麼是 sidecar + GUI 插件

OpenCode Desktop 的 GUI 插件（contract 1.22／1.23）是 JavaScript／TypeScript 模組，只能載入 `plugin.toml`、JS／TS、JSON、HTML、CSS、WGSL 與 SVG icon，**不能**在插件資料夾裡放原生二進位檔，也沒有 WASM 執行環境。因此：

- **渲染與主機整合**留在 GUI 插件：`window.overlay`、`Images`、`Video`、`Menu`、`Dialog`、`Settings`、`Server`、`Process`、`Toast` 等服務都是 OpenCode Desktop 原生能力。
- **模擬與領域邏輯**放在 Rust：`dspet-core` 是獨立的 stdio 子行程，開機時由插件以 `process` 能力啟動（`Process.Spawn`）。引擎是可獨立測試的純 Rust library（`Engine`），`main.rs` 只做參數解析、stdio reader thread 與事件迴圈。
- Release 二進位約 700 KB（`opt-level = "z"`、LTO、strip），只依賴 `serde`／`serde_json`。

## 2. 啟動與信任

1. `scripts/install.sh` 建置 `target/release/dspet-core`。
2. 複製 `gui/` → `<data>/plugins/dspet/`；複製引擎 → `<data>/plugin-data/dspet/bin/dspet-core`（Windows `.exe`）。
3. OpenCode Desktop 啟動時掃描 `<data>/plugins`（安裝層級），首次執行跳出信任確認，列出 `process` 與 `server-write` 能力。
4. `init.js` 的 `plugin.defineWindow` 執行時建立 GUI 貢獻（overlay slot、可選 `desktop-pet` aux window、右鍵選單用的 Menu 服務、設定頁、三個對話框、9 個命令、標題列按鈕、事件監聽）。
5. 引擎路徑候選順序：`ctx.options.binary` → `<App.PluginDataDir()>/bin/dspet-core` → `PATH` 上的 `dspet-core`。如果某個候選行程在送出 `ready` 前就結束，`lib/sidecar.js` 會自動嘗試下一個；全部失敗時狀態變成 `missing`／`offline`，設定頁顯示安裝說明與「重試引擎」按鈕，並彈出一次 Toast。
6. 意外結束且原本已就緒的引擎最多自動重啟 3 次（間隔遞增）；`ctx.Disposing` 時送出 `shutdown` 並 `Kill()`。

### 初始 Hello 為什麼走 `ProcessSpec.stdin`

`Process.Spawn` 是非同步的：它回傳 handle 後，Host 才在背景執行緒啟動子行程並發布 stdin pipe。若在 `Spawn()` 後立刻呼叫 `handle.Write(hello)`，會因 stdin 尚未就緒而回傳 `false`（實測）。因此 `lib/sidecar.js` 把第一個 `hello` 透過 `ProcessSpec.stdin` 傳入（Host 會等 pipe 建立後寫入），同時設 `keepStdin: true`；之後所有命令才用 `handle.Write()`。這也是為什麼 `init.js` 的 `Hello` 會攜帶 locale、時區、視窗尺寸、reduced-motion 與插件 `options`。

### stdout 重組

`ProcessHandle.Output` 傳回的是**原始位元組 chunk**（每次最多 8192 bytes，UTF-8 由 Host 保證），不是逐行事件。`lib/sidecar.js` 維護累積緩衝區，以 `\n` 切出完整 JSON 行；超過 16 MiB 防禦性清空。`dspet-core` 每批輸出後 `flush`。

## 3. 引擎迴圈

`main.rs` 的 `serve`：

- 一個獨立的 stdin reader thread 逐行讀取並送到 `mpsc` channel（EOF 送 `None`）。
- 主迴圈用 `recv_timeout(min(next_deadline - now, 1s))` 等待命令或下一個到期時間。
- 收到命令 → `handle_command(cmd, now)` → `tick(now)` → `take_outgoing()` → 寫出 JSON 行。
- 沒有命令時，在 `next_deadline()` 指定的時間醒來 `tick(now)`。截止時間由以下最小值決定：進行中動畫結束、物理模擬中（拖曳／飛行／移動）的下一帧（16 ms，約 60 Hz）、待機決策時間、氣泡到期、碎碎念時間、夢話時間、工作狀態 stale（180 秒）、待辦下一個提醒里程碑。閒置時最低喚醒頻率 1 Hz。
- `tick` 的 `dt` 上限 64 ms（主迴圈通常每 16 ms 一次；測試可一次跳時間，計時器仍會到期，物理不會爆炸）。
- `take_outgoing` 先送出佇列中的 `ai_request`／`effect`／`error`，再一次送出 dirty snapshot（`rev + 1`）。

### 寵物狀態機

`engine.rs` 的 `Mode`：

- `Idle`：播放待機循環；`next_decision_at` 到期時依權重抽：待機、轉向（東張西望）、移動、隨機分類動作（小動作 20／玩耍 20／吃什麼 16／時節 14／文字 10）。`randomActions`／`autoRoam` 關閉時只待機；`autoRoam` 預設關閉；`desktopPet=true` 時 `Config::sanitize` 強制關閉（singleton 桌面模式不走漫遊）。`chatterEnabled` 預設關閉，統一控制與工作無關的環境訊息（招呼、隨機動作台詞、夢話、自動碎碎念）；工作狀態、待辦提醒與主動互動（點擊回應、手動碎碎念）不受影響。
- `Acting { after }`：播放一次性動畫（點擊、分類動作、碎碎念、工作成功／錯誤、醒來…）。`after = Idle` 回到待機；`Resume` 在結束時呼叫 `resume_after_transient`：若工作階段仍在進行就回到工作循環，否則待機。這讓「工作時被點一下」在回應後自動回到工作動畫。
- `Moving`：在动画 lead／tail 秒內原地不動，中間以 smoothstep 移動到目標；依實際 size／462 縮放距離。
- `Dragging`：以 `SPRING_K = 300`、`SPRING_C = 28` 的過阻尼彈簧追指標目標（最多 4 個子步，每步 ≤20 ms），或 `rigidDrag`／`reducedMotion` 時直接貼齊；同時保留最近 240 ms 的指標樣本供甩出速度計算。
- `Thrown`：僅在 `allowThrow` 開啟時可進入（預設關閉）。重力 1600 px/s²、牆面／天花板／地板反彈係數 0.55、地面摩擦 3.2/s；牆面／地板撞擊速度超過門檻且不在冷卻時播放 `collisions` 撞擊動畫，動畫結束後接回拖曳懸空動畫；落地且水平速度 <20 px/s 即 `after_rest`（正規化位置、存檔拖放位置、回到工作或待機）。`flightTilt` 依水平速度傾斜 ±18°。
- `SleepStart → SleepLoop → SleepWake`：入睡／循環／醒來三段；`SleepLoop` 定時說夢話、拒絕所有互動（點擊、拖曳、說話、聊天、工作事件皆不打扰）。`SleepWake` 結束後回到工作或待機。
- `Working`：循環播放六檔工作動畫之一（thinking／working／organizing／waiting／success／error 的前四檔；後兩檔是一次性 `Acting`），頭頂 persistent 狀態氣泡；工作階段 180 秒沒有更新會自動回到待機。

氣泡（`Bubble`）隸屬於各寵物：一次性（`expires_at`）或 persistent（工作進行中）。`go_idle` 會清掉 persistent 氣泡，但保留尚未到期的非持久氣泡（例如工作成功後 10 秒內仍看得到「完成啦！」）。

### 指標事件與雙擊

`on_click`：

- 睡眠中 → 叫醒（播放 `sleep_wake` 並顯示醒來台詞）。
- 與上次點擊間隔 ≤380 ms → 視為雙擊，發出 `effect: open_chat`，不播點擊回應。
- 否則播放隨機 `clicks` 動畫、顯示隨機台詞（3.6 秒）、`after = Resume`。

`DragDown` 時記錄 `origin` 與目標；`DragMove` 以累積位移 `dx,dy` 更新目標（夾在視窗邊界內）；`DragUp` 呼叫 `on_drag_move` 後以最近 160 ms 樣本計算指標速度（位移 <12 ms 視為 0），上限 `2600 * throwPower` px/s，速度低於 120 px/s、取消、或 `allowThrow` 關閉時直接放下（不進入 `Thrown`，位置停在放開處）。

### 工作狀態同步（GUI 端）

`init.js` 追蹤**所有 session**（不限目前路由中的 session），排除子代理（有 `parentId`）與 DSPet 自己的隱藏聊天 session；以 `serverId:sessionId` 作為引擎的 `sessionId` 複合鍵：

| 伺服器事件 | 送給引擎的狀態 |
| --- | --- |
| `session.execution.started`、`session.reasoning.started` | `thinking` |
| `session.reasoning.delta` | `thinking` + 該 session reasoning block 前 ~100 字（`reasoning`） |
| `session.reasoning.ended` | `thinking`（清掉該 session reasoning 前綴） |
| `session.tool.input.started` | 記住該 session 的 tool id → 工具名（不改變狀態） |
| `session.tool.called` | `working` + shell／bash 的 `input.command` 前 ~100 字（`command`） |
| `session.tool.failed` | `working`（清掉命令前綴） |
| `session.tool.success` | `organizing`（清掉命令前綴） |
| `permission.asked`、`form.created` | `waiting` + 問題／權限內容前 ~100 字（`question`）；橙色半透明 `decision` row 催促決策 |
| `session.execution.succeeded` | `success` |
| `session.execution.failed` | `error` |
| `session.execution.interrupted` | `idle`（移除該 session row） |

- 只訂閱 `session.execution.`、`session.tool.`、`session.reasoning.`、`permission.`、`form.` 前綴，避免 `session.text.delta` 等串流高頻事件進入 JS。`session.reasoning.delta` 以 `assistantMessageID`／`ordinal` 分組、摺疊空白並只保留前 100 字（超過加 `…`），達上限後不再送更新。`session.tool.called` 用 `session.tool.input.started`（或事件本身的 `name`）辨識工具；只有 `shell`／`bash` 的 `command` 字串會送出，摺疊空白並保留前 100 字（超過加 `…`）。
- 每個 session 各自保存 `sig` 去重；`Sessions.Changed` 更新標題／狀態，第一次 snapshot 或 `workSync` 由關轉開時以 `Sessions.List({server:"*"})` 同步所有忙碌 session。`Server.OnEvent` 的每個訂閱都保留 connection handle，`ensureServerEventSubscriptions()` 在 snapshot、`Sessions.Changed`、`App.VisibilityChanged` 與 `Windows.Changed` 時檢查 `Connected` 並重新訂閱；同一時間以 `Sessions.Changed` 與每 4 秒（實際有 snapshot 時）的 `syncAllSessions(false)` 對照 `Sessions.List` 的 `busy`／`status`，作為 singleton 模式漏接 session 事件時的後備，避免寵物卡在 idle（或漏接結束事件而卡在 working）。
- Rust 的 `WorkState` 以 `HashMap<sessionId, SessionWork>` 維護各 session 狀態：`reasoning` 只在 `thinking`、`command` 只在 `working`、`question` 只在 `waiting` 生效。`sync_work_from_sessions()` 依優先序（waiting > working > organizing > thinking；沒有進行中時取最新終止 row）決定整體動畫狀態與 `work.status`；`work_rows()` 取最新 4 個 session 作為 `work.rows`，`busyCount` 為進行中 session 總數；`success`／`error` row 10 秒後自動清除。
- `waiting` row 的 kind 為 `decision`，`overlay.js` 以半透明橙底（`#ff8c00bf`）疊在與一般氣泡相同的 theme-aware `surface-2` 底層上，文字沿用一般氣泡的 theme-aware 顏色（標題 `text-strong`、正文 `text-base`、footer `text-weak`），尾尖也同步疊底；`form.created` 取各欄位 `description`（沒有則 `title`）串接，`permission.asked` 取 `message` 或 `action`＋`resources`，皆摺疊空白並截取前 100 字。
- 同一整體狀態下只更新氣泡文字，不重播工作動畫；氣泡內容由 `work.rows` 畫成單一 VStack（粗體 session title、小字級 reason／command／question 正文、最多 4 row、`busyCount > 4` 時加 footer），外框與尖角尾巴只有一組。`overlay.js` 的 `bubbleNode` 對 singleton 與 non-singleton overlay 都先呼叫 `workVstackNode`（同一份多 session 實作）；差異只在 non-singleton 有氣泡陰影、singleton 以動態 aux window 尺寸容納整組 VStack。
- 設定 `workSync=false`：GUI 清掉各 session 狀態；Rust `apply_config` 也會把進行中的工作狀態清除並讓寵物回待機。

## 4. 聊天與 AI

`lib/ai.js` 的 `ask(request)`：

1. `Server.RequestAsync("POST", "/api/session", { title: "DSPet chat", location: { directory } })` 建立暫存 session；`Sessions.SetOwner(id, { badge: "Pet", hideFromList: true })` 在它存活期間隱藏。
2. 把 Rust 傳來的 `system`、最近 `chatMemoryRounds` 輪 `messages` 與 `prompt` 組成文字，`POST /api/session/{id}/prompt`。
3. `POST /api/experimental/session/{id}/wait`（最長 180 秒）等待執行結束；再 `GET /api/session/{id}/message?order=asc&limit=100`。若 wait 不可用，退回每秒輪詢最多 150 秒。
4. 從最後一則 user 訊息之後的 assistant 訊息取出 `content` 內 `type: "text"` 片段串接；沒有的話退回最後一則非 prompt 文字。
5. `finally` 一定 `DELETE /api/session/{id}`，避免留下隱藏 session。實測成功後在 `/api/session` 列表找不到任何 `DSPet chat`。

- **對話記憶**：Rust 的 `memory.json` 保存最近 400 則訊息；`chatMemoryRounds` 只決定每次送進模型的前文輪數（0 表示不帶前文，但仍會送目前這句）。每次請求都是乾淨的暫存 session，所以模型上下文不會隨對話次數膨脹。
- **失敗退回**：AI 關閉／伺服器離線／模型錯誤 → `handle_ai_result` 把錯誤訊息放進 `chat.error`（聊天窗顯示「AI unavailable — replied locally」與原因），並以關鍵字分類的本機台詞回覆，角色仍會顯示氣泡。
- **AI 碎碎念**：`aiWhisper=true` 時週期性發出 `kind: "whisper"` 的 `ai_request`（空 history、只有 system 與提示語）；結果成功就顯示台詞與碎碎念動畫，失敗則使用本機碎碎念。預設關閉以免自動花 token。

## 5. 待辦提醒與筆記

- 待辦排序：未完成在前，到期時間升冪（無到期墊底），已完成依完成時間新到舊。
- 提醒里程碑（`latest_reminder_at`／`next_todo_deadline`）：
  - 到期前：−24h、−12h、−4h、−1h、−20m、−5m。
  - 到期後 24 小時內：每 30 分鐘（含到期當下）。
  - 到期後 1–7 天：每 6 小時。
  - 超過 7 天不再提醒；`createdAt` 之前的里程碑不補發。
  - 只在到期前 24 小時內或逾期後有下一個截止時間；`next_deadline` 會把 1 秒後的重試（若所有寵物都在睡覺）也納入，避免忙迴圈。
- 一次只讓一隻醒著的寵物說話（優先主寵），氣泡 15 秒。
- 筆記：Rust 只存資料與排序；`dialogs.js` 負責 UI。編輯器 `Changed` → 0.7 秒 debounce timer → `note_update`；切換筆記、關閉對話框、按 Done 時立即 flush。建立筆記用 `pendingCreate`，下一個 snapshot 找到新 id 後自動選取。`ui.markdown` 渲染，只允許 `http(s)` 連結交給 `System.OpenExternal`。

## 6. 為什麼是 HEVC-alpha MOV + `ui.video`

- dsh-pet 上游素材是 VP9 alpha WebM（640×360、24 fps）。在 macOS 上，OpenCode Desktop 的 `ui.video` 走 AVFoundation；AVFoundation 對 VP9 alpha WebM 不支援或會遺失透明，但原生支援 **HEVC-with-Alpha (`hvc1`)**。因此我們改用 [dsh-pet-mov](https://github.com/dsh-tauri/dsh-pet-mov) 從上游轉出的透明 MOV；MOV 若由正確保留 HEVC alpha 的播放器播放可透明，解析度是完整 640×360、24 fps，且 115 段合計 87 MiB，比先前 360×203、15 fps 的 115 段動態 WebP（104.5 MiB）更小。**但目前 OpenCode Desktop 的實際視窗播放路徑（macOS `AVPlayerItemVideoOutput`）使用 `420YpCbCr8BiPlanarVideoRange` NV12，沒有 alpha 平面，所以即時視窗播放 MOV 會把透明區畫成黑色**；headless 的 `AVAssetReader` BGRA 路徑才保留 alpha，不能拿 headless 截圖證明即時 alpha。播放時預設以 `Video.SetRate(handle, 2)` 加速到 2×（等效 48 fps）；catalog 的 `durationMs` 與移動動畫的 `leadSec`／`tailSec` 都同步縮半，確保引擎計時與畫面一致。macOS 設定頁另有 `macosMov2x` 開關（預設開啟）：關閉後 MOV 以 `SetRate(..., 1)` 播放，且引擎依 `hello.platform === "macos"` 與 `macosWebp`／`macosMov2x` 將 MOV 路徑的動畫時長與移動參數還原成 1×；WebP fallback 永遠維持 2× 封裝，不受此開關影響。
- 上游 dsh-pet-mov 目前包含 109 段；較新的 6 段（`impact_dizzy` 與 5 段吃白飯 extras）由我們用 dsh-pet 的 `scripts/encode_hevc_alpha.sh`（AVAssetWriter + `hevcWithAlpha`）從原始 WebM 補轉，與其他 MOV 同為 640×360／24 fps。
- `scripts/build_assets.py` 直接複製 `.mov` 到 `gui/assets/anim/<slug>.mov`、以 `ffprobe` 讀取 `durationMs` 並產生 `gui/data/catalog.json`。`gui/assets/preview/idle_breathe.webp` 是一張小幅動態 WebP，用於對話框插圖與影片載入／失敗時的 poster。
- 播放控制：`overlay.js` 以 `Video.Open(file, { playing, muted, loop })` 為每隻寵物維護一個原生 handle，key 為 `animToken + file`；Rust 換動畫時 `animToken` 遞增，同一段動畫重播也要換新 handle／新 node 才會從第 0 幀開始（inline `ui.video({ src })` 會依 src 重用 handle，不能這樣用）。`ui.video({ video: handle, poster })` 繪製，並把 `Video.State(handle).status` 放進 overlay memo 的 version，載入完成／失敗時重繪。換到下一段動畫時，舊的影片 handle 或 WebP `ui.image` 會留在畫面上，直到新的 handle／圖片 decode 完成（狀態進 overlay memo version，包含 pending 目標的載入狀態）才切換；初次載入或失敗才用 `assets/preview/idle_breathe.webp` 佔位，避免換動畫時寵物先消失再出現。
- **跨平台分流**：Rune `ui.video` 在 macOS 是 AVFoundation、Windows 是 Media Foundation、Linux 是 GStreamer；HEVC-alpha MOV 只有 macOS 原生支援。Rune 的 `ui.image` 動畫解碼支援 GIF／WebP／APNG（AVIF 只支援 still，`avis` 序列會被原生解碼器拒絕；JXL 動畫只畫第一幀）。因此 `App.Platform === "macos"` 且 `config.macosWebp` 為 false 時走 `ui.video` + `.mov`；其餘平台（或 macOS 使用者保留 `macosWebp: true`）走 `ui.image` + 同資料夾的 `.webp` fallback。因為目前 OpenCode 即時播放器會讓 MOV 黑底，`macosWebp` 在**所有 macOS** 預設為 true（WebP）；設定頁只在 macOS 顯示這個選項，使用者可在已修正 alpha 的宿主上手動關閉改用 MOV（不重啟即時生效）。WebP fallback 由 `build_assets.py --webm-source` 從上游 640×360、24 fps WebM 每 4 幀選 1 幀（6 fps 取樣），再以 12 fps 時間戳封裝（2× 速率、總長度減半），`scale=640:360`、`-q:v 30`，alpha 保留。GUI 以 catalog 的 `webp` 欄位（或把 `.mov` 副檔名換成 `.webp`）找到對應檔案。

## 7. GUI 渲染細節與宿主 quirk

- **Overlay**：`ctx.AddSlot({ at: "window.overlay" })`。回傳 `ui.box({ w: "full", h: "full" })`，子節點用 `pin: { left, top }` 絕對定位。空白的 root 沒有事件處理器，宿主會讓空白處的指標事件穿透到下面的視窗介面。
- **動畫素材 catalog**：`gui/data/catalog.json` 由 `scripts/build_assets.py` 產生；每段動畫除 `file`／`webp`／`durationMs` 外另含 `hitRows`（16×12 格、每列 4 位十六進位 bitmask，代表該段 WebP fallback 所有影格 alpha 聯集），供桌面寵物計算透明穿透的剪影 hit region；無 `hitRows` 或載入失敗時退回整個寵物矩形。
- **獨立桌面寵物窗**：設定 `desktopPet=true` 且 `visible=true` 時，`init.js` 以 `capabilities=["…","windows"]` 的 `ctx.AddWindow("desktop-pet", { transparent, frameless, alwaysOnTop, resizable:false, clickThrough:false })` 註冊 aux window（預設 460×620 只是初始值，`minWidth`／`minHeight` 64）。`Windows.Displays()` 回傳物理像素，定位前用 `display.scale` 換算成 logical points。啟用期間 `window.overlay` slot 回傳 null，避免出現兩隻；`visible=false` 時關閉 aux window。桌面模式把引擎 viewport 設為主要螢幕工作區的 logical 尺寸；引擎的寵物座標就是工作區座標。aux window 改為**內容驅動的動態尺寸**：`desktopContentMetrics` 以目前寵物尺寸加上 18° 旋轉包圍盒餘裕、8 px 邊距、頂部 32 px 與底部 36 px（容納懸停名牌）為底，依目前氣泡（`overlay.desktopBubbleSize`，與實際渲染同一組量測公式）加上氣泡高度 + 54 px 的頂部安全區，依桌面右鍵選單（`menu.desktopMenuSize`，root 與目前子頁較高者 + 16 px）加大；`desktopGeometryForPet` 讓視窗水平置中於寵物、底邊錨定在寵物底部下方安全邊界（正中下邊界 anchor），換算視窗位置與 `desktopLocal`（aux window 內的實際寵物左上角）；貼近工作區邊緣而被 clamp 時仍讓寵物在視窗內滑動。所有 `Windows.Open` 都明確帶目前 `width/height`（宿主未帶尺寸時會回退到 spec 的 460×620）。為避免官方宿主在每次 `Windows.Open` 更新時搶走焦點，`syncDesktopPet` 只在桌面寵物 aux window 持有焦點時才送出尺寸／位置更新；未聚焦時（例如使用者在主視窗輸入或切到其他 app）氣泡等內容變更只會重繪目前視窗、暫緩 resize，等 `Windows.Changed` 回報 aux window 重新聚焦時再套用。桌面選單點擊位置以相對寵物左上角儲存，視窗 resize／移動後選單仍錨定同一螢幕位置；拖曳中凍結 resize，放開後才依新內容重算。`overlay.js` 把 `desktopLocal` 套到主寵物繪製座標並納入 Memo version，`desktopLocal` 或引擎 snapshot 改變時重繪；因此引擎物理的彈簧拖曳、甩出物理、飛行傾斜與拋擲力度都套用到 singleton；自主漫遊（`autoRoam`）在桌面 singleton 模式強制關閉。桌面拖曳期間**不送 `drag_move` 給引擎**：任何 sidecar 回覆都會執行 JS，而安裝型插件是 legacy redraw（任何 script execution 都會讓宿主重建 aux window），太快多次重建會令 Rune 取消握持拖曳；因此 `init.js` 在每個 Move 直接以與引擎相同的彈簧係數（`K=300`、`C=28`，`rigidDrag`／`reducedMotion` 時直接跟隨）在 JS 模擬拖曳位置、累積指標樣本算放開速度，並以 `Windows.Open` 直接移動 aux window（畫面滯後限制在 aux window 的寵物邊距內，確保指標不離開視窗；aux window 被工作區邊緣夾住時同步滑動 `desktopLocal` 並 `uiChanged.Fire()`，讓縱向／橫向拖曳都能到達整個工作區）。JS 拖曳模擬也以相同的 `sim.vx` 計算拖曳傾斜（`targetRot = clamp(sim.vx / 95, -7, 7)`、`rotate += (targetRot - rotate) * min(dt * 12, 1)`；`rigidDrag`／`reducedMotion` 的目標為 0），與非 singleton 的 `step_dragging` 一致；`overlay.js` 以 `env.desktopPetRotate()` 覆寫桌面寵物的 `rotate` 並納入 Memo version，傾斜或 `desktopLocal` 改變時以 `uiChanged.Fire()` 局部重繪 aux window。放開時 `drag_up` 帶 `snap: true`、`dx/dy`（JS 視覺位置相對拖曳起點）與 `vx/vy`（指標速度），引擎據此把寵物放到放開位置並套用 `throwPower` 上限、進入 `Thrown` 與 `flightTilt`。Rune 在 macOS 每幀只遞送最新一個合併後的指標位置，直接送累積位移不會重複加總。桌面窗的右鍵選單以 `menu.js` 在 aux window 內自繪（同一份 catalog 的項目、動畫子選單以點擊進入／返回、可捲動），因為宿主 `Menu.OpenAsync` 的 drawn menu／`NSMenu` 錨定在主視窗 view，無法畫在主視窗範圍之外的桌面寵物旁；桌面選單因此沿用 app 的 `menu-v2` 樣式 token（panel `surface-1`／radius 6、28 pt rows、pl 12／pr 6、label `text-chrome` 13/16 tracking -0.04、16 pt `icon-strong` icons、`surface-selected` highlight、hairline separators），並需要宿主 aux window 同步父視窗的 Text rendering mode 與 UI font families（OpenCode host 的 `aux_windows` 在建立與每次 `render_entry` 更新時傳遞 `FontSmoothing` 與 families），否則 LowDPI 下會套用宿主預設的 CoreText smoothing，與主視窗文字不一致；選單點背景或桌面窗失焦即關閉，選取後才呼叫 `runMenuAction`；native 與桌面選單都有「改用獨立桌面寵物視窗／顯示在 OpenCode 視窗內」切換項目（`toggle-desktop-pet`，送 `patch_config` 切換 `desktopPet`）。桌面選單另有「叫出 OpenCode 視窗」項目：macOS 會先暫時關閉 desktop pet 的 aux window（`suspendDesktopWindowForShow` 設定抑制旗標、呼叫 `Windows.Close`，同時關閉桌面選單），再用 `Process.Spawn("/usr/bin/open", ["-b", bundleId])` 走 AppKit reopen 路徑，讓最小化或隱藏的主視窗被還原並帶到前景（bundle id 依 `App.Channel`：穩定版 `ai.opencode.desktop`、dev `ai.opencode.desktop.dev`、beta `anomaly.opencode-rune.beta`、local `ai.opencode.desktop.local`）；aux window 本體是可見視窗，若不先關閉，AppKit 會認為 app 已有可見視窗而不還原最小化的主視窗。150 ms 後再送 `<scheme>://console/authorized?window=dspet-bring-front` 作為自訂 bundle id 版本的後備（scheme 依 `App.Channel` 選 `opencode`／`opencode-rune-beta`／`opencode-local`），450 ms 後清除抑制旗標並以原本的 `desktopPos` 重新開啟 aux window；僅送 deep link 不會把最小化視窗叫出來。Windows／Linux 則用 `cmd /C start`／`xdg-open` 開同一個 deep link。OpenCode 同程序內以 `Store.Memory("desktopLeader")` 選 leader：第一個視窗在槽位為空時寫入一次自己的 `thisWindowId` 取得 leader，之後只監聽 `Changed`，不週期性覆寫時間戳（每次 Store 寫入都會讓透明 aux window 重繪而閃掉一格畫面）；`ctx.Disposing` 時若自己仍是 leader 就清空槽位，其他視窗收到清空事件後立刻接手，只有 leader 開窗，非 leader 或關閉桌面模式時關閉。aux window 是父視窗附屬視窗（父視窗隱藏／關閉／插件停用時跟著消失），仍受 `windows` capability 與宿主 aux window 生命週期限制。透明 aux window 的逐區 click-through 依賴宿主（OpenCode Desktop）：透明視窗渲染時，plugin runtime 會把含 pointer handler 的節點註冊為 Rune 原生 hit region，aux window 以全域 desktop pointer 觀測切換 OS 的 click-through（游標在 hit region 內才接收輸入、按住拖曳期間保持捕獲直到放開；沒有已知視窗位置或 pointer 時維持一般視窗）。因此寵物只把 `hitRows`（16×12 alpha cell 遮罩，由 `build_assets.py` 從 WebP fallback 以 `ffmpeg alphaextract` 產生並存進 catalog）聯集出的不透明格列轉成透明的 `ui.box` hit 區（拖曳中凍結按下時的動畫遮罩，避免 Rune 因節點路徑消失取消握持拖曳）；桌面視窗與 OpenCode 視窗內（non-singleton）的 overlay 都用同一組剪影 hit boxes，寵物 bounding box 內外的純透明像素、空白視窗區域都不再攔截點擊，點擊寵物剪影才觸發點擊／拖曳／懸停。浮層氣泡／名牌沒有 pointer handler，因此也不會攔截底下的視窗；桌面選單列有 `onPress` 才會被註冊為可點擊區域。桌面窗內的氣泡與名牌不使用 `shadow` preset：Rune 在透明 aux window 會把陰影外框畫成一圈累贅的 outline，因此只保留圓角邊框與 canvas 尾巴；非桌面 overlay 模式則保留氣泡 `floating`／名牌 `raised` 陰影。寵物的陰影由 `config.petShadow` 選擇，預設 `blob` 使用 d116001 的腳下 canvas 徑向漸層團影（`petShadowNode`）；`drop` 在 `ui.video`／`ui.image` 加上 `shadow: "floating"`，其正常顯示取決於 OpenCode 官方是否修復對應的 GitHub issue（`anomalyco/opencode#76947`：讓宿主依媒體 alpha 剪影投影；尚未修復前可能不顯示或忽略該 prop）；`none` 不畫寵物陰影。三種選項都不影響訊息氣泡陰影；桌面 aux window 內一律不畫寵物陰影，以免在視窗邊緣被裁切。DSPet 不再依 `ctx.contract` 猜測宿主是否支援 `drop`，設定頁的說明直接指向該 issue。
- **`ui.frame` 的 `onDrag` quirk（contract 1.22／1.23 宿主實作）**：`ui.frame` 支援 `onContextMenu`，但其 Rust builder（`frame_inner`）漏接 `onDrag`；`ui.box` 的標準 prop pass 支援 `onDrag` 但沒有 `onContextMenu`。解法：外層 `ui.frame` 只負責 `rotate`／`scale`／`onContextMenu`，內層 `ui.box({ w:"full", h:"full" })` 負責 `onPress`／`onDrag`／`onHover`。兩者用同一個 pet rect；右鍵事件由內層冒泡到外層。
- **氣泡**：`estimateBubble` 估計文字換行（CJK 全形逐字、拉丁以單字＋詞尾空白計寬）決定寬高。padding 分兩級：單行維持 `padX 12 / padY 8 / 藍點 leading 12 / gap 8`；`probe.lines > 1` 的真正多行氣泡改用 `padX 18 / padY 12 / 藍點 leading 16 / gap 10`，氣泡並加寬相同幅度以維持原本斷行。預設放在寵物上方，若上方空間不足（`aboveTop < safeTop`，避開頂部 chrome）就放下方，仍不足才夾在視窗內。氣泡由「圓角卡片本體 + `ui.canvas` 畫出的尖角尾巴」組成：尾巴依氣泡與 pet 在容器內的相對位置決定朝上／下／左／右，錨點跟著 pet 中心（避開圓角並在氣泡被邊界夾住時仍指向 pet），描邊與本體相連且填色跟隨氣泡 kind；文字寬度為 `bubbleW - padSum - 2`（`padSum = dotLead + padX + dotSpace`），避免 Rune 文字量測超出氣泡。
- **懸停名牌**：`hoverChanged` signal 更新 Memo version；名牌顯示名字 + 狀態（working／thinking／waiting／sleeping／dragging）。
- **避免抖動**：overlay Memo key 只用 `state.rev`、視窗尺寸、hover 版本、drag 版本、影片／圖片狀態（含待切換動畫的載入狀態）與桌面選單版本；拉動時 `state.rev` 每個物理 snapshot 增加，宿主重建樹但 macOS 的 `ui.video` handle 與非 macOS 的 `ui.image` 都不含位置（只有 `animToken` 變更才換 handle／重播），所以動畫不會重新開始。
- **動畫子選單**：`menu.js` 直接讀 `gui/data/catalog.json`，分成 Basics／Movement／Whispers／Work status／Balance／Sleep／Special 與五個隨機分類；標題依 `I18n.Locale().id` 選中文原名或英文 `labelEn`。

## 8. 持久化與併發

- 所有寫入都是原子性的：寫入 `.name.tmp` 後 `rename` 覆蓋。`config.json` 同時保存 `config` 與主寵上次拖放位置 `position`；`reset_position` 清除 `position`。
- 每個 OpenCode 視窗各有一個引擎行程；多視窗時 JSON 檔案沒有跨行程鎖，最後寫入者勝。桌面寵物窗的 singleton leader 只在同一個 OpenCode 程序內以 `Store.Memory` 選舉；多個 OpenCode 程序仍各自可能開一個桌面窗。
- 首次 `Hello` 的 `options` 與 `config.json` 合併，之後設定頁改動以 `patch_config` 即時送到引擎；`config.sanitize()` 會把數值夾回合法範圍、過濾控制字元、限制人設長度 2000 字元。
- `store.rs` 對損壞 JSON 容錯：記錄警告並以空資料啟動，不會讓引擎崩潰。

## 9. 安全性

- 插件宣告 `process`（啟動引擎）、`server-write`（AI 暫存 session 的建立／prompt／刪除）與 `windows`（`desktopPet` 的可選透明置頂桌面視窗）。沒有 `network`、`workspace-write`、`terminal`、`secrets`、`clipboard-read`。
- 引擎只讀寫 `--data-dir` 下的 JSON 檔，不存取工作區或其他路徑。
- 所有使用者文字（聊天、待辦、筆記、人設、名字）在進入氣泡前會去除控制字元並截斷（氣泡 240 字元）；AI prompt 中的人設上限 2000 字元；筆記 Markdown 連結只放行 `http(s)`。
- AI 暫存 session 標題固定為 `DSPet chat`，不帶任何憑證；模型呼叫本身沿用 OpenCode 伺服器現有的 provider 認證。
- 插件資料夾中的 `assets/`（MOV、WebP）與 `bin/dspet-core` 不在 OpenCode 的插件原始碼信任雜湊內；只從可信任的倉庫／安裝腳本安裝。
