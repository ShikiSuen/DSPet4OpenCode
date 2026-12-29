# DSPet4OpenCode 🐳

**OpenCode Desktop 專用的鯨魚娘（whale-maid）寵物 addon — 用 Rust 重寫的桌面寵物引擎 + 原生 GUI 插件。**

DSPet 把 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 的 `whale-maid`（鯨魚娘）素材與玩法帶進 OpenCode Desktop 的視窗裡：一隻會呼吸、會撒嬌、可以被拖著甩來甩去、陪你寫程式、跟你聊天、幫你記待辦與筆記的 Q 版鯨魚娘。核心模擬、動畫排程、物理、待辦提醒、筆記、聊天記憶與 AI 請求全都由 Rust 引擎（`dspet-core`）負責；OpenCode 的 GUI 插件只負責原生渲染、主機整合與設定介面。

![鯨魚娘寵物與點擊回應](docs/screenshots/pet-click.png)

> 素材來自 dsh-pet 的 `whale-maid` 預設角色（MIT License，見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。

---

## 特色

- **115 段 dsh-pet 動畫**：macOS 使用 dsh-pet-mov 的 HEVC-with-Alpha MOV（640×360、24 fps 素材以 2× 速率播放＝等效 48 fps，alpha 保留），透過 OpenCode 原生 `ui.video` 播放，比先前 360×203 動態 WebP 更清晰也更小（87 MiB vs 104.5 MiB）；其餘平台使用同解析度的 animated WebP fallback（640×360、從 24 fps 每 4 幀抽 1 幀＝6 fps 取樣、以 12 fps 時間戳播放＝2× 速率、q30，alpha 保留），由 Rune `ui.image` 原生播放。涵蓋待機、點擊回應、移動、碎碎念、工作狀態、餘額、睡覺、小動作／玩耍／吃什麼／時節／文字，以及吃白飯特別動作。
- **Rust 引擎（`dspet-core`）**：以 JSON-lines 經 stdin/stdout 與 GUI 插件通訊；模擬 60 Hz 幾何/物理、動畫狀態機、氣泡、提醒與持久化。release 二進位只有約 700 KB，無 async runtime、只依賴 `serde`／`serde_json`。
- **真實互動手感**：
  - 點擊 → 隨機點擊回應動畫 + 台詞。
  - 雙擊 → 開啟聊天窗。
  - 拖曳 → 彈簧跟手（可切硬拖曳）；放開依指標速度甩出，重力、牆面／地板反彈、地面摩擦、撞擊動畫、飛行傾斜，最後自動回穩。
  - 右鍵 → OpenCode 原生選單：聊天、碎碎念、分類動畫子選單（全部 115 段可點播）、待辦、筆記、睡覺／起床、回到角落、隱藏、設定。
  - 懸停 → 顯示名字與狀態小名牌。
- **可調外觀與行為**：大小 160–640、四個角落、自主漫遊、隨機動作、點擊回應（預設關閉）、氣泡、拋擲（預設關閉）、拋擲力度、飛行傾斜、減少動態效果、自訂名字與人設。
- **跟隨 OpenCode 工作狀態**：監聽所有工作階段的 `session.execution.*`、`session.tool.*`、`session.reasoning.*`、`permission.*`、`form.*` 事件，彙整成多 session 狀態；只要任一 session 仍在思考／工作／等待，鯨魚就維持忙碌。狀態氣泡是單一 VStack：每個 row 以粗體顯示 session title，下方以較小字級顯示該 session 的 reasoning 前綴、shell 命令前綴或等待決策的問題前綴，最多顯示最新 4 個 session；超過 4 個進行中 session 時底部顯示總計執行數量。等待權限或回答問題時以半透明橙底白字提示並催促主人盡快決定；成功與錯誤只播一次、氣泡 10 秒後收起。
- **AI 聊天（透過目前 OpenCode 伺服器）**：雙擊寵物開啟聊天窗；AI 回覆使用目前作用中的 OpenCode 模型，每次請求建立一個隱藏暫存 session、完成後立即刪除，不留下垃圾 session，也不讓上下文無限膨脹。連不上或失敗時自動退回內建台詞，聊天記錄仍完整保存。
- **AI 碎碎念（可選，預設關閉）**：用模型產生自動碎碎念；預設使用內建台詞以免花 token。
- **待辦事項＋提醒**：新增、到期預設（1 小時／3 小時／今晚 20:00／明天 09:00／3 天後／無期限）、勾選完成、雙擊確認刪除；提醒排程比照 dsh-pet（到期前 24h／12h／4h／1h／20m／5m，逾期 24 小時內每 30 分鐘、之後至 7 天每 6 小時），由寵物用氣泡說出來。
- **Markdown 筆記**：列表／詳情兩欄、全部／置頂／封存、釘選、封存、刪除、關聯待辦、Markdown 渲染、輸入停頓 0.7 秒自動儲存；可從待辦或筆記互相跳轉。
- **睡覺與夢話**：入睡／循環／醒來三段動畫；睡著時拒絕打擾（點一下或右鍵「起床」可叫醒），週期性說夢話。
- **設定頁、命令與 slash commands**：Settings 內的 DSPet 專頁、9 個命令（含 `/pet`、`/pet-chat`、`/pet-todo <事項>`、`/pet-note <內容>`、`/pet-sleep`、`/pet-action`）、標題列寵物按鈕（顯示／隱藏）。
- **三語介面**：English、繁體中文（`zht`）、简体中文（`zh`）；寵物氣泡與 AI 人設也跟隨介面語言。
- **純 JSON 資料**：`config.json`、`todos.json`、`notes.json`、`memory.json` 位於 OpenCode 的 DSPet plugin data 目錄，透明、可備份、可手改。

