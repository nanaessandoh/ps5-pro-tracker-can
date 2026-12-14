# AGENTS.md — PS5 Pro Stock Tracker

Guidelines for AI agents working in this repository.

## Stack

- **Runtime**: Node.js 20+, TypeScript 5 (strict, ESM, `noEmit`)
- **Scraping**: Playwright + playwright-extra + puppeteer-extra-plugin-stealth for JS-rendered/bot-protected pages; axios for lightweight HTTP
- **Notifications**: ntfy.sh via JSON POST to `https://ntfy.sh/` (UTF-8 titles)
- **Scheduling**: node-cron
- **Testing**: Vitest 2.x (`npm test` = `vitest run --passWithNoTests`)

## Architecture

Amazon.ca is handled only by the separate auto-buy process in `src/amazon/` (`npm run amazon`). Never add Amazon to the stock tracker (`src/index.ts`, `src/retailers/`).

Each retailer is an independent module implementing `RetailerChecker` (`src/types.ts`). The orchestrator (`src/checker.ts`) runs all checkers concurrently with `Promise.allSettled`, tracks per-retailer state, and fires `sendAlert` only on out-of-stock → in-stock transitions at price ≤ `priceLimit`. A failed `sendAlert` is logged and retried next cycle; it never aborts the cycle. `runCycle()` returns `false` and skips if the previous cycle is still running. Every outcome (ok / inStock / blocked / error, alerts, skips, durations) is recorded into `CycleStats`.

```
src/
  types.ts          — StockResult (incl. optional blocked flag), RetailerChecker interfaces
  notify.ts         — sendNotification({title, message, priority?, tags?, click?}); sendAlert(result) = stock alert at priority 5
  browser.ts        — singleton Playwright BrowserContext (getBrowser / closeBrowser); images off via --blink-settings launch flag, relaunches on crash
  errors.ts         — errorSummary: first line of an error only, ANSI stripped (Playwright call logs carry headers/cookies); use for every notify/log/stat
  jsonld.ts         — shared parseProductJsonLd(html, nameIncludes) → { found, inStock, price }
  config.ts         — parsePollInterval, parseMemoryLimits (validate POLL_INTERVAL_MS, MEMORY_WARN_MB/MEMORY_RESTART_MB)
  memory.ts         — formatMemory (heartbeat/stop messages); startMemoryGuard: warn at MEMORY_WARN_MB, planned restart at MEMORY_RESTART_MB (Amazon defers only while watcher.purchasing(); every shutdown calls watcher.stop() first)
  watchdog.ts       — in-process stall alert (no completed cycle in 1h) + recovery notice
  shutdown.ts       — idempotent notify → cleanup → exit for signals and crashes
  healthcheck.ts    — optional dead-man's-switch ping (HEALTHCHECK_PING_URL); pingEvery throttles it (Amazon: at most every 30 s)
  stats.ts          — rolling 24h CycleStats; summary() feeds the daily heartbeat and stop message
  checker.ts        — StockOrchestrator class
  heartbeat.ts      — daily 7AM America/Toronto cron; sends last cycle time + 24h summary
  index.ts          — entry point, polling loop, graceful shutdown
  retailers/
    bestbuy.ts      — axios, availability API (online shipping + store pickup at BESTBUY_STORE_IDS, default Ottawa/Gatineau) + live price from offers API (bbyca seller only); env price is fallback
    walmart.ts      — axios, JSON-LD parsing; on 429 returns blocked and pauses requests (Retry-After, default 5m, max 30m)
    staples.ts      — Playwright, JSON-LD parsing (online stock + price) + axios store inventory API (pickup stock near STAPLES_POSTAL_CODES, default Ottawa/Gatineau)
    ebgames.ts      — Playwright, JSON-LD parsing
    costco.ts       — Playwright, JSON-LD, two URLs in parallel (allSettled)
  amazon/           — separate auto-buy process (own entry point)
    index.ts        — entry point: config, session (parks Chrome on the product page), startTicker loop, bank-check alert, notifications, shutdown
    config.ts       — parseAmazonConfig (AMAZON_* env validation; BUY_MODES browser/hybrid/direct, default hybrid)
    stream.ts       — createBuyBoxScanner (end of the #addToCart form, chunk-safe) + readUntil (stops reading there, cancels the body)
    ticker.ts       — startTicker: up to maxInFlight ticks, started delayMs() apart (re-read each start, min 50 ms)
    forms.ts        — parseForm / buyNowForm (#addToCart as Chrome submits Buy Now: button formaction, quantity 1, delivery-address inputs) / placeOrderForm (#spc-form); null for 1-Click or an action off amazon.ca
    test-args.ts    — parseTestArgs for scripts/amazon-test-buy.ts
    parse.ts        — product page and checkout summary parsing; soldOut (quantity-unavailable alert or "Items Out of Stock" page); orderIdsIn excludes session/purchase ids (same ###-#######-####### shape)
    lock.ts         — one-order lock file (~/.ps5-amazon-purchased)
    buyer.ts        — attemptPurchase(asin, productHtml, deps): checks the HTML that found stock, then the buy mode (browser: progressive product load + Buy Now click; hybrid: Chrome posts buyNowForm; direct: Node posts Buy Now and Place order); one shared checkout gate; bank check → onBankCheck + wait AMAZON_VERIFY_WAIT_MS; dry run; CheckoutDriver interface
    session.ts      — Playwright persistent Chrome profile + checkout driver; fetchProduct = Node fetch with Chrome's cookies + user agent, streamed and cut at the buy box; submitBuyNow (page.evaluate form post), requestBuyNow/requestPlaceOrder (context.request, disposed), waitAfterPlaceOrder (thank-you vs bank check); clicks through the post-Buy-Now "Proceed to checkout" side panel; saveEvidence() → ~/.ps5-amazon-debug/ (0700)
    watcher.ts      — AmazonWatcher: parallel-safe ticks (AMAZON_PARALLEL_CHECKS in flight, one purchase at a time), backoff (a check started before a block never ends it), nextDelayMs = max(poll, avg check / parallel), rate limit (3 attempts/10 min; 'sold out at checkout' attempts exempt, notified once per ASIN per 10 min), lock handling, notifications, bankCheckNotification
```

