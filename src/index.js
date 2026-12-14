/* =====================================================================
   trend23-signals-smc-31  -  XAUUSDc / BTCUSDc PRICE-ACTION signals (NO indicators)
   Cloudflare Worker (cron + EA push) + Telegram bot  Trend23_Signals.  Deployed from GitHub Actions.
   Data: Exness/MT5 EA push (optional) + Twelve Data, Massive, OKX, Kraken, biquote.io, Finnhub (candles), gold-api.com (spot) - automatic failover (src/feeds.js).
   Educational tool, NOT financial advice.
   ===================================================================== */
import { analyzePA, dxyAnalyze, resample } from './pa.js';
import { getCandles, getSpot, probeAll, feedOrder, marketOpen, goldOpen, getCalendar } from './feeds.js';
import { execMsg } from './execaudit.js';

/* ----------------------------- helpers ------------------------------ */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
const bdt = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) + ' BDT';
const safe = async (fn) => { try { return await fn(); } catch (e) { console.log('job error:', (e && e.stack) || String(e)); } };
const off = (v, d = false) => /^(off|0|false|no)$/i.test(String(v ?? (d ? 'false' : 'true')).trim());
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

const SYMS = {
  XAU: { icon: '🥇', dec: 2, def: 'xauusdc', lot: 'XAU_LOT_SIZE', symVar: 'XAU_SYMBOL' },
  BTC: { icon: '₿', dec: 2, def: 'btcusdc', lot: 'BTC_LOT_SIZE', symVar: 'BTC_SYMBOL' },
};
const symName = (env, k) => String(env[SYMS[k].symVar] || SYMS[k].def).toUpperCase().replace(/C$/, 'c');
const symKey = (sym) => { const u = String(sym || '').toUpperCase(); return u.includes('XAU') ? 'XAU' : u.includes('BTC') ? 'BTC' : ''; };
const px = (k, v) => (isFinite(v) ? Number(v).toFixed(SYMS[k].dec) : 'n/a');

/* ------------------------------ state (KV) -------------------------- */
const mem = new Map();
const kv = (env) => env.Trend23_Signals_KV || env.STATE || {
  get: async (k) => (mem.has(k) ? mem.get(k) : null),
  put: async (k, v) => { mem.set(k, v); },
};
const kget = (env, k) => kv(env).get(k);
const kput = (env, k, v, ttl) => kv(env).put(k, String(v), ttl ? { expirationTtl: Math.max(60, ttl) } : undefined);

/* ------------------------------ telegram ---------------------------- */
/* v1.3: DAILY TELEGRAM CAP - at most TG_MAX_PER_DAY (10) automatic messages per Bangladesh day, of which at most TG_INFO_PER_DAY (2) non-signal ones.
   Real signals / EA alerts ('signal') may use the whole cap. Replies to your own commands (env.__reply) and explicit-chat messages are not counted. */
const tgDay = () => new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 10);
async function tgBudget(env, kind) {
  const cap = Math.max(1, +(env.TG_MAX_PER_DAY ?? 10)), info = Math.max(0, +(env.TG_INFO_PER_DAY ?? 2)), d = tgDay();
  const ka = `tgday:${d}:all`, ki = `tgday:${d}:info`;
  let a = 0, i = 0;
  try { a = +((await kget(env, ka)) || 0); i = +((await kget(env, ki)) || 0); } catch (e) { return kind === 'signal'; }
  if (a >= cap || (kind !== 'signal' && i >= Math.min(info, cap))) { console.log('telegram daily cap reached', kind, a, '/', cap, 'info', i, '/', info); return false; }
  try { await kput(env, ka, a + 1, 172800); if (kind !== 'signal') await kput(env, ki, i + 1, 172800); } catch (e) { console.log('tg budget put failed', String(e)); }
  return true;
}
/* v1.4: a signal needs a TREND of TREND_MIN_PIPS..TREND_MAX_PIPS (20..500) = size of the last M5 swing leg. 1 pip: XAU 0.10, BTC 1.00 (env PIP_XAU / PIP_BTC) */
const pipOf = (env, key) => { const v = +env['PIP_' + key]; return v > 0 ? v : key === 'XAU' ? 0.1 : key === 'BTC' ? 1 : 0.01; };
const trendPips = (env, key, a) => { const h = a && a.tf && a.tf.m5 && a.tf.m5.lastH, l = a && a.tf && a.tf.m5 && a.tf.m5.lastL, r = a && a.range; const leg = h && l ? Math.abs(h.p - l.p) : 0, rg = r && isFinite(r.hi) && isFinite(r.lo) ? Math.abs(r.hi - r.lo) : 0; return Math.max(leg, rg) > 0 ? Math.max(leg, rg) / pipOf(env, key) : null; };   // v1.5: the recent range counts too (trend START)
const sigSessIdx = (env) => {
  const ss = String(env.SESS_STARTS || '0,7,12,17').split(',').map((x) => +x.trim()), st = ss.length === 4 && ss.every((x) => isFinite(x)) ? ss : [0, 7, 12, 17];
  const h = new Date().getUTCHours(); let idx = 0; st.forEach((x, k) => { if (h >= x) idx = k; }); return idx;
};
const sigSessKey = (env, key) => `sigsess:${key}:${new Date().toISOString().slice(0, 10)}:${sigSessIdx(env)}`;
async function tg(env, text, chat, kind = 'info') {
  const to = chat || env.TELEGRAM_CHAT_ID;
  if (!env.TELEGRAM_BOT_TOKEN || !to) { console.log('Telegram secrets missing'); return false; }
  if (!chat && !env.__reply && !(await tgBudget(env, kind))) return false;
  const send = (txt, html) => fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: to, text: txt, ...(html ? { parse_mode: 'HTML' } : {}), disable_web_page_preview: true }),
  });
  let r = await send(String(text).slice(0, 4000), true);
  if (!r.ok) {
    console.log('telegram fail', r.status, await r.text());
    if (r.status === 400) {
      const plain = String(text).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').slice(0, 4000);
      r = await send(plain, false);
    }
  }
  return r.ok;
}

/* ------------------------- MT5 / Exness data (EA push) -------------- */
const eaTok = (env) => env.EA_TOKEN || env.EA_SECRET || '';
const diagKey = (env) => env.DIAG_KEY || eaTok(env);
const authFail = () => new Response('forbidden: EA_TOKEN secret is not set on the Worker', { status: 403 });
const tokFail = () => new Response('forbidden: ?t= token does not match EA_TOKEN', { status: 403 });
function parseLoose(txt) {
  try { return JSON.parse(txt); } catch (e) { /* lenient form below */ }
  try { return JSON.parse(String(txt).replace(/[\u0000-\u001f]+/g, ' ').trim()); } catch (e) { return null; }
}
const okArr = (a, min) => Array.isArray(a) && a.length >= min && a.every((r) => Array.isArray(r) && r.length >= 5 && r.slice(0, 5).every((x) => isFinite(x)));

