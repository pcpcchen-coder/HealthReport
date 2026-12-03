// 判讀邏輯：把原始數值轉成狀態（正常 / 注意 / 異常），並彙整到器官層級。
import { analyzeWearable, buildInsights } from './wearable.js?v=dev';
import { TESTS, TEST_BY_ID, EXAMS, EXAM_BY_ID, ORGANS, STATUS, refFor, appliesToSex } from './catalog.js?v=dev';

const rank = (s) => (STATUS[s] ? STATUS[s].rank : -1);
export const worst = (a, b) => (rank(a) >= rank(b) ? a : b);

export function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const m = v.replace(/,/g, '').match(/^\s*[<>≦≧≤≥]?\s*=?\s*(-?\d+(?:\.\d+)?)\s*$/);
  return m ? parseFloat(m[1]) : null;
}

// 正規化一筆結果：可接受 數值 / 字串 / { value, unit, ref, flag, note }
export function normalizeResult(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    if (raw.value == null || raw.value === '') return null;
    return { value: raw.value, unit: raw.unit, ref: raw.ref, flag: raw.flag, note: raw.note };
  }
  return { value: raw };
}

function qualMatch(list, s) {
  return list.some((w) => s === w.toLowerCase());
}

export function evaluate(test, raw, sex) {
  const r = normalizeResult(raw);
  if (!r) return { status: 'unknown' };
  const num = parseNumber(r.value);
  const ref = refFor(test, sex, r.ref);
  let status = 'normal';

  if (test.qual) {
    const s = String(r.value).trim().toLowerCase();
    const badStatus = test.qual.badStatus || 'abnormal';
    if (num != null && test.qual.cut != null) status = num >= test.qual.cut ? 'normal' : badStatus;
    else if (qualMatch(test.qual.good, s)) status = 'normal';
    else if (qualMatch(test.qual.bad, s) || /陽|positive|reactive|\+/.test(s)) status = badStatus;
    else if (/陰|negative/.test(s)) status = test.qual.cut != null ? badStatus : 'normal';
    else status = 'watch';
  } else if (test.info) {
    status = 'normal';
  } else if (num != null) {
    if (test.tiers && !r.ref) {
      status = test.tiers.find((t) => t.below == null || num < t.below).status;
    } else if (ref) {
      const lo = ref.low ?? -Infinity;
      const hi = ref.high ?? Infinity;
      if (num < lo) status = (lo - num) <= Math.abs(lo) * 0.1 ? 'watch' : 'abnormal';
      else if (num > hi) status = (num - hi) <= Math.max(Math.abs(hi) * 0.1, 0.0001) ? 'watch' : 'abnormal';
    }
  } else {
    status = 'watch';
  }

  // 醫院報告若標註 H / L / *，即使我們的參考值判定正常也至少列為「注意」
  if (r.flag && /^(h|l|hh|ll|\*|a|↑|↓)$/i.test(String(r.flag).trim()) && status === 'normal') status = 'watch';

  return { status, value: r.value, num, ref, unit: r.unit || test.unit, flag: r.flag, note: r.note };
}

export function bmiFrom(results) {
  const h = parseNumber(normalizeResult(results.height)?.value);
  const w = parseNumber(normalizeResult(results.weight)?.value);
  if (!h || !w) return null;
  return Math.round((w / ((h / 100) ** 2)) * 10) / 10;
}

export function sortedReports(data) {
  return [...(data?.reports || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

// 主分析：回傳最新一次報告的完整判讀
export function analyze(data, reportIndex) {
  const sex = data?.profile?.sex || 'M';
  const reports = sortedReports(data);
  const idx = reportIndex == null ? reports.length - 1 : reportIndex;
  const report = reports[idx];
  const organs = {};
  for (const [id, o] of Object.entries(ORGANS)) {
    if (o.sex && o.sex !== sex) continue;
    organs[id] = { id, ...o, status: 'unknown', tests: [], findings: [], images: [] };
  }
  for (const o of Object.values(organs)) o.wearable = [];
  const WA = analyzeWearable(data?.wearable, sex);
  const attachWearable = () => {
    for (const r of WA?.rows || []) for (const oid of r.metric.organs) if (organs[oid]) {
      organs[oid].wearable.push(r);
      if (!r.metric.info) organs[oid].status = organs[oid].status === 'unknown' && r.status === 'normal' ? 'normal' : worst(organs[oid].status, r.status);
    }
  };
  if (!report) {
    attachWearable();
    const base = { sex, reports, report: null, organs, tests: [], findings: [], score: null, counts: {}, wearable: WA };
    base.insights = buildInsights(base, WA, data?.wearable);
    return base;
  }

  const results = { ...(report.results || {}) };
  if (results.bmi == null) {
    const b = bmiFrom(results);
    if (b) results.bmi = b;
  }

  const tests = [];
  for (const t of TESTS) {
    if (!appliesToSex(t, sex)) continue;
    if (!(t.id in results)) continue;
    const ev = evaluate(t, results[t.id], sex);
    if (ev.status === 'unknown') continue;
    const trend = reports.map((r) => {
      let v = r.results?.[t.id];
      if (t.id === 'bmi' && v == null) v = bmiFrom(r.results || {});
      return { date: r.date, num: parseNumber(normalizeResult(v)?.value) };
    }).filter((p) => p.num != null);
    const row = { test: t, ...ev, trend };
    tests.push(row);
    for (const oid of t.organs) if (organs[oid]) {
      organs[oid].tests.push(row);
      if (!t.info || ev.status !== 'normal') organs[oid].status = worst(organs[oid].status, ev.status === 'unknown' ? 'unknown' : ev.status);
    }
  }

  const findings = [];
  for (const f of report.findings || []) {
    const exam = EXAM_BY_ID[f.exam];
    const status = STATUS[f.status] ? f.status : 'watch';
    const targets = f.organ ? [].concat(f.organ) : exam ? exam.organs : [];
    const row = { ...f, status, examName: exam?.name || f.examName || f.exam || '檢查', organs: targets };
    findings.push(row);
    for (const oid of targets) if (organs[oid]) {
      organs[oid].findings.push(row);
      organs[oid].status = worst(organs[oid].status, status);
    }
  }

  // 有檢查但沒有任何項目的器官維持 unknown；有資料但全部是 info 的列為 normal
  for (const o of Object.values(organs)) {
    if (o.status === 'unknown' && (o.tests.length || o.findings.length)) o.status = 'normal';
  }

  attachWearable();

  const counts = { normal: 0, watch: 0, abnormal: 0 };
  for (const t of tests) if (counts[t.status] != null) counts[t.status]++;
  for (const f of findings) if (counts[f.status] != null) counts[f.status]++;
  const total = counts.normal + counts.watch + counts.abnormal;
  const score = total ? Math.round((100 * (counts.normal + counts.watch * 0.55 + counts.abnormal * 0.1)) / total) : null;

  const A = { sex, reports, report, reportIndex: idx, organs, tests, findings, score, counts, results, wearable: WA };
  A.insights = buildInsights(A, WA, data?.wearable);
  return A;
}

export function organScore(o) {
  let s = 100;
  for (const t of o.tests) s -= t.status === 'abnormal' ? 15 : t.status === 'watch' ? 6 : 0;
  for (const f of o.findings) s -= f.status === 'abnormal' ? 20 : f.status === 'watch' ? 8 : 0;
  for (const w of o.wearable || []) s -= w.status === 'abnormal' ? 10 : w.status === 'watch' ? 4 : 0;
  return Math.max(0, s);
}

export { TESTS, TEST_BY_ID, EXAMS, EXAM_BY_ID, ORGANS, STATUS };
