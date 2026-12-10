# Amazon Fast Detection and Purchase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut Amazon.ca restock → Place order from ~4–5 s to ~1.5–2 s: streamed product checks, optional parallel checks, three buy modes (`browser`, `hybrid`, `direct`), and a bank-check (3-D Secure) alert.

**Architecture:** Checks stream the product page with Node `fetch` (cookies + user agent copied from the Chrome context) and stop at the end of the `#addToCart` form. A ticker starts up to N checks in flight; the watcher serialises results and hands the HTML that found stock to the buyer. The buyer runs one of three Buy Now / Place order paths, all sharing today's gates, then waits for either the thank-you page or the bank check.

**Tech Stack:** Node 20, TypeScript 5 (strict, ESM, `.ts` imports), Playwright 1.65 (`channel: 'chrome'` persistent context), Vitest 2.

**Spec:** `docs/superpowers/specs/2026-12-10-amazon-fast-buy-design.md` (extends `2026-11-30-amazon-autobuy-design.md`).

## Global Constraints

- Work in a git worktree outside the main checkout, branch `feat/amazon-fast-buy`. The launchd agent runs the main checkout (`scripts/launchd/install.sh` takes the repo from its own path): **always restart the agent with the main checkout's `scripts/launchd/install.sh amazon`, never the worktree's.**
- TDD for every `src/` change: failing test first. `.ts` extensions on local imports.
- `AMAZON_BUY_MODE`: `browser` | `hybrid` | `direct`; default `hybrid`. `direct` is accepted only once Task 9 lands.
- `AMAZON_PARALLEL_CHECKS`: integer 1–4, default 1.
- `AMAZON_VERIFY_WAIT_MS`: integer ≥ 30000, default 600000 (10 min).
- Product check timeout 8000 ms (whole request incl. body). Every `goto` has `timeout: 15000`.
- Every `context.request.*` response is `dispose()`d in `finally`. Every stream reader is cancelled in `finally`. No `route()`.
- Never Place order in dry run, by click or by HTTP POST. Pending lock written (synchronously) before the Place order click or POST.
- `hybrid`/`direct` send only the `#addToCart` form with `submit.buy-now`. Never 1-Click, never the quick-checkout (turbo) pop-up.
- Never automate CAPTCHAs, sign-in pages or the bank check. The owner enters the bank PIN.
- Gates unchanged: seller `A3DWYIK6Y9EEQB`, price known and ≤ cap, subtotal within $1 of live price, 1 line item, postal = `AMAZON_EXPECT_POSTAL`, payment present.
- Bank-check alert: title `🛒 Amazon Auto-Buy Enter Bank PIN`, priority 5, message `Amazon is verifying the payment for <ASIN> with your bank. Enter the PIN from your banking app in the Chrome window on the Mac.`
- Committed fixtures contain no name, address, card digits, order ids, session ids or CSRF tokens. Raw captures stay in `~/.ps5-amazon-debug/` (dir 0700, files 0600).
- Test script lock file: `~/.ps5-amazon-test-lock` (never `~/.ps5-amazon-purchased`).
- Verification for every task: `npx vitest run <its test files>` then `npm test` and `npx tsc --noEmit` (both pass on master today).

## Review Focus

1. **Buy box split across stream chunks** (a tag cut mid-chunk): the scanner must return the same end index as on the whole page, and never stop before `#buy-now-button`. Pinned in Task 2 (every-split-point test).
2. **Stale clean result after a block** with parallel checks: a check that started before the block must not end backoff or send "Recovered". Pinned in Task 6.
3. **Two parallel checks both see stock**: exactly one purchase starts. Pinned in Task 6.
4. **Bank-check marker on a normal checkout page**: `isBankCheck` must be false on checkout pages, or every order gets a false PIN alert. Pinned in Task 7 (checkout fixtures from the capture).
5. **Buy Now form with a quantity selector or 1-Click markers**: `buyNowForm` forces `quantity=1` and refuses 1-Click. Pinned in Task 8.

---

### Task 1: Worktree, capture script, capture run (owner gate)

