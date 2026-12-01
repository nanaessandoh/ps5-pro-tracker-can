// Pure HTML parsing for the Amazon.ca product page. No DOM library: regex over raw HTML.

export const AMAZON_CA_SELLER_ID = 'A3DWYIK6Y9EEQB'

export type ProductState =
  | { kind: 'blocked'; reason: string }
  | { kind: 'loggedOut' }
  | { kind: 'ok'; asin: string | null; buyNow: boolean; oneClick: boolean; merchantId: string | null; price: number | null }

// Buy-box price containers, in priority order.
const PRICE_BLOCK_IDS = ['corePrice_feature_div', 'corePriceDisplay_desktop_feature_div', 'apex_desktop']
const PRICE_BLOCK_SPAN = 6000

// id="x" only when preceded by whitespace/start, so data-id="x" does not match.
const idAttr = (id: string) => `(?:^|\\s)id="${id}"`
const hasId = (html: string, id: string) => new RegExp(idAttr(id)).test(html)

function parsePrice(html: string): number | null {
  for (const id of PRICE_BLOCK_IDS) {
    const found = new RegExp(idAttr(id)).exec(html)
    if (!found) continue
    const section = html.slice(found.index, found.index + PRICE_BLOCK_SPAN)
    const m = section.match(/class="a-offscreen"[^>]*>\s*\$([\d,]+\.\d{2})\s*</)
    return m ? parseFloat(m[1].replace(/,/g, '')) : null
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
  if (!hasId(html, 'productTitle')) return { kind: 'blocked', reason: 'no productTitle' }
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
  return { itemsSubtotal, orderTotal, postalCode, paymentPresent, placeOrderPresent }
}

export function parseOrderConfirmation(html: string, url: string): { placed: boolean; orderId: string | null } {
  const placed = /\/thankyou|\/gp\/buy\/thankyou\//.test(url) || /Order placed, thank/i.test(html)
  const orderId = html.match(/\d{3}-\d{7}-\d{7}/)?.[0] ?? null
  return { placed, orderId }
}
