// 選用：OpenAI API 代理（Cloudflare Worker）
// 用途：不想把 OpenAI 金鑰放在瀏覽器時，把金鑰放在 Worker 的 Secret 裡。
//
// 部署：
//   npx wrangler deploy server/openai-proxy-worker.js --name health-ai-proxy
//   npx wrangler secret put OPENAI_API_KEY   ← 真正的 OpenAI 金鑰
//   npx wrangler secret put ACCESS_TOKEN     ← 自己設定一組長密碼
//   （選用）環境變數 ALLOWED_ORIGIN = https://pcpcchen-coder.github.io
// 網頁設定：API 位址填 https://health-ai-proxy.<你的帳號>.workers.dev/v1，金鑰欄填 ACCESS_TOKEN。

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = env.ALLOWED_ORIGIN || 'https://pcpcchen-coder.github.io';
    const cors = {
      'Access-Control-Allow-Origin': origin === allowed ? origin : allowed,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, OpenAI-Beta',
      'Access-Control-Max-Age': '86400',
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (origin && origin !== allowed) return new Response('Forbidden origin', { status: 403, headers: cors });

    const url = new URL(req.url);
    if (!url.pathname.startsWith('/v1/')) return new Response('Not found', { status: 404, headers: cors });

    const auth = req.headers.get('Authorization') || '';
    const headers = new Headers();
    for (const h of ['Content-Type', 'OpenAI-Beta']) if (req.headers.get(h)) headers.set(h, req.headers.get(h));
    if (auth.startsWith('Bearer ek_')) {
      headers.set('Authorization', auth); // 語音的短效金鑰直接放行
    } else if (env.ACCESS_TOKEN && auth === `Bearer ${env.ACCESS_TOKEN}`) {
      headers.set('Authorization', `Bearer ${env.OPENAI_API_KEY}`);
    } else {
      return new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401, headers: { ...cors, 'Content-Type': 'application/json' } });
    }

    const upstream = await fetch(`https://api.openai.com${url.pathname}${url.search}`, {
      method: req.method, headers, body: req.method === 'GET' ? undefined : req.body,
    });
    const out = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(cors)) out.set(k, v);
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