**Files:**
- Create: `scripts/amazon-capture.ts` (throwaway-style like `scripts/spike-amazon-detector.ts`; no tests)
- Modify: `docs/superpowers/specs/2026-12-10-amazon-fast-buy-design.md` (append "Capture findings")
- Create: `tests/amazon/fixtures/product-buybox-signedin.html`, `tests/amazon/fixtures/bankcheck.html`, and (if C is viable) `tests/amazon/fixtures/checkout-http.html`

**Interfaces:**
- Produces: fixtures and findings used by Tasks 2, 7, 8, 9. Decisions recorded in the spec: stop marker confirmed or changed; whether the PS5 out-of-stock page has an `#addToCart` form; whether C is viable; which bank-check marker is absent from normal checkout pages; the exact field list Chrome sends for Buy Now.

- [ ] **Step 1: Create the worktree** with superpowers:using-git-worktrees, branch `feat/amazon-fast-buy`, outside the main checkout. Run `npm ci`; symlink the main checkout's `.env` into it. Expected: `npm test` and `npx tsc --noEmit` pass in the worktree.

- [ ] **Step 2: Write `scripts/amazon-capture.ts <ASIN>`.** Opens `~/.ps5-amazon-chrome-profile` with the same launch options as `openSession`. Writes to `~/.ps5-amazon-debug/capture-<ISO time>/`. Never clicks or POSTs Place order. In order:
  1. `context.request.get` the item page and the PS5 page (`B0FTMY4YZ2`), full body → `product.html`, `ps5-product.html` (dispose each).
  2. Node `fetch` of the item page with the context's cookies and `navigator.userAgent`, streaming; record ms and byte offset when `id="addToCart"`, `id="buy-now-button"`, the `</form>` closing `#addToCart`, and `id="productTitle"` arrive → `timings.json`.
  3. Chrome: `page.on('request')` records method, URL, postData for URLs matching `/handle-buy-box|\/checkout\//` → `requests.json`. Load the item page, refuse if `#one-click-button` exists, click `#buy-now-button`, wait up to 20 s for `/checkout/` or Place order, save `chrome-checkout.html` + screenshot.
  4. HTTP: parse `#addToCart` hidden inputs + `submit.buy-now`, `context.request.post` with `maxRedirects: 0` → `buynow-response.json` (status, Location; drop Set-Cookie). Then `context.request.get(Location)` following redirects → `http-checkout.html` + final URL.

- [ ] **Step 3: Owner gate.** Ask the owner for an in-stock ASIN sold by Amazon.ca with a Buy Now button, and for OK to pause the watcher ~10 min. Then:
```bash
launchctl bootout gui/$(id -u)/com.ps5tracker.amazon
npx tsx scripts/amazon-capture.ts <ASIN>
scripts/launchd/install.sh amazon   # from the main checkout, never a worktree
```
Expected: capture dir with all files; agent running again (`tail ~/Library/Logs/ps5-tracker/amazon.log` shows fetch lines).

- [ ] **Step 4: Record findings** in the spec: signed-in timings; stop marker valid on `product.html` and `ps5-product.html` (if the PS5 page has no `#addToCart`, say so: checks read the whole page there); C viable only if `http-checkout.html` passes `parseCheckoutPage` gates (subtotal, seller, postal, payment, Place order) AND the Place order button sits in a plain `<form>`; which of `#pmts-form-continue`, `cardinaltrusted.com` appear on `chrome-checkout.html`/`http-checkout.html`; Chrome's Buy Now field names vs the hidden inputs. Tell the owner if C is dropped.

- [ ] **Step 5: Hand-make scrubbed fixtures** from the capture's structure (and, for `bankcheck.html`, from `~/.ps5-amazon-debug/2026-12-04T19-10-15-406Z-no-confirmation-after-place-order.html`): same tag order and ids, fake values (`TOKEN`, `000-0000000-0000000`, `Test`, `K1A 0B1`). `product-buybox-signedin.html` keeps the real order: nav line, `#addToCart` form (hidden inputs incl. duplicate `anti-csrftoken-a2z`, `#corePrice_feature_div`, `#availability`, `#buy-now-button`, a `<select name="quantity">`), `</form>`, then `#productTitle` after the form.

- [ ] **Step 6: Commit**
```bash
git add scripts/amazon-capture.ts tests/amazon/fixtures docs/superpowers/specs/2026-12-10-amazon-fast-buy-design.md docs/superpowers/plans/2026-12-10-amazon-fast-buy.md
git commit -m "chore(amazon): capture script, findings and fixtures for fast buy"
```

