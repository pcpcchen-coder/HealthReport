// 穿戴裝置（Apple Health）指標判讀，以及「健檢 × 日常數據」的整合分析
import { STATUS } from './catalog.js?v=dev';

const tier = (v, list) => list.find((t) => t.below == null || v < t.below).status;

// window: 'mean' 取最近 30 天平均；'last' 取最近 90 天內最新一筆；'sum' 取期間加總
export const WMETRICS = [
  { id: 'steps', name: '每日步數', unit: '步', organs: ['body', 'vessels'], win: 'mean', dp: 0,
    judge: (v) => tier(v, [{ below: 5000, status: 'abnormal' }, { below: 8000, status: 'watch' }, { status: 'normal' }]), ref: '≥ 8,000' },
  { id: 'exerciseWeek', name: '每週運動時間', unit: '分鐘', organs: ['heart', 'body'], win: 'week', dp: 0,
    judge: (v) => tier(v, [{ below: 75, status: 'abnormal' }, { below: 150, status: 'watch' }, { status: 'normal' }]), ref: '≥ 150' },
  { id: 'restingHr', name: '靜止心率', unit: 'bpm', organs: ['heart'], win: 'mean', dp: 0,
    judge: (v) => tier(v, [{ below: 40, status: 'watch' }, { below: 80, status: 'normal' }, { below: 100, status: 'watch' }, { status: 'abnormal' }]), ref: '50 – 80' },
  { id: 'hrv', name: '心率變異度 HRV', unit: 'ms', organs: ['heart', 'brain'], win: 'mean', dp: 0,
    judge: (v, base) => (base && v < base * 0.8 ? 'watch' : v < 15 ? 'watch' : 'normal'), ref: '與自己的基準比較' },
  { id: 'walkHr', name: '步行平均心率', unit: 'bpm', organs: ['heart'], win: 'mean', dp: 0, judge: () => 'normal', info: true },
  { id: 'vo2max', name: '最大攝氧量 VO₂max', unit: 'mL/kg/min', organs: ['lungs', 'heart'], win: 'last', dp: 1,
    judge: (v, b, sex) => tier(v, sex === 'F' ? [{ below: 25, status: 'abnormal' }, { below: 30, status: 'watch' }, { status: 'normal' }] : [{ below: 30, status: 'abnormal' }, { below: 35, status: 'watch' }, { status: 'normal' }]),
    ref: '男 ≥ 35／女 ≥ 30' },
  { id: 'spo2', name: '血氧飽和度', unit: '%', organs: ['lungs', 'blood'], win: 'mean', dp: 1,
    judge: (v) => tier(v, [{ below: 92, status: 'abnormal' }, { below: 95, status: 'watch' }, { status: 'normal' }]), ref: '≥ 95' },
  { id: 'resp', name: '睡眠呼吸速率', unit: '次/分', organs: ['lungs'], win: 'mean', dp: 1,
    judge: (v) => (v < 12 || v > 20 ? 'watch' : 'normal'), ref: '12 – 20' },
  { id: 'sleepH', name: '每晚睡眠', unit: '小時', organs: ['brain'], win: 'mean', dp: 1,
    judge: (v) => tier(v, [{ below: 5, status: 'abnormal' }, { below: 6.5, status: 'watch' }, { below: 9.5, status: 'normal' }, { status: 'watch' }]), ref: '7 – 9' },
  { id: 'deepH', name: '深層睡眠', unit: '小時', organs: ['brain'], win: 'mean', dp: 1, judge: () => 'normal', info: true },
  { id: 'weight', name: '體重', unit: 'kg', organs: ['body'], win: 'last', dp: 1, judge: () => 'normal', info: true },
  { id: 'bodyFat', name: '體脂率', unit: '%', organs: ['body'], win: 'last', dp: 1,
    judge: (v, b, sex) => (v > (sex === 'F' ? 32 : 25) ? 'watch' : 'normal'), ref: '男 < 25／女 < 32' },
  { id: 'sbp', name: '居家收縮壓', unit: 'mmHg', organs: ['heart', 'vessels'], win: 'mean', dp: 0,
    judge: (v) => tier(v, [{ below: 120, status: 'normal' }, { below: 135, status: 'watch' }, { status: 'abnormal' }]), ref: '< 120（居家 ≥ 135 為高血壓）' },
  { id: 'dbp', name: '居家舒張壓', unit: 'mmHg', organs: ['heart', 'vessels'], win: 'mean', dp: 0,
    judge: (v) => tier(v, [{ below: 80, status: 'normal' }, { below: 85, status: 'watch' }, { status: 'abnormal' }]), ref: '< 80' },
  { id: 'glucose', name: '居家血糖', unit: 'mg/dL', organs: ['pancreas'], win: 'mean', dp: 0,
    judge: (v) => tier(v, [{ below: 100, status: 'normal' }, { below: 126, status: 'watch' }, { status: 'abnormal' }]), ref: '空腹 < 100' },
  { id: 'irregular', name: '心律不整通知', unit: '次 / 年', organs: ['heart'], win: 'sum365', dp: 0,
    judge: (v) => (v > 0 ? 'abnormal' : 'normal'), ref: '0', zeroOk: true },
  { id: 'highHr', name: '高心率通知', unit: '次 / 90 天', organs: ['heart'], win: 'sum90', dp: 0,
    judge: (v) => (v > 0 ? 'watch' : 'normal'), ref: '0', zeroOk: true },
];
export const WMETRIC_BY_ID = Object.fromEntries(WMETRICS.map((m) => [m.id, m]));

