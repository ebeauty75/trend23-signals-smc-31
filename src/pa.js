/* =====================================================================
   PRICE ACTION ENGINE  -  NO INDICATORS
   Only candles (open/high/low/close) are used: swing highs/lows, Higher High / Higher Low,
   Lower High / Lower Low structure, BOS (break of structure), CHoCH (change of character),
   range breakouts, candle overlap (chop).  No EMA, RSI, MACD, ADX, ATR, Bollinger, Stochastic.
   Candle = { t (UTC ms, bucket start), o, h, l, c }, oldest -> newest, CLOSED candles only.
   ===================================================================== */

/* ---------- time-frame helper: M15 -> H1 (complete hours only) ---------- */
export function resample(c, ms, stepMs) {
  const out = [];
  if (!c.length) return out;
  let cur = null;
  for (const x of c) {
    const b = Math.floor(x.t / ms) * ms;
    if (!cur || cur.t !== b) { cur = { t: b, o: x.o, h: x.h, l: x.l, c: x.c, n: 1, last: x.t }; out.push(cur); }
    else { cur.h = Math.max(cur.h, x.h); cur.l = Math.min(cur.l, x.l); cur.c = x.c; cur.n++; cur.last = x.t; }
  }
  let step = stepMs;
  if (!step) {                                    // most common gap between candles
    const cnt = new Map();
    for (let i = 1; i < Math.min(c.length, 40); i++) { const d = c[i].t - c[i - 1].t; if (d > 0) cnt.set(d, (cnt.get(d) || 0) + 1); }
    step = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0];
    step = step ? step[0] : 900000;
  }
  const need = Math.max(1, Math.round(ms / step));
  return out.filter((b) => b.n >= need);          // drop the forming bucket and partial buckets
}

/* ---------- swing points (fractal of k bars each side), alternating H / L ---------- */
export function swings(c, k = 2) {
  const raw = [];
  for (let i = k; i < c.length - k; i++) {
    let hi = true, lo = true;
    for (let j = 1; j <= k; j++) {
      if (!(c[i].h > c[i - j].h && c[i].h >= c[i + j].h)) hi = false;
      if (!(c[i].l < c[i - j].l && c[i].l <= c[i + j].l)) lo = false;
    }
    if (hi) raw.push({ i, t: c[i].t, type: 'H', p: c[i].h });
    if (lo) raw.push({ i, t: c[i].t, type: 'L', p: c[i].l });
  }
  raw.sort((a, b) => a.i - b.i || (a.type === 'H' ? -1 : 1));
  const out = [];
  for (const s of raw) {
    const p = out[out.length - 1];
    if (p && p.type === s.type) { if ((s.type === 'H' && s.p > p.p) || (s.type === 'L' && s.p < p.p)) out[out.length - 1] = s; }
    else out.push(s);
  }
  return out;
}

/* ---------- structure: HH+HL = bull, LH+LL = bear, anything else = range ---------- */
export function structure(sw) {
  const H = sw.filter((s) => s.type === 'H'), L = sw.filter((s) => s.type === 'L');
  if (H.length < 2 || L.length < 2) return { state: 'unknown', label: 'n/a', lastH: H[H.length - 1] || null, lastL: L[L.length - 1] || null, prevH: null, prevL: null };
  const h0 = H[H.length - 2], h1 = H[H.length - 1], l0 = L[L.length - 2], l1 = L[L.length - 1];
  const ref = Math.max(h0.p, h1.p) - Math.min(l0.p, l1.p) || 1, tol = 0.05 * ref;     // "equal" level tolerance
  const hh = h1.p - h0.p > tol, lh = h0.p - h1.p > tol, hl = l1.p - l0.p > tol, ll = l0.p - l1.p > tol;
  let state = 'range', label = 'Range', sub = 'flat';
  if (hh && hl) { state = 'bull'; label = 'HH + HL'; }
  else if (lh && ll) { state = 'bear'; label = 'LH + LL'; }
  else if (hh && ll) { sub = 'expanding'; label = 'HH + LL (expanding)'; }
  else if (lh && hl) { sub = 'contracting'; label = 'LH + HL (contracting)'; }
  else if (hh) label = 'HH, equal lows';
  else if (ll) label = 'LL, equal highs';
  else if (hl) label = 'HL, equal highs';
  else if (lh) label = 'LH, equal lows';
  else label = 'Equal highs / lows';
  return { state, label, sub, lastH: h1, lastL: l1, prevH: h0, prevL: l0 };
}
export const dirOf = (st) => (st.state === 'bull' ? 1 : st.state === 'bear' ? -1 : 0);

