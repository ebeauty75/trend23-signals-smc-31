/* =====================================================================
   FEEDS  -  multi-provider market-data layer (candles only, NO indicators)
   Order (FEED_ORDER): mt5 (Exness EA push) > twelvedata > massive > okx > kraken > biquote > finnhub
   gold-api.com (+ finnhub / biquote quote) = live SPOT price, used to sanity-check the candle feed.
   Every provider returns closed candles { t (UTC ms, bucket start), o, h, l, c }, oldest -> newest.
   A provider that fails (no key, 429, bad data, stale, price far from spot) is skipped -> next one.
   ===================================================================== */

export const TFS = {
  m5:  { ms: 300000,  n: 300, min: 60, td: '5min',  mp: [5, 'minute'],  okx: '5m',  kr: 5,  bq: '5m',  fh: '5',  bqCap: 288 },
  m15: { ms: 900000,  n: 160, min: 40, td: '15min', mp: [15, 'minute'], okx: '15m', kr: 15, bq: '15m', fh: '15', bqCap: 192 },
  h1:  { ms: 3600000, n: 300, min: 30, td: '1h',    mp: [1, 'hour'],    okx: '1H',  kr: 60, bq: '1h',  fh: '60', bqCap: 168 },
};

/* provider symbol names. proxy = not the same instrument as the broker symbol (price can differ a little). */
export const MAP = {
  XAU: { td: 'XAU/USD', mp: 'C:XAUUSD', okx: 'XAUT-USDT', kr: 'XAUTUSD', bq: ['XAUUSD'], fh: 'OANDA:XAU_USD', fhk: 'forex', ga: 'XAU', proxy: { okx: 'XAUT (tokenised gold)', kraken: 'XAUT (tokenised gold)' }, tol: 0.03 },
  BTC: { td: 'BTC/USD', mp: 'X:BTCUSD', okx: 'BTC-USDT', kr: 'XBTUSD', bq: ['BTCUSD'], fh: 'BINANCE:BTCUSDT', fhk: 'crypto', ga: 'BTC', proxy: {}, tol: 0.04 },
  DXY: { td: 'DXY', mp: 'I:DXY', bq: ['DXY', 'USDX'], kr: 'EURUSD', krInvert: true, proxy: { kraken: 'EURUSD inverse (~58% of DXY)' }, tol: 0 },
};
const DEFAULT_ORDER = 'mt5,twelvedata,massive,okx,kraken,biquote,finnhub';
const DEFAULT_DXY_ORDER = 'mt5,biquote,twelvedata,massive,kraken';
const ALIAS = { exness: 'mt5', ea: 'mt5', td: 'twelvedata', twelve: 'twelvedata', polygon: 'massive', bq: 'biquote', fh: 'finnhub' };
export const PROVIDERS = ['mt5', 'twelvedata', 'massive', 'okx', 'kraken', 'biquote', 'finnhub'];

export function feedOrder(env, key) {
  const raw = env['FEED_ORDER_' + key] || env.FEED_ORDER || (key === 'DXY' ? DEFAULT_DXY_ORDER : DEFAULT_ORDER);
  const out = [];
  for (let n of String(raw).toLowerCase().split(/[\s,>]+/)) { n = ALIAS[n] || n; if (PROVIDERS.includes(n) && !out.includes(n)) out.push(n); }
  return out;
}

/* gold trades Sun 23:00 - Fri 21:00 UTC; crypto 24/7 */
export const goldOpen = (d) => { const w = d.getUTCDay(), h = d.getUTCHours(); return !(w === 6 || (w === 0 && h < 23) || (w === 5 && h >= 21)); };
export const marketOpen = (key, now = Date.now()) => (key === 'BTC' ? true : goldOpen(new Date(now)));

/* ------------------------------ http ------------------------------- */
async function jget(url, ms = 5000, hdr = {}) {
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal, headers: { accept: 'application/json', ...hdr } });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return await r.json();
  } finally { clearTimeout(to); }
}
const num = (x) => (x === null || x === undefined || x === '' ? NaN : +x);

