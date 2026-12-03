import { BodyScene } from './body.js?v=dev';
import { analyze, organScore, parseNumber, normalizeResult, sortedReports, worst } from './analyzer.js?v=dev';
import { TESTS, TEST_BY_ID, EXAMS, EXAM_BY_ID, ORGANS, STATUS, CATEGORIES, appliesToSex, refFor } from './catalog.js?v=dev';
import { emptyData, validateData, mergeData, parseCSV, parseReportText, pdfToText, download, SCHEMA } from './importer.js?v=dev';
import { DicomViewer, escapeHtml as esc } from './dicom.js?v=dev';
import { SAMPLE } from './sample.js?v=dev';
import { parseAppleHealth, mergeWearable } from './applehealth.js?v=dev';
import * as WMOD from './wearable.js?v=dev';
import { initAgent } from './agent/ui.js?v=dev';

const STORE_KEY = 'healthreport.data.v1';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const SYSTEM_ORDER = ['一般', '神經', '感官', '心血管', '呼吸', '內分泌', '消化', '泌尿', '生殖', '血液', '免疫', '骨骼'];

const state = { data: null, isSample: false, reportIdx: null, selected: null, A: null };

// ───────── 儲存 ─────────
function loadStored() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return validateData(JSON.parse(raw));
  } catch (e) { /* 無痕模式或資料損毀時忽略 */ }
  return null;
}
function persist() {
  if (state.isSample) return;
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state.data)); } catch (e) { toast('無法寫入瀏覽器儲存空間，請記得用「匯出」備份。'); }
}

function setData(data, { sample = false, keepIdx = false } = {}) {
  state.data = data;
  state.isSample = sample;
  if (!keepIdx) state.reportIdx = null;
  persist();
  render();
}

// ───────── 3D ─────────
const scene = new BodyScene($('#stage'), {
  onSelect: (id) => selectOrgan(id),
  onHover: (id, e) => showTooltip(id, e),
});

// ───────── 繪製 ─────────
function render() {
  const reports = sortedReports(state.data);
  const idx = state.reportIdx ?? reports.length - 1;
  const A = analyze(state.data, idx < 0 ? null : idx);
  state.A = A;
  if (scene.sex !== A.sex) scene.build(A.sex);
  const statuses = Object.fromEntries(Object.values(A.organs).map((o) => [o.id, o.status]));
  scene.applyStatuses(statuses);
  const pulse = parseNumber(normalizeResult(A.results?.pulse)?.value);
  if (pulse) scene.setPulse(pulse);

  $('#sample-banner').hidden = !state.isSample;
  renderReportPicker(reports, idx);
  renderProfile(A);
  renderScore(A);
  renderOrganList(A);
  renderDetail();
}

function renderReportPicker(reports, idx) {
  const sel = $('#report-select');
  sel.innerHTML = reports.length
    ? reports.map((r, i) => `<option value="${i}" ${i === idx ? 'selected' : ''}>${esc(r.date)}${r.package ? '｜' + esc(r.package) : ''}</option>`).join('')
    : '<option>尚無報告</option>';
  sel.disabled = !reports.length;
}

function renderProfile(A) {
  const p = state.data.profile || {};
  $('#avatar').textContent = A.sex === 'F' ? '♀' : '♂';
  $('#p-name').textContent = p.name || '未命名';
  const age = p.birthYear && A.report?.date ? `${parseInt(A.report.date) - p.birthYear} 歲` : '';
  $('#p-meta').textContent = [A.sex === 'F' ? '女性' : '男性', age, A.report?.hospital].filter(Boolean).join(' · ') || '尚未匯入報告';
}

function renderScore(A) {
  const s = A.score;
  $('#score-num').textContent = s == null ? '--' : s;
  $('#score-bar').style.strokeDashoffset = 314 - (314 * (s || 0)) / 100;
  for (const k of ['normal', 'watch', 'abnormal']) $('#c-' + k).textContent = A.counts[k] || 0;
  const ticks = $('#score-ticks');
  if (!ticks.childElementCount) {
    let h = '';
    for (let i = 0; i < 60; i++) { const a = (i / 60) * Math.PI * 2; const r1 = 57, r2 = i % 5 ? 59 : 60; h += `<line x1="${60 + Math.cos(a) * r1}" y1="${60 + Math.sin(a) * r1}" x2="${60 + Math.cos(a) * r2}" y2="${60 + Math.sin(a) * r2}"/>`; }
    ticks.innerHTML = h;
  }
}

function renderOrganList(A) {
  const groups = {};
  for (const o of Object.values(A.organs)) (groups[o.system] ||= []).push(o);
  const order = Object.keys(groups).sort((a, b) => SYSTEM_ORDER.indexOf(a) - SYSTEM_ORDER.indexOf(b));
  $('#organ-list').innerHTML = order.map((sys) => `
    <div class="sys-group"><div class="sys">${sys}</div>
      ${groups[sys].map((o) => {
        const c = STATUS[o.status].color;
        const sc = o.status === 'unknown' ? 0 : organScore(o);
        return `<button class="organ-row ${state.selected === o.id ? 'active' : ''}" data-organ="${o.id}" data-status="${o.status}" style="--c:${c}">
          <span class="dot"></span><span>${o.name}</span><span class="meter"><i style="width:${sc}%"></i></span></button>`;
      }).join('')}
    </div>`).join('');
  $$('#organ-list .organ-row').forEach((b) => b.addEventListener('click', () => selectOrgan(b.dataset.organ)));
}

function selectOrgan(id) {
  if (id && !state.A.organs[id]) id = null;
  state.selected = id;
  scene.select(id);
  $$('#organ-list .organ-row').forEach((b) => b.classList.toggle('active', b.dataset.organ === id));
  renderDetail();
  if (id && window.matchMedia('(max-width: 900px)').matches) $('#right-panel').scrollIntoView({ behavior: 'smooth' });
}

const fmtVal = (row) => {
  const v = row.value;
  return typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : esc(v);
};

function refText(row) {
  const r = row.ref;
  if (row.test.qual) return row.test.qual.cut != null ? `≥ ${row.test.qual.cut}` : '陰性';
  if (!r) return '';
  if (r.low != null && r.high != null && r.low > 0) return `${r.low} – ${r.high}`;
  if (r.high != null && (r.low == null || r.low <= 0)) return `< ${r.high}`;
  if (r.low != null) return `≥ ${r.low}`;
  return '';
}

