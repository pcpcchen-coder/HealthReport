// 瀏覽器語音對話：語音辨識（Web Speech API）→ ChatGPT 思考 → 語音合成朗讀
// 給「ChatGPT 訂閱」模式使用（訂閱額度不支援 Realtime 語音 API）。介面與 VoiceSession 相同。
const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);

export const browserVoiceSupported = () => !!(SR && window.speechSynthesis);

const plain = (t) => t.replace(/\*\*|__|`|#+\s|^\s*[-*•]\s+/gm, '').replace(/\s+/g, ' ').trim();

export class BrowserVoice {
  /** respond(text, onDelta) → Promise<string>：送出使用者的話，回傳助理的回答 */
  constructor({ respond, onState, onTranscript, onError }) {
    Object.assign(this, { respond, onState, onTranscript, onError });
    this.state = 'idle';
    this.alive = false;
    this.muted = false;
  }

  setState(s) { this.state = s; this.onState?.(s); }

  async start() {
    if (!browserVoiceSupported()) throw new Error('這個瀏覽器不支援語音辨識，請改用 Chrome、Edge 或 Safari');
    this.setState('connecting');
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      const an = this.ctx.createAnalyser();
      an.fftSize = 512;
      this.ctx.createMediaStreamSource(this.mic).connect(an);
      this.an = { an, buf: new Uint8Array(an.fftSize) };
    } catch (e) {
      this.setState('error');
      throw new Error('無法使用麥克風：' + (e.message || e));
    }
    this.voice = pickVoice();
    this.alive = true;
    this.listen();
  }

  listen() {
    if (!this.alive) return;
    if (this.muted) { this.setState('muted'); return; }
    const r = (this.rec = new SR());
    r.lang = 'zh-TW';
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    let final = '';
    r.onstart = () => this.setState('listening');
    r.onspeechstart = () => this.setState('hearing');
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      this.onState?.('hearing', (final + interim).trim());
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.alive = false; this.setState('error'); this.onError?.(new Error('麥克風或語音辨識權限被拒絕')); }
      else if (e.error === 'network') { this.alive = false; this.setState('error'); this.onError?.(new Error('語音辨識需要網路連線（Chrome 會使用 Google 的語音服務）')); }
    };
    r.onend = () => {
      this.rec = null;
      if (!this.alive) return;
      const text = final.trim();
      if (text) this.handle(text);
      else setTimeout(() => this.listen(), 150);
    };
    try { r.start(); } catch (e) { setTimeout(() => this.listen(), 500); }
  }

  async handle(text) {
    this.onTranscript?.('user', text);
    this.setState('thinking');
    this.queue = [];
    this.spoken = 0;
    this.streamDone = false;
    let reply = '';
    try {
      reply = await this.respond(text, (t) => this.feed(t, false));
    } catch (e) {
      this.onError?.(e);
      if (this.alive) this.listen();
      return;
    }
    if (!this.alive) return;
    this.feed(reply || '', true);
    this.streamDone = true;
    if (!this.speaking) this.next();
  }

  // 串流中只要有完整的句子就先念，降低等待時間
  feed(full, end) {
    const rest = full.slice(this.spoken);
    const m = end ? rest : (rest.match(/^[\s\S]*[。！？!?；\n]/) || [''])[0];
    if (!m.trim()) return;
    this.spoken += m.length;
    for (const s of m.split(/(?<=[。！？!?；\n])/)) { const p = plain(s); if (p) this.queue.push(p); }
    if (!this.speaking) this.next();
  }

  next() {
    if (!this.alive) return;
    const s = this.queue.shift();
    if (!s) {
      this.speaking = false;
      if (this.streamDone) this.listen();
      return;
    }
    this.speaking = true;
    this.setState('speaking');
    const u = new SpeechSynthesisUtterance(s);
    u.lang = 'zh-TW';
    if (this.voice) u.voice = this.voice;
    u.rate = 1.05;
    u.onend = u.onerror = () => this.next();
    speechSynthesis.speak(u);
  }

  // 打斷助理說話，立刻換你講
  interrupt() {
    if (this.state !== 'speaking') return;
    this.queue = [];
    this.streamDone = true;
    speechSynthesis.cancel();
  }

  level(who) {
    if (who === 'bot') return this.state === 'speaking' ? 0.35 + 0.25 * Math.abs(Math.sin(performance.now() / 120)) : 0;
    if (!this.an || this.muted) return 0;
    this.an.an.getByteTimeDomainData(this.an.buf);
    let sum = 0;
    for (const v of this.an.buf) { const x = (v - 128) / 128; sum += x * x; }
    return Math.min(1, Math.sqrt(sum / this.an.buf.length) * 4);
  }

  setMuted(m) {
    this.muted = m;
    if (m) { try { this.rec?.abort(); } catch (e) { /* ignore */ } this.setState('muted'); }
    else if (!this.rec && !this.speaking && this.state !== 'thinking') this.listen();
  }

  stop() {
    this.alive = false;
    try { this.rec?.abort(); } catch (e) { /* ignore */ }
    try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    this.mic?.getTracks().forEach((t) => t.stop());
    try { this.ctx?.close(); } catch (e) { /* ignore */ }
    this.rec = this.mic = this.ctx = this.an = null;
    if (this.state !== 'error') this.setState('idle');
  }
}

function pickVoice() {
  const vs = speechSynthesis.getVoices();
  return vs.find((v) => /zh[-_]TW/i.test(v.lang) && /Mei-?Jia|美佳|Hsiao|曉臻|Yating|Google/i.test(v.name))
    || vs.find((v) => /zh[-_]TW/i.test(v.lang))
    || vs.find((v) => /zh[-_](HK|CN)|cmn/i.test(v.lang))
    || null;
}
if (typeof window !== 'undefined' && window.speechSynthesis) speechSynthesis.onvoiceschanged = () => {};
