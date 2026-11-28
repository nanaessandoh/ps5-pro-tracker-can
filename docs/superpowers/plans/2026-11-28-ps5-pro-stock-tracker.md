# PS5 Pro Stock Tracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Historical note (2026-11-28):** Amazon CA (Task 8) was later removed from the app. It was blocked by bot-check pages on almost every cycle and is now covered by Keepa alerts + Amazon auto-buy. The app tracks 5 retailers.

**Goal:** Poll 6 Canadian retailer URLs for PS5 Pro stock every 60 seconds and send an ntfy.sh push notification (priority: max) when stock is found at price ≤ $1,200.

**Architecture:** Each retailer is an independent module implementing a `RetailerChecker` interface. API-capable retailers (Best Buy, Walmart, Staples) use axios for lightweight polling; JS-rendered retailers (EB Games, Amazon, Costco) share a single Playwright browser instance. A central orchestrator runs all checkers concurrently, tracks previous state per retailer, and fires ntfy.sh notifications only on out-of-stock → in-stock transitions at price ≤ $1,200.

**Tech Stack:** Node.js 20+, TypeScript 5, Playwright, playwright-extra, puppeteer-extra-plugin-stealth, axios, node-cron, Vitest, dotenv, tsx

**Spec:** _(design discussed in conversation — no spec file)_

## Global Constraints

- Price limit: `<= 1200` (CAD). Strictly ≤.
- Poll interval: 60000ms default, configurable via `POLL_INTERVAL_MS` env var.
- ntfy.sh topic: configurable via `NTFY_TOPIC` env var — throw at startup if missing, never silently swallow.
- Notify only on state transition: out-of-stock → in-stock. Never repeat-notify for the same in-stock period.
- If a checker throws, log the error and skip that retailer this cycle — do not crash the process.
- Node.js 20+. TypeScript strict mode.

## Review Focus

- **Repeat notification spam**: if a retailer stays in-stock across multiple poll cycles, only the first detection should notify. Test added to Task 10.
- **Price null handling**: if a checker cannot parse price, it must return `price: null` and the orchestrator must NOT notify (unknown price ≠ confirmed deal). Test added to Task 10.
- **Concurrent checker failure isolation**: if one checker throws mid-cycle, all other checkers complete normally. Test added to Task 10.
- **Price boundary at exactly $1200**: must trigger notification (≤ not <). Test added to Task 10.
- **Missing NTFY_TOPIC at startup**: must throw with a clear message, not silently fail to deliver notifications. Test added to Task 2.

---

