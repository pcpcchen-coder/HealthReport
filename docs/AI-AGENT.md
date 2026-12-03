# AI 健康助理（AI Agent for Health）設計

讓 HEALTH//SCAN 從「看報告的工具」變成「每天陪你管理健康的 AI 助理」：它讀得懂你的健檢與 Apple 健康數據，會主動定時巡檢、建議餐點與運動、記錄你吃了什麼，還能用即時語音對話。

## 1. 使用者體驗

| 入口 | 做什麼 |
| --- | --- |
| 右下角 **AI** 光球按鈕 | 打開助理面板（手機為全螢幕） |
| 文字對話 | 問任何健康問題；回答會引用你的數據，並在 3D 人體上標出相關器官 |
| 快捷按鈕 | 🍱 這餐吃什麼、🏃 今天怎麼動、🩺 最該注意什麼、📈 最近趨勢、👨‍⚕️ 回診要問什麼 |
| ⏰ 健康巡檢 | 每 1 / 2 / 3 / 4 小時自動執行（可關閉、可設勿擾時段），也可以手動按 ⏰ |
| 🎙 即時語音 | 直接講話，可隨時打斷；語音中助理一樣能查數據、記錄飲食、操作 3D 人體 |
| 記錄 | 「午餐吃雞腿便當」→ 記錄並估熱量；「剛快走 30 分」→ 記錄運動 |
| 記憶 | 「我對花生過敏」「目標半年減 5 公斤」→ 之後所有建議都會參考 |

## 2. 架構（第一階段：純前端，已實作）

```mermaid
flowchart LR
  subgraph Browser[瀏覽器（GitHub Pages 靜態網頁）]
    UI[助理面板 ui.js] --> LLM[llm.js<br>Chat Completions 串流 + 工具迴圈]
    UI --> RT[realtime.js<br>WebRTC 即時語音]
    UI --> SCH[巡檢排程<br>每小時 / 勿擾 / 通知]
    LLM --> T[tools.js 健康工具]
    RT --> T
    T --> D[(健檢 + Apple 健康<br>localStorage)]
    T --> M[(助理記憶：偏好 / 飲食 / 運動<br>localStorage)]
    T --> B[3D 人體 / 趨勢圖]
  end
  LLM -- HTTPS --> OAI[OpenAI API]
  RT -- 短效金鑰 + WebRTC --> OAI
  LLM -. 選用 .-> P[Cloudflare Worker 代理<br>server/openai-proxy-worker.js] -.-> OAI
```

### 模組

- `js/agent/store.js`：設定（金鑰、模型、聲音、巡檢頻率、勿擾、通知）、偏好、飲食 / 運動紀錄、對話紀錄，存在 `localStorage['healthreport.agent.v1']`。紀錄保留 180 天，對話保留 60 則。
- `js/agent/tools.js`：模型可以呼叫的工具（文字與語音共用同一份定義）。
- `js/agent/llm.js`：OpenAI Chat Completions 串流；模型要求工具時在瀏覽器執行，再把結果送回，最多連續 6 輪。
- `js/agent/realtime.js`：OpenAI Realtime API。用 API 金鑰換一把短效金鑰（`/v1/realtime/client_secrets`），再用 WebRTC 直接連線，語音雙向串流；工具呼叫透過 data channel 處理。
- `js/agent/ui.js`：面板、訊息渲染、設定頁、巡檢排程、語音光球動畫。

### 工具（Function calling）

| 工具 | 用途 |
| --- | --- |
| `get_health_overview` | 基本資料、健檢異常、影像發現、器官狀態、Apple 健康 30 天、交叉分析 |
| `get_lab_results` | 依分類 / 狀態 / 關鍵字查檢驗數值與歷次趨勢 |
| `get_wearable_trend` | 某項穿戴指標的每日（或每週）數據與統計 |
| `get_today_context` | 現在時間、這一餐、今天已記錄的飲食運動、最近 7 天活動與睡眠 |
| `log_meal` / `log_workout` / `get_logs` | 記錄與讀取飲食、運動 |
| `update_preferences` | 記住飲食型態、過敏、不吃的、目標 |
| `highlight_organ` | 3D 人體鏡頭飛到該器官並打開詳細資料 |
| `show_metric_chart` | 打開某項指標的趨勢圖 |