async function ingest(env, req, url, ctx) {
  if (!eaTok(env)) return authFail();
  if (url.searchParams.get('t') !== eaTok(env)) return tokFail();
  const txt = await req.text();
  if (txt.length > 250000) return new Response('too large', { status: 413 });
  const j = parseLoose(txt); if (!j) return new Response('bad json', { status: 400 });
  const key = String(j.key || '').toUpperCase();
  if (!SYMS[key] || !okArr(j.m5, 50) || !okArr(j.m15, 30)) return new Response('bad payload', { status: 400 });
  const rec = { rx: Date.now(), sym: String(j.sym || '').slice(0, 20), /* v1.2.1: off is clamped to a real timezone offset */ off: (Math.abs(+j.off) <= 14 * 3600 ? Math.round(+j.off || 0) : 0), bid: +j.bid, ask: +j.ask, m5: j.m5, m15: j.m15 };
  // DXY candles (optional) pushed by the EA together with the symbol
  if (okArr(j.dxy, 30)) rec.dxy = { sym: String(j.dxySym || 'DXY').slice(0, 16), m15: j.dxy.slice(-120) };
  try { await kput(env, 'exness:' + key, JSON.stringify(rec), 3600); }
  catch (e) { console.log('ingest KV put failed', String(e)); return new Response('kv write failed (Free plan: 1000 writes/day?): ' + String((e && e.message) || e).slice(0, 150), { status: 500 }); }
  if (rec.dxy) { try { await kput(env, 'dxy', JSON.stringify({ rx: rec.rx, off: rec.off, sym: rec.dxy.sym, m15: rec.dxy.m15 }), 7200); } catch (e) { console.log('dxy KV put failed', String(e)); } }
  if (ctx && !off(env.SIGNAL_ON_INGEST)) ctx.waitUntil(safe(() => signalJob(env, key, 'ingest')));
  return json({ ok: true });
}
async function getExness(env, key) {
  const raw = await kget(env, 'exness:' + key); if (!raw) return null;
  const r = JSON.parse(raw);
  const conv = (a) => a.map((x) => ({ t: (x[0] - r.off) * 1000, o: +x[1], h: +x[2], l: +x[3], c: +x[4] }));
  return { c5: conv(r.m5), c15: conv(r.m15), bid: r.bid, ask: r.ask, age: (Date.now() - r.rx) / 60000, sym: r.sym };
}
async function getDxy(env) {
  let ea = null;
  try { const raw = await kget(env, 'dxy'); if (raw) { const r = JSON.parse(raw); if (Date.now() - r.rx < 3 * 3600000) ea = { sym: r.sym, c15: r.m15.map((x) => ({ t: (x[0] - r.off) * 1000, o: +x[1], h: +x[2], l: +x[3], c: +x[4] })) }; } } catch (e) { ea = null; }
  const fr = await getCandles(env, 'DXY', 'm15', { mt5: ea ? { m15: ea.c15 } : null }).catch(() => null);
  const rec = fr && fr.candles ? { sym: fr.src === 'mt5' && ea ? ea.sym : 'DXY', c15: fr.candles, proxy: !!fr.proxy, src: fr.src === 'mt5' ? 'MT5 ' + ((ea && ea.sym) || 'DXY') + ' candles' : fr.src + ' candles' + (fr.proxy ? ' [proxy: ' + fr.proxy + ']' : '') } : null;
  let row = null;
  try { const raw = await kget(env, 'bias'); if (raw) { const b = JSON.parse(raw); if (Date.now() - b.rx < 3 * 3600000) row = (b.rows || [])[0] || null; } } catch (e) { row = null; }
  return dxyAnalyze(rec, row);
}

/* ---- full market picture of one symbol: EA push (if fresh) + API providers; M15 / H4 are derived by resampling ---- */
async function loadMarket(env, key) {
  const now = Date.now();
  const ea = await getExness(env, key).catch(() => null);
  const mt5 = ea && ea.age <= 12 ? { m5: ea.c5, m15: ea.c15 } : null;
  const spot = await getSpot(env, key, now).catch(() => null), ref = spot ? spot.price : null;
  const [r5, r60] = await Promise.all([getCandles(env, key, 'm5', { mt5, ref, now }), getCandles(env, key, 'h1', { ref, now })]);
  let c5 = r5.candles, c15 = null, src5 = r5.src, proxy = r5.proxy || '';
  if (c5) c15 = r5.src === 'mt5' ? ea.c15 : resample(c5, 900000, 300000);
  else if (ea) { c5 = ea.c5; c15 = ea.c15; src5 = 'mt5 (stale)'; }
  if (!c5) return { key, none: true, tried: r5.tried || [], spot };
  const c60 = r60.candles || resample(c15, 3600000, 900000), c240 = c60 && c60.length ? resample(c60, 14400000, 3600000) : null;
  const last = c5[c5.length - 1], age = (now - (last.t + 300000)) / 60000;
  return { key, c5, c15, c60, c240, src: { m5: src5, h1: r60.candles ? r60.src : 'resampled M15' }, proxy: proxy || (r60.proxy || ''), age, open: marketOpen(key, now), stale: age > 15 && marketOpen(key, now), spot, tried: r5.tried || [], tried60: r60.tried || [] };
}