## Development Rules

- **TDD required**: write the failing test first, watch it fail, then implement. Never write production code without a failing test.
- **RetailerChecker pattern**: every new retailer must implement `{ name, url, check(): Promise<StockResult> }`.
- **Bot-block fallback**: if a checker cannot find product data, return `{ inStock: false, price: null, blocked: true }` and `console.warn` — never throw. Use `parseProductJsonLd(...).found` for JSON-LD retailers.
- **Never bypass bot checks**: do not click through or solve challenge pages (e.g. Cloudflare or CAPTCHA interstitials). Report `blocked: true` instead.
- **Timeouts**: every axios call sets `timeout`; every Playwright `goto` sets `timeout`. A hung request must not stall the cycle.
- **Status messages**: use `sendNotification` at priority 4 (ntfy high; Android delivers ≤3 silently, which hid the 7AM heartbeat). Reserve `sendAlert` (priority 5, siren tag) for stock alerts.
- **No request interception on long-lived contexts**: never use `context.route()`/`page.route()` in the tracker. Playwright keeps unfinished routes in `_routesInFlight`, each retaining its closed page; this leaked ~2.3 MB/cycle and crashed the process (heap OOM) after ~27h.
- **playwright-extra is patched**: 4.3.6 caches every page it hands to the stealth plugin in module-level Maps and never removes them, so every closed page stayed in memory (tracker heap grew ~300 MB/day). `patches/playwright-extra+4.3.6.patch` makes those caches WeakMaps; `postinstall` applies it (patch-package). Run `npm install` after pulling. Upgrading playwright-extra: check the caches again and regenerate the patch (`npx patch-package playwright-extra`). `tests/browser.test.ts` checks that a closed page can be garbage collected.
- **Page cleanup**: always `await page.close()` in a `finally` block after Playwright page use.
- **Price null**: `price: null` means unknown — the orchestrator must NOT notify. Never infer price.
- **Dispose API responses**: every `context.request.*` response must be `dispose()`d in a `finally` after reading. Playwright otherwise keeps each body in memory (off the V8 heap) until the context closes; the Amazon process grew ~35 GB/day and was SIGKILLed by macOS.
- **Amazon: dry run never orders**: never click or POST Place order in dry run.
- **Amazon: buy modes**: `AMAZON_BUY_MODE` = `browser` | `hybrid` (default) | `direct`. Hybrid and direct submit only `submit.buy-now` of `#addToCart` (from `buyNowForm`, never a 1-Click form); direct also posts `#spc-form` Place order. Forms post only to `https://www.amazon.ca`. Every mode runs the same checkout gate before Place order.
- **Amazon: streamed checks**: `fetchProduct` reads the product page only to the end of `#addToCart` and cancels the rest; stream readers are always cancelled in `finally`.
- **Amazon: bank check**: when Amazon shows "Verify payment" (3-D Secure, `#pmts-form-continue`) after Place order, send the priority-5 "Enter Bank PIN" alert and wait up to `AMAZON_VERIFY_WAIT_MS` for the confirmation. Never automate the PIN; the owner enters it.
- **Amazon: parallel checks**: `AMAZON_PARALLEL_CHECKS` (1-4, default 1) raises the check rate; raise it only after an hour-long run shows no blocks.
- **Amazon: no 1-Click**: never click inside the quick-checkout pop-up or any 1-Click button; report `popup` and let the owner finish by hand.
- **Amazon: side panel**: after Buy Now some items show a side panel with "Proceed to checkout (1 item)" instead of the checkout page. The driver may click it (main frame only, never for more than 1 item); it never orders. Every attempt that does not order saves page HTML + screenshot to `~/.ps5-amazon-debug/` and logs per-step timings.
- **Amazon: no challenge bypass**: never click through challenge or sign-in pages; back off or notify instead.
- **Amazon: lock first**: the one-order lock must be written (synchronously) before Place order is clicked or posted.
- **Amazon: test buys**: `npm run amazon:test-buy -- --asin <ASIN> --mode <browser|hybrid|direct> --max-price <N> [--live]` runs one timed attempt on any item. Stop the agent first (`launchctl bootout gui/$(id -u)/com.ps5tracker.amazon`; one Chrome profile, one process). It uses its own lock (`~/.ps5-amazon-test-lock`), never the real one. Dry run unless `--live`; confirm every live run with the owner.
- **Imports**: use `.ts` extensions on all local imports (required by `allowImportingTsExtensions`).