系統提示詞每次都附上一份精簡的「資料快照」，常見問題不用呼叫工具就能回答；要細節時才呼叫工具，減少傳給 OpenAI 的資料量。

### 健康巡檢流程

1. 每分鐘檢查一次：已設定金鑰、不是範例資料、不在勿擾時段、距離上次巡檢已超過設定間隔、目前沒有在對話或語音中。
2. 從背景分頁切回來時也會補做一次。
3. 模型先呼叫 `get_today_context`，依固定格式回覆：**現況**、**這一餐建議**（台灣容易買到的具體餐點與熱量）、**運動建議**、**提醒**（必要時才寫）。
4. 結果放進對話，面板關著時 AI 按鈕亮紅點；有開通知就跳桌面通知。

### 安全與隱私

- 系統提示詞明確規定：不診斷、不開藥、不建議停藥或改劑量；描述急症症狀（胸痛、呼吸困難、中風徵兆、自傷念頭等）立即請使用者撥 119 或就醫。
- 第一次使用要勾選同意：數據摘要會由瀏覽器直接送到 OpenAI。不送姓名。
- 金鑰只存在使用者自己的瀏覽器。建議用專用的 Project 金鑰並設定額度上限；或部署 `server/openai-proxy-worker.js`，把金鑰放在 Cloudflare 的 Secret 裡，網頁只拿一組自訂的存取密碼。
- 範例資料不會自動巡檢，避免浪費額度。

### 成本估算

`gpt-5-mini` 每次巡檢約 3–5k tokens 輸入、300 tokens 輸出，每次不到 NT$0.1；每天 16 次（扣掉勿擾）約 NT$1–2。即時語音依通話分鐘計費，比文字貴不少，適合需要時再用。

## 2.5 用 ChatGPT 訂閱登入（Sign in with ChatGPT）

OpenAI 在 2026 年 9 月開放「Sign in with ChatGPT」：Plus / Pro 使用者可以授權其他 App 使用自己的方案額度。開源 App 可以自行註冊（不用申請），所以 HEALTH//SCAN 預設走這條路，不需要 API 金鑰。

