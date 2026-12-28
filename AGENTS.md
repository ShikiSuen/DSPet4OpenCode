# AGENTS.md — DSPet4OpenCode 開發協作指引

本專案的工作語言、文件與回覆一律使用 **zh-Hant-TW（台澎金馬繁體中文）**；程式識別字、API 名稱與終端指令保持原文。

## 專案定位

DSPet 是 **OpenCode Desktop 專用的鯨魚娘（whale-maid）寵物 addon**：

- `crates/dspet-core/`：Rust 引擎（lib + `dspet-core` sidecar binary）。負責模擬、物理、動畫排程、工作狀態、氣泡、待辦提醒、筆記、聊天記憶、AI 請求編排與 JSON 持久化。
- `gui/`：OpenCode GUI plugin（CommonJS `.js`，契約 1.22，`plugin.toml`）。只負責原生渲染、主機服務整合與設定／對話框 UI。
- `scripts/`：`build_assets.py`（dsh-pet-mov HEVC-alpha MOV → `gui/assets/anim/*.mov`；另用 dsh-pet WebM 轉 640×360／6 fps／q30 WebP fallback → `*.webp` + catalog）、`install.sh`、`uninstall.sh`。
- `docs/`：`ARCHITECTURE.md`、`PROTOCOL.md`、`plugin.schema.json`、截圖。

開始改動前先讀：`README.md` → `docs/ARCHITECTURE.md` → 相關原始碼。協議／資料格式改動另讀 `docs/PROTOCOL.md`。

## 工作方式

- 交付完整、可驗證的成果；回報你做了什麼、為何這樣做、做了哪些取捨。不要每步都問「要不要我做 X」。
- 只有**真正無法判定的歧義**才停下來問；可逆的實作細節直接做，錯了再改。
- 沒有明確要求，不改使用者的全域 OpenCode profile（包含 `scripts/install.sh` 的預設目標）。驗證一律用隔離的 `RUNE_DIRS_ROOT` 或 `--data-dir`。
- 不動 `git push`、`--amend`、`rebase`；commit 只在使用者要求或既有工作流程明確允許時做。

## 常用指令

```sh
cargo fmt --all -- --check
cargo fmt --all
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace                 # 目前 37 lib + 1 CLI 整合測試 = 38
cargo build -p dspet-core              # debug binary
cargo build --release -p dspet-core    # release binary（約 700 KB）
target/debug/dspet-core demo --locale zht --width 1400 --height 900
node --check gui/init.js gui/lib/*.js  # 逐檔執行；Node 只用來做語法檢查，不是執行期依賴
scripts/install.sh --data-dir "$RUNE_DIRS_ROOT/data/rune-opencode"   # 隔離安裝測試
```

- Rust 版本：edition 2021，只依賴 `serde`、`serde_json`；不要引入 async runtime 或大型 crate，除非有明確理由。
- GUI plugin 不經 bundler、沒有 npm 依賴：CommonJS `require("./lib/...")`，ES2021，不要用 ESM `import`／`export`。
- 重新產生動畫素材（需 `ffmpeg`／`ffprobe`；通常不需要，`gui/assets/anim/` 已提交）：

  ```sh
  python3 scripts/build_assets.py --source /path/to/dsh-pet/dsh-pet/assets/webm --out gui
  ```

## 架構速查

```text
gui/init.js
  ├─ lib/sidecar.js   Process.Spawn("dspet-core serve")、JSON-lines 收送、候選路徑重試
  ├─ lib/overlay.js   window.overlay：寵物、氣泡、懸停名牌、pointer 事件
  ├─ lib/menu.js      右鍵原生選單（含 115 段動畫分類子選單）
  ├─ lib/settings.js  Settings → DSPet 設定頁（全部控制送出 patch_config）
  ├─ lib/dialogs.js   聊天 / 待辦 / 筆記對話框與編輯器 debounce 自動儲存
  └─ lib/ai.js        暫存隱藏 session → prompt → wait → message → DELETE
            │ stdin（Command）                ▲ stdout（Outgoing）
            ▼                                 │
crates/dspet-core/src/main.rs   stdio reader thread + timeout 迴圈
  ├─ engine.rs     Engine：狀態機、物理、提醒、快照（主要邏輯都在這）
  ├─ catalog.rs    include_str!("../../../gui/data/catalog.json")
  ├─ config.rs     Config 預設值、sanitize、patch 合併
  ├─ content.rs    en / zh-Hant / zh-Hans 台詞、人設、system prompt、離線回覆
  ├─ protocol.rs   Command / Outgoing / Snapshot 型別
  ├─ store.rs      config.json / todos.json / notes.json / memory.json 原子寫入
  └─ rng.rs        splitmix64（測試可重現）
```

