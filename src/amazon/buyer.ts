import { errorSummary } from '../errors.ts'
import type { AmazonConfig } from './config.ts'
import type { Lock } from './lock.ts'
import { buyNowForm, placeOrderForm, type FormRequest } from './forms.ts'
import {
  AMAZON_CA_SELLER_ID,
  parseProductPage,
  isBuyable,
  parseCheckoutPage,
  parseOrderConfirmation,
  orderIdsIn,
  isBankCheck,
  type CheckoutSummary,
  type ProductState,
} from './parse.ts'

export type BuyNowResult = 'checkout' | 'popup' | 'signin' | 'unknown'

/** What the page did after Place order: thank-you page, the bank check, or nothing in time. */
export type AfterPlaceOrder =
  | { kind: 'confirmed'; html: string; url: string }
  | { kind: 'bankCheck' }
  | { kind: 'timeout' }

export interface CheckoutDriver {
  openProduct(asin: string): Promise<string>
  clickBuyNow(): Promise<BuyNowResult>
  /** Hybrid mode: Chrome posts the Buy Now form read from the checked page; no product page load. */
  submitBuyNow(form: FormRequest, asin: string): Promise<BuyNowResult>
  /** Direct mode: Node posts Buy Now with Chrome's cookies; the answer is the checkout page. */
  requestBuyNow(form: FormRequest, asin: string): Promise<{ html: string; url: string }>
  /** Direct mode: Node posts Place order; referer is the checkout page URL. */
  requestPlaceOrder(form: FormRequest, referer: string): Promise<{ html: string; url: string }>
  /** Direct mode: loads a page in Chrome (the bank check, for the owner's PIN). */
  showInBrowser(url: string): Promise<void>
  checkoutHtml(): Promise<string>
  currentUrl(): string
  clickPlaceOrder(): Promise<void>
  waitAfterPlaceOrder(timeoutMs: number): Promise<AfterPlaceOrder>
  waitForConfirmation(timeoutMs: number): Promise<{ html: string; url: string } | null>
  /**
   * Saves the current page (HTML + screenshot) for diagnosis, or `html` when given (direct
   * mode: a page Chrome never showed); returns the HTML path or null. Never throws.
   */
  saveEvidence?(label: string, html?: string): Promise<string | null>
}

export type PurchaseOutcome =
  | { kind: 'ordered'; asin: string; orderId: string | null; summary: CheckoutSummary }
  | { kind: 'dryRun'; asin: string; summary: CheckoutSummary }
  | { kind: 'aborted'; asin: string; reason: string }
  | { kind: 'popup'; asin: string }
  | { kind: 'uncertain'; asin: string; reason: string }

const CONFIRMATION_TIMEOUT_MS = 30000
/** Abort reason when checkout says the item is gone; the watcher treats it specially. */
export const SOLD_OUT_AT_CHECKOUT = 'sold out at checkout'
const msg = errorSummary

// place: direct mode only, the Place order form read from the HTTP checkout page.
type Gate =
  | { ok: true; summary: CheckoutSummary; place?: { form: FormRequest; referer: string } }
  | { ok: false; outcome: PurchaseOutcome }

const THANK_YOU = /thankyou/i
const SIGN_IN = /\/ap\/(signin|mfa|cvf)/

// An order exists without our Place order click: write the pending lock (and the
// order id when visible) so nothing buys again. Lock failures are logged, never thrown.
async function placedByBuyNow(
  asin: string,
  url: string,
  { driver, lock }: { driver: CheckoutDriver; lock: Lock },
  html?: string,
  reason = 'order placed by Buy Now',
): Promise<Gate> {
  try {
    lock.writePending(asin)
  } catch (e) {
    console.error(`amazon: order placed by Buy Now but writePending failed: ${msg(e)}`)
  }
  let page = html
  if (page === undefined) {
    try {
      page = await driver.checkoutHtml()
    } catch (e) {
      console.error(`amazon: could not read page after Buy Now order: ${msg(e)}`)
    }
  }
  const orderId = page === undefined ? null : parseOrderConfirmation(page, url).orderId
  if (orderId !== null) {
    try {
      lock.markPlaced(orderId)
    } catch (e) {
      console.error(`amazon: order placed by Buy Now but markPlaced failed: ${msg(e)}`)
    }
  }
  return { ok: false, outcome: { kind: 'uncertain', asin, reason } }
}