/* ------------------------------ providers -------------------------- */
/* each: need(env) -> missing-key reason | '' ;  sym(m, tf) ;  get(env, sym, T, m) -> raw candles */
const P = {
  twelvedata: {
    need: (env) => (env.TWELVEDATA_API_KEY ? '' : 'no TWELVEDATA_API_KEY'),
    sym: (m) => m.td,
    async get(env, s, T) {
      const j = await jget(`https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(s)}&interval=${T.td}&outputsize=${T.n}&timezone=UTC&order=ASC&apikey=${env.TWELVEDATA_API_KEY}`);
      if (j.status === 'error') { const e = new Error(String(j.message || 'twelvedata error').slice(0, 90)); e.status = +j.code || 0; throw e; }
      return (j.values || []).map((v) => ({ t: Date.parse(String(v.datetime).replace(' ', 'T') + 'Z'), o: num(v.open), h: num(v.high), l: num(v.low), c: num(v.close) }));
    },
  },
  massive: {                       // massive.com (formerly Polygon.io)
    need: (env) => (env.MASSIVE_API_KEY || env.POLYGON_API_KEY ? '' : 'no MASSIVE_API_KEY'),
    sym: (m) => m.mp,
    async get(env, s, T) {
      const to = Date.now(), from = to - 10 * 86400000, k = env.MASSIVE_API_KEY || env.POLYGON_API_KEY;
      const j = await jget(`https://api.massive.com/v2/aggs/ticker/${encodeURIComponent(s)}/range/${T.mp[0]}/${T.mp[1]}/${from}/${to}?adjusted=true&sort=desc&limit=${T.n}&apiKey=${k}`);
      if (j.status === 'ERROR' || j.status === 'NOT_AUTHORIZED') { const e = new Error(String(j.error || j.message || j.status).slice(0, 90)); e.status = j.status === 'NOT_AUTHORIZED' ? 403 : 0; throw e; }
      return (j.results || []).reverse().map((v) => ({ t: +v.t, o: num(v.o), h: num(v.h), l: num(v.l), c: num(v.c) }));
    },
  },
  okx: {                           // no key
    need: () => '',
    sym: (m) => m.okx,
    async get(env, s, T) {
      const j = await jget(`https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(s)}&bar=${T.okx}&limit=300`);
      if (j.code !== '0') { const e = new Error('okx ' + String(j.msg || j.code).slice(0, 80)); throw e; }
      return (j.data || []).filter((r) => r[8] === undefined || r[8] === '1').reverse().map((r) => ({ t: +r[0], o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]) }));
    },
  },
  kraken: {                        // no key
    need: () => '',
    sym: (m) => m.kr,
    async get(env, s, T, m) {
      const j = await jget(`https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(s)}&interval=${T.kr}`);
      if (j.error && j.error.length) { const e = new Error('kraken ' + String(j.error[0]).slice(0, 80)); throw e; }
      const k = Object.keys(j.result || {}).find((x) => x !== 'last');
      let a = ((j.result || {})[k] || []).slice(-T.n).map((r) => ({ t: +r[0] * 1000, o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]) }));
      if (m.krInvert) a = a.map((x) => ({ t: x.t, o: 1 / x.o, h: 1 / x.l, l: 1 / x.h, c: 1 / x.c }));   // EURUSD down = dollar up
      return a;
    },
  },
  biquote: {                       // biquote.io, no key (MT5-fed)
    need: () => '',
    sym: (m) => m.bq,
    async get(env, s, T) {
      const j = await jget(`https://biquote.io/api/${encodeURIComponent(s)}/ohlc?interval=${T.bq}&limit=${Math.min(T.n, T.bqCap)}`);
      return (j.bars || []).filter((b) => !b.isOpen).reverse().map((b) => ({ t: Date.parse(b.openTime), o: num(b.open), h: num(b.high), l: num(b.low), c: num(b.close) }));
    },
  },
  finnhub: {
    need: (env) => (env.FINNHUB_API_KEY ? '' : 'no FINNHUB_API_KEY'),
    sym: (m) => (m.fh ? m.fh : null),
    async get(env, s, T, m) {
      const to = Math.floor(Date.now() / 1000), from = to - Math.ceil((T.ms / 1000) * T.n * 1.3) - (m.fhk === 'forex' ? 3 * 86400 : 0);
      const j = await jget(`https://finnhub.io/api/v1/${m.fhk === 'crypto' ? 'crypto' : 'forex'}/candle?symbol=${encodeURIComponent(s)}&resolution=${T.fh}&from=${from}&to=${to}&token=${env.FINNHUB_API_KEY}`);
      if (j.s !== 'ok' || !Array.isArray(j.t)) throw new Error('finnhub ' + (j.s || j.error || 'no data'));
      return j.t.map((t, i) => ({ t: t * 1000, o: num(j.o[i]), h: num(j.h[i]), l: num(j.l[i]), c: num(j.c[i]) })).slice(-T.n);
    },
  },
};

