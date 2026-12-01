import type { AmazonConfig } from './config.ts'
import type { Lock } from './lock.ts'
import {
  AMAZON_CA_SELLER_ID,
  parseProductPage,
  isBuyable,
  parseCheckoutPage,
  parseOrderConfirmation,
  type CheckoutSummary,
} from './parse.ts'

export type BuyNowResult = 'checkout' | 'popup' | 'signin' | 'unknown'

export interface CheckoutDriver {
  openProduct(asin: string): Promise<string>
  clickBuyNow(): Promise<BuyNowResult>
  checkoutHtml(): Promise<string>
  clickPlaceOrder(): Promise<void>
  waitForConfirmation(timeoutMs: number): Promise<{ html: string; url: string } | null>
}

export type PurchaseOutcome =
  | { kind: 'ordered'; asin: string; orderId: string | null; summary: CheckoutSummary }
  | { kind: 'dryRun'; asin: string; summary: CheckoutSummary }
  | { kind: 'aborted'; asin: string; reason: string }
  | { kind: 'popup'; asin: string }
  | { kind: 'uncertain'; asin: string; reason: string }

const CONFIRMATION_TIMEOUT_MS = 30000
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

type Gate = { ok: true; summary: CheckoutSummary } | { ok: false; outcome: PurchaseOutcome }

// Everything up to (not including) the Place order click. Any throw here is
// caught by the caller and becomes 'aborted': nothing has been ordered yet.
async function reachCheckout(
  asin: string,
  { driver, config, lock }: { driver: CheckoutDriver; config: AmazonConfig; lock: Lock },
): Promise<Gate> {
  const abort = (reason: string): Gate => ({ ok: false, outcome: { kind: 'aborted', asin, reason } })

  if (lock.read() !== null) return abort('locked')

  const product = parseProductPage(await driver.openProduct(asin))
  if (product.kind !== 'ok') return abort(`not buyable: page ${product.kind}`)
  if (!isBuyable(product, asin, config.maxItemPrice) || product.price === null) {
    return abort(
      `not buyable: asin ${product.asin} buyNow ${product.buyNow} oneClick ${product.oneClick} ` +
        `merchant ${product.merchantId} price ${product.price} (cap ${config.maxItemPrice})`,
    )
  }
  const livePrice = product.price

  const bn = await driver.clickBuyNow()
  if (bn === 'popup') return { ok: false, outcome: { kind: 'popup', asin } }
  if (bn === 'signin') return abort('signin after Buy Now')
  if (bn !== 'checkout') return abort('unknown page after Buy Now')

  const s = parseCheckoutPage(await driver.checkoutHtml())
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

export async function attemptPurchase(
  asin: string,
  deps: { driver: CheckoutDriver; config: AmazonConfig; lock: Lock },
): Promise<PurchaseOutcome> {
  const { driver, config, lock } = deps

  let gate: Gate
  try {
    gate = await reachCheckout(asin, deps)
  } catch (e) {
    return { kind: 'aborted', asin, reason: `error before order: ${msg(e)}` }
  }
  if (!gate.ok) return gate.outcome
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
    await driver.clickPlaceOrder()
    const conf = await driver.waitForConfirmation(CONFIRMATION_TIMEOUT_MS)
    if (conf === null) return { kind: 'uncertain', asin, reason: 'no confirmation after Place order' }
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