/* ------------------------- analysis + message ----------------------- */
function analyzeKey(mk) {
  if (!mk || !mk.c5 || mk.c5.length < 50 || mk.c15.length < 30) return null;
  return analyzePA({ c5: mk.c5, c15: mk.c15, c60: mk.c60, c240: mk.c240 });
}
const CIR = (d) => (d > 0 ? '🟢' : d < 0 ? '🔴' : '🟡');
const trendWord = (d) => (d > 0 ? 'BULLISH' : 'BEARISH');
const COND = {
  'Bullish': ['🟢', 'BULLISH'], 'Bearish': ['🔴', 'BEARISH'], 'Reversal': ['🟣', 'REVERSAL'],
  'Breakout-up': ['🟢', 'BREAKOUT-UP ⬆️'], 'Breakout-down': ['🔴', 'BREAKOUT-DOWN ⬇️'], 'Choppy': ['🟠', 'CHOPPY'], 'Sideways': ['🟡', 'SIDEWAYS'], 'Range-bound': ['🔵', 'RANGE-BOUND'],
};
const dirWord = (d) => (d > 0 ? 'LONG ⬆️ BULLISH' : d < 0 ? 'SHORT ⬇️ BEARISH' : 'NEUTRAL');
const lsLines = (a) => `   ${CIR(a.longTerm.dir)} Long-term: <b>${dirWord(a.longTerm.dir)}</b> <i>(${a.longTerm.from})</i>\n   ${CIR(a.shortTerm.dir)} Short-term: <b>${dirWord(a.shortTerm.dir)}</b> <i>(${a.shortTerm.from})</i>`;
const srcLine = (mk) => (mk && mk.src ? `📡 Data: <b>${esc(mk.src.m5)}</b> (M5) + <b>${esc(mk.src.h1)}</b> (H1)${mk.proxy ? ' ⚠️ <i>proxy: ' + esc(mk.proxy) + '</i>' : ''}${mk.spot ? ` | spot <code>${Number(mk.spot.price).toFixed(2)}</code> <i>(${esc(mk.spot.srcs[0])})</i>` : ''}` : '');
const EVN = { BOS: 'BOS (structure break)', CHoCH: 'CHoCH (trend change)', BREAKOUT: 'Range breakout' };

function reportText(env, key, a, dx) {
  const n = symName(env, key), L = [];
  const t = a.tf;
  L.push(`M5 স্ট্রাকচার: ${esc(t.m5.label)}; M15: ${esc(t.m15.label)}${t.h1 ? '; H1: ' + esc(t.h1.label) : ''}।`);
  if (a.ev) L.push(`${a.ev.back === 0 ? 'এইমাত্র' : a.ev.back + ' ক্যান্ডেল আগে'} <b>${esc(EVN[a.ev.type])}</b> ${a.ev.dir > 0 ? 'উপরে' : 'নিচে'} (লেভেল ${px(key, a.ev.level)}) — ক্লোজ ভিত্তিক নিশ্চিতকরণ।`);
  const f = a.forecast;
  if (f.dir) L.push(`দাম ${f.dir > 0 ? 'উপরে' : 'নিচে'} যাওয়ার সম্ভাবনা বেশি; লক্ষ্য ${px(key, f.target)} (${f.targetKind}); ${px(key, f.invalid)} ${f.dir > 0 ? 'নিচে' : 'উপরে'} ক্লোজ করলে এই ধারণা বাতিল।`);
  else L.push(`স্পষ্ট দিক নেই — রেঞ্জ ${px(key, a.range.lo)} – ${px(key, a.range.hi)}; ব্রেকআউটের ক্লোজের জন্য অপেক্ষা।`);
  if (a.cond === 'Choppy') L.push('⚠️ বাজার choppy (ক্যান্ডেল ওভারল্যাপ বেশি) — ছোট লট/সতর্কতা।');
  if (a.cond === 'Range-bound' && a.range.bound) L.push(`🔵 Range-bound: সাপোর্ট ${px(key, a.range.lo)} ও রেজিস্ট্যান্স ${px(key, a.range.hi)} বারবার (${a.range.bound.bots}/${a.range.bound.tops} বার) টেস্ট হয়েছে — প্রান্তে প্রতিক্রিয়া, ক্লোজ ভেঙে বেরোলে Breakout।`);
  if (a.cond === 'Sideways') L.push('🟡 Sideways: দাম ছোট পরিসরে ধীরে চলছে, স্পষ্ট সাপোর্ট/রেজিস্ট্যান্স টেস্ট নেই — ব্রেকআউট ক্লোজের অপেক্ষা।');
  if (f.dir && a.trend !== f.dir) L.push(`⚠️ বড় ট্রেন্ডের (${trendWord(a.trend)}) বিপরীতে ছোট মুভ — counter-trend, সতর্ক থাকুন।`);
  if (dx.ok && dx.dir) { const good = (key === 'XAU' || key === 'BTC') && ((dx.dir < 0 && f.dir > 0) || (dx.dir > 0 && f.dir < 0)); if (f.dir) L.push(`DXY ${dx.dir > 0 ? 'শক্তিশালী' : 'দুর্বল'} → ${n}-এর জন্য ${good ? 'সহায়ক ✔' : 'বিপরীত চাপ ✖'}।`); }
  L.push(`Confidence: <b>${f.conf}</b> (${f.align}/3 টাইমফ্রেম একমত)।`);
  return L.join('\n');
}

export function buildMsg(env, key, a, dx, opts = {}) {
  const sy = SYMS[key], n = symName(env, key), P = (v) => px(key, v), lot = env[sy.lot] || '-';
  const [cc, cw] = COND[a.cond] || ['⚪', a.cond.toUpperCase()];
  const p = a.plan, f = a.forecast;
  let head;
  if (opts.signal && a.ev) head = `${CIR(a.ev.dir)} <b>${a.ev.dir > 0 ? 'BUY' : 'SELL'} SIGNAL</b> — ${esc(EVN[a.ev.type])}`;
  else head = '📊 <b>Analysis</b>';
  let t = `${sy.icon} <b>${esc(n)}</b> • M5 • ${head}\n⏰ ${bdt(a.t + 300000)} | দাম <code>${P(a.close)}</code>\n━━━━━━━━━━━━━━\n`;
  t += `1️⃣ <b>Market Trend:</b> ${CIR(a.trend)} <b>${trendWord(a.trend)}</b>\n`;
  t += `2️⃣ <b>Market Condition:</b> ${cc} <b>${cw}</b>\n`;
  const sideW = p.side > 0 ? 'BUY' : 'SELL';
  t += `3️⃣ <b>Plan ${CIR(p.side)} ${sideW}</b> (লট ${esc(lot)})${opts.signal ? '' : ' <i>— সিগন্যাল নয়, শুধু প্ল্যান</i>'}\n`;
  t += `   📍 Entry (market): <code>${P(p.entry)}</code>${p.retest ? `\n   📍 Entry (retest): <code>${P(p.retest)}</code> → <code>${P(p.entry)}</code>` : ''}\n`;
  t += `   🔴 SL: <code>${P(p.sl)}</code>\n   🟢 TP1: <code>${P(p.tp1)}</code>\n   🟢 TP2: <code>${P(p.tp2)}</code>\n   🟢 TP3: <code>${P(p.tp3)}</code>\n`;
  t += `4️⃣ <b>Forecast Price Direction:</b> ${f.dir ? `${CIR(f.dir)} <b>${f.dir > 0 ? 'UP ⬆️' : 'DOWN ⬇️'}</b> → <code>${P(f.target)}</code>` : '🟡 <b>WAIT / RANGE</b>'}\n`;
  t += `5️⃣ <b>DXY Direction:</b> ${dx.ok ? `${CIR(dx.dir)} <b>${dx.dir > 0 ? 'BULLISH ⬆️' : dx.dir < 0 ? 'BEARISH ⬇️' : 'FLAT'}</b>${dx.price ? ` @ <code>${Number(dx.price).toFixed(3)}</code>` : ''} <i>(${esc(dx.why)})</i>` : '⚪ <i>MT5 থেকে DXY ডেটা আসেনি</i>'}\n`;
  t += `6️⃣ <b>Forecast Report:</b>\n${reportText(env, key, a, dx)}\n`;
  t += `7️⃣ <b>Long-term Trend / Short-term Trend:</b>\n${lsLines(a)}\n`;
  if (opts.mk) t += srcLine(opts.mk) + '\n';
  t += '━━━━━━━━━━━━━━\n<i>Price Action only — কোনো indicator নেই। শিক্ষামূলক, আর্থিক পরামর্শ নয়।</i>';
  return t;
}