- **狀態唯一來源是 Rust 引擎**。GUI 只快取最新 `snapshot` 並畫出來；不要把寵物狀態、待辦、筆記或聊天記錄改存在 JS 端（dialog 的暫時編輯狀態除外）。
- `Engine` 內部的時間一律由參數傳入（`handle_command(cmd, now)`／`tick(now)`）；除了 `Engine::open`／`unix_ms` 之外不要直接呼叫 `SystemTime::now()`，這樣 `Engine::new_headless` 測試才能完全決定性。
- 新增命令／事件時：同步更新 `protocol.rs`、`engine.rs`、`docs/PROTOCOL.md`，並補測試。
- 快照欄位一律 camelCase（`#[serde(rename_all = "camelCase")]`；Command enum 用 `rename_all_fields = "camelCase"`）。

## 不可退化的關鍵設計（踩過的坑）

1. **sidecar 初始 `hello` 必須走 `ProcessSpec.stdin`**
   `Process.Spawn` 是非同步的；回傳後立刻 `handle.Write()` 可能回 `false`（stdin 尚未就緒），導致 Hello 遺失、引擎不輸出任何東西。`lib/sidecar.js` 把第一個 Hello 放進 `ProcessSpec.stdin` 並設 `keepStdin: true`；後續命令才用 `Write()`。不要改回「Spawn 後立刻 Write Hello」。

2. **`Process.Output` 是原始 chunk，不是逐行事件**
   每次 callback 最多 8192 bytes，可能切在 JSON 或 UTF-8 字元中間。`lib/sidecar.js` 必須保留 buffer、以 `\n` 切行；不要假設一個 chunk 就是一行。

3. **`view.Memo` 內畫 `ui.image`／`ui.video` 必須把狀態放進 memo version**
   Rune 的 `Images.Load/State` 與 `Video.Open/State` 都是非同步；若 Memo version 只有 `state.rev`，載入完成不會使 memo 失效，寵物會隱形或停在 poster。`overlay.js` 把影片 handle 的 `Video.State(handle).status`（或 fallback 圖片 `Images.State(id).status`）放進 version；`ui.image` 用 `image: handle`（不是 `src`）。聊天頭像、空白插圖、筆記插圖也同理。
   `overlay.js` 自己管理每隻寵物的 `Video.Open` handle：以 `animToken + file` 為 key，換動畫先 `Video.Release` 舊 handle 再開新的，不能直接用 inline `ui.video({ src })`——inline handle 依 src 快取，同段動畫重播不會歸零，且累積超過 32 個 src 會失敗。

4. **`ui.frame` 不支援 `onDrag`（host contract 1.22/1.23 實作）**
   `frame_inner` 漏接 `onDrag`；`ui.box` 支援 `onDrag` 但沒有 `onContextMenu`。所以寵物用**外層 `ui.frame`**（`onContextMenu`、`rotate`、`scale`、`role`、`label`）包**內層 `ui.box`**（`onPress`、`onDrag`、`onHover`、填滿 frame、內含 `ui.video` 或 fallback `ui.image`）。Headless 腳本點擊／拖曳請用內層 key `dspet-hit-main`，不要用 `dspet-pet-main`。

5. **Viewport 更新必須在引擎 ready 後重送**
   Overlay 第一次 render 可能早於 sidecar stdin 就緒，`viewport` 命令會被丟棄，引擎就停留在預設 1600×1000（寵物會被 JS clamp 到右邊緣、margin 消失、視窗大於 1600 時不能走過去）。`init.js` 在收到 `ready` 時呼叫 `sendViewportNow()`；改 sidecar／ready 流程時不可移除。

