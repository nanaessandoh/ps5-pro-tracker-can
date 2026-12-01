// EB Games is Cloudflare-protected — Playwright with stealth fetches the page.
// JSON-LD is an array of items; find the Product entry.
// price is a number, availability uses schema.org URL.

import { getBrowser } from '../browser.ts'
import { parseProductJsonLd } from '../jsonld.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.ebgames.ca/shop/playstation-5-pro-console-108371'

// Cloudflare blocks ~5% of loads intermittently. Retry once with a fresh page
// after a short pause; never interact with the challenge page itself.
const RETRY_DELAY_MS = 3000

async function load(): Promise<{ found: boolean; inStock: boolean; price: number | null }> {
  const browser = await getBrowser()
  const page = await browser.newPage()
  try {
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
    return parseProductJsonLd(await page.content(), 'PlayStation')
  } finally {
    await page.close()
  }
}

export const ebGamesChecker: RetailerChecker = {
  name: 'EB Games CA',
  url: URL,

  async check(): Promise<StockResult> {
    let result = await load()
    if (!result.found) {
      console.warn('[EB Games CA] No product JSON-LD — likely bot-blocked, retrying once')
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS))
      result = await load()
    }
    const { found, inStock, price } = result
    if (!found) console.warn('[EB Games CA] No product JSON-LD after retry — likely bot-blocked, skipping this cycle')
    return { retailer: 'EB Games CA', inStock, price, url: URL, blocked: !found }
  },
}
