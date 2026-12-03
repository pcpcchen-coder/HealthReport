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

## 2.5 用 ChatGPT 訂閱（做法同 AIOS / Nous）

HEALTH//SCAN 預設用你的 ChatGPT Plus / Pro 方案額度，不需要 API 金鑰。做法完全比照 [pcpcchen-coder/AIOS](https://github.com/pcpcchen-coder/AIOS) 的 `prototype/ambient-shell/server/codex-auth.ts`、`codex-responses.ts`、`live-route.ts`：

> 早期版本用的是 Sign in with ChatGPT（`dynamic_agent_client` ＋ `api.openai.com/v1`），登入會成功，但帳號拿不到可用模型。現在改走 Codex 介面：文字推論與即時語音都算 ChatGPT 方案的 Codex 額度。

| 項目 | 內容 |
|---|---|
| 登入 | `auth.openai.com/oauth/authorize`，client `app_EMoamEEZ73f0CkXaXp7hrann`（Codex 的公開 client），PKCE S256，scope `openid profile email offline_access`，`codex_cli_simplified_flow=true`、`id_token_add_organizations=true`、`originator=healthscan` |
| 回呼 | `http://127.0.0.1:1455/auth/callback`（Codex 的白名單只有 1455 / 1457，所以橋接器預設 1455） |
| 帳號 | 從 token 的 `https://api.openai.com/auth` claim 取 `chatgpt_account_id` 與方案；沒有帳號 ID 就拒絕 |
| 推論 | `POST chatgpt.com/backend-api/codex/responses`，標頭 `Authorization`、`chatgpt-account-id`、`originator: healthscan`、`OpenAI-Beta: responses=experimental`；`store:false`、`stream:true`、`include:["reasoning.encrypted_content"]`、扁平 function 工具（`strict:false`）、`parallel_tool_calls:false` |
| 模型 | `GET …/codex/models?client_version=0.162.1`，取 `visibility=list` 中 `priority` 最小的（不寫死模型）；設定裡也可以手動輸入 |
| 即時語音 | `POST chatgpt.com/backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas`，標頭加 `OpenAI-Alpha: quicksilver=v2` 與 `session-id` / `thread-id` / `x-session-id`；內容 `{sdp, session:{instructions, audio:{output:{voice}}, delegation:{type:"client"}}}`，回應本文是 answer SDP，通話 ID 取自 `Location`（`rtc_…`） |
| sideband | 橋接器用同樣的標頭連 `wss://api.openai.com/v1/live/{callId}`，再用 SSE 轉給網頁；網頁要送的事件經 `POST /v1/live/{id}/send` 轉上去（只允許 `delegation.context.append`、`session.context.append`、`session.close`） |
| 額度用完 | HTTP 429 或 `usage_limit_reached` / `usage_not_included` / `rate_limit_exceeded`，依 `resets_at` 顯示「約 N 分鐘後重置」 |

```mermaid
sequenceDiagram
  participant U as 網頁（127.0.0.1:1455）
  participant B as 橋接器（你的電腦）
  participant A as auth.openai.com
  participant C as chatgpt.com/backend-api/codex
  participant S as api.openai.com/v1/live（sideband）
  U->>B: 按「登入 ChatGPT」→ /auth/login
  B->>A: /oauth/authorize（Codex client、PKCE）
  A->>B: /auth/callback?code
  B->>A: /oauth/token → access / refresh token，存 ~/.healthscan/codex.json（0600）
  U->>B: POST /v1/responses（工具、完整對話）
  B->>C: /responses（Bearer＋chatgpt-account-id）
  C-->>U: SSE 串流（文字、function_call）
  U->>B: POST /v1/live/sessions（WebRTC offer）
  B->>C: /realtime/calls → answer SDP＋通話 ID
  B->>S: 開 sideband（WebSocket）
  U-->>C: 聲音直接走 WebRTC
  S-->>B: delegation.created（語音模型交辦）
  B-->>U: SSE 轉送
  U->>B: ChatGPT＋健康工具處理後 POST /v1/live/{id}/send
  B->>S: delegation.context.append（speakable，每段 ≤500 bytes）→ 語音模型念出
```

- **語音分工**：`gpt-live-1-codex` 自己沒有工具（`delegation.type = client`）。要查健檢、記錄飲食運動、標示器官或給建議時，它會送出 `delegation.created`，網頁用 ChatGPT（Codex Responses）加上 10 個健康工具處理，結果以 `speakable` 頻道送回，再由語音模型用口語念出。逐字稿來自 frameless 事件（`input_transcript.added`、`output_transcript.added`、`turn.done`），資料通道與 sideband 都會送，網頁會去重。語音模型預設不送 `session.model`（伺服器可能拒絕），聲音可選 arbor、breeze、cove、ember、juniper、maple、sol、spruce、vale。
- **退回**：即時語音不能用（403、額度用完、sideband 接不上）時，會顯示原因並改用瀏覽器語音辨識加朗讀。
- **自動續期**：剩不到 5 分鐘就先用 refresh token 換新（refresh token 會輪替，先寫檔）；上游回 401 會更新一次再重試。
- **安全**：只聽 127.0.0.1；只接受本機與 GitHub Pages 網站的來源（CORS 加 Private Network Access），其他網站不能用你的額度；檢查 Host 防 DNS rebinding；`/v1` 只轉送模型清單、推論與即時語音；token 不進瀏覽器、不寫 log（錯誤訊息會遮掉 JWT 與 Bearer）。登出會到 `/oauth/revoke` 撤銷 refresh token 並刪除本機憑證。
- **網站**：橋接器同時提供整個網站（`http://127.0.0.1:1455/`），同源最穩定；GitHub Pages 版也能連，但部分瀏覽器會擋 https 網頁連本機 http。
- **需求**：Node.js 22 以上（sideband 用內建的 WebSocket，不必安裝套件）。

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
