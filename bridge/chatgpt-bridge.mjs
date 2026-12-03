#!/usr/bin/env node
// HEALTH//SCAN ChatGPT 橋接器
// 用你的 ChatGPT Plus / Pro 訂閱讓 AI 健康助理思考與即時語音，不需要 API 金鑰。
// 做法與 pcpcchen-coder/AIOS（Nous）相同：用 Codex 介面登入（OAuth＋PKCE，127.0.0.1:1455 回呼），
// 推論走 chatgpt.com/backend-api/codex/responses，即時語音走 codex/realtime/calls（gpt-live-1-codex）＋ sideband。
//
// 用法：在 repo 資料夾執行
//   node bridge/chatgpt-bridge.mjs
// 然後打開 http://127.0.0.1:1455/ ，在 AI 助理的 ⚙ 設定按「登入 ChatGPT」。
//
// token 只存在你電腦的 ~/.healthscan/codex.json（權限 0600），不進瀏覽器、不寫 log。
// 不需要安裝任何套件（Node.js 22 以上；即時語音的 sideband 用內建 WebSocket）。

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';

const PORT = Number(process.env.PORT || 1455);
const HOST = '127.0.0.1';
const SELF = `http://${HOST}:${PORT}`;
const REDIRECT = `${SELF}/auth/callback`;
// 以下網址可用環境變數覆寫（只給測試用）
const ISSUER = (process.env.OPENAI_AUTH_BASE || 'https://auth.openai.com').replace(/\/+$/, '');
const CODEX = (process.env.CODEX_BASE || 'https://chatgpt.com/backend-api/codex').replace(/\/+$/, '');
const LIVE_CALL = process.env.LIVE_CALL_URL || `${CODEX}/realtime/calls?intent=quicksilver&architecture=avas`;
const SIDEBAND = (process.env.LIVE_SIDEBAND_BASE || 'wss://api.openai.com/v1/live').replace(/\/+$/, '');
// Codex 的公開 client（AIOS codex-auth.ts 同一個）；redirect 白名單只有 127.0.0.1:1455 與 :1457
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const SCOPE = 'openid profile email offline_access';
const ORIGINATOR = 'healthscan'; // 不假裝是 Codex CLI
const CLIENT_VERSION = process.env.CODEX_CLIENT_VERSION || '0.162.1'; // 查模型清單用（同 AIOS 預設）
const UA = `healthscan/1.0 (${process.platform}; node ${process.versions.node})`;
const ALLOWED_ORIGINS = new Set([SELF, `http://localhost:${PORT}`, 'https://pcpcchen-coder.github.io', ...(process.env.ALLOWED_ORIGINS || '').split(',').filter(Boolean)]);
const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HAS_SITE = fs.existsSync(path.join(SITE_ROOT, 'index.html'));
const PUBLIC_SITE = 'https://pcpcchen-coder.github.io/HealthReport/';
const DIR = process.env.HEALTHSCAN_DIR || path.join(os.homedir(), '.healthscan');
const CRED = path.join(DIR, 'codex.json');

// ───── 憑證 ─────
function loadCred() {
  try {
    const c = JSON.parse(fs.readFileSync(CRED, 'utf8'));
    return c && typeof c.refreshToken === 'string' && typeof c.accountId === 'string' ? c : null;
  } catch { return null; }
}
function saveCred(c) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const tmp = `${CRED}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CRED);
  try { fs.chmodSync(CRED, 0o600); } catch { /* Windows */ }
}
let cred = loadCred();
let lastError = null;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
function jwt(t) {
  try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
}
// 帳號 ID／方案／email 取自 token 的 claims（不驗簽，只用來決定標頭與顯示；同 AIOS accountFromTokens）
function accountFrom(access, idToken) {
  const a = jwt(access), i = jwt(idToken);
  const auth = (c) => c?.['https://api.openai.com/auth'] || null;
  const pick = (k) => [auth(a)?.[k], auth(i)?.[k]].find((v) => typeof v === 'string' && v) || null;
  const email = [a?.['https://api.openai.com/profile']?.email, i?.email, a?.email].find((v) => typeof v === 'string' && v) || null;
  return { accountId: pick('chatgpt_account_id'), plan: pick('chatgpt_plan_type'), email };
}

async function tokenRequest(form) {
  const res = await fetch(`${ISSUER}/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(form),
  });
  const j = await res.json().catch(() => ({}));
  if (res.ok) return { ok: true, j };
  const code = typeof j.error === 'string' ? j.error : j.error?.code || null;
  return { ok: false, code, error: `HTTP ${res.status}${code ? ` ${code}` : ''}${j.error_description ? `：${String(j.error_description).slice(0, 120)}` : ''}` };
}

