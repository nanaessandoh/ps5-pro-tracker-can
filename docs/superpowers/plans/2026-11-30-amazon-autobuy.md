# Amazon.ca PS5 Pro Auto-Buy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A separate `npm run amazon` process that watches two Amazon.ca PS5 Pro listings every 10s and buys one unit via Buy Now when Amazon.ca sells it at ≤ $1,200 pre-tax.

**Architecture:** Pure HTML parsers (`parse.ts`) decide everything; a `CheckoutDriver` interface hides Playwright so the buyer and watcher state machines are unit-tested with fakes. A persistent headed Chrome profile (`~/.ps5-amazon-chrome-profile`) supplies the login, card and address. A lock file guarantees at most one order.

**Tech Stack:** Node 20, TypeScript strict ESM (`.ts` imports), Playwright (`channel: 'chrome'`, persistent context — NOT playwright-extra/stealth), node-cron, axios/ntfy via existing `notify.ts`, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-amazon-autobuy-design.md`

## Global Constraints

- Seller must be Amazon.ca: merchant ID `A3DWYIK6Y9EEQB`.
- ASINs: `B0DGYL8TDZ`, `B0FTMY4YZ2` (env `AMAZON_ASINS`, comma-separated).
- Cap is the **pre-tax items subtotal**: `AMAZON_MAX_ITEM_PRICE`, default `1200`. `null` price → never buy.
- `AMAZON_DRY_RUN`: only the exact string `false` arms ordering; anything else (unset, `False`, `0`, `no`) = dry run.
- `AMAZON_EXPECT_POSTAL` required when armed; compared case-insensitive, whitespace removed.
- `AMAZON_POLL_MS` default `10000`, minimum `5000`, whole number.
- Profile dir `~/.ps5-amazon-chrome-profile`; lock file `~/.ps5-amazon-purchased`.
- Never click: Place order in dry run, anything in the quick-checkout pop-up, any 1-Click button, anything on a challenge/sign-in page.
- Never solve CAPTCHAs, spoof user agents, use proxies or stealth plugins.
- Every `request.get` / `goto` / wait sets a timeout. `handleSIGINT/SIGTERM/SIGHUP: false` on launch.
- Notification titles start with `🛒 Amazon Auto-Buy`. Stock/order events priority 5; status < 5.
- Daily heartbeat 7:00 `America/Toronto`.
- No personal data in committed fixtures (owner's name, street address, card digits, order ids).

## Review Focus

1. **Live page shows a different ASIN than requested** (variant redirect / listing merged) → treat as not buyable. Test in Task 4.
2. **Both ASINs buyable in the same tick** → exactly one purchase attempt. Test in Task 6.
3. **Restart with a `pending` lock** (crash or Ctrl+C after Place order was clicked) → never buys, notifies on start. Test in Task 6.
4. **Price text with comma or missing price block** (`$1,099.99`, or third-party-only page) → parsed correctly / `null` → no buy. Test in Task 1.
5. **Session expires mid-run** ("Hello, sign in") → paused, no Buy Now click, one notification. Test in Task 6.

---

## File Map

| File | Responsibility |
|---|---|
| `src/amazon/parse.ts` | Pure parsers + `isBuyable` |
| `src/amazon/config.ts` | `parseAmazonConfig(env)` |
| `src/amazon/lock.ts` | One-order lock file |
| `src/amazon/buyer.ts` | `attemptPurchase` state machine over `CheckoutDriver` |
| `src/amazon/session.ts` | Playwright persistent context, `fetchProduct`, `PlaywrightCheckoutDriver` |
| `src/amazon/watcher.ts` | `AmazonWatcher.tick()` — polling, backoff, triggers, stats |
| `src/amazon/index.ts` | Entry: wiring, start/stop/heartbeat, signals |
| `src/heartbeat.ts` | Modify: optional title param |
| `tests/amazon/fixtures/*.html` | Minimal scrubbed fixtures |
| `tests/amazon/*.test.ts` | One per module |

---

### Task 1: Product page parser

**Files:**
- Create: `src/amazon/parse.ts`, `tests/amazon/parse-product.test.ts`
- Create fixtures in `tests/amazon/fixtures/`: `product-instock.html`, `product-oos-thirdparty.html`, `product-blocked.html`, `product-loggedout.html`, `product-oneclick.html`

**Interfaces — Produces:**
```ts
export const AMAZON_CA_SELLER_ID = 'A3DWYIK6Y9EEQB'
export type ProductState =
  | { kind: 'blocked'; reason: string }
  | { kind: 'loggedOut' }
  | { kind: 'ok'; asin: string | null; buyNow: boolean; oneClick: boolean; merchantId: string | null; price: number | null }
export function parseProductPage(html: string): ProductState
export function isBuyable(s: ProductState, expectedAsin: string, maxPrice: number): boolean
```

Fixtures are small hand-built HTML using the exact markup observed in the spike captures (do not commit the raw captures):
- Logged-in marker: `<span id="nav-link-accountList-nav-line-1" class="nav-line-1 nav-progressive-content">Hello, Test</span>`; logged-out: same span with `Hello, sign in`.
- `<span id="productTitle" class="a-size-large product-title-word-break">PlayStation 5 Pro Console</span>`
- `<input type="hidden" id="ASIN" name="ASIN" value="B0DGYL8TDZ">`
- `<input type="hidden" id="merchantID" name="merchantID" value="A3DWYIK6Y9EEQB">` (out-of-stock: `value=""`)
- Price: `<div id="corePrice_feature_div"><span class="a-price"><span class="a-offscreen">$1,099.99</span></span></div>`
- In stock: `<input id="buy-now-button" name="submit.buy-now" type="submit">`; out-of-stock fixture has `No featured offers available` and `See All Buying Options`, no buy-now button, no price block.
- Blocked: page containing `/errors/validateCaptcha` and no `productTitle`.
- One-click fixture: in-stock fixture plus `<input id="one-click-button" ...>`.

Rules (in order): `validateCaptcha` → blocked `'captcha'`; no `id="productTitle"` → blocked `'no productTitle'`; `Hello, sign in` in the account span → `loggedOut`; else `ok`. Price: first `.a-offscreen` `$[\d,]+.\d{2}` inside the first of `corePrice_feature_div`, `corePriceDisplay_desktop_feature_div`, `apex_desktop` (6000-char window, as the removed checker did); commas stripped. Empty `merchantID` value → `null`. `oneClick` = `id="one-click-button"` present or `1-Click` within the buy-now input tag.

`isBuyable` = `kind==='ok' && asin===expectedAsin && buyNow && !oneClick && merchantId===AMAZON_CA_SELLER_ID && price!==null && price<=maxPrice`.

- [ ] **Step 1: Write failing tests**

```ts
it('parses in-stock Amazon.ca page', () => {
  expect(parseProductPage(fx('product-instock.html'))).toEqual({ kind: 'ok', asin: 'B0DGYL8TDZ', buyNow: true, oneClick: false, merchantId: 'A3DWYIK6Y9EEQB', price: 1099.99 })
})
it('third-party-only page: no buyNow, null merchant, null price', () => {
  expect(parseProductPage(fx('product-oos-thirdparty.html'))).toMatchObject({ kind: 'ok', buyNow: false, merchantId: null, price: null })
})
it('captcha page is blocked', () => expect(parseProductPage(fx('product-blocked.html'))).toEqual({ kind: 'blocked', reason: 'captcha' }))
it('logged out', () => expect(parseProductPage(fx('product-loggedout.html'))).toEqual({ kind: 'loggedOut' }))
it('detects one-click', () => expect(parseProductPage(fx('product-oneclick.html'))).toMatchObject({ oneClick: true }))
describe('isBuyable', () => {
  const ok = parseProductPage(fx('product-instock.html'))
  it('true at cap', () => expect(isBuyable({ ...ok, price: 1200 } as any, 'B0DGYL8TDZ', 1200)).toBe(true))
  it('false above cap', () => expect(isBuyable({ ...ok, price: 1200.01 } as any, 'B0DGYL8TDZ', 1200)).toBe(false))
  it('false on null price', () => expect(isBuyable({ ...ok, price: null } as any, 'B0DGYL8TDZ', 1200)).toBe(false))
  it('false on other seller', () => expect(isBuyable({ ...ok, merchantId: 'AXXXX' } as any, 'B0DGYL8TDZ', 1200)).toBe(false))
  it('false on ASIN mismatch', () => expect(isBuyable(ok, 'B0FTMY4YZ2', 1200)).toBe(false))
  it('false on one-click', () => expect(isBuyable({ ...ok, oneClick: true } as any, 'B0DGYL8TDZ', 1200)).toBe(false))
})
// Real-page regression, runs only where the gitignored spike captures exist:
it.skipIf(!existsSync('spike-output/sample-ok.html'))('real PS5 out-of-stock page is not buyable', () => {
  const s = parseProductPage(readFileSync('spike-output/sample-ok.html', 'utf8'))
  expect(s).toMatchObject({ kind: 'ok', asin: 'B0DGYL8TDZ', buyNow: false, merchantId: null })
})
it.skipIf(!existsSync('spike-output/product-instock-boots.html'))('real in-stock Amazon.ca page parses', () => {
  expect(parseProductPage(readFileSync('spike-output/product-instock-boots.html', 'utf8'))).toMatchObject({ kind: 'ok', asin: 'B0C87D6Q1T', buyNow: true, merchantId: 'A3DWYIK6Y9EEQB' })
})
```

- [ ] **Step 2:** `npx vitest run tests/amazon/parse-product.test.ts` → FAIL (module not found).
- [ ] **Step 3:** Implement `parseProductPage`, `isBuyable` in `src/amazon/parse.ts`.
- [ ] **Step 4:** Re-run → PASS (real-page tests pass locally, skipped elsewhere).
- [ ] **Step 5:** Commit `feat(amazon): product page parser`.

---

### Task 2: Checkout and confirmation parsers

**Files:**
- Modify: `src/amazon/parse.ts`
- Create: `tests/amazon/parse-checkout.test.ts`, fixtures `checkout.html`, `checkout-no-placeorder.html`, `confirmation.html`

**Interfaces — Produces:**
```ts
export interface CheckoutSummary {
  itemsSubtotal: number | null
  orderTotal: number | null
  postalCode: string | null      // normalised: uppercase, no spaces, e.g. 'K1A0B1'
  paymentPresent: boolean
  placeOrderPresent: boolean
}
export function parseCheckoutPage(html: string): CheckoutSummary
export function parseOrderConfirmation(html: string, url: string): { placed: boolean; orderId: string | null }
export function normalisePostal(s: string): string
```

Observed checkout markup (`/checkout/p/<id>/spc`), use verbatim in fixture with scrubbed values:
- Items: `<input type="hidden" name="subtotalLineType" value="ITEMS_TAX_EXCLUSIVE" id="subtotal-line-type"> <span class="aok-nowrap a-nowrap"> <span data-shimmer-target="ordertotals-amount">$91.28</span>` → first `ordertotals-amount` after `ITEMS_TAX_EXCLUSIVE`.
- Total: `<li class="grand-total-cell"><span ...> Order Total: <span data-shimmer-target="ordertotals-amount">$103.15</span>`.
- Address: `<span id="deliver-to-address-text" class="a-color-base"> 1 Test St, Ottawa, Ontario, K1A 0B1, Canada` → last Canadian postal `[A-Z]\d[A-Z] ?\d[A-Z]\d` in that span.
- Payment: `<h2 id="payment-option-text-default" ...><span class="break-word">Paying with Visa 0000</span>` → `paymentPresent` = id present with non-empty text.
- Place order: `id="submitOrderButtonId"` or `id="placeOrder"`.

Confirmation (hand-made; real one unseen): placed when URL matches `/thankyou|/gp/buy/thankyou/` OR html contains `Order placed, thank` (case-insensitive). `orderId` = first `\d{3}-\d{7}-\d{7}` in html, else `null`.

- [ ] **Step 1: Write failing tests**

```ts
it('reads checkout summary', () => expect(parseCheckoutPage(fx('checkout.html'))).toEqual({ itemsSubtotal: 91.28, orderTotal: 103.15, postalCode: 'K1A0B1', paymentPresent: true, placeOrderPresent: true }))
it('missing place order button', () => expect(parseCheckoutPage(fx('checkout-no-placeorder.html')).placeOrderPresent).toBe(false))
it('normalises postal', () => expect(normalisePostal(' k1a 0b1 ')).toBe('K1A0B1'))
it('confirmation with order id', () => expect(parseOrderConfirmation(fx('confirmation.html'), 'https://www.amazon.ca/gp/buy/thankyou/handlers/display.html')).toEqual({ placed: true, orderId: '702-1234567-1234567' }))
it('checkout page is not a confirmation', () => expect(parseOrderConfirmation(fx('checkout.html'), 'https://www.amazon.ca/checkout/p/p-1/spc').placed).toBe(false))
it.skipIf(!existsSync('spike-output/checkout.html'))('real checkout capture parses', () => {
  expect(parseCheckoutPage(readFileSync('spike-output/checkout.html', 'utf8'))).toMatchObject({ itemsSubtotal: 91.28, orderTotal: 103.15, paymentPresent: true, placeOrderPresent: true })
})
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(amazon): checkout and confirmation parsers`.

---

### Task 3: Config and lock file

**Files:**
- Create: `src/amazon/config.ts`, `src/amazon/lock.ts`, `tests/amazon/config.test.ts`, `tests/amazon/lock.test.ts`
- Modify: `.env.example` (add the six `AMAZON_*` vars from the spec with comments)

**Interfaces — Produces:**
```ts
export interface AmazonConfig { asins: string[]; pollMs: number; maxItemPrice: number; dryRun: boolean; expectPostal: string | null; healthcheckUrl?: string }
export function parseAmazonConfig(env: NodeJS.ProcessEnv): AmazonConfig   // throws Error with message naming the var

export type LockState = { state: 'pending' | 'placed'; at: string; asin: string; orderId: string | null }
export interface Lock { read(): LockState | null; writePending(asin: string): void; markPlaced(orderId: string | null): void }
export function fileLock(path: string): Lock
export const DEFAULT_LOCK_PATH: string   // join(homedir(), '.ps5-amazon-purchased')
```

Config defaults: `asins` `['B0DGYL8TDZ','B0FTMY4YZ2']`; each must match `/^[A-Z0-9]{10}$/`; `pollMs` 10000 (whole number ≥ 5000); `maxItemPrice` 1200 (positive number); `expectPostal` normalised via `normalisePostal`. Lock is JSON; `writePending` writes synchronously (`writeFileSync`) so it is on disk before the click; corrupt/unreadable file → `read()` returns `{ state: 'pending', ... }`-equivalent (treat as locked, never as absent).

- [ ] **Step 1: Write failing tests**

```ts
it('defaults', () => expect(parseAmazonConfig({})).toEqual({ asins: ['B0DGYL8TDZ', 'B0FTMY4YZ2'], pollMs: 10000, maxItemPrice: 1200, dryRun: true, expectPostal: null, healthcheckUrl: undefined }))
it.each(['true', 'False', '0', 'no', ''])('dry run unless exactly "false" (%s)', v => expect(parseAmazonConfig({ AMAZON_DRY_RUN: v, AMAZON_EXPECT_POSTAL: 'K1A 0B1' }).dryRun).toBe(true))
it('armed requires postal', () => expect(() => parseAmazonConfig({ AMAZON_DRY_RUN: 'false' })).toThrow(/AMAZON_EXPECT_POSTAL/))
it('armed with postal', () => expect(parseAmazonConfig({ AMAZON_DRY_RUN: 'false', AMAZON_EXPECT_POSTAL: 'k1a 0b1' })).toMatchObject({ dryRun: false, expectPostal: 'K1A0B1' }))
it('rejects poll < 5000', () => expect(() => parseAmazonConfig({ AMAZON_POLL_MS: '4999' })).toThrow(/AMAZON_POLL_MS/))
it('rejects bad ASIN', () => expect(() => parseAmazonConfig({ AMAZON_ASINS: 'B0DGYL8TDZ,abc' })).toThrow(/AMAZON_ASINS/))
// lock.test.ts (tmp dir)
it('absent → null', ...)                       // read() === null
it('pending then placed round-trips', ...)    // writePending('B0DGYL8TDZ') → state 'pending'; markPlaced('702-1-1') → state 'placed', orderId '702-1-1'
it('corrupt file reads as locked', ...)       // write 'not json' → read() !== null
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement both modules; update `.env.example`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(amazon): config and one-order lock`.

---

### Task 4: Buyer state machine

**Files:**
- Create: `src/amazon/buyer.ts`, `tests/amazon/buyer.test.ts`

**Interfaces:**
- Consumes: Task 1–3 exports.
- Produces:
```ts
export type BuyNowResult = 'checkout' | 'popup' | 'signin' | 'unknown'
export interface CheckoutDriver {
  openProduct(asin: string): Promise<string>                 // live page HTML in the warm tab
  clickBuyNow(): Promise<BuyNowResult>
  checkoutHtml(): Promise<string>
  clickPlaceOrder(): Promise<void>
  waitForConfirmation(timeoutMs: number): Promise<{ html: string; url: string } | null>
}
export type PurchaseOutcome =
  | { kind: 'ordered'; asin: string; orderId: string | null; summary: CheckoutSummary }
  | { kind: 'dryRun'; asin: string; summary: CheckoutSummary }
  | { kind: 'aborted'; asin: string; reason: string }          // nothing ordered, safe to keep watching
  | { kind: 'popup'; asin: string }                           // owner must finish by hand
  | { kind: 'uncertain'; asin: string; reason: string }       // Place order clicked, no confirmation
export function attemptPurchase(asin: string, deps: { driver: CheckoutDriver; config: AmazonConfig; lock: Lock }): Promise<PurchaseOutcome>
```

Sequence: lock present → `aborted 'locked'`. `openProduct` → `parseProductPage`; not `isBuyable(…, asin, cap)` → `aborted` with the failing condition. Remember `livePrice`. `clickBuyNow`: `popup` → `popup`; `signin`/`unknown` → `aborted`. Parse checkout; abort if `!placeOrderPresent`, `!paymentPresent`, `itemsSubtotal===null`, `itemsSubtotal > maxItemPrice`, `Math.abs(itemsSubtotal - livePrice) > 1` (quantity-1 proxy), or `expectPostal && postalCode !== expectPostal`. Dry run → `dryRun` (no click). Armed → `lock.writePending(asin)` → `clickPlaceOrder()` → `waitForConfirmation(30000)` → `parseOrderConfirmation`: placed → `lock.markPlaced(orderId)` → `ordered`; else / throw after click → `uncertain` (lock stays pending). Any throw *before* `clickPlaceOrder` → `aborted`.

- [ ] **Step 1: Write failing tests** (fake driver records calls; fixtures from Tasks 1–2)

```ts
it('dry run reaches checkout and never clicks place order', async () => { /* expect(outcome.kind).toBe('dryRun'); expect(driver.clickPlaceOrder).not.toHaveBeenCalled(); expect(lock.writePending).not.toHaveBeenCalled() */ })
it('armed: writes pending before clicking, then placed', async () => { /* invocationCallOrder writePending < clickPlaceOrder; markPlaced('702-1234567-1234567'); kind 'ordered' */ })
it('armed: no confirmation → uncertain, lock stays pending', async () => { /* waitForConfirmation → null; markPlaced not called */ })
it('armed: clickPlaceOrder throws → uncertain', async () => {})
it('aborts on ASIN mismatch on live page', async () => { /* live page ASIN B0FTMY4YZ2, requested B0DGYL8TDZ; clickBuyNow not called */ })
it('aborts on one-click page without clicking', async () => {})
it('popup → popup, nothing else clicked', async () => {})
it('signin after Buy Now → aborted', async () => {})
it.each([
  ['subtotal over cap', { itemsSubtotal: 1200.01 }],
  ['subtotal ≠ live price (qty 2)', { itemsSubtotal: 2199.98 }],
  ['postal mismatch', { postalCode: 'M5V3L9' }],
  ['no place order button', { placeOrderPresent: false }],
  ['no payment', { paymentPresent: false }],
])('armed aborts before clicking: %s', async () => { /* clickPlaceOrder and writePending not called */ })
it('lock present → aborted, driver untouched', async () => {})
```
(Over-checkout values: use a checkout fixture variant or `vi.spyOn` on `parseCheckoutPage`; the in-stock product fixture price is 1099.99, so build checkout HTML with `$1,099.99` for the happy path.)

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(amazon): buyer state machine with dry run and one-order lock`.