### Task 1: Project Scaffold + Types

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.env.example`
- Create: `src/types.ts`

**Interfaces:**
- Produces:
  ```typescript
  export interface StockResult {
    retailer: string;
    inStock: boolean;
    price: number | null;
    url: string;
  }

  export interface RetailerChecker {
    readonly name: string;
    readonly url: string;
    check(): Promise<StockResult>;
  }
  ```

- [ ] **Step 1: Create `package.json`**

  `name: "ps5-pro-tracker"`, `type: "module"`, scripts: `start: "caffeinate -s tsx src/index.ts"`, `test: "vitest run"`.
  Dependencies: `axios`, `playwright`, `playwright-extra`, `puppeteer-extra-plugin-stealth`, `node-cron`, `dotenv`.
  Dev: `typescript@5`, `tsx`, `vitest`, `@types/node`, `@types/node-cron`.

- [ ] **Step 2: Create `tsconfig.json`**

  `target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "bundler"`, `strict: true`, `outDir: "dist"`.

- [ ] **Step 3: Create `.env.example`**

  ```
  NTFY_TOPIC=ps5pro-tracker
  POLL_INTERVAL_MS=60000
  ```

- [ ] **Step 4: Create `src/types.ts`** with `StockResult` and `RetailerChecker` as defined above.

- [ ] **Step 5: Run `npm install`**

  Expected: `node_modules/` created, no errors.

- [ ] **Step 6: Run `npm test`**

  Expected: Vitest finds no test files, exits 0.

- [ ] **Step 7: Commit**

  ```bash
  git add package.json tsconfig.json .env.example src/types.ts
  git commit -m "chore: scaffold ps5 pro tracker project"
  ```

---

### Task 2: Notification Module

**Files:**
- Create: `src/notify.ts`
- Create: `tests/notify.test.ts`

**Interfaces:**
- Consumes: `StockResult` from `src/types.ts`
- Produces:
  ```typescript
  export async function sendAlert(result: StockResult): Promise<void>
  ```

- [ ] **Step 1: Write failing tests `tests/notify.test.ts`**

  ```typescript
  import { vi, it, expect, beforeEach, afterEach } from 'vitest'
  import axios from 'axios'

  vi.mock('axios')

  beforeEach(() => { vi.resetModules() })

  it('throws if NTFY_TOPIC env var is not set', async () => {
    delete process.env.NTFY_TOPIC
    const { sendAlert } = await import('../src/notify.ts')
    await expect(
      sendAlert({ retailer: 'Test', inStock: true, price: 749, url: 'https://example.com' })
    ).rejects.toThrow('NTFY_TOPIC')
  })

  it('POSTs to ntfy.sh with correct headers and body', async () => {
    process.env.NTFY_TOPIC = 'test-topic'
    vi.mocked(axios.post).mockResolvedValue({ status: 200 })
    const { sendAlert } = await import('../src/notify.ts')
    await sendAlert({ retailer: 'Best Buy CA', inStock: true, price: 749.99, url: 'https://bestbuy.ca/product' })
    expect(vi.mocked(axios.post)).toHaveBeenCalledWith(
      'https://ntfy.sh/test-topic',
      expect.stringContaining('Best Buy CA'),
      expect.objectContaining({
        headers: expect.objectContaining({
          Title: '🚨 PS5 Pro IN STOCK',
          Priority: 'max',
        })
      })
    )
  })

  it('includes price and URL in notification body', async () => {
    process.env.NTFY_TOPIC = 'test-topic'
    vi.mocked(axios.post).mockResolvedValue({ status: 200 })
    const { sendAlert } = await import('../src/notify.ts')
    await sendAlert({ retailer: 'Best Buy CA', inStock: true, price: 749.99, url: 'https://bestbuy.ca/product' })
    const body = vi.mocked(axios.post).mock.calls[0][1] as string
    expect(body).toContain('749.99')
    expect(body).toContain('https://bestbuy.ca/product')
  })
  ```

- [ ] **Step 2: Run tests to verify they fail**

  `npm test -- tests/notify.test.ts`
  Expected: FAIL — `sendAlert` not found.

- [ ] **Step 3: Implement `sendAlert(result: StockResult): Promise<void>` in `src/notify.ts`**

  Throw `Error('NTFY_TOPIC env var not set')` if `!process.env.NTFY_TOPIC`.
  POST to `https://ntfy.sh/${process.env.NTFY_TOPIC}`.
  Body: `"${result.retailer} — $${result.price}\n${result.url}"`.
  Headers: `Title: "🚨 PS5 Pro IN STOCK"`, `Priority: "max"`, `Tags: "rotating_light"`, `Click: result.url`.

- [ ] **Step 4: Run tests to verify they pass**

  `npm test -- tests/notify.test.ts`
  Expected: PASS

- [ ] **Step 5: Commit**

  ```bash
  git add src/notify.ts tests/notify.test.ts
  git commit -m "feat: add ntfy.sh notification module"
  ```

---

### Task 3: Best Buy CA Checker

**Files:**
- Create: `src/retailers/bestbuy.ts`
- Create: `tests/retailers/bestbuy.test.ts`

**Interfaces:**
- Consumes: `StockResult`, `RetailerChecker` from `src/types.ts`
- Produces: `export const bestBuyChecker: RetailerChecker`

