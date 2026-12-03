#!/usr/bin/env node
// HEALTH//SCAN ChatGPT 橋接器
// 用你的 ChatGPT Plus / Pro 訂閱（Sign in with ChatGPT）讓 AI 健康助理思考，不需要 API 金鑰。
//
// 用法：在 repo 資料夾執行
//   node bridge/chatgpt-bridge.mjs
// 然後打開 http://127.0.0.1:1455/ ，在 AI 助理的 ⚙ 設定按「登入 ChatGPT」。
//
// 依照 OpenAI 的規定：OAuth 只能回到本機 127.0.0.1，token 存在你電腦的 ~/.healthscan/chatgpt.json（權限 0600），
// 不會放進瀏覽器。這個程式不需要安裝任何套件（Node.js 18 以上即可）。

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
const AUTH_BASE = process.env.OPENAI_AUTH_BASE || 'https://auth.openai.com'; // 測試用，可覆寫
const API_BASE = process.env.OPENAI_API_BASE || 'https://api.openai.com/v1';
const AUTH = `${AUTH_BASE}/api/accounts/authorize`;
const TOKEN = `${AUTH_BASE}/api/accounts/oauth/token`;
const DISCOVERY = `${AUTH_BASE}/.well-known/openid-configuration`;
const RESOURCE = 'https://api.openai.com/v1';
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const APP_NAME = 'HEALTH//SCAN AI 健康助理';
const ALLOWED_ORIGINS = new Set([SELF, `http://localhost:${PORT}`, 'https://pcpcchen-coder.github.io', ...(process.env.ALLOWED_ORIGINS || '').split(',').filter(Boolean)]);
const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HAS_SITE = fs.existsSync(path.join(SITE_ROOT, 'index.html'));
const PUBLIC_SITE = 'https://pcpcchen-coder.github.io/HealthReport/';
const DIR = process.env.HEALTHSCAN_DIR || path.join(os.homedir(), '.healthscan');
const CRED = path.join(DIR, 'chatgpt.json');