let refreshing = null;
async function refresh() {
  refreshing ||= (async () => {
    const r = await tokenRequest({ grant_type: 'refresh_token', refresh_token: cred.refreshToken, client_id: CLIENT_ID });
    if (!r.ok) {
      log(`更新登入失敗：${r.error}`);
      if (/invalid_grant|refresh_token|token_expired/.test(r.code || '')) { cred = null; fs.rmSync(CRED, { force: true }); lastError = 'ChatGPT 登入已失效，請重新登入。'; }
      return false;
    }
    const t = r.j;
    const acc = accountFrom(t.access_token, t.id_token || cred.idToken);
    // refresh token 會輪替：先寫檔
    cred = { ...cred, accessToken: t.access_token, refreshToken: t.refresh_token || cred.refreshToken, idToken: t.id_token || cred.idToken,
      expiresAt: Date.now() + (t.expires_in || 3600) * 1000, accountId: acc.accountId || cred.accountId, plan: acc.plan || cred.plan, email: acc.email || cred.email };
    saveCred(cred);
    return true;
  })().finally(() => { refreshing = null; });
  return refreshing;
}
async function fresh() {
  if (!cred) return null;
  if (cred.expiresAt - Date.now() < 5 * 60000 && !(await refresh())) return null;
  return cred;
}
const authHeaders = (c) => ({ Authorization: `Bearer ${c.accessToken}`, 'chatgpt-account-id': c.accountId, originator: ORIGINATOR, 'User-Agent': UA });

// 帶憑證送上游；401 時更新一次再試（同 AIOS withAuth）
async function upstream(url, init) {
  let c = await fresh();
  if (!c) return null;
  let res = await fetch(url, { ...init, headers: { ...init.headers, ...authHeaders(c) } });
  if (res.status === 401 && (await refresh())) {
    await res.text().catch(() => '');
    res = await fetch(url, { ...init, headers: { ...init.headers, ...authHeaders(cred) } });
  }
  return res;
}

// ───── OAuth（PKCE、本機回呼） ─────
const pending = new Map(); // state → { verifier, t }
function loginUrl() {
  const verifier = b64url(crypto.randomBytes(32));
  const state = b64url(crypto.randomBytes(24));
  for (const [k, v] of pending) if (Date.now() - v.t > 10 * 60000) pending.delete(k);
  pending.set(state, { verifier, t: Date.now() });
  const q = new URLSearchParams({
    response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, scope: SCOPE,
    code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', state,
    id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true', originator: ORIGINATOR,
  });
  return `${ISSUER}/oauth/authorize?${q}`;
}

async function callback(u) {
  const p = pending.get(u.searchParams.get('state'));
  if (!p) throw new Error('登入請求已失效（state 不符），請重新登入。');
  pending.delete(u.searchParams.get('state'));
  const err = u.searchParams.get('error');
  if (err) throw new Error(err === 'access_denied' ? '你取消了授權。' : `ChatGPT 登入未完成：${u.searchParams.get('error_description') || err}`);
  const code = u.searchParams.get('code');
  if (!code) throw new Error('回呼缺少授權碼。');
  const r = await tokenRequest({ grant_type: 'authorization_code', client_id: CLIENT_ID, code, code_verifier: p.verifier, redirect_uri: REDIRECT });
  if (!r.ok) throw new Error(`換取 token 失敗：${r.error}`);
  const t = r.j;
  if (typeof t.access_token !== 'string' || typeof t.refresh_token !== 'string') throw new Error('token 回應缺少 access_token 或 refresh_token。');
  const acc = accountFrom(t.access_token, t.id_token);
  if (!acc.accountId) throw new Error('這個登入沒有 ChatGPT 帳號 ID（可能不是 ChatGPT 方案帳號），不能使用訂閱額度。');
  cred = { version: 1, accessToken: t.access_token, refreshToken: t.refresh_token, idToken: t.id_token || null,
    expiresAt: Date.now() + (t.expires_in || 3600) * 1000, ...acc, obtainedAt: Date.now() };
  saveCred(cred);
  lastError = null;
  log(`已登入 ChatGPT${acc.plan ? `（${acc.plan} 方案）` : ''}`);
}

