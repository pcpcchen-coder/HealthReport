# HEALTH//SCAN 人體健康全息報告

把健康檢查報告、醫學影像（MRI / CT）和 Apple 健康的日常數據匯入，用 3D 全人體模型呈現每個器官的健康狀況，並把「健檢結果」和「日常數據」交叉分析。

![screenshot](docs/screenshot.png)

> 純前端網頁，沒有後端。所有資料只在你的瀏覽器裡處理；只有在你啟用 AI 健康助理時，數據摘要才會由瀏覽器直接送到 OpenAI。

## 功能

| 功能 | 說明 |
|---|---|
| 3D 全人體模型 | 全息皮膚、骨骼、脊椎、20 多個器官、動靜脈與流動的血流粒子；心臟依脈搏跳動。器官依狀態變色（綠＝正常、黃＝注意、紅＝異常、灰＝未檢查），點選後鏡頭會飛過去 |
| 健檢報告匯入 | **文字型 PDF** 自動擷取數值（擷取後會先讓你確認）、貼上文字、CSV、JSON、手動輸入 |
| 項目目錄 | 依台大「至尊套餐」整理的 90 項檢驗（血液、肝腎、血脂、甲狀腺、腫瘤標記、PHI、肝炎、維生素、鈣化分數、骨密度…）＋ 19 項影像／內視鏡檢查 |
| 醫學影像（DICOM） | 選擇影像光碟資料夾，自動依序列分組；捲動切片、調整窗寬窗位（肺窗、骨窗、腦窗）、播放；可把切片**投影到 3D 人體**上 |
| Apple 健康 | 直接匯入 iPhone 匯出的 `輸出.zip`／`export.zip`（以串流方式處理，幾 GB 的檔案也可以）：步數、運動時間、靜止心率、HRV、VO₂max、血氧、睡眠、體重、居家血壓、血糖、心律不整通知 |
| 整合分析 | 交叉比對健檢與日常數據，例如：血脂偏高＋活動量不足、健檢後體重變化與脂肪肝、白袍高血壓／隱藏性高血壓、心律不整通知 vs 靜態心電圖、睡眠不足與代謝指標 |
| 多年追蹤 | 每次健檢各存一份報告，數值旁顯示趨勢線；日常數據圖表會標出健檢日期 |
| **AI 健康助理** | 右下角 AI 按鈕。接上 ChatGPT（**用 ChatGPT Plus / Pro 訂閱登入**，或 OpenAI API 金鑰），會讀你的健檢與 Apple 健康數據再回答、在 3D 人體上標出器官；**每小時自動健康巡檢**給餐點與運動建議；記錄飲食運動、記住過敏與目標；**🎙 語音對話**（訂閱模式用 GPT-Live 全雙工語音（gpt-live-1-codex），不支援時改用瀏覽器語音辨識＋朗讀；API 模式用 OpenAI Realtime）。設計說明見 [docs/AI-AGENT.md](docs/AI-AGENT.md) |
| 分析摘要 | 一鍵產生 Markdown 摘要（已複製到剪貼簿），可以貼給醫師或 AI 一起討論 |

## 使用方式

### 線上使用（GitHub Pages）

在 repo 的 **Settings → Pages → Build and deployment** 把 Source 設成 **GitHub Actions**，之後每次推到 `main` 都會自動部署到
`https://<你的帳號>.github.io/HealthReport/`。

### 本機使用

因為使用 ES Modules，需要用本機伺服器開啟（直接雙擊 `index.html` 不行）：

```bash
python3 -m http.server 8000
```

然後打開 <http://localhost:8000>。

### 拿到健檢資料之後