### Task 2: Buy-box scanner and stream reader

**Files:**
- Create: `src/amazon/stream.ts`
- Modify: `src/amazon/parse.ts` (page recognition)
- Test: `tests/amazon/stream.test.ts`, `tests/amazon/parse-product.test.ts`

**Interfaces:**
- Produces:
  - `createBuyBoxScanner(): (html: string) => number` — incremental; each call gets the whole text so far and returns the index just past the `</form>` that closes the `<form … id="addToCart" …>` (balanced `<form`/`</form>` counting from that opening tag), or `-1`.
  - `readUntil(body: ReadableStream<Uint8Array>, stopAt: (html: string) => number, maxBytes?: number): Promise<{ html: string; bytes: number; stoppedEarly: boolean }>` — UTF-8 decodes chunks; returns `html.slice(0, end)` once `stopAt` ≥ 0; cancels the reader in `finally`; `maxBytes` default 4_000_000 (stops reading, `stoppedEarly: true`).
  - `parseProductPage`: a page counts as a product page if it has `id="productTitle"` **or** `id="addToCart"` (was productTitle only).

- [ ] **Step 1: Write failing tests** in `tests/amazon/stream.test.ts`:
  - `scanner finds the end of #addToCart in the signed-in fixture` → index equals `html.indexOf('</form>', html.indexOf('id="addToCart"')) + '</form>'.length` and the slice contains `id="buy-now-button"`.
  - `scanner gives the same index for every split point` → for each `i` in `0..html.length`, `scan(html.slice(0, i))` then `scan(html)` on one scanner returns the whole-page index.
  - `scanner counts a nested <form> inside #addToCart` → for `<form id="addToCart"><form></form><input id="buy-now-button"></form>` the end is after the second `</form>`.
  - `scanner returns -1 with no #addToCart` (e.g. `product-blocked.html`).
  - `readUntil stops at the marker and cancels the stream` → body from chunks `['<form id="addToCart">', '</form>', 'TAIL']`; result html ends with `</form>`, `stoppedEarly: true`, the stream's `cancel` was called, `'TAIL'` never read.
  - `readUntil reads everything when the marker never comes` → `stoppedEarly: false`, html is the full text.
  - `readUntil stops at maxBytes`.
  And in `parse-product.test.ts`: `a page cut at the end of #addToCart (no productTitle) parses as ok and buyable` using `product-buybox-signedin.html` sliced at the scanner end, asserting `isBuyable(state, <fixture ASIN>, 1200)`.

- [ ] **Step 2: Run** `npx vitest run tests/amazon/stream.test.ts tests/amazon/parse-product.test.ts` → FAIL (module missing / blocked 'no productTitle').
- [ ] **Step 3: Implement** `src/amazon/stream.ts` and the parse change. Scanner keeps its position between calls and never counts a tag twice.
- [ ] **Step 4: Run** the same command → PASS; `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(amazon): buy-box stream scanner`.

### Task 3: Streamed product check in the session

**Files:**
- Modify: `src/amazon/session.ts` (`fetchProduct`)
- Test: `tests/amazon/session.test.ts`

**Interfaces:**
- Consumes: `createBuyBoxScanner`, `readUntil` (Task 2).
- Produces: `AmazonSession.fetchProduct(asin: string): Promise<string>` — same signature, now streamed; returns the HTML up to the end of `#addToCart` (or the whole body). `cookieHeader(cookies: { name: string; value: string }[]): string` exported from `session.ts` (`'a=1; b=2'`).

- [ ] **Step 1: Write failing tests** (stub `fetch` with `vi.stubGlobal`; add `cookies` to the mocked context and `evaluate` to the mocked page):
  - `fetchProduct sends the context cookies and Chrome user agent` → fetch called with `productUrl(asin)`, headers `Cookie: 'session-id=S; at-acbca=T'`, `User-Agent` = value returned by `page.evaluate`, `Accept-Language: 'en-CA,en;q=0.9'`; `context.cookies` called with `'https://www.amazon.ca'`.
  - `fetchProduct returns only the buy box and cancels the body` → body streams `product-buybox-signedin.html` + `'<div>REVIEWS</div>'`; result ends with `</form>`; stream `cancel` called.
  - `fetchProduct returns the body for non-2xx` (status 503 body `'<html>x</html>'`).
  - `fetchProduct passes an 8000 ms timeout signal` → `init.signal` is an `AbortSignal`.
  - `cookieHeader joins name=value pairs with '; '`.
  - Remove the tests that assert `context.request.get` + `dispose` for `fetchProduct`.