/* ------------------------------ signal job -------------------------- */
const arrow = (d) => (d > 0 ? '⬆️' : d < 0 ? '⬇️' : '➖');
function changeMsg(env, key, a, mk, parts) {
  const sy = SYMS[key], [cc, cw] = COND[a.cond] || ['⚪', a.cond.toUpperCase()];
  return `${sy.icon} 🔄 <b>${esc(symName(env, key))}</b> • M5 • বাজারের অবস্থা বদলেছে\n⏰ ${bdt(a.t + 300000)} | দাম <code>${px(key, a.close)}</code>\n${parts.join('\n')}\n━━━━━━━━━━━━━━\n2️⃣ Condition: ${cc} <b>${cw}</b>${a.cond === 'Range-bound' && a.range.bound ? ` <i>(${px(key, a.range.lo)} – ${px(key, a.range.hi)})</i>` : ''}\n1️⃣ Market Trend: ${CIR(a.trend)} <b>${trendWord(a.trend)}</b>\n${lsLines(a)}\n${srcLine(mk)}`;
}
/* condition (confirmed on 2 consecutive runs, no flapping) and long-term direction changes; KV is written only when something changes */
async function watchChange(env, key, a, mk) {
  let st = null; try { st = JSON.parse((await kget(env, 'cond:' + key)) || 'null'); } catch (e) { st = null; }
  const cur = { c: a.cond, lt: a.longTerm.dir };
  if (!st) { await kput(env, 'cond:' + key, JSON.stringify({ c: cur.c, lt: cur.lt, p: '' }), 14 * 86400); return false; }
  const parts = []; let dirty = false;
  if (cur.c !== st.c) {
    if (st.p === cur.c) {
      const ev = /^(Breakout|Reversal)/.test(st.c) && /^(Bullish|Bearish)$/.test(cur.c);      // event cooling down into the trend: not news
      if (!ev) parts.push(`📌 ${esc((COND[st.c] || ['', st.c])[1])} → <b>${esc((COND[cur.c] || ['', cur.c])[1])}</b>`);
      st = { ...st, c: cur.c, p: '' }; dirty = true;
    } else { st = { ...st, p: cur.c }; dirty = true; }
  } else if (st.p) { st = { ...st, p: '' }; dirty = true; }
  if (cur.lt !== st.lt) { parts.push(`📌 Long-term trend: <b>${dirWord(st.lt)}</b> → <b>${dirWord(cur.lt)}</b>`); st = { ...st, lt: cur.lt }; dirty = true; }
  if (dirty) await kput(env, 'cond:' + key, JSON.stringify(st), 14 * 86400);
  if (!parts.length) return false;
  await tg(env, changeMsg(env, key, a, mk, parts));
  return true;
}
/* every data source failed -> one alert, and one recovery message (KV written only on change) */
async function feedWatch(env, key, bad, mk) {
  if (off(env.FEED_WATCH, false)) return;
  let st = null; try { st = JSON.parse((await kget(env, 'fwatch:' + key)) || 'null'); } catch (e) { st = null; }
  if (bad && !(st && st.down)) {
    await kput(env, 'fwatch:' + key, JSON.stringify({ down: true, at: Date.now() }), 7 * 86400);
    await tg(env, `🚨 ${noData(env, key, mk)}`);
  } else if (!bad && st && st.down) {
    await kput(env, 'fwatch:' + key, JSON.stringify({ down: false, at: Date.now() }), 7 * 86400);
    await tg(env, `✅ <b>${esc(symName(env, key))}</b> — ডেটা সোর্স আবার কাজ করছে (${esc(mk.src.m5)}).`);
  }
}
async function signalJob(env, key, why = 'cron') {
  const mk = await loadMarket(env, key).catch((e) => { console.log('loadMarket', key, String((e && e.message) || e)); return null; });
  if (!mk) return;
  if (mk.none) { if (marketOpen(key)) await feedWatch(env, key, true, mk); return; }
  await feedWatch(env, key, false, mk);
  if (mk.stale) return;                                   // stale data while the market is open: nothing new to say
  const a = analyzeKey(mk); if (!a) return;
  const dx = await getDxy(env);
  // the first close beyond the structure level = the earliest possible signal (no cool-down: every new event is sent)
  const ev = a.ev && a.ev.back <= 1 ? a.ev : null;
  if (ev) {
    const id = `${ev.type}:${ev.dir}:${ev.t}`;
    const prev = await kget(env, 'sig:' + key);
    if (prev !== id) {
      await kput(env, 'sig:' + key, id, 7 * 86400);
      await watchChange(env, key, a, mk).catch(() => false);                          // keep the stored state in sync, the signal message already says it all
      const tpx = trendPips(env, key, a), tmin = +(env.TREND_MIN_PIPS ?? 20), tmax = +(env.TREND_MAX_PIPS ?? 500);   // v1.4: only a 20..500 pip trend
      if (tpx === null || tpx < tmin || tpx > tmax) { console.log(key, 'no', tmin + '-' + tmax, 'pip trend:', tpx === null ? 'n/a' : tpx.toFixed(0) + ' pips'); return; }
      const sk = sigSessKey(env, key), sc = +((await kget(env, sk)) || 0), smax = Math.max(1, +(env.SIG_PER_SESSION ?? 3));   // v1.3: max 3 REAL signals per session per symbol
      if (sc >= smax) { console.log(key, 'session signal limit', sc, '/', smax); return; }
      const sent = await tg(env, buildMsg(env, key, a, dx, { signal: true, mk }), undefined, 'signal');
      if (sent) { await kput(env, sk, sc + 1, 172800); await kput(env, 'lastsig', String(Date.now()), 3600); }
      return;
    }
  }
  const changed = off(env.COND_ALERTS) ? false : await watchChange(env, key, a, mk).catch((e) => { console.log('watchChange', String(e)); return false; });
  const every = +(env.REPORT_EVERY_MIN ?? 60);
  if (!changed && every > 0 && why !== 'ingest') {
    const last = +((await kget(env, 'rep:' + key)) || 0);
    if (Date.now() - last >= every * 60000 - 30000) {
      await kput(env, 'rep:' + key, Date.now(), 86400);
      await tg(env, buildMsg(env, key, a, dx, { signal: false, mk }));
    }
  }
}
const noData = (env, key, mk) => `${SYMS[key].icon} <b>${esc(symName(env, key))}</b>\nকোনো সোর্স থেকে ডেটা পাওয়া যায়নি।\n` + ((mk && mk.tried) || []).map((t) => `• ${esc(t.name)}: ${esc(t.err || 'ok')}`).join('\n') + `\n\nAPI key (TWELVEDATA_API_KEY / MASSIVE_API_KEY / FINNHUB_API_KEY) দিন বা /sources দিয়ে পরীক্ষা করুন।`;
async function analysisFor(env, key) {
  const mk = await loadMarket(env, key).catch(() => null);
  if (!mk || mk.none) return noData(env, key, mk);
  const a = analyzeKey(mk);
  if (!a) return `${SYMS[key].icon} <b>${esc(symName(env, key))}</b>\nবিশ্লেষণের জন্য যথেষ্ট ক্যান্ডেল নেই।`;
  const stale = mk.age > 15 ? `⚠️ <i>ডেটা ${Math.round(mk.age)} মিনিট আগের${mk.open ? '' : ' (বাজার বন্ধ)'}</i>\n` : '';
  return stale + buildMsg(env, key, a, await getDxy(env), { signal: !!(a.ev && a.ev.back === 0), mk });
}
async function trendSummary(env) {
  const out = [];
  for (const key of ['XAU', 'BTC']) {
    const mk = await loadMarket(env, key).catch(() => null), a = mk && !mk.none ? analyzeKey(mk) : null;
    if (!a) { out.push(`${SYMS[key].icon} <b>${esc(symName(env, key))}</b>: ডেটা নেই`); continue; }
    const [cc, cw] = COND[a.cond] || ['⚪', a.cond.toUpperCase()];
    out.push(`${SYMS[key].icon} <b>${esc(symName(env, key))}</b> <code>${px(key, a.close)}</code>\n${cc} Condition: <b>${cw}</b>${a.cond === 'Range-bound' && a.range.bound ? ` <i>(${px(key, a.range.lo)} – ${px(key, a.range.hi)})</i>` : ''}\n${CIR(a.trend)} Market Trend: <b>${trendWord(a.trend)}</b>\n${lsLines(a)}\n${srcLine(mk)}`);
  }
  return out.join('\n━━━━━━━━━━━━━━\n') + '\n<i>Price Action only — আর্থিক পরামর্শ নয়।</i>';
}
async function sourcesReport(env) {
  const L = ['📡 <b>Data sources</b>'];
  L.push(`Order XAU: <code>${esc(feedOrder(env, 'XAU').join(' > '))}</code>`);
  L.push(`Order BTC: <code>${esc(feedOrder(env, 'BTC').join(' > '))}</code>`);
  L.push(`Keys: twelvedata ${env.TWELVEDATA_API_KEY ? '✔' : '✖'} | massive ${env.MASSIVE_API_KEY || env.POLYGON_API_KEY ? '✔' : '✖'} | finnhub ${env.FINNHUB_API_KEY ? '✔' : '✖'} | okx/kraken/biquote/gold-api: no key`);
  const ea = await Promise.all(['XAU', 'BTC'].map((k) => getExness(env, k).catch(() => null)));
  L.push(`MT5/Exness EA: XAU ${ea[0] ? Math.round(ea[0].age) + ' min ago' : '✖'} | BTC ${ea[1] ? Math.round(ea[1].age) + ' min ago' : '✖'}`);
  for (const key of ['XAU', 'BTC']) {
    const rows = await probeAll(env, key, 'm5'), sp = await getSpot(env, key).catch(() => null);
    L.push(`\n${SYMS[key].icon} <b>${esc(symName(env, key))}</b> M5${sp ? ` — spot ${Number(sp.price).toFixed(2)} (${esc(sp.srcs.join(', '))})` : ''}`);
    for (const r of rows) L.push(r.ok ? `✔ ${r.name}: ${r.bars} bars, ${Number(r.price).toFixed(2)}, ${r.ageMin} min old${r.proxy ? ' ⚠️ ' + esc(r.proxy) : ''}` : `✖ ${r.name}: ${esc(r.err)}`);
  }
  return L.join('\n');
}

