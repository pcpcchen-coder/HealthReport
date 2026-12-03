// AI 助理可以呼叫的工具：讀取健檢 / 日常數據、記錄飲食運動、操作 3D 人體
// 文字對話（Chat Completions）與即時語音（Realtime）共用同一份定義。
import { ORGANS, STATUS, CATEGORIES } from '../catalog.js?v=dev';
import { WMETRICS, WMETRIC_BY_ID, dailySeries } from '../wearable.js?v=dev';
import { load, save } from './store.js?v=dev';

const localDay = (t = Date.now()) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const r1 = (v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v);

export function mealSlot(d = new Date()) {
  const h = d.getHours() + d.getMinutes() / 60;
  if (h < 4) return '宵夜';
  if (h < 10.5) return '早餐';
  if (h < 14) return '午餐';
  if (h < 17) return '下午點心';
  if (h < 20.5) return '晚餐';
  return '宵夜';
}

function testOut(t) {
  return {
    id: t.test.id, name: t.test.name, category: t.test.cat, value: t.value, unit: t.unit || t.test.unit || '',
    ref: t.ref ? [t.ref.low, t.ref.high].map((x) => (x == null ? '' : x)).join('–') : undefined,
    status: STATUS[t.status]?.label, history: t.trend.length > 1 ? t.trend.map((p) => `${p.date}:${p.num}`).join(', ') : undefined,
  };
}

function age(profile) {
  return profile?.birthYear ? new Date().getFullYear() - profile.birthYear : null;
}

function freshness(W) {
  if (!W?.lastDay) return null;
  const days = Math.round((Date.parse(localDay()) - Date.parse(W.lastDay)) / 864e5);
  return { lastDay: W.lastDay, daysOld: days, note: days > 2 ? `Apple 健康資料停在 ${W.lastDay}（${days} 天前），今天的即時數據請以使用者描述為準` : '資料是最新的' };
}

export function overview(state) {
  const A = state.A;
  const W = state.data?.wearable;
  const p = state.data?.profile || {};
  const nonNormal = Object.values(A.organs).filter((o) => o.status === 'watch' || o.status === 'abnormal');
  return {
    profile: { sex: A.sex === 'F' ? '女' : '男', age: age(p), heightCm: A.results?.height ?? null, weightKg: A.results?.weight ?? null },
    isSampleData: state.isSample,
    checkup: A.report ? {
      date: A.report.date, hospital: A.report.hospital, package: A.report.package, score: A.score, counts: A.counts,
      flaggedTests: A.tests.filter((t) => t.status !== 'normal').map(testOut),
      findings: A.findings.map((f) => ({ exam: f.examName, organ: f.organ ? ORGANS[f.organ]?.name : undefined, status: STATUS[f.status]?.label, summary: f.summary, recommend: f.recommend || undefined })),
      doctorSummary: A.report.doctorSummary || undefined,
      reportsAvailable: A.reports.map((r) => r.date),
    } : null,
    organsNeedingAttention: nonNormal.map((o) => ({ id: o.id, name: o.name, status: STATUS[o.status].label })),
    wearable30d: A.wearable ? A.wearable.rows.map((r) => ({ metric: r.metric.id, name: r.metric.name, value: r.value, unit: r.metric.unit, prev90d: r.base ?? undefined, status: r.metric.info ? undefined : STATUS[r.status].label })) : null,
    wearableFreshness: freshness(W),
    crossInsights: (A.insights || []).map((x) => ({ level: STATUS[x.level].label, title: x.title, text: x.text })),
  };
}