- [ ] **Step 2: Run** `npx vitest run tests/amazon/session.test.ts` → FAIL.
- [ ] **Step 3: Implement.** User agent read once in `openSession` via `page.evaluate(() => navigator.userAgent)`. Cookies read per check. `signal: AbortSignal.timeout(8000)`.
- [ ] **Step 4: Run** → PASS; `npm test`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(amazon): stream product checks and stop at the buy box`.

### Task 4: Config for buy mode, parallel checks, bank-check wait

**Files:**
- Modify: `src/amazon/config.ts`, `.env.example`, test configs in `tests/amazon/{buyer,watcher}.test.ts` (add the new fields)
- Test: `tests/amazon/config.test.ts`

**Interfaces:**
- Produces: `export type BuyMode = 'browser' | 'hybrid' | 'direct'`; `AmazonConfig` gains `buyMode: BuyMode`, `parallelChecks: number`, `verifyWaitMs: number`.

- [ ] **Step 1: Write failing tests:**
  - defaults → `{ buyMode: 'hybrid', parallelChecks: 1, verifyWaitMs: 600000 }`.
  - `AMAZON_BUY_MODE=browser` → `'browser'`; `=direct` throws until Task 9 (`AMAZON_BUY_MODE must be one of browser, hybrid, got "direct"`); `=fast` throws the same message with `"fast"`.
  - `AMAZON_PARALLEL_CHECKS`: `'2'` → 2; `'0'`, `'5'`, `'1.5'`, `'x'` throw `AMAZON_PARALLEL_CHECKS must be a whole number from 1 to 4, got "<v>"`.
  - `AMAZON_VERIFY_WAIT_MS`: `'30000'` → 30000; `'29999'`, `'x'` throw `AMAZON_VERIFY_WAIT_MS must be a whole number >= 30000, got "<v>"`.
- [ ] **Step 2: Run** `npx vitest run tests/amazon/config.test.ts` → FAIL.
- [ ] **Step 3: Implement**; document the three variables in `.env.example` next to the other `AMAZON_*` lines.
- [ ] **Step 4: Run** → PASS; `npm test`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(amazon): buy mode, parallel checks and bank-check wait settings`.

### Task 5: Ticker

**Files:**
- Create: `src/amazon/ticker.ts`
- Test: `tests/amazon/ticker.test.ts` (fake timers)

**Interfaces:**
- Produces: `startTicker(o: { tick: () => Promise<void>; maxInFlight: number; delayMs: () => number }): { stop(): void }`. Starts a tick when fewer than `maxInFlight` are running and at least `delayMs()` (re-read every time) has passed since the last start; never two starts less than `MIN_GAP_MS = 50` apart; a rejected tick is logged and does not stop the ticker; `stop()` prevents further starts.

- [ ] **Step 1: Write failing tests** (record start times with `Date.now()` under fake timers):
  - `one in flight, 100 ms delay, 30 ms ticks → starts at 0, 100, 200`.
  - `one in flight, tick longer than delay → next starts as soon as it ends` (250 ms ticks, 100 ms delay → 0, 250, 500).
  - `two in flight, 300 ms delay, 600 ms ticks → starts at 0, 300, 600, 900 and never more than 2 running`.
  - `delay changes take effect on the next start` (delay 100 → 1000 after first tick).
  - `0 ms delay with instant ticks → starts at least 50 ms apart`.
  - `a rejected tick does not stop the ticker`.
  - `stop() prevents further starts`.
- [ ] **Step 2: Run** `npx vitest run tests/amazon/ticker.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(amazon): ticker for parallel checks`.

### Task 6: Watcher for parallel checks; index uses the ticker

**Files:**
- Modify: `src/amazon/watcher.ts`, `src/amazon/index.ts`
- Test: `tests/amazon/watcher.test.ts`