## Testing

```bash
npm test
```

Browser tests in `tests/browser.test.ts` use real Playwright (slow, ~400ms). All retailer tests mock `src/browser.ts` via `vi.mock` (mock `newPage()` must return a fresh page per call — Costco opens pages in parallel). All notify/healthcheck tests mock `axios`. Watchdog tests use fake timers.

## Environment

In `.env`:
```
NTFY_TOPIC=<topic>          # mandatory — startup throws if missing
POLL_INTERVAL_MS=60000      # optional, default 60000, min 10000 — invalid values exit at startup
BESTBUY_PS5_PRO_PRICE=...   # optional fallback, used only if Best Buy's offers API fails
BESTBUY_STORE_IDS=...       # optional store IDs for pickup stock (comma or pipe separated); default Ottawa + Gatineau
STAPLES_POSTAL_CODES=...    # optional postal codes for Staples pickup stock (comma separated; 5 nearest stores each); default covers Ottawa + Gatineau
HEALTHCHECK_PING_URL=...    # optional, e.g. healthchecks.io ping URL; alerts if the process dies hard
MEMORY_WARN_MB=1500         # optional; RSS warning notification (priority 4)
MEMORY_RESTART_MB=3000      # optional; planned restart, must be > MEMORY_WARN_MB
```

## Running as a service (launchd)

`npm run service:install` installs three LaunchAgents: `com.ps5tracker.tracker`, `com.ps5tracker.amazon` (restarted on any exit, `KeepAlive`, at most once a minute) and `com.ps5tracker.caffeinate` (`caffeinate -i`). Logs: `~/Library/Logs/ps5-tracker/`. `npm run service:uninstall` stops and removes them. Agents run `node --import tsx` directly (no tsx wrapper) so SIGTERM from launchd reaches the shutdown handler. Re-run install after changing Node versions. After pulling new code, run `npm install` (applies `patches/`) before restarting the agents. The memory guard's planned restart relies on `KeepAlive`; without launchd the process just exits.

Signal handling is owned by `index.ts`. Keep `handleSIGINT/SIGTERM/SIGHUP: false` on the Playwright launch — Playwright's defaults `process.exit(130)` before the "stopped" notification is sent.

Do not commit `.env`. The `.env.example` is committed and shows all variables.