**API discovery (do before writing tests):** Open `https://www.bestbuy.ca/en-ca/product/playstation-5-pro-console/19492009` in DevTools → Network → XHR. Availability endpoint confirmed: `GET https://www.bestbuy.ca/ecomm-api/availability/products?skus=19492009`. Find the price endpoint (look for a call returning `salePrice` or `regularPrice`). Record the exact JSON field names for `purchasable` and price. Add them as comments at the top of `bestbuy.ts`.

- [ ] **Step 1: Discover Best Buy CA price endpoint and response shape** (manual DevTools step)

- [ ] **Step 2: Write failing tests `tests/retailers/bestbuy.test.ts`**

  Fill in mock shapes based on discovered response structure:
  ```typescript
  it('returns inStock:true and correct price when purchasable is true', async () => {
    // mock axios.get for availability + price endpoints
    // assert: result.inStock === true, result.price === <discovered value>
    // assert: result.retailer === 'Best Buy CA'
  })

  it('returns inStock:false when purchasable is false', async () => {
    // assert: result.inStock === false
  })

  it('returns price:null if price field is missing or non-numeric', async () => {
    // assert: result.price === null
  })
  ```

- [ ] **Step 3: Run tests to verify they fail**

- [ ] **Step 4: Implement `bestBuyChecker` in `src/retailers/bestbuy.ts`**

  `name: "Best Buy CA"`, `url: "https://www.bestbuy.ca/en-ca/product/playstation-5-pro-console/19492009"`.
  Call availability API and price API (or combined if same endpoint). Parse `purchasable` → `inStock`. Parse price → `number | null` (use `parseFloat`, return `null` if `NaN`).

- [ ] **Step 5: Run tests to verify they pass**

- [ ] **Step 6: Commit**

  ```bash
  git add src/retailers/bestbuy.ts tests/retailers/bestbuy.test.ts
  git commit -m "feat: add Best Buy CA stock checker"
  ```

---

### Task 4: Walmart CA Checker

**Files:**
- Create: `src/retailers/walmart.ts`
- Create: `tests/retailers/walmart.test.ts`

**Interfaces:**
- Produces: `export const walmartChecker: RetailerChecker`

**API discovery (do before writing tests):** Open `https://www.walmart.ca/en/ip/6000208547598` in DevTools → Network → XHR/Fetch. Find the product JSON endpoint returning availability status and price for item `6000208547598`. Record endpoint URL and field names. Add as comment in `walmart.ts`.

- [ ] **Step 1: Discover Walmart CA API endpoint and response shape** (manual DevTools step)

- [ ] **Step 2: Write failing tests** (same pattern as Best Buy: in-stock, out-of-stock, null price)

- [ ] **Step 3: Run tests to verify they fail**

- [ ] **Step 4: Implement `walmartChecker`**

  `name: "Walmart CA"`, `url: "https://www.walmart.ca/en/ip/6000208547598"`.

- [ ] **Step 5: Run tests to verify they pass**

- [ ] **Step 6: Commit**

  ```bash
  git add src/retailers/walmart.ts tests/retailers/walmart.test.ts
  git commit -m "feat: add Walmart CA stock checker"
  ```

---

### Task 5: Staples CA Checker

**Files:**
- Create: `src/retailers/staples.ts`
- Create: `tests/retailers/staples.test.ts`

**Interfaces:**
- Produces: `export const staplesChecker: RetailerChecker`

**API discovery (do before writing tests):** Open `https://www.staples.ca/products/3103551-en-sony-playstation-5-pro-console` in DevTools → Network. Find API calls returning stock/price. If no clean JSON API: use Playwright with the shared browser from Task 6 (complete Task 6 first in that case).

- [ ] **Step 1: Discover Staples CA stock endpoint or identify Playwright selectors** (manual)

- [ ] **Step 2: Write failing tests**

- [ ] **Step 3: Run tests to verify they fail**

- [ ] **Step 4: Implement `staplesChecker`**

  `name: "Staples CA"`, `url: "https://www.staples.ca/products/3103551-en-sony-playstation-5-pro-console?listId=collection"`.

- [ ] **Step 5: Run tests to verify they pass**