**Interfaces:**
- Consumes: `startTicker` (Task 5), `config.parallelChecks` (Task 4).
- Produces:
  - `WatcherDeps.purchase: (asin: string, productHtml: string) => Promise<PurchaseOutcome>` (gets the HTML of the check that found stock).
  - `tick()` may run up to `config.parallelChecks` at once; more return `{ ok: true }` without fetching. While a purchase runs, ticks return at once without fetching.
  - `nextDelayMs()`: in backoff the backoff delay; else `max(pollMs, round(avgCheckMs / parallelChecks))`, `avgCheckMs` = EWMA (α 0.2) of each tick's slowest fetch, 0 before the first.
  - `busy()`: true while any tick or a purchase runs.
  - Each fetch log line adds KB read: `B0FTMY4YZ2 640ms 430KB ok`.
  - `nextTickDelay` removed (superseded by the ticker).
  - `index.ts`: `startTicker({ tick, maxInFlight: config.parallelChecks, delayMs: () => watcher.nextDelayMs() })`, stopped in shutdown cleanup; startup message adds `Buy mode: <mode>` and `Parallel checks: <n>`; `purchase: (asin, _html) => attemptPurchase(asin, deps)` until Task 8.

- [ ] **Step 1: Write failing tests:**
  - `purchase receives the HTML that found stock` → `purchase` called with `(A1, BUYABLE_A1)`.
  - `two ticks in flight that both see stock start one purchase` → parallelChecks 2, fetch promises resolved manually; `purchase` called once.
  - `a third tick with parallelChecks 2 does not fetch`.
  - `ticks during a purchase do not fetch`.
  - `a clean result from a check started before the block does not end backoff` → tick 1 starts, tick 2 starts, tick 2 returns BLOCKED, tick 1 returns OOS: `status()` stays `'backoff'`, no `Recovered` title.
  - `nextDelayMs is max(pollMs, avg/parallel)` → pollMs 0, parallel 2, fetch takes 600 ms (clock) → 300; pollMs 10000 → 10000.
  - Delete the `nextTickDelay` tests.
- [ ] **Step 2: Run** `npx vitest run tests/amazon/watcher.test.ts` → FAIL.
- [ ] **Step 3: Implement** the watcher (record `blockedAt`; a clean result ends backoff only if its tick started after `blockedAt`), then rewire `index.ts`.
- [ ] **Step 4: Run** → PASS; `npm test`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(amazon): parallel-safe watcher driven by the ticker`.

### Task 7: Bank check after Place order

**Files:**
- Modify: `src/amazon/parse.ts`, `src/amazon/session.ts`, `src/amazon/buyer.ts`, `src/amazon/watcher.ts`, `src/amazon/index.ts`
- Test: `tests/amazon/parse-checkout.test.ts`, `tests/amazon/session.test.ts`, `tests/amazon/buyer.test.ts`, `tests/amazon/watcher.test.ts`

**Interfaces:**
- Consumes: `config.verifyWaitMs` (Task 4); bank-check marker chosen in Task 1.
- Produces:
  - `isBankCheck(html: string): boolean` in `parse.ts` (marker from Task 1; default `id="pmts-form-continue"`).
  - `CheckoutDriver.waitAfterPlaceOrder(timeoutMs: number): Promise<{ kind: 'confirmed'; html: string; url: string } | { kind: 'bankCheck' } | { kind: 'timeout' }>` (replaces the buyer's first `waitForConfirmation` call; `waitForConfirmation` stays for the long wait).
  - `attemptPurchase` deps gain `onBankCheck?: (asin: string) => void`. Steps gain `verify`.
  - `bankCheckNotification(asin: string): Notification` exported from `watcher.ts` (Global Constraints copy, `click: 'https://www.amazon.ca/gp/css/order-history'`).
  - `index.ts` wires `onBankCheck` to `sendNotification(bankCheckNotification(asin))` with errors logged.

- [ ] **Step 1: Write failing tests:**
  - parse: `isBankCheck` true on `bankcheck.html`; false on `checkout.html`, `checkout-soldout.html`, `confirmation.html`, and `checkout-http.html` if it exists.
  - session: `waitAfterPlaceOrder returns bankCheck when the bank form appears` (mock `waitForSelector` for the marker resolves, `waitForURL` never) and `returns confirmed with html and url on the thank-you URL` and `returns timeout`.
  - buyer: `bank check → onBankCheck called once, waits verifyWaitMs, then ordered` (`waitForConfirmation` called with 600000, outcome `ordered`, steps line contains `verify`); `bank check then no confirmation → uncertain 'no confirmation after bank check', lock stays pending` (`markPlaced` not called); `timeout after Place order → uncertain 'no confirmation after Place order'`; existing confirmed-order tests switched to `waitAfterPlaceOrder`.
  - watcher: `bankCheckNotification` has the exact title, message and priority 5.
- [ ] **Step 2: Run** the four test files → FAIL.
- [ ] **Step 3: Implement.** Driver races `waitForURL(/thankyou/)`, `waitForSelector(<marker>, { state: 'attached' })` and the timeout, with losers' rejections caught (as `clickBuyNow` does).
- [ ] **Step 4: Run** → PASS; `npm test`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(amazon): alert for the bank PIN and wait for confirmation`.

