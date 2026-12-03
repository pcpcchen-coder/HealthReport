// GPT-Live 全雙工語音（ChatGPT 方案：gpt-live-1-codex），做法同 pcpcchen-coder/AIOS 的 live-route.ts：
//  - 橋接器用 Codex 登入建立通話（chatgpt.com/backend-api/codex/realtime/calls），瀏覽器只拿到 answer SDP，聲音直接和 OpenAI 交換。
//  - 語音模型自己沒有工具（delegation.type = client）：需要做事時送出 delegation.created，
//    這裡用 ChatGPT（Codex Responses＋健康工具）處理，結果以 delegation.context.append（speakable）經橋接器的 sideband 送回，由語音模型念出。
//  - 事件是 frameless 格式：資料通道 oai-events 與 sideband 都會到，這裡兩邊都收、以 id 去重。
import { load } from './store.js?v=dev';
import { base } from './llm.js?v=dev';

export const LIVE_VOICES = ['arbor', 'breeze', 'cove', 'ember', 'juniper', 'maple', 'sol', 'spruce', 'vale'];
export const LIVE_MODEL = 'gpt-live-1-codex';
const APPEND_MAX_BYTES = 500;
const APPEND_MAX_CHARS = 1800;

/** 把結果切成每段 ≤500 bytes（只在字元邊界切），總長最多 1800 字（同 AIOS shared/frameless.ts）。 */
export function chunkForAppend(text) {
  let pts = [...String(text || '')];
  if (pts.length > APPEND_MAX_CHARS) pts = [...pts.slice(0, APPEND_MAX_CHARS - 12).join('').trimEnd(), ...' [truncated]'];
  const enc = new TextEncoder();
  const out = [];
  let cur = '', n = 0;
  for (const ch of pts) {
    const size = enc.encode(ch).length;
    if (cur && n + size > APPEND_MAX_BYTES) { out.push(cur); cur = ''; n = 0; }
    cur += ch;
    n += size;
  }
  if (cur) out.push(cur);
  return out;
}

/** frameless 事件 → 內部事件；不認得的回傳 null。 */
export function parseFrameless(ev) {
  if (!ev || typeof ev.type !== 'string') return null;
  switch (ev.type) {
    case 'session.started': return { kind: 'started' };
    case 'input_transcript.added': case 'output_transcript.added':
      if (typeof ev.item?.text !== 'string') return null;
      return { kind: 'transcript', role: ev.type.startsWith('input') ? 'user' : 'assistant', text: ev.item.text, final: false, id: ev.item.id || ev.item_id || null };
    case 'turn.done': {
      const t = ev.turn;
      if (!t || (t.role !== 'user' && t.role !== 'assistant') || typeof t.transcript !== 'string') return null;
      return { kind: 'transcript', role: t.role, text: t.transcript, final: true, id: t.id || t.item_id || ev.item_id || null };
    }
    case 'delegation.created': {
      const it = ev.item;
      if (!it || it.type !== 'delegation' || it.target !== 'client' || !it.id) return null;
      const text = (Array.isArray(it.content) ? it.content : []).filter((p) => p?.type === 'input_text' && typeof p.text === 'string').map((p) => p.text).join('');
      return { kind: 'delegation', id: it.id, text };
    }
    case 'output_audio_buffer.cleared': return { kind: 'cleared' };
    case 'error': {
      const e = ev.error || ev;
      return { kind: 'error', code: e.code || null, message: e.message || '即時語音錯誤', status: ev.status || e.status || null };
    }
    case 'bridge.closed': return { kind: 'closed', reason: ev.reason || null };
    default: return null;
  }
}

export class LiveSession {
  /**
   * instructions：語音層的指示（含健康資料摘要）。
   * delegate(text, transcript, signal) → Promise<string>：處理一個交辦，回傳要念的結果。
   */
  constructor({ instructions, delegate, onState, onTranscript, onError }) {
    Object.assign(this, { instructions, delegate, onState, onTranscript, onError });
    this.state = 'idle';
    this.seen = new Set(); // 交辦 id
    this.finals = new Set(); // 已顯示的整句（role+id 或 role+text）
    this.partial = { user: '', assistant: '' };
    this.transcript = [];
    this.chain = Promise.resolve();
    this.abort = new AbortController();
  }

