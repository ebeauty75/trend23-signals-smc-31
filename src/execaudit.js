/* Execution-quality statistics (pure functions). Slippage > 0 = AGAINST the trader.
   These numbers are hints for the trader to take to the broker; they are NOT proof of anything. */

// exact two-sided binomial sign test, H0: adverse and favourable fills are equally likely (p = 0.5)
export function signTestP(adverse, favorable) {
  const n = adverse + favorable;
  if (n <= 0) return 1;
  const k = Math.min(adverse, favorable);
  // sum C(n,i) 0.5^n for i<=k, computed in log space
  const lf = [0]; for (let i = 1; i <= n; i++) lf[i] = lf[i - 1] + Math.log(i);
  let s = 0;
  for (let i = 0; i <= k; i++) s += Math.exp(lf[n] - lf[i] - lf[n - i] - n * Math.LN2);
  return Math.min(1, 2 * s);
}
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const TREND_CTX = /TREND START|SQUEEZE|BREAK|FAKE/i;

function slipStats(list) {
  const f = list.filter((e) => isFinite(e.slip));
  const adv = f.filter((e) => e.slip > 0).length, fav = f.filter((e) => e.slip < 0).length, zero = f.length - adv - fav;
  const pct = f.filter((e) => e.sl > 0).map((e) => e.slip / e.sl * 100);
  return { n: f.length, adverse: adv, favorable: fav, zero, avgSlip: avg(f.map((e) => e.slip)), avgPctSl: avg(pct), p: signTestP(adv, fav), avgLat: avg(f.filter((e) => e.lat > 0).map((e) => e.lat)) };
}

export function execStats(events) {
  const ev = Array.isArray(events) ? events : [];
  const entries = ev.filter((e) => e.ty === 'entry'), exits = ev.filter((e) => e.ty === 'exit'), rejects = ev.filter((e) => e.ty === 'reject');
  const trendE = entries.filter((e) => TREND_CTX.test(e.ctx || '')), otherE = entries.filter((e) => !TREND_CTX.test(e.ctx || ''));
  const rejBy = {};
  for (const r of rejects) { const k = (r.ret || 0) + ' ' + String(r.ctx || '').split('|').pop().trim().slice(0, 30); rejBy[k] = (rejBy[k] || 0) + 1; }
  const tried = entries.length + rejects.length;
  const trendRej = rejects.filter((e) => TREND_CTX.test(e.ctx || '')).length, otherRej = rejects.length - trendRej;
  return {
    total: ev.length, entry: slipStats(entries), trend: slipStats(trendE), other: slipStats(otherE),
    slExit: slipStats(exits.filter((e) => e.ctx === 'SL')), tpExit: slipStats(exits.filter((e) => e.ctx === 'TP')),
    rejects: rejects.length, rejectRate: tried ? rejects.length / tried * 100 : 0, rejBy,
    trendRejectShare: rejects.length ? trendRej / rejects.length * 100 : 0, trendRej, otherRej,
    trendTried: trendE.length + trendRej, otherTried: otherE.length + otherRej,
  };
}

const MIN_N = 20;
const f2 = (x, d = 2) => (isFinite(x) ? x.toFixed(d) : 'n/a');
function line(name, s) {
  if (!s.n) return `• ${name}: ডেটা নেই`;
  const verdict = s.n < MIN_N ? `(মাত্র ${s.n}টি — সিদ্ধান্তের জন্য কমপক্ষে ${MIN_N}টি দরকার)` : s.p < 0.01 && s.adverse > s.favorable ? `⚠️ একদিকে ঝোঁক (p=${f2(s.p, 3)})` : `স্বাভাবিক সীমার মধ্যে (p=${f2(s.p, 2)})`;
  return `• ${name}: ${s.n}টি | আপনার বিপক্ষে ${s.adverse}, পক্ষে ${s.favorable} | গড় ${f2(s.avgSlip, 3)} (SL-এর ${f2(s.avgPctSl, 1)}%) | latency ${f2(s.avgLat, 0)}ms\n   ${verdict}`;
}

export function execMsg(key, ev, esc, extra) {
  const s = execStats(ev);
  let t = `🔍 <b>Execution Quality — ${esc(key)}</b> (শেষ ${s.total}টি ইভেন্ট)\n\n`;
  if (!s.total) return t + 'এখনো EA থেকে কোনো execution ডেটা আসেনি। EA-তে <code>InpExecAudit=true</code> ও <code>InpIngestUrl</code> ঠিক আছে কিনা দেখুন।';
  t += line('Entry slippage', s.entry) + '\n' + line('  Trend/Breakout entry', s.trend) + '\n' + line('  অন্যান্য entry', s.other) + '\n';
  t += line('SL exit slippage', s.slExit) + '\n' + line('TP exit slippage', s.tpExit) + '\n';
  t += `• Reject: ${s.rejects}টি (${f2(s.rejectRate, 1)}%)`;
  const keys = Object.keys(s.rejBy);
  if (keys.length) t += ' — ' + keys.map((k) => `${esc(k)}×${s.rejBy[k]}`).join(', ');
  if (s.rejects >= 5 && s.trendTried >= 10 && s.otherTried >= 10) {
    const a = s.trendRej / s.trendTried * 100, b = s.otherRej / s.otherTried * 100;
    t += `\n   Trend/Breakout চেষ্টায় reject ${f2(a, 0)}% বনাম অন্যান্য ${f2(b, 0)}%`;
  }
  if (extra) t += '\n' + extra;
  t += '\n\n<i>⚠️ এগুলো শুধু ইঙ্গিত, প্রমাণ নয়। দ্রুত বাজারে (news/breakout) slippage ও reject স্বাভাবিকভাবেই বেশি হয়; উভয় দিকের slippage প্রায় সমান হওয়াই স্বাভাবিক। একদিকে স্পষ্ট ঝোঁক + বহু নমুনা থাকলে লগ ও screenshot নিয়ে Exness support, তারপর প্রয়োজনে regulator-এর কাছে যান, আর ডেমো/অন্য ব্রোকারে তুলনা করুন।</i>';
  return t;
}