---

### Task 5: Playwright session and driver

**Files:**
- Create: `src/amazon/session.ts`, `tests/amazon/session.test.ts`

**Interfaces — Produces:**
```ts
export const PROFILE_DIR: string                                   // join(homedir(), '.ps5-amazon-chrome-profile')
export interface AmazonSession {
  fetchProduct(asin: string): Promise<string>                      // context.request.get, timeout 8000
  driver: CheckoutDriver
  close(): Promise<void>
}
export function openSession(profileDir?: string): Promise<AmazonSession>
export const productUrl: (asin: string) => string                  // `https://www.amazon.ca/dp/${asin}?th=1&psc=1&language=en_CA`
```

`openSession`: `chromium.launchPersistentContext(profileDir, { channel: 'chrome', headless: false, viewport: null, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })` from plain `playwright`. One warm page kept open. `fetchProduct` sends `Accept-Language: en-CA,en;q=0.9`; non-2xx still returns body (parser classifies). Driver: port from `scripts/spike-amazon-addtocart.ts` — `openProduct` = `goto(productUrl, {waitUntil:'domcontentloaded', timeout: 15000})` + `content()`; `clickBuyNow` = click `#buy-now-button` then race (20s) `waitForURL(/\/(checkout|gp\/buy)\//)`→`checkout`, selector `#turbo-checkout-iframe, iframe[name*="turbo"]`→`popup`, `waitForURL(/\/ap\/(signin|mfa|cvf)/)`→`signin`, else `unknown`; `checkoutHtml` waits for `#subtotals, [data-shimmer-target="ordertotals-amount"]` (15s) then `content()`; `clickPlaceOrder` clicks `#submitOrderButtonId, #placeOrder` (first, 10s); `waitForConfirmation` waits `waitForURL(/thankyou/)` up to timeout, returns `{html,url}` or `null`. No pages are opened per check, so no `page.close()` per cycle; `close()` closes the context.