/* ---------- structure event on the LAST candle of `c` ----------
   BOS      = trend continues: close beyond the last swing high (bull) / low (bear)
   CHoCH    = trend changes : close beyond the last HL (bull -> bear) / LH (bear -> bull)
   BREAKOUT = range break   : close beyond the 20-bar range with a real body (>= 50% of the candle)          */
export function eventAt(c, k = 2) {
  const n = c.length;
  if (n < 30) return null;
  const st = structure(swings(c, k)), x = c[n - 1], pc = c[n - 2].c;
  if (st.state === 'bull') {
    if (x.c > st.lastH.p && pc <= st.lastH.p) return { type: 'BOS', dir: 1, level: st.lastH.p, st };
    if (x.c < st.lastL.p && pc >= st.lastL.p) return { type: 'CHoCH', dir: -1, level: st.lastL.p, st };
  } else if (st.state === 'bear') {
    if (x.c < st.lastL.p && pc >= st.lastL.p) return { type: 'BOS', dir: -1, level: st.lastL.p, st };
    if (x.c > st.lastH.p && pc <= st.lastH.p) return { type: 'CHoCH', dir: 1, level: st.lastH.p, st };
  } else {
    const prev = c.slice(n - 21, n - 1);
    const hi = Math.max(...prev.map((b) => b.h)), lo = Math.min(...prev.map((b) => b.l));
    const rng = x.h - x.l || 1e-9, body = Math.abs(x.c - x.o);
    if (x.c > hi && pc <= hi && body >= 0.5 * rng) return { type: 'BREAKOUT', dir: 1, level: hi, st };
    if (x.c < lo && pc >= lo && body >= 0.5 * rng) return { type: 'BREAKOUT', dir: -1, level: lo, st };
  }
  return null;
}
/* newest event within the last `span` closed candles (back = 0 is the newest candle) */
export function recentEvent(c, span = 3, k = 2) {
  for (let back = 0; back < span; back++) {
    const sub = back ? c.slice(0, c.length - back) : c;
    const ev = eventAt(sub, k);
    if (ev) return { ...ev, back, t: sub[sub.length - 1].t, close: sub[sub.length - 1].c };
  }
  return null;
}

/* ---------- chop: overlapping candles + small bodies + many tiny swings ---------- */
export function chop(c, look = 24) {
  const a = c.slice(-look);
  if (a.length < look) return { choppy: false, overlap: 0, body: 1, flips: 0 };
  let ov = 0, bd = 0;
  for (let i = 1; i < a.length; i++) {
    const lo = Math.max(a[i].l, a[i - 1].l), hi = Math.min(a[i].h, a[i - 1].h);
    const minR = Math.min(a[i].h - a[i].l, a[i - 1].h - a[i - 1].l) || 1e-9;
    ov += Math.max(0, hi - lo) / minR;
    bd += Math.abs(a[i].c - a[i].o) / ((a[i].h - a[i].l) || 1e-9);
  }
  const overlap = ov / (a.length - 1), body = bd / (a.length - 1), flips = swings(c.slice(-30), 1).length;
  return { choppy: overlap >= 0.6 && body <= 0.5 && flips >= 6, overlap, body, flips };
}

/* ---------- range-bound: price repeatedly tests the SAME ceiling and floor (>=2 touches each) and stays inside ---------- */
export function rangeBound(c, look = 40) {
  const a = c.slice(-look);
  if (a.length < look) return { ok: false };
  const hi = Math.max(...a.map((b) => b.h)), lo = Math.min(...a.map((b) => b.l)), h = hi - lo;
  if (!(h > 0)) return { ok: false };
  const sw = swings(a, 2), band = 0.2 * h, mid = (hi + lo) / 2;
  const tops = sw.filter((s) => s.type === 'H' && s.p >= hi - band).length;
  const bots = sw.filter((s) => s.type === 'L' && s.p <= lo + band).length;
  let cross = 0;
  for (let i = 1; i < a.length; i++) if ((a[i].c - mid) * (a[i - 1].c - mid) < 0) cross++;
  const drift = Math.abs(a[a.length - 1].c - a[0].c) / h;
  return { ok: tops >= 2 && bots >= 2 && cross >= 2 && drift <= 0.5, hi, lo, height: h, tops, bots, cross, drift };
}