---

## 快速安裝

需求：

- OpenCode Desktop **2.6.7+**（GUI plugin contract 1.22；實測 2.6.7 / contract 1.23）。
- 穩定版 Rust 工具鏈（`cargo`；實測 Rust 1.98）。**不需要** Node.js 或任何 npm 套件。
- 只有想重新產生動畫素材時才需要 `ffprobe`／`ffmpeg`（補轉新 MOV 另需 macOS `swiftc`）；`gui/assets/anim/` 已隨倉庫附上。

```sh
# 在 DSPet4OpenCode 倉庫根目錄
scripts/install.sh
```

安裝腳本會：

1. `cargo build --release -p dspet-core` 建置 Rust 引擎。
2. 把 `gui/` 複製到 OpenCode 的 `<data>/plugins/dspet/`。
3. 把 `dspet-core` 放到 `<data>/plugin-data/dspet/bin/dspet-core`（Windows 為 `.exe`）。

macOS 穩定版預設 `<data>` 是 `~/Library/Application Support/rune-opencode.stable`；腳本會自動偵測 stable／beta／dev 目錄，也可用 `--data-dir`、`OPENCODE_RUNE_DATA_DIR` 或 `RUNE_DIRS_ROOT` 指定。

安裝完成後：

1. **重新啟動 OpenCode Desktop 一次**，讓它掃描新的插件資料夾。
2. 開啟 **Settings → Extensions → Plugins**，啟用 **DSPet** 並同意它的能力要求：
   - `process`：啟動本機的 `dspet-core` Rust 引擎。
   - `server-write`：AI 聊天時建立／送出／刪除暫存的隱藏 session。
3. 鯨魚娘就會出現在視窗右上角。雙擊聊天、右鍵開啟選單，或到 Settings 的 **DSPet** 頁調整。

其他安裝選項：

```sh
scripts/install.sh --data-dir "/path/to/rune-opencode"   # 指定資料目錄
scripts/install.sh --no-build                            # 使用既有的 target/release/dspet-core
scripts/uninstall.sh                                     # 移除插件與引擎，保留設定/筆記/待辦
scripts/uninstall.sh --purge                             # 連同 plugin-data/dspet 一起刪除
```

> **插件信任**：OpenCode 會以插件原始碼（JS／JSON／SVG 等）的 SHA-256 記住信任；更新插件後需要重新確認。`assets/` 下的 MOV／WebP 與 `bin/` 下的 Rust 執行檔是安裝腳本從本機倉庫建置、複製而來，不在 OpenCode 的插件信任雜湊範圍內；請只從你信任的來源安裝。

### 進階：自訂引擎路徑或開發模式