/* ------------------------------ EA endpoints ------------------------ */
async function eaConfig(env, url) {
  if (eaTok(env) && url.searchParams.get('t') !== eaTok(env)) return new Response('forbidden', { status: 403 });
  const manualOff = off(env.TRADING_ENABLED);
  const sy = String(url.searchParams.get('sym') || '').toUpperCase();
  const k = symKey(sy);
  const body = { trading: !manualOff, pause: manualOff, reason: manualOff ? 'manual switch (TRADING_ENABLED=false)' : '', sym: sy, ver: env.BOT_VERSION || '1.0', advOk: false };
  if (k && +env[SYMS[k].lot] > 0) body.lot = +env[SYMS[k].lot];
  return json(body);
}
async function biasIn(env, req, url) {
  if (!eaTok(env)) return authFail();
  if (url.searchParams.get('t') !== eaTok(env)) return tokFail();
  const txt = await req.text();
  if (txt.length > 20000) return new Response('too large', { status: 413 });
  const j = parseLoose(txt); if (!j || !Array.isArray(j.rows) || !j.rows.length) return new Response('bad payload', { status: 400 });
  const rows = j.rows.slice(0, 6).map((r) => ({ n: String(r.n || '').slice(0, 16), v: Array.isArray(r.v) ? r.v.slice(0, 6).map((x) => +x) : [] }));
  const now = Date.now();
  let old = null; try { old = JSON.parse((await kget(env, 'bias')) || 'null'); } catch (e) { old = null; }
  if (old && now - old.rx < 240000) return json({ ok: true, skipped: 'fresh' });          // KV write budget
  try { await kput(env, 'bias', JSON.stringify({ rx: now, sym: String(j.sym || '').slice(0, 20), rows }), 7200); }
  catch (e) { return new Response('kv write failed: ' + String((e && e.message) || e).slice(0, 150), { status: 500 }); }
  return json({ ok: true });
}
const notifyHits = new Map();
async function notifyIn(env, req, url) {
  if (!eaTok(env)) return authFail();
  if (url.searchParams.get('t') !== eaTok(env)) return tokFail();
  const txt = await req.text();
  if (txt.length > 20000) return new Response('too large', { status: 413 });
  const j = parseLoose(txt); if (!j) return new Response('bad json', { status: 400 });
  const html = j.html === true, m = String(j.text || '').slice(0, html ? 3900 : 3600);
  if (!m) return new Response('empty', { status: 400 });
  const minute = Math.floor(Date.now() / 60000), n = (notifyHits.get(minute) || 0) + 1;
  notifyHits.clear(); notifyHits.set(minute, n);
  if (n > 30) return new Response('rate limited', { status: 429 });
  const lastSig = +((await kget(env, 'lastsig')) || 0), relayKind = (j.p === 1 || j.p === true) && Date.now() - lastSig > 10 * 60000 ? 'signal' : 'info';   // v1.4
  const ok = await tg(env, html ? m : '🔔 <b>EA</b> ' + esc(m), undefined, relayKind);
  return json({ ok: !!ok }, ok ? 200 : 502);
}
async function heartbeatIn(env, req) {
  const dk = diagKey(env);
  if (!dk) return new Response('forbidden: DIAG_KEY (or EA_TOKEN) secret is not set on the Worker', { status: 403 });
  if (req.headers.get('x-ea-key') !== dk) return new Response('forbidden: X-EA-Key does not match DIAG_KEY', { status: 403 });
  const txt = await req.text();
  if (txt.length > 8000) return new Response('too large', { status: 413 });
  const j = parseLoose(txt); if (!j) return new Response('bad json', { status: 400 });
  const key = symKey(j.sym); if (!key) return new Response('bad payload', { status: 400 });
  const problems = Math.max(0, Math.round(+j.problems || 0)), summary = j.summary === true, now = Date.now();
  const text = String(j.text || '').slice(0, 1800);
  const sig = hash(text.split('\n').filter((l) => l.startsWith('- ')).join('|'));
  let prev = null; try { prev = JSON.parse((await kget(env, 'hb:' + key)) || 'null'); } catch (e) { prev = null; }
  const sy = SYMS[key], nm = symName(env, key);
  let msg = '';
  if (problems > 0 && (!prev || prev.sig !== sig || now - (prev.alertAt || 0) >= 3600000)) msg = `${sy.icon} 🩺 <b>EA সমস্যা — ${esc(nm)}</b>\n<pre>${esc(text)}</pre>`;
  else if (problems === 0 && prev && prev.problems > 0) msg = `${sy.icon} ✅ <b>EA সমস্যা মিটেছে — ${esc(nm)}</b>\n<pre>${esc(text)}</pre>`;
  else if (summary) msg = `${sy.icon} 🩺 <b>EA সামারি — ${esc(nm)}</b> (bid ${esc(String(j.bid))})\n<pre>${esc(text)}</pre>`;
  const rec = { t: now, problems, sig, alertAt: msg && problems > 0 ? now : ((prev && prev.alertAt) || 0) };
  if (!prev || prev.sig !== sig || prev.problems !== problems || !!msg || now - prev.t >= 3600000) { try { await kput(env, 'hb:' + key, JSON.stringify(rec), 2 * 86400); } catch (e) { console.log('hb KV put failed', String(e)); } }
  const sent = msg ? await tg(env, msg) : null;
  return json({ ok: true, notified: sent === null ? false : !!sent });
}
async function execIn(env, req, url, ctx) {
  if (!eaTok(env)) return authFail();
  if (url.searchParams.get('t') !== eaTok(env)) return tokFail();
  const txt = await req.text();
  if (txt.length > 1500) return new Response('too large', { status: 413 });
  let j; try { j = JSON.parse(txt); } catch (e) { return new Response('bad json', { status: 400 }); }
  const key = j.key === 'BTC' ? 'BTC' : j.key === 'XAU' ? 'XAU' : '';
  const ty = ['entry', 'exit', 'reject'].includes(j.ty) ? j.ty : '';
  if (!key || !ty) return new Response('bad payload', { status: 400 });
  const n = (x) => (isFinite(+x) ? +x : 0);
  const e = { t: Date.now(), ty, dir: n(j.dir), req: n(j.req), fill: n(j.fill), slip: n(j.slip), sp: n(j.sp), lat: n(j.lat), sl: n(j.sl), cl: n(j.cl), ret: n(j.ret), ctx: String(j.ctx || '').slice(0, 60) };
  let arr = []; try { arr = JSON.parse((await kget(env, 'exec:' + key)) || '[]'); } catch (x) { arr = []; }
  arr.push(e); if (arr.length > 200) arr = arr.slice(-200);
  let kvErr = '';
  try { await kput(env, 'exec:' + key, JSON.stringify(arr), 60 * 86400); } catch (x) { kvErr = String((x && x.message) || x).slice(0, 150); }
  if (ty === 'entry' && ctx) ctx.waitUntil(safe(() => tg(env, `${SYMS[key].icon} ✅ <b>Entry placed — ${esc(symName(env, key))}</b> ${e.dir > 0 ? '🟢 BUY' : '🔴 SELL'} @ <code>${px(key, e.fill)}</code> | slippage ${e.slip.toFixed(3)} | latency ${Math.round(e.lat)}ms${e.ctx ? '\n<i>' + esc(e.ctx) + '</i>' : ''}`, undefined, 'info')));
  if (kvErr) return new Response('kv write failed: ' + kvErr, { status: 500 });
  return json({ ok: true });
}