const lastN = (c, n) => c.slice(-n);
const hiOf = (a) => Math.max(...a.map((b) => b.h)), loOf = (a) => Math.min(...a.map((b) => b.l));

/* ---------- one time-frame ---------- */
export function tfState(c, k = 2) {
  const sw = swings(c, k), st = structure(sw);
  return { c, sw, st, dir: dirOf(st) };
}

/* ---------- full analysis of one symbol ---------- */
export function analyzePA({ c5, c15, c60, c240 }, o = {}) {
  if (!c5 || c5.length < 50 || !c15 || c15.length < 30) return null;
  const h1 = c60 && c60.length >= 12 ? c60 : resample(c15, 3600000);
  const h4 = c240 && c240.length >= 12 ? c240 : null;
  const t5 = tfState(c5), t15 = tfState(c15), t60 = h1.length >= 12 ? tfState(h1) : null, t240 = h4 ? tfState(h4) : null;
  const x = c5[c5.length - 1], close = x.c;
  const ev = recentEvent(c5, o.span || 3);
  const ev15 = recentEvent(c15, 2);

  // 1) MARKET TREND (always Bullish or Bearish): H4 x4 + H1 x3 + M15 x2 + M5 x1
  let score = 4 * (t240 ? t240.dir : 0) + 3 * (t60 ? t60.dir : 0) + 2 * t15.dir + t5.dir;
  if (score === 0) {                       // tie: where is price inside the last M15 swing range?
    const a = t15.st.lastH, b = t15.st.lastL;
    score = a && b ? (close >= (a.p + b.p) / 2 ? 1 : -1) : (t5.dir || 1);
  }
  const trend = score > 0 ? 1 : -1;

  // 2) MARKET CONDITION
  const rng = lastN(c5, 30), rHi = hiOf(rng), rLo = loOf(rng);
  let cond, condDir = 0, rb = null;
  if (ev && ev.type === 'CHoCH') { cond = 'Reversal'; condDir = ev.dir; }
  else if (ev && ev.type === 'BREAKOUT') { cond = ev.dir > 0 ? 'Breakout-up' : 'Breakout-down'; condDir = ev.dir; }
  else if (t5.st.state === 'bull') { cond = 'Bullish'; condDir = 1; }
  else if (t5.st.state === 'bear') { cond = 'Bearish'; condDir = -1; }
  else {
    const ch = chop(c5);
    rb = rangeBound(c5);
    cond = rb.ok ? 'Range-bound' : (ch.choppy || t5.st.sub === 'expanding') ? 'Choppy' : 'Sideways';
  }
  if (ev && ev.type === 'BOS' && cond !== 'Reversal') { cond = ev.dir > 0 ? 'Bullish' : 'Bearish'; condDir = ev.dir; }

  // 4) FORECAST DIRECTION
  const eHi = cond === 'Range-bound' ? rb.hi : rHi, eLo = cond === 'Range-bound' ? rb.lo : rLo;   // range edges (tested ceiling / floor when range-bound)
  let fdir = condDir;
  if (!fdir) {                              // range: buy low / sell high of the range, otherwise wait for the break
    const pos = (close - eLo) / ((eHi - eLo) || 1e-9);
    fdir = pos <= 0.35 ? 1 : pos >= 0.65 ? -1 : 0;
  }
  const align = [t5.dir, t15.dir, t60 ? t60.dir : 0].filter((d) => fdir && d === fdir).length;
  const conf = !fdir ? 'Low' : align >= 3 ? 'High' : align === 2 ? 'Medium' : 'Low';

  // forecast target / invalidation from structure
  const swAll = [...t5.sw, ...t15.sw];
  const upT = swAll.filter((s) => s.type === 'H' && s.p > close).map((s) => s.p).sort((a, b) => a - b)[0];
  const dnT = swAll.filter((s) => s.type === 'L' && s.p < close).map((s) => s.p).sort((a, b) => b - a)[0];
  const leg = t5.st.lastH && t5.st.lastL ? Math.abs(t5.st.lastH.p - t5.st.lastL.p) : rHi - rLo;
  const dirT = fdir || trend;
  let target, targetKind = 'structure';
  if (dirT > 0) { target = upT ?? (fdir ? close + leg : rHi); if (upT === undefined) targetKind = fdir ? 'measured move' : 'range high'; }
  else { target = dnT ?? (fdir ? close - leg : rLo); if (dnT === undefined) targetKind = fdir ? 'measured move' : 'range low'; }
  let invalid = dirT > 0 ? (t5.st.lastL ? t5.st.lastL.p : rLo) : (t5.st.lastH ? t5.st.lastH.p : rHi);
  if (cond === 'Range-bound' && fdir) { target = fdir > 0 ? rb.hi : rb.lo; targetKind = 'range edge'; invalid = fdir > 0 ? rb.lo : rb.hi; }

  // 3) PLAN: SL behind the last swing, TP1/TP2/TP3 = 1R / 2R / 3R
  const side = dirT;
  let swingRef = side > 0 ? (t5.st.lastL ? t5.st.lastL.p : loOf(lastN(c5, 10))) : (t5.st.lastH ? t5.st.lastH.p : hiOf(lastN(c5, 10)));
  if (cond === 'Range-bound' && fdir) swingRef = fdir > 0 ? rb.lo : rb.hi;
  let ref = side > 0 ? Math.min(swingRef, loOf(lastN(c5, 3))) : Math.max(swingRef, hiOf(lastN(c5, 3)));
  let dist = Math.abs(close - ref);
  dist += 0.15 * dist;                                           // buffer behind the swing
  const minRisk = 0.2 * (leg || dist);
  if (dist < minRisk) dist = minRisk;
  const sl = close - side * dist;
  const plan = { side, entry: close, sl, tp1: close + side * dist, tp2: close + side * 2 * dist, tp3: close + side * 3 * dist, risk: dist,
    retest: ev && ev.level ? ev.level : null };

  // LONG-TERM trend = H4 x2 + H1 ; SHORT-TERM trend = M15 x2 + M5 (0 = no clear direction)
  const ls = 2 * (t240 ? t240.dir : 0) + (t60 ? t60.dir : 0);
  const longTerm = ls ? { dir: ls > 0 ? 1 : -1, from: t240 && t60 ? 'H4+H1' : t240 ? 'H4' : 'H1' }
    : t60 && t60.dir ? { dir: t60.dir, from: 'H1' } : t15.dir ? { dir: t15.dir, from: 'M15' } : { dir: trend, from: 'score' };
  const ss = 2 * t15.dir + t5.dir;
  const shortTerm = ss ? { dir: ss > 0 ? 1 : -1, from: 'M15+M5' } : { dir: t5.dir || t15.dir, from: 'M5' };
  const lsDir = longTerm.dir, lsFrom = longTerm.from;

  return {
    close, t: x.t, trend, trendScore: score,
    cond, condDir, ev, ev15,
    tf: { m5: t5.st, m15: t15.st, h1: t60 ? t60.st : null, h4: t240 ? t240.st : null },
    forecast: { dir: fdir, conf, target, targetKind, invalid, align },
    plan, longShort: { dir: lsDir, from: lsFrom }, longTerm, shortTerm,
    range: { hi: eHi, lo: eLo, bound: rb && rb.ok ? rb : null },
  };
}

