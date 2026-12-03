// ChatGPT（OpenAI Chat Completions）串流 + 工具呼叫迴圈
import { load } from './store.js?v=dev';
import { chatToolSpec, runTool } from './tools.js?v=dev';

export class ApiError extends Error {}

function headers(extra = {}) {
  const s = load().settings;
  const h = { ...extra };
  if (s.apiKey) h.Authorization = `Bearer ${s.apiKey}`;
  return h;
}
export const base = () => load().settings.baseUrl.replace(/\/+$/, '');

async function failText(res) {
  let msg = `${res.status} ${res.statusText}`;
  try { const j = await res.json(); if (j.error?.message) msg = j.error.message; } catch (e) { /* ignore */ }
  if (res.status === 401) msg = 'API 金鑰無效或已過期（401）。請到 ⚙ 設定重新輸入。';
  if (res.status === 429) msg = `額度不足或請求太頻繁（429）：${msg}`;
  return msg;
}

export async function listModels() {
  const res = await fetch(`${base()}/models`, { headers: headers() });
  if (!res.ok) throw new ApiError(await failText(res));
  const j = await res.json();
  return (j.data || []).map((m) => m.id).sort();
}

// 讀取 SSE，回傳組好的 assistant message（content + tool_calls）
async function streamOnce(messages, tools, { onDelta, signal }) {
  const body = { model: load().settings.model, messages, stream: true };
  if (tools?.length) { body.tools = chatToolSpec(tools); body.tool_choice = 'auto'; }
  const res = await fetch(`${base()}/chat/completions`, {
    method: 'POST', signal, headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
  });
  if (!res.ok) throw new ApiError(await failText(res));
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', content = '';
  const calls = [];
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
      if (data === '[DONE]') continue;
      let j;
      try { j = JSON.parse(data); } catch (e) { continue; }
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
  }
  const msg = { role: 'assistant', content: content || null };
  const tc = calls.filter(Boolean);
  if (tc.length) msg.tool_calls = tc;
  return msg;
}

/**
 * 執行一輪對話：模型可以連續呼叫工具（最多 maxSteps 輪），最後回傳文字回答。
 * onDelta(text) 串流文字；onTool(name, args, result) 每次工具呼叫後通知。
 */
export async function runAgent(messages, tools, { onDelta, onTool, signal, maxSteps = 6 } = {}) {
  const convo = [...messages];
  for (let step = 0; step < maxSteps; step++) {
    const msg = await streamOnce(convo, step === maxSteps - 1 ? null : tools, { onDelta, signal });
    convo.push(msg);
    if (!msg.tool_calls) return { text: msg.content || '', messages: convo };
    for (const c of msg.tool_calls) {
      onTool?.(c.function.name, c.function.arguments, null);
      const result = await runTool(tools, c.function.name, c.function.arguments);
      onTool?.(c.function.name, c.function.arguments, result);
      convo.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(result).slice(0, 24000) });
    }
  }
  return { text: '', messages: convo };
}