// Milliseconds spent in each driver step of one attempt, for the attempt log line.
type Steps = Partial<Record<'product' | 'buyNow' | 'checkout' | 'placeOrder' | 'verify', number>>

// Direct mode: the last page Amazon answered, saved as evidence if the attempt fails.
type Trace = { html?: string }

async function timed<T>(steps: Steps, name: keyof Steps, p: () => Promise<T>): Promise<T> {
  const t = Date.now()
  try {
    return await p()
  } finally {
    steps[name] = Date.now() - t
  }
}

// The price to buy at, or why the page is not buyable.
function buyablePrice(product: ProductState, asin: string, maxPrice: number): { price: number } | { reason: string } {
  if (product.kind !== 'ok') return { reason: `not buyable: page ${product.kind}` }
  if (!isBuyable(product, asin, maxPrice) || product.price === null) {
    return {
      reason:
        `not buyable: asin ${product.asin} buyNow ${product.buyNow} oneClick ${product.oneClick} ` +
        `merchant ${product.merchantId} price ${product.price} (cap ${maxPrice})`,
    }
  }
  return { price: product.price }
}

type GateDeps = { driver: CheckoutDriver; config: AmazonConfig; lock: Lock }

// Everything up to (not including) the Place order click. Any throw here is
// caught by the caller and becomes 'aborted': nothing has been ordered yet.
async function reachCheckout(asin: string, productHtml: string, deps: GateDeps, steps: Steps, trace: Trace): Promise<Gate> {
  const { driver, config, lock } = deps
  const abort = (reason: string): Gate => ({ ok: false, outcome: { kind: 'aborted', asin, reason } })

  if (lock.read() !== null) return abort('locked')
  // The check that found stock must itself be buyable, in every mode.
  const checked = buyablePrice(parseProductPage(productHtml), asin, config.maxItemPrice)
  if ('reason' in checked) return abort(checked.reason)

  if (config.buyMode === 'browser') {
    // Load the product page in Chrome and click Buy Now on it.
    const live = buyablePrice(
      parseProductPage(await timed(steps, 'product', () => driver.openProduct(asin))),
      asin,
      config.maxItemPrice,
    )
    if ('reason' in live) return abort(live.reason)
    const bn = await timed(steps, 'buyNow', () => driver.clickBuyNow())
    return checkoutGate(asin, bn, live.price, deps, steps)
  }

  const form = buyNowForm(productHtml)
  if (form === null) return abort('no buy now form')

  if (config.buyMode === 'direct') {
    // Node posts Buy Now; Amazon answers with the checkout page itself.
    const page = await timed(steps, 'buyNow', () => driver.requestBuyNow(form, asin))
    trace.html = page.html
    if (SIGN_IN.test(page.url)) return abort('signin after Buy Now')
    if (THANK_YOU.test(page.url) || parseOrderConfirmation(page.html, page.url).placed) {
      return placedByBuyNow(asin, page.url, deps, page.html)
    }
    const gate = await checkoutPageGate(asin, page.html, page.url, checked.price, deps)
    if (!gate.ok) return gate
    // Checked before the dry-run stop too, so a dry run proves the whole live path.
    const place = placeOrderForm(page.html)
    if (place === null) return abort('no place order form')
    return { ...gate, place: { form: place, referer: page.url } }
  }

  // Hybrid: Chrome posts the Buy Now form from the checked page; no product page load.
  const bn = await timed(steps, 'buyNow', () => driver.submitBuyNow(form, asin))
  return checkoutGate(asin, bn, checked.price, deps, steps)
}

