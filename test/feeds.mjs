// offline test of the multi-provider data layer + range-bound + new Telegram commands:  node test/feeds.mjs
import worker from '../src/index.js';
import { getCandles, getSpot, clearFeedCache, feedOrder, clean, TFS } from '../src/feeds.js';
import { rangeBound, analyzePA, resample } from '../src/pa.js';

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

/* synthetic candles that END at the newest closed bucket (+ one forming bucket for providers that send it) */
const MSTEP = { 5: 300000, 15: 900000, 60: 3600000 };
function series(min, n, base, forming = true, f = (i) => 3 * Math.sin(i / 3) + i * 0.02) {
  const ms = MSTEP[min], endOpen = Math.floor(Date.now() / ms) * ms, out = [];
  for (let k = n - 1; k >= (forming ? -1 : 0); k--) {
    const i = n - 1 - k, t = endOpen - (k + 1) * ms + ms - ms;           // open time; k = -1 is the forming bucket
    const tt = endOpen - k * ms - ms + (forming ? 0 : 0);
    const o = base * (1 + f(i) / 1000), c = base * (1 + f(i + 1) / 1000);
    out.push({ t: endOpen - (k + 1) * ms, o, c, h: Math.max(o, c) + base * 0.0002, l: Math.min(o, c) - base * 0.0002 });
  }
  return out;                                                              // last element = forming (open) bucket
}
const iso = (t) => new Date(t).toISOString();

/* ---- provider mock ---- */
const calls = []; let plan = {};
const base = { XAU: 4000, BTC: 90000 };
function keyOfUrl(u) { return /XAU|XAUT|PAXG/i.test(u) ? 'XAU' : /EURUSD/i.test(u) ? 'EUR' : /DXY|USDX/i.test(u) ? 'DXY' : 'BTC'; }
const minOfUrl = (u) => { const m = u.match(/interval=(\d+)(?!\d*[a-z])|interval=(5min|15min|1h|5m|15m|1h|1H)|bar=(5m|15m|1H)|range\/(\d+)\/(minute|hour)|resolution=(\d+)/i); const s = m ? m.slice(1).join('') : '5'; return /1h|60|hour|1H/i.test(s) ? 60 : /15/.test(s) ? 15 : 5; };
const R = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const sent = [];
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.includes('api.telegram.org')) { sent.push(JSON.parse(init.body)); return R(200, { ok: true, result: {} }); }
  const host = new URL(url).host; calls.push(host);
  const k = keyOfUrl(url), min = minOfUrl(url), b = base[k] || 1.1, mult = plan.offset && plan.offset[host] ? plan.offset[host] : 1;
  if (plan.fail && plan.fail[host]) return R(plan.fail[host], { status: 'error', code: plan.fail[host], message: 'limit' });
  if (host === 'api.gold-api.com') return R(200, { price: (plan.spot ?? b), symbol: k });
  if (host === 'finnhub.io' && url.includes('/quote')) return R(200, { c: plan.spot ?? b });
  if (host === 'biquote.io' && !url.includes('/ohlc')) return R(200, { mid: plan.spot ?? b });
  const s = series(min, 300, b * mult, true);
  if (host === 'api.twelvedata.com') return R(200, { status: 'ok', values: s.slice().reverse().map((x) => ({ datetime: iso(x.t).slice(0, 19).replace('T', ' '), open: String(x.o), high: String(x.h), low: String(x.l), close: String(x.c) })) });
  if (host === 'api.massive.com') return R(200, { status: 'OK', results: s.slice().reverse().map((x) => ({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c })) });
  if (host === 'www.okx.com') return R(200, { code: '0', data: s.slice().reverse().map((x, i) => [String(x.t), String(x.o), String(x.h), String(x.l), String(x.c), '1', '1', '1', i === 0 ? '0' : '1']) });
  if (host === 'api.kraken.com') { const e = k === 'EUR'; return R(200, { error: [], result: { XXBTZUSD: s.map((x) => [x.t / 1000, String(x.o), String(x.h), String(x.l), String(x.c), '0', '1', 1]), last: 1 } }); }
  if (host === 'biquote.io') return R(200, { symbol: k, bars: s.slice().reverse().map((x, i) => ({ openTime: iso(x.t), open: x.o, high: x.h, low: x.l, close: x.c, volume: 0, tickVolume: 9, isOpen: i === 0 })) });
  if (host === 'finnhub.io') return R(200, { s: 'ok', t: s.map((x) => x.t / 1000), o: s.map((x) => x.o), h: s.map((x) => x.h), l: s.map((x) => x.l), c: s.map((x) => x.c) });
  return R(404, {});
};
const reset = (p = {}) => { clearFeedCache(); calls.length = 0; plan = p; };
const cnt = (h) => calls.filter((x) => x === h).length;

