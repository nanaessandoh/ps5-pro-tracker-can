# PS5 Pro Stock Tracker (Canada)

Polls 6 Canadian retailers every 60 seconds for PS5 Pro availability and sends a push notification via [ntfy.sh](https://ntfy.sh) the moment stock appears at ≤ $1,200 CAD.

## Retailers

| Retailer | Method |
|---|---|
| Best Buy CA | Availability API (`/ecomm-api/availability/products`) |
| Walmart CA | JSON-LD embedded in product page |
| Staples CA | Playwright + JSON-LD (Cloudflare-protected) |
| EB Games CA | Playwright + JSON-LD (Cloudflare-protected) |
| Amazon CA | Playwright + DOM selectors (bot-block fallback) |
| Costco CA | Playwright + JSON-LD, two bundle URLs checked |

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
NTFY_TOPIC=PS5_PRO_TRKR_CAN     # must match your ntfy subscription
POLL_INTERVAL_MS=60000           # milliseconds between polls
BESTBUY_PS5_PRO_PRICE=899.99     # verify at bestbuy.ca before first run
```

**3. Install ntfy on your phone**

Download the [ntfy app](https://ntfy.sh/) (Android / iOS), subscribe to the same topic (e.g. `PS5_PRO_TRKR_CAN`). Enable **Instant delivery in doze mode** in app settings.

**4. Run**
```bash
npm start
```

`caffeinate -s` is baked into the start script — your Mac will not sleep while the tracker is running (requires being plugged in).

## Notifications

- **Stock alert**: title `🚨 PS5 Pro IN STOCK`, priority `max` (triggers alarm, bypasses DND). Contains retailer name, price, and direct URL.
- **Daily heartbeat**: sent at 7:00 AM EST every day to confirm the tracker is alive. Title `✅ PS5 Tracker Alive`, includes timestamp of last successful poll cycle.

Notifications fire only on the **out-of-stock → in-stock transition** at price ≤ $1,200. No repeat alerts while a retailer stays in stock.

## Development

```bash
npm test          # run all tests
npm start         # start tracker (requires .env)
```

## Notes

- **Amazon CA**: heavily bot-protected. If blocked, the checker logs a warning and skips that cycle rather than crashing.
- **Best Buy CA**: price API is blocked; set `BESTBUY_PS5_PRO_PRICE` in `.env` and verify it at [bestbuy.ca](https://www.bestbuy.ca/en-ca/product/playstation-5-pro-console/19492009) before each run.
- **Costco CA**: checks two bundle URLs — grey camo DualSense bundle (~$1,189) and disc drive bundle (~$1,194). Both are within the $1,200 limit.