function rangeBar(row) {
  const r = row.ref;
  if (!r || row.num == null || row.test.qual || row.test.info) return '<div></div>';
  let lo = r.low ?? 0, hi = r.high ?? lo * 2;
  if (hi <= lo) hi = lo + Math.max(1, Math.abs(lo));
  const span = hi - lo;
  const dmin = lo - span * 0.5, dmax = hi + span * 0.5;
  const pct = (v) => Math.max(2, Math.min(98, ((v - dmin) / (dmax - dmin)) * 100));
  return `<div class="rangebar"><i style="left:${pct(row.num)}%"></i><span style="left:25%">${r.low ?? ''}</span><span style="left:75%">${r.high ?? ''}</span></div>`;
}

function sparkline(trend) {
  if (!trend || trend.length < 2) return '<svg class="spark"></svg>';
  const xs = trend.map((_, i) => (i / (trend.length - 1)) * 86 + 2);
  const vals = trend.map((p) => p.num);
  const mn = Math.min(...vals), mx = Math.max(...vals);
  const ys = vals.map((v) => (mx === mn ? 12 : 21 - ((v - mn) / (mx - mn)) * 18));
  const d = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
  const title = trend.map((p) => `${p.date}: ${p.num}`).join('\n');
  return `<svg class="spark" viewBox="0 0 90 24"><title>${esc(title)}</title><path d="${d}"/>${xs.map((x, i) => `<circle cx="${x}" cy="${ys[i]}" r="${i === xs.length - 1 ? 2.5 : 1.5}"/>`).join('')}</svg>`;
}

function testRow(row) {
  const c = STATUS[row.status].color;
  const note = row.note || row.test.note;
  return `<div class="test-row" style="--c:${c}">
    <div class="nm">${esc(row.test.name)}</div>
    <div class="val">${fmtVal(row)}${row.flag ? ` <b>${esc(row.flag)}</b>` : ''}<small>${esc(row.unit || '')}</small></div>
    <div class="rng">${rangeBar(row)}${sparkline(row.trend)}</div>
    ${note ? `<div class="tnote">${esc(note)}</div>` : ''}
  </div>`;
}

function findingBox(f) {
  const c = STATUS[f.status].color;
  return `<div class="finding" style="--c:${c}">
    <div class="ex">${esc(f.examName)} · <span style="color:${c}">${STATUS[f.status].label}</span></div>
    <div class="sm">${esc(f.summary || '')}</div>
    ${f.detail ? `<div class="dt">${esc(f.detail)}</div>` : ''}
    ${f.recommend ? `<div class="rc">➜ ${esc(f.recommend)}</div>` : ''}
  </div>`;
}

function wearRow(r) {
  const m = r.metric;
  const c = STATUS[r.status].color;
  const delta = r.base != null && r.base !== 0 ? ((r.value - r.base) / r.base) * 100 : null;
  return `<div class="test-row" style="--c:${c}">
    <div class="nm">⌚ ${esc(m.name)}</div>
    <div class="val">${r.value.toLocaleString()}<small>${esc(m.unit)}</small></div>
    <div class="rng"><div class="small muted">${m.ref ? '目標 ' + esc(m.ref) : ''}${delta != null && Math.abs(delta) >= 3 ? `　較前期 ${delta > 0 ? '▲' : '▼'}${Math.abs(Math.round(delta))}%` : ''}</div>${sparkline(r.trend)}</div>
  </div>`;
}

function insightBox(x) {
  const c = STATUS[x.level].color;
  return `<div class="finding insight" style="--c:${c}" data-organ="${x.organs[0] || ''}"><div class="sm">${esc(x.title)}</div><div class="dt">${esc(x.text)}</div></div>`;
}

