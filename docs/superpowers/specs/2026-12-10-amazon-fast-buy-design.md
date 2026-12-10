# Amazon.ca Auto-Buy: Fast Detection and Purchase — Design

Status: DRAFT, for owner review (2026-12-10).
Extends `2026-11-30-amazon-autobuy-design.md`. Everything there still holds unless this doc changes it.

## Intent

PS5 Pro stock on Amazon.ca is gone within seconds. On 2026-12-07 the bot made 15
attempts in one minute; every one reached checkout too late ("sold out at
checkout"). The owner wants the time from restock to Place order cut as far as it
can go, ideally under a second.

Success: restock to Place order click in about 1.5–2 s, down from about 4–5 s.
Under 1 s end to end is not reachable: Amazon needs at least three round trips
(check, Buy Now, checkout) of 150–550 ms each. Detection alone under 1 s is.

## Measurements (2026-12-10)

- Product check today: 1.34 s median (366k logged checks, 0 blocks, `AMAZON_POLL_MS=0`).
  Amazon's first byte arrives after ~150 ms, but the page is 2 MB and streams in over ~1.4 s.
- Signed-in product page (saved 2026-12-04): the Buy Now form `#addToCart` sits at
  320–430 KB of 2.3 MB. `#buy-now-button` at 376 KB, `#corePrice_feature_div` at
  325 KB, `#productTitle` at 547 KB. Signed-out pages reach the buy box at ~400–550 ms.
- On detection, Chrome loads the product page again: 1.6–1.9 s. Buy Now to
  checkout: ~0.55 s.
- Amazon's offers endpoint (`/gp/product/ajax/aodAjaxMain`) answers in 250–350 ms
  (60–100 KB). Not used for now; noted as a possible faster check.
- Node itself spends a few ms per check. The language is not the bottleneck; the
  project stays on Node/TypeScript.

### Bank check after Place order

On 2026-12-04 the one real Place order (B0FRGMYJMG, $848.17) led to Amazon's
"Verify payment — Connecting to your bank" page (3-D Secure, Cardinal Commerce
step-up). The bot waited 30 s and logged `uncertain`. The owner says Amazon has
reserved the order at that point, and only a PIN from the banking app is needed.
The owner keeps the Visa (no gift card balance).

## Capture findings (2026-12-10, test item B0GJGZ278G, $29.27, sold by Amazon.ca)

Raw files in `~/.ps5-amazon-debug/capture-2026-12-10T14-5*` (not committed).

- **Streamed check, signed in.** Item page: `#addToCart` closes at 426 KB after
  730 ms; whole page 2.6 MB in 1,514 ms. PS5 page (out of stock): `#addToCart`
  exists and closes at 294 KB after 450 ms; whole page 1,436 ms. The stop marker
  (end of `#addToCart`) holds on both. `#productTitle` comes after the form
  (657 KB / 399 KB), so a cut page has no title.
- **Chrome's Buy Now** posts to the button's `formaction`,
  `/checkout/entry/buynow?asin=<ASIN>` (not the form's `handle-buy-box` action,
  which returns 404). It sends the form's hidden inputs, `quantity=1` (select),
  `submit.buy-now=Submit` (the button has no value), and
  `dropdown-selection` / `dropdown-selection-ubb` (the delivery-address id from
  inputs outside the form, added by the page's script). Without the address
  fields Amazon answers "You cannot buy this item because it's out of stock".
  Click to checkout ready: 2.0 s. No side panel.
- **HTTP Buy Now** with those fields: **200 in 1.7 s with the full checkout page
  in the response** (no redirect). That HTML passes every existing checkout gate
  (subtotal, seller, postal, payment, Place order).
- **Place order** is a plain form: `<form id="spc-form" action="/checkout/p/p-<id>/spc/place-order?…">`
  with `anti-csrftoken-a2z` and the `placeYourOrder1` submit ("Place your order").
  Chrome also adds `hasWorkingJavascript=1`. Mode C is viable; only a live order
  can prove the POST.
- **Bank-check markers** (`#pmts-form-continue`, `cardinaltrusted.com`) appear on
  neither checkout page. `isBankCheck` uses `id="pmts-form-continue"`.

**Changes from the design, from these findings:**

- `buyNowForm` posts to the Buy Now button's `formaction`, sends `Submit` when
  the button has no value, forces `quantity=1`, and adds the two
  delivery-address inputs from anywhere in the page.
- **Mode B (`hybrid`)**: the Buy Now response *is* the checkout, so a Node POST
  followed by a Chrome load would build checkout twice. Instead Chrome itself
  submits the Buy Now form, built from the check's HTML, from the parked
  amazon.ca page (a form injected with `page.evaluate` and submitted; no
  `route()`). Chrome renders the checkout from that response; Place order is
  clicked in Chrome. This skips the product page load (~0.7–1.9 s) of mode A.
- **Mode C (`direct`)**: Node POSTs Buy Now and gets the checkout HTML in the same
  response; gates run on it; then Node POSTs `#spc-form` with `placeYourOrder1`
  and `hasWorkingJavascript=1`.
- Estimated restock → Place order: A ≈ 0.7 + 0.7 + 2.0 s; B ≈ 0.7 + 1.7–2.0 s;
  C ≈ 0.7 + 1.7 s + Place order POST. Amazon spends ~1.7 s building the
  checkout in every mode; that is the floor.

## Goals

1. Faster checks: stop reading each product page once the buy box has arrived.
2. Optional parallel checks so one finishes every few hundred ms.
3. Three purchase modes behind one setting, `AMAZON_BUY_MODE`:
   - `browser` (A): Chrome does everything, but clicks Buy Now as soon as the
     button renders instead of waiting for the full page.
   - `hybrid` (B): Buy Now form sent as an HTTP request from the page the check
     already fetched; checkout opened in Chrome; Place order clicked in Chrome.
   - `direct` (C): Buy Now and Place order both sent as HTTP requests; Chrome is
     used only for the bank check.
4. Bank check: detect the "Verify payment" page in every mode, send a priority-5
   alert asking for the bank PIN, keep the page open in Chrome and wait for the
   confirmation.
5. A test script that runs one purchase on any Amazon.ca item, in any mode, and
   prints per-step timings. The owner cancels live test orders by hand.

## Non-goals

- Gift card or other payment changes.
- Changing ASINs, price cap, seller rule or the stock tracker.
- Another language or runtime.

## Anti-goals (failure even if it is fast)

Unchanged from the 2026-11-30 design, and for every mode:

- More than one order without the owner re-arming the lock.
- A seller other than Amazon.ca (`A3DWYIK6Y9EEQB`), a price above the cap, an
  unknown price, quantity above 1, the wrong postal code.
- Place order in dry run, by click or by HTTP request.
- Any 1-Click or quick-checkout (turbo) path. B and C send only the
  `submit.buy-now` field of the `#addToCart` form.
- Solving or automating CAPTCHAs, sign-in pages or the bank check. The PIN is
  always entered by the owner.

## Constraints

- AGENTS.md rules: TDD, a timeout on every request, `dispose()` on every
  `context.request.*` response, `page.close()` in `finally`, no `route()`,
  lock written before Place order.
- One process per Chrome profile: tests need the launchd Amazon agent stopped.
- launchd runs the checked-out branch; work happens on a feature branch, the owner
  merges the PR.
- Live test orders are real orders on the owner's Visa. The owner cancels them.

## Approaches considered

- A only: lowest risk, ~2.5 s estimated.
- B only (recommended in conversation): ~1.8 s estimated.
- C only: ~1.5 s estimated; breaks if Amazon changes the form, cannot be tested
  without a real order, may look odd to Amazon's fraud checks.

**Owner's choice: build all three behind `AMAZON_BUY_MODE`, test each on a cheap
in-stock item, then pick the default from measured timings.**

## Design

### 1. Streamed product check

`session.checkProduct(asin)` replaces `fetchProduct`. It uses Node's `fetch`
(Playwright's `context.request` cannot stream) with:

- Cookies read from the Chrome context (`context.cookies('https://www.amazon.ca')`)
  and the browser's user agent, so the request is signed in like today.
- The body read as a stream and cancelled once the buy box is complete:
  `#addToCart`'s closing `</form>` and the `#productTitle` element have both
  arrived. If neither marker shows, the whole page is read (today's behaviour).
- A hard timeout (8 s, as today) and the reader cancelled in `finally`.

It returns the HTML read so far. `parseProductPage` works on it unchanged.
Expected: ~0.65 s per check instead of 1.34 s.

### 2. Parallel checks

New setting `AMAZON_PARALLEL_CHECKS` (1–4, default 1). With N > 1 the watcher
starts a check every `max(AMAZON_POLL_MS, average check time / N)` ms, never more
than N in flight. Results are handled one at a time. The first buyable result
starts the purchase; checks pause until it ends. Block backoff applies to all of
them. Default stays 1 until a one-hour run at 2 shows the block rate (more
requests per second may get blocked).

### 3. Purchase modes

The purchase gets the HTML of the check that found stock: `purchase(asin, html)`.
All modes re-run `isBuyable` on it first and keep every existing checkout gate
(seller, line items, subtotal vs cap and vs live price, postal, payment,
Place order present, sold out).

- **browser (A):** `page.goto(product, { waitUntil: 'commit' })`, wait for
  `#buy-now-button` to show, check the page's `ASIN` and `merchantID` inputs match,
  then the existing 1-Click checks and click. The rest is today's flow (side
  panel, checkout, Place order click).
- **hybrid (B):** parse the `#addToCart` form (action + inputs) from the check
  HTML; `context.request.post` it with `submit.buy-now`, no redirects followed.
  Load the `Location` in Chrome (`waitUntil: 'commit'`), wait for the checkout to
  be ready, then today's checkout parse and Place order click. A thank-you URL at
  any point goes through the existing "placed by Buy Now" path.
- **direct (C):** the same Buy Now request with redirects followed, giving the
  checkout HTML. Same checkout gates on it. Then, after writing the pending lock,
  POST the Place order form parsed from that HTML. The response decides:
  thank-you → `ordered`; bank check → load its URL in Chrome and follow step 4;
  anything else → `uncertain`. **C is built only if the captured checkout page
  has a plain HTML Place order form.** If Place order needs page scripts, C is
  dropped and the owner is told.

### 4. Bank check

After Place order (any mode), the wait races three signs: thank-you URL, the
bank-check page (`Verify payment` / `pmts-form-continue` / `cardinaltrusted.com`
/ `/cpe/executions`), or the timeout. On the bank check:

- Alert, priority 5: "🛒 Amazon Auto-Buy: Enter Bank PIN — Amazon is verifying
  the payment with your bank. Enter the PIN from your banking app in the Chrome
  window on the Mac." The lock is already `pending`.
- Keep waiting for the thank-you page up to `AMAZON_VERIFY_WAIT_MS`
  (default 10 min). Confirmed → `ordered`. Otherwise → `uncertain` (lock stays,
  owner checks Your Orders).

### 5. Test script

`npm run amazon:test-buy -- --asin <ASIN> --mode browser|hybrid|direct --max-price <N> [--live]`

- Dry run unless `--live`. Same gates as the real bot, with the given ASIN and cap.
- Its own lock file per run (`~/.ps5-amazon-test-lock`), never the real one.
- Prints the per-step timings and saves the pages it saw to `~/.ps5-amazon-debug/`.
- Exits with a clear message if the Chrome profile is in use (launchd agent running).
- A `--capture` dry run saves the signed-in product page, the Buy Now response
  and the checkout page; their markup sets the stop marker (1) and the
  Place order form (3, mode C).

### Logging

Each check logs its time and bytes read. Each attempt logs mode and steps:
`check`, `buyNow`, `checkout`, `placeOrder`, `verify`, `total`.

### AGENTS.md

Add: buy modes, parallel checks, streamed check (reader cancelled in `finally`),
bank-check alert, test script, and "B and C submit only `submit.buy-now`; never
POST Place order in dry run".

## Order of work

1. Capture spike (dry run, no order): signed-in product page, Buy Now response,
   checkout page for a cheap in-stock Amazon.ca item. Needs the watcher paused
   ~10 min. Scrubbed fixtures for tests.
2. Streamed check, parallel checks, bank-check alert, mode A, mode B, test script.
3. Mode C, if step 1 shows a plain Place order form.
4. Live tests, one order per mode, owner cancels each. Owner picks the default mode.
5. Optional one-hour run with `AMAZON_PARALLEL_CHECKS=2` to measure blocks.

## Calls made by the author (owner to check)

- Node `fetch` with cookies copied from Chrome for checks, rather than a fetch
  inside the Chrome page (avoids Chrome's network buffer growing over millions of
  requests).
- `AMAZON_PARALLEL_CHECKS` default 1 until measured.
- Bank-check wait 10 min.
- Mode C gated on the capture.
- Default `AMAZON_BUY_MODE=hybrid` until the live tests pick one.

## Left to the builder

- Exact stop marker, from the captured page.
- Fixture scrubbing (name, address, card, order and session ids, CSRF tokens).
- Scheduler details for parallel checks.

## Test-buy results (2026-12-10, B0GJGZ278G, $29.27, sold by Amazon.ca)

`npm run amazon:test-buy`, agent paused, Chrome parked on the product page. Times from the start of the streamed check.

| Mode | Run | Check | Product | Buy Now | Checkout read | Place order | Total |
|---|---|---|---|---|---|---|---|
| browser | dry | 826 ms (426 KB) | 989 ms | 1699 ms | 48 ms | — | 3574 ms to checkout |
| hybrid | dry | 690 ms (447 KB) | — | 1521 ms | 51 ms | — | 2270 ms to checkout |
| direct | dry | 672 ms (391 KB) | — | 1519 ms | — | — | 2203 ms to checkout |
| hybrid | **live** | 728 ms (426 KB) | — | 1646 ms | 62 ms | 2461 ms | **4913 ms, ordered** |

- The live hybrid order was confirmed (thank-you page, order id read, test lock marked placed). Amazon asked for no bank check on this order, so the PIN path is still untested live.
- Hybrid and direct both save ~1.3 s over browser (no product page load in Chrome). Direct saves only the checkout read (~50 ms) over hybrid at checkout, but its live path (Place order POST, bank check shown in Chrome by URL) is not yet proven.
- The floor is Amazon: Buy Now ~1.5–1.7 s and Place order ~2.5 s server time. Sub-second end to end is not possible with Amazon's checkout; detection is ~0.7 s.