/* ---- EA watchdog (cron): the MT5 feed stopped -> EA / MT5 / internet is down ---- */
async function eaWatch(env, now = new Date()) {
  if (!eaTok(env) || /^(off|0|false)$/i.test(String(env.EA_WATCH_MIN || ''))) return;
  const limit = Math.max(10, +(env.EA_WATCH_MIN || 20));
  for (const k of ['XAU', 'BTC']) {
    if (k === 'XAU' && !(goldOpen(now) && goldOpen(new Date(now.getTime() - 30 * 60000)))) continue;
    const ex = await getExness(env, k).catch(() => null), age = ex ? ex.age : Infinity;
    let st = null; try { st = JSON.parse((await kget(env, 'ewatch:' + k)) || 'null'); } catch (e) { st = null; }
    if (age > limit && !(st && st.down)) {
      await kput(env, 'ewatch:' + k, JSON.stringify({ down: true, at: now.getTime() }), 7 * 86400);
      await tg(env, `🚨 <b>${esc(symName(env, k))} — MT5 EA-র ডেটা আসছে না</b>\n${ex ? `শেষ ডেটা ${Math.round(age)} মিনিট আগে` : 'কোনো ডেটা নেই'} (সীমা ${limit} মিনিট)।\nMT5 চালু আছে কিনা, EA চার্টে আছে কিনা ও Allow WebRequest ঠিক আছে কিনা দেখুন।`, undefined, 'signal');
    } else if (age <= 10 && st && st.down) {
      await kput(env, 'ewatch:' + k, JSON.stringify({ down: false, at: now.getTime() }), 7 * 86400);
      await tg(env, `✅ <b>${esc(symName(env, k))}</b> — MT5 EA-র ডেটা আবার আসছে।`, undefined, 'signal');
    }
  }
}