- [ ] **Step 6: Commit**

  ```bash
  git add src/retailers/staples.ts tests/retailers/staples.test.ts
  git commit -m "feat: add Staples CA stock checker"
  ```

---

### Task 6: Playwright Browser Singleton

**Files:**
- Create: `src/browser.ts`
- Create: `tests/browser.test.ts`

**Interfaces:**
- Produces:
  ```typescript
  export async function getBrowser(): Promise<Browser>
  export async function closeBrowser(): Promise<void>
  ```

- [ ] **Step 1: Write failing tests `tests/browser.test.ts`**

  ```typescript
  it('returns same Browser instance on repeated calls', async () => {
    const b1 = await getBrowser()
    const b2 = await getBrowser()
    expect(b1).toBe(b2)
    await closeBrowser()
  })

  it('closeBrowser resets instance so next call returns a new browser', async () => {
    const b1 = await getBrowser()
    await closeBrowser()
    const b2 = await getBrowser()
    expect(b1).not.toBe(b2)
    await closeBrowser()
  })
  ```

- [ ] **Step 2: Run tests to verify they fail**

- [ ] **Step 3: Implement `getBrowser` / `closeBrowser` in `src/browser.ts`**

  Use `chromium` from `playwright-extra`. Register `StealthPlugin` from `puppeteer-extra-plugin-stealth` once. Launch with `headless: true`, args `['--no-sandbox', '--disable-dev-shm-usage']`. Module-level `let instance: Browser | null = null`. `getBrowser()` returns existing or launches new. `closeBrowser()` calls `instance.close()` and sets `instance = null`.

- [ ] **Step 4: Run tests to verify they pass**

- [ ] **Step 5: Commit**

  ```bash
  git add src/browser.ts tests/browser.test.ts
  git commit -m "feat: add playwright browser singleton with stealth plugin"
  ```

---

### Task 7: EB Games Checker

**Files:**
- Create: `src/retailers/ebgames.ts`
- Create: `tests/retailers/ebgames.test.ts`

**Interfaces:**
- Consumes: `getBrowser` from `src/browser.ts`
- Produces: `export const ebGamesChecker: RetailerChecker`

**Selector discovery (before writing tests):** Load `https://www.ebgames.ca/shop/playstation-5-pro-console-108371?attribute_values=1` in browser. Inspect the in-stock/out-of-stock element and price element. Record CSS selectors. Add as comments in `ebgames.ts`.

- [ ] **Step 1: Discover EB Games in-stock and price CSS selectors** (manual Inspect Element)

- [ ] **Step 2: Write failing tests `tests/retailers/ebgames.test.ts`**

  Mock `src/browser.ts` to return a fake page object. Test: in-stock text → `inStock: true`, out-of-stock text → `inStock: false`, price parsed correctly, missing price → `price: null`.

- [ ] **Step 3: Run tests to verify they fail**

- [ ] **Step 4: Implement `ebGamesChecker` in `src/retailers/ebgames.ts`**

  `name: "EB Games"`, `url: "https://www.ebgames.ca/shop/playstation-5-pro-console-108371?attribute_values=1"`.
  Open new page, `page.goto(url)`, wait for selector, read text content, parse stock status and price, close page.

- [ ] **Step 5: Run tests to verify they pass**

- [ ] **Step 6: Commit**

  ```bash
  git add src/retailers/ebgames.ts tests/retailers/ebgames.test.ts
  git commit -m "feat: add EB Games stock checker"
  ```

---

### Task 8: Amazon CA Checker

**Files:**
- Create: `src/retailers/amazon.ts`
- Create: `tests/retailers/amazon.test.ts`

**Interfaces:**
- Consumes: `getBrowser`
- Produces: `export const amazonChecker: RetailerChecker`

**Note:** Amazon uses aggressive bot detection (PerimeterX). Stealth plugin reduces but does not eliminate blocking. If CAPTCHA or bot-block page is detected (stock selector absent), return `{ inStock: false, price: null }` and `console.warn` — do not throw.