function renderDetail() {
  const A = state.A;
  const el = $('#detail');
  const WA = A.wearable;
  if (!A.report && !WA) {
    el.innerHTML = `<section class="card"><div class="empty-state"><div class="big">🧬</div>
      <p>還沒有任何報告資料。</p>
      <p class="small">拿到健檢報告後，可以匯入 PDF、填寫範本，或直接手動輸入；也可以先匯入 Apple 健康的資料。</p>
      <div class="row" style="justify-content:center;flex-wrap:wrap">
        <button class="btn primary" data-open="import-modal">匯入資料</button>
        <button class="btn" id="d-edit">手動輸入</button>
        <button class="btn" id="d-sample">看範例</button></div></div></section>`;
    $('#d-edit').onclick = () => openEditor();
    $('#d-sample').onclick = () => loadSample();
    bindOpeners(el);
    return;
  }
  const id = state.selected;
  if (!id) {
    const alerts = [
      ...A.tests.filter((t) => t.status === 'abnormal' || t.status === 'watch').map((t) => ({ s: t.status, name: t.test.name, sub: t.test.organs.map((o) => ORGANS[o]?.name).filter(Boolean).join('、'), v: `${fmtVal(t)} ${t.unit || ''}`, organ: t.test.organs.find((o) => A.organs[o]) })),
      ...A.findings.filter((f) => f.status !== 'normal').map((f) => ({ s: f.status, name: f.summary, sub: f.examName, v: '', organ: f.organs.find((o) => A.organs[o]) })),
      ...(WA?.rows || []).filter((r) => r.status !== 'normal').map((r) => ({ s: r.status, name: '⌚ ' + r.metric.name, sub: '最近 30 天 · Apple 健康', v: `${r.value.toLocaleString()} ${r.metric.unit}`, organ: r.metric.organs.find((o) => A.organs[o]) })),
    ].sort((a, b) => STATUS[b.s].rank - STATUS[a.s].rank);
    const ins = A.insights || [];
    el.innerHTML = `
      <section class="card">
        <h3>總覽 <small>${esc(A.report?.date || '')}</small></h3>
        ${A.report ? `<div class="small muted">${esc(A.report.hospital || '')} ${esc(A.report.package || '')}</div>
        <div class="small muted">共 ${A.tests.length} 項檢驗數值、${A.findings.length} 項影像 / 檢查發現${A.reports.length > 1 ? `，可與 ${A.reports.length - 1} 次過去報告比較` : ''}</div>` : '<div class="small muted">尚未匯入健檢報告</div>'}
        ${WA ? `<div class="small muted">⌚ Apple 健康：${esc(WA.start)} ～ ${esc(WA.end)}，${WA.rows.length} 項日常指標</div>` : ''}
      </section>
      ${ins.length ? `<section class="card"><h3>整合分析 <small><button class="link" data-open="health-modal">看全部 →</button></small></h3>${ins.slice(0, 4).map(insightBox).join('')}</section>` : ''}
      ${A.report?.doctorSummary ? `<section class="card"><h3>醫師總結</h3><div class="summary-box">${esc(A.report.doctorSummary)}</div></section>` : ''}
      <section class="card"><h3>需要留意 <small>${alerts.length} 項</small></h3>
        ${alerts.length ? alerts.map((a, i) => `<div class="alert-item" data-i="${i}" style="--c:${STATUS[a.s].color}"><span class="dot"></span><span class="t">${esc(a.name)}<small>${esc(a.sub)}</small></span><span class="v">${a.v}</span></div>`).join('')
        : '<div class="empty-state">🎉 所有項目都在正常範圍內</div>'}
      </section>`;
    $$('.alert-item', el).forEach((n) => n.addEventListener('click', () => { const a = alerts[+n.dataset.i]; if (a.organ) selectOrgan(a.organ); }));
    $$('.insight', el).forEach((n) => n.addEventListener('click', () => n.dataset.organ && selectOrgan(n.dataset.organ)));
    bindOpeners(el);
    return;
  }
  const o = A.organs[id];
  const c = STATUS[o.status].color;
  const tests = [...o.tests].sort((a, b) => STATUS[b.status].rank - STATUS[a.status].rank);
  const images = (viewer?.series || []).filter((s) => s.organs.includes(id));
  const pending = EXAMS.filter((e) => e.organs.includes(id) && appliesToSex(e, A.sex) && !o.findings.some((f) => f.exam === e.id));
  const ins = (A.insights || []).filter((x) => x.organs.includes(id));
  const wear = o.wearable || [];
  el.innerHTML = `
    <section class="card">
      <div class="detail-head">
        <div><div class="sys">${o.system}系統</div><h2>${o.name}</h2></div>
        <span class="badge" style="--c:${c}">${STATUS[o.status].label}${o.status !== 'unknown' ? ' · ' + organScore(o) : ''}</span>
      </div>
      <div class="row" style="margin-top:10px"><button class="btn" id="d-back">← 回到總覽</button></div>
    </section>
    ${ins.length ? `<section class="card"><h3>整合分析</h3>${ins.map(insightBox).join('')}</section>` : ''}
    ${o.findings.length ? `<section class="card"><h3>影像 / 檢查發現 <small>${o.findings.length}</small></h3>${o.findings.map(findingBox).join('')}</section>` : ''}
    ${tests.length ? `<section class="card"><h3>相關檢驗 <small>${tests.length} 項</small></h3>${tests.map(testRow).join('')}</section>` : ''}
    ${wear.length ? `<section class="card"><h3>日常數據 <small>Apple 健康 · 最近 30 天</small></h3>${wear.map(wearRow).join('')}</section>` : ''}
    ${images.length ? `<section class="card"><h3>已載入的影像</h3>${images.map((s, i) => `<button class="btn img-link" data-s="${i}">◉ ${esc(s.desc)}（${s.slices.length} 張）</button>`).join(' ')}</section>` : ''}
    ${!o.findings.length && !tests.length && !wear.length ? '<section class="card"><div class="empty-state">這次報告沒有此器官的資料</div></section>' : ''}
    ${pending.length && A.report ? `<section class="card"><h3>相關檢查</h3><div class="small muted">${pending.map((e) => e.name).join('、')}：尚未輸入結果</div></section>` : ''}`;
  $('#d-back').onclick = () => selectOrgan(null);
  $$('.img-link', el).forEach((b) => b.addEventListener('click', () => { $('#dicom-modal').showModal(); viewer.open(images[+b.dataset.s]); }));
}

