// Apple Health 匯入：讀取 iPhone「健康」App 匯出的壓縮檔（英文介面為 export.zip / export.xml，
// 中文介面為 輸出.zip / 輸出.xml，其他語言也會被翻譯），或解壓後的主 XML 檔。
// 檔案可能有好幾 GB，所以用串流方式解壓與逐行解析，只保留「每日彙總」數值，原始紀錄不會留在記憶體或儲存空間。

const HK = 'HKQuantityTypeIdentifier';
const CAT = 'HKCategoryTypeIdentifier';

// type → { key, agg: 'sum'（依來源去重，取最大的來源）| 'avg' | 'last', conv }
const QUANTITY = {
  [HK + 'StepCount']: { key: 'steps', agg: 'sum' },
  [HK + 'DistanceWalkingRunning']: { key: 'distKm', agg: 'sum', conv: distKm },
  [HK + 'FlightsClimbed']: { key: 'flights', agg: 'sum' },
  [HK + 'ActiveEnergyBurned']: { key: 'activeKcal', agg: 'sum', conv: kcal },
  [HK + 'AppleExerciseTime']: { key: 'exerciseMin', agg: 'sum' },
  [HK + 'HeartRate']: { key: 'hr', agg: 'stat' },
  [HK + 'RestingHeartRate']: { key: 'restingHr', agg: 'avg' },
  [HK + 'WalkingHeartRateAverage']: { key: 'walkHr', agg: 'avg' },
  [HK + 'HeartRateVariabilitySDNN']: { key: 'hrv', agg: 'avg' },
  [HK + 'OxygenSaturation']: { key: 'spo2', agg: 'avg', conv: pct },
  [HK + 'RespiratoryRate']: { key: 'resp', agg: 'avg' },
  [HK + 'BodyMass']: { key: 'weight', agg: 'last', conv: kg },
  [HK + 'BodyMassIndex']: { key: 'bmi', agg: 'last' },
  [HK + 'BodyFatPercentage']: { key: 'bodyFat', agg: 'last', conv: pct },
  [HK + 'WaistCircumference']: { key: 'waist', agg: 'last', conv: cm },
  [HK + 'BloodPressureSystolic']: { key: 'sbp', agg: 'avg' },
  [HK + 'BloodPressureDiastolic']: { key: 'dbp', agg: 'avg' },
  [HK + 'BloodGlucose']: { key: 'glucose', agg: 'avg', conv: mgdl },
  [HK + 'VO2Max']: { key: 'vo2max', agg: 'last' },
  [HK + 'WalkingSpeed']: { key: 'walkSpeed', agg: 'avg', conv: kmh },
};
const EVENTS = {
  [CAT + 'IrregularHeartRhythmEvent']: 'irregular',
  [CAT + 'HighHeartRateEvent']: 'highHr',
  [CAT + 'LowHeartRateEvent']: 'lowHr',
};
const SLEEP = CAT + 'SleepAnalysis';

function distKm(v, u) { return u === 'mi' ? v * 1.60934 : u === 'm' ? v / 1000 : v; }
function kcal(v, u) { return u === 'kJ' ? v / 4.184 : v; }
function pct(v, u) { return u === '%' && v > 1 ? v : v * 100; }
function kg(v, u) { return u === 'lb' ? v * 0.453592 : u === 'g' ? v / 1000 : v; }
function cm(v, u) { return u === 'in' ? v * 2.54 : u === 'm' ? v * 100 : v; }
function mgdl(v, u) { return /mmol/i.test(u) ? v * 18.016 : v; }
function kmh(v, u) { return /mi/.test(u) ? v * 1.60934 : /m\/s/.test(u) ? v * 3.6 : v; }