async function logout() {
  const old = cred;
  cred = null;
  fs.rmSync(CRED, { force: true });
  for (const call of calls.values()) call.close();
  if (!old) return;
  try {
    await fetch(`${ISSUER}/oauth/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: old.refreshToken, token_type_hint: 'refresh_token', client_id: CLIENT_ID }) });
  } catch { /* 撤銷失敗也照樣清除本機憑證 */ }
}

// ───── HTTP 小工具 ─────
function cors(req, res) {
  const o = req.headers.origin;
  if (o && ALLOWED_ORIGINS.has(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const fail = (res, code, errCode, message) => json(res, code, { error: { code: errCode, message } });
function page(res, code, title, body) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
  <body style="font-family:system-ui,'PingFang TC','Microsoft JhengHei',sans-serif;background:#02060d;color:#d8f3ff;display:grid;place-items:center;min-height:90vh;margin:0">
  <div style="max-width:460px;padding:28px;border:1px solid #2fb8ff66;border-radius:16px;background:#071628;text-align:center">${body}</div>`);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.csv': 'text/csv; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.ico': 'image/x-icon' };
function serveStatic(u, res) {
  if (!HAS_SITE) { res.writeHead(302, { Location: PUBLIC_SITE }); return res.end(); }
  let p = decodeURIComponent(u.pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.resolve(SITE_ROOT, '.' + p);
  const rel = path.relative(SITE_ROOT, f);
  if (rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).some((s) => s.startsWith('.') && s !== '.')) return json(res, 404, { error: 'not found' });
  fs.readFile(f, (err, buf) => {
    if (err) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}
async function readJson(req, max = 2_000_000) {
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw new Error('請求太大'); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
const redact = (s) => String(s || '').replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[redacted]').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 300);
// 上游錯誤 → 統一格式；額度用完時附重置時間
async function relayError(res, up, stage) {
  const raw = await up.text().catch(() => '');
  let e = {};
  try { const j = JSON.parse(raw); e = (typeof j.error === 'object' && j.error) || { message: j.error || j.detail }; } catch { e = { message: raw.slice(0, 200) }; }
  let code = e.code || e.type || '';
  if (up.status === 429 || /usage_limit_reached|usage_not_included|rate_limit_exceeded/.test(code)) {
    const mins = typeof e.resets_at === 'number' ? Math.max(0, Math.round((e.resets_at * 1000 - Date.now()) / 60000)) : null;
    code = code || 'usage_limit_reached';
    e.message = `ChatGPT 方案額度已用完${mins != null ? `，約 ${mins} 分鐘後重置` : ''}`;
  }
  log(`${stage}失敗：HTTP ${up.status} ${code} ${redact(e.message)}`);
  return fail(res, up.status, code, redact(e.message) || `HTTP ${up.status}`);
}

// ───── 推論：Codex Responses ─────
let modelCache = null;
async function models(res) {
  const up = await upstream(`${CODEX}/models?client_version=${encodeURIComponent(CLIENT_VERSION)}`, { method: 'GET', headers: { Accept: 'application/json' } });
  if (!up) return fail(res, 401, 'not_signed_in', '尚未登入 ChatGPT，請在 AI 助理設定中按「登入 ChatGPT」。');
  if (!up.ok) return relayError(res, up, '取得模型清單');
  const j = await up.json().catch(() => ({}));
  const all = (j.models || j.data || []).map((m) => ({ id: m.slug || m.id, visibility: m.visibility, priority: m.priority, name: m.display_name || m.title }))
    .filter((m) => typeof m.id === 'string' && m.id);
  const listed = all.filter((m) => m.visibility == null || m.visibility === 'list')
    .sort((a, b) => (typeof a.priority === 'number' ? a.priority : 1e9) - (typeof b.priority === 'number' ? b.priority : 1e9));
  modelCache = listed[0]?.id || null;
  log(`模型清單：${listed.length} 個${listed.length ? `（${listed.slice(0, 6).map((m) => m.id).join('、')}）` : ''}`);
  return json(res, 200, { object: 'list', data: listed });
}

const RESPONSE_FIELDS = ['model', 'instructions', 'input', 'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning', 'text', 'include'];
async function responses(req, res) {
  let j;
  try { j = await readJson(req); } catch { return fail(res, 400, 'bad_request', '請求不是合法 JSON'); }
  const body = Object.fromEntries(RESPONSE_FIELDS.filter((k) => j[k] !== undefined).map((k) => [k, j[k]]));
  // Codex 後端的規定：store:false、stream:true、一定要有 instructions；工具用扁平的 function
  Object.assign(body, { store: false, stream: true, instructions: body.instructions || 'You are a helpful assistant.' });
  body.include ||= ['reasoning.encrypted_content'];
  if (body.tools) { body.tool_choice ||= 'auto'; body.parallel_tool_calls ??= false; }
  if (!body.model) {
    if (!modelCache) {
      const sink = { writeHead() {}, end() {} };
      await models(sink).catch(() => {});
    }
    body.model = modelCache;
    if (!body.model) return fail(res, 400, 'no_model', '取不到可用的模型，請到 ⚙ 設定的「模型」欄輸入模型名稱。');
  }
  const up = await upstream(`${CODEX}/responses`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'OpenAI-Beta': 'responses=experimental', session_id: crypto.randomUUID() },
  });
  if (!up) return fail(res, 401, 'not_signed_in', '尚未登入 ChatGPT，請在 AI 助理設定中按「登入 ChatGPT」。');
  if (!up.ok) return relayError(res, up, `推論（${body.model}）`);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Model': body.model });
  if (!up.body) return res.end();
  Readable.fromWeb(up.body).pipe(res);
}

// ───── 即時語音：gpt-live-1-codex（通話＋sideband） ─────
// 瀏覽器只拿到 answer SDP，媒體直接連 OpenAI；控制連線（sideband）需要帶憑證的標頭，所以由橋接器開，
// 再用 SSE 把事件轉給網頁、把網頁要送的事件（交辦結果等）轉上去。
const LIVE_SEND_TYPES = new Set(['delegation.context.append', 'session.context.append', 'session.close']);
const calls = new Map(); // id → Call
class Call {
  constructor(id, socket) {
    Object.assign(this, { id, socket, clients: new Set(), backlog: [], closed: false });
    socket.addEventListener('message', (e) => {
      const data = String(e.data);
      if (/"type"\s*:\s*"[^"]*audio\.delta"/.test(data)) return;
      this.emit(data);
    });
    const lost = () => this.close('sideband 中斷');
    socket.addEventListener('close', lost);
    socket.addEventListener('error', lost);
    this.cap = setTimeout(() => this.close('時間上限'), 35 * 60000);
  }
  emit(data) {
    if (!this.clients.size) { this.backlog.push(data); if (this.backlog.length > 200) this.backlog.shift(); return; }
    for (const r of this.clients) r.write(`data: ${data}\n\n`);
  }
  attach(res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
    res.write(': ok\n\n');
    for (const d of this.backlog.splice(0)) res.write(`data: ${d}\n\n`);
    if (this.closed) return res.end(`data: ${JSON.stringify({ type: 'bridge.closed' })}\n\n`);
    this.clients.add(res);
    res.on('close', () => this.clients.delete(res));
  }
  send(ev) { if (!this.closed && this.socket.readyState === 1) this.socket.send(JSON.stringify(ev)); }
  close(why) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.cap);
    try { this.socket.send(JSON.stringify({ type: 'session.close' })); } catch { /* 已關閉 */ }
    try { this.socket.close(); } catch { /* 已關閉 */ }
    for (const r of this.clients) r.end(`data: ${JSON.stringify({ type: 'bridge.closed', reason: why || null })}\n\n`);
    this.clients.clear();
    calls.delete(this.id);
    log(`即時語音結束${why ? `（${why}）` : ''}`);
  }
}
function callIdFrom(location, header) {
  if (location) {
    let p = location;
    try { p = new URL(location, 'https://chatgpt.com').pathname; } catch { /* 路徑 */ }
    const last = p.split('/').filter(Boolean).at(-1) || '';
    if (/^rtc_[\w-]{1,128}$/.test(last) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(last)) return last;
  }
  const h = header?.trim();
  return h && /^[\w-]{1,128}$/.test(h) ? h : null;
}
function openSocket(url, headers, ms = 15000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const t = setTimeout(() => { try { ws.close(); } catch { /* */ } reject(new Error('逾時')); }, ms);
    ws.addEventListener('open', () => { clearTimeout(t); resolve(ws); }, { once: true });
    const bad = () => { clearTimeout(t); reject(new Error('連線失敗')); };
    ws.addEventListener('error', bad, { once: true });
    ws.addEventListener('close', bad, { once: true });
  });
}
async function liveStart(req, res) {
  if (typeof WebSocket !== 'function') return fail(res, 501, 'node_too_old', '即時語音需要 Node.js 22 以上（內建 WebSocket）。請更新 Node.js。');
  let j;
  try { j = await readJson(req, 512 * 1024); } catch { return fail(res, 400, 'bad_request', '請求不是合法 JSON'); }
  if (typeof j.sdp !== 'string' || !j.sdp.startsWith('v=0')) return fail(res, 400, 'bad_request', '缺少 SDP offer');
  const session = { instructions: String(j.instructions || '').slice(0, 60000), delegation: { type: 'client' } };
  if (j.voice) session.audio = { output: { voice: String(j.voice) } };
  if (j.model) session.model = String(j.model);
  const ids = { 'session-id': crypto.randomUUID(), 'thread-id': crypto.randomUUID(), 'x-session-id': crypto.randomUUID() };
  const liveHeaders = { 'OpenAI-Alpha': 'quicksilver=v2', ...ids };
  const up = await upstream(LIVE_CALL, { method: 'POST', headers: { ...liveHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ sdp: j.sdp, session }) });
  if (!up) return fail(res, 401, 'not_signed_in', '尚未登入 ChatGPT，請在 AI 助理設定中按「登入 ChatGPT」。');
  if (!up.ok) {
    if (up.status === 400 && session.model) {
      const raw = await up.clone().text().catch(() => '');
      if (/session\.model|not allowed/i.test(raw)) return fail(res, 400, 'model_rejected', `伺服器不接受語音模型「${session.model}」，請把 ⚙ 設定的語音模型留空。`);
    }
    return relayError(res, up, '建立即時語音通話');
  }
  const answer = await up.text();
  if (!answer.startsWith('v=0')) return fail(res, 502, 'upstream', '即時語音的回應不是 SDP');
  const id = callIdFrom(up.headers.get('location'), up.headers.get('openai-session-id'));
  if (!id) return fail(res, 502, 'upstream', '即時語音的回應沒有通話 ID');
  let socket = null;
  for (let i = 0; i < 5 && !socket; i++) {
    if (i) await new Promise((r) => setTimeout(r, 200 * 2 ** (i - 1)));
    const c = await fresh();
    if (!c) break;
    socket = await openSocket(`${SIDEBAND}/${encodeURIComponent(id)}`, { ...authHeaders(c), ...liveHeaders }).catch(() => null);
  }
  if (!socket) { log('即時語音：sideband 接不上'); return fail(res, 502, 'upstream', '接不上即時語音的控制連線（sideband），請再試一次。'); }
  calls.set(id, new Call(id, socket));
  log(`即時語音開始（${session.model || 'gpt-live-1-codex'}）`);
  return json(res, 200, { id, sdp: answer, model: session.model || 'gpt-live-1-codex' });
}
async function liveRoute(req, res, u) {
  const m = u.pathname.match(/^\/v1\/live\/([\w-]{1,128})\/(events|send|close)$/);
  const call = m && calls.get(m[1]);
  if (!call) return fail(res, 404, 'no_call', '找不到這通即時語音（可能已結束）');
  if (m[2] === 'events' && req.method === 'GET') return call.attach(res);
  if (m[2] === 'close' && req.method === 'POST') { call.close('使用者結束'); return json(res, 200, { ok: true }); }
  if (m[2] === 'send' && req.method === 'POST') {
    let ev;
    try { ev = await readJson(req, 64 * 1024); } catch { return fail(res, 400, 'bad_request', '請求不是合法 JSON'); }
    const list = Array.isArray(ev) ? ev : [ev];
    if (!list.every((e) => e && LIVE_SEND_TYPES.has(e.type))) return fail(res, 400, 'bad_request', '只能送交辦結果、背景內容或結束通話');
    for (const e of list) call.send(e);
    return json(res, 200, { ok: true });
  }
  return fail(res, 405, 'bad_method', '不支援的方法');
}