**Selector discovery (before writing tests):** Verify PS5 Pro listing URL is `https://www.amazon.ca/dp/B0CG4B5CFP`. Inspect `#availability span` for stock text, `#corePriceDisplay_desktop_feature_div` or `.a-price .a-offscreen` for price.

- [ ] **Step 1: Verify Amazon CA PS5 Pro URL and discover selectors** (manual)

- [ ] **Step 2: Write failing tests `tests/retailers/amazon.test.ts`**

  Mock `getBrowser`. Test: correct stock text → `inStock: true`, out-of-stock text → `inStock: false`, missing selector (bot-blocked) → `{ inStock: false, price: null }` without throwing.

- [ ] **Step 3: Run tests to verify they fail**

- [ ] **Step 4: Implement `amazonChecker` in `src/retailers/amazon.ts`**

  `name: "Amazon CA"`. Rotate user agent on each call from a 5-item list of recent Chrome UA strings (hardcode the list). Set `page.setExtraHTTPHeaders` with realistic `Accept-Language`, `Accept` headers. If stock selector absent after `waitForSelector` timeout, treat as bot-block: return `{ inStock: false, price: null }`. Parse price by stripping `$`, `CDN`, commas, then `parseFloat`.

- [ ] **Step 5: Run tests to verify they pass**

- [ ] **Step 6: Commit**

  ```bash
  git add src/retailers/amazon.ts tests/retailers/amazon.test.ts
  git commit -m "feat: add Amazon CA stock checker with bot-block fallback"
  ```

---

### Task 9: Costco CA Checker

**Files:**
- Create: `src/retailers/costco.ts`
- Create: `tests/retailers/costco.test.ts`

**Interfaces:**
- Consumes: `getBrowser`
- Produces: `export const costcoChecker: RetailerChecker`

**Note:** Costco CA uses Cloudflare. Same fallback as Amazon: bot-block → `{ inStock: false, price: null }`, log warning.

**Two URLs to check:**
- `https://www.costco.ca/p/-/4201007359`
- `https://www.costco.ca/p/-/4201007541`

Return first in-stock result found across both. If neither in stock, return `inStock: false`.

**Selector discovery (before writing tests):** Load each URL, identify add-to-cart vs. out-of-stock selector and price selector. Add as comments.

- [ ] **Step 1: Discover Costco CA selectors for both URLs** (manual)

- [ ] **Step 2: Write failing tests `tests/retailers/costco.test.ts`**

  Test: first URL in-stock → notify with that URL; first URL out-of-stock but second in-stock → notify with second URL; both out-of-stock → `inStock: false`; Cloudflare block → `{ inStock: false, price: null }` without throwing.

- [ ] **Step 3: Run tests to verify they fail**

- [ ] **Step 4: Implement `costcoChecker` in `src/retailers/costco.ts`**

  `name: "Costco CA"`. Check both URLs sequentially. Return on first in-stock hit. Use same bot-block fallback pattern as Amazon.

- [ ] **Step 5: Run tests to verify they pass**

- [ ] **Step 6: Commit**

  ```bash
  git add src/retailers/costco.ts tests/retailers/costco.test.ts
  git commit -m "feat: add Costco CA stock checker"
  ```

---

### Task 10: Orchestrator + State Tracker

**Files:**
- Create: `src/checker.ts`
- Create: `tests/checker.test.ts`

**Interfaces:**
- Consumes: `RetailerChecker`, `StockResult` from `src/types.ts`; `sendAlert` from `src/notify.ts`
- Produces:
  ```typescript
  export class StockOrchestrator {
    constructor(checkers: RetailerChecker[], priceLimit: number)
    async runCycle(): Promise<void>
  }
  ```

- [ ] **Step 1: Write failing tests `tests/checker.test.ts`**

  ```typescript
  it('calls sendAlert on first in-stock result at price ≤ 1200', ...)
  it('does NOT call sendAlert when retailer stays in-stock on second cycle', ...)
  it('calls sendAlert again after retailer goes out-of-stock then back in-stock', ...)
  it('does NOT call sendAlert when price is null', ...)
  it('does NOT call sendAlert when price is 1201', ...)
  it('calls sendAlert when price is exactly 1200', ...)   // boundary
  it('continues processing other checkers when one checker throws', ...)
  it('logs a warning when a checker throws', ...)
  ```

