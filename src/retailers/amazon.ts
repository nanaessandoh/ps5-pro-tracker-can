// Amazon CA is heavily bot-protected. Playwright with stealth is best-effort.
// If bot-blocked (no #availability found), returns inStock:false rather than throwing.
// Checks #availability span text and parses price from .a-offscreen or a-price spans.

import { getBrowser } from '../browser.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.amazon.ca/dp/B0FTMY4YZ2'

// No User-Agent override: a header UA that differs from navigator.userAgent
// (e.g. Safari UA on Chromium) is an easy bot signal. Stealth handles the UA.

function parseAvailability(html: string): { inStock: boolean; price: number | null } {
  // Check #availability span text
  const availMatch = html.match(/id="availability"[^>]*>[\s\S]*?<span[^>]*>\s*([^<]+?)\s*<\/span>/)
  const availText = availMatch?.[1]?.toLowerCase() ?? ''
  const inStock = availText.includes('in stock') || availText.includes('available to buy')

  // Try .a-offscreen price (most reliable — screen-reader text with full price)
  const offscreenMatch = html.match(/class="a-offscreen"[^>]*>\$?([\d,]+\.?\d*)<\/span>/)
  if (offscreenMatch) {
    const price = parseFloat(offscreenMatch[1].replace(/,/g, ''))
    if (!Number.isNaN(price)) return { inStock, price }
  }

  // Fallback: reconstruct from a-price-whole + a-price-fraction
  const wholeMatch = html.match(/class="a-price-whole"[^>]*>([\d,]+)</)
  const fracMatch = html.match(/class="a-price-fraction"[^>]*>(\d+)</)
  if (wholeMatch) {
    const whole = wholeMatch[1].replace(/,/g, '')
    const frac = fracMatch?.[1] ?? '00'
    const price = parseFloat(`${whole}.${frac}`)
    if (!Number.isNaN(price)) return { inStock, price }
  }

  return { inStock, price: null }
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

      // Bot-block detection: no productTitle means we got a redirect/challenge page
      if (!html.includes('productTitle') && !html.includes('availability')) {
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