// From the Buy Now result to a checkout page that passed every gate. Shared by all modes.
async function checkoutGate(
  asin: string,
  bn: BuyNowResult,
  livePrice: number,
  { driver, config, lock }: GateDeps,
  steps: Steps,
): Promise<Gate> {
  const abort = (reason: string): Gate => ({ ok: false, outcome: { kind: 'aborted', asin, reason } })

  if (bn === 'popup') return { ok: false, outcome: { kind: 'popup', asin } }
  if (bn === 'signin') return abort('signin after Buy Now')

  // Buy Now itself may have placed the order. Lock before reading anything else.
  const url = driver.currentUrl()
  if (THANK_YOU.test(url)) return placedByBuyNow(asin, url, { driver, lock })
  if (bn !== 'checkout') return abort('unknown page after Buy Now')

  const html = await timed(steps, 'checkout', () => driver.checkoutHtml())
  if (parseOrderConfirmation(html, url).placed) return placedByBuyNow(asin, url, { driver, lock }, html)

  // Buy Now may redirect to a thank-you page while checkoutHtml() is in flight: re-check on a fresh URL.
  const freshUrl = driver.currentUrl()
  if (THANK_YOU.test(freshUrl) || parseOrderConfirmation(html, freshUrl).placed) {
    return placedByBuyNow(asin, freshUrl, { driver, lock }, html)
  }
  return checkoutPageGate(asin, html, freshUrl, livePrice, { driver, config, lock })
}

// The checkout page itself, in every mode: everything that must hold before Place order.
async function checkoutPageGate(
  asin: string,
  html: string,
  url: string,
  livePrice: number,
  { driver, config, lock }: GateDeps,
): Promise<Gate> {
  const abort = (reason: string): Gate => ({ ok: false, outcome: { kind: 'aborted', asin, reason } })

  // Not a recognisable checkout page but it carries an order id: fail closed.
  if (!html.includes('ITEMS_TAX_EXCLUSIVE') && !parseCheckoutPage(html).placeOrderPresent && orderIdsIn(html).length > 0) {
    return placedByBuyNow(asin, url, { driver, lock }, html, 'possible order after Buy Now')
  }

  const s = parseCheckoutPage(html)
  // Others reserved the stock between the product page and checkout.
  if (s.soldOut) return abort(SOLD_OUT_AT_CHECKOUT)
  if (s.sellerIds.length !== 1) return abort('checkout line items != 1')
  if (s.sellerIds[0] !== AMAZON_CA_SELLER_ID) return abort('checkout seller not Amazon.ca')
  if (!s.placeOrderPresent) return abort('no place order button')
  if (!s.paymentPresent) return abort('no payment method')
  if (s.itemsSubtotal === null) return abort('no items subtotal')
  if (s.itemsSubtotal > config.maxItemPrice) {
    return abort(`subtotal ${s.itemsSubtotal} > cap ${config.maxItemPrice}`)
  }
  if (Math.abs(s.itemsSubtotal - livePrice) > 1) {
    return abort(`subtotal ${s.itemsSubtotal} != live price ${livePrice}`)
  }
  if (config.expectPostal !== null && s.postalCode !== config.expectPostal) {
    return abort('postal mismatch')
  }
  // Defence in depth: config forbids this, but never order to an unverified address.
  if (!config.dryRun && config.expectPostal === null) return abort('armed without expected postal')

  return { ok: true, summary: s }
}

type Deps = {
  driver: CheckoutDriver
  config: AmazonConfig
  lock: Lock
  /** Called when Amazon asks the bank to verify the payment (owner must enter a PIN). */
  onBankCheck?: (asin: string) => void
}

const outcomeReason = (o: PurchaseOutcome): string | null =>
  o.kind === 'aborted' || o.kind === 'uncertain' ? o.reason : o.kind === 'popup' ? 'popup' : null

/**
 * One purchase attempt. Logs a timestamped line with per-step timings, and saves
 * the page (HTML + screenshot) for every attempt that did not order, so a failed
 * checkout can be diagnosed afterwards.
 */
export async function attemptPurchase(asin: string, productHtml: string, deps: Deps): Promise<PurchaseOutcome> {
  const started = Date.now()
  const steps: Steps = {}
  const trace: Trace = {}
  const outcome = await runAttempt(asin, productHtml, deps, steps, trace)

  const reason = outcomeReason(outcome)
  let evidence: string | null = null
  if (outcome.kind !== 'ordered' && outcome.kind !== 'dryRun' && reason !== 'locked') {
    const label = reason ?? outcome.kind
    const saved = trace.html === undefined ? deps.driver.saveEvidence?.(label) : deps.driver.saveEvidence?.(label, trace.html)
    evidence = (await saved?.catch(() => null)) ?? null
  }
  const timings = [...Object.entries(steps).map(([k, ms]) => `${k} ${ms}ms`), `total ${Date.now() - started}ms`].join(', ')
  console.log(
    `[amazon] ${new Date().toISOString()} attempt ${asin} (${deps.config.buyMode}): ${outcome.kind}${reason && reason !== outcome.kind ? ` — ${reason}` : ''}` +
      ` | ${timings}${evidence ? ` | evidence ${evidence}` : ''}`,
  )
  return outcome
}

