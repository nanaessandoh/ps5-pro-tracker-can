// Costco CA is a Next.js app — Playwright fetches the fully rendered page.
// Two PS5 Pro bundle URLs are checked; first in-stock result is returned.
// JSON-LD: single Product object, offers.price is a number.

import { getBrowser } from '../browser.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URLS = [
  'https://www.costco.ca/p/-/4201007359',
  'https://www.costco.ca/p/-/4201007541',
]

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

export const costcoChecker: RetailerChecker = {
  name: 'Costco CA',
  url: URLS[0],

  async check(): Promise<StockResult> {
    const browser = await getBrowser()

    for (const url of URLS) {
      const page = await browser.newPage()
      try {
        await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
        const html = await page.content()
        const { inStock, price } = parseJsonLd(html)
        if (inStock) {
          return { retailer: 'Costco CA', inStock: true, price, url }
        }
      } finally {
        await page.close()
      }
    }

    return { retailer: 'Costco CA', inStock: false, price: null, url: URLS[0] }
  },
}