/* ----------------------- Telegram commands -------------------------- */
const CMD_LIST = [
  { command: 'trend', description: 'Condition + Long/Short trend (XAU, BTC)' },
  { command: 'smc', description: 'XAU + BTC Price Action বিশ্লেষণ (রঙিন)' },
  { command: 'xau', description: 'XAUUSDc বিশ্লেষণ' },
  { command: 'btc', description: 'BTCUSDc বিশ্লেষণ' },
  { command: 'dxy', description: 'DXY দিক (MT5 ডেটা)' },
  { command: 'sources', description: 'Data source / API status' },
  { command: 'exec', description: 'Execution quality' },
  { command: 'status', description: 'Bot status' },
];
async function hbAge(env, k) {
  try { const r = JSON.parse((await kget(env, 'hb:' + k)) || 'null'); if (!r) return '✖ নেই'; return `${Math.round((Date.now() - r.t) / 60000)} মিনিট আগে${r.problems ? ` ⚠️ ${r.problems} সমস্যা` : ''}`; } catch (e) { return '✖ নেই'; }
}
async function command(env, text) {
  const cmd = text.split(/[\s@]/)[0];
  if (cmd === '/trend' || cmd === '/long' || cmd === '/short') return tg(env, await trendSummary(env));
  if (cmd === '/sources') return tg(env, await sourcesReport(env));
  if (cmd === '/news' || cmd === '/calendar') {
    try {
      const ev = await getCalendar(env);
      if (!ev.length) return tg(env, '📅 <b>High-impact news (US, EU, GB, TR)</b>\nকোনো ইভেন্ট পাওয়া যায়নি');
      return tg(env, '📅 <b>High-impact news (US, EU, GB, TR)</b>\n' + ev.map((e) => `• ${esc(e.time)} ${esc(e.country)} — ${esc(e.title)}${e.forecast !== '' ? ` | F ${esc(e.forecast)}` : ''}${e.previous !== '' ? ` | P ${esc(e.previous)}` : ''}${e.actual !== '' ? ` | A ${esc(e.actual)}` : ''}`).join('\n'));
    } catch (x) { return tg(env, '📅 calendar: ' + esc(x.message || x)); }
  }
  if (cmd === '/xau') return tg(env, await analysisFor(env, 'XAU'));
  if (cmd === '/btc') return tg(env, await analysisFor(env, 'BTC'));
  if (cmd === '/smc' || cmd === '/signal' || cmd === '/start') { await tg(env, await analysisFor(env, 'XAU')); return tg(env, await analysisFor(env, 'BTC')); }
  if (cmd === '/dxy') {
    const d = await getDxy(env);
    return tg(env, d.ok ? `💵 <b>DXY</b> ${CIR(d.dir)} <b>${d.dir > 0 ? 'BULLISH ⬆️ (Gold/BTC-তে চাপ)' : d.dir < 0 ? 'BEARISH ⬇️ (Gold/BTC-র জন্য সহায়ক)' : 'FLAT'}</b>${d.price ? `\nদাম <code>${Number(d.price).toFixed(3)}</code>` : ''}\n<i>${esc(d.why)} — ${esc(d.src)}</i>` : '💵 DXY ডেটা MT5 থেকে আসেনি (EA-তে DXY/USDX সিম্বল Market Watch-এ থাকতে হবে)।');
  }
  if (cmd === '/exec') { for (const key of ['XAU', 'BTC']) { let ev = []; try { ev = JSON.parse((await kget(env, 'exec:' + key)) || '[]'); } catch (x) { ev = []; } await tg(env, execMsg(key, ev, esc, '')); } return; }
  if (cmd === '/status') {
    const age = async (k) => { const e = await getExness(env, k).catch(() => null); return e ? `${Math.round(e.age)} মিনিট আগে` : '✖ নেই'; };
    return tg(env, `✅ <b>${esc(env.TELEGRAM_BOT_NAME || 'Trend23_Signals')}</b> চালু — ${esc(env.BOT_NAME || 'trend23-signals-smc-31')} (v${esc(env.BOT_VERSION || '1.0')})\n⏱ Timeframe ${esc(env.TIMEFRAME || '5min')} | Interval ${esc(env.INTERVAL || '5min')} | Lot ${esc(symName(env, 'XAU'))} ${esc(env.XAU_LOT_SIZE || '-')} / ${esc(symName(env, 'BTC'))} ${esc(env.BTC_LOT_SIZE || '-')}\nTelegram ✔ | KV ${(env.Trend23_Signals_KV || env.STATE) ? '✔' : '✖ (memory)'}\nData order: ${esc(feedOrder(env, 'XAU').join(' > '))}\nMT5/Exness EA (ঐচ্ছিক): XAU ${await age('XAU')} | BTC ${await age('BTC')}\nEA heartbeat: XAU ${await hbAge(env, 'XAU')} | BTC ${await hbAge(env, 'BTC')}\nস্ট্র্যাটেজি: Price Action (HH/HL – LH/LL), কোনো indicator নেই`);
  }
  return tg(env, '🤖 <b>Trend23_Signals</b>\n/smc — XAU + BTC বিশ্লেষণ\n/xau — XAUUSDc\n/btc — BTCUSDc\n/trend — Condition + Long/Short trend\n/sources — API ডেটা সোর্স\n/dxy — DXY দিক\n/exec — execution quality\n/status — বট অবস্থা');
}
async function onUpdate(env, u) {
  const m = u.message || u.edited_message;
  if (!m || !m.text || !m.chat) return;
  const chat = String(m.chat.id), text = m.text.trim();
  const allowed = String(env.TELEGRAM_CHAT_ID || '').trim();
  if (!allowed || chat !== allowed) {
    if (text.startsWith('/')) await tg(env, `⛔ এই chat অনুমোদিত নয়।\nআপনার chat id: <code>${esc(chat)}</code>\nএটাই <b>TELEGRAM_CHAT_ID</b> secret-এ দিয়ে আবার deploy করুন।`, chat);
    return;
  }
  if (!text.startsWith('/') && m.chat.type !== 'private') return;
  try { await command({ ...env, __reply: true }, text.toLowerCase()); }   // v1.3: replies to your own commands are not counted in the daily cap
  catch (e) { console.log('command error', text, (e && e.stack) || String(e)); await tg(env, `⚠️ <code>${esc(text.split(/\s/)[0])}</code> চালাতে সমস্যা:\n${esc(String((e && e.message) || e).slice(0, 300))}`, chat); }
}

