// Staples CA is Cloudflare-protected — direct HTTP returns challenge page.
// Playwright with stealth plugin bypasses it successfully.
// JSON-LD offers is a single Offer object; price is a string "1099.99".

import { getBrowser } from '../browser.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.staples.ca/products/3103551-en-sony-playstation-5-pro-console'

function parseJsonLd(html: string): { inStock: boolean; price: number | null } {
  const matches = [...html.matchAll(/<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)]

  for (const match of matches) {
    try {
      const data = JSON.parse(match[1])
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
    } catch {
      const availMatch = match[1].match(/"availability"\s*:\s*"([^"]+)"/)
      const priceMatch = match[1].match(/"price"\s*:\s*"?([\d.]+)"?/)
      if (availMatch && match[1].includes('PlayStation')) {
        const inStock = availMatch[1] === 'https://schema.org/InStock'
        const price = priceMatch ? parseFloat(priceMatch[1]) : null
        return { inStock, price }
      }
    }
  }

  return { inStock: false, price: null }
}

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
      const { inStock, price } = parseJsonLd(html)
      return { retailer: 'Staples CA', inStock, price, url: URL }
    } finally {
      await page.close()
    }
  },
}