// ───────── 日常數據 / 整合分析 ─────────
const CHART_METRICS = ['steps', 'restingHr', 'hrv', 'sleepH', 'exerciseWeek', 'vo2max', 'spo2', 'weight', 'sbp', 'glucose', 'walkHr', 'resp'];
let chartMetric = 'steps', chartRange = 180;
function renderHealth() {
  const A = state.A;
  const W = state.data.wearable;
  const WA = A.wearable;
  const body = $('#health-body');
  $('#health-meta').textContent = W ? `來源：${W.source}，${W.firstDay} ～ ${W.lastDay}，共 ${Object.keys(W.days).length} 天（匯入於 ${String(W.importedAt).slice(0, 10)}）` : '';
  if (!WA) {
    body.innerHTML = `<div class="empty-state"><div class="big">⌚</div><p>還沒有匯入 Apple 健康的資料。</p>
      <p class="small">iPhone「健康」App → 右上角大頭照 → 輸出所有健康資料 → 把 <code>輸出.zip</code>（英文介面為 <code>export.zip</code>）傳到電腦後匯入。</p>
      <div class="row" style="justify-content:center"><label class="btn primary file-btn">選擇 輸出.zip / export.zip<input type="file" accept=".zip,.xml" class="ah-file"></label>
      <button class="btn" id="ah-demo">產生示範數據</button></div></div>`;
    $('.ah-file', body).onchange = (e) => importAppleHealth(e.target.files[0]);
    $('#ah-demo').onclick = () => { const d = structuredClone(state.data); d.wearable = demoWearable(); setData(d, { sample: state.isSample, keepIdx: true }); renderHealth(); };
    return;
  }
  const avail = CHART_METRICS.filter((id) => WA.byId[id] || Object.values(W.days).some((o) => o[id] != null));
  if (!avail.includes(chartMetric)) chartMetric = avail[0];
  const { WMETRIC_BY_ID, dailySeries, lineChart } = WMOD;
  const m = WMETRIC_BY_ID[chartMetric];
  const from = new Date(new Date(W.lastDay).getTime() - chartRange * 864e5).toISOString().slice(0, 10);
  let series = dailySeries(W, chartMetric, from, W.lastDay);
  if (chartMetric === 'exerciseWeek') series = series.map((p) => ({ ...p, v: p.v })); // 每日運動分鐘
  const markers = A.reports.map((r) => ({ date: r.date, label: '健檢' }));
  const refMap = { steps: { low: 8000 }, restingHr: { low: 50, high: 80 }, sleepH: { low: 7, high: 9 }, spo2: { low: 95, high: 100 }, sbp: { high: 120 }, glucose: { high: 100 }, exerciseWeek: { low: 22 } };
  body.innerHTML = `
    <div class="kpis">${WA.rows.filter((r) => !r.metric.info || ['weight', 'walkHr'].includes(r.metric.id)).map((r) => {
      const c = STATUS[r.status].color;
      const d = r.base ? Math.round(((r.value - r.base) / r.base) * 100) : null;
      return `<button class="kpi ${chartMetric === r.metric.id ? 'on' : ''}" data-m="${r.metric.id}" style="--c:${c}"><span class="k">${esc(r.metric.name)}</span>
        <span class="v">${r.value.toLocaleString()}<small>${esc(r.metric.unit)}</small></span>
        <span class="d">${d != null && Math.abs(d) >= 3 ? `${d > 0 ? '▲' : '▼'} ${Math.abs(d)}% vs 前 90 天` : STATUS[r.status].label}</span></button>`;
    }).join('')}</div>
    <div class="card chart-card">
      <h3>${esc(m.name)}（每日 · 粗線為 7 日平均）<small>${[30, 90, 180, 365, 1095].map((n) => `<button class="link rng ${chartRange === n ? 'on' : ''}" data-r="${n}">${n >= 365 ? n / 365 + ' 年' : n + ' 天'}</button>`).join(' ')}</small></h3>
      ${lineChart(series, { color: STATUS[WA.byId[chartMetric]?.status || 'normal'].color, markers, ref: refMap[chartMetric], unit: chartMetric === 'exerciseWeek' ? '分鐘 / 天' : m.unit })}
    </div>
    <h3 class="sec">整合分析：健檢 × 日常數據</h3>
    ${(A.insights || []).length ? A.insights.map(insightBox).join('') : '<div class="empty-state">目前沒有需要特別提醒的交叉發現</div>'}
    <p class="small muted">判讀標準為一般成人建議值（WHO 每週 150 分鐘運動、每日 7–9 小時睡眠等），只供自我管理參考，不能取代醫師診斷。</p>`;
  $$('.kpi', body).forEach((b) => (b.onclick = () => { chartMetric = b.dataset.m; renderHealth(); }));
  $$('.rng', body).forEach((b) => (b.onclick = () => { chartRange = +b.dataset.r; renderHealth(); }));
  $$('.insight', body).forEach((n) => n.addEventListener('click', () => { if (n.dataset.organ) { $('#health-modal').close(); selectOrgan(n.dataset.organ); } }));
}

async function importAppleHealth(file) {
  if (!file) return;
  const box = $('#ah-progress');
  box.hidden = false;
  if (!$('#import-modal').open) { $$('dialog[open]').forEach((d) => d.close()); $('#import-modal').showModal(); }
  const set = (p, n) => { $('i', box).style.width = (p * 100).toFixed(1) + '%'; $('span', box).textContent = `讀取 Apple 健康資料… ${(p * 100).toFixed(0)}%　已解析 ${n.toLocaleString()} 筆紀錄`; };
  try {
    const W = await parseAppleHealth(file, set);
    const n = Object.keys(W.days).length;
    if (!n) throw new Error('沒有找到可用的健康紀錄');
    let d = state.isSample ? emptyData() : structuredClone(state.data);
    d.wearable = mergeWearable(d.wearable, W);
    if (W.profile?.sex && !d.reports.length) d.profile.sex = W.profile.sex;
    if (W.profile?.birthYear && !d.profile.birthYear) d.profile.birthYear = W.profile.birthYear;
    setData(d, { keepIdx: true });
    $('span', box).textContent = `✓ 完成：${W.records.toLocaleString()} 筆紀錄 → ${n} 天的每日彙總（${W.firstDay} ～ ${W.lastDay}）`;
    $('i', box).style.width = '100%';
    toast('Apple 健康資料已匯入，3D 器官與整合分析已更新');
    setTimeout(() => { $('#import-modal').close(); renderHealth(); $('#health-modal').showModal(); }, 900);
  } catch (e) {
    $('span', box).textContent = '✗ 匯入失敗：' + (e.message || e);
  }
}

function loadSample() {
  const d = structuredClone(SAMPLE);
  d.wearable = demoWearable();
  setData(d, { sample: true });
}

// 示範用的日常數據（虛構）
function demoWearable() {
  const days = {};
  const end = new Date();
  let wt = 77.5;
  for (let i = 400; i >= 0; i--) {
    const d = new Date(end.getTime() - i * 864e5).toISOString().slice(0, 10);
    const wk = new Date(d).getDay() % 6 === 0;
    const r = Math.random;
    wt += (r() - 0.52) * 0.08;
    days[d] = {
      steps: Math.round((wk ? 9000 : 6200) + (r() - 0.5) * 4000 + (i < 60 ? 1200 : 0)), exerciseMin: Math.round(r() < 0.45 ? 25 + r() * 30 : r() * 8),
      restingHr: Math.round(66 + (r() - 0.5) * 6 + (i < 30 ? -2 : 0)), hrv: Math.round(38 + (r() - 0.5) * 14), hrAvg: 78, walkHr: Math.round(102 + (r() - 0.5) * 8),
      sleepH: Math.round((6.4 + (r() - 0.5) * 1.6) * 10) / 10, deepH: Math.round((0.9 + (r() - 0.5) * 0.4) * 10) / 10, spo2: Math.round((96.5 + (r() - 0.5) * 2) * 10) / 10,
      resp: Math.round((14.5 + (r() - 0.5) * 2) * 10) / 10,
    };
    if (i % 3 === 0) days[d].weight = Math.round(wt * 10) / 10;
    if (i % 7 === 0) { days[d].sbp = Math.round(124 + (r() - 0.5) * 12); days[d].dbp = Math.round(80 + (r() - 0.5) * 8); }
    if (i % 14 === 0) days[d].vo2max = Math.round((36.5 + (r() - 0.5) * 2) * 10) / 10;
  }
  const keys = Object.keys(days);
  return { source: 'Apple Health（示範數據）', importedAt: new Date().toISOString(), records: 0, days, firstDay: keys[0], lastDay: keys[keys.length - 1], profile: {} };
}

