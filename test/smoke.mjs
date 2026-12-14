// offline smoke test: node test/smoke.mjs
import worker, { __t } from '../src/index.js';
import { swings, structure, eventAt, recentEvent, resample, analyzePA, dxyAnalyze, chop } from '../src/pa.js';
import fs from 'node:fs';

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

/* ---- synthetic candle builders (no randomness: fully deterministic) ---- */
const T0 = Date.UTC(2026, 0, 5, 0, 0, 0), M5 = 300000;
// path = list of [targetPrice, bars]; candles walk linearly between targets with a small wick
function build(path, start, step = M5, t0 = T0) {
  const out = []; let p = start, t = t0;
  for (const [tg, bars] of path) {
    const d = (tg - p) / bars;
    for (let i = 0; i < bars; i++) {
      const o = p, c = p + d, up = c >= o, w = Math.abs(d) * 0.25 + 0.05;
      out.push({ t, o, c, h: Math.max(o, c) + w, l: Math.min(o, c) - w });
      p = c; t += step;
    }
  }
  return out;
}
// zig-zag up trend: HH + HL, ends just under the last swing high
const upPath = [[104, 6], [101, 4], [110, 6], [106, 4], [116, 6], [111, 4], [122, 6], [117, 4], [128, 6], [123, 4], [134, 6], [129, 4], [140, 6], [135, 4]];
const up5 = build(upPath, 100);
const sw = swings(up5, 2), st = structure(sw);
ok(st.state === 'bull' && /HH/.test(st.label), `uptrend zig-zag -> structure ${st.label}`);
const dn5 = build(upPath.map(([p, b]) => [200 - p, b]), 100);
ok(structure(swings(dn5, 2)).state === 'bear', 'mirror downtrend -> LH + LL (bear)');

// BOS: bull structure + first close beyond the last swing high
const bos = build([...upPath, [143, 3]], 100);
const evB = recentEvent(bos, 3);
ok(evB && evB.type === 'BOS' && evB.dir === 1, `close above last swing high -> BOS up (${evB && evB.type})`);
// CHoCH: bull structure + close below the last HL
const ch = build([...upPath, [124, 3]], 100);
const evC = recentEvent(ch, 4);
ok(evC && evC.type === 'CHoCH' && evC.dir === -1, `close below last HL -> CHoCH down (${evC && evC.type})`);
// breakout of a flat range
const flat = build([[102, 4], [100, 4], [102, 4], [100, 4], [102, 4], [100, 4], [102, 4], [100, 4], [102, 4], [100, 4], [102, 4], [100, 4], [102, 3]], 100);
const brk = flat.concat([{ t: flat[flat.length - 1].t + M5, o: 102, c: 105, h: 105.1, l: 101.9 }]);
const evR = eventAt(brk, 2);
ok(evR && evR.type === 'BREAKOUT' && evR.dir === 1, `range + big-body close above range -> BREAKOUT up (${evR && evR.type})`);