- [ ] **Step 1: Write failing tests** — `vi.mock('playwright')`; assert `launchPersistentContext` called with `channel: 'chrome'`, `headless: false`, all three `handle*: false`; `fetchProduct('B0DGYL8TDZ')` calls `request.get(productUrl('B0DGYL8TDZ'), expect.objectContaining({ timeout: 8000 }))` and returns the body; `driver.clickBuyNow()` returns `'popup'` when the selector wait resolves first and the URL waits never resolve.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(amazon): Playwright session and checkout driver`.

---

### Task 6: Watcher

**Files:**
- Create: `src/amazon/watcher.ts`, `tests/amazon/watcher.test.ts`

**Interfaces:**
- Consumes: `parseProductPage`, `isBuyable`, `attemptPurchase`, `Lock`, `AmazonConfig`, `sendNotification` shape.
- Produces:
```ts
export interface WatcherDeps {
  config: AmazonConfig
  fetchProduct: (asin: string) => Promise<string>
  purchase: (asin: string) => Promise<PurchaseOutcome>
  lock: Lock
  notify: (n: Notification) => Promise<void>          // Notification from src/notify.ts
  now?: () => number
}
export class AmazonWatcher {
  constructor(deps: WatcherDeps)
  tick(): Promise<void>                    // one poll of all ASINs; no-op while a previous tick runs
  nextDelayMs(): number                    // pollMs normally; backoff when blocked
  status(): 'watching' | 'backoff' | 'loggedOut' | 'locked' | 'dryRunLatched'
  summary(now: number): string             // 24h: checks, blocked, errors, attempts, last check time, status, mode
}
```

Behaviour per tick:
- `lock.read()` non-null → status `locked`, no fetches, notify once (`🛒 Amazon Auto-Buy Locked`, p4, includes state/orderId).
- Status `loggedOut` or `dryRunLatched` → fetch/log only, never purchase.
- Fetch all ASINs with `Promise.allSettled`; rejected → error count.
- Any `blocked` → status `backoff`, delay doubles from `pollMs` up to 300000; notify once per episode (`🛒 Amazon Auto-Buy Blocked`, p4). First clean tick → reset delay, notify `🛒 Amazon Auto-Buy Recovered` (p3).
- Any `loggedOut` → status `loggedOut` permanently, notify once (`🛒 Amazon Auto-Buy Logged Out`, p5: "log in with `npx tsx scripts/spike-amazon-detector.ts login` and restart").
- First buyable ASIN (config order) → notify `🛒 Amazon Auto-Buy PS5 Pro Detected` (p5, price + link) → `purchase(asin)`; only one purchase per tick. Rate limit: max 3 purchase calls per rolling 10 min.
- Outcome handling: `ordered` → `🛒 Amazon Auto-Buy ORDER PLACED` (p5, order id, items/total), status `locked`. `dryRun` → `🛒 Amazon Auto-Buy Dry Run Reached Checkout` (p4, summary), status `dryRunLatched`. `popup` → `🛒 Amazon Auto-Buy Finish By Hand` (p5, link). `uncertain` → `🛒 Amazon Auto-Buy Order Uncertain` (p5, "check Your Orders; delete ~/.ps5-amazon-purchased to re-arm"), status `locked`. `aborted` → `🛒 Amazon Auto-Buy Attempt Failed` (p4, reason).
- Notify failures are logged, never thrown.

- [ ] **Step 1: Write failing tests** (fake deps; fixtures from Task 1)

```ts
it('out of stock: fetches both ASINs, no purchase', ...)
it('buyable → detected notify then purchase once', ...)
it('both ASINs buyable in same tick → one purchase (first in config order)', ...)
it('max 3 purchases per 10 min', ...)                // 4 buyable ticks with now() advancing 1 min → purchase called 3 times
it('blocked → backoff doubles to 300000 cap, one notify; clean tick → reset + recovered', ...)
it('logged out → one notify, never purchases afterwards even if buyable', ...)
it('pending lock at start → no fetch, no purchase, one locked notify', ...)
it('ordered → locked, later ticks do nothing', ...)
it('dryRun outcome → latched, no further purchase calls', ...)
it('uncertain → locked', ...)
it('notify rejection does not throw from tick', ...)
it('overlapping tick is skipped', ...)
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(amazon): watcher with backoff, rate limit and lock handling`.

---

### Task 7: Entry point, notifications, docs

**Files:**
- Create: `src/amazon/index.ts`
- Modify: `src/heartbeat.ts` (add optional `title` param, default `'✅ PS5 Tracker Alive'`), `tests/heartbeat.test.ts`
- Commit as-is: `scripts/spike-amazon-detector.ts`, `scripts/spike-amazon-addtocart.ts`, `.gitignore` (`spike-output/`)
- Modify: `package.json` scripts: `"amazon": "caffeinate -s tsx src/amazon/index.ts"`, `"amazon:login": "tsx scripts/spike-amazon-detector.ts login"`
- Modify: `README.md` (new "Amazon.ca auto-buy" section: login, dry run → armed, lock file, notifications table rows), `AGENTS.md` (replace "Amazon CA is intentionally not tracked… Do not re-add it." with: Amazon.ca is handled only by the separate auto-buy process `src/amazon/`; never add it to the stock tracker; add the module tree and the never-click rules)

**Interfaces — Consumes:** everything above; `createShutdown`, `pingHealthcheck`, `scheduleHeartbeat(ref, stats, title)`.

Entry: `dotenv/config`; require `NTFY_TOPIC`; `parseAmazonConfig` (exit 1 with message on throw); `openSession()`; build `AmazonWatcher` with `purchase = asin => attemptPurchase(asin, { driver: session.driver, config, lock })`; start notification `🛒 Amazon Auto-Buy Started` (p3): mode `DRY RUN`/`ARMED`, ASINs, interval, lock state. Loop with `setTimeout(tickLoop, watcher.nextDelayMs())` (not setInterval, so backoff applies); after each tick `pingHealthcheck(config.healthcheckUrl)`. Heartbeat title `🛒 Amazon Auto-Buy Alive` with `watcher.summary`. Shutdown via `createShutdown`: notify `🛒 Amazon Auto-Buy Stopped` (p4, reason + summary), cleanup clears timer and `session.close()`. Same SIGINT/SIGTERM/SIGHUP/crash wiring as `src/index.ts`.

- [ ] **Step 1:** Failing test in `tests/heartbeat.test.ts`: custom title is sent (`expect(sendNotification).toHaveBeenCalledWith(expect.objectContaining({ title: '🛒 Amazon Auto-Buy Alive' }))`); existing default-title test still passes.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement heartbeat param, `src/amazon/index.ts`, scripts, docs.
- [ ] **Step 4:** `npm test` → all PASS; `npx tsc --noEmit` → no errors.
- [ ] **Step 5: Manual dry-run check (owner present).** `npm run amazon` with `AMAZON_DRY_RUN` unset → Started notification says DRY RUN; console shows both ASINs checked every 10s; Ctrl+C → Stopped notification with summary. Then `AMAZON_ASINS=B0C87D6Q1T AMAZON_MAX_ITEM_PRICE=150 npm run amazon` (boots, in stock, Amazon.ca) → Detected + Dry Run Reached Checkout notifications, Place order never clicked; close the window.
- [ ] **Step 6:** Commit `feat(amazon): auto-buy entry point, notifications and docs` (include the spike scripts and `.gitignore`).

---

## Not in this plan

- Arming (`AMAZON_DRY_RUN=false`) is the owner's action after reviewing Task 7's dry run.
- Quick-checkout pop-up support (spec: later, needs a real fixture).
- Spike scripts stay as dev tools; `scripts/spike-amazon-detector.ts login` is the login command.