const DAY = 86400000;
const toDay = (d) => new Date(d + 'T00:00:00Z').getTime();
const fromT = (t) => new Date(t).toISOString().slice(0, 10);

function valueOf(o, id) {
  if (!o) return null;
  if (id === 'exerciseWeek') return o.exerciseMin ?? o.workoutMin ?? null;
  return o[id] ?? null;
}

// 取出某指標的每日序列
export function dailySeries(W, id, fromDay, toDayStr) {
  const out = [];
  if (!W?.days) return out;
  for (const [d, o] of Object.entries(W.days)) {
    if ((fromDay && d < fromDay) || (toDayStr && d > toDayStr)) continue;
    const v = valueOf(o, id);
    if (v != null) out.push({ date: d, v });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function windowValue(W, m, endDay, span) {
  const end = toDay(endDay);
  const start = fromT(end - (span - 1) * DAY);
  const s = dailySeries(W, m.id, start, endDay);
  if (m.win === 'last') {
    const p = s.length ? s[s.length - 1] : null;
    return p ? p.v : null;
  }
  if (m.win === 'sum365' || m.win === 'sum90') {
    const n = m.win === 'sum365' ? 365 : 90;
    return dailySeries(W, m.id, fromT(end - (n - 1) * DAY), endDay).reduce((a, p) => a + p.v, 0);
  }
  if (!s.length) return null;
  if (m.win === 'week') return (s.reduce((a, p) => a + p.v, 0) / span) * 7; // 沒紀錄的天數視為 0
  return s.reduce((a, p) => a + p.v, 0) / s.length;
}

// 週平均（給趨勢線）
function weekly(W, id, endDay, weeks = 26) {
  const end = toDay(endDay);
  const out = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const e = end - w * 7 * DAY;
    const s = dailySeries(W, id, fromT(e - 6 * DAY), fromT(e));
    if (s.length) out.push({ date: fromT(e), num: Math.round((s.reduce((a, p) => a + p.v, 0) / s.length) * 10) / 10 });
  }
  return out;
}

export function analyzeWearable(W, sex) {
  if (!W?.days || !W.lastDay) return null;
  const end = W.lastDay;
  const baseEnd = fromT(toDay(end) - 30 * DAY);
  const rows = [];
  for (const m of WMETRICS) {
    const v = windowValue(W, m, end, m.win === 'last' ? 90 : 30);
    if (v == null) continue;
    if (!m.zeroOk && v === 0) continue;
    if (m.zeroOk && !Object.values(W.days).some((o) => o.hrAvg != null || o.restingHr != null)) continue; // 沒有手錶資料就不判斷通知
    const base = m.win === 'mean' || m.win === 'week' ? windowValue(W, m, baseEnd, 90) : null;
    const status = m.judge(v, base, sex);
    rows.push({ metric: m, value: Math.round(v * 10 ** m.dp) / 10 ** m.dp, base: base != null ? Math.round(base * 10) / 10 : null, status, trend: weekly(W, m.id === 'exerciseWeek' ? 'exerciseWeek' : m.id, end) });
  }
  return { end, start: W.firstDay, rows, byId: Object.fromEntries(rows.map((r) => [r.metric.id, r])) };
}

// 在某個日期附近（±days）的平均值，例如健檢當天的體重
export function aroundDate(W, id, date, days = 14) {
  if (!W?.days || !date) return null;
  const t = toDay(date);
  const s = dailySeries(W, id, fromT(t - days * DAY), fromT(t + days * DAY));
  if (!s.length) return null;
  return s.reduce((a, p) => a + p.v, 0) / s.length;
}

// ───────── 整合分析：把健檢結果與日常數據交叉比對 ─────────
export function buildInsights(A, WA, W) {
  const out = [];
  if (!A?.report && !WA) return out;
  const t = (id) => A?.tests?.find((r) => r.test.id === id);
  const st = (id) => t(id)?.status;
  const num = (id) => t(id)?.num;
  const w = (id) => WA?.byId?.[id];
  const bad = (s) => s === 'watch' || s === 'abnormal';
  const add = (level, title, text, organs = []) => out.push({ level, title, text, organs });
  const f1 = (v) => (v == null ? '—' : Math.round(v * 10) / 10);

  if (A?.report && WA) {
    const steps = w('steps')?.value, ex = w('exerciseWeek')?.value;
    if ((bad(st('ldl')) || bad(st('chol')) || bad(st('tg'))) && (steps < 8000 || ex < 150)) {
      add('watch', '血脂偏高，而且活動量不足',
        `LDL ${f1(num('ldl'))}、三酸甘油脂 ${f1(num('tg'))} mg/dL；最近 30 天平均每天 ${f1(steps)} 步、每週運動 ${f1(ex)} 分鐘。規律有氧運動可降低三酸甘油脂、提升 HDL，建議先把每週運動拉到 150 分鐘。`, ['vessels', 'coronary']);
    }
    if ((bad(st('glucoseAC')) || bad(st('hba1c'))) && ex != null && ex < 150) {
      add('watch', '血糖偏高，可以從運動著手',
        `飯前血糖 ${f1(num('glucoseAC'))}、HbA1c ${f1(num('hba1c'))}%；每週運動 ${f1(ex)} 分鐘。運動能直接改善胰島素敏感度，飯後散步 15 分鐘就有幫助。`, ['pancreas']);
    }
    const liverBad = bad(A.organs.liver?.status);
    const wNow = w('weight')?.value;
    const wAt = aroundDate(W, 'weight', A.report.date) ?? num('weight');
    if (wNow != null && wAt != null && Math.abs(wNow - wAt) >= 1) {
      const diff = wNow - wAt;
      add(diff < 0 ? 'normal' : 'watch', diff < 0 ? `體重比健檢時減少 ${f1(-diff)} kg` : `體重比健檢時增加 ${f1(diff)} kg`,
        `健檢時約 ${f1(wAt)} kg，最近一次 ${f1(wNow)} kg。${liverBad ? (diff < 0 ? '減重 5–10% 對脂肪肝與肝指數改善最明顯，繼續保持。' : '這次肝臟有異常，體重增加會讓脂肪肝更嚴重。') : ''}`, ['body', 'liver']);
    } else if (liverBad && wNow != null) {
      add('watch', '肝臟有狀況，建議追蹤體重', `目前體重 ${f1(wNow)} kg。若有脂肪肝，減重 5–10% 是最有效的改善方式。`, ['liver', 'body']);
    }
    const cor = A.organs.coronary?.status;
    const vo2 = w('vo2max');
    if (bad(cor) && vo2) {
      add(vo2.status === 'normal' ? 'normal' : 'watch', '冠狀動脈有狀況，心肺耐力' + (vo2.status === 'normal' ? '尚可' : '偏低'),
        `VO₂max ${vo2.value} mL/kg/min。心肺耐力是心血管死亡風險最強的預測因子之一，${vo2.status === 'normal' ? '維持目前運動習慣，並把 LDL 控制好。' : '開始規律運動前建議先和心臟科醫師討論強度。'}`, ['coronary', 'heart']);
    }
    const homeS = w('sbp')?.value;
    const clinicS = num('sbp');
    if (homeS != null && clinicS != null) {
      if (clinicS >= 130 && homeS < 125) add('normal', '健檢血壓偏高，但居家血壓正常', `健檢時 ${clinicS} mmHg、居家平均 ${homeS} mmHg，可能是「白袍效應」。持續量居家血壓即可。`, ['vessels']);
      else if (clinicS < 130 && homeS >= 135) add('abnormal', '居家血壓偏高（隱藏性高血壓）', `健檢時 ${clinicS} mmHg 正常，但居家平均 ${homeS} mmHg。這種情況容易被忽略，建議就醫評估。`, ['vessels', 'heart']);
    }
    if (bad(st('ua')) && wNow != null) add('watch', '尿酸偏高', `尿酸 ${f1(num('ua'))} mg/dL。減重、多喝水、減少含糖飲料與酒精，比少吃普林更有效。`, ['kidneys']);
    const ecg = A.findings.find((f) => f.exam === 'ecg');
    const irr = w('irregular');
    if (irr?.value > 0) add('abnormal', 'Apple Watch 出現心律不整通知', `過去一年有 ${irr.value} 次通知${ecg ? `；健檢心電圖結果：${ecg.summary || STATUS[ecg.status].label}` : ''}。單次靜態心電圖可能抓不到陣發性心房顫動，建議帶著 Watch 紀錄看心臟科。`, ['heart']);
    const sleep = w('sleepH');
    if (sleep && sleep.value < 6.5 && (bad(st('glucoseAC')) || bad(st('sbp')) || bad(A.organs.body?.status))) {
      add('watch', '睡眠不足，與代謝指標相關', `最近平均每晚 ${sleep.value} 小時。睡眠不足會讓血糖、血壓與食慾變差，建議目標 7 小時以上。`, ['brain']);
    }
    const spo2 = w('spo2');
    if (spo2 && spo2.status !== 'normal' && (num('bmi') >= 27 || w('resp')?.status === 'watch')) {
      add('watch', '血氧偏低，建議排除睡眠呼吸中止', `平均血氧 ${spo2.value}%${num('bmi') ? `、BMI ${num('bmi')}` : ''}。若有打鼾或白天嗜睡，可以考慮睡眠檢查。`, ['lungs']);
    }
  }

  if (WA) {
    const rhr = w('restingHr');
    if (rhr?.base && rhr.value - rhr.base >= 5) add('watch', '靜止心率比平常高', `最近 30 天平均 ${rhr.value} bpm，之前 ${rhr.base} bpm。可能和睡眠不足、壓力、生病或過度訓練有關。`, ['heart']);
    const hrv = w('hrv');
    if (hrv?.base && hrv.status === 'watch') add('watch', 'HRV 明顯下降', `最近 ${hrv.value} ms，之前 ${hrv.base} ms。代表身體恢復較差，注意休息與睡眠。`, ['heart', 'brain']);
    const steps = w('steps'), sleep = w('sleepH');
    if (steps?.status === 'normal' && sleep?.status === 'normal') add('normal', '活動與睡眠都維持得很好', `每天 ${steps.value} 步、每晚 ${sleep.value} 小時睡眠，請繼續保持。`, ['body']);
    if (steps?.status === 'abnormal') add('abnormal', '活動量明顯不足', `最近 30 天平均每天只有 ${steps.value} 步。久坐是心血管疾病與糖尿病的獨立風險因子，先從每天多走 2,000 步開始。`, ['body']);
  }
  const rank = { abnormal: 0, watch: 1, normal: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

// ───────── SVG 折線圖（含 7 日移動平均與健檢日期標記） ─────────
export function lineChart(series, { color = '#2fb8ff', markers = [], ref = null, unit = '', height = 220 } = {}) {
  const W = 800, H = height, L = 62, R = 12, T = 14, B = 26;
  if (series.length < 2) return '<div class="empty-state">資料點不足，無法畫圖</div>';
  const t0 = toDay(series[0].date), t1 = toDay(series[series.length - 1].date) || t0 + DAY;
  const vs = series.map((p) => p.v);
  let mn = Math.min(...vs), mx = Math.max(...vs);
  if (ref) { if (ref.low != null) mn = Math.min(mn, ref.low); if (ref.high != null) mx = Math.max(mx, ref.high); }
  const pad = (mx - mn) * 0.08 || 1;
  mn -= pad; mx += pad;
  const X = (d) => L + ((toDay(d) - t0) / (t1 - t0 || 1)) * (W - L - R);
  const Y = (v) => T + (1 - (v - mn) / (mx - mn)) * (H - T - B);
  const ma = series.map((p, i) => {
    const s = series.slice(Math.max(0, i - 6), i + 1);
    return { date: p.date, v: s.reduce((a, q) => a + q.v, 0) / s.length };
  });
  const path = (arr) => arr.map((p, i) => `${i ? 'L' : 'M'}${X(p.date).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
  let g = '';
  for (let i = 0; i <= 4; i++) {
    const v = mn + ((mx - mn) * i) / 4;
    g += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${(mx - mn > 50 ? Math.round(v) : Math.round(v * 10) / 10).toLocaleString()}</text>`;
  }
  const months = new Set();
  for (const p of series) {
    const m = p.date.slice(0, 7);
    if (months.has(m)) continue;
    months.add(m);
    if (months.size % Math.ceil(series.length / 200 + 1) === 0 || series.length < 120) g += `<text x="${X(m + '-01')}" y="${H - 6}" text-anchor="middle">${m.slice(2).replace('-', '/')}</text>`;
  }
  const band = ref ? `<rect x="${L}" width="${W - L - R}" y="${Y(ref.high ?? mx)}" height="${Math.max(0, Y(ref.low ?? mn) - Y(ref.high ?? mx))}" class="band"/>` : '';
  const mk = markers.filter((m) => m.date >= series[0].date && m.date <= series[series.length - 1].date)
    .map((m) => `<line x1="${X(m.date)}" x2="${X(m.date)}" y1="${T}" y2="${H - B}" class="mk"/><text x="${X(m.date) + 4}" y="${T + 10}" class="mkt">${m.label}</text>`).join('');
  const dots = series.length <= 120 ? series.map((p) => `<circle cx="${X(p.date)}" cy="${Y(p.v)}" r="2"/>`).join('') : '';
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" style="--c:${color}" role="img" aria-label="趨勢圖">
    ${band}${g}${mk}<path d="${path(series)}" class="raw"/><path d="${path(ma)}" class="ma"/>${dots}
    <text x="${W - R}" y="${T + 2}" text-anchor="end" class="u">${unit}</text></svg>`;
}