// 分析摘要（Markdown，可貼給醫師或 AI）
function buildSummary() {
  const A = state.A;
  const p = state.data.profile || {};
  const L = [];
  L.push('# 健康狀況分析摘要', '');
  L.push(`- 性別：${A.sex === 'F' ? '女' : '男'}${p.birthYear ? `；出生年：${p.birthYear}` : ''}`);
  if (A.report) L.push(`- 健檢：${A.report.date} ${A.report.hospital || ''} ${A.report.package || ''}`.trim());
  if (A.wearable) L.push(`- Apple 健康：${A.wearable.start} ～ ${A.wearable.end}（以下「最近 30 天」以 ${A.wearable.end} 為準）`);
  L.push('');
  if (A.report) {
    L.push('## 健檢異常 / 注意項目', '');
    const bad = A.tests.filter((t) => t.status !== 'normal');
    for (const t of bad) L.push(`- ${t.test.name}：${t.value} ${t.unit || ''}（參考 ${refText(t) || '—'}，${STATUS[t.status].label}）${t.trend.length > 1 ? `；歷次 ${t.trend.map((x) => `${x.date} ${x.num}`).join(' → ')}` : ''}`);
    if (!bad.length) L.push('- 無');
    L.push('', '## 影像 / 檢查發現', '');
    for (const f of A.findings) L.push(`- ${f.examName}${f.organ ? `（${ORGANS[f.organ]?.name || f.organ}）` : ''}：${f.summary || ''}〔${STATUS[f.status].label}〕${f.recommend ? `；建議：${f.recommend}` : ''}`);
    if (A.report.doctorSummary) L.push('', '## 醫師總結', '', A.report.doctorSummary);
    L.push('');
  }
  if (A.wearable) {
    L.push('## 日常數據（Apple 健康，最近 30 天）', '');
    for (const r of A.wearable.rows) L.push(`- ${r.metric.name}：${r.value} ${r.metric.unit}${r.base != null ? `（前 90 天 ${r.base}）` : ''}${r.metric.info ? '' : `〔${STATUS[r.status].label}〕`}`);
    L.push('');
  }
  if (A.insights?.length) {
    L.push('## 整合分析', '');
    for (const x of A.insights) L.push(`- 【${STATUS[x.level].label}】${x.title}：${x.text}`);
    L.push('');
  }
  L.push('---', '請根據以上資料，幫我分析目前的健康狀況、優先要處理的問題，以及下次回診可以問醫師的問題。', '', '*本摘要由 HEALTH//SCAN 自動產生，判讀標準為一般成人參考值，不能取代醫師診斷。*');
  return L.join('\n');
}

// ───────── Tooltip / Toast ─────────
function showTooltip(id, e) {
  const tip = $('#tooltip');
  if (!id || !state.A?.organs[id] || !e) { tip.hidden = true; return; }
  const o = state.A.organs[id];
  const st = STATUS[o.status];
  tip.style.setProperty('--c', st.color);
  tip.innerHTML = `${o.name}　<b>${st.label}</b>${o.tests.length + o.findings.length ? `<br><span class="muted small">${o.tests.length} 項檢驗 · ${o.findings.length} 項發現</span>` : ''}`;
  tip.style.left = e.clientX + 16 + 'px';
  tip.style.top = e.clientY + 12 + 'px';
  tip.hidden = false;
}
let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.innerHTML = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

// ───────── 全部數值 ─────────
function renderTable() {
  const A = state.A;
  const q = $('#tbl-search').value.trim().toLowerCase();
  const onlyAbn = $('[data-filter="abn"]').classList.contains('on');
  const prev = A.reports.length > 1 && A.reportIndex > 0 ? A.reports[A.reportIndex - 1] : null;
  let html = `<table class="data"><thead><tr><th>項目</th><th>數值</th><th>單位</th><th>參考值</th><th>狀態</th>${prev ? `<th>上次（${esc(prev.date)}）</th>` : ''}<th>趨勢</th></tr></thead><tbody>`;
  for (const cat of CATEGORIES) {
    const rows = A.tests.filter((t) => t.test.cat === cat && (!onlyAbn || t.status !== 'normal') && (!q || (t.test.name + t.test.aliases.join(' ')).toLowerCase().includes(q)));
    if (!rows.length) continue;
    html += `<tr class="cat"><td colspan="7">${cat}</td></tr>`;
    for (const r of rows) {
      const c = STATUS[r.status].color;
      const pv = prev ? normalizeResult(prev.results?.[r.test.id])?.value : null;
      html += `<tr style="--c:${c}"><td>${esc(r.test.name)}</td><td class="v">${fmtVal(r)} ${r.flag ? esc(r.flag) : ''}</td><td class="muted">${esc(r.unit || '')}</td><td class="muted">${refText(r)}</td>
        <td style="color:${c}">${STATUS[r.status].label}</td>${prev ? `<td class="muted">${pv != null ? esc(pv) : '—'}</td>` : ''}<td>${sparkline(r.trend)}</td></tr>`;
    }
  }
  const fs = A.findings.filter((f) => (!onlyAbn || f.status !== 'normal') && (!q || (f.examName + f.summary).toLowerCase().includes(q)));
  if (fs.length) {
    html += '<tr class="cat"><td colspan="7">影像 / 檢查發現</td></tr>';
    for (const f of fs) html += `<tr style="--c:${STATUS[f.status].color}"><td>${esc(f.examName)}</td><td colspan="3">${esc(f.summary || '')}</td><td style="color:var(--c)">${STATUS[f.status].label}</td>${prev ? '<td></td>' : ''}<td></td></tr>`;
  }
  html += '</tbody></table>';
  $('#tbl').innerHTML = A.report ? html : '<div class="empty-state">尚無資料</div>';
}

