// 與 ChatGPT 對話：
//  - 'chatgpt'：ChatGPT 訂閱（Sign in with ChatGPT），經由本機橋接器呼叫 Responses API（store:false、stream:true、無狀態）
//  - 'apikey'：OpenAI API 金鑰，呼叫 Chat Completions
// 兩者都支援串流與工具呼叫迴圈。
import { load, save, bridge } from './store.js?v=dev';
import { chatToolSpec, runTool } from './tools.js?v=dev';

export class ApiError extends Error {}

const provider = () => load().settings.provider;
export const base = () => (provider() === 'chatgpt' ? load().settings.bridgeUrl.replace(/\/+$/, '') + '/v1' : load().settings.baseUrl.replace(/\/+$/, ''));
export const bridgeBase = () => load().settings.bridgeUrl.replace(/\/+$/, '');

function headers(extra = {}) {
  const s = load().settings;
  const h = { ...extra };
  if (s.provider !== 'chatgpt' && s.apiKey) h.Authorization = `Bearer ${s.apiKey}`;
  return h;
}

const SUB_ERR = {
  not_signed_in: '尚未登入 ChatGPT，請到 ⚙ 設定按「登入 ChatGPT」。',
  subscription_sharing_usage_limit_exceeded: '你的 ChatGPT 方案用量已達上限（或這個 App 的每週上限），請稍後再試，或到 ChatGPT 設定調高上限。',
  subscription_sharing_usage_unavailable: 'ChatGPT 方案用量暫時無法使用，請稍後再試。',
  subscription_sharing_user_not_eligible: '這個 ChatGPT 帳號不能在其他 App 使用方案額度（需要 Plus 或 Pro）。',
  subscription_sharing_invalid_user: 'ChatGPT 登入已失效，請重新登入。',
  subscription_sharing_user_unavailable: 'ChatGPT 帳號暫時無法使用，請稍後再試。',
  subscription_sharing_route_not_supported: '這個功能不支援用 ChatGPT 訂閱額度。',
};

async function failText(res) {
  let msg = `${res.status} ${res.statusText}`, code = '', param = '';
  try {
    const j = await res.json();
    code = j.error?.code || j.error?.type || '';
    param = j.error?.param || '';
    msg = j.error?.message || j.detail || (typeof j.error === 'string' ? j.error : msg);
  } catch (e) { /* ignore */ }
  if (SUB_ERR[code]) msg = SUB_ERR[code];
  else if (res.status === 401) msg = provider() === 'chatgpt' ? SUB_ERR.subscription_sharing_invalid_user : 'API 金鑰無效或已過期（401）。請到 ⚙ 設定重新輸入。';
  else if (res.status === 429) msg = `額度不足或請求太頻繁（429）：${msg}`;
  const e = new ApiError(msg);
  Object.assign(e, { status: res.status, code, param });
  return e;
}

// 橋接器狀態
export async function checkBridge() {
  try {
    const r = await fetch(`${bridgeBase()}/auth/status`, { cache: 'no-store' });
    const j = await r.json();
    Object.assign(bridge, { reachable: j.bridge === 'healthscan-chatgpt', signedIn: !!j.signedIn, email: j.email, checked: true });
  } catch (e) {
    Object.assign(bridge, { reachable: false, signedIn: false, email: null, checked: true });
  }
  return bridge;
}
export async function bridgeLogout() {
  await fetch(`${bridgeBase()}/auth/logout`, { method: 'POST' });
  return checkBridge();
}

export async function listModels() {
  const res = await fetch(`${base()}/models`, { headers: headers() });
  if (!res.ok) throw await failText(res);
  const j = await res.json();
  const ids = (j.data || []).map((m) => m.id);
  return provider() === 'chatgpt' ? ids : ids.sort();
}

// 訂閱模式：沒指定模型時自動挑第一個可用的
export async function subModel() {
  const s = load().settings;
  if (s.subModel) return s.subModel;
  let ids = [];
  try { ids = await listModels(); } catch (e) { if (e.status === 401) throw e; }
  const pick = ids.find((i) => !/realtime|live|audio|transcribe|tts|image|embedding|moderation/.test(i)) || ids[0];
  if (pick) { s.subModel = pick; s.subModelAuto = true; save(); return pick; }
  // 拿不到清單：依序試官方文件範例中的模型（成功後記住）
  const next = FALLBACK_MODELS.find((m) => !triedModels.has(m));
  if (!next) { triedModels.clear(); throw new ApiError('取不到可用的模型。請到 ⚙ 設定的「模型」欄直接輸入模型名稱，並把橋接器視窗中「模型清單」那一行截圖回報。'); }
  autoModel = next;
  return next;
}
export const FALLBACK_MODELS = ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5'];
const triedModels = new Set();
let autoModel = null;
// 自動猜測的模型成功 → 記住；失敗 → 換下一個
function modelWorked() { if (autoModel) { Object.assign(load().settings, { subModel: autoModel, subModelAuto: true }); save(); autoModel = null; } }
function modelFailed() { if (autoModel) { triedModels.add(autoModel); autoModel = null; return true; } return false; }
export const currentModel = () => (provider() === 'chatgpt' ? load().settings.subModel || '自動' : load().settings.model);

// SSE 逐行讀取
async function* sse(res) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { yield JSON.parse(data); } catch (e) { /* ignore */ }
    }
  }
}

