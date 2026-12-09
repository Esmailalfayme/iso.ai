// Cloudflare Pages Function: server-side web search. The key lives in the TAVILY_API_KEY secret, never in the page.
const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const out = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: H });

export async function onRequestPost({ request, env }) {
  if (!env.TAVILY_API_KEY) return out({ error: 'not_configured' }, 503);
  let b;
  try { b = await request.json(); } catch (e) { return out({ error: 'bad_request' }, 400); }
  const q = String((b && b.q) || '').trim().slice(0, 300);
  if (!q) return out({ error: 'bad_request' }, 400);
  const n = Math.max(1, Math.min(parseInt(b.n, 10) || 5, 6));
  let r;
  try {
    r = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.TAVILY_API_KEY },
      body: JSON.stringify({ query: q, max_results: n, search_depth: b.depth === 'deep' ? 'advanced' : 'basic', include_answer: false })
    });
  } catch (e) { return out({ error: 'upstream' }, 502); }
  if (!r.ok) return out({ error: 'upstream', status: r.status }, 502);
  const j = await r.json();
  return out({ results: (j.results || []).map(x => ({ title: x.title || x.url, url: x.url, content: String(x.content || '').slice(0, 700) })) });
}

export async function onRequest() { return out({ error: 'method_not_allowed' }, 405); }