// ───── 憑證 ─────
function loadCred() {
  try { return JSON.parse(fs.readFileSync(CRED, 'utf8')); } catch { return {}; }
}
function saveCred(c) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CRED, JSON.stringify(c, null, 2), { mode: 0o600 });
  try { fs.chmodSync(CRED, 0o600); } catch { /* Windows */ }
}
let cred = loadCred();
if (!cred.hostId) { cred.hostId = `urn:uuid:${crypto.randomUUID()}`; saveCred(cred); }

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = () => b64url(crypto.randomBytes(32));
function jwtPayload(t) {
  try { return JSON.parse(Buffer.from(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch { return {}; }
}
const toMs = (v) => (v == null ? 0 : v < 1e12 ? v * 1000 : v);

function storeTokens(j) {
  const now = Date.now();
  cred.accessToken = j.access_token;
  if (j.refresh_token) cred.refreshToken = j.refresh_token;
  if (j.id_token) {
    cred.idToken = j.id_token;
    const p = jwtPayload(j.id_token);
    cred.email = p.email || cred.email;
    cred.name = p.name || cred.name;
  }
  cred.expiresAt = now + (j.expires_in || 3600) * 1000;
  cred.earliestRefreshAt = j.earliest_refresh_at ? toMs(j.earliest_refresh_at) : 0;
  cred.scope = j.scope || cred.scope;
  saveCred(cred);
}

let refreshing = null;
async function accessToken() {
  if (!cred.accessToken) return null;
  if (Date.now() < cred.expiresAt - 60000) return cred.accessToken;
  if (!cred.refreshToken) return null;
  if (cred.earliestRefreshAt && Date.now() < cred.earliestRefreshAt && Date.now() < cred.expiresAt) return cred.accessToken;
  refreshing ||= (async () => {
    const res = await fetch(TOKEN, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: cred.clientId, refresh_token: cred.refreshToken, resource: RESOURCE }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = j.error || res.status;
      log(`更新 token 失敗：${code}`);
      if (/invalid_grant|refresh_token|token_expired|invalid_user/.test(String(code))) { delete cred.accessToken; delete cred.refreshToken; saveCred(cred); }
      return null;
    }
    storeTokens(j);
    return cred.accessToken;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// ───── OAuth（PKCE、本機回呼） ─────
const pending = new Map(); // state → { verifier, nonce, clientId, t }
function loginUrl() {
  const verifier = rand();
  const state = rand();
  const nonce = rand();
  const clientId = cred.clientId || 'dynamic_agent_client';
  pending.set(state, { verifier, nonce, clientId, t: Date.now() });
  const q = new URLSearchParams({
    client_id: clientId, ext_agent_host_id: cred.hostId, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPE, resource: RESOURCE,
    state, nonce, code_challenge_method: 'S256', code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()),
  });
  if (!cred.clientId) q.set('agent_name_hint', APP_NAME);
  else {
    if (cred.idToken) q.set('id_token_hint', cred.idToken);
    if (cred.email) q.set('login_hint', cred.email);
  }
  return `${AUTH}?${q}`;
}

async function callback(u) {
  const state = u.searchParams.get('state');
  const p = pending.get(state);
  if (!p) throw new Error('登入請求已失效（state 不符），請重新登入。');
  pending.delete(state);
  if (u.searchParams.get('error')) throw new Error(`ChatGPT 登入未完成：${u.searchParams.get('error_description') || u.searchParams.get('error')}`);
  const code = u.searchParams.get('code');
  let clientId = p.clientId;
  const issued = u.searchParams.get('client_id');
  if (clientId === 'dynamic_agent_client') {
    if (!issued) throw new Error('註冊未完成：回呼沒有帶回 client_id，請重新登入。');
    clientId = issued;
  } else if (issued && issued !== clientId) throw new Error('回呼的 client_id 與註冊的不同，已拒絕。');
  const res = await fetch(TOKEN, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: p.verifier, redirect_uri: REDIRECT, resource: RESOURCE }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`換取 token 失敗：${j.error_description || j.error || res.status}`);
  if (j.id_token && jwtPayload(j.id_token).nonce && jwtPayload(j.id_token).nonce !== p.nonce) throw new Error('ID token 的 nonce 不符，已拒絕。');
  cred.clientId = clientId;
  storeTokens(j);
  log(`已登入 ChatGPT：${cred.email || '(未提供 email)'}`);
}

async function logout() {
  try {
    const d = await (await fetch(DISCOVERY)).json();
    if (d.revocation_endpoint && cred.refreshToken) {
      await fetch(d.revocation_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: cred.refreshToken, token_type_hint: 'refresh_token', client_id: cred.clientId }) });
    }
  } catch { /* 撤銷失敗也照樣清除本機憑證 */ }
  for (const k of ['accessToken', 'refreshToken', 'idToken', 'expiresAt', 'earliestRefreshAt', 'scope']) delete cred[k];
  saveCred(cred);
}