/* ------------------------------ admin ------------------------------- */
async function admin(env, url) {
  if (!env.WEBHOOK_SECRET || url.searchParams.get('k') !== env.WEBHOOK_SECRET) return new Response(url.pathname === '/health' ? 'trend23-signals-smc-31 ok' : 'forbidden', { status: url.pathname === '/health' ? 200 : 403 });
  const out = { version: env.BOT_VERSION || '1.0', bot: env.BOT_NAME || 'trend23-signals-smc-31', telegramBot: env.TELEGRAM_BOT_NAME || '', secrets: { TELEGRAM_BOT_TOKEN: !!env.TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID: !!env.TELEGRAM_CHAT_ID, WEBHOOK_SECRET: true, EA_TOKEN: !!eaTok(env), DIAG_KEY: !!env.DIAG_KEY }, kv: !!(env.Trend23_Signals_KV || env.STATE), strategy: 'price action only (no indicators)' };
  for (const k of ['XAU', 'BTC']) { const e = await getExness(env, k).catch(() => null); (out.mt5Feed = out.mt5Feed || {})[k] = e ? `${Math.round(e.age)} min ago (${e.sym})` : 'NO DATA - EA has not pushed (check EA Experts log)'; }
  for (const k of ['XAU', 'BTC']) (out.eaHeartbeat = out.eaHeartbeat || {})[k] = await hbAge(env, k);
  const d = await getDxy(env).catch(() => ({ ok: false })); out.dxy = d.ok ? `${d.dir > 0 ? 'bullish' : d.dir < 0 ? 'bearish' : 'flat'} (${d.src})` : 'no data';
  out.feeds = { order: feedOrder(env, 'XAU'), keys: { TWELVEDATA_API_KEY: !!env.TWELVEDATA_API_KEY, MASSIVE_API_KEY: !!(env.MASSIVE_API_KEY || env.POLYGON_API_KEY), FINNHUB_API_KEY: !!env.FINNHUB_API_KEY }, keyless: ['okx', 'kraken', 'biquote.io', 'gold-api.com'] };
  out.tradingSwitch = off(env.TRADING_ENABLED) ? 'OFF (EA gets trading:false)' : 'ON';

  const res = () => new Response(JSON.stringify(out, null, 2), { headers: { 'content-type': 'application/json' } });
  if (!env.TELEGRAM_BOT_TOKEN) { out.problem = 'TELEGRAM_BOT_TOKEN secret নেই — GitHub Secrets যোগ করে আবার deploy করুন'; return res(); }
  const api = (method, body) => fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json()).catch((e) => ({ ok: false, description: String(e) }));
  const want = `${url.origin}/tg/${env.WEBHOOK_SECRET}`;
  if (url.pathname === '/setwebhook') {
    const a = await api('setWebhook', { url: want, allowed_updates: ['message', 'edited_message'] });
    const b = await api('setMyCommands', { commands: CMD_LIST });
    out.setWebhook = a.ok ? 'ok' : a.description; out.setMyCommands = b.ok ? 'ok' : b.description;
  }
  const wi = await api('getWebhookInfo');
  if (wi.ok && wi.result) {
    const r = wi.result;
    out.webhook = { registered: !!r.url, pointsToThisWorker: r.url === want, pending: r.pending_update_count, lastError: r.last_error_message || null };
    if (!r.url) out.problem = 'Webhook নিবন্ধিত নয় — /setwebhook?k=... খুলুন';
    else if (r.url !== want) out.problem = 'Webhook অন্য URL-এ আছে — /setwebhook?k=... খুলে ঠিক করুন';
  } else out.webhook = wi.description || 'getWebhookInfo failed';
  return res();
}

/* ------------------------------ entry ------------------------------- */
async function run(env, when, cron) {
  const norm = (x) => String(x || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const cXau = norm(env.CRON_XAU || '*/5 * * * mon-fri'), cBtc = norm(env.CRON_BTC || '*/5 * * * *'), c = norm(cron);
  const isXau = c === cXau, isBtc = c === cBtc, jobs = [];
  if (isXau || (!isXau && !isBtc)) jobs.push(safe(() => signalJob(env, 'XAU', 'cron')));
  if (isBtc || (!isXau && !isBtc)) { jobs.push(safe(() => signalJob(env, 'BTC', 'cron'))); jobs.push(safe(() => eaWatch(env, when))); }
  await Promise.all(jobs);
}
export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(run(env, new Date(event.scheduledTime), event.cron)); },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'POST' && url.pathname.startsWith('/tg/')) {
      if (!env.WEBHOOK_SECRET || url.pathname !== `/tg/${env.WEBHOOK_SECRET}`) return new Response('forbidden', { status: 403 });
      const u = await req.json().catch(() => ({}));
      ctx.waitUntil(safe(() => onUpdate(env, u)));
      return new Response('ok');
    }
    if (req.method === 'GET' && (url.pathname === '/setwebhook' || url.pathname === '/health')) return admin(env, url);
    if (req.method === 'POST' && url.pathname === '/ingest') return ingest(env, req, url, ctx);
    if (req.method === 'POST' && url.pathname === '/notify') return notifyIn(env, req, url);
    if (req.method === 'POST' && url.pathname === '/exec') return execIn(env, req, url, ctx);
    if (req.method === 'POST' && url.pathname === '/bias') return biasIn(env, req, url);
    if (req.method === 'POST' && url.pathname === '/heartbeat') return heartbeatIn(env, req);
    if (url.pathname === '/ea_config.json') return eaConfig(env, url);
    return new Response('trend23-signals-smc-31 ok', { status: 200 });
  },
};
export const __t = { buildMsg, analyzeKey, signalJob, analysisFor, getDxy, symName };