### Task 8: Modes `browser` and `hybrid`

**Files:**
- Create: `src/amazon/forms.ts`
- Modify: `src/amazon/buyer.ts`, `src/amazon/session.ts`, `src/amazon/index.ts`
- Test: `tests/amazon/forms.test.ts`, `tests/amazon/buyer.test.ts`, `tests/amazon/session.test.ts`

**Interfaces:**
- Consumes: `config.buyMode` (Task 4), `waitAfterPlaceOrder` (Task 7).
- Produces:
  - `interface FormRequest { action: string; fields: [string, string][] }` (absolute `https://www.amazon.ca` action, fields in document order, HTML entities decoded).
  - `parseForm(html: string, match: (openTag: string) => boolean): FormRequest | null` — hidden/text inputs with a name, checked checkboxes/radios, selects (selected option, else first); no submit buttons.
  - `buyNowForm(html: string): FormRequest | null` — action = the Buy Now button's `formaction` (else the form's action); fields = the `#addToCart` form's fields + `['submit.buy-now', <button value or 'Submit'>]` + `dropdown-selection` / `dropdown-selection-ubb` inputs found anywhere in the page (capture finding); `quantity` forced to `'1'` if present; `null` if no `submit.buy-now` input, or `id="one-click-button"` exists, or the Buy Now tag mentions `1-Click`.
  - `attemptPurchase(asin: string, productHtml: string, deps: Deps): Promise<PurchaseOutcome>` — first checks `isBuyable(parseProductPage(productHtml), …)` in every mode; `browser`: today's flow with progressive `openProduct`; `hybrid`: `buyNowForm(productHtml)` (null → abort `'no buy now form'`) → `driver.submitBuyNow(form, asin)` → today's flow from the Buy Now result on.
  - `CheckoutDriver.submitBuyNow(form: FormRequest, asin: string): Promise<BuyNowResult>` — **(changed after capture: the Buy Now response is the checkout page itself)** Chrome submits the form: if the page is not on `https://www.amazon.ca`, first `goto(productUrl(asin), { waitUntil: 'commit', timeout: 15000 })`; then `page.evaluate` builds a hidden `<form method="post" action=…>` with the fields and calls `submit()`; then the same result race as `clickBuyNow` (checkout URL / pop-up / sign-in / deadline). No `route()`, no Node request.
  - `openProduct` (browser mode): `goto(..., { waitUntil: 'commit', timeout: 15000 })`, wait up to 10000 ms for `#buy-now-button` attached (missing is not an error), return `page.content()`.
  - `index.ts`: `purchase: (asin, html) => attemptPurchase(asin, html, deps)`.
  - The attempt log line names the mode: `attempt <ASIN> (hybrid): …`.

