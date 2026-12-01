// Pure HTML parsing for the Amazon.ca product page. No DOM library: regex over raw HTML.

export const AMAZON_CA_SELLER_ID = 'A3DWYIK6Y9EEQB'

export type ProductState =
  | { kind: 'blocked'; reason: string }
  | { kind: 'loggedOut' }
  | { kind: 'ok'; asin: string | null; buyNow: boolean; oneClick: boolean; merchantId: string | null; price: number | null }

// Buy-box price containers, in priority order.
const PRICE_BLOCK_IDS = ['corePrice_feature_div', 'corePriceDisplay_desktop_feature_div', 'apex_desktop']
const PRICE_BLOCK_SPAN = 6000

function parsePrice(html: string): number | null {
  for (const id of PRICE_BLOCK_IDS) {
    const i = html.indexOf(`id="${id}"`)
    if (i === -1) continue
    const section = html.slice(i, i + PRICE_BLOCK_SPAN)
    const m = section.match(/class="a-offscreen"[^>]*>\s*\$([\d,]+\.\d{2})\s*</)
    return m ? parseFloat(m[1].replace(/,/g, '')) : null
  }
  return null
}

function inputValue(html: string, id: string): string | null {
  const tag = html.match(new RegExp(`<input[^>]*\\bid="${id}"[^>]*>`))?.[0]
  const value = tag?.match(/\bvalue="([^"]*)"/)?.[1]
  return value ? value : null
}

export function parseProductPage(html: string): ProductState {
  if (html.includes('validateCaptcha')) return { kind: 'blocked', reason: 'captcha' }
  if (!html.includes('id="productTitle"')) return { kind: 'blocked', reason: 'no productTitle' }
  if (/id="nav-link-accountList-nav-line-1"[^>]*>\s*Hello, sign in/.test(html)) return { kind: 'loggedOut' }

  const buyNowTag = html.match(/<input[^>]*\bid="buy-now-button"[^>]*>/)?.[0] ?? null
  return {
    kind: 'ok',
    asin: inputValue(html, 'ASIN'),
    buyNow: buyNowTag !== null,
    oneClick: html.includes('id="one-click-button"') || (buyNowTag?.includes('1-Click') ?? false),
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