// 放進 system prompt 的精簡快照（讓模型不用每次都先呼叫工具）
export function snapshot(state) {
  const o = overview(state);
  const s = load();
  const lines = [];
  lines.push(`使用者：${o.profile.sex}${o.profile.age ? `，${o.profile.age} 歲` : ''}${o.profile.heightCm ? `，身高 ${o.profile.heightCm} cm` : ''}${o.profile.weightKg ? `，體重 ${o.profile.weightKg} kg` : ''}${o.isSampleData ? '（⚠ 目前是虛構的範例資料）' : ''}`);
  if (o.checkup) {
    lines.push(`最近健檢 ${o.checkup.date}，健康分數 ${o.checkup.score}，異常 ${o.checkup.counts.abnormal}、注意 ${o.checkup.counts.watch}。`);
    if (o.checkup.flaggedTests.length) lines.push('需注意檢驗：' + o.checkup.flaggedTests.map((t) => `${t.name} ${t.value}${t.unit}（${t.status}）`).join('；'));
    const f = o.checkup.findings.filter((x) => x.status !== '正常');
    if (f.length) lines.push('檢查發現：' + f.map((x) => `${x.exam}${x.organ ? '/' + x.organ : ''}：${x.summary}`).join('；'));
  } else lines.push('尚未匯入健檢報告。');
  if (o.wearable30d) lines.push('Apple 健康最近 30 天：' + o.wearable30d.map((r) => `${r.name} ${r.value}${r.unit}`).join('、'));
  if (o.wearableFreshness) lines.push(o.wearableFreshness.note);
  const pf = Object.entries(s.prefs).filter(([, v]) => v).map(([k, v]) => `${PREF_LABEL[k]}：${v}`);
  if (pf.length) lines.push('使用者偏好（已記住）：' + pf.join('；'));
  const today = localDay();
  const tm = s.meals.filter((m) => localDay(m.t) === today);
  const tw = s.workouts.filter((w) => localDay(w.t) === today);
  lines.push(`今天已記錄：飲食 ${tm.length ? tm.map((m) => `${m.type}-${m.text}`).join('、') : '無'}；運動 ${tw.length ? tw.map((w) => `${w.type} ${w.minutes} 分`).join('、') : '無'}`);
  return lines.join('\n');
}

const PREF_LABEL = { diet: '飲食型態', allergies: '過敏 / 禁忌', dislikes: '不吃的東西', goals: '健康目標', notes: '其他' };
const ORGAN_IDS = Object.keys(ORGANS);
const METRIC_IDS = WMETRICS.map((m) => m.id);

