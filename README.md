# PS5 Pro Stock Tracker (Canada)

Polls 6 Canadian retailers every 60 seconds for PS5 Pro availability and sends a push notification via [ntfy.sh](https://ntfy.sh) the moment stock appears at ≤ $1,200 CAD. It also tells you when the tracker itself stops, crashes, or stalls, and sends a daily summary.

## Retailers

| Retailer | Method |
|---|---|
| Best Buy CA | Availability API (`/ecomm-api/availability/products`) + live price from offers API (`/api/offers/v1/products/{sku}/offers`) |
| Walmart CA | axios + JSON-LD embedded in product page |
| Staples CA | Playwright + JSON-LD (Cloudflare-protected) |
| EB Games CA | Playwright + JSON-LD (Cloudflare-protected) |
| Amazon CA | Playwright + DOM selectors; price read from the buy box only |
| Costco CA | Playwright + JSON-LD, two bundle URLs checked in parallel |

All JSON-LD retailers share one parser (`src/jsonld.ts`) that handles arrays, `@graph`, `http://`/`https://`/bare `InStock` values, `"1,099.99"`-style prices and `AggregateOffer.lowPrice`.

## Setup

**1. Install dependencies**
```bash
npm install
npx playwright install chromium
```

**2. Configure environment**
```bash
cp .env.example .env
```

Edit `.env`:
```
NTFY_TOPIC=PS5_PRO_TRKR_CAN      # required — must match your ntfy subscription
POLL_INTERVAL_MS=60000           # optional — ms between polls (default 60000, min 10000)
BESTBUY_PS5_PRO_PRICE=1099.99    # optional — fallback only, used if Best Buy's offers API fails
HEALTHCHECK_PING_URL=            # optional — dead-man's switch, see below
```

**3. Install ntfy on your phone**

Download the [ntfy app](https://ntfy.sh/) (Android / iOS), subscribe to the same topic (e.g. `PS5_PRO_TRKR_CAN`). Enable **Instant delivery in doze mode** in app settings.

**4. (Optional) Set up a dead-man's switch**

The tracker can't report its own death on `kill -9`, power loss, sleep or an OOM kill. For that:

1. Create a free check at [healthchecks.io](https://healthchecks.io) — period **1 hour**, a few minutes of grace.
2. In the check's integrations, add **ntfy** with your topic.
3. Put the check's ping URL in `.env` as `HEALTHCHECK_PING_URL=https://hc-ping.com/<uuid>`.

The tracker pings it after every completed cycle and pings `/fail` on a crash. Pause the check before stopping the tracker on purpose, or you'll get a "down" alert about an hour later.

**5. Run**
```bash
npm start
```

`caffeinate -s` is baked into the start script — your Mac will not sleep while the tracker is running (requires being plugged in).

## Notifications

| Title | Priority | When |
|---|---|---|
| `🚨 PS5 Pro IN STOCK` | 5 (max — alarm, bypasses DND) | Retailer goes out-of-stock → in-stock at ≤ $1,200. Includes retailer, price and a tap-to-open link. |
| `🟢 PS5 Tracker Started` | 3 | On startup. |
| `✅ PS5 Tracker Alive` | 2 | Daily at 7:00 AM Toronto time, with a summary of the last 24h (see below). |
| `⚠️ PS5 Tracker Stalled` | 4 | No completed cycle for 1 hour. Sent once per stall. |
| `✅ PS5 Tracker Recovered` | 3 | Cycles resume after a stall. |
| `🛑 PS5 Tracker Stopped` | 4 | Ctrl+C, `kill`, closing the terminal, or a crash. Includes the reason and the 24h summary. |

Stock alerts fire only on the **out-of-stock → in-stock transition** at a known price ≤ $1,200. No repeat alerts while a retailer stays in stock. In stock above $1,200, or with an unknown price, is not alerted — it shows up in the daily summary instead. If sending an alert fails, it is retried next cycle.

### Daily summary

```
Last cycle: 2026-11-29T11:59:12.004Z

Last 24h: 1438 cycles, 2 skipped, avg 5.1s
Best Buy CA: 1438 ok
Walmart CA: 1210 ok, 228 error, 0 blocked — last error: timeout of 20000ms exceeded
Staples CA: 1438 ok
EB Games CA: 1438 ok
Amazon CA: 37 ok, 0 error, 1401 blocked
Costco CA: 1438 ok · in stock 3× (lowest $1189.99)
Alerts sent: 1 (Costco CA)
```

`blocked` means the retailer served a bot-challenge page instead of the product — a retailer that is blocked every cycle is not really being checked. Stats are kept in memory and reset when the tracker restarts.

## Development

```bash
npm test          # run all tests
npm start         # start tracker (requires .env)
```

## Notes

- **Amazon CA**: usually serves a "Continue shopping" bot-check page. The tracker does **not** click through it — it reports Amazon as `blocked` for that cycle. When the real page loads, the price is read from the buy box only, and "No featured offers available" (third-party sellers only) counts as out of stock. For reliable Amazon coverage, set a back-in-stock or price alert on [Keepa](https://keepa.com) or [camelcamelcamel](https://camelcamelcamel.com) for ASIN `B0FTMY4YZ2`.
- **Best Buy CA**: price comes live from Best Buy Canada's own offer (marketplace sellers are ignored). `BESTBUY_PS5_PRO_PRICE` is only a fallback when that API fails; if it's unset too, the price is unknown and no alert is sent.
- **Costco CA**: checks two bundle URLs — grey camo DualSense bundle (~$1,189) and disc drive bundle (~$1,194). Both are within the $1,200 limit. One URL failing doesn't hide an in-stock result from the other.
- **Overlapping cycles**: if a cycle is still running when the next one is due, the new one is skipped (counted as `skipped` in the summary).