- [ ] **Step 1: Write failing tests:**
  - forms: `buyNowForm on the signed-in fixture` → action `https://www.amazon.ca/checkout/entry/buynow?asin=B0GJGZ278G`, field names equal Chrome's captured list for the fixture's inputs (hidden inputs in order, `items[0.base][quantity]`, `quantity=1`, `submit.buy-now=Submit`, then `dropdown-selection=addr0001`, `dropdown-selection-ubb=addr0001`), no `submit.add-to-cart`, no wishlist submit, no unchecked `gift-wrap`; `buyNowForm on the fixture cut at the end of #addToCart gives the same result`. `quantity select set to 3 → '1'`. `&amp;` in a value decoded to `&`. `returns null for product-oneclick.html`. `returns null without a submit.buy-now input`.
  - buyer: `hybrid posts the Buy Now form, never opens the product page` (`submitBuyNow` called with the form and ASIN; `openProduct`, `clickBuyNow` not called; outcome `ordered`). `hybrid without a buy now form → aborted 'no buy now form', nothing posted`. `hybrid: signin → aborted 'signin after Buy Now'`. `hybrid: thank-you URL after Buy Now → uncertain, pending lock`. `browser mode uses openProduct + clickBuyNow`. `product HTML not buyable → aborted before any driver call` (all modes). `dry run in hybrid → dryRun, clickPlaceOrder not called`. `attempt log line contains '(hybrid)'`.
  - session: `submitBuyNow submits the fields from the page with evaluate and returns checkout on the checkout URL`; `submitBuyNow loads the product page first when the page is not on amazon.ca`; `submitBuyNow → signin on a sign-in URL`; `submitBuyNow → unknown when nothing happens before the deadline`; `openProduct uses waitUntil commit`.