6. **設定頁與即時控制用 `patch_config`，不是完整 `set_config`**
   完整設定由 snapshot 提供；若短時間內連續改兩個設定，用舊 snapshot 組 full config 會把前一個改動覆蓋掉。`applyConfig(patch)` 一律送 `{type:"patch_config", patch}`；只有引擎的 `set_config` 留給外部完整替換。

7. **AI 暫存 session 一定會刪除**
   `lib/ai.js` 每次請求：建立 → `Sessions.SetOwner(id, { hideFromList: true, badge: "Pet" })` → `POST /api/session/{id}/prompt` → `POST /api/experimental/session/{id}/wait` → `GET /api/session/{id}/message?order=asc&limit=100` → `finally` 裡 `DELETE /api/session/{id}`。不要改成累積的長駐 session（上下文會膨脹、殘留垃圾 session）。GET message 必須指定 `order=asc`，`extractReply` 才能正確取「最後一則 user 之後的 assistant 文字」。

8. **素材與目錄是產物，不要手改**
   `gui/assets/anim/*.mov`、`gui/assets/anim/*.webp`、`gui/assets/preview/idle_breathe.webp`、`gui/assets/sound/click.wav`、`gui/data/catalog.json` 由 `scripts/build_assets.py`／dsh-pet／dsh-pet-mov 產生。改動動畫設定要改腳本再重跑，不要只改 catalog 或手動加檔。原始素材是 dsh-pet 與 dsh-pet-mov 的 `whale-maid`（MIT），保持 `THIRD_PARTY_NOTICES.md` 準確。

9. **插件資料夾的限制**
   OpenCode 掃描插件資料夾時只保留 `plugin.toml`、JS/TS、JSON、HTML、CSS、WGSL、`icons/**/*.svg`，單檔 ≤2 MiB、總計 ≤16 MiB；但 `Images`／`Audio`／`Process` 會從 plugin 資料夾的 `assets/`、`bin/` 直接讀取非 kept 檔。此 addon 依賴**本地資料夾安裝**（`<data>/plugins/dspet` 或 `--plugin-dir`），且這些二進位／媒體檔不在 OpenCode 插件信任雜湊內。不要試圖把 `bin/` 打包進 npm 風格插件；維持 `scripts/install.sh` 的本機建置／複製流程。

10. **預設位置與氣泡安全區**
    `Config` 預設 `marginY = 180`、`marginX = 28`；`overlay.js` 氣泡上方安全區 `safeTop ≈ 44`（視窗高度 6%）。這是為了避開 OpenCode 標題列、頁首與分頁列；不要隨意改回 dsh-pet 的 100，否則寵物與歡迎氣泡會壓到視窗 chrome。寵物本體可被拖到視窗任何位置，氣泡上方不足時自動改放下方。

11. **宿主 UI 文字寬度與氣泡 padding**
    `ui.text` 在 `ui.row` 內若沒有固定寬度，`wrap: true` 仍可能單行溢出；氣泡文字有 `w: bubbleW - padSum - 2`（`padSum = dotLead + padX + dotSpace`）。`estimateBubble` 必須把詞尾空白計入，否則 Latin 字寬會被低估、短句提早折行而右側留白過多。氣泡 padding 分兩級：單行 `padX 12 / padY 8 / dot lead 12 / gap 8`；真正折行的多行氣泡才用 `padX 18 / padY 12 / dot lead 16 / gap 10` 且加寬補償，維持既有斷行。改完用 `--tree` 檢查 `overflow:` 警告與 `bubble-body`／`bubble-text` 的 rect（`warnings` 內含 `dspet` 的項目應為 0）。

12. **思考氣泡的 reasoning 前綴**
    GUI 已訂閱 `session.reasoning.` 前綴，會收到 `session.reasoning.delta`；`onSessionEvent` 以 `assistantMessageID:ordinal` 分組累積、摺疊空白並只留前 100 字（超過加 `…`），透過 `work` 命令的 `reasoning` 欄位送給引擎。`session.text.delta` 仍不訂閱。Reasoning block 結束、工具開始、路由切換、`workSync` 關閉都要清掉 `reasoning` 狀態。Rust 只在 `WorkStatus::Thinking` 使用 `WorkState.reasoning` 當 persistent 氣泡文字；更新 reasoning 只換氣泡（`update_work_bubble`），不可呼叫 `enter_work_loop` 重播工作動畫。