// ───── Chat Completions（API 金鑰模式） ─────
async function chatOnce(messages, tools, { onDelta, signal }) {
  const body = { model: load().settings.model, messages, stream: true };
  if (tools?.length) { body.tools = chatToolSpec(tools); body.tool_choice = 'auto'; }
  const res = await fetch(`${base()}/chat/completions`, { method: 'POST', signal, headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
  if (!res.ok) throw await failText(res);
  let content = '';
  const calls = [];
  for await (const j of sse(res)) {
    if (j.error) throw new ApiError(j.error.message || 'API 錯誤');
    const d = j.choices?.[0]?.delta;
    if (!d) continue;
    if (d.content) { content += d.content; onDelta?.(content); }
    for (const tc of d.tool_calls || []) {
      const c = (calls[tc.index ?? 0] ||= { id: '', type: 'function', function: { name: '', arguments: '' } });
      if (tc.id) c.id = tc.id;
      if (tc.function?.name) c.function.name += tc.function.name;
      if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
    }
  }
  const msg = { role: 'assistant', content: content || null };
  const tc = calls.filter(Boolean);
  if (tc.length) msg.tool_calls = tc;
  return msg;
}

async function runChat(messages, tools, { onDelta, onTool, signal, maxSteps }) {
  const convo = [...messages];
  for (let step = 0; step < maxSteps; step++) {
    const msg = await chatOnce(convo, step === maxSteps - 1 ? null : tools, { onDelta, signal });
    convo.push(msg);
    if (!msg.tool_calls) return { text: msg.content || '' };
    for (const c of msg.tool_calls) {
      onTool?.(c.function.name, c.function.arguments, null);
      const result = await runTool(tools, c.function.name, c.function.arguments);
      onTool?.(c.function.name, c.function.arguments, result);
      convo.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(result).slice(0, 24000) });
    }
  }
  return { text: '' };
}

// ───── Responses API（ChatGPT 訂閱模式，無狀態：每次送完整 input） ─────
// 官方建議把自訂工具放在 namespace 裡；若伺服器不接受，自動改用一般的 function 工具。
const NS = 'health';
let toolForm = 'namespace';
let useInclude = true;
const fnDefs = (tools) => tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
const toolField = (tools) => (toolForm === 'namespace'
  ? [{ type: 'namespace', name: NS, description: 'HEALTH//SCAN 健康資料與操作工具', tools: fnDefs(tools) }]
  : fnDefs(tools));
const plainName = (n) => String(n || '').replace(new RegExp(`^${NS}[.:/_]+`), '');

async function responsesOnce(instructions, input, tools, { onDelta, signal }) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const body = { model: await subModel(), instructions, input, store: false, stream: true };
    if (tools?.length) body.tools = toolField(tools);
    if (useInclude) body.include = ['reasoning.encrypted_content'];
    const res = await fetch(`${base()}/responses`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const e = await failText(res);
      // 不支援的參數：拿掉後重試
      if (res.status === 400 && useInclude && /include|reasoning/.test(e.param + e.message)) { useInclude = false; continue; }
      if (res.status === 400 && tools?.length && toolForm === 'namespace' && /tool|namespace/.test(e.param + e.message)) { toolForm = 'function'; continue; }
      const modelErr = res.status === 404 || /model/i.test(`${e.param} ${e.code}`) || /model/i.test(e.message) && res.status === 400;
      if (modelErr && modelFailed()) continue; // 自動猜的模型不行，換下一個
      if (modelErr) { load().settings.subModel = ''; save(); }
      throw e;
    }
    modelWorked();
    let text = '';
    const items = [];
    for await (const ev of sse(res)) {
      switch (ev.type) {
        case 'response.output_text.delta': text += ev.delta || ''; onDelta?.(text); break;
        case 'response.output_item.done': if (ev.item) items.push(ev.item); break;
        case 'response.failed': case 'response.incomplete': {
          const er = ev.response?.error || ev.response?.incomplete_details || {};
          if (ev.type === 'response.incomplete' && text) break;
          throw new ApiError(SUB_ERR[er.code] || er.message || er.reason || '回應失敗');
        }
        case 'error': throw new ApiError(SUB_ERR[ev.code || ev.error?.code] || ev.message || ev.error?.message || 'API 錯誤');
        default: break;
      }
    }
    if (!text) text = items.filter((i) => i.type === 'message').flatMap((i) => i.content || []).map((c) => c.text || '').join('');
    return { text, items };
  }
  throw new ApiError('請求格式不被接受');
}

async function runResponses(messages, tools, { onDelta, onTool, signal, maxSteps }) {
  const instructions = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const input = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
  for (let step = 0; step < maxSteps; step++) {
    const { text, items } = await responsesOnce(instructions, input, step === maxSteps - 1 ? null : tools, { onDelta, signal });
    const calls = items.filter((i) => i.type === 'function_call');
    if (!calls.length) return { text };
    // 無狀態：把模型的輸出（含推理與工具呼叫）原封不動接回 input
    for (const it of items) {
      if (it.type === 'reasoning' && !it.encrypted_content) continue;
      const { status, ...rest } = it;
      if (it.type !== 'reasoning') delete rest.id; // store:false 時伺服器沒有存這些 id，只送內容
      input.push(rest);
    }
    for (const c of calls) {
      const name = plainName(c.name);
      onTool?.(name, c.arguments, null);
      const result = await runTool(tools, name, c.arguments);
      onTool?.(name, c.arguments, result);
      input.push({ type: 'function_call_output', call_id: c.call_id, output: JSON.stringify(result).slice(0, 24000) });
    }
  }
  return { text: '' };
}

/**
 * 執行一輪對話：模型可以連續呼叫工具（最多 maxSteps 輪），最後回傳文字回答。
 * messages：[{role:'system'|'user'|'assistant', content}]
 */
export async function runAgent(messages, tools, { onDelta, onTool, signal, maxSteps = 6 } = {}) {
  const opts = { onDelta, onTool, signal, maxSteps };
  return provider() === 'chatgpt' ? runResponses(messages, tools, opts) : runChat(messages, tools, opts);
}