/* ---- 1) keyless providers work, default order skips providers without a key ---- */
reset();
let r = await getCandles({}, 'BTC', 'm5');
ok(r.candles && r.src === 'okx', `BTC, no API keys -> okx (got ${r.src})`);
ok(r.tried.slice(0, 3).map((t) => t.name + ':' + t.ok).join() === 'mt5:false,twelvedata:false,massive:false' || r.tried[0].name === 'mt5', 'mt5 / twelvedata / massive skipped without data / key');
ok(r.candles.length === 300 && r.candles[r.candles.length - 1].t + 300000 <= Date.now() + 2000, 'forming candle dropped: only closed candles');
const c0 = calls.length; await getCandles({}, 'BTC', 'm5');
ok(calls.length === c0, 'second call in the same candle bucket comes from the cache (no API call)');
r = await getCandles({}, 'XAU', 'm5');
ok(r.src === 'okx' && /XAUT/.test(r.proxy), 'XAU via okx is flagged as XAUT proxy');

/* ---- 2) failover ---- */
reset({ fail: { 'api.twelvedata.com': 429 } });
const env = { TWELVEDATA_API_KEY: 'k', MASSIVE_API_KEY: 'k', FINNHUB_API_KEY: 'k' };
r = await getCandles(env, 'XAU', 'm5');
ok(r.src === 'massive' && r.tried[1].name === 'twelvedata' && !r.tried[1].ok, `twelvedata 429 -> falls over to massive (${r.src})`);
await getCandles(env, 'XAU', 'm5', { force: true });
ok(cnt('api.twelvedata.com') === 1, 'rate-limited provider goes into cool-down (not hammered)');
reset({ fail: { 'api.twelvedata.com': 429, 'api.massive.com': 403, 'www.okx.com': 500 } });
r = await getCandles(env, 'XAU', 'm5');
ok(r.src === 'kraken', `td 429 + massive 403 + okx 500 -> kraken (${r.src})`);
reset({ fail: { 'api.twelvedata.com': 429, 'api.massive.com': 403, 'www.okx.com': 500, 'api.kraken.com': 500 } });
r = await getCandles(env, 'BTC', 'm5');
ok(r.src === 'biquote', `... + kraken 500 -> biquote (${r.src})`);
reset({ fail: { 'api.twelvedata.com': 429, 'api.massive.com': 403, 'www.okx.com': 500, 'api.kraken.com': 500, 'biquote.io': 500 } });
r = await getCandles(env, 'BTC', 'm5');
ok(r.src === 'finnhub', `... + biquote 500 -> finnhub (${r.src})`);
reset({ fail: { 'api.twelvedata.com': 429, 'api.massive.com': 403, 'www.okx.com': 500, 'api.kraken.com': 500, 'biquote.io': 500, 'finnhub.io': 500 } });
r = await getCandles(env, 'BTC', 'm5');
ok(r.candles === null && r.tried.length >= 6, 'every provider down -> candles null with a per-provider reason list');