1. **PDF 報告**：按「匯入資料」把 PDF 拖進去。系統會擷取數值並用藍框標出，**請逐項對照原始報告確認**後再儲存。掃描成圖片的 PDF 無法擷取文字，請改用「編輯」手動輸入。
2. **影像、內視鏡發現**：在「編輯 → 影像 / 檢查發現」分頁，照報告填入每項檢查的描述與狀態。
3. **影像光碟**：按「◉ 影像」，選擇光碟的根目錄。
4. **Apple 健康**：iPhone「健康」App → 右上角大頭照 → 輸出所有健康資料，把 `輸出.zip`（英文介面為 `export.zip`）傳到電腦後拖進「匯入資料」。
5. **AI 健康助理**：按右下角 AI → ⚙ 設定，選一種連線方式：
   - **ChatGPT 訂閱（推薦，Plus / Pro）**：用 ChatGPT 方案額度，不需要 API 金鑰。步驟見下方〈[用 ChatGPT 訂閱啟用 AI 健康助理](#用-chatgpt-訂閱啟用-ai-健康助理)〉。
   - **API 金鑰**：輸入 OpenAI API 金鑰（[platform.openai.com/api-keys](https://platform.openai.com/api-keys)，建議設定每月額度上限）。手機上請用這個模式；也支援 Realtime 即時語音。
6. 按「⬇ 匯出」備份成 JSON。之後換電腦或瀏覽器，再匯入這個 JSON 即可。

## 用 ChatGPT 訂閱啟用 AI 健康助理

用你的 ChatGPT Plus / Pro 方案額度，不需要 API 金鑰；文字對話與 GPT-Live 即時語音都算 ChatGPT 方案的 Codex 額度（做法同 [AIOS](https://github.com/pcpcchen-coder/AIOS)）。OpenAI 規定登入只能回到你自己電腦上的程式，所以要在電腦上執行一個小「橋接器」。它不需要安裝任何套件。

### 第一次設定

1. 電腦安裝 [Node.js](https://nodejs.org/) **22 以上**（在終端機輸入 `node -v` 確認）。
2. 下載這個 repo：用 `git clone https://github.com/pcpcchen-coder/HealthReport.git`，或下載 [ZIP](https://github.com/pcpcchen-coder/HealthReport/archive/refs/heads/main.zip) 後解壓縮。
3. 在終端機進入 repo 資料夾，啟動橋接器：
   ```bash
   node bridge/chatgpt-bridge.mjs
   ```
   會自動打開 <http://127.0.0.1:1455/>。這個終端機視窗要一直開著，助理才能使用。
4. 在網頁右下角按 **AI** → ⚙ 設定 → 選「**ChatGPT 訂閱**」，勾選同意，按「**登入 ChatGPT**」，用你的 ChatGPT 帳號授權。看到「✓ 已連接 ChatGPT」就完成了。
5. 按「**測試連線**」。畫面應該顯示「✓ 連線成功，模型 ○○ 可以使用」。按「儲存」後就可以開始對話；按 🎙 可以用即時語音。

### 之後每次使用

在 repo 資料夾執行 `node bridge/chatgpt-bridge.mjs`，打開 <http://127.0.0.1:1455/> 就可以用。登入狀態會保留，不用重新登入。

### 從舊版更新

1. 在 repo 資料夾更新程式（`git pull`，或重新下載 ZIP），並確認 Node.js 是 22 以上。
2. 先結束舊的橋接器（在它的視窗按 Ctrl+C），再重新執行：
   ```bash
   node bridge/chatgpt-bridge.mjs
   ```
3. 到 ⚙ 設定重新按一次「**登入 ChatGPT**」。憑證檔已經換成 `~/.healthscan/codex.json`，舊的登入不能再用。
4. 按「**測試連線**」，畫面應該顯示「✓ 連線成功，模型 ○○ 可以使用」；再按 🎙 試試麥克風。

### 常見問題

| 狀況 | 怎麼辦 |
|---|---|
| 設定裡顯示「找不到橋接器」 | 確認 `node bridge/chatgpt-bridge.mjs` 的視窗還開著，再按「重新檢查」。從 GitHub Pages 網站連不上時，改用 <http://127.0.0.1:1455/> 開啟（資料可以用「⬇ 匯出 / 匯入」搬過去）。 |
| 「連接埠 1455 已被使用」 | 可能是另一個橋接器或 Codex 正在執行。關掉它，或改用 `PORT=1457 node bridge/chatgpt-bridge.mjs`，再打開 <http://127.0.0.1:1457/>，並在設定的「橋接器位址」填 `http://127.0.0.1:1457`。登入只接受 1455 或 1457 埠。 |
| 顯示「橋接器是舊版」 | 照上面〈從舊版更新〉做一次。 |
| 「ChatGPT 方案額度已用完，約 N 分鐘後重置」 | Plus 方案有用量上限（與 Codex 等其他用途共用），等重置後再用。 |
| 即時語音不能用 | 助理會顯示原因，並自動改用瀏覽器語音辨識加朗讀。若要用瀏覽器語音，也可以在設定的「語音引擎」直接切換。 |
| 想登出 | ⚙ 設定按「登出」：會撤銷授權並刪除電腦上的憑證。 |

> 手機無法執行橋接器，請改用 **API 金鑰** 模式。

## 資料格式

```jsonc
{
  "schema": "healthreport/v1",
  "profile": { "name": "", "sex": "M", "birthYear": 1980 },
  "reports": [
    {
      "date": "2027-02-01",
      "hospital": "台大醫院新竹臺大分院",
      "package": "至尊套餐",
      "results": {
        "ldl": 162,                                           // 直接填數值
        "hbsag": "陰性",                                       // 定性項目
        "hba1c": { "value": 5.9, "ref": { "low": 4, "high": 5.6 }, "flag": "H" } // 帶醫院的參考值
      },
      "findings": [
        { "exam": "abdUS", "organ": "liver", "status": "watch", "summary": "輕度脂肪肝", "recommend": "減重 5–10%" }
      ],
      "doctorSummary": "……"
    }
  ],
  "wearable": { "source": "Apple Health", "days": { "2026-11-30": { "steps": 8123, "restingHr": 62, "sleepH": 7.1 } } }
}
```

- 所有項目代碼（`id`）在 [`js/catalog.js`](js/catalog.js)；CSV 範本在 [`data/template.csv`](data/template.csv)。
- 範例資料：[`data/sample-report.json`](data/sample-report.json)（虛構人物）。

## 隱私

- 資料只存在瀏覽器的 localStorage；Apple 健康只保留最近 3 年的「每日彙總」，不保存原始紀錄。
- ChatGPT 訂閱登入（做法同 AIOS，用 ChatGPT／Codex 登入）的 token 只存在你電腦上的 `~/.healthscan/codex.json`（權限 0600），不放進瀏覽器；橋接器只接受本機與本站的請求。
- AI 助理的金鑰、偏好、飲食運動紀錄與對話也只存在瀏覽器；不想把金鑰放在瀏覽器，可部署 `server/openai-proxy-worker.js`（Cloudflare Worker）當代理。
- DICOM 影像只在記憶體中讀取，重新整理後就會清除。
- **請不要把自己的健檢資料、影像或 `export.zip` commit 到這個 repo**（`.gitignore` 已排除常見檔名）。

## 免責聲明

參考值與判讀門檻為一般成人常用範圍，各醫院可能不同；匯入時若帶有醫院的參考值會優先採用。本工具只作為視覺化與自我健康管理用途，不能取代醫師的診斷與建議。

## 技術

Three.js（程序生成人體、Bloom 後製、CSS2D 標籤）、pdf.js（PDF 文字擷取）、daikon（DICOM 解碼，支援 JPEG / JPEG-LS / JPEG2000 / RLE）、瀏覽器內建 DecompressionStream（串流解壓 Apple 健康匯出檔）、OpenAI Chat Completions + Realtime（WebRTC）。全部從 CDN 載入，不需要建置流程。

```
index.html
css/style.css
js/
  main.js         介面與互動
  body.js         3D 人體模型
  catalog.js      檢驗項目、器官、參考值
  analyzer.js     判讀與器官彙整
  importer.js     JSON / CSV / PDF / 文字匯入
  applehealth.js  Apple 健康串流解析
  wearable.js     日常數據判讀、整合分析、圖表
  agent/
    ui.js         AI 助理面板、健康巡檢排程、語音介面
    tools.js      助理可呼叫的健康工具（function calling）
    llm.js        ChatGPT 串流與工具迴圈（訂閱：Codex Responses；金鑰：Chat Completions）
    realtime.js   即時語音（WebRTC，API 金鑰模式）
    live.js       GPT-Live 全雙工語音（訂閱模式，gpt-live-1-codex；交辦由 ChatGPT＋健康工具處理）
    webvoice.js   瀏覽器語音辨識＋朗讀（訂閱模式備援）
    store.js      助理設定、記憶與紀錄
bridge/
  chatgpt-bridge.mjs      ChatGPT 訂閱橋接器（Codex 登入＋即時語音 sideband，同 AIOS；本機執行，零依賴，Node 22+）
server/
  openai-proxy-worker.js  選用的 OpenAI 代理（Cloudflare Worker）
  dicom.js        DICOM 影像檢視器
  sample.js       範例資料（虛構）
```