export function buildTools(ctx) {
  const st = () => ctx.getState();
  return [
    {
      name: 'get_health_overview',
      description: '取得使用者完整健康概況：基本資料、最近一次健檢的異常項目與影像發現、需要注意的器官、Apple 健康最近 30 天指標、健檢 × 日常數據交叉分析。回答任何健康問題前先呼叫一次。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run: () => overview(st()),
    },
    {
      name: 'get_lab_results',
      description: '查詢健檢的檢驗數值（含參考值、判讀與歷次趨勢）。可用分類、狀態或關鍵字過濾。',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', description: `分類，例如：${CATEGORIES.slice(0, 8).join('、')}` },
          status: { type: 'string', enum: ['all', 'flagged'], description: 'flagged = 只看注意 / 異常' },
          query: { type: 'string', description: '檢驗名稱關鍵字，例如 LDL、肝、血糖' },
        },
        additionalProperties: false,
      },
      run: ({ category, status = 'all', query } = {}) => {
        const A = st().A;
        if (!A.report) return { error: '尚未匯入健檢報告' };
        let rows = A.tests;
        if (category) rows = rows.filter((t) => t.test.cat.includes(category));
        if (status === 'flagged') rows = rows.filter((t) => t.status !== 'normal');
        if (query) { const q = query.toLowerCase(); rows = rows.filter((t) => t.test.name.toLowerCase().includes(q) || t.test.aliases.some((a) => a.toLowerCase().includes(q)) || t.test.cat.includes(query)); }
        return { reportDate: A.report.date, count: rows.length, tests: rows.slice(0, 60).map(testOut) };
      },
    },
    {
      name: 'get_wearable_trend',
      description: 'Apple 健康某項指標的每日數據與統計（平均、最小、最大、最近 7 天 vs 前段）。超過 60 天會自動改為週平均。',
      parameters: {
        type: 'object',
        properties: {
          metric: { type: 'string', enum: METRIC_IDS, description: METRIC_IDS.map((id) => `${id}=${WMETRIC_BY_ID[id].name}`).join('，') },
          days: { type: 'integer', minimum: 7, maximum: 1095, description: '往回看幾天，預設 30' },
        },
        required: ['metric'],
        additionalProperties: false,
      },
      run: ({ metric, days = 30 }) => {
        const W = st().data?.wearable;
        const m = WMETRIC_BY_ID[metric];
        if (!m) return { error: '未知的指標' };
        if (!W?.lastDay) return { error: '尚未匯入 Apple 健康資料' };
        const from = new Date(Date.parse(W.lastDay) - (days - 1) * 864e5).toISOString().slice(0, 10);
        const s = dailySeries(W, metric === 'exerciseWeek' ? 'exerciseWeek' : metric, from, W.lastDay);
        if (!s.length) return { metric: m.name, error: '這段期間沒有資料' };
        const vals = s.map((p) => p.v);
        const avg = (a) => (a.length ? r1(a.reduce((x, y) => x + y, 0) / a.length) : null);
        let points = s.map((p) => [p.date, r1(p.v)]);
        if (points.length > 60) {
          const wk = {};
          for (const p of s) { const k = p.date.slice(0, 8) + String(Math.min(4, Math.floor((+p.date.slice(8) - 1) / 7))); (wk[k] ||= []).push(p.v); }
          points = Object.entries(wk).map(([k, a]) => [k.replace(/-(\d)$/, '-第$1週'), avg(a)]);
        }
        return {
          metric: m.name, unit: metric === 'exerciseWeek' ? '分鐘 / 天' : m.unit, reference: m.ref, from, to: W.lastDay,
          stats: { avg: avg(vals), min: r1(Math.min(...vals)), max: r1(Math.max(...vals)), last7: avg(vals.slice(-7)), before: avg(vals.slice(0, -7)) },
          points,
        };
      },
    },
    {
      name: 'get_today_context',
      description: '現在的時間、這一餐是哪一餐、今天已記錄的飲食與運動、最近 7 天的步數 / 運動 / 睡眠 / 靜止心率 / HRV。做飲食或運動建議前呼叫。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run: () => {
        const s = load();
        const W = st().data?.wearable;
        const now = new Date();
        const today = localDay();
        const last7 = [];
        if (W?.days) {
          const keys = Object.keys(W.days).sort().slice(-7);
          for (const d of keys) { const o = W.days[d]; last7.push({ date: d, steps: o.steps, exerciseMin: o.exerciseMin ?? o.workoutMin, sleepH: r1(o.sleepH), restingHr: o.restingHr, hrv: r1(o.hrv) }); }
        }
        return {
          now: now.toLocaleString('zh-TW', { hour12: false }), weekday: '日一二三四五六'[now.getDay()], mealSlot: mealSlot(now),
          todayMeals: s.meals.filter((m) => localDay(m.t) === today).map((m) => ({ time: new Date(m.t).toTimeString().slice(0, 5), type: m.type, text: m.text, kcal: m.kcal })),
          todayWorkouts: s.workouts.filter((w) => localDay(w.t) === today).map((w) => ({ time: new Date(w.t).toTimeString().slice(0, 5), type: w.type, minutes: w.minutes, intensity: w.intensity })),
          preferences: s.prefs,
          wearableLast7Days: last7,
          wearableFreshness: freshness(W),
        };
      },
    },
    {
      name: 'log_meal',
      description: '幫使用者記錄一餐（使用者說「我剛吃了…」「午餐吃…」時呼叫）。請順便估算熱量。',
      parameters: {
        type: 'object',
        properties: {
          meal_type: { type: 'string', enum: ['早餐', '午餐', '下午點心', '晚餐', '宵夜', '點心'] },
          description: { type: 'string', description: '吃了什麼' },
          est_kcal: { type: 'integer', description: '估計熱量（大卡）' },
          notes: { type: 'string', description: '營養重點，例如「蛋白質足、蔬菜少」' },
        },
        required: ['meal_type', 'description'],
        additionalProperties: false,
      },
      run: ({ meal_type, description, est_kcal, notes }) => {
        const s = load();
        s.meals.push({ t: Date.now(), type: meal_type, text: description, kcal: est_kcal ?? null, notes: notes || '' });
        save();
        ctx.onLog?.();
        return { ok: true, todayTotalKcal: s.meals.filter((m) => localDay(m.t) === localDay()).reduce((a, m) => a + (m.kcal || 0), 0) };
      },
    },
    {
      name: 'log_workout',
      description: '幫使用者記錄一次運動（使用者說「我剛跑了 30 分鐘」時呼叫）。',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', description: '運動種類，例如 快走、慢跑、重訓、游泳' },
          minutes: { type: 'integer', minimum: 1 },
          intensity: { type: 'string', enum: ['輕鬆', '中等', '高強度'] },
          notes: { type: 'string' },
        },
        required: ['type', 'minutes'],
        additionalProperties: false,
      },
      run: ({ type, minutes, intensity, notes }) => {
        const s = load();
        s.workouts.push({ t: Date.now(), type, minutes, intensity: intensity || '', notes: notes || '' });
        save();
        ctx.onLog?.();
        return { ok: true, todayMinutes: s.workouts.filter((w) => localDay(w.t) === localDay()).reduce((a, w) => a + w.minutes, 0) };
      },
    },
    {
      name: 'get_logs',
      description: '讀取過去幾天使用者記錄的飲食與運動。',
      parameters: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 90 } }, additionalProperties: false },
      run: ({ days = 7 } = {}) => {
        const s = load();
        const cut = Date.now() - days * 864e5;
        const fmt = (t) => new Date(t).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        return {
          meals: s.meals.filter((m) => m.t >= cut).map((m) => ({ when: fmt(m.t), type: m.type, text: m.text, kcal: m.kcal })),
          workouts: s.workouts.filter((w) => w.t >= cut).map((w) => ({ when: fmt(w.t), type: w.type, minutes: w.minutes, intensity: w.intensity })),
        };
      },
    },
    {
      name: 'update_preferences',
      description: '記住使用者的飲食習慣、過敏、不吃的東西、健康目標等（之後的建議都會參考）。只傳要更新的欄位。',
      parameters: {
        type: 'object',
        properties: {
          diet: { type: 'string', description: '飲食型態，例如 外食為主、蛋奶素、少碳水' },
          allergies: { type: 'string' },
          dislikes: { type: 'string' },
          goals: { type: 'string', description: '例如 降低 LDL、減重 5 公斤、半馬' },
          notes: { type: 'string' },
        },
        additionalProperties: false,
      },
      run: (args = {}) => {
        const s = load();
        for (const k of Object.keys(PREF_LABEL)) if (typeof args[k] === 'string') s.prefs[k] = args[k].trim();
        save();
        ctx.onPrefs?.();
        return { ok: true, prefs: s.prefs };
      },
    },
    {
      name: 'highlight_organ',
      description: '在畫面上的 3D 人體模型聚焦並標示某個器官，打開它的詳細數值。講解特定器官時使用。',
      parameters: {
        type: 'object',
        properties: { organ: { type: 'string', enum: ORGAN_IDS, description: ORGAN_IDS.map((id) => `${id}=${ORGANS[id].name}`).join('，') } },
        required: ['organ'],
        additionalProperties: false,
      },
      run: ({ organ }) => {
        if (!ORGANS[organ]) return { error: '未知的器官' };
        ctx.selectOrgan(organ);
        const o = st().A.organs[organ];
        return { ok: true, organ: ORGANS[organ].name, status: o ? STATUS[o.status].label : '無資料' };
      },
    },
    {
      name: 'show_metric_chart',
      description: '在畫面上打開 Apple 健康某項指標的趨勢圖給使用者看。',
      parameters: {
        type: 'object',
        properties: { metric: { type: 'string', enum: METRIC_IDS }, days: { type: 'integer', enum: [30, 90, 180, 365, 1095] } },
        required: ['metric'],
        additionalProperties: false,
      },
      run: ({ metric, days = 90 }) => (ctx.showChart(metric, days) ? { ok: true } : { error: '沒有這項指標的資料' }),
    },
  ];
}

// OpenAI Chat Completions 的 tools 格式
export const chatToolSpec = (tools) => tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
// Realtime 的 tools 格式
export const realtimeToolSpec = (tools) => tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));

export async function runTool(tools, name, argStr) {
  const t = tools.find((x) => x.name === name);
  if (!t) return { error: `沒有 ${name} 這個工具` };
  let args = {};
  try { args = argStr ? JSON.parse(argStr) : {}; } catch (e) { return { error: '參數不是合法 JSON' }; }
  try { return await t.run(args); } catch (e) { return { error: String(e.message || e) }; }
}
