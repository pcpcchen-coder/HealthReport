// 即時語音：OpenAI Realtime API（WebRTC），瀏覽器直接跟模型講話，並共用健康工具
import { load } from './store.js?v=dev';
import { realtimeToolSpec, runTool } from './tools.js?v=dev';
import { base, ApiError } from './llm.js?v=dev';

export class VoiceSession {
  constructor({ tools, instructions, onState, onTranscript, onTool, onError }) {
    Object.assign(this, { tools, instructions, onState, onTranscript, onTool, onError });
    this.state = 'idle';
    this.pending = new Set();
  }

  setState(s) { this.state = s; this.onState?.(s); }

  // 取得短效金鑰（ephemeral key）；先試 GA 端點，失敗再退回舊版 beta 端點
  async ephemeralKey() {
    const s = load().settings;
    const auth = s.apiKey ? { Authorization: `Bearer ${s.apiKey}` } : {};
    let res = await fetch(`${base()}/realtime/client_secrets`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: { type: 'realtime', model: s.realtimeModel, instructions: this.instructions, audio: { output: { voice: s.voice } } } }),
    });
    if (res.ok) { const j = await res.json(); return { key: j.value || j.client_secret?.value, ga: true }; }
    if (res.status !== 404) throw new ApiError(await errText(res));
    res = await fetch(`${base()}/realtime/sessions`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', 'OpenAI-Beta': 'realtime=v1' },
      body: JSON.stringify({ model: s.realtimeModel, voice: s.voice, instructions: this.instructions }),
    });
    if (!res.ok) throw new ApiError(await errText(res));
    const j = await res.json();
    return { key: j.client_secret?.value, ga: false };
  }

  async start() {
    if (this.pc) return;
    this.setState('connecting');
    try {
      const s = load().settings;
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const { key, ga } = await this.ephemeralKey();
      if (!key) throw new ApiError('沒有拿到語音連線金鑰');
      this.ga = ga;

      const pc = (this.pc = new RTCPeerConnection());
      this.audio = new Audio();
      this.audio.autoplay = true;
      pc.ontrack = (e) => { this.audio.srcObject = e.streams[0]; this.remote = e.streams[0]; this.meter('bot', e.streams[0]); };
      pc.onconnectionstatechange = () => { if (['failed', 'disconnected'].includes(pc.connectionState)) this.fail(new Error('語音連線中斷')); };
      pc.addTrack(this.mic.getTracks()[0], this.mic);
      this.meter('user', this.mic);

      const dc = (this.dc = pc.createDataChannel('oai-events'));
      dc.onopen = () => this.configure();
      dc.onmessage = (e) => { try { this.onEvent(JSON.parse(e.data)); } catch (err) { /* ignore */ } };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const url = ga ? `${base()}/realtime/calls?model=${encodeURIComponent(s.realtimeModel)}` : `${base()}/realtime?model=${encodeURIComponent(s.realtimeModel)}`;
      const res = await fetch(url, { method: 'POST', body: offer.sdp, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/sdp' } });
      if (!res.ok) throw new ApiError(await errText(res));
      await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    } catch (e) {
      this.fail(e);
      throw e;
    }
  }

  configure() {
    const s = load().settings;
    const tools = realtimeToolSpec(this.tools);
    const session = this.ga
      ? { type: 'realtime', instructions: this.instructions, tools, tool_choice: 'auto',
        audio: { input: { transcription: { model: 'gpt-4o-mini-transcribe', language: 'zh' }, turn_detection: { type: 'server_vad', silence_duration_ms: 600 } }, output: { voice: s.voice } } }
      : { instructions: this.instructions, tools, tool_choice: 'auto', voice: s.voice, input_audio_transcription: { model: 'gpt-4o-mini-transcribe', language: 'zh' }, turn_detection: { type: 'server_vad', silence_duration_ms: 600 } };
    this.send({ type: 'session.update', session });
    this.setState('listening');
    // 讓助理先打招呼
    this.send({ type: 'response.create', response: { instructions: '用一句話親切地打招呼，說你已經看過他的健康資料，可以問你任何問題。' } });
  }

  send(ev) { if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(ev)); }

  async onEvent(ev) {
    switch (ev.type) {
      case 'input_audio_buffer.speech_started': this.setState('hearing'); break;
      case 'input_audio_buffer.speech_stopped': this.setState('thinking'); break;
      case 'output_audio_buffer.started': case 'response.output_audio.delta': case 'response.audio.delta':
        if (this.state !== 'speaking') this.setState('speaking'); break;
      case 'output_audio_buffer.stopped': this.setState('listening'); break;
      case 'conversation.item.input_audio_transcription.completed':
        if (ev.transcript?.trim()) this.onTranscript?.('user', ev.transcript.trim());
        break;
      case 'response.output_audio_transcript.done': case 'response.audio_transcript.done':
        if (ev.transcript?.trim()) this.onTranscript?.('assistant', ev.transcript.trim());
        break;
      case 'response.done': {
        const calls = (ev.response?.output || []).filter((o) => o.type === 'function_call');
        if (!calls.length) { if (this.state === 'thinking') this.setState('listening'); break; }
        this.setState('thinking');
        for (const c of calls) {
          if (this.pending.has(c.call_id)) continue;
          this.pending.add(c.call_id);
          this.onTool?.(c.name, c.arguments, null);
          const result = await runTool(this.tools, c.name, c.arguments);
          this.onTool?.(c.name, c.arguments, result);
          this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: c.call_id, output: JSON.stringify(result).slice(0, 16000) } });
        }
        this.send({ type: 'response.create' });
        break;
      }
      case 'error':
        // 取消不存在的回應之類的小錯誤不需要中斷
        if (!/cancel|no active response/i.test(ev.error?.message || '')) this.onError?.(new Error(ev.error?.message || '語音服務錯誤'));
        break;
      default: break;
    }
  }

  // 音量偵測（給畫面上的語音光球動畫）
  meter(who, stream) {
    try {
      this.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      const src = this.ctx.createMediaStreamSource(stream);
      const an = this.ctx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      (this.analysers ||= {})[who] = { an, buf: new Uint8Array(an.fftSize) };
    } catch (e) { /* 不支援就不顯示音量 */ }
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

  fail(e) {
    this.stop();
    this.setState('error');
    this.onError?.(e);
  }

  stop() {
    try { this.dc?.close(); } catch (e) { /* ignore */ }
    try { this.pc?.close(); } catch (e) { /* ignore */ }
    this.mic?.getTracks().forEach((t) => t.stop());
    try { this.ctx?.close(); } catch (e) { /* ignore */ }
    if (this.audio) this.audio.srcObject = null;
    this.pc = this.dc = this.mic = this.ctx = this.analysers = null;
    this.pending.clear();
    if (this.state !== 'error') this.setState('idle');
  }
}

async function errText(res) {
  let msg = `${res.status} ${res.statusText}`;
  try { const j = await res.json(); if (j.error?.message) msg = j.error.message; } catch (e) { /* ignore */ }
  if (res.status === 401) msg = 'API 金鑰無效（401）';
  if (res.status === 403 || res.status === 404) msg += `（請確認帳號可以使用 ${load().settings.realtimeModel}）`;
  return `語音連線失敗：${msg}`;
}
