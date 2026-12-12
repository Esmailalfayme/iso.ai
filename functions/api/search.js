// Cloudflare Pages Function: server-side web search. The key lives in the TAVILY_API_KEY secret, never in the page.
// Rate limits protect the free Tavily quota: per visitor (IP) per minute and per day, a site-wide daily cap,
// and a monthly credit ceiling so the free allowance cannot be spent in the first weeks of the month.
// Counters use a KV binding named RL when present (exact), otherwise the edge Cache API (best effort, per data center).
const H = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const out = (o, s, extra) => new Response(JSON.stringify(o), { status: s || 200, headers: Object.assign({}, H, extra || {}) });
// Tavily: 1,000 free credits a month; a basic search costs 1 credit, an advanced search costs 2.
// monthCredits leaves headroom for manual checks, so search slows down instead of dying mid-month.
const LIMITS = { ipMin: 6, ipDay: 20, allDay: 120, monthCredits: 800 };

async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s + ':thoth'));
  return Array.from(new Uint8Array(b)).slice(0, 8).map(x => x.toString(16).padStart(2, '0')).join('');
}
// Count one hit on `key` for `ttl` seconds; returns the new count. `inc` adds the credit cost of a search.
async function bump(env, key, ttl, inc) {
  inc = inc || 1;
  if (env.RL) {
    const n = (parseInt(await env.RL.get(key), 10) || 0) + inc;
    await env.RL.put(key, String(n), { expirationTtl: Math.max(ttl, 60) });
    return n;
  }
  const c = caches.default, req = new Request('https://rl.internal/' + key);
  const hit = await c.match(req);
  const n = (hit ? parseInt(await hit.text(), 10) || 0 : 0) + inc;
  await c.put(req, new Response(String(n), { headers: { 'Cache-Control': 'max-age=' + ttl } }));
  return n;
}
async function limited(env, request, cost) {
  const ip = request.headers.get('CF-Connecting-IP') || 'x';
  const id = await sha(ip), now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10), min = Math.floor(now / 60000);
  const secsToMidnight = 86400 - Math.floor((now % 86400000) / 1000);
  const d = new Date(now), nextMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  const secsToMonthEnd = Math.max(60, Math.ceil((nextMonth - now) / 1000));
  const month = day.slice(0, 7);
  if ((await bump(env, 'm-' + id + '-' + min, 60)) > LIMITS.ipMin) return 'ip_minute';
  if ((await bump(env, 'd-' + id + '-' + day, secsToMidnight)) > LIMITS.ipDay) return 'ip_day';
  if ((await bump(env, 'a-' + day, secsToMidnight)) > LIMITS.allDay) return 'site_day';
  if ((await bump(env, 'c-' + month, secsToMonthEnd, cost)) > LIMITS.monthCredits) return 'month_credits';
  return null;
}

export async function onRequestPost({ request, env }) {
  if (!env.TAVILY_API_KEY) return out({ error: 'not_configured' }, 503);
  let b;
  try { b = await request.json(); } catch (e) { return out({ error: 'bad_request' }, 400); }
  const q = String((b && b.q) || '').trim().slice(0, 300);
  if (!q) return out({ error: 'bad_request' }, 400);
  const n = Math.max(1, Math.min(parseInt(b.n, 10) || 5, 6));
  const deep = b.depth === 'deep';
  try {
    const why = await limited(env, request, deep ? 2 : 1);
    if (why) return out({ error: 'rate_limited', reason: why }, 429, { 'Retry-After': why === 'ip_minute' ? '60' : '3600' });
  } catch (e) { /* if the counter fails, do not block search */ }
  let r;
  try {
    r = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.TAVILY_API_KEY },
      body: JSON.stringify({ query: q, max_results: n, search_depth: deep ? 'advanced' : 'basic', include_answer: false })
    });
  } catch (e) { return out({ error: 'upstream' }, 502); }
  if (!r.ok) return out({ error: 'upstream', status: r.status }, 502);
  const j = await r.json();
  return out({ results: (j.results || []).map(x => ({ title: x.title || x.url, url: x.url, content: String(x.content || '').slice(0, 700) })) });
}

export async function onRequest() { return out({ error: 'method_not_allowed' }, 405); }