// ───── 伺服器 ─────
const server = http.createServer(async (req, res) => {
  try {
    // 防 DNS rebinding：只接受本機的 Host
    const host = (req.headers.host || '').toLowerCase();
    if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(host)) return json(res, 403, { error: 'bad host' });
    cors(req, res);
    const origin = req.headers.origin;
    if (req.method === 'OPTIONS') { res.writeHead(origin && ALLOWED_ORIGINS.has(origin) ? 204 : 403); return res.end(); }
    // 其他網站不能使用你的額度
    if (origin && !ALLOWED_ORIGINS.has(origin)) return json(res, 403, { error: { message: `不允許的來源：${origin}` } });
    const u = new URL(req.url, SELF);
    const route = `${req.method} ${u.pathname}`;

    if (u.pathname === '/auth/status') {
      return json(res, 200, { bridge: 'healthscan-chatgpt', version: 2, login: 'codex', signedIn: !!cred, email: cred?.email || null, plan: cred?.plan || null, error: lastError });
    }
    if (u.pathname === '/auth/login') { res.writeHead(302, { Location: loginUrl(), 'Cache-Control': 'no-store' }); return res.end(); }
    if (u.pathname === '/auth/callback') {
      try {
        await callback(u);
        return page(res, 200, '登入成功', `<h2 style="color:#21f3c3">✓ 已連接 ChatGPT</h2><p>AI 健康助理現在會使用你的 ChatGPT${cred.plan ? ` ${cred.plan}` : ''} 方案額度（文字與即時語音）。</p><p style="color:#7fa3bd">可以關閉這個分頁，回到 HEALTH//SCAN。</p><script>setTimeout(()=>window.close(),1500)</script>`);
      } catch (e) {
        lastError = String(e.message || e);
        log(lastError);
        return page(res, 400, '登入失敗', `<h2 style="color:#ff4d6d">✗ 登入失敗</h2><p>${lastError.replace(/[<>&]/g, '')}</p><p><a style="color:#21f3c3" href="/auth/login">重新登入</a></p>`);
      }
    }
    if (route === 'POST /auth/logout') { await logout(); return json(res, 200, { ok: true }); }
    if (route === 'GET /v1/models') return await models(res);
    if (route === 'POST /v1/responses') return await responses(req, res);
    if (route === 'POST /v1/live/sessions') return await liveStart(req, res);
    if (u.pathname.startsWith('/v1/live/')) return await liveRoute(req, res, u);
    if (u.pathname.startsWith('/v1/')) return fail(res, 404, 'not_found', '橋接器只轉送模型清單、推論與即時語音');
    if (req.method === 'GET') return serveStatic(u, res);
    json(res, 404, { error: 'not found' });
  } catch (e) {
    log(`錯誤：${redact(e.message || e)}`);
    if (!res.headersSent) fail(res, 502, 'bridge_error', `橋接器錯誤：${redact(e.message || e)}`);
    else res.end();
  }
});

