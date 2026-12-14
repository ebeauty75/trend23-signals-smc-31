# trend23-signals-smc-31  (Cloudflare Worker + GitHub + Telegram: Trend23_Signals)

XAUUSDc / BTCUSDc **Price Action** সিগন্যাল বট — **কোনো indicator নেই** (EMA, RSI, MACD, ADX, ATR, Bollinger, Stochastic কিছুই না; `test/feeds.mjs` কোডে এটা যাচাই করে)।

**ডেটা** (`src/feeds.js`) — শুধু OHLC ক্যান্ডেল, এই ক্রমে (ব্যর্থ / key-ছাড়া সোর্স নিজে থেকেই বাদ, পরেরটা চলে):
`mt5 (Exness EA, ঐচ্ছিক)` → `Twelve Data` → `Massive` → `OKX` → `Kraken` → `biquote.io` → `Finnhub`। **gold-api.com** = লাইভ spot দাম; ক্যান্ডেলের দাম spot থেকে অনেক দূরে হলে সেই সোর্স বাতিল।
M15 = M5 থেকে, H4 = H1 থেকে resample। শিক্ষামূলক টুল, আর্থিক পরামর্শ নয়।

| সোর্স | key | নোট |
|---|---|---|
| Exness / MT5 | `EA_TOKEN` | EA `/ingest`-এ পাঠায় (Exness-এর সরকারি API নেই) |
| Twelve Data | `TWELVEDATA_API_KEY` | `XAU/USD`, `BTC/USD`, `DXY` |
| Massive (ex-Polygon) | `MASSIVE_API_KEY` | `C:XAUUSD`, `X:BTCUSD`, `I:DXY` |
| OKX | — | `BTC-USDT`; সোনা = `XAUT-USDT` (**proxy**) |
| Kraken | — | `XBTUSD`; সোনা = `XAUTUSD` (**proxy**); DXY = EURUSD উল্টো (**proxy**) |
| biquote.io | — | `XAUUSD`, `BTCUSD`, `DXY` (MT5 ফিড) |
| Finnhub | `FINNHUB_API_KEY` | `OANDA:XAU_USD`, `BINANCE:BTCUSDT` (ফ্রি প্ল্যানে forex ক্যান্ডেল নাও পাওয়া যেতে পারে) |
| gold-api.com | — | শুধু spot দাম (ক্রস-চেক) |

ক্রম বদলাতে: `FEED_ORDER` (বা `FEED_ORDER_XAU` / `_BTC` / `_DXY`) — যেমন `"biquote,okx,kraken"`।

## SMC-31 (Files Name)
| বিষয় | মান |
|---|---|
| Cloudflare Worker | `trend23-signals-smc-31` |
| GitHub repo | `trend23-signals-smc-31` |
| MT5 EA (BTC / XAU) | `BTC_SMC_ICT_PA_smc-31.mq5` / `XAU_SMC_ICT_PA_smc-31.mq5` — **কোনো indicator নেই** (ATR/Bollinger/EMA/RSI/MACD/Stoch/ADX সব বাদ) |
| Workers Issues | `[observability.issues] enabled = true` (Wrangler ≥ 4.134.0) |

## সেটিংস (wrangler.toml)
| বিষয় | মান |
|---|---|
| Telegram Bot | `Trend23_Signals` |
| KV binding / ID | `Trend23_Signals_KV` / `af7b9cef37b443ff872c554b0e9c3720` |
| xauusdc cron | `*/5 * * * mon-fri` |
| btcusdc cron | `*/5 * * * *` |
| Interval / Timeframe | 5min / M5 |
| Lot | xauusdc 0.5, btcusdc 1 |

