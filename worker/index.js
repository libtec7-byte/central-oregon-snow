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
    if (url.pathname === '/api/report') return snowReport(url);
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
  // Each place's forecast point, its SNOTEL and its report's spot (the Report tab's day-before forecast is worked out there)
  const near = p => p && Math.abs(p.lat - lat) < 0.001 && Math.abs(p.lon - lon) < 0.001;
  if (!resortsCfg.resorts.some(r => near(r.point) || near(r.snotel) || near(r.report?.at))) return new Response('Not found', { status: 404 });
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

// A place's own daily snow report (Mt. Bachelor's), for What fell and the main page's past days. Its
// API is the one mtbachelor.com's mountain report page reads; it doesn't allow other sites to read it
// from a browser, so it comes through here, kept 30 minutes. One 7 am report a day at the "Primary"
// location: amount is the 24 hours to 7 am, so each is filed under the day before (the day the snow
// fell, the main page's 5 am-5 am days near enough).
const BACHELOR = 'https://api.mtbachelor.com/api/v1/dor/drupal/snow-reports?limit=120';
const REPORTS = { bachelor: BACHELOR, tumalo: BACHELOR };   // Tumalo is across the highway from Bachelor
async function snowReport(url) {
  const id = url.searchParams.get('r'), src = REPORTS[id];
  if (id === 'bend') return bendReport();
  if (id === 'meadows') return meadowsReport();
  const json = (o, status = 200, age = 1800) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${age}` } });
  if (!src) return json({ error: 'no report for this place' }, 404);
  const cache = caches.default, key = new Request(`https://report.cache/${id}`);
  const hit = await cache.match(key);
  if (hit) return hit;
  let rows;
  try {
    const r = await fetch(src, { headers: UA, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`${r.status}`);
    rows = await r.json();
  } catch (e) { return json({ error: `report didn't answer: ${e.message || e}` }, 502, 0); }
  const day = s => { const t = new Date(s.slice(0, 10) + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); };
  const seen = new Set(), history = [];
  for (const x of rows.filter(x => x.location?.name === 'Primary').sort((a, b) => b.date.localeCompare(a.date))) {
    const reported = x.date.slice(0, 10);
    if (seen.has(reported) || x.amount == null) continue;   // the first (latest) report of a morning
    seen.add(reported);
    history.push({ date: day(x.date), reported, snow: +x.amount, overnight: x.overnight_amount == null ? null : +x.overnight_amount, base: x.base_depth == null ? null : +x.base_depth });
  }
  history.reverse();
  const top = rows.find(x => x.location?.name === 'Primary');
  const res = json({ name: 'Mt. Bachelor snow report', history, latest: top ? { reported: top.date, base: top.base_depth, ...top.computed } : null });
  await cache.put(key, res.clone());
  return res;
}

// Mt. Hood Meadows' own report, from the API its mountain report page reads. It has no history, only
// the 24, 48 and 72 hours to the morning's report (posted about 5 am), so the last three days are the
// steps between those, each filed under the day before; the phone keeps older ones (forecast-data.js).
// `derived` marks the two worked out from a longer total. A report changed after noon no longer ends in
// the morning, so its totals aren't filed under a day.
const MEADOWS = 'https://www.skihood.com/api/weather/report?includeResortInfo=true&includeSnowInfo=true';
export function parseMeadows(body) {
  const z = body?.data?.snow?.snowZones?.find(x => x.name === 'Base Area');
  if (!z?.lastModified) throw new Error('no base area snow');
  const v = k => z[k]?.countryUnit === 'INCH' && Number.isFinite(z[k].countryValue) ? z[k].countryValue : null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(z.lastModified)).map(x => [x.type, x.value]));
  const reported = `${p.year}-${p.month}-${p.day}`, base = v('snowTotalDepth');
  const back = n => { const t = new Date(reported + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() - n); return t.toISOString().slice(0, 10); };
  const totals = [0, v('freshSnowFallDepth24H'), v('freshSnowFallDepth48H'), v('freshSnowFallDepth72H')], history = [];
  if (+p.hour < 12) for (let n = 1; n <= 3; n++) {
    if (totals[n] == null || totals[n - 1] == null) break;
    history.unshift({ date: back(n), reported: back(n - 1), snow: Math.max(0, totals[n] - totals[n - 1]), base: n === 1 ? base : null, ...(n > 1 ? { derived: true } : {}) });
  }
  return { name: 'Mt. Hood Meadows snow report', history, latest: { reported: z.lastModified, base, '7_day': v('freshSnowFallDepth7D'), total: v('snowFallDepthCompleteSeason') } };
}
async function meadowsReport() {
  const json = (o, status, age) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${age}` } });
  const cache = caches.default, key = new Request('https://report.cache/meadows');
  const hit = await cache.match(key);
  if (hit) return hit;
  let out;
  try {
    const r = await fetch(MEADOWS, { headers: UA, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`${r.status}`);
    out = parseMeadows(await r.json());
  } catch (e) { return json({ error: `report didn't answer: ${e.message || e}` }, 502, 0); }
  const res = json(out, 200, 1800);
  await cache.put(key, res.clone());
  return res;
}