  setState(s, extra) { this.state = s; this.onState?.(s, extra); }

  async start() {
    this.setState('connecting');
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const pc = (this.pc = new RTCPeerConnection());
      this.audio = new Audio();
      this.audio.autoplay = true;
      pc.ontrack = (e) => { this.audio.srcObject = e.streams[0]; this.meter('bot', e.streams[0]); };
      pc.onconnectionstatechange = () => { if (['failed', 'disconnected'].includes(pc.connectionState) && this.pc) this.fail(new Error('語音連線中斷')); };
      for (const t of this.mic.getTracks()) pc.addTrack(t, this.mic);
      this.meter('user', this.mic);
      const dc = (this.dc = pc.createDataChannel('oai-events'));
      dc.onmessage = (e) => { try { this.onEvent(JSON.parse(e.data)); } catch (err) { /* ignore */ } };
      await pc.setLocalDescription(await pc.createOffer());
      await iceDone(pc);

      const s = load().settings;
      const res = await fetch(`${base()}/live/sessions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp: pc.localDescription.sdp, instructions: this.instructions, voice: LIVE_VOICES.includes(s.liveVoice) ? s.liveVoice : undefined, model: s.liveModel || undefined }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.sdp) throw liveError(res.status, j);
      this.callId = j.id;
      this.model = j.model || LIVE_MODEL;
      await pc.setRemoteDescription({ type: 'answer', sdp: j.sdp });
      this.listen();
      this.setState('connecting', `已連線 ${this.model}，等待開始…`);
    } catch (e) {
      this.stop(true);
      this.setState('error');
      throw e;
    }
  }

  // 橋接器轉來的 sideband 事件（SSE）
  async listen() {
    try {
      const res = await fetch(`${base()}/live/${encodeURIComponent(this.callId)}/events`, { signal: this.abort.signal, cache: 'no-store' });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
          if (data) { try { this.onEvent(JSON.parse(data)); } catch (e) { /* ignore */ } }
        }
      }
      if (this.pc) this.fail(new Error('與橋接器的即時語音連線中斷'));
    } catch (e) {
      if (this.pc && e.name !== 'AbortError') this.fail(new Error(`與橋接器的即時語音連線中斷：${e.message}`));
    }
  }

  onEvent(raw) {
    const ev = parseFrameless(raw);
    if (!ev || !this.pc) return;
    switch (ev.kind) {
      case 'started': if (this.state === 'connecting') this.setState('listening'); break;
      case 'transcript': {
        if (!ev.text.trim()) break;
        const key = `${ev.role}:${ev.id || ev.text.trim()}`;
        if (!ev.final) {
          if (ev.id && this.finals.has(key)) break; // 這一句已經收到整句（資料通道與 sideband 都會送）
          if (ev.role === 'user') { this.partial.user += ev.text; this.setState('hearing', this.partial.user.trim()); }
          else { this.partial.assistant += ev.text; if (this.state !== 'speaking') this.setState('speaking'); this.armIdle(); }
          break;
        }
        if (this.finals.has(key)) break;
        this.finals.add(key);
        this.partial[ev.role] = '';
        const text = ev.text.trim();
        this.transcript.push({ role: ev.role, content: text });
        if (this.transcript.length > 12) this.transcript.shift();
        this.onTranscript?.(ev.role, text);
        if (ev.role === 'user') this.setState('thinking');
        else { this.setState('speaking'); this.armIdle(); }
        break;
      }
      case 'delegation':
        if (this.seen.has(ev.id)) break;
        this.seen.add(ev.id);
        this.chain = this.chain.then(() => this.handle(ev)); // 一個接一個
        break;
      case 'cleared': this.partial.assistant = ''; this.setState('listening'); break;
      case 'error':
        if (ev.status === 401 || /auth|token/i.test(ev.code || '')) this.fail(new Error('ChatGPT 登入未被接受，即時語音已結束；請到 ⚙ 設定重新登入。'));
        else if (/usage_limit|rate_limit|usage_not_included/i.test(ev.code || '')) this.fail(new Error('ChatGPT 方案額度已用完，即時語音已結束。'));
        else console.warn('GPT-Live：', ev.code, ev.message);
        break;
      case 'closed': this.stop(); break;
      default: break;
    }
  }

  armIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { if (this.state === 'speaking') this.setState('listening'); }, 1800);
  }

  async handle({ id, text }) {
    if (!this.pc) return;
    this.setState('thinking');
    let answer;
    try {
      answer = text.trim() ? await this.delegate(text, this.transcript.slice(), this.abort.signal) : '沒有聽清楚，請再說一次。';
    } catch (e) {
      if (!this.pc) return;
      answer = `沒有完成：${e.message || '處理這個請求時出錯了'}`;
    }
    if (!this.pc) return;
    const events = chunkForAppend(answer || '好的。').map((piece) => ({ type: 'delegation.context.append', delegation_item_id: id, channel: 'speakable', content: [{ type: 'input_text', text: piece }] }));
    await this.post('send', events).catch((e) => this.onError?.(new Error(`交辦結果送不回去：${e.message}`)));
  }

  async post(what, body) {
    const res = await fetch(`${base()}/live/${encodeURIComponent(this.callId)}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : '{}' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }

  // 點光球：靜音這一段回答（模型被打斷時會清掉要播的聲音；這裡先讓喇叭安靜）
  interrupt() {
    if (!this.audio) return;
    this.audio.muted = true;
    setTimeout(() => { if (this.audio) this.audio.muted = false; }, 1500);
    this.setState('listening');
  }

  meter(who, stream) {
    try {
      this.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      const an = this.ctx.createAnalyser();
      an.fftSize = 512;
      this.ctx.createMediaStreamSource(stream).connect(an);
      (this.analysers ||= {})[who] = { an, buf: new Uint8Array(an.fftSize) };
    } catch (e) { /* ignore */ }
  }
  level(who) {
    const a = this.analysers?.[who];
    if (!a) return 0;
    a.an.getByteTimeDomainData(a.buf);
    let sum = 0;
    for (const v of a.buf) { const x = (v - 128) / 128; sum += x * x; }
    return Math.min(1, Math.sqrt(sum / a.buf.length) * 4);
  }

  setMuted(m) { this.mic?.getTracks().forEach((t) => (t.enabled = !m)); }

  fail(e) { this.stop(true); this.setState('error'); this.onError?.(e); }

  stop(silent) {
    clearTimeout(this.idleTimer);
    const pc = this.pc;
    this.pc = null;
    if (!silent) {
      for (const role of ['user', 'assistant']) if (this.partial[role].trim()) this.onTranscript?.(role, this.partial[role].trim());
    }
    this.partial = { user: '', assistant: '' };
    if (this.callId) this.post('close').catch(() => {});
    this.abort.abort();
    setTimeout(() => { try { this.dc?.close(); pc?.close(); } catch (e) { /* ignore */ } }, 300);
    this.mic?.getTracks().forEach((t) => t.stop());
    try { this.ctx?.close(); } catch (e) { /* ignore */ }
    if (this.audio) this.audio.srcObject = null;
    this.mic = this.ctx = this.analysers = null;
    if (this.state !== 'error') this.setState('idle');
  }
}

function iceDone(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, 2500);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); } });
  });
}

function liveError(status, j) {
  const code = j.error?.code || '';
  const msg = j.error?.message || `HTTP ${status}`;
  const e = new Error(
    status === 401 ? 'ChatGPT 登入已失效，請到 ⚙ 設定重新登入'
      : status === 404 && !code ? '橋接器版本太舊，請更新 repo 後重新執行 node bridge/chatgpt-bridge.mjs'
        : status === 403 ? `ChatGPT 方案目前不能使用即時語音（403：${msg}）`
          : `GPT-Live 連線失敗（${code || status}）：${msg}`,
  );
  Object.assign(e, { status, code });
  return e;
}