/* ------------------------- cleaning / validation -------------------- */
export function clean(raw, T, now = Date.now()) {
  const seen = new Map();
  for (const x of raw || []) {
    if (!x || ![x.t, x.o, x.h, x.l, x.c].every(Number.isFinite) || x.o <= 0 || x.c <= 0) continue;
    seen.set(x.t, { t: x.t, o: x.o, c: x.c, h: Math.max(x.h, x.o, x.c), l: Math.min(x.l, x.o, x.c) });
  }
  return [...seen.values()].sort((a, b) => a.t - b.t).filter((x) => x.t + T.ms <= now + 2000);   // closed candles only
}

/* ------------------------- health / cooldown ------------------------ */
const down = new Map();            // provider -> retry-after (ms)
export const health = new Map();   // provider -> { ok, err, at }
const mark = (name, ok, err, status, now) => {
  health.set(name, { ok, err: err || '', at: now });
  if (!ok) down.set(name, now + (status === 429 ? 65000 : status === 401 || status === 403 ? 3600000 : 15000));
};

/* ------------------------------ cache ------------------------------- */
const L1 = new Map();
const kvOf = (env) => env.Trend23_Signals_KV || env.STATE || null;
async function cacheGet(env, ck, tf, now) {
  const m = L1.get(ck); if (m && m.exp > now) return m;
  if (tf === 'h1' && kvOf(env)) {                 // 1 KV write per hour per symbol
    try { const raw = await kvOf(env).get('cx:' + ck); if (raw) { const v = JSON.parse(raw); if (v.exp > now) { L1.set(ck, v); return v; } } } catch (e) { /* cache only */ }
  }
  return null;
}
async function cachePut(env, ck, tf, v) {
  L1.set(ck, v);
  if (tf === 'h1' && kvOf(env)) { try { await kvOf(env).put('cx:' + ck, JSON.stringify(v), { expirationTtl: 7200 }); } catch (e) { console.log('feed cache KV put failed', String(e)); } }
}
export const clearFeedCache = () => { L1.clear(); down.clear(); health.clear(); };

/* ------------------------------ spot -------------------------------- */
export async function getSpot(env, key, now = Date.now()) {
  const m = MAP[key]; if (!m || !m.ga) return null;
  const ck = 'spot:' + key, hit = L1.get(ck); if (hit && hit.exp > now) return hit.v;
  const jobs = [
    jget(`https://api.gold-api.com/price/${m.ga}`, 4000, env.GOLD_API_KEY ? { 'x-api-key': env.GOLD_API_KEY } : {}).then((j) => ({ src: 'gold-api.com', price: num(j.price) })),
    env.FINNHUB_API_KEY ? jget(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(m.fh)}&token=${env.FINNHUB_API_KEY}`, 4000).then((j) => ({ src: 'finnhub', price: num(j.c) })) : Promise.reject(new Error('no key')),
    jget(`https://biquote.io/api/${m.bq[0]}`, 4000).then((j) => ({ src: 'biquote.io', price: num(j.mid) })),
  ];
  const res = (await Promise.allSettled(jobs)).filter((r) => r.status === 'fulfilled' && r.value.price > 0).map((r) => r.value);
  let v = null;
  if (res.length) { const s = res.map((r) => r.price).sort((a, b) => a - b); v = { price: s[Math.floor(s.length / 2)], srcs: res.map((r) => r.src), all: res }; }
  L1.set(ck, { exp: now + (v ? 30000 : 10000), v });
  return v;
}

/* ------------------------------ candles ----------------------------- */
/* getCandles(env, 'XAU'|'BTC'|'DXY', 'm5'|'m15'|'h1', { mt5: {m5,m15}|null, ref: spotPrice|null })
   -> { candles, src, proxy, tried:[{name, ok, err}] }   (candles = null when every provider failed) */