13. **動畫格式：macOS MOV ×2 + 其他平台 WebP ×2；不是 AVIF**
    `gui/assets/anim/*.mov` 是 640×360／24 fps 的 HEVC-with-Alpha，macOS 透過 `ui.video` + `Video.SetRate(handle, 2)` 以 2×（等效 48 fps）播放；`gui/assets/anim/*.webp` 是同解析度、每 4 幀抽 1 幀（6 fps 取樣）、以 12 fps 時間戳播放（2×、時長減半）、q30 的 animated WebP fallback，非 macOS 透過 `ui.image` 播放。catalog 的 `durationMs`（以及 `moveParams.leadSec`／`tailSec`）都已依 2× 縮半，`fps` 為 48、`webpFps` 為 12。分流由 `env.useVideo()` 決定：只有 `App.Platform === "macos"` 且 `config.macosWebp !== true` 才走 MOV（macOS 設定頁的 `macosWebp` 開關；Rust 在**所有 macOS** 預設 true 因為目前 OpenCode 即時視窗用 NV12 播放影片、沒有 alpha，MOV 會黑底；其他平台固定 WebP）；MOV 的 `macosMov2x` 開關（預設 true，只影響 MOV）控制 `Video.SetRate(1|2)`，Rust 依 `hello.platform` + `macosWebp` + `macosMov2x` 決定動畫有效時長倍率（1× MOV 時 catalog 的 2× 時長還原成 2 倍、`leadSec`／`tailSec` 同步乘 2；WebP 永遠維持 2× 封裝不受影響）；WebP 路徑來自 catalog 的 `webp` 欄位（找不到則把 `.mov` 改成 `.webp`）。`assets/preview/idle_breathe.webp` 只做對話框插圖與 macOS 影片載入 poster。**不要用 headless 截圖判定 macOS 即時影片透明**：headless 走 `AVAssetReader` BGRA 會保留 alpha，即時視窗走 `AVPlayerItemVideoOutput` NV12 沒有 alpha、MOV 會黑底；近期預設維持 WebP，等宿主播放器修正 HEVC alpha 後再考慮把 Apple silicon 預設改回 MOV。Rune `ui.image` 的動畫解碼只支援 GIF／WebP／APNG（AVIF 只支援 still、`avis` 序列會被拒絕；JXL 動畫只畫第一幀），所以不要改回 AVIF。

14. **繁簡／英文三套 catalog 必須同 key**
    `gui/locales/en.json`、`zht.json`、`zh.json` 的 key 集合必須完全相同。新增 UI 字串要同時補三語；`t()` 找不到 key 會退回英文。宿主語言 id 是 `en`／`zh`／`zht`，引擎送到 `hello.locale` 的則是 BCP47 tag（`zh-Hant`／`zh-Hans`）；`content::Lang::resolve` 兩者都吃。

## 測試與驗證

### Rust

- 改 `engine.rs`／`config.rs`／`protocol.rs`／`store.rs`：至少跑 `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`。
- 物理、提醒里程碑、AI whisper、workSync 關閉、持久化重開、CLI JSON-lines 都要有測試覆蓋；新行為要加測試，不要只靠手動截圖。
- `crates/dspet-core/tests/cli.rs` 用 `env!("CARGO_BIN_EXE_dspet-core")` 真的開子行程；注意 `hello.now` 要傳真實 epoch ms（與引擎迴圈的 `unix_ms()` 一致），否則歡迎動畫會被判定早已到期。

### Headless GUI 驗證（macOS；以下為這台 Mac 的 OpenCode.app 路徑，其他機器請自行替換）

