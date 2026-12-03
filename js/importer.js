// 匯入 / 匯出：JSON、CSV、PDF（文字型）、貼上文字
import { TESTS, TEST_BY_ID } from './catalog.js?v=dev';

import { mergeWearable as mergeWearableData } from './applehealth.js?v=dev';

export const SCHEMA = 'healthreport/v1';

export function emptyData() {
  return { schema: SCHEMA, profile: { name: '', sex: 'M', birthYear: null }, reports: [] };
}

export function validateData(d) {
  if (!d || typeof d !== 'object') throw new Error('檔案內容不是 JSON 物件');
  if (!Array.isArray(d.reports) && d.wearable) d.reports = [];
  if (Array.isArray(d.reports)) {
    d.profile ||= { sex: 'M' };
    d.profile.sex = d.profile.sex === 'F' ? 'F' : 'M';
    d.reports.forEach((r, i) => {
      r.date ||= `報告${i + 1}`;
      r.results ||= {};
      r.findings ||= [];
    });
    d.schema = SCHEMA;
    return d;
  }
  // 也接受單一份報告
  if (d.results || d.findings) return validateData({ profile: d.profile || {}, reports: [d] });
  throw new Error('找不到 reports 或 results 欄位');
}

export function mergeData(base, incoming) {
  const out = structuredClone(base || emptyData());
  if (incoming.profile) out.profile = { ...out.profile, ...Object.fromEntries(Object.entries(incoming.profile).filter(([, v]) => v != null && v !== '')) };
  if (incoming.wearable) out.wearable = mergeWearableData(out.wearable, incoming.wearable);
  for (const r of incoming.reports || []) {
    const ex = out.reports.find((x) => x.date === r.date);
    if (ex) {
      ex.results = { ...ex.results, ...r.results };
      const keyOf = (f) => `${f.exam}|${f.organ || ''}|${f.summary || ''}`;
      const seen = new Set(ex.findings.map(keyOf));
      for (const f of r.findings || []) if (!seen.has(keyOf(f))) ex.findings.push(f);
      for (const k of ['hospital', 'package', 'doctorSummary', 'images']) if (r[k]) ex[k] = r[k];
    } else out.reports.push(structuredClone(r));
  }
  return out;
}

// ── CSV ──
// 欄位：date,id,value,unit,ref_low,ref_high,flag（id 也可以填中文名稱或英文縮寫）
export function parseCSV(text) {
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim()).map(splitCSVLine);
  if (!rows.length) throw new Error('CSV 是空的');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (n) => head.indexOf(n);
  const hasHead = col('value') >= 0;
  const body = hasHead ? rows.slice(1) : rows;
  const ci = hasHead ? { date: col('date'), id: Math.max(col('id'), col('name'), col('item')), value: col('value'), unit: col('unit'), lo: col('ref_low'), hi: col('ref_high'), flag: col('flag') }
    : { date: -1, id: 0, value: 1, unit: 2, lo: -1, hi: -1, flag: -1 };
  const reports = {};
  const unknown = [];
  for (const r of body) {
    const key = (r[ci.id] || '').trim();
    const value = (r[ci.value] || '').trim();
    if (!key || value === '') continue;
    const test = TEST_BY_ID[key] || findTestByName(key);
    if (!test) { unknown.push(key); continue; }
    const date = (ci.date >= 0 && r[ci.date]?.trim()) || 'CSV 匯入';
    reports[date] ||= { date, results: {}, findings: [] };
    const entry = { value: isNaN(+value) ? value : +value };
    if (ci.unit >= 0 && r[ci.unit]) entry.unit = r[ci.unit].trim();
    const lo = ci.lo >= 0 ? parseFloat(r[ci.lo]) : NaN;
    const hi = ci.hi >= 0 ? parseFloat(r[ci.hi]) : NaN;
    if (!isNaN(lo) || !isNaN(hi)) entry.ref = { low: isNaN(lo) ? null : lo, high: isNaN(hi) ? null : hi };
    if (ci.flag >= 0 && r[ci.flag]?.trim()) entry.flag = r[ci.flag].trim();
    reports[date].results[test.id] = Object.keys(entry).length === 1 ? entry.value : entry;
  }
  return { data: { reports: Object.values(reports) }, unknown };
}

function splitCSVLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

export function findTestByName(name) {
  const n = name.trim().toLowerCase();
  return TESTS.find((t) => t.name.toLowerCase() === n || t.aliases.some((a) => a.toLowerCase() === n));
}

// ── 文字解析（PDF 抽出的文字或使用者貼上的報告文字） ──
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isLatin = (s) => /^[\x20-\x7E]+$/.test(s);
const VALUE = '(?<![A-Za-z0-9.\\-])([<>≦≧≤≥]?\\s*-?\\d+(?:\\.\\d+)?|陰性|陽性|弱陽性|negative|positive|non-reactive|reactive|\\(\\s*[-+]\\s*\\)|[1-4]\\+|trace)';

let MATCHERS;
function matchers() {
  if (MATCHERS) return MATCHERS;
  const list = [];
  for (const t of TESTS) {
    for (const a of t.aliases) {
      const latin = isLatin(a);
      const pre = latin ? '(?<![A-Za-z0-9])' : '';
      const post = latin ? '(?![A-Za-z0-9])' : '';
      const flags = latin && a.length <= 3 ? '' : 'i';
      // 名稱與數值之間允許出現括號註解、冒號、單位等（不含數字）
      const re = new RegExp(`${pre}${esc(a)}${post}[^0-9<>≦≧≤≥陰陽\\n]{0,24}?${VALUE}(?:\\s*([HL*↑↓])(?![A-Za-z]))?`, flags);
      list.push({ test: t, alias: a, re });
    }
  }
  list.sort((x, y) => y.alias.length - x.alias.length);
  MATCHERS = list;
  return list;
}

export function parseReportText(text) {
  const found = {};
  const lines = text.split(/\r?\n/);
  for (let line of lines) {
    for (const m of matchers()) {
      if (found[m.test.id]) continue;
      const r = m.re.exec(line);
      if (!r) continue;
      let v = r[1].replace(/\s+/g, '');
      const num = parseFloat(v.replace(/[<>≦≧≤≥]/g, ''));
      const value = /^[<>≦≧≤≥]/.test(v) || isNaN(num) ? normalizeQual(v) : num;
      found[m.test.id] = { value, flag: r[2] || undefined, source: line.trim().slice(0, 120) };
      line = line.slice(0, r.index) + ' '.repeat(r[0].length) + line.slice(r.index + r[0].length);
    }
  }
  const dm = text.match(/(20\d{2}|1\d{2})\s*[/.\-年]\s*(\d{1,2})\s*[/.\-月]\s*(\d{1,2})/);
  let date = null;
  if (dm) {
    let y = +dm[1];
    if (y < 1000) y += 1911; // 民國年
    date = `${y}-${String(dm[2]).padStart(2, '0')}-${String(dm[3]).padStart(2, '0')}`;
  }
  const sex = /性別\s*[:：]?\s*女|女性/.test(text) ? 'F' : /性別\s*[:：]?\s*男/.test(text) ? 'M' : null;
  return { found, date, sex };
}

function normalizeQual(v) {
  const s = v.toLowerCase();
  if (/^\(\s*-\s*\)$/.test(s) || s === 'negative' || s === 'non-reactive') return '陰性';
  if (/^\(\s*\+\s*\)$/.test(s) || s === 'positive' || s === 'reactive') return '陽性';
  return v;
}

// ── PDF（需為文字型 PDF；掃描影像 PDF 無法擷取文字） ──
let pdfjs;
export async function pdfToText(file) {
  if (!pdfjs) {
    pdfjs = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.0.379/build/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.0.379/build/pdf.worker.min.mjs';
  }
  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buf }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const rows = [];
    for (const it of tc.items) {
      if (!it.str?.trim()) continue;
      const y = it.transform[5], x = it.transform[4];
      let row = rows.find((r) => Math.abs(r.y - y) < 3);
      if (!row) rows.push((row = { y, items: [] }));
      row.items.push({ x, s: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    pages.push(rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.s).join(' ')).join('\n'));
  }
  return pages.join('\n');
}

export function download(name, content, type = 'application/json') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function readFileText(file) {
  return file.text();
}