export async function getCandles(env, key, tfName, opts = {}) {
  const T = TFS[tfName], m = MAP[key], now = opts.now || Date.now();
  if (!T || !m) return { candles: null, src: '', proxy: '', tried: [] };
  const ck = key + ':' + tfName;
  if (!opts.force) { const hit = await cacheGet(env, ck, tfName, now); if (hit) return { ...hit.r, cached: true }; }
  const tried = [], open = marketOpen(key === 'DXY' ? 'XAU' : key, now);
  const expectLast = Math.floor(now / T.ms) * T.ms - T.ms;             // newest closed candle that should exist
  let staleBest = null;
  for (const name of feedOrder(env, key)) {
    try {
      let c = null, proxy = '';
      if (name === 'mt5') {
        const a = opts.mt5 && opts.mt5[tfName];
        if (!a || !a.length) { tried.push({ name, ok: false, err: 'no EA data' }); continue; }
        c = clean(a, T, now);
      } else {
        const p = P[name], miss = p.need(env), s = p.sym(m, tfName);
        if (miss) { tried.push({ name, ok: false, err: miss }); continue; }
        if (!s) { tried.push({ name, ok: false, err: 'symbol not supported' }); continue; }
        if ((down.get(name) || 0) > now) { tried.push({ name, ok: false, err: 'cooling down' }); continue; }
        let raw = null, lastErr = null;
        for (const sym of Array.isArray(s) ? s : [s]) {
          try { raw = await p.get(env, sym, T, m); if (raw && raw.length) break; } catch (e) { lastErr = e; if (e.status === 429 || e.status === 401 || e.status === 403) break; }
        }
        if (!raw || !raw.length) { const e = lastErr || new Error('no data'); mark(name, false, e.message, e.status, now); tried.push({ name, ok: false, err: e.message }); continue; }
        c = clean(raw, T, now); proxy = m.proxy && m.proxy[name] ? m.proxy[name] : '';
      }
      if (c.length < T.min) { if (name !== 'mt5') mark(name, false, 'only ' + c.length + ' bars', 0, now); tried.push({ name, ok: false, err: 'only ' + c.length + ' bars' }); continue; }
      const last = c[c.length - 1];
      if (opts.ref && m.tol && Math.abs(last.c - opts.ref) / opts.ref > m.tol) { tried.push({ name, ok: false, err: `price ${last.c.toFixed(2)} is >${m.tol * 100}% off spot ${opts.ref.toFixed(2)}` }); continue; }
      const r = { candles: c, src: name, proxy, tried: [] };
      if (open && now - (last.t + T.ms) > Math.max(3 * T.ms, 20 * 60000)) {      // stale while the market is open
        tried.push({ name, ok: false, err: `stale (${Math.round((now - last.t - T.ms) / 60000)} min old)` });
        if (!staleBest || last.t > staleBest.candles[staleBest.candles.length - 1].t) staleBest = r;
        continue;
      }
      if (name !== 'mt5') mark(name, true, '', 200, now);
      tried.push({ name, ok: true, err: '' });
      r.tried = tried;
      // valid until the next candle closes; if the provider is a little behind, re-check soon
      const behind = open && last.t < expectLast;
      const exp = behind ? now + 25000 : (open ? (Math.floor(now / T.ms) + 1) * T.ms + 4000 : now + 120000);
      await cachePut(env, ck, tfName, { exp, r: { ...r, tried } });
      return r;
    } catch (e) { tried.push({ name, ok: false, err: String((e && e.message) || e).slice(0, 80) }); }
  }
  if (staleBest) return { ...staleBest, tried, stale: true };
  return { candles: null, src: '', proxy: '', tried };
}

/* /sources: probe every provider once (live, no cache) */
export async function probeAll(env, key, tfName = 'm5') {
  const T = TFS[tfName], m = MAP[key], now = Date.now(), out = [];
  await Promise.all(['twelvedata', 'massive', 'okx', 'kraken', 'biquote', 'finnhub'].map(async (name) => {
    const p = P[name], miss = p.need(env), s = p.sym(m, tfName);
    if (miss) return out.push({ name, ok: false, err: miss });
    if (!s) return out.push({ name, ok: false, err: 'symbol not supported' });
    try {
      let raw = null, lastErr = null;
      for (const sym of Array.isArray(s) ? s : [s]) { try { raw = await p.get(env, sym, T, m); if (raw && raw.length) break; } catch (e) { lastErr = e; } }
      if (!raw || !raw.length) throw lastErr || new Error('no data');
      const c = clean(raw, T, now), last = c[c.length - 1];
      out.push({ name, ok: !!last, bars: c.length, price: last && last.c, ageMin: last ? Math.round((now - last.t - T.ms) / 60000) : null, proxy: m.proxy && m.proxy[name] || '' });
    } catch (e) { out.push({ name, ok: false, err: String((e && e.message) || e).slice(0, 80) }); }
  }));
  const order = PROVIDERS; out.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  return out;
}

/* high-impact economic calendar (biquote.io) - information only, never blocks a signal */
export async function getCalendar(env) {
  const url = env.CALENDAR_URL || 'https://biquote.io/api/calendar?importance=high&countries=US,EU,GB,TR';
  const j = await jget(url, 6000);
  const arr = Array.isArray(j) ? j : (j.events || j.data || j.calendar || []);
  return arr.slice(0, 12).map((e) => ({
    time: e.time || e.date || e.datetime || e.timestamp || '',
    country: e.country || e.currency || '',
    title: e.title || e.event || e.name || '',
    actual: e.actual ?? '', forecast: e.forecast ?? e.consensus ?? '', previous: e.previous ?? '',
  }));
}