function log(s) { console.log(`[${new Date().toLocaleTimeString('zh-TW', { hour12: false })}] ${s}`); }
function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* 沒有圖形介面 */ }
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`連接埠 ${PORT} 已被使用。可能橋接器已在執行，或 Codex／其他程式正在登入；關掉後再試，或改用 PORT=1457 node bridge/chatgpt-bridge.mjs`);
  else console.error(e);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(`\n  HEALTH//SCAN ChatGPT 橋接器已啟動（Codex 登入，同 AIOS）\n`);
  console.log(`  ▶ 打開網頁：${HAS_SITE ? SELF + '/' : PUBLIC_SITE}`);
  console.log(`  ▶ ChatGPT 狀態：${cred ? `已登入${cred.plan ? `（${cred.plan} 方案）` : ''}` : '尚未登入 → 在 AI 助理 ⚙ 設定按「登入 ChatGPT」'}`);
  if (![1455, 1457].includes(PORT)) console.log(`  ⚠ ChatGPT 登入只接受 1455 或 1457 埠，目前是 ${PORT}，登入會失敗。`);
  console.log(`  ▶ 憑證位置：${CRED}\n  按 Ctrl+C 結束。\n`);
  if (!process.argv.includes('--no-open')) openBrowser(HAS_SITE ? SELF + '/' : PUBLIC_SITE);
});
