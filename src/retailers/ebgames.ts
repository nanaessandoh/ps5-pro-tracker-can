// EB Games is Cloudflare-protected — Playwright with stealth fetches the page.
// JSON-LD is an array of items; find the Product entry.
// price is a number, availability uses schema.org URL.

import { getBrowser } from '../browser.ts'
import { parseProductJsonLd } from '../jsonld.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.ebgames.ca/shop/playstation-5-pro-console-108371'

export const ebGamesChecker: RetailerChecker = {
  name: 'EB Games CA',
  url: URL,

  async check(): Promise<StockResult> {
    const browser = await getBrowser()
    const page = await browser.newPage()
    try {
      await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })
      await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
      const html = await page.content()
      const { found, inStock, price } = parseProductJsonLd(html, 'PlayStation')
      if (!found) console.warn('[EB Games CA] No product JSON-LD — likely bot-blocked, skipping this cycle')
      return { retailer: 'EB Games CA', inStock, price, url: URL, blocked: !found }
    } finally {
      await page.close()
    }
  },
}