插件依序尋找引擎：`opencode.json` 插件選項的 `binary`、`<PluginDataDir>/bin/dspet-core`、`PATH` 上的 `dspet-core`。因此也可在 `opencode.json(c)` 這樣設定：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    ["/absolute/path/to/DSPet4OpenCode/gui", { "binary": "/absolute/path/to/dspet-core" }]
  ]
}
```

（實際插件選項形狀以你的 OpenCode 版本為準；本地資料夾插件可用 `opencode-desktop --plugin-dir /path/to/DSPet4OpenCode/gui` 直接載入，Dev 層級不會跳信任提示。）

---

## 使用方式

### 寵物互動

| 動作 | 效果 |
| --- | --- |
| 左鍵點一下 | 隨機點擊回應動畫＋台詞 |
| 左鍵快速點兩下 | 開啟「與鯨魚娘聊天」對話窗 |
| 按住拖曳 | 彈簧跟手拖著走（可切硬拖曳）；放開可甩出去 |
| 右鍵 | 原生右鍵選單（聊天／碎碎念／動畫分類子選單／待辦／筆記／睡覺／回到角落／隱藏／設定） |
| 滑鼠懸停 | 顯示名字＋目前狀態小名牌 |
| 標題列鯨魚圖示 | 顯示／隱藏寵物；右側文字為寵物名字 |

### 命令與 slash commands

| 命令 | Slash | 說明 |
| --- | --- | --- |
| DSPet: Show or hide pet | `/pet` | 顯示／隱藏寵物（預設快捷鍵 `mod+alt+p`；可在 Settings → Shortcuts 改） |
| DSPet: Chat with pet | `/pet-chat` | 開啟聊天窗 |
| DSPet: Make pet whisper | `/pet-whisper` | 立刻碎碎念一句 |
| DSPet: To-dos | `/pet-todo <task>` | 開啟待辦；有參數時直接新增一項 |
| DSPet: Notes | `/pet-note <text>` | 開啟筆記；有參數時直接建立一篇筆記 |
| DSPet: Sleep or wake | `/pet-sleep` | 睡覺／起床切換 |
| DSPet: Play a random action | `/pet-action` | 隨機播放一段動作池動畫 |
| DSPet: Return to corner | — | 回到預設角落 |
| DSPet: Settings | — | 開啟 DSPet 設定頁 |

### 截圖

| 右鍵選單 | AI 聊天（真實 OpenCode 模型） |
| --- | --- |
| ![右鍵選單](docs/screenshots/context-menu.png) | ![AI 聊天](docs/screenshots/chat-ai.png) |

| 待辦事項 | 筆記 |
| --- | --- |
| ![待辦](docs/screenshots/todos.png) | ![筆記](docs/screenshots/notes.png) |

| 設定頁（English） | 設定頁（繁體中文） |
| --- | --- |
| ![Settings](docs/screenshots/settings.png) | ![設定](docs/screenshots/settings-zh-hant.png) |

---

## 設定一覽

所有設定即時生效並寫入 `config.json`；Settings → DSPet 提供完整控制。

| 設定 | 預設 | 說明 |
| --- | --- | --- |
| `visible` | `true` | 顯示寵物 |
| `desktopPet` | `false` | 改在獨立透明置頂桌面視窗顯示（OpenCode 同程序內只開一個；啟用時隱藏視窗內 overlay） |
| `name` | `小鯨` | 寵物名字（聊天、選單、AI 人設） |
| `size` | `300` | 顯示寬度（點，160–640；高度依 16:9 比例） |
| `corner` | `top-right` | 預設角落：`top-left`／`top-right`／`bottom-left`／`bottom-right` |
| `marginX` / `marginY` | `28` / `180` | 角落內距（`marginY` 預設避開視窗頂部標題與頁首） |
| `autoRoam` | `false` | 自主漫遊（讓寵物自己在工作區走動；預設關閉；使用獨立桌面寵物窗時強制停用） |
| `randomActions` | `true` | 隨機動作池（小動作／玩耍／吃什麼／時節／文字） |
| `clickReactions` | `false` | 點擊回應（預設關閉） |
| `workSync` | `true` | 跟隨 OpenCode 工作階段狀態 |
| `macosWebp` | `true`（macOS） | macOS 使用 WebP 素材；目前 OpenCode 的 macOS 影片播放器不保留 HEVC alpha，MOV 會變黑底，因此預設開啟 WebP。其他平台固定使用 WebP |
| `macosMov2x` | `true` | macOS MOV 以 2×（48 fps 等效）播放；關閉後 MOV 以 1× 播放（引擎動畫計時同步還原）。僅影響 MOV，WebP fallback 不受影響 |
| `chatterEnabled` | `false` | 非工作相關訊息（招呼、隨機動作台詞、夢話與自動碎碎念的總開關；預設關閉） |
| `whisperEnabled` | `true` | 自動碎碎念（另需開啟 `chatterEnabled`） |
| `whisperIntervalMin` | `4` | 自動碎碎念間隔（1–60 分鐘） |
| `aiChat` | `true` | 寵物聊天使用 OpenCode 模型（失敗退回內建回覆） |
| `aiWhisper` | `false` | 自動碎碎念使用模型（會消耗 token） |
| `chatMemoryRounds` | `8` | 每次 AI 聊天附帶的最近對話輪數（0–20） |
| `remindersEnabled` | `true` | 待辦提醒 |
| `sleepTalk` | `true` | 睡覺說夢話（另需開啟 `chatterEnabled`） |
| `bubbles` | `true` | 顯示氣泡 |
| `reducedMotion` | `false` | 減少動態效果（跟隨系統或手動開啟；開啟時不漫遊、不飛行傾斜、拖曳立即跟手） |
| `language` | `auto` | `auto`／`en`／`zh-Hant`／`zh-Hans` |
| `showNameOnHover` | `true` | 懸停顯示名字 |
| `allowThrow` | `false` | 允許拋擲（拖曳放開時是否甩出並模擬物理飛行；關閉時直接放下） |
| `throwPower` | `1.0` | 拋擲力度（0.4–2.0；僅在 `allowThrow` 開啟時生效） |
| `rigidDrag` | `false` | 硬拖曳（不使用彈簧） |
| `flightTilt` | `true` | 飛行傾斜（僅在 `allowThrow` 開啟時生效） |
| `petShadow` | `blob` | 視窗內（非 singleton）寵物陰影：`blob` 為腳下團影（d116001 樣式）、`drop` 為 alpha 剪影投影（正常顯示取決於 OpenCode 官方是否修復 issue `anomalyco/opencode#76947`；修復前可能不會顯示寵物陰影）、`none` 為無陰影；不影響訊息氣泡陰影 |

