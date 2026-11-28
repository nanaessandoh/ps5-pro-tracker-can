// Costco CA is a Next.js app — Playwright fetches the fully rendered page.
// Two PS5 Pro bundle URLs are checked; first in-stock result is returned.
// JSON-LD: single Product object, offers.price is a number.

import { getBrowser } from '../browser.ts'
import { parseProductJsonLd } from '../jsonld.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URLS = [
  'https://www.costco.ca/p/-/4201007359',
  'https://www.costco.ca/p/-/4201007541',
]

export const costcoChecker: RetailerChecker = {
  name: 'Costco CA',
  url: URLS[0],

  async check(): Promise<StockResult> {
    const browser = await getBrowser()

    // Load all URLs in parallel: worst case is one 30s timeout, not one per URL.
    const settled = await Promise.allSettled(
      URLS.map(async url => {
        const page = await browser.newPage()
        try {
          await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
          const html = await page.content()
          return { url, ...parseProductJsonLd(html, 'PlayStation') }
        } finally {
          await page.close()
        }
      })
    )

    // One URL failing must not hide an in-stock result from another.
    // If every URL failed, surface the error so the orchestrator logs it.
    const results = settled.flatMap(s => (s.status === 'fulfilled' ? [s.value] : []))
    if (results.length === 0) throw (settled[0] as PromiseRejectedResult).reason

    // Preserve URL priority order: first in-stock URL wins.
    const hit = results.find(r => r.inStock)
    if (hit) {
      return { retailer: 'Costco CA', inStock: true, price: hit.price, url: hit.url }
    }
    const blocked = !results.some(r => r.found)
    if (blocked) {
      console.warn('[Costco CA] No product JSON-LD — likely bot-blocked, skipping this cycle')
    }

    return { retailer: 'Costco CA', inStock: false, price: null, url: URLS[0], blocked }
  },
}