/* ---------- DXY: price-action direction from MT5 candles; fallback = EA bias table (bull %) ---------- */
export function dxyAnalyze(rec, biasRow) {
  if (rec && Array.isArray(rec.c15) && rec.c15.length >= 30) {
    const t15 = tfState(rec.c15), h1 = resample(rec.c15, 3600000), t60 = h1.length >= 12 ? tfState(h1) : null;
    const s = 2 * (t60 ? t60.dir : 0) + t15.dir;
    const dir = s > 0 ? 1 : s < 0 ? -1 : 0;
    return { ok: true, dir, price: rec.proxy ? null : rec.c15[rec.c15.length - 1].c, src: rec.src || 'MT5 ' + (rec.sym || 'DXY') + ' candles', why: `M15 ${t15.st.label}${t60 ? ' | H1 ' + t60.st.label : ''}` };
  }
  if (biasRow && Array.isArray(biasRow.v)) {
    const v = biasRow.v.slice(1, 3).filter((x) => isFinite(x) && x >= 0);
    if (v.length) { const b = v.reduce((a, c) => a + c, 0) / v.length; return { ok: true, dir: b >= 60 ? 1 : b <= 40 ? -1 : 0, price: null, src: 'MT5 bias table (' + biasRow.n + ')', why: `bull ${Math.round(b)}% (M15/H1)` }; }
  }
  return { ok: false, dir: 0, price: null, src: '', why: '' };
}