// ───────── 編輯器 ─────────
let edParsed = null;
function openEditor({ parsed = null, date = null, note = '' } = {}) {
  const reports = sortedReports(state.data);
  const base = date ? reports.find((r) => r.date === date) : state.A.report;
  const rep = structuredClone(base || { date: date || new Date().toISOString().slice(0, 10), results: {}, findings: [] });
  if (date) rep.date = date;
  edParsed = parsed;
  const p = state.data.profile || {};
  $('#ed-name').value = state.isSample ? '' : p.name || '';
  $('#ed-sex').value = parsed?.sex || p.sex || 'M';
  $('#ed-birth').value = state.isSample ? '' : p.birthYear || '';
  $('#ed-date').value = /^\d{4}-\d{2}-\d{2}$/.test(rep.date) ? rep.date : '';
  $('#ed-hospital').value = rep.hospital || '';
  $('#ed-package').value = rep.package || '';
  $('#editor-note').hidden = !note;
  $('#editor-note').innerHTML = note;
  $('#editor-modal')._rep = rep;
  buildEditor(rep);
  $('#editor-modal').showModal();
}

function buildEditor(rep) {
  const sex = $('#ed-sex').value;
  const tabs = [...CATEGORIES.map((c) => ({ id: c, label: c })), { id: '__find', label: '影像 / 檢查發現' }, { id: '__sum', label: '醫師總結' }];
  const panes = $('#ed-panes');
  panes.innerHTML = '';
  for (const tab of tabs) {
    const pane = document.createElement('div');
    pane.dataset.tab = tab.id;
    pane.hidden = true;
    if (tab.id === '__find') pane.appendChild(buildFindingsEditor(rep, sex));
    else if (tab.id === '__sum') pane.innerHTML = `<div class="ed-sum"><textarea id="ed-summary" placeholder="醫師總結 / 建議（可直接貼上）">${esc(rep.doctorSummary || '')}</textarea></div>`;
    else {
      const grid = document.createElement('div');
      grid.className = 'ed-grid';
      for (const t of TESTS.filter((x) => x.cat === tab.id && appliesToSex(x, sex))) {
        const cur = normalizeResult(rep.results?.[t.id]);
        const pv = edParsed?.found?.[t.id];
        const v = pv ? pv.value : cur?.value ?? '';
        const flag = pv ? pv.flag || '' : cur?.flag || '';
        const f = document.createElement('div');
        f.className = 'ed-field' + (pv ? ' parsed' : v !== '' ? ' filled' : '');
        f.title = pv ? `擷取自：${pv.source}` : t.aliases.join(' / ');
        const ref = refFor(t, sex);
        f.innerHTML = `<div class="lbl">${esc(t.name)}<small>${esc(t.unit || '')}${ref ? ` · ${ref.low ?? ''}–${ref.high ?? ''}` : ''}</small></div>
          <input data-id="${t.id}" value="${esc(v)}" ${t.qual || t.info ? 'list="qual-list"' : 'inputmode="decimal"'} placeholder="—">
          <select data-flag="${t.id}"><option value=""></option><option ${flag === 'H' ? 'selected' : ''}>H</option><option ${flag === 'L' ? 'selected' : ''}>L</option></select>`;
        grid.appendChild(f);
      }
      pane.appendChild(grid);
    }
    panes.appendChild(pane);
  }
  if (!$('#qual-list')) document.body.insertAdjacentHTML('beforeend', '<datalist id="qual-list"><option>陰性</option><option>陽性</option><option>弱陽性</option></datalist>');
  const tabBar = $('#ed-tabs');
  tabBar.innerHTML = tabs.map((t) => {
    const n = t.id.startsWith('__') ? '' : $$(`[data-tab="${CSS.escape(t.id)}"] input[data-id]`, panes).filter((i) => i.value !== '').length;
    return `<button data-t="${esc(t.id)}">${t.label}${n !== '' ? `<span class="n">${n}</span>` : ''}</button>`;
  }).join('');
  const show = (id) => { $$('[data-tab]', panes).forEach((p) => (p.hidden = p.dataset.tab !== id)); $$('button', tabBar).forEach((b) => b.classList.toggle('on', b.dataset.t === id)); };
  $$('button', tabBar).forEach((b) => (b.onclick = () => show(b.dataset.t)));
  show(CATEGORIES[0]);
  updateEdStat();
  panes.oninput = updateEdStat;
}

function updateEdStat() {
  const n = $$('#ed-panes input[data-id]').filter((i) => i.value.trim() !== '').length;
  $('#ed-stat').textContent = `已填 ${n} 項數值${edParsed ? `（PDF / 文字擷取 ${Object.keys(edParsed.found).length} 項，藍框標示）` : ''}`;
}

function buildFindingsEditor(rep, sex) {
  const wrap = document.createElement('div');
  wrap.innerHTML = '<p class="muted small">每個檢查可以有多筆發現；選擇對應器官、狀態，填入報告上的描述。沒做的檢查留空即可。</p>';
  for (const ex of EXAMS.filter((e) => appliesToSex(e, sex))) {
    const row = document.createElement('div');
    row.className = 'ed-find';
    row.dataset.exam = ex.id;
    row.innerHTML = `<div><b>${esc(ex.name)}</b><div class="muted small">${ex.organs.filter((o) => !ORGANS[o]?.sex || ORGANS[o].sex === sex).map((o) => ORGANS[o].name).join('、')}</div></div>
      <button class="btn" type="button">＋ 新增發現</button><div class="multi"></div>`;
    const multi = $('.multi', row);
    const addSub = (f = {}) => {
      const sub = document.createElement('div');
      sub.className = 'sub';
      sub._orig = f;
      const organs = ex.organs.filter((o) => !ORGANS[o]?.sex || ORGANS[o].sex === sex);
      sub.innerHTML = `<select class="f-organ">${organs.length > 1 ? '<option value="">（整個檢查）</option>' : ''}${organs.map((o) => `<option value="${o}" ${f.organ === o ? 'selected' : ''}>${ORGANS[o].name}</option>`).join('')}</select>
        <select class="f-status">${['normal', 'watch', 'abnormal'].map((s) => `<option value="${s}" ${f.status === s ? 'selected' : ''}>${STATUS[s].label}</option>`).join('')}</select>
        <input class="f-sum" value="${esc(f.summary || '')}" placeholder="報告描述，例如：輕度脂肪肝">
        <button class="x" type="button" title="刪除">✕</button>`;
      $('.x', sub).onclick = () => sub.remove();
      multi.appendChild(sub);
    };
    $('button.btn', row).onclick = () => addSub();
    for (const f of (rep.findings || []).filter((x) => x.exam === ex.id)) addSub(f);
    wrap.appendChild(row);
  }
  const others = (rep.findings || []).filter((f) => !EXAM_BY_ID[f.exam]);
  if (others.length) wrap._others = others;
  return wrap;
}

