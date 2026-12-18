// Cloudflare Worker for Central Oregon Snow: serves the static site, stamps each deploy's version into
// the offline copy (sw.js), and passes Open-Meteo requests through Cloudflare's cache for when a phone
// can't reach Open-Meteo directly. Cut down from Wasatch BC Atlas's worker: the Alta scorecard,
// Alta report, Hidden Peak wind and UAC routes are Utah-only and were left out.

import resortsCfg from '../data/resorts.json';

const UA = { 'User-Agent': 'central-oregon-snow (personal forecast app, forked from wasatch-bc-atlas)' };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/sw.js') return stampedServiceWorker(request, env);
    const om = url.pathname.match(/^\/api\/om\/(forecast|ensemble|previous)$/);
    if (om) return openMeteo(request, url, om[1]);
    if (url.pathname.startsWith('/api/')) return new Response(JSON.stringify({ error: 'not available here' }), { status: 404, headers: { 'content-type': 'application/json' } });
    return env.ASSETS.fetch(request);
  },
};

// The offline copy (sw.js) serves the app's files from its own cache without asking the network, so
// each deploy must give that cache a new name: the deploy's version id goes on the end of CACHE.
async function stampedServiceWorker(request, env) {
  const r = await env.ASSETS.fetch(request);
  if (!r.ok) return r;
  const id = (env.VERSION?.id || 'dev').slice(0, 8);
  const body = (await r.text()).replace(/const CACHE = '([^']+)'/, (m, name) => `const CACHE = '${name}-${id}'`);
  return new Response(body, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' } });
}

// Open-Meteo for the forecast pages, when it doesn't answer a phone directly (forecast-data.js tries it
// first): its free service limits each internet address. Each answer is kept 15 minutes in
// Cloudflare's cache. Only the places in data/resorts.json.
const OM_UP = {
  forecast: 'https://api.open-meteo.com/v1/forecast',
  ensemble: 'https://ensemble-api.open-meteo.com/v1/ensemble',
  previous: 'https://previous-runs-api.open-meteo.com/v1/forecast',
};
const OM_MAX_AGE = 900;
async function openMeteo(request, url, kind) {
  const lat = +url.searchParams.get('latitude'), lon = +url.searchParams.get('longitude');
  // Each place's forecast point, and its SNOTEL (the Report tab's day-before forecast is worked out there)
  const near = p => p && Math.abs(p.lat - lat) < 0.001 && Math.abs(p.lon - lon) < 0.001;
  if (!resortsCfg.resorts.some(r => near(r.point) || near(r.snotel))) return new Response('Not found', { status: 404 });
  const cache = caches.default, key = new Request(url.toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  let r;
  try { r = await fetch(`${OM_UP[kind]}?${url.searchParams}`, { headers: UA, signal: AbortSignal.timeout(20000) }); }
  catch (e) { return new Response(`Open-Meteo didn't answer: ${e.message || e}`, { status: 504, headers: { 'cache-control': 'no-store' } }); }
  if (!r.ok) return new Response(`${r.status} from Open-Meteo`, { status: 502, headers: { 'cache-control': 'no-store' } });
  const res = new Response(r.body, { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${OM_MAX_AGE}` } });
  await cache.put(key, res.clone());
  return res;
}
