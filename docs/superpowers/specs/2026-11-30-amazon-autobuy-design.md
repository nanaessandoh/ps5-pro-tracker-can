# Amazon.ca PS5 Pro Auto-Buy — Design

Status: APPROVED by owner 2026-11-30.

## Intent

PS5 Pro restocks on Amazon.ca sell out in seconds to bots. Keepa alerts never
fired in time and Amazon's own auto-purchase checks only every 30 minutes, so
both missed the 2026-11-30 restock at MSRP. The goal is one console, for
personal use, bought automatically the moment Amazon.ca itself has it at or
below the price cap.

Success: one PS5 Pro ordered from Amazon.ca at ≤ $1,200 pre-tax, with a phone
notification. Realistic expectation: professional bots may still win; this is
a long shot done safely, not a guarantee.

## Goals

- Detect stock on ASINs `B0DGYL8TDZ` (restocked 2026-11-30) and `B0FTMY4YZ2`
  (restocked 2026-11-27) within seconds.
- Buy via **Buy Now → checkout → Place your order** using the account's saved
  address and card.
- Notify (ntfy) on every meaningful step: detected, reached checkout, ordered,
  failed, blocked, logged out.

## Non-goals

- Other ASINs, other retailers, other products.
- Adding Amazon back into the 60s `StockOrchestrator` cycle.

## Anti-goals (failure even if it "works")

- Buying more than **one** unit, ever, without the owner resetting it.
- Buying from any seller other than Amazon.ca (merchant ID `A3DWYIK6Y9EEQB`).
- Buying above $1,200 **pre-tax** item price.
- Solving CAPTCHAs, clicking through challenge/sign-in pages, rotating user
  agents, proxies, or multiple accounts (AGENTS.md: never bypass bot checks).
- Placing an order while in dry-run mode.
- Clicking any 1-Click button.

## Constraints

- AGENTS.md currently says "do not re-add Amazon". The owner has overridden
  this for auto-buy; AGENTS.md and README must be updated to say Amazon is
  covered by the separate auto-buy process (not the stock tracker).
- Chrome blocks automation on the default profile → dedicated persistent
  profile at `~/.ps5-amazon-chrome-profile`, logged in once by the owner
  (passkey/QR or password, "Keep me signed in").
- Only one process can hold that profile; the auto-buyer owns it while running.
- Existing project rules apply: TDD, timeouts on every request/goto,
  `page.close()` in `finally`, `.ts` imports, `handleSIGINT/SIGTERM/SIGHUP: false`.

## Spike findings (2026-11-30)

- Fetching the product page HTML through the logged-in context
  (`context.request.get`) took ~1.4s, HTTP 200, `login=true`; no blocks in the
  first minutes. Out-of-stock page: "Currently unavailable" /
  "No featured offers available", no `#buy-now-button`.
- Full path tested on an in-stock Amazon.ca item (boots): detect 2.1s;
  Buy Now → checkout page (`/checkout/p/<id>/spc`) 2.0s; no pop-up, no
  re-auth. Checkout shows `Items: $91.28` as a separate pre-tax line.
- Price found via `#corePrice_feature_div .a-offscreen`; merchant via hidden
  `merchantID` input.
- Block rate at 10s on `B0DGYL8TDZ`: **0 / 360** checks blocked over 60 min,
  0 errors, avg 1,459 ms. Page was "PlayStation 5 Pro Console", state
  "No featured offers available" (third-party only, no Buy Now). A
  `merchantID` input exists even when out of stock, so seller alone is never
  a buy signal — Buy Now + seller + price are all required.
- Account risk explained to owner and accepted with the approach on
  2026-11-30; 10s all day (Amazon Conditions of Use prohibit automated
  access; possible outcomes range from IP challenges to order cancellation to
  account action). Mitigations: stop-and-back-off on first block, one-order
  lock, configurable interval.

## Approaches considered

1. **Fast watcher + buyer in this repo (chosen).** Only option that can win;
   risks bot blocks and account flagging.
2. Fast alert, owner buys manually. Safer, but human 5–10s loses to bots.
3. Approach 1 only during drop windows. Fewer blocks, but drop times unknown.

Detection: raw HTML fetch through the logged-in context (chosen) vs full page
reload (2–5s, heavier, more bot signal).

## Design

Separate process, `npm run amazon` → `src/amazon/index.ts`. Independent of the
stock tracker so a block/crash in one never affects the other. Reuses
`notify.ts`, `shutdown.ts`, `healthcheck.ts`.

**Modules**

- `src/amazon/parse.ts` — pure functions over HTML:
  - `parseProductPage(html)` → `{ kind: 'blocked' | 'loggedOut' | 'ok', buyNow, merchantId, price, oneClick }`
  - `parseCheckoutPage(html)` → `{ itemsSubtotal, orderTotal, quantity, asin?, placeOrderPresent }`
  - `parseOrderConfirmation(html)` → `{ placed, orderId? }`
- `src/amazon/session.ts` — persistent Chrome context (`channel: 'chrome'`,
  headed), one warm page kept open for buying.
- `src/amazon/buyer.ts` — `attemptPurchase()`: goto product page in the warm
  tab → re-verify all buy conditions → refuse 1-Click → click Buy Now → wait
  for `/checkout/.../spc` (or sign-in → abort) → parse checkout → verify
  `itemsSubtotal ≤ cap`, quantity 1 → if `DRY_RUN` stop and notify, else click
  Place your order → wait for confirmation → notify with order id.