// Bend's snow, measured in town by CoCoRaHS volunteers: 24 hours to about 7 am, filed under the day
// before like Bachelor's. The NWS Pendleton office passes them on each morning (a first bulletin at
// 7:30, a fuller one at 9:30) and api.weather.gov keeps about a week of them; the phone keeps the
// older days it has seen (forecast-data.js). Volunteers come and go and one can misread, so a day is
// the middle value of those in town: within 4 miles of Bend, at about the forecast's height.
const LCO = 'https://api.weather.gov/products/types/LCO/locations/PDT';
const LCO_ROW = /:\s*BEND (\d+(?:\.\d+)?) [NSEW]+\s*:\s*(\d+)\s*:\s*(\S+)\s*\/\s*(\S+)\s*\/\s*(\S+)\s*\//;
const inches = s => s === 'T' ? 0 : s === 'MM' || !Number.isFinite(+s) ? null : +s;   // T: a trace, MM: not reported
const middle = v => { const s = v.filter(x => x != null).sort((a, b) => a - b), k = s.length >> 1; return !s.length ? null : s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const tenth = v => v == null ? null : Math.round(v * 10) / 10;
export function parseBulletin(text) {
  const rows = text.split('\n').map(l => l.match(LCO_ROW)).filter(m => m && +m[1] <= 4 && +m[2] >= 3500 && +m[2] <= 3900);
  const snow = rows.map(m => inches(m[4]));
  return { snow: tenth(middle(snow)), base: tenth(middle(rows.map(m => inches(m[5])))), observers: snow.filter(v => v != null).length };
}
async function bendReport() {
  const json = (o, status, age) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${age}` } });
  const cache = caches.default, key = new Request('https://report.cache/bend');
  const hit = await cache.match(key);
  if (hit) return hit;
  const get = async u => {
    const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`${r.status}`);
    return r.json();
  };
  let history;
  try {
    // The latest bulletin of each morning has everyone in the earlier one
    const last = {};
    for (const x of (await get(LCO))['@graph']) { const d = x.issuanceTime.slice(0, 10); if (!last[d] || x.issuanceTime > last[d].issuanceTime) last[d] = x; }
    history = await Promise.all(Object.entries(last).map(async ([reported, x]) => {
      const t = new Date(reported + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() - 1);
      return { date: t.toISOString().slice(0, 10), reported, ...parseBulletin((await get(x['@id'])).productText) };
    }));
  } catch (e) { return json({ error: `report didn't answer: ${e.message || e}` }, 502, 0); }
  history = history.filter(h => h.snow != null).sort((a, b) => a.date.localeCompare(b.date));
  const res = json({ name: 'CoCoRaHS volunteer reports', history, latest: null }, 200, 1800);
  await cache.put(key, res.clone());
  return res;
}
