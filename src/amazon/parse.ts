// Pure HTML parsing for the Amazon.ca product page. No DOM library: regex over raw HTML.

export const AMAZON_CA_SELLER_ID = 'A3DWYIK6Y9EEQB'

export type ProductState =
  | { kind: 'blocked'; reason: string }
  | { kind: 'loggedOut' }
  | { kind: 'ok'; asin: string | null; buyNow: boolean; oneClick: boolean; merchantId: string | null; price: number | null }

// Buy-box price containers, in priority order. A block without a readable price
// falls through to the next one.
const PRICE_BLOCK_IDS = ['corePrice_feature_div', 'corePriceDisplay_desktop_feature_div', 'apex_desktop']
// Hard cap on a block's length if its <div> nesting cannot be balanced.
const PRICE_BLOCK_MAX = 60000

// id="x" only when preceded by whitespace/start, so data-id="x" does not match.
const idAttr = (id: string) => `(?:^|\\s)id="${id}"`
const hasId = (html: string, id: string) => new RegExp(idAttr(id)).test(html)

const toPrice = (s: string | undefined): number | null => {
  if (s === undefined) return null
  const n = parseFloat(s.replace(/,/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

// The element's own markup: from its opening tag to the matching </div>, so
// carousels and ads after the buy box are never read.
function blockAt(html: string, start: number): string {
  const tags = /<div\b|<\/div\s*>/g
  tags.lastIndex = start
  let depth = 0
  for (let m = tags.exec(html); m !== null && m.index < start + PRICE_BLOCK_MAX; m = tags.exec(html)) {
    depth += m[0].startsWith('</') ? -1 : 1
    if (depth === 0) return html.slice(start, tags.lastIndex)
  }
  return html.slice(start, start + PRICE_BLOCK_MAX)
}

const classList = (cls: string) => cls.split(/\s+/)

// Price inside one a-price span: its a-offscreen text, or the visible whole/fraction
// (Amazon's newer layout leaves the a-offscreen span empty).
function aPriceValue(seg: string): number | null {
  const off = seg.match(/class="a-offscreen"[^>]*>\s*\$([\d,]+\.\d{2})\s*</)?.[1]
  if (off) return toPrice(off)
  const whole = seg.match(/class="a-price-whole"[^>]*>\s*([\d,]+)/)?.[1]
  const fraction = seg.match(/class="a-price-fraction"[^>]*>\s*(\d{2})\s*</)?.[1]
  return whole && fraction ? toPrice(`${whole}.${fraction}`) : null
}

function priceInBlock(block: string): number | null {
  const toPay = toPrice(block.match(/\bdata-csa-c-price-to-pay="([\d,]+(?:\.\d+)?)"/)?.[1])
  if (toPay !== null) return toPay

  const label = block.match(
    new RegExp(`${idAttr('apex-pricetopay-accessibility-label')}[^>]*>\\s*\\$([\\d,]+\\.\\d{2})\\s*<`),
  )?.[1]
  if (label) return toPrice(label)

  // a-price spans, price-to-pay first; list/strike prices (a-text-price) never count.
  // Each span's markup runs to the next a-price span.
  const opens = [...block.matchAll(/<span\b[^>]*\sclass="([^"]*)"/g)].filter(m => classList(m[1]).includes('a-price'))
  const spans = opens
    .map((m, i) => ({ cls: classList(m[1]), seg: block.slice(m.index, opens[i + 1]?.index ?? block.length) }))
    .filter(s => !s.cls.includes('a-text-price'))
  const isToPay = (s: { cls: string[] }) => s.cls.includes('priceToPay') || s.cls.includes('apex-pricetopay-value')
  for (const s of [...spans.filter(isToPay), ...spans.filter(s => !isToPay(s))]) {
    const v = aPriceValue(s.seg)
    if (v !== null) return v
  }
  if (opens.length > 0) return null

  // Older markup: bare a-offscreen without an a-price wrapper.
  return toPrice(block.match(/class="a-offscreen"[^>]*>\s*\$([\d,]+\.\d{2})\s*</)?.[1])
}

function parsePrice(html: string): number | null {
  for (const id of PRICE_BLOCK_IDS) {
    const found = new RegExp(idAttr(id)).exec(html)
    if (!found) continue
    // Start at the '<' of the element's opening tag so its own <div is counted.
    const price = priceInBlock(blockAt(html, html.lastIndexOf('<', found.index)))
    if (price !== null) return price
  }
  return null
}

function inputValue(html: string, id: string): string | null {
  const tag = html.match(new RegExp(`<input[^>]*${idAttr(id)}[^>]*>`))?.[0]
  const value = tag?.match(/\bvalue="([^"]*)"/)?.[1]
  return value ? value : null
}

export function parseProductPage(html: string): ProductState {
  if (html.includes('validateCaptcha')) return { kind: 'blocked', reason: 'captcha' }
  // A streamed check stops at the end of #addToCart, before the title on signed-in pages.
  if (!hasId(html, 'productTitle') && !hasId(html, 'addToCart')) return { kind: 'blocked', reason: 'no productTitle' }
  if (/(?:^|\s)id="nav-link-accountList-nav-line-1"[^>]*>\s*Hello, sign in/.test(html)) return { kind: 'loggedOut' }

  const buyNowTag = html.match(/<input[^>]*(?:^|\s)id="buy-now-button"[^>]*>/)?.[0] ?? null
  return {
    kind: 'ok',
    asin: inputValue(html, 'ASIN'),
    buyNow: buyNowTag !== null,
    oneClick: hasId(html, 'one-click-button') || (buyNowTag?.includes('1-Click') ?? false),
    merchantId: inputValue(html, 'merchantID'),
    price: parsePrice(html),
  }
}

export function isBuyable(s: ProductState, expectedAsin: string, maxPrice: number): boolean {
  return (
    s.kind === 'ok' &&
    s.asin === expectedAsin &&
    s.buyNow &&
    !s.oneClick &&
    s.merchantId === AMAZON_CA_SELLER_ID &&
    s.price !== null &&
    s.price <= maxPrice
  )
}

export interface CheckoutSummary {
  itemsSubtotal: number | null
  orderTotal: number | null
  postalCode: string | null
  paymentPresent: boolean
  placeOrderPresent: boolean
  // Checkout says the item is gone: "the quantity you requested is no longer available",
  // or Buy Now landed on the "Items Out of Stock" page.
  soldOut: boolean
  // One entry per line item's "Sold by" section; '' when the section has no seller link.
  sellerIds: string[]
}

export function normalisePostal(s: string): string {
  return s.replace(/\s+/g, '').toUpperCase()
}

const money = (s: string | undefined): number | null => (s ? parseFloat(s.replace(/,/g, '')) : null)
const AMOUNT = /data-shimmer-target="ordertotals-amount"[^>]*>\s*\$([\d,]+\.\d{2})/
const stripTags = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

export function parseCheckoutPage(html: string): CheckoutSummary {
  const itemsAt = html.indexOf('ITEMS_TAX_EXCLUSIVE')
  const itemsSubtotal = itemsAt === -1 ? null : money(html.slice(itemsAt).match(AMOUNT)?.[1])

  const totalAt = html.search(/class="grand-total-cell"/)
  const orderTotal = totalAt === -1 ? null : money(html.slice(totalAt).match(AMOUNT)?.[1])

  const addr = html.match(new RegExp(`${idAttr('deliver-to-address-text')}[^>]*>([\\s\\S]*?)</span>`))?.[1] ?? ''
  const postals = [...addr.matchAll(/[A-Z]\d[A-Z] ?\d[A-Z]\d/gi)]
  const postalCode = postals.length ? normalisePostal(postals[postals.length - 1][0]) : null

  const pay = html.match(new RegExp(`${idAttr('payment-option-text-default')}[^>]*>([\\s\\S]*?)</h2>`))?.[1]
  const paymentPresent = pay !== undefined && stripTags(pay).length > 0

  const placeOrderPresent = hasId(html, 'submitOrderButtonId') || hasId(html, 'placeOrder')
  // Either the checkout alert or the separate "Items Out of Stock" page.
  const soldOut = html.includes('data-messageid="ItemQuantityUnavailableCVMessage"') || hasId(html, 'checkout_portal_oos_div')

  const sellerIds = [...html.matchAll(/class="[^"]*\blineitem-seller-section\b[^"]*"[^>]*>([\s\S]*?)<\/p>/g)].map(
    m => m[1].match(/[?&](?:amp;)?seller=([A-Z0-9]+)/)?.[1] ?? '',
  )
  return { itemsSubtotal, orderTotal, postalCode, paymentPresent, placeOrderPresent, soldOut, sellerIds }
}

// Amazon order numbers are ###-#######-#######, but every page also carries ids of
// that shape which are not orders: the session id (sid, session-id, in ref= links),
// the checkout purchase id, and placeholders. A product page's session id once
// locked the bot as "possible order" (2026-12-04).
const ID_SHAPE = /(?<![\d-])\d{3}-\d{7}-\d{7}(?![\d-])/g
const NOT_ORDER_CONTEXTS = [
  /['"]sid['"]\s*:\s*['"](\d{3}-\d{7}-\d{7})/g,
  /\bsid\s*=\s*['"](\d{3}-\d{7}-\d{7})/g,
  /name="session-id"\s+value="(\d{3}-\d{7}-\d{7})/g,
  /session(?:Id)?&quot;:&quot;(\d{3}-\d{7}-\d{7})/g,
  /EWC_Cache_(\d{3}-\d{7}-\d{7})/g,
  /\/checkout\/p\/p-(\d{3}-\d{7}-\d{7})/g,
  /name="purchaseId"\s+value="(\d{3}-\d{7}-\d{7})/g,
  /purchase-id="(\d{3}-\d{7}-\d{7})/g,
]

/** Order-number-shaped ids on the page, minus session/purchase ids and placeholders. */
export function orderIdsIn(html: string): string[] {
  const notOrders = new Set<string>()
  for (const re of NOT_ORDER_CONTEXTS) for (const m of html.matchAll(re)) notOrders.add(m[1])
  const ids = new Set<string>()
  for (const [id] of html.matchAll(ID_SHAPE)) {
    if (!notOrders.has(id) && !id.startsWith('000-0000000-')) ids.add(id)
  }
  return [...ids]
}

/**
 * Amazon's "Verify payment" page after Place order: the bank (3-D Secure) wants the
 * owner's PIN. Its step-up form is on no normal checkout page (capture, 2026-12-10).
 */
export function isBankCheck(html: string): boolean {
  return hasId(html, 'pmts-form-continue')
}

export function parseOrderConfirmation(html: string, url: string): { placed: boolean; orderId: string | null } {
  const placed = /\/thankyou|\/gp\/buy\/thankyou\//.test(url) || /Order placed, thank/i.test(html)
  const orderId = orderIdsIn(html)[0] ?? null
  return { placed, orderId }
}