// What Place order led to. Browser/hybrid: AfterPlaceOrder from the page. Direct: the
// page Amazon answered to the POST (bankCheck carries its URL to show in Chrome).
type Placed = AfterPlaceOrder | { kind: 'bankCheck'; showUrl: string } | { kind: 'unknown' }

async function placeOrder(gate: Extract<Gate, { ok: true }>, driver: CheckoutDriver, trace: Trace): Promise<Placed> {
  if (gate.place === undefined) {
    await driver.clickPlaceOrder()
    return driver.waitAfterPlaceOrder(CONFIRMATION_TIMEOUT_MS)
  }
  const res = await driver.requestPlaceOrder(gate.place.form, gate.place.referer)
  trace.html = res.html
  if (parseOrderConfirmation(res.html, res.url).placed) return { kind: 'confirmed', html: res.html, url: res.url }
  if (isBankCheck(res.html)) return { kind: 'bankCheck', showUrl: res.url }
  return { kind: 'unknown' }
}

async function runAttempt(asin: string, productHtml: string, deps: Deps, steps: Steps, trace: Trace): Promise<PurchaseOutcome> {
  const { driver, config, lock } = deps

  let gate: Gate
  try {
    gate = await reachCheckout(asin, productHtml, deps, steps, trace)
  } catch (e) {
    return { kind: 'aborted', asin, reason: `error before order: ${msg(e)}` }
  }
  if (!gate.ok) return gate.outcome
  const ready = gate
  const summary = gate.summary

  if (config.dryRun) return { kind: 'dryRun', asin, summary }

  // Pending lock must exist on disk before the click; if it cannot be written, do not order.
  try {
    lock.writePending(asin)
  } catch (e) {
    return { kind: 'aborted', asin, reason: `lock write failed: ${msg(e)}` }
  }

  // From here the order may exist. Never retry the click; failures are 'uncertain'.
  let placed: { placed: boolean; orderId: string | null }
  try {
    const after = await timed(steps, 'placeOrder', () => placeOrder(ready, driver, trace))
    let conf: { html: string; url: string } | null
    if (after.kind === 'confirmed') {
      conf = after
    } else if (after.kind === 'bankCheck') {
      // Amazon holds the order while the bank verifies; the owner enters the PIN.
      try {
        deps.onBankCheck?.(asin)
      } catch (e) {
        console.error(`amazon: bank-check alert failed: ${msg(e)}`)
      }
      if ('showUrl' in after) {
        await driver.showInBrowser(after.showUrl).catch(e => console.error(`amazon: bank check not shown in Chrome: ${msg(e)}`))
      }
      conf = await timed(steps, 'verify', () => driver.waitForConfirmation(config.verifyWaitMs))
      if (conf === null) return { kind: 'uncertain', asin, reason: 'no confirmation after bank check' }
    } else if (after.kind === 'timeout') {
      return { kind: 'uncertain', asin, reason: 'no confirmation after Place order' }
    } else {
      return { kind: 'uncertain', asin, reason: 'unknown page after Place order' }
    }
    placed = parseOrderConfirmation(conf.html, conf.url)
  } catch (e) {
    return { kind: 'uncertain', asin, reason: `error after Place order: ${msg(e)}` }
  }
  if (!placed.placed) return { kind: 'uncertain', asin, reason: 'confirmation page not recognised' }

  try {
    lock.markPlaced(placed.orderId)
  } catch (e) {
    // Order exists; the pending lock still blocks rebuys.
    console.error(`amazon: order placed but markPlaced failed: ${msg(e)}`)
  }
  return { kind: 'ordered', asin, orderId: placed.orderId, summary }
}