- `src/amazon/watcher.ts` — loop: every `AMAZON_POLL_MS`, fetch all ASINs in
  `AMAZON_ASINS` concurrently (`Promise.allSettled`); the first ASIN where
  `buyNow && merchantId === A3DWYIK6Y9EEQB && price ≤ cap` → `attemptPurchase(asin)`.
  One purchase attempt at a time; the one-order lock is global (one console
  total, whichever ASIN wins). Blocks/backoff apply to the whole loop.
  Note: two ASINs doubles the request rate vs the spike (0 blocks at 1 req/10s,
  untested at 2 req/10s); first-block backoff covers it.

**Buy conditions (all required, checked on detect AND on the live page AND on checkout)**

- Seller is Amazon.ca (`A3DWYIK6Y9EEQB`).
- Pre-tax item price known and ≤ `AMAZON_MAX_ITEM_PRICE` (default 1200).
  `null` price → never buy.
- Quantity 1.
- Not already purchased (lock file).

**One-order lock** — after a confirmed order, write
`~/.ps5-amazon-purchased` (timestamp + order id). On start and before every
attempt, if the lock exists the process notifies and does not buy. Owner
deletes the file to re-arm.

**Dry run** — `AMAZON_DRY_RUN` defaults to `true`. Missing/invalid value =
dry run. Only the exact string `false` arms real ordering. Startup
notification states which mode is active.

**Blocks / logged out** — challenge page or sign-in redirect: never click
through. Notify once per episode, back off (interval × 2, cap 5 min), return to
normal interval after the first clean check, notify recovery. Logged out:
notify "log in again", pause until restarted.

**Failed attempt** (sold out at checkout, button missing, timeout): notify,
return to watching. Max 3 attempts per 10 minutes to avoid hammering checkout.

**Config (.env)**

```
AMAZON_ASINS=B0DGYL8TDZ,B0FTMY4YZ2
AMAZON_POLL_MS=10000          # spike: 0 blocks/hour at 10s; min 5000
AMAZON_MAX_ITEM_PRICE=1200    # pre-tax item price
AMAZON_DRY_RUN=true           # must be exactly "false" to place orders
AMAZON_EXPECT_POSTAL=         # required when armed; checkout ship-to must match
AMAZON_HEALTHCHECK_PING_URL=  # optional, separate from the tracker's
```

**Testing** — TDD. Parser tests use trimmed HTML fixtures captured in the spike
(product in/out of stock, blocked, logged out, checkout, confirmation).
Buyer/watcher tests mock the session and assert: never clicks Place order in
dry run; never proceeds on wrong seller / over-cap / null price / quantity > 1
/ 1-Click / lock present / sign-in redirect.

## Decisions from builder check (author's calls, owner to review)

1. **Uncertain order outcome.** Write the lock file with state `pending`
   *immediately before* clicking Place your order. Confirmed order → state
   `placed` + order id. Anything else after the click (timeout, unknown page,
   no order id) → lock stays `pending`, all buying stops, max-priority notify:
   "order may have been placed — check Your Orders, delete lock to re-arm".
   A second unit must be impossible without owner action.
2. **Quick-checkout pop-up.** Not seen in the spike (boots went to the full
   `/spc` page). If Buy Now opens the turbo pop-up instead, do not click
   anything in it: send a max-priority alert with the product link so the
   owner can finish by hand, count it as a failed attempt. Pop-up support is a
   later change once a real fixture exists.
3. **Address / payment check on checkout.** Require the shipping postal code to
   match `AMAZON_EXPECT_POSTAL` (required config in armed mode). Payment: only
   require the page to show a payment section and Place order button; no
   card-number match (owner has one saved card setup).
4. **Dry run latch.** After a dry run reaches checkout once, it latches: notify
   "dry run reached checkout", stop clicking Buy Now until restart, keep
   watching/logging.
5. **Fixtures.** Product in/out-of-stock and checkout fixtures are trimmed
   from spike captures (boots page stands in for the in-stock layout).
   Blocked (`validateCaptcha`), logged out ("Hello, sign in", `/ap/signin`)
   and confirmation fixtures are hand-made from known markers. All fixtures
   are scrubbed of the owner's name, address, card and order ids before
   commit; raw `spike-output/` stays gitignored.
6. **Running.** Same Mac as the tracker, headed Chrome, `caffeinate -s` in the
   `npm run amazon` script. Own optional `AMAZON_HEALTHCHECK_PING_URL` (not
   shared with the tracker). Daily 7 AM heartbeat reusing `heartbeat.ts`
   style: mode (dry/armed), checks, blocks, last check time, lock state.
   Logged-out pause is reported in that heartbeat too. 7 AM is
   America/Toronto (EST/EDT), same cron as the tracker. Start notification
   (mode, ASINs, interval, lock state) and stop notification (reason +
   24h summary) via the existing `shutdown.ts` pattern, distinct titles
   (`🛒 Amazon Auto-Buy …`) so they are not confused with the tracker's.

## Left to the builder

- Exact selectors for payment display and order confirmation (capture a
  confirmation page fixture on the first real order, or from a dry run's
  stop point plus Amazon docs).
- Fixture trimming and file layout under `tests/amazon/`.
