// 與 ChatGPT 對話：
//  - 'chatgpt'：ChatGPT 訂閱（Codex 登入，同 AIOS），經由本機橋接器呼叫 chatgpt.com/backend-api/codex/responses（store:false、stream:true、無狀態）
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
  usage_limit_reached: null, // 橋接器已附上重置時間，直接顯示
  usage_not_included: '你的 ChatGPT 方案不包含這項用量（需要 Plus 或 Pro）。',
  no_model: '取不到可用的模型，請到 ⚙ 設定的「模型」欄輸入模型名稱。',
  model_rejected: null,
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
  else if (code in SUB_ERR) { /* 用伺服器的說明 */ }
  else if (res.status === 401) msg = provider() === 'chatgpt' ? 'ChatGPT 登入已失效，請到 ⚙ 設定重新登入。' : 'API 金鑰無效或已過期（401）。請到 ⚙ 設定重新輸入。';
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
    Object.assign(bridge, { reachable: j.bridge === 'healthscan-chatgpt', version: j.version || 1, signedIn: !!j.signedIn, email: j.email, plan: j.plan || null, error: j.error || null, checked: true });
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

// 訂閱模式：沒指定模型時用 Codex 模型清單中優先順序最高的（同 AIOS：不寫死模型）
export async function subModel() {
  const s = load().settings;
  if (s.subModel) return s.subModel;
  const ids = await listModels();
  if (!ids.length) throw new ApiError(SUB_ERR.no_model);
  Object.assign(s, { subModel: ids[0], subModelAuto: true });
  save();
  return ids[0];
}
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

// ───── Codex Responses（ChatGPT 訂閱模式，無狀態：每次送完整 input） ─────
// 工具用扁平的 function（strict:false），一次一個工具呼叫（同 AIOS codex-responses.ts）。
const fnDefs = (tools) => tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false }));
const toWire = (m) => (m.role === 'assistant'
  ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: String(m.content || '') }] }
  : { type: 'message', role: 'user', content: [{ type: 'input_text', text: String(m.content || '') }] });

async function responsesOnce(instructions, input, tools, { onDelta, signal }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const body = { model: await subModel(), instructions, input, include: ['reasoning.encrypted_content'] };
    if (tools?.length) Object.assign(body, { tools: fnDefs(tools), tool_choice: 'auto', parallel_tool_calls: false });
    const res = await fetch(`${base()}/responses`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const e = await failText(res);
      // 自動選的模型被拒絕：清掉、重查清單再試一次
      const modelErr = res.status === 404 || (res.status === 400 && /model/i.test(`${e.param} ${e.code} ${e.message}`));
      if (modelErr && load().settings.subModelAuto && attempt === 0) { load().settings.subModel = ''; save(); continue; }
      throw e;
    }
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
  throw new ApiError('模型不接受這個請求');
}

async function runResponses(messages, tools, { onDelta, onTool, signal, maxSteps }) {
  const instructions = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const input = messages.filter((m) => m.role !== 'system').map(toWire);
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
      const name = String(c.name || '');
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