function saveEditor() {
  const modal = $('#editor-modal');
  const rep = modal._rep;
  const date = $('#ed-date').value || rep.date || new Date().toISOString().slice(0, 10);
  const sex = $('#ed-sex').value;
  const results = {};
  for (const inp of $$('#ed-panes input[data-id]')) {
    const v = inp.value.trim();
    if (v === '') continue;
    const id = inp.dataset.id;
    const flag = $(`#ed-panes select[data-flag="${id}"]`).value;
    const old = rep.results?.[id];
    const num = parseNumber(v);
    const value = num != null && /^-?\d+(\.\d+)?$/.test(v) ? num : v;
    if (old && typeof old === 'object' && String(old.value) === String(value)) results[id] = { ...old, flag: flag || undefined };
    else results[id] = flag ? { value, flag } : value;
  }
  const findings = [];
  for (const row of $$('#ed-panes .ed-find')) {
    for (const sub of $$('.sub', row)) {
      const summary = $('.f-sum', sub).value.trim();
      const status = $('.f-status', sub).value;
      const organ = $('.f-organ', sub).value || undefined;
      if (!summary && status === 'normal' && !sub._orig.summary) continue;
      findings.push({ ...sub._orig, exam: row.dataset.exam, organ, status, summary });
    }
  }
  const othersWrap = $$('#ed-panes [data-tab="__find"] > div')[0];
  if (othersWrap?._others) findings.push(...othersWrap._others);
  const newRep = { ...rep, date, hospital: $('#ed-hospital').value.trim(), package: $('#ed-package').value.trim(), results, findings, doctorSummary: $('#ed-summary').value.trim() };

  let data = state.isSample ? emptyData() : structuredClone(state.data);
  data.profile = { ...data.profile, name: $('#ed-name').value.trim(), sex, birthYear: parseInt($('#ed-birth').value) || null };
  const origDate = rep.date;
  data.reports = data.reports.filter((r) => r.date !== origDate && r.date !== date);
  data.reports.push(newRep);
  const idx = sortedReports(data).findIndex((r) => r === newRep);
  modal.close();
  state.reportIdx = idx;
  setData(data, { keepIdx: true });
  toast(`已儲存 ${date} 的報告：${Object.keys(results).length} 項數值、${findings.length} 項發現`);
}

// ───────── 匯入 ─────────
async function handleFiles(files) {
  const log = $('#import-log');
  log.innerHTML = '';
  const line = (cls, t) => (log.innerHTML += `<div class="${cls}">${t}</div>`);
  let textAll = '';
  for (const f of files) {
    try {
      if (/\.(zip|xml)$/i.test(f.name)) {
        await importAppleHealth(f);
        continue;
      }
      if (/\.json$/i.test(f.name) || f.type === 'application/json') {
        const d = validateData(JSON.parse(await f.text()));
        setData(mergeData(state.isSample ? emptyData() : state.data, d));
        line('ok', `✓ ${esc(f.name)}：匯入 ${d.reports.length} 份報告`);
      } else if (/\.csv$/i.test(f.name)) {
        const { data, unknown } = parseCSV(await f.text());
        setData(mergeData(state.isSample ? emptyData() : state.data, data));
        line('ok', `✓ ${esc(f.name)}：${data.reports.reduce((n, r) => n + Object.keys(r.results).length, 0)} 項數值`);
        if (unknown.length) line('err', `　無法辨識的項目：${esc(unknown.slice(0, 12).join('、'))}${unknown.length > 12 ? '…' : ''}`);
      } else if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
        line('', `… 讀取 ${esc(f.name)}`);
        const t = await pdfToText(f);
        if (t.replace(/\s/g, '').length < 30) line('err', `✗ ${esc(f.name)} 幾乎沒有文字，可能是掃描影像 PDF，請改用手動輸入。`);
        textAll += '\n' + t;
      } else {
        textAll += '\n' + (await f.text());
      }
    } catch (e) {
      line('err', `✗ ${esc(f.name)}：${esc(e.message || e)}`);
    }
  }
  if (textAll.trim()) parseTextAndReview(textAll);
}

function parseTextAndReview(text) {
  const parsed = parseReportText(text);
  const n = Object.keys(parsed.found).length;
  if (!n) { toast('沒有在文字中找到可辨識的檢驗項目'); return; }
  $('#import-modal').close();
  openEditor({ parsed, date: parsed.date, note: `從文字中擷取到 <b>${n}</b> 項數值${parsed.date ? `，報告日期判斷為 <b>${parsed.date}</b>` : ''}。藍框是自動擷取的欄位，<b>請逐項對照原始報告確認</b>後再儲存。影像與內視鏡發現請在「影像 / 檢查發現」分頁補上。` });
}

// ───────── 範本 ─────────
function templateJSON() {
  const results = {};
  for (const t of TESTS) results[t.id] = null;
  return {
    schema: SCHEMA,
    _說明: '把 null 換成報告上的數值；定性項目填「陰性 / 陽性」。若要使用醫院的參考值可寫成 {"value": 5.9, "ref": {"low": 4, "high": 5.6}, "flag": "H"}。findings 的 status 可填 normal / watch / abnormal。',
    profile: { name: '', sex: 'M', birthYear: null },
    reports: [{
      date: '2027-02-01', hospital: '台大醫院新竹臺大分院', package: '至尊套餐', results,
      findings: EXAMS.map((e) => ({ exam: e.id, organ: null, status: 'normal', summary: '', _檢查: e.name })),
      doctorSummary: '',
    }],
  };
}
function templateCSV() {
  const rows = [['date', 'id', 'name', 'value', 'unit', 'ref_low', 'ref_high', 'flag']];
  for (const t of TESTS) rows.push(['2027-02-01', t.id, t.name, '', t.unit, '', '', '']);
  return '﻿' + rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
}

