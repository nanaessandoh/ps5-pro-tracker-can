// Amazon CA is heavily bot-protected. Playwright with stealth is best-effort.
// Amazon often serves a "Continue shopping" bot-check interstitial
// (/errors/validateCaptcha). We do NOT click through it: it is reported as
// blocked:true so the daily summary shows Amazon is not being checked.
// Availability comes from #availability text. Price is read only from the
// buy-box price block, never from carousels/ads elsewhere on the page.
// "No featured offers available" (third-party sellers only) has no
// #availability text, so it reads as out of stock.

import { getBrowser } from '../browser.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.amazon.ca/dp/B0FTMY4YZ2'

// No User-Agent override: a header UA that differs from navigator.userAgent
// (e.g. Safari UA on Chromium) is an easy bot signal. Stealth handles the UA.

// Buy-box price containers, in priority order.
const PRICE_BLOCK_IDS = ['corePrice_feature_div', 'corePriceDisplay_desktop_feature_div', 'apex_desktop']
const PRICE_BLOCK_SPAN = 6000

function buyBoxSection(html: string): string | null {
  for (const id of PRICE_BLOCK_IDS) {
    const i = html.indexOf(`id="${id}"`)
    if (i !== -1) return html.slice(i, i + PRICE_BLOCK_SPAN)
  }
  return null
}

function parsePrice(section: string): number | null {
  // .a-offscreen: screen-reader text with the full price, e.g. "$1,099.99"
  const offscreen = section.match(/class="a-offscreen"[^>]*>\$?([\d,]+\.?\d*)<\/span>/)
  if (offscreen) {
    const price = parseFloat(offscreen[1].replace(/,/g, ''))
    if (!Number.isNaN(price)) return price
  }
  // Fallback: a-price-whole + a-price-fraction
  const whole = section.match(/class="a-price-whole"[^>]*>([\d,]+)</)
  if (whole) {
    const frac = section.match(/class="a-price-fraction"[^>]*>(\d+)</)?.[1] ?? '00'
    const price = parseFloat(`${whole[1].replace(/,/g, '')}.${frac}`)
    if (!Number.isNaN(price)) return price
  }
  return null
}

function parseAvailability(html: string): { inStock: boolean; price: number | null } {
  const availMatch = html.match(/id="availability"[^>]*>[\s\S]*?<span[^>]*>\s*([^<]+?)\s*<\/span>/)
  const availText = availMatch?.[1]?.toLowerCase() ?? ''
  const inStock = availText.includes('in stock') || availText.includes('available to buy')
  const section = buyBoxSection(html)
  return { inStock, price: section ? parsePrice(section) : null }
}

export const amazonChecker: RetailerChecker = {
  name: 'Amazon CA',
  url: URL,

  async check(): Promise<StockResult> {
    const browser = await getBrowser()
    const page = await browser.newPage()
    try {
      await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })
      await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
      const html = await page.content()

      // Bot-check interstitial ("Continue shopping") — report, don't bypass.
      if (html.includes('validateCaptcha')) {
        console.warn('[Amazon CA] bot-check interstitial served — skipping this cycle')
        return { retailer: 'Amazon CA', inStock: false, price: null, url: URL, blocked: true }
      }

      // No product title: redirect or other challenge page
      if (!html.includes('productTitle')) {
        console.warn('[Amazon CA] Bot-blocked or redirect — skipping this cycle')
        return { retailer: 'Amazon CA', inStock: false, price: null, url: URL, blocked: true }
      }

      const { inStock, price } = parseAvailability(html)
      return { retailer: 'Amazon CA', inStock, price, url: URL }
    } finally {
      await page.close()
    }
  },
}
