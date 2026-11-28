// Staples CA is Cloudflare-protected — direct HTTP returns challenge page.
// Playwright with stealth plugin bypasses it successfully.
// JSON-LD offers is a single Offer object; price is a string "1099.99".

import { getBrowser } from '../browser.ts'
import { parseProductJsonLd } from '../jsonld.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.staples.ca/products/3103551-en-sony-playstation-5-pro-console'

export const staplesChecker: RetailerChecker = {
  name: 'Staples CA',
  url: URL,

  async check(): Promise<StockResult> {
    const browser = await getBrowser()
    const page = await browser.newPage()
    try {
      await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })
      await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
      const html = await page.content()
      const { found, inStock, price } = parseProductJsonLd(html, 'PlayStation')
      if (!found) console.warn('[Staples CA] No product JSON-LD — likely bot-blocked, skipping this cycle')
      return { retailer: 'Staples CA', inStock, price, url: URL, blocked: !found }
    } finally {
      await page.close()
    }
  },
}
