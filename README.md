# PS5 Pro Stock Tracker (Canada)

Polls 5 Canadian retailers every 60 seconds for PS5 Pro availability and sends a push notification via [ntfy.sh](https://ntfy.sh) the moment stock appears at ≤ $1,200 CAD. It also tells you when the tracker itself stops, crashes, or stalls, and sends a daily summary.

## Retailers

| Retailer | Method |
|---|---|
| Best Buy CA | Availability API (`/ecomm-api/availability/products`): online shipping + store pickup at nearby stores, and live price from offers API (`/api/offers/v1/products/{sku}/offers`) |
| Walmart CA | axios + JSON-LD embedded in product page |
| Staples CA | Playwright + JSON-LD (Cloudflare-protected), and store pickup from the inventory API (`api.staples.ca/ecommerce/inventory/v2.0/request`) |
| EB Games CA | Playwright + JSON-LD (Cloudflare-protected) |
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
BESTBUY_STORE_IDS=               # optional — store IDs for pickup stock (default: Ottawa + Gatineau)
STAPLES_POSTAL_CODES=            # optional — postal codes for Staples pickup stock (default: Ottawa + Gatineau)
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
Costco CA: 1438 ok · in stock 3× (lowest $1189.99)
Alerts sent: 1 (Costco CA)
```

`blocked` means the retailer served a bot-challenge page instead of the product — a retailer that is blocked every cycle is not really being checked. Stats are kept in memory and reset when the tracker restarts.

## Amazon.ca auto-buy

A separate process (`src/amazon/`) that watches Amazon.ca product pages and, when armed, buys a PS5 Pro. It is independent of the stock tracker above and uses its own Chrome profile.

**Warning:** Amazon's Conditions of Use prohibit automated access. Your account could be challenged, have orders cancelled, or be actioned. You run this at your own risk.

**1. Log in once**
```bash
npm run amazon:login
```
Sign in to amazon.ca in the window that opens, then close it. The session is stored in `~/.ps5-amazon-chrome-profile`. Only one process can use that profile at a time, so close the login window before starting the watcher.

**2. Dry run (default)**
```bash
npm run amazon
```
With `AMAZON_DRY_RUN` unset the watcher checks the ASINs every 10s, and if one is buyable it goes through Buy Now to the checkout page, verifies the summary, sends a `Dry Run Reached Checkout` notification and stops. It never clicks Place order. The `Started` notification says `DRY RUN`.

To check the whole path with an item that is in stock (boots, under $150):
```bash
AMAZON_ASINS=B0C87D6Q1T AMAZON_MAX_ITEM_PRICE=150 npm run amazon
```
Expect `Detected` then `Dry Run Reached Checkout`. Stop it afterwards; nothing is ordered.

**Stopping:** press Ctrl+C in the terminal, or Cmd+Q in the bot's Chrome window. On macOS Chrome keeps running after its last window closes, so closing the window alone does not stop the bot: it keeps watching and reopens a tab when it needs one. The `Stopped` notification fires when the process exits or Chrome quits.

The dry run also checks the delivery postal code when `AMAZON_EXPECT_POSTAL` is set, so a typo there shows up as an `Attempt Failed` notification with reason `postal mismatch` during the dry-run check, before you arm.

**3. Arm**

In `.env`:
```
AMAZON_DRY_RUN=false
AMAZON_EXPECT_POSTAL=A1A1A1     # required when armed; checkout must show this delivery postal code
```
Only the exact string `false` arms ordering. Other settings (`AMAZON_ASINS`, `AMAZON_POLL_MS`, `AMAZON_MAX_ITEM_PRICE`, `AMAZON_HEALTHCHECK_PING_URL`) are in `.env.example`.

**Lock file and re-arming**

Before Place order is clicked, `~/.ps5-amazon-purchased` is written. While it exists the watcher does not buy, whatever the config says. An unreadable file also counts as locked. After an order (or an uncertain result) check Your Orders, then delete the file to re-arm:
```bash
rm ~/.ps5-amazon-purchased
```

| Title | Priority | When |
|---|---|---|
| `🛒 Amazon Auto-Buy Started` | 3 | On startup. Shows mode (DRY RUN or ARMED), ASINs, interval and lock state. |
| `🛒 Amazon Auto-Buy Alive` | 2 | Daily at 7:00 AM Toronto time, with a summary. |
| `🛒 Amazon Auto-Buy Stopped` | 4 | Ctrl+C, `kill`, closing the terminal, quitting Chrome (Cmd+Q), or a crash. Includes the reason and summary. |
| `🛒 Amazon Auto-Buy PS5 Pro Detected` | 5 | A watched ASIN is buyable at or under the price cap. |
| `🛒 Amazon Auto-Buy ORDER PLACED` | 5 | Order confirmed. Lock is set to placed. |
| `🛒 Amazon Auto-Buy Order Uncertain` | 5 | Place order was clicked but no confirmation was seen, or Buy Now itself placed the order. Lock is set. Check Your Orders. |
| `🛒 Amazon Auto-Buy Finish By Hand` | 5 | Amazon showed a quick-checkout pop-up. Never clicked; finish the purchase yourself. |
| `🛒 Amazon Auto-Buy Dry Run Reached Checkout` | 4 | Dry run got to a verified checkout page. Watching stops until restart. |
| `🛒 Amazon Auto-Buy Attempt Failed` | 4 | A purchase attempt aborted before ordering. |
| `🛒 Amazon Auto-Buy Locked` | 4 | Lock file present; not watching. |
| `🛒 Amazon Auto-Buy Logged Out` | 4 | Session signed out. Run `npm run amazon:login`, then restart. |
| `🛒 Amazon Auto-Buy Fetch Failing` | 4 | Every product fetch failed for 3 checks in a row (browser or network down). Sent once until a fetch succeeds again. |
| `🛒 Amazon Auto-Buy Blocked` / `Recovered` | 4 / 3 | Bot-check page seen (polling backs off) / pages load normally again. |

## Development

```bash
npm test          # run all tests
npm start         # start tracker (requires .env)
npm run amazon    # start the Amazon.ca auto-buy (dry run by default)
```

## Notes

- **Best Buy CA**: price comes live from Best Buy Canada's own offer (marketplace sellers are ignored). `BESTBUY_PS5_PRO_PRICE` is only a fallback when that API fails; if it's unset too, the price is unknown and no alert is sent.
- **Best Buy CA store pickup**: stores restock locally (e.g. Monday drops) while online stays sold out. The tracker counts pickup stock at the watched stores as in stock, and the alert names each store, its quantity, and "in store only" when it can't be reserved online. Default stores: Ottawa (Rideau Centre 184, Ottawa East 940, St Laurent 183, Ottawa West 928, Bayshore 177, Orleans 627, Barrhaven 402, Kanata 975) and Gatineau (Promenades Gatineau 263, Gatineau 972). To watch other stores, find their `locationId` at `https://www.bestbuy.ca/api/v2/json/locations?lang=en-CA&postalCode=<postal code>` and set `BESTBUY_STORE_IDS`.
- **Staples CA store pickup**: same idea as Best Buy. Each postal code in `STAPLES_POSTAL_CODES` returns the 5 nearest stores; the default `K1P 1J1,K2V 1A5,K1C 2L9` covers all 10 Ottawa and Gatineau stores (Bank St x2, Donald St, Campeau Dr, Merivale Rd, Marketplace Ave, Carling Ave, Tenth Line Rd, and two in Gatineau). Quebec postal codes return no stores. The alert lists each store's address and quantity. The price still comes from the product page, so if that page is bot-blocked the price is unknown and no alert is sent that cycle.
- **Costco CA**: checks two bundle URLs — grey camo DualSense bundle (~$1,189) and disc drive bundle (~$1,194). Both are within the $1,200 limit. One URL failing doesn't hide an in-stock result from the other.
- **Amazon CA**: not part of the stock tracker (bot-check pages on almost every cycle). It is handled by the separate auto-buy process, see the Amazon.ca auto-buy section.
- **Overlapping cycles**: if a cycle is still running when the next one is due, the new one is skipped (counted as `skipped` in the summary).