// ───────── DICOM ─────────
const viewer = new DicomViewer($('#dicom-modal'), {
  onProject: (canvas, opts) => {
    scene.setSlice(canvas, opts || {});
    if (canvas && opts?.organs?.[0] && !$('#dicom-modal').open) selectOrgan(opts.organs[0]);
  },
});
async function loadDicom(files) {
  const prog = $('#dcm-progress');
  try {
    const r = await viewer.loadFiles(files, (i, n) => (prog.textContent = `解析中… ${i} / ${n}`));
    prog.textContent = `完成：${r.series} 個序列、${r.ok} 張影像${r.bad ? `（略過 ${r.bad} 個非影像檔）` : ''}`;
    renderDetail();
  } catch (e) {
    prog.textContent = '載入失敗：' + (e.message || e);
  }
}

// ───────── 事件 ─────────
function bindOpeners(root = document) {
  $$('[data-open]', root).forEach((b) => {
    b.onclick = () => {
      $$('dialog[open]').forEach((d) => d.close());
      const m = document.getElementById(b.dataset.open);
      if (b.dataset.open === 'editor-modal') return openEditor();
      if (b.dataset.open === 'table-modal') renderTable();
      if (b.dataset.open === 'health-modal') renderHealth();
      m.showModal();
    };
  });
}
bindOpeners();

$('#report-select').onchange = (e) => { state.reportIdx = +e.target.value; render(); };
$('#btn-export').onclick = () => {
  if (state.isSample) toast('目前是範例資料，匯出的是範例檔。');
  download(`health-report-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(state.data, null, 2));
};
$('#btn-clear-sample').onclick = () => { setData(emptyData()); openEditor(); };
$('#btn-wipe').onclick = () => {
  if (!confirm('確定要清除這個瀏覽器裡儲存的所有健檢資料？（建議先匯出備份）')) return;
  try { localStorage.removeItem(STORE_KEY); } catch (e) { /* ignore */ }
  $('#help-modal').close();
  setData(emptyData());
};
$('#ed-cancel').onclick = () => $('#editor-modal').close();
$('#ed-save').onclick = saveEditor;
$('#ed-sex').onchange = () => {
  const m = $('#editor-modal');
  // 保留目前輸入的值再重建
  for (const inp of $$('#ed-panes input[data-id]')) { if (inp.value.trim()) m._rep.results[inp.dataset.id] = inp.value.trim(); else delete m._rep.results[inp.dataset.id]; }
  buildEditor(m._rep);
};

const drop = $('#drop');
$('#file-input').onchange = (e) => { handleFiles([...e.target.files]); e.target.value = ''; };
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => handleFiles([...e.dataTransfer.files]));
$('#btn-parse-text').onclick = () => parseTextAndReview($('#paste-text').value);
$('#btn-tpl-json').onclick = () => download('health-report-template.json', JSON.stringify(templateJSON(), null, 2));
$('#btn-tpl-csv').onclick = () => download('health-report-template.csv', templateCSV(), 'text/csv');
$('#btn-load-sample').onclick = () => { $('#import-modal').close(); loadSample(); };

$('#dcm-dir').onchange = (e) => loadDicom(e.target.files);
$('#dcm-files').onchange = (e) => loadDicom(e.target.files);

$('#tbl-search').oninput = renderTable;
$$('[data-filter]').forEach((b) => (b.onclick = () => { $$('[data-filter]').forEach((x) => x.classList.toggle('on', x === b)); renderTable(); }));

$$('[data-layer]').forEach((b) => (b.onclick = () => { b.classList.toggle('on'); scene.setLayer(b.dataset.layer, b.classList.contains('on')); }));
$('#tog-all-labels').onclick = (e) => { e.target.classList.toggle('on'); scene.setShowAllLabels(e.target.classList.contains('on')); };
$$('[data-view]').forEach((b) => (b.onclick = () => scene.setView(b.dataset.view)));
$('#btn-reset-view').onclick = () => selectOrgan(null);
$('#btn-rotate').onclick = (e) => { scene.autoRotate = !scene.autoRotate; scene.autoRotatePaused = false; e.target.classList.toggle('on', scene.autoRotate); };
$('#btn-shot').onclick = () => {
  const a = document.createElement('a');
  a.href = scene.screenshot();
  a.download = `health-scan-${Date.now()}.png`;
  a.click();
};
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('dialog[open]') && state.selected) selectOrgan(null);
});

// ───────── 啟動 ─────────
const stored = loadStored();
if (stored && stored.reports.length) setData(stored);
else loadSample();
requestAnimationFrame(() => setTimeout(() => $('#loading').classList.add('done'), 300));

// 方便除錯
$('#btn-ah-import').onclick = () => { $('#health-modal').close(); $('#import-modal').showModal(); };
$('#btn-summary').onclick = async () => {
  const md = buildSummary();
  try { await navigator.clipboard.writeText(md); toast('分析摘要已複製到剪貼簿，也同時下載成 .md 檔'); } catch (e) { toast('已下載分析摘要 .md 檔'); }
  download(`health-summary-${new Date().toISOString().slice(0, 10)}.md`, md, 'text/markdown');
};

// ───────── AI 健康助理 ─────────
const agent = initAgent({
  getState: () => state,
  selectOrgan: (id) => { $$('dialog[open]').forEach((d) => d.close()); selectOrgan(id); },
  showChart: (metric, days) => {
    const W = state.data.wearable;
    const has = (o) => (metric === 'exerciseWeek' ? (o.exerciseMin ?? o.workoutMin) : o[metric]) != null;
    if (!W?.days || !Object.values(W.days).some(has)) return false;
    chartMetric = metric;
    chartRange = days;
    $$('dialog[open]').forEach((d) => d.close());
    renderHealth();
    $('#health-modal').showModal();
    return true;
  },
  toast,
});

window.__health = { state, scene, viewer, worst, agent };
