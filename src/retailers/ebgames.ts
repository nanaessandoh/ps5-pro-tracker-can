// EB Games is Cloudflare-protected — Playwright with stealth fetches the page.
// JSON-LD is an array of items; find the Product entry.
// price is a number, availability uses schema.org URL.

import { getBrowser } from '../browser.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.ebgames.ca/shop/playstation-5-pro-console-108371'

function parseJsonLd(html: string): { inStock: boolean; price: number | null } {
  const matches = [...html.matchAll(/<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)]

  for (const match of matches) {
    try {
      const parsed = JSON.parse(match[1])
      const items = Array.isArray(parsed) ? parsed : [parsed]

      for (const data of items) {
        if (data?.['@type'] !== 'Product') continue
        if (!data.name?.includes('PlayStation')) continue

        let offers = data.offers
        if (Array.isArray(offers)) offers = offers[0]
        if (!offers) continue

        const availability = offers.availability ?? ''
        const inStock = availability === 'https://schema.org/InStock'

        const rawPrice = offers.price
        const price = rawPrice != null && !Number.isNaN(Number(rawPrice)) ? Number(rawPrice) : null

        return { inStock, price }
      }
    } catch {
      // skip malformed block
    }
  }

  return { inStock: false, price: null }
}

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
      const { inStock, price } = parseJsonLd(html)
      return { retailer: 'EB Games CA', inStock, price, url: URL }
    } finally {
      await page.close()
    }
  },
}