- [ ] **Step 2: Run tests to verify they fail**

- [ ] **Step 3: Implement `StockOrchestrator` in `src/checker.ts`**

  State: `Map<string, boolean>` keyed by `checker.name`, all initialized `false`.
  `runCycle()`: calls `Promise.allSettled(this.checkers.map(c => c.check()))`.
  For each settled:
  - Rejected → `console.warn` with retailer name and error message, leave state unchanged.
  - Fulfilled with `result.inStock === true && result.price !== null && result.price <= this.priceLimit` and previous state `false` → call `sendAlert(result)`, set state `true`.
  - Fulfilled with `result.inStock === false` → set state `false`.
  - Fulfilled with `result.inStock === true` but already `true` in state → do nothing (no repeat alert).

- [ ] **Step 4: Run tests to verify they pass**

- [ ] **Step 5: Run full test suite**

  `npm test`
  Expected: all tests pass.

- [ ] **Step 6: Commit**

  ```bash
  git add src/checker.ts tests/checker.test.ts
  git commit -m "feat: add stock orchestrator with state tracking and price filter"
  ```

---

### Task 11: Entry Point + Polling Loop

**Files:**
- Create: `src/index.ts`

**Interfaces:**
- Consumes: `StockOrchestrator` from `src/checker.ts`; all 6 checker instances; `closeBrowser` from `src/browser.ts`; `dotenv`

- [ ] **Step 1: Implement `src/index.ts`**

  ```typescript
  import 'dotenv/config'
  // validate NTFY_TOPIC at startup
  // instantiate StockOrchestrator with all 6 checkers, priceLimit: 1200
  // read POLL_INTERVAL_MS from env, default 60000
  // run first cycle immediately (don't wait for first interval)
  // setInterval(() => orchestrator.runCycle(), pollInterval)
  // SIGINT / SIGTERM: await closeBrowser(), console.log('Shutting down'), process.exit(0)
  ```

- [ ] **Step 2: Create `.env` from `.env.example`**

  ```bash
  cp .env.example .env
  ```

  Edit `.env`: set `NTFY_TOPIC` to your chosen topic name (e.g. `ps5pro-nana`).

- [ ] **Step 3: Run the tracker**

  ```bash
  npm start
  ```

  Expected: logs one cycle for all 6 retailers without crashing. If `NTFY_TOPIC` missing → clean error message before polling starts.

- [ ] **Step 4: Install ntfy app on Android / iPad**

  Search "ntfy" in App Store / Play Store. Subscribe to the topic matching your `NTFY_TOPIC`. Temporarily hardcode `inStock: true` in `bestbuy.ts` to trigger a test notification — confirm alarm sound arrives on device. Revert.

- [ ] **Step 5: Commit**

  ```bash
  git add src/index.ts
  git commit -m "feat: add polling entry point with graceful shutdown"
  ```

---

### Task 12: Daily Heartbeat at 7AM EST

**Files:**
- Create: `src/heartbeat.ts`
- Create: `tests/heartbeat.test.ts`
- Modify: `src/index.ts` — register cron job

**Interfaces:**
- Consumes: `sendAlert` from `src/notify.ts`
- Produces:
  ```typescript
  export function scheduleHeartbeat(lastCycleRef: { timestamp: Date | null }): void
  ```

**Note:** 7AM EST = `0 12 * * *` UTC (winter) / `0 11 * * *` UTC (summer). Use `0 12 * * *` UTC year-round — drifts by 1 hour in summer but acceptable. `node-cron` runs in process timezone; set `scheduled: true, timezone: "America/Toronto"` to handle DST automatically.