`opencode.json` 的插件 `options` 也可覆寫上述欄位（例如 `{ "binary": "...", "size": 360, "aiWhisper": false }`），第一次啟動時合併進設定。

### 資料位置

`<data>/plugin-data/dspet/`：

| 檔案 | 內容 |
| --- | --- |
| `config.json` | 設定 + 上次拖放位置（`position`） |
| `todos.json` | 待辦清單 |
| `notes.json` | 筆記 |
| `memory.json` | 寵物聊天記憶（最近 400 則） |
| `bin/dspet-core` | Rust 引擎（由安裝腳本放入） |

---

## 專案結構

```text
DSPet4OpenCode/
├── Cargo.toml / Cargo.lock
├── crates/dspet-core/           # Rust 引擎（lib + dspet-core binary）
│   ├── src/{engine,catalog,config,content,protocol,rng,store,main}.rs
│   └── tests/cli.rs             # JSON-lines 端到端測試
├── gui/                         # OpenCode Desktop GUI plugin（本地資料夾插件）
│   ├── plugin.toml              # id = "dspet", contract 1.22, capabilities
│   ├── init.js                  # 視窗半側：sidecar、事件、命令、貢獻
│   ├── lib/{sidecar,ai,overlay,settings,dialogs,menu}.js
│   ├── locales/{en,zh,zht}.json
│   ├── data/catalog.json        # 115 段動畫目錄（由腳本產生）
│   ├── assets/anim/*.mov        # macOS HEVC-alpha 動畫（87 MiB）
│   ├── assets/anim/*.webp       # 其他平台 animated WebP fallback（640×360／6 fps 取樣、12 fps 播放／q30）
│   ├── assets/preview/idle_breathe.webp  # 對話框／影片載入預覽
│   └── icons/logo.svg
├── scripts/{build_assets.py,install.sh,uninstall.sh}
├── docs/{ARCHITECTURE.md,PROTOCOL.md,plugin.schema.json,screenshots/}
├── THIRD_PARTY_NOTICES.md / LICENSE
```

## 開發

```sh
cargo test --workspace        # 38 個測試：引擎、物理、待辦/筆記/AI、store、CLI 協定
cargo build --release -p dspet-core
target/debug/dspet-core demo --locale zht --width 1400 --height 900   # 印出一份 snapshot JSON
python3 scripts/build_assets.py \
  --source ~/Repos/dsh-pet-mov \
  --webm-source /path/to/dsh-pet/dsh-pet/assets/webm \
  --out gui                                      # 複製 MOV + 產生平台 WebP fallback + catalog
scripts/install.sh --data-dir "$RUNE_DIRS_ROOT/data/rune-opencode"   # 安裝到隔離的 OpenCode 測試環境
```

- 架構與設計取捨：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Sidecar 協定與資料格式：[docs/PROTOCOL.md](docs/PROTOCOL.md)

---

## 與 dsh-pet 的對照