/* ---- 3) spot price sanity check ---- */
reset({ offset: { 'www.okx.com': 1.1 } });
const sp = await getSpot({}, 'BTC');
ok(sp && sp.srcs.includes('gold-api.com') && Math.abs(sp.price - 90000) < 1, 'gold-api.com spot price is read');
r = await getCandles({}, 'BTC', 'm5', { ref: sp.price });
ok(r.src === 'kraken', `okx 10% off spot -> rejected, next provider (${r.src})`);

/* ---- 4) DXY: kraken EURUSD inverse proxy ---- */
reset();
r = await getCandles({}, 'DXY', 'm15');
ok(r.candles && r.src === 'biquote', `DXY default order: biquote first (${r.src})`);
reset({ fail: { 'biquote.io': 500 } });
r = await getCandles({}, 'DXY', 'm15');
ok(r.src === 'kraken' && /EURUSD/.test(r.proxy) && r.candles[0].o < 1.5 && r.candles[0].o > 0, 'DXY falls back to the EURUSD-inverse proxy (kraken)');

/* ---- 5) FEED_ORDER ---- */
ok(feedOrder({ FEED_ORDER: 'Exness, kraken td okx kraken bogus' }, 'XAU').join() === 'mt5,kraken,twelvedata,okx', 'FEED_ORDER parsing: aliases, de-dup, unknown names dropped');

/* ---- 6) Range-bound vs Sideways vs Choppy ---- */
const T0 = Date.UTC(2026, 0, 5), M5 = 300000;
function walk(path, start) { const out = []; let p = start, t = T0; for (const [tg, bars] of path) { const d = (tg - p) / bars; for (let i = 0; i < bars; i++) { const o = p, c = p + d; out.push({ t, o, c, h: Math.max(o, c) + 0.1, l: Math.min(o, c) - 0.1 }); p = c; t += M5; } } return out; }
const rbSeries = walk([[110, 6], [100, 5], [110, 6], [100, 5], [110, 6], [100, 5], [110, 6], [100, 5], [110, 6], [105, 3]], 100);
ok(rangeBound(rbSeries).ok === true, 'price bouncing between a tested ceiling and floor -> range-bound');
const trendSeries = walk([[104, 6], [101, 4], [110, 6], [106, 4], [116, 6], [111, 4], [122, 6], [117, 4], [128, 6], [123, 4], [134, 6], [129, 4], [140, 6], [135, 4]], 100);
ok(rangeBound(trendSeries).ok === false, 'a trending zig-zag is NOT range-bound');
const m15 = resample(rbSeries, 900000, 300000), a = analyzePA({ c5: rbSeries, c15: m15.length >= 30 ? m15 : walk([[110, 15], [100, 15]], 100).map((x, i) => ({ ...x, t: T0 + i * 900000 })) });
ok(a && ['Range-bound', 'Sideways', 'Choppy', 'Bullish', 'Bearish', 'Breakout-up', 'Breakout-down', 'Reversal'].includes(a.cond), `analysis condition on a range series: ${a && a.cond}`);
// pure-range detection inside analyzePA (structure = range)
const flat = walk([[110, 5], [100, 5], [110, 5], [100, 5], [110, 5], [100, 5], [110, 5], [100, 5], [110, 5], [100, 5], [105, 2]], 100);
const aF = analyzePA({ c5: flat, c15: walk([[110, 10], [100, 10], [110, 10], [100, 10]], 100).map((x, i) => ({ ...x, t: T0 + i * 900000 })) });
ok(aF && aF.cond === 'Range-bound', `box-range series -> condition "${aF && aF.cond}"`);
ok(aF && aF.longTerm && aF.shortTerm && 'dir' in aF.longTerm && 'dir' in aF.shortTerm, 'analysis has Long-term and Short-term trend direction');

