# MedTrans — 醫學會議即時英中翻譯

個人用的瀏覽器工具：把國際醫學視訊會議的英文音訊，透過 OpenAI **gpt-realtime-translate** 即時翻譯成台灣繁體中文，並以「中文上、英文下」的雙字幕呈現。

針對糖尿病/內分泌領域設計（SGLT2、GLP-1 RA、EMPEROR、SURPASS 等術語），但骨架對任何英文會議都可用。

---

## 主要功能

- **WebRTC 直連**：透過 OpenAI GA Realtime Translation API（`/v1/realtime/translations/*`），延遲約 1–2 秒
- **雙字幕**：中文 24px 在上、英文 19px 在下，逐句配對
- **音訊來源**：可選擇 **分頁音訊**（Chrome / Edge）或 **麥克風／虛擬音訊裝置**（Safari + BlackHole）
- **簡→繁轉換**：API 只能輸出簡體，前端用 [opencc-js](https://github.com/nk2028/opencc-js) `cn→twp` 即時轉成台灣慣用詞（軟體、資訊、流量…）
- **逐字稿下載**：整場結束可下載中英對照 `.txt`
- **後端不留 API key**：Vite middleware 在伺服器端 mint ephemeral client secret，瀏覽器拿不到原始 `OPENAI_API_KEY`

---

## 架構

```
[會議分頁 / 虛擬音訊]
        ↓ getDisplayMedia / getUserMedia
   [瀏覽器頁面]
        ↓ POST /api/session   (Vite middleware)
   [本地 dev server] ── Bearer OPENAI_API_KEY ──→ /v1/realtime/translations/client_secrets
        ↓ ephemeral key
        ↓ WebRTC SDP exchange (browser → OpenAI)
   [OpenAI gpt-realtime-translate]
        ↓ data channel (session.input_transcript.* + session.output_transcript.*)
   [雙字幕 UI + opencc-js 簡→繁]
```

---

## 安裝

需求：Node.js 18+、OpenAI API key（要有 `gpt-realtime-translate` 模型存取權）

```bash
git clone https://github.com/zinojeng/real-time-translate.git
cd real-time-translate
npm install
cp .env.example .env      # 填入你的 OPENAI_API_KEY
npm run dev
```

打開 [http://localhost:5173](http://localhost:5173)。

---

## 使用方式

### 方法 A：分頁音訊（推薦，Chrome / Edge）

1. 用 Chrome 或 Edge 開 `http://localhost:5173`
2. 另一個分頁開會議（Zoom Web、Teams、YouTube Live、Vimeo、Webex…）
3. 在 MedTrans 上面選「**分頁音訊**」→ 按 **▶ 開始翻譯**
4. 系統分享對話框跳出時：選會議的那個分頁，**務必勾選「分享音訊 / Share audio」**
5. 中文字幕會在 1–2 秒延遲後即時跳出

### 方法 B：麥克風／虛擬音訊裝置（Safari 也可用）

Safari 不支援分頁音訊擷取，需要透過虛擬音訊裝置繞路。

macOS 推薦做法：
1. 安裝 [BlackHole 2ch](https://existential.audio/blackhole/)（免費）
2. 打開「Audio MIDI 設定」→ 建立 **Multi-Output Device**（包含「喇叭」+ 「BlackHole 2ch」）
3. 系統輸出選那個 Multi-Output Device（這樣你才聽得到，程式也才抓得到音訊）
4. 在 MedTrans 切換到「**麥克風／輸入裝置**」→ 下拉選「BlackHole 2ch」→ **▶ 開始翻譯**

---

## 已知限制

| 項目 | 現況 |
|---|---|
| **中文翻譯延遲** | 約 1–3 秒。`gpt-realtime-translate` 模型刻意等語意完整才翻（醫學內容尤其需要），這是設計而非 bug |
| **VAD 調整無效** | 試過 `turn_detection.silence_duration_ms`，translate 模型靜默忽略此欄位 |
| **無 instructions 支援** | translate 模型只接受 `audio.input/output` 配置，不能用 prompt 注入術語表 |
| **語言代碼** | API 只接受 ISO 639-1，繁體中文只能設為 `'zh'`（API 給的是簡體），靠 opencc 後處理 |
| **未做 glossary 後處理** | 模型若把藥名翻成大陸譯名（如「達格列嗪」），目前不會自動換成台灣譯名（「達格列淨」） |

---

## 技術細節

- **Framework**：Vite 5 + React 18 + TypeScript 5
- **模型**：`gpt-realtime-translate` (GA)
- **Input transcription**：`gpt-realtime-whisper`（提供英文原文）
- **Token mint endpoint**：`POST /v1/realtime/translations/client_secrets`
- **SDP endpoint**：`POST /v1/realtime/translations/calls`
- **事件**：`session.input_transcript.{delta,done}` (英文) / `session.output_transcript.{delta,done}` (中文)
- **配對策略**：input 與 output 的 `item_id` 不一致，所以累積全部文字後按 `.?!。？！` 拆句、按順序配對

---

## 開發筆記

```bash
npm run dev      # 啟動 dev server (http://localhost:5173)
npm run build    # 編譯 production bundle
npm run preview  # 預覽 build 結果
npx tsc --noEmit # 型別檢查
```

`.env` 必須包含：
```
OPENAI_API_KEY=sk-...
```

---

## 法律與安全

- 此工具為個人輔助使用設計。**不適合作為臨床決策依據** — 翻譯品質受模型、音訊清晰度、術語覆蓋率影響，重大醫療資訊請以原文為準。
- 不要把產出當成正式逐字稿或醫療文件。
- API key 只存在本地 `.env`，請勿提交到 git（`.gitignore` 已涵蓋）。

---

## 授權

MIT