## Price Action নিয়ম
- **Swing**: ২-ক্যান্ডেল fractal high/low। **Structure**: HH+HL = Bullish, LH+LL = Bearish, বাকি = Range।
- **BOS**: ট্রেন্ডের দিকে শেষ swing-এর বাইরে **ক্লোজ** → Bullish/Bearish চলমান। **CHoCH**: উল্টো দিকে শেষ HL/LH-এর বাইরে ক্লোজ → **Reversal**।
- **Breakout**: Range-এ ২০-ক্যান্ডেল রেঞ্জের বাইরে ক্লোজ (বডি ≥ ৫০%) → Breakout-up/down। **Choppy**: ক্যান্ডেল ওভারল্যাপ বেশি + ছোট বডি + অনেক ছোট swing; নইলে **Sideways**।
- **Range-bound**: শেষ ৪০ ক্যান্ডেলে একই সিলিং ও ফ্লোর কমপক্ষে ২ বার করে টেস্ট, মাঝের লাইন ২+ বার ক্রস, নেট ড্রিফট ≤ ৫০% — তখন সীমা (support/resistance) দেখানো হয়, টার্গেট = উল্টো প্রান্ত। টেস্ট-করা প্রান্ত না থাকলে **Sideways**, এলোমেলো/ওভারল্যাপ বেশি হলে **Choppy**।
- **Market Trend** = H4×4 + H1×3 + M15×2 + M5×1 structure।
- **Long-term trend** = H4×2 + H1 structure। **Short-term trend** = M15×2 + M5 structure। দুটোই LONG ⬆️ / SHORT ⬇️ হিসেবে দেখায়।
- **SL** = শেষ swing-এর ওপারে (+১৫% বাফার), **TP1/TP2/TP3** = 1R / 2R / 3R। **Entry**: market + (থাকলে) retest লেভেল।
- **DXY**: MT5-র DXY ক্যান্ডেলের structure; না পেলে EA-র bias টেবিল।
- **Signal**: M5 ক্যান্ডেল ক্লোজ হওয়া মাত্র (EA `/ingest` পাঠালেই) প্রথম BOS/CHoCH/Breakout-এ সিগন্যাল — কোনো cool-down নেই, তাই কোনো entry কমে না। একই ইভেন্ট দুবার যায় না।
- Telegram HTML-এ আসল রঙিন ফন্ট নেই; তাই রঙিন বৃত্ত (🟢🔴🟡🟣🟠) + **bold** ব্যবহার হয়।

## মেসেজের ৭টি অংশ
1. Market Trend  2. Market Condition (Bullish/Bearish/Reversal/Breakout-up/Breakout-down/Choppy/Sideways/Range-bound)  3. Entry, SL, TP1–TP3  4. Forecast Price Direction  5. DXY Direction  6. Forecast Report  7. Long-term / Short-term Trend (+ ডেটা সোর্স লাইন)

## Deploy
1. নতুন GitHub repo বানিয়ে এই ফোল্ডারের সব ফাইল push করুন।
2. Cloudflare-এ KV namespace `Trend23_Signals_KV` (ID ওপরে) আছে কিনা দেখুন।
3. BotFather-এ `Trend23_Signals` বট বানিয়ে token নিন।
4. GitHub → Settings → Secrets → Actions: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `WEBHOOK_SECRET`; ঐচ্ছিক: `TWELVEDATA_API_KEY`, `MASSIVE_API_KEY`, `FINNHUB_API_KEY`, `EA_TOKEN`, `DIAG_KEY`। (key ছাড়াও OKX / Kraken / biquote.io দিয়ে বট চলে।)
5. `main`-এ push → Actions deploy করবে।
6. ব্রাউজারে `https://trend23-signals-smc-31.<subdomain>.workers.dev/setwebhook?k=<WEBHOOK_SECRET>` খুলুন, তারপর `/health?k=<WEBHOOK_SECRET>`।

## Git + Secret কমান্ড (SMC-31)
```bash
# 1) GitHub repo + push   (ebeauty75 = আপনার GitHub username)
cd trend23-signals-smc-31
git init -b main
git add .
git commit -m "SMC-31: price-action signals, no indicators"
git remote add origin https://github.com/ebeauty75/trend23-signals-smc-31.git
git push -u origin main
#   অথবা এক কমান্ডে:  gh repo create ebeauty75/trend23-signals-smc-31 --private --source=. --remote=origin --push

# 2) GitHub Secrets (মান টার্মিনালে জিজ্ঞেস করবে; history-তে থাকবে না)
R=ebeauty75/trend23-signals-smc-31
for s in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID TELEGRAM_BOT_TOKEN TELEGRAM_CHAT_ID WEBHOOK_SECRET; do gh secret set "$s" -R "$R"; done
#    ঐচ্ছিক (দরকার হলে): EA_TOKEN (= EA-র InpIngestUrl-এর ?t= মান), DIAG_KEY, TWELVEDATA_API_KEY, MASSIVE_API_KEY, FINNHUB_API_KEY
for s in EA_TOKEN DIAG_KEY TWELVEDATA_API_KEY MASSIVE_API_KEY FINNHUB_API_KEY GOLD_API_KEY; do gh secret set "$s" -R "$R"; done
openssl rand -hex 24      # WEBHOOK_SECRET / DIAG_KEY বানাতে

# 3) (বিকল্প) সরাসরি Cloudflare Worker secret — প্রথমবার `npx wrangler deploy`-এর পরে
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put EA_TOKEN

# 4) পরে কোড বদলালে
git add -A && git commit -m "update" && git push        # GitHub Action নিজে deploy করবে
```