// ───── HTTP ─────
function cors(req, res) {
  const o = req.headers.origin;
  if (o && ALLOWED_ORIGINS.has(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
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

async function proxy(req, res, u) {
  const route = `${req.method} ${u.pathname}`;
  if (!['GET /v1/models', 'POST /v1/responses', 'POST /v1/live/sessions'].includes(route)) return json(res, 404, { error: { message: '橋接器只轉送 /v1/models、/v1/responses 與 /v1/live/sessions' } });
  const tok = await accessToken();
  if (!tok) return json(res, 401, { error: { code: 'not_signed_in', message: '尚未登入 ChatGPT，請在 AI 助理設定中按「登入 ChatGPT」。' } });
  let body;
  if (req.method === 'POST') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    body = Buffer.concat(chunks);
    try {
      const j = JSON.parse(body.toString('utf8'));
      if (u.pathname === '/v1/responses') {
        j.store = false; // 訂閱模式的規定
        j.stream = true;
        delete j.previous_response_id;
      }
      body = JSON.stringify(j);
    } catch { return json(res, 400, { error: { message: '請求不是合法 JSON' } }); }
  }
  const up = await fetch(`${API_BASE}${u.pathname.slice(3)}${u.search}`, {
    method: req.method, body, headers: { Authorization: `Bearer ${tok}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (u.pathname === '/v1/models') {
    const txt = await up.text();
    let j = {};
    try { j = JSON.parse(txt); } catch { /* 非 JSON */ }
    if (!up.ok) {
      log(`取得模型清單失敗：HTTP ${up.status} ${txt.slice(0, 200)}`);
      res.writeHead(up.status, { 'Content-Type': 'application/json' });
      return res.end(txt);
    }
    // 相容不同的回傳格式：data / models / items，欄位 id / slug / name / model
    const raw = [j.data, j.models, j.items, Array.isArray(j) ? j : null].find(Array.isArray) || [];
    const all = raw.map((m) => (typeof m === 'string' ? { id: m } : { ...m, id: m.id || m.slug || m.model || m.name })).filter((m) => m.id);
    const listed = all.filter((m) => m.visibility == null || m.visibility === 'list');
    const data = listed.length ? listed : all;
    log(`模型清單：回傳 ${raw.length} 個，可用 ${data.length} 個${data.length ? `（${data.slice(0, 6).map((m) => m.id).join('、')}${data.length > 6 ? '…' : ''}）` : ''}`);
    if (!data.length) log(`  ↳ 原始回應（前 300 字）：${txt.slice(0, 300)}`);
    return json(res, 200, { object: 'list', data });
  }
  if (u.pathname === '/v1/live/sessions') {
    const txt = await up.text();
    let info = '';
    try { const j = JSON.parse(txt); info = j.error ? `${j.error.code || ''} ${j.error.message || ''}` : j.session?.id || ''; } catch { info = txt.slice(0, 120); }
    log(`GPT-Live 建立 session：HTTP ${up.status} ${info}`);
    res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
    return res.end(txt);
  }
  res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
  if (!up.body) return res.end();
  Readable.fromWeb(up.body).pipe(res);
}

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

    if (u.pathname === '/auth/status') {
      const ok = !!(cred.refreshToken || (cred.accessToken && Date.now() < cred.expiresAt));
      return json(res, 200, { bridge: 'healthscan-chatgpt', version: 1, signedIn: ok, email: ok ? cred.email || null : null, name: ok ? cred.name || null : null });
    }
    if (u.pathname === '/auth/login') { res.writeHead(302, { Location: loginUrl(), 'Cache-Control': 'no-store' }); return res.end(); }
    if (u.pathname === '/auth/callback') {
      try {
        await callback(u);
        return page(res, 200, '登入成功', `<h2 style="color:#21f3c3">✓ 已連接 ChatGPT</h2><p>${cred.email ? `帳號：${cred.email}<br>` : ''}AI 健康助理現在會使用你的 ChatGPT 訂閱額度。</p><p style="color:#7fa3bd">可以關閉這個分頁，回到 HEALTH//SCAN。</p><script>setTimeout(()=>window.close(),1500)</script>`);
      } catch (e) {
        log(String(e.message || e));
        return page(res, 400, '登入失敗', `<h2 style="color:#ff4d6d">✗ 登入失敗</h2><p>${String(e.message || e).replace(/[<>&]/g, '')}</p><p><a style="color:#21f3c3" href="/auth/login">重新登入</a></p>`);
      }
    }
    if (u.pathname === '/auth/logout' && req.method === 'POST') { await logout(); return json(res, 200, { ok: true }); }
    if (u.pathname.startsWith('/v1/')) return await proxy(req, res, u);
    if (req.method === 'GET') return serveStatic(u, res);
    json(res, 404, { error: 'not found' });
  } catch (e) {
    log(`錯誤：${e.message || e}`);
    if (!res.headersSent) json(res, 502, { error: { message: `橋接器錯誤：${e.message || e}` } });
    else res.end();
  }
});

function log(s) { console.log(`[${new Date().toLocaleTimeString('zh-TW', { hour12: false })}] ${s}`); }
function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* 沒有圖形介面 */ }
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`連接埠 ${PORT} 已被使用。橋接器可能已經在執行，或改用 PORT=1456 node bridge/chatgpt-bridge.mjs`);
  else console.error(e);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(`\n  HEALTH//SCAN ChatGPT 橋接器已啟動\n`);
  console.log(`  ▶ 打開網頁：${HAS_SITE ? SELF + '/' : PUBLIC_SITE}`);
  console.log(`  ▶ ChatGPT 狀態：${cred.refreshToken ? `已登入（${cred.email || '帳號'}）` : '尚未登入 → 在 AI 助理 ⚙ 設定按「登入 ChatGPT」'}`);
  console.log(`  ▶ 憑證位置：${CRED}\n  按 Ctrl+C 結束。\n`);
  if (!process.argv.includes('--no-open')) openBrowser(HAS_SITE ? SELF + '/' : PUBLIC_SITE);
});