- [ ] **Step 2: Run** the three test files → FAIL.
- [ ] **Step 3: Implement**; share the checkout gate code between modes (one function from today's `reachCheckout` body after Buy Now).
- [ ] **Step 4: Run** → PASS; `npm test`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(amazon): browser and hybrid buy modes`.

### Task 9: Mode `direct` (only if Task 1 found it viable)

If Task 1 recorded C as not viable, skip this task and leave `direct` rejected by config.

**Files:**
- Modify: `src/amazon/forms.ts`, `src/amazon/buyer.ts`, `src/amazon/session.ts`, `src/amazon/config.ts`
- Test: `tests/amazon/forms.test.ts`, `tests/amazon/buyer.test.ts`, `tests/amazon/session.test.ts`, `tests/amazon/config.test.ts`

**Interfaces:**
- Consumes: `FormRequest`, `parseForm` (Task 8), `isBankCheck` (Task 7).
- Produces:
  - `placeOrderForm(html: string): FormRequest | null` — `#spc-form` (action `…/spc/place-order?…`) fields + the first enabled `placeYourOrder1` submit (`'Place your order'`) + `['hasWorkingJavascript', '1']` (Chrome adds it); `null` if no enabled `placeYourOrder1` inside `#spc-form`.
  - `CheckoutDriver.requestBuyNow(form: FormRequest, asin: string): Promise<{ html: string; url: string }>` and `requestPlaceOrder(form: FormRequest, referer: string): Promise<{ html: string; url: string }>` — POST as in `submitBuyNow`, redirects followed (`maxRedirects: 10`), `res.url()` as url, dispose in `finally`.
  - `CheckoutDriver.showInBrowser(url: string): Promise<void>` — `goto(url, { waitUntil: 'commit', timeout: 15000 })`.
  - Buyer `direct`: requestBuyNow → same placed/thank-you checks and checkout gates on the HTTP HTML → dry run stops → `placeOrderForm` (null → aborted `'no place order form'`, before the lock) → `writePending` → `requestPlaceOrder` (throw → uncertain) → confirmation → `ordered`; `isBankCheck` → `onBankCheck`, `showInBrowser(res.url)`, `waitForConfirmation(verifyWaitMs)`; else uncertain `'unknown page after Place order'`.
  - Config accepts `direct`.

- [ ] **Step 1: Write failing tests:** forms `placeOrderForm` on `checkout-http.html` (action + button field), `null` on `checkout-no-placeorder.html`. Buyer: `direct dry run never posts Place order`; `direct writes the pending lock before posting Place order` (call order: `writePending` before `requestPlaceOrder`); `direct: confirmation → ordered with order id`; `direct: bank check → onBankCheck, showInBrowser, then ordered`; `direct: Place order throws → uncertain, lock pending`; `direct: no place order form → aborted, no lock`; `direct: sold out at checkout → aborted 'sold out at checkout'`. Session: request methods dispose responses and follow redirects. Config: `AMAZON_BUY_MODE=direct` → `'direct'`; error message lists `browser, hybrid, direct`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `npm test`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(amazon): direct buy mode`.

### Task 10: Test-buy script

**Files:**
- Create: `src/amazon/test-args.ts`, `scripts/amazon-test-buy.ts`
- Modify: `package.json` (`"amazon:test-buy": "tsx scripts/amazon-test-buy.ts"`)
- Test: `tests/amazon/test-args.test.ts`

**Interfaces:**
- Consumes: `openSession`, `attemptPurchase(asin, html, deps)`, `bankCheckNotification`, `parseAmazonConfig`, `fileLock`.
- Produces: `parseTestArgs(argv: string[]): { asin: string; mode: BuyMode; maxPrice: number; live: boolean }` — `--asin` (10 chars `[A-Z0-9]`), `--mode` (an accepted buy mode), `--max-price` (positive number) required; `--live` optional; anything else throws an `Error` whose message starts with `Usage: npm run amazon:test-buy -- --asin <ASIN> --mode <browser|hybrid|direct> --max-price <N> [--live]`.

- [ ] **Step 1: Write failing tests** for valid args, each missing flag, bad ASIN, bad mode, `--max-price 0`, unknown flag.
- [ ] **Step 2: Run** `npx vitest run tests/amazon/test-args.test.ts` → FAIL.
- [ ] **Step 3: Implement** the parser, then the script: config = env config with `asins: [asin]`, `maxItemPrice: maxPrice`, `dryRun: !live`, `buyMode: mode`; live requires `expectPostal`; deletes `~/.ps5-amazon-test-lock` then uses it; live prints `LIVE: will place a real order for <ASIN> up to $<N> in 5 s (Ctrl+C to cancel)` and waits 5 s; if the profile is in use, prints `Stop the Amazon agent first: launchctl bootout gui/$(id -u)/com.ps5tracker.amazon`; runs one streamed check (prints ms + KB), exits 1 if not buyable, else `attemptPurchase` with `onBankCheck` → console + ntfy; prints the outcome and total ms from check start; closes the session.
- [ ] **Step 4: Run** → PASS; `npm test`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(amazon): test-buy script`.

### Task 11: Docs and full verification

**Files:**
- Modify: `AGENTS.md`, `.env.example` (check complete)

- [ ] **Step 1: Update `AGENTS.md`:** architecture tree (`stream.ts`, `ticker.ts`, `forms.ts`, `test-args.ts`; session/buyer/watcher descriptions); Amazon rules: buy modes and default; "B and C submit only `submit.buy-now` of `#addToCart`; never POST Place order in dry run"; "cancel stream readers in `finally`"; bank-check alert and `AMAZON_VERIFY_WAIT_MS`; `AMAZON_PARALLEL_CHECKS` (raise only after a block-rate run); `npm run amazon:test-buy` (stop the agent first, own lock file).
- [ ] **Step 2: Run** `npm test` and `npx tsc --noEmit` → both pass; report counts.
- [ ] **Step 3: Commit** `docs(amazon): fast buy modes, parallel checks, bank check`.

### Task 12: Live tests (owner) and default mode

- [ ] **Step 1: Owner gate.** Ask for the test ASIN, the max price, and OK to pause the watcher. Stop the agent (`launchctl bootout gui/$(id -u)/com.ps5tracker.amazon`).
- [ ] **Step 2: Dry run each mode:** `npm run amazon:test-buy -- --asin <ASIN> --mode <m> --max-price <N>` for `browser`, `hybrid`, (`direct`). Expected: `dryRun` outcome and a timings line for each.
- [ ] **Step 3: Live, one mode at a time, owner confirms each before it runs:** same commands with `--live`. Expected: `ordered` (or the bank-check alert, then `ordered` after the owner enters the PIN). Owner cancels each order. For `direct` with a bank check, note whether `showInBrowser(res.url)` showed the PIN page; if not, record what did.
- [ ] **Step 4: Restart the agent** with the main checkout's `scripts/launchd/install.sh amazon`.
- [ ] **Step 5: Record** timings per mode in the spec; owner picks the default; change the `buyMode` default + its test + `.env.example` if it is not `hybrid`. Commit.
- [ ] **Step 6: Push and open the PR** (owner merges on GitHub; never merge master locally). After merge, suggest a one-hour run with `AMAZON_PARALLEL_CHECKS=2`, watching `blocked:` lines in `~/Library/Logs/ps5-tracker/amazon.log`.