// "2024-01-05 07:30:00 +0800" → Date
function parseDate(s) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/.exec(s);
  return m ? new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`) : new Date(s);
}

const ATTR = /(\w+)="([^"]*)"/g;
function attrs(line) {
  const o = {};
  ATTR.lastIndex = 0;
  let m;
  while ((m = ATTR.exec(line))) o[m[1]] = m[2];
  return o;
}

class Aggregator {
  constructor() {
    this.sums = new Map(); // `${key}|${day}|${source}` → sum
    this.stats = new Map(); // `${key}|${day}` → {s, n, min, max}
    this.last = new Map(); // `${key}|${day}` → {t, v}
    this.sleep = new Map(); // `${day}|${source}` → {asleep, inBed, deep, rem}
    this.events = new Map(); // `${key}|${day}` → n
    this.workouts = new Map(); // day → {n, min}
    this.count = 0;
    this.profile = {};
  }

  line(l) {
    let i = l.indexOf('<Record ');
    if (i >= 0) return this.record(l);
    if (l.indexOf('<Workout ') >= 0) return this.workout(l);
    if (l.indexOf('<Me ') >= 0) {
      const a = attrs(l);
      if (a.HKCharacteristicTypeIdentifierBiologicalSex) this.profile.sex = /Female/.test(a.HKCharacteristicTypeIdentifierBiologicalSex) ? 'F' : /Male/.test(a.HKCharacteristicTypeIdentifierBiologicalSex) ? 'M' : null;
      if (a.HKCharacteristicTypeIdentifierDateOfBirth) this.profile.birthYear = parseInt(a.HKCharacteristicTypeIdentifierDateOfBirth) || null;
    }
  }

  record(l) {
    const ts = l.indexOf('type="');
    if (ts < 0) return;
    const type = l.slice(ts + 6, l.indexOf('"', ts + 6));
    const q = QUANTITY[type];
    if (!q && type !== SLEEP && !EVENTS[type]) return;
    const a = attrs(l);
    this.count++;
    const src = a.sourceName || '?';
    if (q) {
      let v = parseFloat(a.value);
      if (!Number.isFinite(v)) return;
      if (q.conv) v = q.conv(v, a.unit || '');
      const day = (a.startDate || '').slice(0, 10);
      if (q.agg === 'sum') {
        const k = `${q.key}|${day}|${src}`;
        this.sums.set(k, (this.sums.get(k) || 0) + v);
      } else if (q.agg === 'last') {
        const k = `${q.key}|${day}`;
        const t = a.startDate;
        const p = this.last.get(k);
        if (!p || t >= p.t) this.last.set(k, { t, v });
      } else {
        const k = `${q.key}|${day}`;
        const s = this.stats.get(k) || { s: 0, n: 0, min: Infinity, max: -Infinity };
        s.s += v; s.n++; if (v < s.min) s.min = v; if (v > s.max) s.max = v;
        this.stats.set(k, s);
      }
    } else if (type === SLEEP) {
      const h = (parseDate(a.endDate) - parseDate(a.startDate)) / 3.6e6;
      if (!(h > 0 && h < 24)) return;
      const day = (a.endDate || '').slice(0, 10); // 以起床那天為準
      const k = `${day}|${src}`;
      const s = this.sleep.get(k) || { asleep: 0, inBed: 0, deep: 0, rem: 0 };
      const v = a.value || '';
      if (/InBed/.test(v)) s.inBed += h;
      else if (/Asleep/.test(v)) {
        s.asleep += h;
        if (/Deep/.test(v)) s.deep += h;
        if (/REM/.test(v)) s.rem += h;
      }
      this.sleep.set(k, s);
    } else {
      const k = `${EVENTS[type]}|${(a.startDate || '').slice(0, 10)}`;
      this.events.set(k, (this.events.get(k) || 0) + 1);
    }
  }

  workout(l) {
    const a = attrs(l);
    const day = (a.startDate || '').slice(0, 10);
    if (!day) return;
    let min = parseFloat(a.duration);
    if (!Number.isFinite(min)) min = (parseDate(a.endDate) - parseDate(a.startDate)) / 6e4;
    else if (a.durationUnit === 'hr') min *= 60;
    else if (a.durationUnit === 's') min /= 60;
    const w = this.workouts.get(day) || { n: 0, min: 0 };
    w.n++; w.min += min || 0;
    this.workouts.set(day, w);
    this.count++;
  }

  finish(keepDays = 1095) {
    const days = {};
    const D = (d) => (days[d] ||= {});
    for (const [k, v] of this.sums) {
      const [key, day] = k.split('|');
      const o = D(day);
      if (!(o[key] >= v)) o[key] = v; // 同一天多個來源（iPhone + Watch）取最大的來源，避免重複計算
    }
    for (const [k, s] of this.stats) {
      const [key, day] = k.split('|');
      const o = D(day);
      if (key === 'hr') { o.hrAvg = s.s / s.n; o.hrMin = s.min; o.hrMax = s.max; } else o[key] = s.s / s.n;
    }
    for (const [k, p] of this.last) { const [key, day] = k.split('|'); D(day)[key] = p.v; }
    // 睡眠：有「睡著」紀錄的來源（Apple Watch 等）優先，只有「在床上」時才退而求其次
    const hasAsleep = new Set();
    for (const [k, s] of this.sleep) if (s.asleep > 0) hasAsleep.add(k.split('|')[0]);
    for (const [k, s] of this.sleep) {
      const day = k.split('|')[0];
      const o = D(day);
      const h = hasAsleep.has(day) ? s.asleep : s.inBed;
      if (h > 0 && !(o.sleepH >= h)) { o.sleepH = h; o.deepH = s.deep || undefined; o.remH = s.rem || undefined; }
    }
    for (const [k, n] of this.events) { const [key, day] = k.split('|'); D(day)[key] = n; }
    for (const [day, w] of this.workouts) { const o = D(day); o.workouts = w.n; o.workoutMin = w.min; }
    // 四捨五入、只保留最近 N 天
    const keys = Object.keys(days).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    const keep = keys.slice(-keepDays);
    const out = {};
    for (const d of keep) {
      const o = {};
      for (const [k, v] of Object.entries(days[d])) if (v != null && Number.isFinite(v)) o[k] = Math.round(v * 10) / 10;
      out[d] = o;
    }
    return { source: 'Apple Health', importedAt: new Date().toISOString(), records: this.count, profile: this.profile, days: out, firstDay: keep[0], lastDay: keep[keep.length - 1] };
  }
}

async function streamLines(readable, agg, onBytes) {
  const reader = readable.getReader();
  const dec = new TextDecoder();
  let rest = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    onBytes?.(value.length);
    const text = rest + dec.decode(value, { stream: true });
    const parts = text.split('\n');
    rest = parts.pop();
    for (const l of parts) agg.line(l);
  }
  if (rest) agg.line(rest);
}

// ── ZIP 讀取 ──
// 直接讀 ZIP 的「中央目錄」（支援 ZIP64、UTF-8 與非 UTF-8 檔名），找到主 XML 後，
// 用瀏覽器內建的 DecompressionStream 串流解壓。不需要把整個檔案讀進記憶體。
const u16 = (v, o) => v.getUint16(o, true);
const u32 = (v, o) => v.getUint32(o, true);
const u64 = (v, o) => u32(v, o) + u32(v, o + 4) * 2 ** 32;
async function view(file, start, end) {
  return new DataView(await file.slice(start, end).arrayBuffer());
}

export async function listZip(file) {
  const tailLen = Math.min(file.size, 65557);
  const tail = await view(file, file.size - tailLen, file.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('這不是有效的 ZIP 檔（可能下載不完整）');
  let count = u16(tail, eocd + 10), cdSize = u32(tail, eocd + 12), cdOff = u32(tail, eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || u32(tail, loc) !== 0x07064b50) throw new Error('ZIP64 格式無法辨識');
    const z64off = u64(tail, loc + 8);
    const z = await view(file, z64off, z64off + 56);
    count = u64(z, 32); cdSize = u64(z, 40); cdOff = u64(z, 48);
  }
  const cd = await view(file, cdOff, cdOff + cdSize);
  const utf8 = new TextDecoder('utf-8');
  const entries = [];
  for (let p = 0, k = 0; k < count && p + 46 <= cd.byteLength; k++) {
    if (u32(cd, p) !== 0x02014b50) break;
    const method = u16(cd, p + 10);
    let comp = u32(cd, p + 20), size = u32(cd, p + 24), off = u32(cd, p + 42);
    const nl = u16(cd, p + 28), el = u16(cd, p + 30), cl = u16(cd, p + 32);
    const name = utf8.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
    // ZIP64 額外欄位
    let e = p + 46 + nl;
    const eEnd = e + el;
    while (e + 4 <= eEnd) {
      const id = u16(cd, e), len = u16(cd, e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) { size = u64(cd, q); q += 8; }
        if (comp === 0xffffffff) { comp = u64(cd, q); q += 8; }
        if (off === 0xffffffff) { off = u64(cd, q); q += 8; }
      }
      e += 4 + len;
    }
    entries.push({ name, method, comp, size, off });
    p += 46 + nl + el + cl;
  }
  return entries;
}

async function entryStream(file, en) {
  const lh = await view(file, en.off, en.off + 30);
  if (u32(lh, 0) !== 0x04034b50) throw new Error('ZIP 檔內容損毀');
  const start = en.off + 30 + u16(lh, 26) + u16(lh, 28);
  const raw = file.slice(start, start + en.comp).stream();
  if (en.method === 0) return raw;
  if (en.method !== 8) throw new Error(`不支援的壓縮方式（${en.method}）`);
  if (typeof DecompressionStream === 'undefined') throw new Error('這個瀏覽器不支援解壓縮，請先把 zip 解壓後匯入裡面的 .xml，或改用新版 Chrome / Edge / Safari');
  return raw.pipeThrough(new DecompressionStream('deflate-raw'));
}

export async function parseAppleHealth(file, onProgress) {
  const agg = new Aggregator();
  let read = 0;
  const report = (total) => (n) => { read += n; onProgress?.(Math.min(1, read / total), agg.count); };

  if (/\.xml$/i.test(file.name)) {
    if (/cda/i.test(file.name)) throw new Error(`「${file.name}」是臨床文件格式，請改選同一資料夾裡的主檔案（export.xml／輸出.xml），或直接匯入整個 .zip`);
    await streamLines(file.stream(), agg, report(file.size));
    if (!agg.count) throw new Error('檔案裡沒有可辨識的健康紀錄');
    return agg.finish();
  }

  // ZIP：檔名會隨 iPhone 語言而不同（export.xml、輸出.xml…），所以不看檔名，
  // 挑最大的 .xml，並略過 CDA 臨床文件（*_cda.xml）、心電圖、路線檔與 macOS 的隱藏檔。
  const entries = await listZip(file);
  const cands = entries.filter((e) => isMainXml(e.name)).sort((a, b) => b.size - a.size);
  if (!cands.length) {
    const names = entries.slice(0, 8).map((e) => e.name).join('、');
    throw new Error(`壓縮檔裡找不到健康資料 XML。裡面的檔案：${names || '（空的）'}${entries.length > 8 ? ` 等 ${entries.length} 個` : ''}`);
  }
  const en = cands[0];
  const src = await entryStream(file, en);
  // 進度以「已解壓的位元組 / 原始大小」計算
  await streamLines(src, agg, report(en.size || en.comp));
  if (!agg.count) throw new Error(`「${en.name}」裡沒有可辨識的健康紀錄`);
  return agg.finish();
}

export function isMainXml(name) {
  const base = name.split('/').pop();
  if (!/\.xml$/i.test(base)) return false;
  if (/cda/i.test(base) || base.startsWith('._') || name.startsWith('__MACOSX')) return false;
  if (/(^|\/)(electrocardiograms|workout-routes|clinical-records)\//i.test(name)) return false;
  return true;
}

export function mergeWearable(a, b) {
  if (!a) return b;
  if (!b) return a;
  const days = { ...a.days };
  for (const [d, o] of Object.entries(b.days || {})) days[d] = { ...(days[d] || {}), ...o };
  const keys = Object.keys(days).sort();
  return { ...a, ...b, days, firstDay: keys[0], lastDay: keys[keys.length - 1], profile: { ...(a.profile || {}), ...(b.profile || {}) } };
}