/* ---- full analysis: M15 / H1 from the same walk ---- */
const up15 = build(upPath.map(([p, b]) => [100 + (p - 100) * 3, b * 2]), 100, 900000);
const a = analyzePA({ c5: bos, c15: up15 });
ok(a && a.trend === 1, 'uptrend: Market Trend = BULLISH');
ok(a.cond === 'Bullish', `BOS up in an uptrend -> condition "${a.cond}"`);
ok(a.plan.side === 1 && a.plan.sl < a.plan.entry && a.plan.tp1 > a.plan.entry && a.plan.tp2 > a.plan.tp1 && a.plan.tp3 > a.plan.tp2, 'BUY plan: SL < Entry < TP1 < TP2 < TP3');
const aC = analyzePA({ c5: ch, c15: up15 });
ok(aC.cond === 'Reversal' && aC.condDir === -1 && aC.forecast.dir === -1, `CHoCH -> condition "${aC.cond}", forecast DOWN`);
ok(aC.plan.side === -1 && aC.plan.sl > aC.plan.entry && aC.plan.tp1 < aC.plan.entry && aC.plan.tp3 < aC.plan.tp2, 'SELL plan: TP3 < TP2 < TP1 < Entry < SL');
const aB = analyzePA({ c5: brk, c15: up15 });
ok(/Breakout-up|Bullish/.test(aB.cond), `range breakout -> condition "${aB.cond}"`);
// sideways vs choppy
const side = build([[102, 6], [100, 6], [102, 6], [100, 6], [102, 6], [100, 6], [102, 6], [100, 6], [101, 3]], 100);
const aS = analyzePA({ c5: side, c15: up15 });
ok(['Sideways', 'Choppy', 'Range-bound'].includes(aS.cond), `flat zig-zag -> "${aS.cond}"`);
const jag = []; { let p = 100, t = T0; for (let i = 0; i < 120; i++) { const o = p, c = 100 + (i % 2 ? 0.3 : -0.3) + ((i * 7) % 5) * 0.06, h = Math.max(o, c) + 0.4 + ((i * 3) % 4) * 0.05, l = Math.min(o, c) - 0.4 - ((i * 5) % 3) * 0.05; jag.push({ t, o, c, h, l }); p = c; t += M5; } }
ok(chop(jag).choppy === true, 'tiny overlapping candles -> choppy');
ok(['Bullish', 'Bearish'].includes(['Bullish', 'Bearish'][a.trend > 0 ? 0 : 1]) && (a.trend === 1 || a.trend === -1), 'Market Trend is always Bullish or Bearish');
const allowed = ['Bullish', 'Bearish', 'Reversal', 'Breakout-up', 'Breakout-down', 'Choppy', 'Sideways', 'Range-bound'];
ok([a, aC, aB, aS].every((x) => allowed.includes(x.cond)), 'Market Condition is one of the 8 allowed values');
// NO indicators: the engine must not contain any indicator names
const src = fs.readFileSync(new URL('../src/pa.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
ok(!/\b(ema|rsi|macd|adx|atr|bollinger|stochastic|sma)\b/i.test(src), 'pa.js code uses no indicator (EMA/RSI/MACD/ADX/ATR/Bollinger/Stochastic)');
// H1 resample drops the forming hour
const r15 = build([[101, 10]], 100, 900000, Date.UTC(2026, 0, 5, 0, 0, 0)); // 10 x M15 = 2.5 h
ok(resample(r15, 3600000).length === 2, 'H1 resample keeps complete hours only');
// DXY
const dxUp = build(upPath.map(([p, b]) => [100 + (p - 100) * 0.1, b * 3]), 100, 900000);
ok(dxyAnalyze({ sym: 'DXY', c15: dxUp }, null).dir === 1, 'DXY candles in HH/HL -> bullish');
ok(dxyAnalyze(null, { n: 'DXY', v: [40, 30, 28, 30, 30] }).dir === -1, 'DXY fallback from the EA bias table -> bearish');
ok(dxyAnalyze(null, null).ok === false, 'no DXY data -> not ok');

/* ---- worker end-to-end with mocks ---- */
const sent = []; const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).includes('api.telegram.org')) { sent.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => '', json: async () => ({ ok: true, result: {} }) }; }
  return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
};
const env = { TREND_MIN_PIPS: '0', TREND_MAX_PIPS: '100000000', TG_MAX_PER_DAY: '100000', TG_INFO_PER_DAY: '100000', SIG_PER_SESSION: '100000', TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1', WEBHOOK_SECRET: 's', EA_TOKEN: 'tok', XAU_LOT_SIZE: '0.5', BTC_LOT_SIZE: '1', XAU_SYMBOL: 'xauusdc', BTC_SYMBOL: 'btcusdc', TELEGRAM_BOT_NAME: 'Trend23_Signals', BOT_VERSION: '1.0', REPORT_EVERY_MIN: '0' };
const pend = []; const ctx = { waitUntil: (p) => pend.push(p) };
const toRows = (c, off) => c.map((x) => [Math.round(x.t / 1000) + off, x.o, x.h, x.l, x.c, 100]);
const OFF = 7200;
const push = async (key, c5, c15, extra = {}) => worker.fetch(new Request('https://x.test/ingest?t=tok', { method: 'POST', body: JSON.stringify({ key, sym: key === 'XAU' ? 'XAUUSDc' : 'BTCUSDc', off: OFF, bid: 1, ask: 1.1, m5: toRows(c5, OFF), m15: toRows(c15, OFF), ...extra }) }), env, ctx);
// candles must end "now" so the feed counts as fresh: shift time
const shift = (c, endMs, step) => { const d = endMs - c[c.length - 1].t - step; return c.map((x) => ({ ...x, t: x.t + d })); };
const now5 = Math.floor(Date.now() / M5) * M5;
const c5now = shift(bos, now5, M5), c15now = shift(up15, Math.floor(Date.now() / 900000) * 900000, 900000);
ok((await worker.fetch(new Request('https://x.test/ingest?t=bad', { method: 'POST', body: '{}' }), env, ctx)).status === 403, '/ingest with wrong token -> 403');
const dxRows = toRows(shift(dxUp, Math.floor(Date.now() / 900000) * 900000, 900000), OFF);
const r1 = await push('XAU', c5now, c15now, { dxySym: 'DXY', dxy: dxRows });
await Promise.all(pend.splice(0));
ok(r1.status === 200, '/ingest OK (XAU) with DXY candles');
const sig = sent.find((m) => /SIGNAL/.test(m.text));
ok(!!sig, 'BOS on the newest M5 candle -> a Telegram SIGNAL is sent at once (from /ingest)');
const T = sig ? sig.text : '';
for (const [i, w] of [[1, 'Market Trend'], [2, 'Market Condition'], [3, 'Plan'], [4, 'Forecast Price Direction'], [5, 'DXY Direction'], [6, 'Forecast Report'], [7, 'Long-term Trend']]) ok(T.includes(w), `message item ${i}: ${w}`);
ok(/SL:/.test(T) && /TP1/.test(T) && /TP2/.test(T) && /TP3/.test(T) && /Entry/.test(T), 'message has Entry, SL, TP1, TP2, TP3');
ok(/🟢/.test(T) && /🔴/.test(T), 'message uses coloured circles');
ok(/BULLISH/.test(T) && /DXY Direction:<\/b> 🟢/.test(T), 'DXY candles in an uptrend show a green BULLISH DXY');
ok(/লট 0\.5/.test(T), 'XAU lot size 0.5 is shown');
ok(!/[<>](?!\/?(b|i|code|pre)\b)/.test(T.replace(/<\/?(b|i|code|pre)>/g, '')), 'valid Telegram HTML (no stray < or >)');
ok(T.length < 4000, `message fits Telegram (${T.length} chars)`);
const n0 = sent.length;
await push('XAU', c5now, c15now); await Promise.all(pend.splice(0));
ok(sent.length === n0, 'same structure event is NOT sent twice (dedupe)');
// BTC lot
await push('BTC', c5now, c15now); await Promise.all(pend.splice(0));
ok(sent.some((m) => /BTCUSDc/.test(m.text) && /লট 1/.test(m.text)), 'BTC signal shows lot size 1');
// commands
await worker.fetch(new Request('https://x.test/tg/s', { method: 'POST', body: JSON.stringify({ message: { text: '/smc', chat: { id: 1, type: 'private' } } }) }), env, ctx); await Promise.all(pend.splice(0));
ok(sent.filter((m) => /Analysis|SIGNAL/.test(m.text)).length >= 3, '/smc sends one analysis per symbol');
// EA contract
const cfg = await (await worker.fetch(new Request('https://x.test/ea_config.json?sym=XAUUSDc&t=tok'), env, ctx)).json();
ok(cfg.trading === true && cfg.lot === 0.5 && cfg.advOk === false, '/ea_config.json: trading true, lot 0.5, no advisor (nothing blocks entries)');
ok((await worker.fetch(new Request('https://x.test/ea_config.json?sym=XAUUSDc&t=nope'), env, ctx)).status === 403, '/ea_config.json wrong token -> 403');
const cfg2 = await (await worker.fetch(new Request('https://x.test/ea_config.json?sym=BTCUSDc&t=tok'), { ...env, TRADING_ENABLED: 'false' }, ctx)).json();
ok(cfg2.trading === false, 'TRADING_ENABLED=false -> trading:false (manual kill switch only)');
const nb = await worker.fetch(new Request('https://x.test/notify?t=tok', { method: 'POST', body: JSON.stringify({ text: '<b>hi</b>', html: true }) }), env, ctx);
ok(nb.status === 200, '/notify relays EA messages');
const bi = await worker.fetch(new Request('https://x.test/bias?t=tok', { method: 'POST', body: JSON.stringify({ sym: 'XAUUSDc', rows: [{ n: 'DXY', v: [40, 30, 28, 30, 30] }] }) }), env, ctx);
ok(bi.status === 200, '/bias accepted');
const hb = await worker.fetch(new Request('https://x.test/heartbeat', { method: 'POST', headers: { 'x-ea-key': 'tok' }, body: JSON.stringify({ sym: 'XAUUSDc', problems: 0, summary: false, text: 'ok' }) }), env, ctx);
ok(hb.status === 200, '/heartbeat accepted');
const ex = await worker.fetch(new Request('https://x.test/exec?t=tok', { method: 'POST', body: JSON.stringify({ key: 'XAU', ty: 'entry', dir: 1, fill: 100, slip: 0.1, lat: 50, ctx: 'BOS' }) }), env, ctx);
await Promise.all(pend.splice(0));
ok(ex.status === 200, '/exec accepted');
const hz = await (await worker.fetch(new Request('https://x.test/health?k=s'), env, ctx)).json();
ok(hz.secrets.TELEGRAM_BOT_TOKEN === true && hz.strategy.includes('no indicators') && hz.telegramBot === 'Trend23_Signals', '/health?k= shows secrets (booleans), bot name, strategy');
ok((await (await worker.fetch(new Request('https://x.test/health'), env, ctx)).text()) === 'trend23-signals-smc-31 ok', '/health without key reveals nothing');
globalThis.fetch = realFetch;
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