## MT5 EA (ঐচ্ছিক — এখন বট EA ছাড়াই চলে)
| EA input | মান |
|---|---|
| `InpPushToWorker` | `true` |
| `InpIngestUrl` | `https://trend23-signals-smc-31.<subdomain>.workers.dev/ingest?t=<EA_TOKEN>` |
| `InpWorkerUrl` | `https://trend23-signals-smc-31.<subdomain>.workers.dev/` |
| `InpWorkerKey` | `DIAG_KEY` (না থাকলে `EA_TOKEN`) |
| `InpGithubUrl` | `https://raw.githubusercontent.com/<user>/trend23-signals-smc-31/main/ea_config.json` (শুধু `InpWorkerUrl` খালি থাকলে) |
Tools → Options → Expert Advisors → Allow WebRequest-এ Worker origin যোগ করুন। DXY ডেটার জন্য Market Watch-এ `DXY` বা `USDX` সিম্বল থাকা ভালো।

## Entry নিয়ে
Worker **কোনো entry আটকায় না**: `/ea_config.json` সবসময় `"trading":true` দেয় (শুধু ম্যানুয়াল `TRADING_ENABLED=false` ছাড়া), কোনো advisor/news pause পাঠায় না।

## Endpoints
`POST /ingest` (ক্যান্ডেল) · `POST /bias` · `POST /notify` · `POST /exec` · `POST /heartbeat` · `GET /ea_config.json` · `GET /health?k=` · `GET /setwebhook?k=` · `POST /tg/<WEBHOOK_SECRET>`

## Telegram সীমা ও ট্রেন্ড ফিল্টার (v2.3 / v1.4)
- সারাদিনে (বাংলাদেশ সময়) সর্বোচ্চ **১০টি** স্বয়ংক্রিয় বার্তা (`TG_MAX_PER_DAY`); সিগন্যাল-ছাড়া বার্তা সর্বোচ্চ ২টি (`TG_INFO_PER_DAY`)।
- সিগন্যাল তখনই যাবে যখন **২০–৫০০ pip**-এর ট্রেন্ড আছে (`TREND_MIN_PIPS` / `TREND_MAX_PIPS`; ট্রেন্ডের আকার = শেষ M5 swing leg; ১ pip: XAU = 0.10, BTC = 1.00, বদলাতে `PIP_XAU` / `PIP_BTC`)।
- প্রতি session-এ প্রতি symbol-এ সর্বোচ্চ ৩টি Real Signal (`SIG_PER_SESSION`)।
## API ও KV সীমা
- API-only মোডে KV write খুবই কম (H1 ক্যাশ ঘণ্টায় ১টি/সিম্বল + শুধু বদলালে state/signal)। EA ব্যবহার করলে প্রতি ৫ মিনিটে ২টি ingest ≈ ৫৭৬ write/দিন (Free সীমা ১০০০)।
- Twelve Data ফ্রি ≈ ৮০০ কল/দিন: M5 প্রতি ৫ মিনিটে ১ কল/সিম্বল + H1 ঘণ্টায় ১ কল ≈ ৬২০/দিন (XAU শুধু সোম–শুক্র) — সীমা ছাড়ালে বট নিজে পরের সোর্সে যায়। EA চালু থাকলে M5 EA থেকেই আসে, API কল আরও কমে।
- সোনার জন্য OKX/Kraken-এর `XAUT` Exness `XAUUSDc`-এর সঙ্গে কয়েক ডলার ফারাক রাখতে পারে — মেসেজে ⚠️ proxy লেখা থাকে; Entry/SL বসানোর আগে নিজের টার্মিনালের দামের সঙ্গে মিলিয়ে নিন।

## Telegram সীমা (v2.2 / v1.3)
- প্রতি session-এ প্রতি symbol-এ সর্বোচ্চ **৩টি Real Signal** (`SIG_PER_SESSION`)।
- সারাদিনে (বাংলাদেশ সময় ০০:০০ থেকে) সর্বোচ্চ **১৫টি** স্বয়ংক্রিয় বার্তা (`TG_MAX_PER_DAY`); এর মধ্যে সিগন্যাল-ছাড়া বার্তা (news/pulse/report) সর্বোচ্চ ৫টি (`TG_INFO_PER_DAY`)।
- আপনার নিজের command-এর (/xau, /trend ...) উত্তর গণনায় আসে না।