- [ ] **Step 1: Write failing tests `tests/heartbeat.test.ts`**

  ```typescript
  import { vi, it, expect, beforeEach } from 'vitest'
  vi.mock('node-cron')
  vi.mock('../src/notify.ts')

  it('schedules a cron job with timezone America/Toronto', async () => {
    const cron = await import('node-cron')
    const { scheduleHeartbeat } = await import('../src/heartbeat.ts')
    scheduleHeartbeat({ timestamp: null })
    expect(vi.mocked(cron.schedule)).toHaveBeenCalledWith(
      '0 7 * * *',
      expect.any(Function),
      expect.objectContaining({ timezone: 'America/Toronto' })
    )
  })

  it('heartbeat callback calls sendAlert with inStock:false and heartbeat message', async () => {
    const { sendAlert } = await import('../src/notify.ts')
    const cron = await import('node-cron')
    const { scheduleHeartbeat } = await import('../src/heartbeat.ts')
    const ref = { timestamp: new Date('2026-11-28T10:00:00Z') }
    scheduleHeartbeat(ref)
    // invoke the callback directly
    const callback = vi.mocked(cron.schedule).mock.calls[0][1] as () => void
    callback()
    expect(vi.mocked(sendAlert)).toHaveBeenCalledWith(
      expect.objectContaining({
        retailer: '✅ Tracker Heartbeat',
        inStock: false,
      })
    )
  })
  ```

- [ ] **Step 2: Run tests to verify they fail**

  `npm test -- tests/heartbeat.test.ts`

- [ ] **Step 3: Implement `scheduleHeartbeat` in `src/heartbeat.ts`**

  Use `cron.schedule('0 7 * * *', callback, { timezone: 'America/Toronto' })`.
  Callback: call `sendAlert` with:
  - `retailer: "✅ Tracker Heartbeat"`
  - `inStock: false` (heartbeat is not a stock alert — won't trigger purchase logic)
  - `price: null`
  - `url: ""`
  - Notification body should include `lastCycleRef.timestamp` formatted as ISO string, or `"no cycles yet"` if null.

  **Note:** `sendAlert` checks `inStock` — heartbeat bypasses price filter since orchestrator never calls `sendAlert` for heartbeats. `sendAlert` itself doesn't filter on `inStock`; only the orchestrator does. The notification title should differ: override `Title` header to `"✅ PS5 Tracker Alive"` for heartbeats. Update `src/notify.ts` to accept an optional `title` param: `sendAlert(result, title?: string)`.

- [ ] **Step 4: Update `sendAlert` signature in `src/notify.ts`**

  Add optional `title: string = '🚨 PS5 Pro IN STOCK'` parameter. Use it as the `Title` header.
  Update `tests/notify.test.ts` to confirm default title still works.

- [ ] **Step 5: Run tests to verify they pass**

  `npm test -- tests/heartbeat.test.ts tests/notify.test.ts`

- [ ] **Step 6: Wire heartbeat into `src/index.ts`**

  Pass a `lastCycleRef = { timestamp: null as Date | null }` object to both `scheduleHeartbeat` and the polling loop. After each `runCycle()` completes without throwing, set `lastCycleRef.timestamp = new Date()`.

- [ ] **Step 7: Run full test suite**

  `npm test`
  Expected: all tests pass.

- [ ] **Step 8: Commit**

  ```bash
  git add src/heartbeat.ts tests/heartbeat.test.ts src/notify.ts src/index.ts tests/notify.test.ts
  git commit -m "feat: add daily 7AM EST heartbeat notification"
  ```

---

## Post-Build Checklist

- [ ] All 6 retailers logging correctly each cycle
- [ ] No duplicate notifications when stock persists across cycles
- [ ] ntfy.sh notification received on device with alarm sound (priority: max)
- [ ] Ctrl+C closes Playwright browser cleanly
- [ ] Amazon/Costco bot-block logs as `warn`, not crash
- [ ] Price boundary: $1200 triggers alert, $1201 does not
- [ ] Daily 7AM EST heartbeat notification received on device
- [ ] `npm start` uses `caffeinate -s` — Mac does not sleep while tracker runs