| dsh-pet | DSPet4OpenCode |
| --- | --- |
| DSH Web／Electron 桌面透明小窗／獨立模式 | OpenCode Desktop 視窗內的 `window.overlay` 寵物；可選 `desktopPet` 改用 OpenCode 插件 aux window 的透明置頂桌面寵物（不支援 systray） |
| 100+ VP9 alpha WebM 動畫（640×360） | macOS：115 段 HEVC-alpha MOV（640×360、24 fps 素材、2× 播放＝48 fps、alpha 保留）以 `ui.video` 播放；其餘平台：同解析度 animated WebP（6 fps 取樣、12 fps 播放＝2×、q30）以 `ui.image` 播放 |
| 多開、自訂 pet pack | 不支援多開（每個視窗一隻）與外部 pet pack |
| 拖曳彈簧、甩拋、重力反彈、撞擊動畫 | 已實作（Rust）；`ui.frame` 旋轉/縮放做飛行傾斜，無鏡像翻面素材 |
| 工作狀態六檔＋具體工具文字 | 六檔動畫＋狀態氣泡；思考／執行 shell 命令時各自顯示 reasoning／命令前約 100 字，等待確認時橙底白字顯示問題前約 100 字並催促決策 |
| 點擊／雙擊／右鍵／懸停 | 已實作；雙擊開聊天、右鍵用 OpenCode 原生選單 |
| 碎碎念（LLM）／AI 對話＋記憶＋人設 | 已實作；對話透過目前 OpenCode 伺服器的暫存隱藏 session，失敗退回內建台詞 |
| 語音合成／語音輸入 | 未移植（GUI 插件可使用 OS TTS，但此版未接） |
| 餘額查詢、自訂服務商、天氣、系統通知、吃白飯玩法 | 未移植；餘額／吃白飯的動畫素材仍保留在目錄中可點播 |
| 待辦、筆記（Markdown、置頂、封存、關聯） | 已重寫為 Rust 儲存 + 原生對話框（自動儲存 0.7 秒） |
| 睡覺、拒絕打擾、夢話 | 已實作（含三語言台詞） |
| 設定頁（字型、物理、模型、寵物清單…） | 精簡為 OpenCode Settings 內的 DSPet 專頁，涵蓋主要外觀／行為／AI／提醒選項 |

## 已知限制

- **GUI-only／插件內桌面窗**：寵物活在 OpenCode Desktop 視窗的 overlay 圖層，或可選的 `AddWindow` 透明置頂桌面窗；不支援系統托盤，OpenCode 關閉時桌面寵物也會關閉。桌面窗目前是同程序內以 `Store.Memory` leader 選舉只開一個，跨多個 OpenCode 行程仍各自是一個；透明窗尚未實作逐區點擊穿透，空白區域會擋到桌面點擊。
- **每個 OpenCode 視窗一個引擎**：多個 OpenCode 視窗各自啟動一個 `dspet-core`，共用同一份 JSON 資料檔（最後寫入者勝）；多 session 狀態在同一引擎內彙整成 VStack。
- **Assets 不在插件信任雜湊內**：OpenCode 的插件信任只涵蓋 JS／JSON／SVG 等原始碼檔案；`assets/` 與 `bin/` 由安裝腳本提供。
- **AI 依賴 OpenCode 伺服器**：AI 聊天／AI 碎碎念需要伺服器在線且模型可用；失敗時聊天退回內建回覆並在對話窗顯示原因，AI 碎碎念退回內建台詞。
- **無語音、無餘額、無天氣、無自訂寵物種類**：見上方對照表。
- **動畫鏡像**：`facing` 只用於移動方向，素材本身不鏡像翻轉。
- **平台素材差異**：macOS 預設使用 640×360、6 fps 取樣（12 fps 播放、2×）q30 的 animated WebP + `ui.image`，因為目前 OpenCode Desktop 的 macOS `ui.video` 實際播放路徑使用無 alpha 的 NV12，HEVC-alpha MOV 會出現黑底；Mac 使用者仍可在 Settings → DSPet 關閉 `macosWebp` 改回 HEVC-alpha MOV + `ui.video`（`Video.SetRate(2)`，適合已修正宿主 alpha 的版本）。Windows／Linux／Web 固定使用 WebP；Windows／Linux 的 WebP 解碼由 OpenCode 內建 Rune 圖片管線處理，不依賴 `ui.video` 的平台編解碼器。
- **字型**：未打包 dsh-pet 的中文字型（`上首軟糖體.ttf` 4 MB），介面與氣泡使用 OpenCode／系統字型。

## 授權

- 本專案程式碼：MIT（見 [LICENSE](LICENSE)）。
- 角色動畫素材：來自 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 的 `whale-maid` 預設（MIT），詳見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
