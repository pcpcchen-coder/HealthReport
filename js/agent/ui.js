// AI 健康助理：對話面板、設定、每小時巡檢、即時語音
import { load, save, wipe, ready, bridge } from './store.js?v=dev';
import { buildTools, snapshot, mealSlot } from './tools.js?v=dev';
import { runAgent, listModels, checkBridge, bridgeLogout, bridgeBase, currentModel, subModel } from './llm.js?v=dev';
import { LiveSession, LIVE_VOICES, LIVE_MODEL } from './live.js?v=dev';
import { VoiceSession } from './realtime.js?v=dev';
import { BrowserVoice, browserVoiceSupported } from './webvoice.js?v=dev';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const localDay = (t = Date.now()) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 10);

const TOOL_LABEL = {
  get_health_overview: '讀取健康概況', get_lab_results: '查詢檢驗數值', get_wearable_trend: '分析 Apple 健康趨勢',
  get_today_context: '查看今天的紀錄', log_meal: '記錄飲食', log_workout: '記錄運動', get_logs: '讀取飲食運動紀錄',
  update_preferences: '記住你的偏好', highlight_organ: '在 3D 人體上標示器官', show_metric_chart: '打開趨勢圖',
};
const VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];
const MODEL_HINTS = ['gpt-5-mini', 'gpt-5', 'gpt-5-nano', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini'];
const CHIPS = [
  ['🍱 這餐吃什麼？', () => `現在是${mealSlot()}時間，根據我的健檢和最近的數據，建議我這餐吃什麼？給我 2–3 個在台灣容易買到的具體選擇。`],
  ['🏃 今天怎麼動？', () => '根據我最近的步數、運動量、睡眠和心率，今天適合做什麼運動？強度和時間多少？'],
  ['🩺 我最該注意什麼？', () => '整體來看，我目前最需要優先處理的 3 個健康問題是什麼？為什麼？'],
  ['📈 最近趨勢', () => '幫我分析最近 90 天 Apple 健康數據的變化，有沒有變好或變差的地方？'],
  ['👨‍⚕️ 回診要問什麼', () => '下次回診時，我應該問醫師哪些問題？'],
];

function systemPrompt(state, { voice = false } = {}) {
  const now = new Date();
  return `你是「HEALTH//SCAN」裡的 AI 健康助理，用台灣繁體中文和使用者對話，像一位懂醫學、營養與運動的私人健康教練。

# 你可以做的事
- 用工具讀取使用者的健檢報告、影像發現、Apple 健康數據、飲食運動紀錄，再根據「他自己的數據」給建議，引用具體數字。
- 飲食建議要具體可執行：台灣常見的外食（便利商店、自助餐、便當、早餐店、小吃）或簡單自煮，標出份量與大概熱量，並說明「為什麼適合他」（例如 LDL 偏高 → 少飽和脂肪、多纖維）。
- 運動建議要有種類、時間、強度（例如快走 30 分鐘、心率約 110–130），並考慮今天已經走了多少、睡得好不好、HRV 與靜止心率。
- 使用者說吃了什麼或做了什麼運動，就用 log_meal / log_workout 記下來；說到飲食習慣、過敏或目標，就用 update_preferences 記住。
- 講到某個器官時，用 highlight_organ 在 3D 人體上標給他看；講趨勢時可以用 show_metric_chart 打開圖表。

# 安全原則
- 你不是醫師，不做診斷、不開藥、不建議停藥或改劑量；遇到用藥問題請他問醫師或藥師。
- 若使用者描述胸痛、呼吸困難、單側無力 / 口齒不清、意識改變、嚴重出血、自傷念頭等急症，立即請他撥 119 或就醫，不要繼續一般建議。
- 數據異常時說明可能原因與下一步（追蹤、回診哪一科），語氣平穩，不誇大也不輕忽。
- 若資料是範例資料或已經過期，要提醒。

# 風格
${voice
    ? '- 這是即時語音對話：每次回答 2–4 句、口語、不要列點或任何符號格式；數字用好念的方式說。使用者可以隨時打斷你。'
    : '- 簡潔有重點，善用條列與粗體；一般回答 200 字以內，除非使用者要求詳細分析。'}

# 目前時間
${now.toLocaleString('zh-TW', { hour12: false })}（星期${'日一二三四五六'[now.getDay()]}，${mealSlot(now)}時段）

# 使用者資料快照（需要細節時再用工具查）
${snapshot(state)}`;
}

// GPT-Live 語音層的指示（參考 AIOS buildLiveInstructions）：語音模型自己沒有工具，做事一律交辦
function liveInstructions(state) {
  return `你是「HEALTH//SCAN」AI 健康助理的語音層，正在和使用者即時語音對話。你自己沒有任何工具。
一律用台灣繁體中文說話，口語、自然、簡短，通常一到三句；使用者隨時會插話，被打斷後以使用者的新內容為準，不要重複剛才的話。
需要做事時（查健檢數值、Apple 健康趨勢、今天的飲食運動紀錄；記錄吃了什麼或做了什麼運動；記住飲食偏好或過敏；在 3D 人體標示器官、打開趨勢圖；給具體的飲食或運動建議），一律交辦（delegate），每個請求只交辦一次，等結果回來。
只轉述交辦結果；結果回來之前不能說已經記錄、查到或打開了。結果說失敗或不確定時照實說。
交辦結果在 speakable 頻道時，用自己的話自然說出；commentary 頻道是安靜的背景，不要念出來。不要提到交辦、頻道或系統。
你不是醫師，不做診斷、不開藥、不建議停藥或改劑量。使用者描述胸痛、呼吸困難、單側無力、口齒不清、意識改變、嚴重出血或自傷念頭時，立刻請他撥 119 或就醫。
目前時間：${new Date().toLocaleString('zh-TW', { hour12: false })}（${mealSlot()}時段）。

# 使用者資料快照（閒聊可以直接用；要細節或建議時交辦）
${snapshot(state)}`;
}

function md(text) {
  const lines = esc(text).split('\n');
  const out = [];
  let list = null;
  const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  for (const raw of lines) {
    const l = raw.trimEnd();
    const m = l.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/);
    if (m) {
      const tag = m[1] ? 'ol' : 'ul';
      if (!list || list.tag !== tag) { if (list) out.push(`</${list.tag}>`); list = { tag }; out.push(`<${tag}>`); }
      out.push(`<li>${inline(m[2])}</li>`);
      continue;
    }
    if (list) { out.push(`</${list.tag}>`); list = null; }
    const h = l.match(/^#{1,4}\s+(.*)$/);
    if (h) out.push(`<p class="h">${inline(h[1])}</p>`);
    else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  if (list) out.push(`</${list.tag}>`);
  return out.join('');
}

export function initAgent(ctx) {
  const S = load();
  const tools = buildTools({ ...ctx, onLog: () => renderToday(), onPrefs: () => fillSettings() });
  let busy = false, abort = null, voice = null, rafId = 0;

  // ───── DOM ─────
  document.body.insertAdjacentHTML('beforeend', `
  <button class="agent-fab" id="agent-fab" aria-label="AI 健康助理"><span class="orb"></span><b>AI</b><i class="badge" hidden></i></button>
  <aside class="agent" id="agent" aria-label="AI 健康助理" hidden>
    <header class="agent-head">
      <div class="agent-title"><span class="dot"></span><div><b>AI 健康助理</b><small id="ag-sub">ChatGPT</small></div></div>
      <div class="row">
        <button class="icon" id="ag-checkin" title="立即做一次健康巡檢">⏰</button>
        <button class="icon" id="ag-gear" title="設定">⚙</button>
        <button class="icon" id="ag-close" title="關閉">✕</button>
      </div>
    </header>
    <div class="agent-today" id="ag-today"></div>
    <div class="voice-stage" id="ag-voice" hidden>
      <canvas id="ag-orb" width="440" height="440"></canvas>
      <div class="voice-state" id="ag-vstate">連線中…</div>
      <div class="voice-sub" id="ag-vsub"></div>
      <div class="row center"><button class="btn" id="ag-mute">🔇 靜音</button><button class="btn danger" id="ag-hang">結束語音</button></div>
    </div>
    <div class="agent-body" id="ag-msgs"></div>
    <div class="agent-settings" id="ag-settings" hidden></div>
    <div class="agent-chips" id="ag-chips">${CHIPS.map(([t], i) => `<button data-chip="${i}">${t}</button>`).join('')}</div>
    <form class="agent-input" id="ag-form">
      <textarea id="ag-text" rows="1" placeholder="問健康問題，或說你剛吃了什麼…"></textarea>
      <button type="button" class="icon mic" id="ag-mic" title="即時語音對話">🎙</button>
      <button type="submit" class="icon send" id="ag-send" title="送出">➤</button>
    </form>
  </aside>`);
  const panel = $('#agent'), msgs = $('#ag-msgs'), input = $('#ag-text');

  const open = () => { panel.hidden = false; document.body.classList.add('agent-open'); $('.badge', $('#agent-fab')).hidden = true; if (!ready()) showSettings(true); else { renderMsgs(); input.focus({ preventScroll: true }); } };
  const close = () => { panel.hidden = true; document.body.classList.remove('agent-open'); };
  $('#agent-fab').onclick = () => (panel.hidden ? open() : close());
  $('#ag-close').onclick = close;
  $('#ag-gear').onclick = () => showSettings($('#ag-settings').hidden);
  $('#ag-checkin').onclick = () => { if (guard()) checkin(true); };
  $$('[data-chip]').forEach((b) => (b.onclick = () => guard() && ask(CHIPS[+b.dataset.chip][1]())));
  $('#ag-form').onsubmit = (e) => { e.preventDefault(); const t = input.value.trim(); if (!t) return; if (!guard()) return; input.value = ''; autosize(); ask(t); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#ag-form').requestSubmit(); } });
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; };
  input.addEventListener('input', autosize);
  $('#ag-mic').onclick = () => (voice ? stopVoice() : guard() && startVoice());
  $('#ag-hang').onclick = stopVoice;
  $('#ag-orb').onclick = () => voice?.interrupt?.();
  $('#ag-mute').onclick = (e) => { const m = !e.target.classList.contains('on'); e.target.classList.toggle('on', m); e.target.textContent = m ? '🎙 取消靜音' : '🔇 靜音'; voice?.setMuted(m); };

  function guard() {
    if (ready()) return true;
    showSettings(true);
    ctx.toast(load().settings.provider === 'chatgpt' ? '請先啟動 ChatGPT 橋接器並登入，並同意資料傳送說明' : '請先在設定中輸入 OpenAI API 金鑰，並同意資料傳送說明');
    return false;
  }

  // ───── 今日紀錄條 ─────
  function renderToday() {
    const s = load();
    const today = localDay();
    const meals = s.meals.filter((m) => localDay(m.t) === today);
    const kcal = meals.reduce((a, m) => a + (m.kcal || 0), 0);
    const mins = s.workouts.filter((w) => localDay(w.t) === today).reduce((a, w) => a + w.minutes, 0);
    const next = s.settings.interval && s.lastCheckin ? new Date(s.lastCheckin + s.settings.interval * 60000) : null;
    $('#ag-today').innerHTML = `<span>🍽 今天 ${meals.length} 餐${kcal ? ` · 約 ${kcal} kcal` : ''}</span><span>🏃 運動 ${mins} 分</span>
      <span class="muted">${s.settings.interval ? `⏰ 每 ${s.settings.interval >= 60 ? s.settings.interval / 60 + ' 小時' : s.settings.interval + ' 分'}巡檢${next ? `，下次 ${next.toTimeString().slice(0, 5)}` : ''}` : '⏰ 自動巡檢已關閉'}</span>`;
    $('#ag-sub').textContent = s.settings.provider === 'chatgpt'
      ? `ChatGPT 訂閱 · ${currentModel()}${bridge.checked && !bridge.signedIn ? ' · 未登入' : ''}`
      : `API · ${s.settings.model} · 語音 ${s.settings.realtimeModel}`;
  }

  // ───── 訊息 ─────
  function msgHTML(m) {
    const cls = m.kind === 'checkin' ? 'checkin' : m.kind === 'voice' ? 'voice' : '';
    const head = m.kind === 'checkin' ? `<div class="mh">⏰ 健康巡檢 · ${new Date(m.t).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>` : m.kind === 'voice' ? '<div class="mh">🎙 語音</div>' : '';
    const tl = (m.tools || []).map((t) => `<span class="tool">🔧 ${esc(TOOL_LABEL[t] || t)}</span>`).join('');
    return `<div class="msg ${m.role} ${cls}">${head}${tl ? `<div class="tools">${tl}</div>` : ''}<div class="bubble">${m.role === 'user' ? esc(m.content).replace(/\n/g, '<br>') : md(m.content)}</div></div>`;
  }
  function renderMsgs() {
    const s = load();
    if (!s.chat.length) {
      msgs.innerHTML = `<div class="agent-hello"><div class="orb big"></div><h4>嗨，我是你的 AI 健康助理</h4>
        <p>我已經讀過你的健檢報告與 Apple 健康數據。可以問我：這餐吃什麼、今天怎麼運動、某個數值是什麼意思；也可以按 🎙 直接用講的。</p>
        <p class="small muted">每${s.settings.interval ? ` ${s.settings.interval / 60} 小時` : '次你按 ⏰'}我會幫你做一次健康巡檢，給飲食與運動建議。</p></div>`;
    } else msgs.innerHTML = s.chat.map(msgHTML).join('');
    msgs.scrollTop = msgs.scrollHeight;
    renderToday();
  }
  function push(m) {
    const s = load();
    s.chat.push({ t: Date.now(), ...m });
    save();
    if (!panel.hidden) renderMsgs();
    else $('.badge', $('#agent-fab')).hidden = false;
  }

  function history() {
    return load().chat.filter((m) => m.content).slice(-16).map((m) => ({ role: m.role, content: m.kind === 'checkin' ? `（自動巡檢）${m.content}` : m.content }));
  }

  async function ask(text) {
    if (busy) return;
    showSettings(false);
    push({ role: 'user', content: text });
    await respond([{ role: 'system', content: systemPrompt(ctx.getState()) }, ...history()]);
  }

  // 執行一輪模型回應，畫面上即時串流
  async function respond(messages, { kind } = {}) {
    busy = true;
    $('#ag-send').disabled = true;
    msgs.querySelector('.agent-hello')?.remove();
    const live = document.createElement('div');
    live.className = `msg assistant ${kind || ''} live`;
    live.innerHTML = `${kind === 'checkin' ? '<div class="mh">⏰ 健康巡檢中…</div>' : ''}<div class="tools"></div><div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div>`;
    msgs.appendChild(live);
    msgs.scrollTop = msgs.scrollHeight;
    const used = [];
    abort = new AbortController();
    try {
      const { text } = await runAgent(messages, tools, {
        signal: abort.signal,
        onDelta: (t) => { $('.bubble', live).innerHTML = md(t); msgs.scrollTop = msgs.scrollHeight; },
        onTool: (name, args, result) => {
          if (result) return;
          used.push(name);
          $('.tools', live).insertAdjacentHTML('beforeend', `<span class="tool">🔧 ${esc(TOOL_LABEL[name] || name)}</span>`);
        },
      });
      live.remove();
      if (text) push({ role: 'assistant', content: text, tools: used, kind });
      return text;
    } catch (e) {
      live.remove();
      if (e.name !== 'AbortError') {
        msgs.insertAdjacentHTML('beforeend', `<div class="msg system"><div class="bubble">⚠ ${esc(e.message || e)}</div></div>`);
        msgs.scrollTop = msgs.scrollHeight;
      }
      return null;
    } finally {
      busy = false;
      abort = null;
      $('#ag-send').disabled = false;
    }
  }

  // ───── 每小時健康巡檢 ─────
  async function checkin(manual = false) {
    if (busy || voice) return;
    const s = load();
    s.lastCheckin = Date.now();
    save();
    const slot = mealSlot();
    const prompt = `請做一次例行「健康巡檢」。先呼叫 get_today_context${manual ? '、get_health_overview' : ''} 看最新狀況，然後用以下格式回覆（總共 180 字以內）：
**現況**：一句話總結今天到目前為止的狀態（步數、運動、睡眠、已吃的餐點；資料過期就說明）。
**🍱 ${slot}建議**：1–2 個具體餐點選擇（台灣容易買到），附大概熱量與理由（連結到他的健檢異常或目標）。
**🏃 運動建議**：接下來幾小時可做的具體運動（種類、時間、強度）；如果已經很晚就建議伸展或放鬆。
**⚠ 提醒**：只有真的需要時才寫（例如數據異常、該補水、該睡了）。`;
    const text = await respond([{ role: 'system', content: systemPrompt(ctx.getState()) }, ...history().slice(-6), { role: 'user', content: prompt }], { kind: 'checkin' });
    renderToday();
    if (text && !manual) notify(text);
  }

  function notify(text) {
    const s = load().settings;
    if (!panel.hidden && !document.hidden) return;
    $('.badge', $('#agent-fab')).hidden = false;
    if (!s.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
    const body = text.replace(/\*\*/g, '').replace(/\n+/g, ' ').slice(0, 160);
    try {
      const n = new Notification('HEALTH//SCAN 健康巡檢', { body, tag: 'health-checkin', icon: undefined });
      n.onclick = () => { window.focus(); open(); n.close(); };
    } catch (e) { /* 部分瀏覽器（例如 iOS）不支援頁面直接發通知 */ }
  }

  function quiet(d = new Date()) {
    const { quietStart: a, quietEnd: b } = load().settings;
    if (a === b) return false;
    const h = d.getHours();
    return a < b ? h >= a && h < b : h >= a || h < b;
  }
  function due() {
    const s = load();
    if (!s.settings.interval || !ready() || busy || voice || quiet()) return false;
    if (ctx.getState().isSample) return false; // 範例資料不自動巡檢，避免浪費額度
    return Date.now() - s.lastCheckin >= s.settings.interval * 60000 - 30000;
  }
  const bootAt = Date.now();
  setInterval(() => { if (Date.now() - bootAt > 20000 && due()) checkin(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - bootAt > 20000 && due()) checkin(); });

  // ───── 即時語音 ─────
  async function startVoice() {
    const sub = load().settings.provider === 'chatgpt';
    if (!navigator.mediaDevices?.getUserMedia || (sub ? !browserVoiceSupported() && !window.RTCPeerConnection : !window.RTCPeerConnection)) {
      ctx.toast(sub ? '這個瀏覽器不支援語音辨識，請改用 Chrome、Edge 或 Safari' : '這個瀏覽器不支援即時語音（需要 WebRTC 與麥克風權限）');
      return;
    }
    abort?.abort();
    showSettings(false);
    $('#ag-vsub').textContent = sub ? '' : `Realtime · ${load().settings.realtimeModel}`;
    $('#ag-voice').hidden = false;
    $('#ag-mic').classList.add('on');
    panel.classList.add('voice-on');
    const L = { connecting: '連線中…', listening: '請說話，我在聽', hearing: '聽你說…', thinking: '思考中…', speaking: sub ? '回答中（點光球可以打斷）' : '回答中（可以直接打斷我）', idle: '已結束', error: '連線失敗', muted: '已靜音' };
    const onState = (st, interim) => {
      $('#ag-vstate').textContent = interim ? (st === 'hearing' ? `「${interim}」` : interim) : L[st] || st;
      panel.dataset.vstate = st;
    };
    const onError = (e) => { ctx.toast(esc(e.message || e), 6000); msgs.insertAdjacentHTML('beforeend', `<div class="msg system"><div class="bubble">⚠ ${esc(e.message || e)}</div></div>`); stopVoice(); };
    if (sub && load().settings.voiceEngine !== 'browser' && window.RTCPeerConnection) {
      // 訂閱模式優先試 GPT-Live（gpt-live-1-codex，同 AIOS）：語音模型負責聽說，需要做事時交辦給 ChatGPT＋健康工具
      voice = new LiveSession({
        instructions: liveInstructions(ctx.getState()),
        delegate: async (text, transcript, signal) => {
          const { text: reply } = await runAgent([
            { role: 'system', content: `${systemPrompt(ctx.getState(), { voice: true })}\n\n# 交辦\n以下是語音助理轉交的請求，你的回答會由語音助理念給使用者聽：直接給結論與具體建議，2–4 句、口語、不要符號格式。` },
            ...transcript.slice(-8),
            { role: 'user', content: text },
          ], tools, {
            signal,
            onTool: (name, args, result) => { if (!result) $('#ag-vstate').textContent = `🔧 ${TOOL_LABEL[name] || name}…`; },
          });
          return reply;
        },
        onState,
        onTranscript: (role, text) => push({ role, content: text, kind: 'voice' }),
        onError,
      });
      drawOrb();
      try {
        await voice.start();
        $('#ag-vsub').textContent = `GPT-Live · ${voice.model} ＋ ${currentModel()}`;
        return;
      } catch (e) {
        cancelAnimationFrame(rafId);
        voice = null;
        const fb = browserVoiceSupported();
        msgs.insertAdjacentHTML('beforeend', `<div class="msg system"><div class="bubble">⚠ ${esc(e.message || e)}${fb ? '<br>先改用瀏覽器語音辨識＋朗讀。' : ''}</div></div>`);
        msgs.scrollTop = msgs.scrollHeight;
        if (!fb) { stopVoice(); return; }
      }
    }
    if (sub) {
      // 訂閱模式：瀏覽器語音辨識 → ChatGPT（含工具）→ 瀏覽器朗讀
      voice = new BrowserVoice({
        onState,
        onTranscript: (role, text) => push({ role, content: text, kind: 'voice' }),
        onError: (e) => { if (/權限|網路|不支援|麥克風/.test(e.message)) onError(e); else msgs.insertAdjacentHTML('beforeend', `<div class="msg system"><div class="bubble">⚠ ${esc(e.message || e)}</div></div>`); },
        respond: async (text, onDelta) => {
          const used = [];
          const { text: reply } = await runAgent([{ role: 'system', content: systemPrompt(ctx.getState(), { voice: true }) }, ...history()], tools, {
            onDelta,
            onTool: (name, args, result) => { if (!result) { used.push(name); $('#ag-vstate').textContent = `🔧 ${TOOL_LABEL[name] || name}…`; } },
          });
          if (reply) push({ role: 'assistant', content: reply, kind: 'voice', tools: used });
          return reply;
        },
      });
      drawOrb();
      $('#ag-vsub').textContent = `瀏覽器語音 ＋ ${currentModel()}`;
      try { await voice.start(); } catch (e) { onError(e); }
      return;
    }
    voice = new VoiceSession({
      tools,
      instructions: systemPrompt(ctx.getState(), { voice: true }),
      onState,
      onTranscript: (role, text) => push({ role, content: text, kind: 'voice' }),
      onTool: (name, args, result) => { if (!result) $('#ag-vstate').textContent = `🔧 ${TOOL_LABEL[name] || name}…`; },
      onError,
    });
    drawOrb();
    try { await voice.start(); } catch (e) { /* onError 已處理 */ }
  }
  function stopVoice() {
    voice?.stop();
    voice = null;
    cancelAnimationFrame(rafId);
    $('#ag-voice').hidden = true;
    $('#ag-mic').classList.remove('on');
    $('#ag-mute').classList.remove('on');
    $('#ag-mute').textContent = '🔇 靜音';
    panel.classList.remove('voice-on');
    delete panel.dataset.vstate;
  }
  // 語音光球：依說話音量脈動的粒子環
  function drawOrb() {
    const cv = $('#ag-orb');
    const g = cv.getContext('2d');
    const W = cv.width, H = cv.height, cx = W / 2, cy = H / 2;
    let u = 0, b = 0;
    const tick = (time) => {
      if (!voice) return;
      u += ((voice.level('user') || 0) - u) * 0.25;
      b += ((voice.level('bot') || 0) - b) * 0.25;
      const t = time / 1000;
      g.clearRect(0, 0, W, H);
      const lv = Math.max(u, b);
      const col = b > u ? [33, 243, 195] : [47, 184, 255];
      const R = 92 + lv * 46;
      const grd = g.createRadialGradient(cx, cy, 10, cx, cy, R * 1.6);
      grd.addColorStop(0, `rgba(${col},0.55)`); grd.addColorStop(0.5, `rgba(${col},0.14)`); grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd; g.beginPath(); g.arc(cx, cy, R * 1.6, 0, Math.PI * 2); g.fill();
      for (let ring = 0; ring < 3; ring++) {
        g.beginPath();
        for (let i = 0; i <= 160; i++) {
          const a = (i / 160) * Math.PI * 2;
          const n = Math.sin(a * (3 + ring) + t * (1.2 + ring * 0.7)) * Math.cos(a * 2 - t * 0.9) * (6 + lv * 30);
          const r = R - ring * 16 + n;
          const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
          i ? g.lineTo(x, y) : g.moveTo(x, y);
        }
        g.strokeStyle = `rgba(${col},${0.85 - ring * 0.25})`;
        g.lineWidth = 2.2 - ring * 0.5;
        g.shadowColor = `rgb(${col})`; g.shadowBlur = 18;
        g.stroke();
      }
      g.shadowBlur = 0;
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  // ───── 設定 ─────
  function showSettings(on) {
    $('#ag-settings').hidden = !on;
    msgs.hidden = on;
    $('#ag-chips').hidden = on;
    $('#ag-form').hidden = on;
    $('#ag-gear').classList.toggle('on', on);
    if (on) fillSettings(); else renderMsgs();
  }
  function fillSettings() {
    const s = load();
    const st = s.settings;
    const sub = st.provider === 'chatgpt';
    const hours =(sel) => Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === sel ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('');
    $('#ag-settings').innerHTML = `
      <section>
        <h4>🔐 連接 ChatGPT</h4>
        <label class="consent"><input type="checkbox" id="as-consent" ${st.consent ? 'checked' : ''}>
          <span>我了解：使用 AI 助理時，我的健檢與健康數據摘要會傳送給 <b>OpenAI（ChatGPT）</b>處理。網站本身不會收集任何資料。</span></label>
        <div class="seg" role="radiogroup">
          <label><input type="radio" name="as-prov" value="chatgpt" ${sub ? 'checked' : ''}><span><b>ChatGPT 訂閱</b><small>用 Plus / Pro 方案額度，免 API 金鑰</small></span></label>
          <label><input type="radio" name="as-prov" value="apikey" ${sub ? '' : 'checked'}><span><b>API 金鑰</b><small>按用量付費，支援 Realtime 即時語音</small></span></label>
        </div>
        <div id="as-sub" ${sub ? '' : 'hidden'}>
          <div class="bridge-status" id="as-bridge">檢查橋接器中…</div>
          <div class="row wrap"><button class="btn primary" id="as-login">登入 ChatGPT</button><button class="btn" id="as-recheck">重新檢查</button><button class="btn ghost" id="as-logout" hidden>登出</button></div>
          <label>模型（留空＝自動）<input id="as-submodel" list="as-submodels" value="${st.subModelAuto ? '' : esc(st.subModel)}" placeholder="${st.subModelAuto && st.subModel ? `自動（目前：${esc(st.subModel)}）` : '自動'}" spellcheck="false"></label>
          <datalist id="as-submodels"></datalist>
          <details ${bridge.reachable ? '' : 'open'}><summary class="small muted">怎麼啟動 ChatGPT 橋接器？</summary>
            <ol class="small steps">
              <li>電腦安裝 <a href="https://nodejs.org/" target="_blank" rel="noopener">Node.js</a>（22 以上）。</li>
              <li>下載這個 repo（<a href="https://github.com/pcpcchen-coder/HealthReport/archive/refs/heads/main.zip" target="_blank" rel="noopener">ZIP</a> 或 git clone），在資料夾裡執行：<code>node bridge/chatgpt-bridge.mjs</code></li>
              <li>會自動打開 <code>http://127.0.0.1:1455/</code>，在那裡按「登入 ChatGPT」，用你的 ChatGPT 帳號授權。</li>
            </ol>
            <p class="small muted">登入方式與 AIOS 相同（ChatGPT／Codex 登入）：登入只能回到你電腦上的 127.0.0.1:1455，token 也不放在瀏覽器裡，所以需要這個小橋接器（token 存在 <code>~/.healthscan/codex.json</code>）。橋接器要開著助理才能用；手機請改用 API 金鑰模式。</p>
            <label>橋接器位址 <input id="as-bridge-url" value="${esc(st.bridgeUrl)}"></label>
          </details>
        </div>
        <div id="as-api" ${sub ? 'hidden' : ''}>
          <label>API 金鑰 <input type="password" id="as-key" value="${esc(st.apiKey)}" placeholder="sk-..." autocomplete="off" spellcheck="false"></label>
          <p class="small muted">到 <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">platform.openai.com/api-keys</a> 建立。金鑰只存在這個瀏覽器；建議建立專用的 Project 金鑰並設定每月額度上限。</p>
          <details><summary class="small muted">進階：模型與代理伺服器</summary>
            <label>對話模型 <input id="as-model" list="as-models" value="${esc(st.model)}"></label>
            <datalist id="as-models">${MODEL_HINTS.map((m) => `<option value="${m}">`).join('')}</datalist>
            <label>語音模型 <input id="as-rt" value="${esc(st.realtimeModel)}"></label>
            <label>API 位址 <input id="as-base" value="${esc(st.baseUrl)}"></label>
            <p class="small muted">不想把金鑰放在瀏覽器？可以部署 repo 裡的 <code>server/openai-proxy-worker.js</code>（Cloudflare Worker），把 API 位址改成它，金鑰欄改填 Worker 的 ACCESS_TOKEN。</p>
          </details>
        </div>
        <div class="row"><button class="btn" id="as-test">測試連線</button><span class="small" id="as-test-r"></span></div>
      </section>
      <section>
        <h4>🎙 語音</h4>
        ${sub ? `
        <label>語音引擎 <select id="as-engine">
          <option value="live" ${st.voiceEngine !== 'browser' ? 'selected' : ''}>GPT-Live 全雙工語音（實驗，用訂閱額度）</option>
          <option value="browser" ${st.voiceEngine === 'browser' ? 'selected' : ''}>瀏覽器語音辨識＋朗讀</option></select></label>
        <div class="row"><label>語音模型 <input id="as-live-model" value="${esc(st.liveModel)}" placeholder="預設（${LIVE_MODEL}）" spellcheck="false"></label>
          <label>聲音 <select id="as-live-voice"><option value="">預設</option>${LIVE_VOICES.map((v) => `<option ${v === st.liveVoice ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
        <p class="small muted">GPT-Live 可以邊聽邊說、隨時打斷；查資料、記錄飲食運動等由「${esc(currentModel())}」加上健康工具處理後再念給你聽。語音模型建議留空（伺服器可能拒絕指定模型）。若不能用，會自動改用瀏覽器語音。</p>` : `
        <p class="small muted">API 金鑰模式：使用 OpenAI Realtime 即時語音，可以隨時打斷。</p>
        <label id="as-voice-wrap">聲音 <select id="as-voice">${VOICES.map((v) => `<option ${v === st.voice ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`}
      </section>
      <section>
        <h4>⏰ 自動健康巡檢</h4>
        <label>頻率 <select id="as-int">${[[0, '關閉'], [60, '每 1 小時'], [120, '每 2 小時'], [180, '每 3 小時'], [240, '每 4 小時']].map(([v, l]) => `<option value="${v}" ${v === st.interval ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <div class="row"><label>勿擾 從 <select id="as-qs">${hours(st.quietStart)}</select></label><label>到 <select id="as-qe">${hours(st.quietEnd)}</select></label></div>
        <label class="consent"><input type="checkbox" id="as-notify" ${st.notify ? 'checked' : ''}><span>巡檢結果用桌面通知提醒我（網頁需開著，可以在背景分頁）</span></label>
        <p class="small muted">巡檢會分析你最新的數據、今天的飲食運動紀錄，給你這一餐與接下來的運動建議。${sub ? '訂閱模式使用你的 ChatGPT 方案額度（Plus 有 5 小時用量上限，與其他 App 共用）。' : '每次約花費 NT$0.1 以下（gpt-5-mini）。'}</p>
      </section>
      <section>
        <h4>🥗 我的偏好（助理會記住）</h4>
        <label>飲食型態 <input id="ap-diet" value="${esc(s.prefs.diet)}" placeholder="例：外食為主、蛋奶素、少碳水"></label>
        <label>過敏 / 禁忌 <input id="ap-allergies" value="${esc(s.prefs.allergies)}" placeholder="例：花生、海鮮"></label>
        <label>不吃的東西 <input id="ap-dislikes" value="${esc(s.prefs.dislikes)}" placeholder="例：苦瓜、內臟"></label>
        <label>健康目標 <input id="ap-goals" value="${esc(s.prefs.goals)}" placeholder="例：降低 LDL、半年減 5 公斤"></label>
        <label>其他 <input id="ap-notes" value="${esc(s.prefs.notes)}" placeholder="例：膝蓋不好、不能跑步"></label>
      </section>
      <div class="row wrap">
        <button class="btn primary" id="as-save">儲存</button>
        <button class="btn" id="as-clear-chat">清除對話</button>
        <button class="btn danger" id="as-wipe">清除助理所有資料</button>
      </div>`;
    $$('[name="as-prov"]').forEach((r) => (r.onchange = () => { collect(); fillSettings(); }));
    if (sub) {
      paintBridge();
      checkBridge().then(paintBridge);
      $('#as-recheck').onclick = async () => { collect(); $('#as-bridge').textContent = '檢查中…'; await checkBridge(); paintBridge(); };
      $('#as-login').onclick = () => {
        collect();
        if (!bridge.reachable) { ctx.toast('找不到 ChatGPT 橋接器，請先在電腦執行 node bridge/chatgpt-bridge.mjs', 6000); return; }
        window.open(`${bridgeBase()}/auth/login`, 'chatgpt-login', 'width=520,height=720');
        watchLogin();
      };
      $('#as-logout').onclick = async () => { await bridgeLogout(); paintBridge(); ctx.toast('已登出 ChatGPT'); };
    }
    $('#as-test').onclick = async () => {
      collect();
      const r = $('#as-test-r');
      r.textContent = '連線中…';
      try {
        if (sub) { await checkBridge(); paintBridge(); }
        const ids = await listModels();
        r.innerHTML = `<span style="color:var(--normal)">✓ 連線成功${sub ? `（${ids.length} 個模型可用）` : ''}</span>`;
        if (sub) {
          fillSubModels(ids);
          r.insertAdjacentHTML('beforeend', '<br><span class="muted">測試模型回應中…</span>');
          await runAgent([{ role: 'system', content: '只回覆「OK」兩個字。' }, { role: 'user', content: 'ping' }], [], {});
          const m = load().settings.subModel;
          r.innerHTML = `<span style="color:var(--normal)">✓ 連線成功，模型 <b>${esc(m)}</b> 可以使用</span>`;
          if ($('#as-submodel') && !$('#as-submodel').value) $('#as-submodel').placeholder = `自動（目前：${m}）`;
          renderToday();
          return;
        }
        const chat = ids.filter((i) => /^(gpt|o\d|chatgpt)/.test(i) && !/realtime|audio|transcribe|tts|image|search|embedding/.test(i));
        if (chat.length) $('#as-models').innerHTML = chat.map((m) => `<option value="${m}">`).join('');
        const rt = ids.filter((i) => /realtime/.test(i));
        if (rt.length && !rt.includes($('#as-rt').value)) r.innerHTML += `<span class="muted">（可用語音模型：${esc(rt.slice(0, 4).join('、'))}）</span>`;
      } catch (e) { r.innerHTML = `<span style="color:var(--abnormal)">✗ ${esc(e.message)}</span>`; }
    };
    $('#as-save').onclick = async () => {
      collect();
      if (load().settings.notify && 'Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch (e) { /* ignore */ } }
      if (!load().settings.consent) { ctx.toast('需要勾選同意，才能使用 AI 助理'); return; }
      if (load().settings.provider === 'chatgpt') await checkBridge();
      if (!ready()) { ctx.toast(load().settings.provider === 'chatgpt' ? '請先啟動橋接器並登入 ChatGPT' : '請輸入 API 金鑰'); return; }
      ctx.toast('已儲存');
      showSettings(false);
    };
    $('#as-clear-chat').onclick = () => { load().chat = []; save(); ctx.toast('對話已清除'); };
    $('#as-wipe').onclick = () => {
      if (!confirm('清除 AI 助理的金鑰、設定、偏好、飲食運動紀錄與對話？')) return;
      wipe();
      fillSettings();
      ctx.toast('AI 助理資料已清除');
    };
  }
  function collect() {
    const s = load();
    const v = (id) => $(id)?.value.trim();
    Object.assign(s.settings, {
      provider: $('[name="as-prov"]:checked')?.value || 'chatgpt',
      voiceEngine: $('#as-engine') ? $('#as-engine').value : s.settings.voiceEngine, liveModel: $('#as-live-model') ? v('#as-live-model') : s.settings.liveModel, liveVoice: $('#as-live-voice') ? $('#as-live-voice').value : s.settings.liveVoice, bridgeUrl: v('#as-bridge-url') || s.settings.bridgeUrl, 
      consent: $('#as-consent').checked, apiKey: v('#as-key'), model: v('#as-model') || 'gpt-5-mini', realtimeModel: v('#as-rt') || 'gpt-realtime',
      baseUrl: v('#as-base') || 'https://api.openai.com/v1', voice: v('#as-voice') || s.settings.voice, interval: +v('#as-int'), quietStart: +v('#as-qs'), quietEnd: +v('#as-qe'), notify: $('#as-notify').checked,
    });
    for (const k of ['diet', 'allergies', 'dislikes', 'goals', 'notes']) s.prefs[k] = v(`#ap-${k}`);
    // 模型欄留空＝自動：保留自動找到的模型；有填就以使用者為準
    const sm = $('#as-submodel')?.value.trim();
    if (sm != null && (sm || !s.settings.subModelAuto)) Object.assign(s.settings, { subModel: sm, subModelAuto: false });
    save();
    renderToday();
  }

  // ───── ChatGPT 橋接器 ─────
  function paintBridge() {
    const el = $('#as-bridge');
    if (!el) return;
    const onPages = location.hostname.endsWith('github.io');
    if (!bridge.checked) el.innerHTML = '檢查橋接器中…';
    else if (!bridge.reachable) {
      el.innerHTML = `<span class="bad">● 找不到橋接器</span>：請在電腦執行 <code>node bridge/chatgpt-bridge.mjs</code>${onPages ? `，然後改用 <a href="${esc(bridgeBase())}/" target="_blank" rel="noopener">${esc(bridgeBase())}/</a> 開啟（最穩定；資料可用「匯出 / 匯入」搬過去）` : ''}。`;
    } else if (!bridge.signedIn) el.innerHTML = '<span class="warn">● 橋接器已連線</span>，尚未登入 ChatGPT。';
    else el.innerHTML = `<span class="ok">● 已連接 ChatGPT</span>${bridge.email ? `：${esc(bridge.email)}` : ''}${bridge.plan ? `（${esc(bridge.plan)}）` : ''}`;
    if (bridge.reachable && (bridge.version || 1) < 2) el.innerHTML += '<br><span class="warn">⚠ 橋接器是舊版：請更新 repo（git pull 或重新下載 ZIP）後重新執行，並重新登入一次。</span>';
    else if (bridge.reachable && !bridge.signedIn && bridge.error) el.innerHTML += `<br><span class="bad">${esc(bridge.error)}</span>`;
    if ($('#as-logout')) $('#as-logout').hidden = !bridge.signedIn;
    if ($('#as-login')) $('#as-login').textContent = bridge.signedIn ? '重新登入' : '登入 ChatGPT';
    renderToday();
    if (bridge.signedIn && !modelsLoaded) { modelsLoaded = true; listModels().then(fillSubModels).catch(() => {}); }
  }
  let modelsLoaded = false;
  function fillSubModels(ids) {
    const dl = $('#as-submodels');
    if (!dl) return;
    dl.innerHTML = ids.map((m) => `<option value="${esc(m)}">`).join('');
    const r = $('#as-test-r');
    if (r && !ids.length) r.innerHTML = '<span style="color:var(--watch)">⚠ ChatGPT 沒有回傳模型清單，請在「模型」欄自己輸入模型名稱。</span>';
  }
  let loginTimer;
  function watchLogin() {
    clearInterval(loginTimer);
    const until = Date.now() + 180000;
    loginTimer = setInterval(async () => {
      await checkBridge();
      paintBridge();
      if (bridge.signedIn || Date.now() > until) {
        clearInterval(loginTimer);
        if (bridge.signedIn) ctx.toast(`✓ 已連接 ChatGPT${bridge.email ? `（${esc(bridge.email)}）` : ''}`);
      }
    }, 2000);
  }
  if (S.settings.provider === 'chatgpt') checkBridge().then(() => { renderToday(); if (!panel.hidden && !$('#ag-settings').hidden) paintBridge(); });

  renderToday();
  return { open, close, ask, checkin };
}
