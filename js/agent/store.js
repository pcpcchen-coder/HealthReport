// AI 助理的設定、記憶與紀錄（只存在這個瀏覽器的 localStorage）
const KEY = 'healthreport.agent.v1';

export const DEFAULTS = {
  settings: {
    provider: 'chatgpt', // 'chatgpt' = ChatGPT 訂閱（本機橋接器）；'apikey' = OpenAI API 金鑰
    bridgeUrl: 'http://127.0.0.1:1455',
    subModel: '', // 訂閱模式使用的模型；空白 = 自動選第一個可用的
    voiceEngine: 'live', // 訂閱模式的語音：'live' = GPT-Live（實驗）；'browser' = 瀏覽器語音辨識＋朗讀
    liveModel: '', // 空白 = 預設（gpt-live-1-codex，同 AIOS 不送 session.model）
    liveVoice: '', // 空白 = 預設聲音
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5-mini',
    realtimeModel: 'gpt-realtime',
    voice: 'marin',
    interval: 60, // 分鐘；0 = 關閉自動巡檢
    quietStart: 23,
    quietEnd: 7,
    notify: false,
    consent: false,
  },
  prefs: { diet: '', allergies: '', dislikes: '', goals: '', notes: '' },
  meals: [], // { t, type, text, kcal, notes }
  workouts: [], // { t, type, minutes, intensity, notes }
  chat: [], // { role: 'user'|'assistant', content, t, kind? }
  lastCheckin: 0,
};

let cache = null;

export function load() {
  if (cache) return cache;
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* 無痕模式 */ }
  cache = structuredClone(DEFAULTS);
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(DEFAULTS)) {
      if (raw[k] == null) continue;
      cache[k] = Array.isArray(DEFAULTS[k]) || typeof DEFAULTS[k] !== 'object' ? raw[k] : { ...DEFAULTS[k], ...raw[k] };
    }
    // 舊版只有 API 金鑰模式：已經填過金鑰的人維持原本的連線方式
    if (raw.settings && !raw.settings.provider && raw.settings.apiKey) cache.settings.provider = 'apikey';
    // 改用 Codex 登入（同 AIOS）：舊版的語音模型／聲音與自動猜的模型不再適用
    const st = cache.settings;
    if (!st.codexMigrated) {
      if (/^gpt-live-1(\.1)?$/.test(st.liveModel)) st.liveModel = '';
      if (!['arbor', 'breeze', 'cove', 'ember', 'juniper', 'maple', 'sol', 'spruce', 'vale'].includes(st.liveVoice)) st.liveVoice = '';
      if (st.subModelAuto) st.subModel = '';
      st.codexMigrated = true;
    }
  }
  return cache;
}

export function save() {
  const s = load();
  // 紀錄只保留最近 180 天、對話保留最近 60 則
  const cut = Date.now() - 180 * 864e5;
  s.meals = s.meals.filter((m) => m.t >= cut);
  s.workouts = s.workouts.filter((w) => w.t >= cut);
  s.chat = s.chat.slice(-60);
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* 空間不足時忽略 */ }
}

export function wipe() {
  cache = structuredClone(DEFAULTS);
  try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
}

// 橋接器狀態（由 ui.js 查詢後更新）
export const bridge = { reachable: false, signedIn: false, email: null, checked: false };

export const ready = () => {
  const s = load().settings;
  if (!s.consent) return false;
  if (s.provider === 'chatgpt') return bridge.signedIn;
  return !!(s.apiKey || !s.baseUrl.startsWith('https://api.openai.com'));
};