```sh
R=/private/var/folders/.../dspet-test          # 任何隔離目錄
mkdir -p "$R/data/rune-opencode/plugin-data/dspet/bin" "$R/shots"
cp target/release/dspet-core "$R/data/rune-opencode/plugin-data/dspet/bin/dspet-core"

RUNE_DIRS_ROOT="$R" /Applications/OpenCode.app/Contents/MacOS/OpenCode \
  --plugin-dir "$PWD/gui" \
  --fixture /Applications/OpenCode.app/Contents/Resources/fixture.json \
  --live --realtime --at 2.0 \
  --snap "$R/shots/snap.png" --tree "$R/tree.json"
```

- `--realtime` 是必要的：虛擬時鐘跑太快時，sidecar 非同步 Hello／snapshot 會來不及；`--tree` dump 可以檢查元素 rect、`text`、`warnings` 與 `overflow`。
- 隔離 root 下的 `App.PluginDataDir()` 是 `<root>/data/rune-opencode/plugin-data/dspet`；sidecar 候選路徑是那裡面的 `bin/dspet-core`，找不到才退到 PATH。
- 點擊 / 拖曳 / 鍵盤可用 `--script file.json`：`{"t":1.2,"type":"click","key":"dspet-hit-main"}`、`{"type":"drag","key":"dspet-hit-main","dx":-320,"dy":90,"dur":0.5}`、`{"type":"double-click","key":"dspet-hit-main"}`、`{"type":"type","text":"hello","every":0.02}`、`{"type":"key","name":"Enter"}`。
- 想直接驗證設定頁／對話框，可把 `gui/` 複製到暫存目錄，在 `sidecar.start()` 前暫時插入 `task.delay(0.5, () => { Layout.OpenSettings("dspet"); });` 或 `Dialog.Open("notes")` 等；**不可把測試注入留在 repo 的 `gui/`**。
- 真實 AI 聊天驗證：省略 `--fixture`、加 `--live`（會連到共享 OpenCode 伺服器，建立一個 `DSPet chat` 暫存 session 並花一次模型 token，最後刪除）。除非使用者知情，日常驗證優先用 fixture 走本機 fallback。
- 常用 tree key：`dspet-pet-main`（外框）、`dspet-hit-main`（內層可點區）、`bubble-text`、`dspet-visible-switch`、`dspet-name-input`、`dspet-notes-new`、`dspet-note-body`、`dspet-note-create`、`dspet-todo-input`、`dspet-todo-add`。

### 檔案與授權

- 不要提交 `.DS_Store`、`target/`、測試截圖原檔（除非更新 `docs/screenshots/` 的正式文件圖）。
- `docs/plugin.schema.json` 是從 OpenCode 2.6.7 複製的 schema 參考；若目標宿主契約升級（例如 1.23→1.24）請同步更新並在 `docs/ARCHITECTURE.md` 記錄。

## Git、清理與邊界

- **`target/` 可能長到數百 MB 以上，且永遠不進版控**（`.gitignore` 已列 `/target/`、`**/target/`）。長時間工作時，在清理前先做 WIP commit 固定成果：

  ```sh
  git add -A && git commit -m "wip: ..."
  rm -rf target
  ```

  不要把 `target/` 用 `git add -f` 加入；交付前確認 `git status --short` 乾淨、`du -sh .git` 沒有異常腫脹。
- Commit 訊息用 conventional 風格：`type(scope): summary`，type 為 `feat`／`fix`／`docs`／`chore`／`refactor`／`test`；scope 可省。`git push` 是使用者專權。
- 刻意不做的功能（除非使用者明確要求，不要「順手」補上）：語音 TTS／麥克風、餘額查詢、天氣、系統通知、系統托盤／桌面透明置頂窗、自訂 pet pack、吃白飯互動玩法、跨視窗共享寵物引擎。`README.md` 的對照表是範圍基準。
- 素材授權：角色動畫與點擊音效來自 dsh-pet（MIT，Copyright (c) 2026 PC2005-cloud）；保持 `LICENSE`、`THIRD_PARTY_NOTICES.md` 與 README 的標註。
- 不要把真實個資、憑證、API key、session id 或使用者本機絕對路徑寫進原始碼、測試、截圖或文件；headless 範例路徑用 `$R` 佔位。
