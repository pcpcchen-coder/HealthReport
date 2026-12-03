// GPT-Live 全雙工語音（v1/live/sessions，WebRTC）
// 由本機 ChatGPT 橋接器代為建立 session（用訂閱 token），瀏覽器直接與 OpenAI 交換語音。
// GPT-Live 負責聽與說；推理與工具交給 delegation 的 Responses 模型，自訂工具在瀏覽器執行。
import { load } from './store.js?v=dev';
import { runTool } from './tools.js?v=dev';
import { base } from './llm.js?v=dev';

const NS_RE = /^health[.:/_]+/;

export class LiveSession {
  constructor({ tools, instructions, backendInstructions, backendModel, onState, onTranscript, onTool, onError }) {
    Object.assign(this, { tools, instructions, backendInstructions, backendModel, onState, onTranscript, onTool, onError });
    this.state = 'idle';
    this.userBuf = '';
    this.botBuf = '';
    this.pending = []; // 待回傳的工具結果
    this.seen = new Set();
  }

  setState(s, extra) { this.state = s; this.onState?.(s, extra); }

  sessionBody(model) {
    const s = load().settings;
    const session = {
      model,
      instructions: this.instructions,
      delegation: {
        type: 'responses',
        responses: {
          model: this.backendModel,
          instructions: this.backendInstructions,
          tools: this.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters })),
          tool_choice: 'auto',
        },
      },
    };
    if (s.liveVoice) session.audio = { output: { voice: s.liveVoice } };
    return session;
  }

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
      // 先註冊 data channel 再建立 offer（官方要求）
      const dc = (this.dc = pc.createDataChannel('oai-events'));
      dc.onmessage = (e) => { try { this.onEvent(JSON.parse(e.data)); } catch (err) { /* ignore */ } };
      await pc.setLocalDescription(await pc.createOffer());
      await iceDone(pc);

      const models = [...new Set([load().settings.liveModel || 'gpt-live-1.1', 'gpt-live-1.1', 'gpt-live-1'])];
      let lastErr;
      for (const model of models) {
        const res = await fetch(`${base()}/live/sessions`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session: this.sessionBody(model), transport: { type: 'webrtc', sdp: pc.localDescription.sdp } }),
        });
        const j = await res.json().catch(() => ({}));
        if (res.ok && j.transport?.sdp) {
          this.model = model;
          this.sessionId = j.session?.id;
          await pc.setRemoteDescription({ type: 'answer', sdp: j.transport.sdp });
          this.setState('connecting', `已連線 ${model}，等待開始…`);
          return;
        }
        lastErr = liveError(res.status, j);
        if (!(res.status === 404 || /model/i.test(`${j.error?.param || ''} ${j.error?.message || ''}`))) break; // 不是模型問題就不必換模型重試
      }
      throw lastErr;
    } catch (e) {
      this.stop(true);
      this.setState('error');
      throw e;
    }
  }

  send(ev) { if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(ev)); }

  flush(who) {
    if (who === 'user' && this.userBuf.trim()) { this.onTranscript?.('user', this.userBuf.trim()); this.userBuf = ''; }
    if (who === 'bot' && this.botBuf.trim()) { this.onTranscript?.('assistant', this.botBuf.trim()); this.botBuf = ''; }
  }

  async onEvent(ev) {
    switch (ev.type) {
      case 'session.started': case 'session.resumed': this.setState('listening'); break;
      case 'session.paused': this.setState('listening', '待命中（說話即可喚醒）'); break;
      case 'session.input_transcript.delta':
        if (this.botBuf) this.flush('bot');
        this.userBuf += ev.delta || '';
        this.setState('hearing', this.userBuf.trim());
        break;
      case 'session.output_transcript.delta':
        if (this.userBuf) this.flush('user');
        this.botBuf += ev.delta || '';
        if (this.state !== 'speaking') this.setState('speaking');
        clearTimeout(this.botTimer);
        this.botTimer = setTimeout(() => { this.flush('bot'); if (this.state === 'speaking') this.setState('listening'); }, 1800);
        break;
      case 'response.event': await this.onBackend(ev.event || {}); break;
      case 'session.closed': if (this.pc) { this.flush('user'); this.flush('bot'); this.stop(); } break;
      case 'error': {
        const m = ev.error?.message || ev.error?.code || '語音服務錯誤';
        this.onError?.(new Error(`GPT-Live：${m}`));
        break;
      }
      default: break;
    }
  }

  // delegation 的 Responses 事件：自訂工具由瀏覽器執行，結果送回後再 response.create
  async onBackend(e) {
    if (e.type === 'response.created') { this.setState('thinking'); return; }
    if (e.type === 'response.output_item.done' && e.item?.type === 'function_call') {
      const c = e.item;
      if (this.seen.has(c.call_id)) return;
      this.seen.add(c.call_id);
      const name = String(c.name || '').replace(NS_RE, '');
      this.setState('thinking');
      this.onTool?.(name, c.arguments, null);
      const result = await runTool(this.tools, name, c.arguments);
      this.onTool?.(name, c.arguments, result);
      this.pending.push({ type: 'function_call_output', call_id: c.call_id, output: JSON.stringify(result).slice(0, 16000) });
      clearTimeout(this.toolTimer);
      this.toolTimer = setTimeout(() => this.returnTools(), 600);
      return;
    }
    if (e.type === 'response.completed' || e.type === 'response.done') this.returnTools();
  }

  returnTools() {
    clearTimeout(this.toolTimer);
    if (!this.pending.length) return;
    for (const item of this.pending.splice(0)) this.send({ type: 'response.item.create', event_id: `tool_${item.call_id}`, item });
    this.send({ type: 'response.create', event_id: `continue_${Date.now()}` });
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

  setMuted(m) {
    this.mic?.getTracks().forEach((t) => (t.enabled = !m));
    this.send({ type: m ? 'session.input_audio.mute' : 'session.input_audio.unmute' });
  }

  fail(e) { this.stop(true); this.setState('error'); this.onError?.(e); }

  stop(silent) {
    clearTimeout(this.botTimer);
    clearTimeout(this.toolTimer);
    if (!silent) { this.flush('user'); this.flush('bot'); }
    try { this.send({ type: 'session.close' }); } catch (e) { /* ignore */ }
    const pc = this.pc;
    this.pc = null;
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
  const msg = j.error?.message || j.detail || `HTTP ${status}`;
  const e = new Error(
    /subscription_sharing_route_not_supported|route_not_supported/.test(code) || status === 403
      ? `ChatGPT 訂閱額度目前不能使用 GPT-Live（${code || status}：${msg}）`
      : status === 401 ? 'ChatGPT 登入已失效，請重新登入' : `GPT-Live 連線失敗（${code || status}）：${msg}`,
  );
  e.status = status;
  e.code = code;
  return e;
}
