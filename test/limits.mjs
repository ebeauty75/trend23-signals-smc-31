// v1.3 limits: daily Telegram cap (15, info max 5)
import worker from '../src/index.js';
let fails = 0; const T = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const kvm = new Map(); const KV = { get: async (k) => (kvm.has(k) ? kvm.get(k) : null), put: async (k, v) => { kvm.set(k, v); } };
let sent = []; globalThis.fetch = async (url, init) => { if (String(url).includes('/sendMessage')) sent.push(JSON.parse(init.body).text); return new Response('{"ok":true}', { status: 200 }); };
const env = { XauBTC_Analytics_KV: KV, STATE: KV, TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1', EA_TOKEN: 'tok' };
const notify = async (i, html) => worker.fetch(new Request('https://w.test/notify?t=tok', { method: 'POST', body: JSON.stringify({ p: 1, text: 'ENTRY ' + i, html }) }), env, { waitUntil() {} });
for (let i = 0; i < 20; i++) await notify(i, false);
T(sent.length === 10, 'EA/signal messages never exceed 10 per day (sent ' + sent.length + ')');
const hook = async (text) => worker.fetch(new Request('https://w.test/tg/s', { method: 'POST', body: JSON.stringify({ message: { text, chat: { id: 1, type: 'private' } } }) }), { ...env, WEBHOOK_SECRET: 's' }, { waitUntil: (p) => p });
const b = sent.length; await hook('/trend'); await new Promise((r) => setTimeout(r, 300));
T(sent.length > b, 'command replies still work after the cap (' + (sent.length - b) + ' sent)');
console.log(fails ? '\nFAILED ' + fails : '\nALL PASSED'); process.exit(fails ? 1 : 0);