/* ---- 7) Telegram bot, API-only (no MT5 EA at all) ---- */
reset();
const tenv = { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1', WEBHOOK_SECRET: 's', XAU_LOT_SIZE: '0.5', BTC_LOT_SIZE: '1', XAU_SYMBOL: 'xauusdc', BTC_SYMBOL: 'btcusdc', REPORT_EVERY_MIN: '0' };
const pend = []; const ctx = { waitUntil: (p) => pend.push(p) };
const cmd = async (text) => { sent.length = 0; await worker.fetch(new Request('https://x.test/tg/s', { method: 'POST', body: JSON.stringify({ message: { text, chat: { id: 1, type: 'private' } } }) }), tenv, ctx); await Promise.all(pend.splice(0)); return sent.map((m) => m.text).join('\n'); };
let T = await cmd('/trend');
ok(/XAUUSDc/.test(T) && /BTCUSDc/.test(T) && /Long-term/.test(T) && /Short-term/.test(T) && /Condition/.test(T) && /Market Trend/.test(T), '/trend (API data only): condition + market trend + long-term + short-term for XAU and BTC');
ok(/Data: <b>okx/.test(T), '/trend shows which API served the data');
reset();
T = await cmd('/xau');
for (const w of ['Market Trend', 'Market Condition', 'Forecast Price Direction', 'DXY Direction', 'Forecast Report', 'Long-term Trend', 'SL:', 'TP1', 'TP3']) ok(T.includes(w), `/xau message has "${w}"`);
ok(/proxy: XAUT/.test(T), '/xau warns that okx candles are an XAUT proxy');
reset({ fail: { 'www.okx.com': 500, 'api.kraken.com': 500, 'biquote.io': 500 } });
T = await cmd('/btc');
ok(/কোনো সোর্স থেকে ডেটা পাওয়া যায়নি/.test(T) && /okx/.test(T), 'all sources down -> clear message listing every provider reason');
reset();
T = await cmd('/sources');
ok(/Data sources/.test(T) && /✔ okx/.test(T) && /✖ twelvedata: no TWELVEDATA_API_KEY/.test(T) && /gold-api\.com/.test(T), '/sources lists each provider with status / reason / spot');

/* ---- 8) market-condition change alert (confirmed on 2 runs) ---- */
reset();
sent.length = 0;
const kvm = new Map(); const KV = { get: async (k) => (kvm.has(k) ? kvm.get(k) : null), put: async (k, v) => { kvm.set(k, v); } };
const cenv = { ...tenv, Trend23_Signals_KV: KV };
const fire = async () => { await worker.scheduled({ cron: '*/5 * * * *', scheduledTime: Date.now() }, cenv, ctx); await Promise.all(pend.splice(0)); };
await fire();                                            // first run only stores the state
kvm.set('cond:BTC', JSON.stringify({ c: 'Sideways', lt: -1, p: '' }));      // pretend the market was sideways, long-term short
sent.length = 0; clearFeedCache();
await fire(); await Promise.all(pend.splice(0));
const first = sent.filter((m) => /বাজারের অবস্থা বদলেছে/.test(m.text)).length;
sent.length = 0; clearFeedCache();
await fire();
const msgs = sent.filter((m) => /বাজারের অবস্থা বদলেছে/.test(m.text)).map((m) => m.text);
ok(first + msgs.length >= 1 && [...kvm.keys()].includes('cond:BTC') && JSON.parse(kvm.get('cond:BTC')).lt !== -1, 'a changed long-term trend is announced on Telegram and stored');

/* ---- 9) no indicator names in any source file ---- */
import fs from 'node:fs';
for (const f of ['pa.js', 'feeds.js', 'index.js']) {
  const src = fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/'[^'\n]*'|`[^`]*`|"[^"\n]*"/g, '""');
  ok(!/\b(ema|rsi|macd|adx|atr|bollinger|stochastic|sma|iMA|iRSI)\b/i.test(src), `${f}: no indicator in the code`);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