依官方規定（[developers.openai.com/siwc](https://developers.openai.com/siwc)）：

- OAuth 回呼只能是本機 `http://127.0.0.1:<port>/auth/callback`，必須用 PKCE（S256）。
- token 不能存在瀏覽器，要放在本機受保護的檔案。
- 只能呼叫 `POST /v1/responses`（`store:false`、`stream:true`，每次送完整上下文，不能用 `previous_response_id`）與 `GET /v1/models`；不支援音訊輸入，所以沒有 Realtime 語音。

因此加了一個零依賴的本機程式 `bridge/chatgpt-bridge.mjs`：

```mermaid
sequenceDiagram
  participant U as 使用者瀏覽器（127.0.0.1:1455）
  participant B as 橋接器（你的電腦）
  participant A as auth.openai.com
  participant O as api.openai.com
  U->>B: 按「登入 ChatGPT」→ /auth/login
  B->>A: authorize（dynamic_agent_client、PKCE、scope 含 chatgpt.tokens.use.direct）
  A->>B: /auth/callback?code&client_id=oaiapp_…
  B->>A: token（code + verifier）→ access / refresh token，存 ~/.healthscan/chatgpt.json（0600）
  U->>B: POST /v1/responses（工具定義、完整對話）
  B->>O: 加上 Bearer token、強制 store:false / stream:true
  O-->>U: SSE 串流（文字、function_call）
```

- **自動續期**：access token 1 小時，到期前自動用 refresh token 換新；refresh token 30 天、每次換新都會延長。
- **安全**：只聽 127.0.0.1；只接受本機與 GitHub Pages 網站的來源（CORS + Private Network Access），其他網站不能用你的額度；檢查 Host 防 DNS rebinding；只轉送兩個 API。
- **網站**：橋接器同時提供整個網站（`http://127.0.0.1:1455/`），同源最穩定；GitHub Pages 版也能連，但部分瀏覽器會擋 https 網頁連本機 http。
- **工具呼叫**：依官方建議把 10 個健康工具包在 `namespace`（health）裡；若伺服器回 400 不支援，自動改用一般 function 工具。推理項目用 `reasoning.encrypted_content` 原樣送回。
- **語音（GPT-Live，實驗）**：訂閱模式預設先試 GPT-Live 全雙工語音（`gpt-live-1.1`，不行再試 `gpt-live-1`）。瀏覽器建立 WebRTC offer，橋接器用訂閱 token 呼叫 `POST /v1/live/sessions`（`transport: webrtc`）拿回 SDP answer，之後語音直接在瀏覽器與 OpenAI 之間傳。GPT-Live 只負責聽與說；查資料、記錄、標示器官交給 `delegation`（Responses 模型＝訂閱模式選的模型），自訂工具由瀏覽器執行後用 `response.item.create` ＋ `response.create` 送回。逐字稿來自 `session.input_transcript.delta` / `session.output_transcript.delta`。
  - OpenAI 的 Sign in with ChatGPT 文件沒有寫訂閱 token 能不能用 Live API；若伺服器拒絕（例如 `subscription_sharing_route_not_supported`），畫面會顯示原因並自動改用下一種。
- **語音（瀏覽器）**：瀏覽器語音辨識（zh-TW）→ ChatGPT（含工具）→ 語音合成逐句朗讀（邊串流邊念）；點光球可打斷。API 金鑰模式仍用 Realtime。
- **額度**：Plus 有 5 小時用量上限（與其他 App 共用），另外可以在 ChatGPT 設定每個 App 的每週上限；用完時助理會顯示中文說明。

## 3. 第二階段（規劃）：網頁沒開也會巡檢

第一階段的限制：瀏覽器分頁要開著才會每小時巡檢，Apple 健康數據也要手動匯出才會更新。要做到真正 24 小時的 Agent，需要一個小後端：

```mermaid
flowchart LR
  iPhone[iPhone 捷徑自動化<br>或 Health Auto Export App] -- 每小時 POST 當天數據 --> W[Cloudflare Worker]
  W --> KV[(加密的 KV / D1<br>只存最近數據摘要)]
  Cron[Worker Cron 每小時] --> W
  W -- 呼叫 --> OAI[OpenAI API]
  W -- Web Push --> PWA[手機上安裝的 PWA<br>推播巡檢結果]
  PWA -- 打開 --> Site[HEALTH//SCAN]
```

1. **自動同步 Apple 健康**：iOS「捷徑」可以每小時讀取步數、心率、睡眠等並 POST 到 Worker（或使用 Health Auto Export 這類 App 的 REST 匯出）。
2. **伺服器端巡檢**：Worker 的 Cron Trigger 每小時用同一套工具與提示詞呼叫 OpenAI。
3. **推播**：網站加上 PWA manifest + Service Worker，手機「加入主畫面」後就能收 Web Push（iOS 16.4 以上支援）。
4. **資料加密**：健檢資料用使用者密碼加密後才上傳，Worker 只保存巡檢需要的摘要。

## 4. 之後可以加的能力

- 拍照記錄飲食：用 GPT 視覺模型辨識便當內容並估算熱量與營養素。
- 每週 / 每月健康報告：自動整理趨勢、達成率，產生可以給醫師看的 PDF。
- 目標追蹤：LDL、體重、步數目標的進度條，連到 3D 器官顏色變化。
- 回診前準備：根據最近數據自動列出要問醫師的問題。
