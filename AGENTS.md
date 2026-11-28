# AGENTS.md — PS5 Pro Stock Tracker

Guidelines for AI agents working in this repository.

## Stack

- **Runtime**: Node.js 20+, TypeScript 5 (strict, ESM, `noEmit`)
- **Scraping**: Playwright + playwright-extra + puppeteer-extra-plugin-stealth for JS-rendered/bot-protected pages; axios for lightweight HTTP
- **Notifications**: ntfy.sh via HTTP POST
- **Scheduling**: node-cron
- **Testing**: Vitest 2.x (`npm test` = `vitest run --passWithNoTests`)

## Architecture

Each retailer is an independent module implementing `RetailerChecker` (`src/types.ts`). The orchestrator (`src/checker.ts`) runs all checkers concurrently with `Promise.allSettled`, tracks per-retailer state, and fires `sendAlert` only on out-of-stock → in-stock transitions at price ≤ `priceLimit`.

```
src/
  types.ts          — StockResult, RetailerChecker interfaces
  notify.ts         — sendAlert(result, title?) via ntfy.sh JSON publish (UTF-8 safe)
  browser.ts        — singleton Playwright BrowserContext (getBrowser / closeBrowser); blocks images/fonts/media, relaunches on crash
  jsonld.ts         — shared parseProductJsonLd(html, nameIncludes) → { found, inStock, price }
  config.ts         — parsePollInterval (validates POLL_INTERVAL_MS)
  watchdog.ts       — in-process stall alert (no completed cycle in 1h) + recovery notice
  shutdown.ts       — idempotent notify → cleanup → exit for signals and crashes
  healthcheck.ts    — optional dead-man's-switch ping (HEALTHCHECK_PING_URL)
  stats.ts          — rolling 24h CycleStats; summary() feeds the daily heartbeat and stop message
  checker.ts        — StockOrchestrator class
  heartbeat.ts      — daily 7AM EST cron via node-cron
  index.ts          — entry point, polling loop, graceful shutdown
  retailers/
    bestbuy.ts      — axios, availability API
    walmart.ts      — axios, JSON-LD parsing
    staples.ts      — Playwright, JSON-LD parsing
    ebgames.ts      — Playwright, JSON-LD parsing (array format)
    amazon.ts       — Playwright, DOM selectors, bot-block fallback
    costco.ts       — Playwright, JSON-LD, two URLs
```

## Development Rules

- **TDD required**: write the failing test first, watch it fail, then implement. Never write production code without a failing test.
- **RetailerChecker pattern**: every new retailer must implement `{ name, url, check(): Promise<StockResult> }`.
- **Bot-block fallback**: if a Playwright checker cannot find product elements, return `{ inStock: false, price: null }` and `console.warn` — never throw.
- **Page cleanup**: always `await page.close()` in a `finally` block after Playwright page use.
- **Price null**: `price: null` means unknown — the orchestrator must NOT notify. Never infer price.
- **Imports**: use `.ts` extensions on all local imports (required by `allowImportingTsExtensions`).

## Testing

```bash
npm test
```

Browser tests in `tests/browser.test.ts` use real Playwright (slow, ~400ms). All retailer tests mock `src/browser.ts` via `vi.mock`. All notify tests mock `axios`.

## Environment

Required in `.env`:
```
NTFY_TOPIC=<topic>          # mandatory — startup throws if missing
POLL_INTERVAL_MS=60000      # optional, default 60000
BESTBUY_PS5_PRO_PRICE=...   # optional, default null (no alert if unset)
HEALTHCHECK_PING_URL=...    # optional, e.g. healthchecks.io ping URL; alerts if the process dies hard
```

Signal handling is owned by `index.ts`. Keep `handleSIGINT/SIGTERM/SIGHUP: false` on the Playwright launch — Playwright's defaults `process.exit(130)` before the "stopped" notification is sent.

Do not commit `.env`. The `.env.example` is committed and shows all variables.
