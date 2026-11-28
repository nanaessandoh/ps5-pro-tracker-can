// Walmart CA product page embeds JSON-LD with product data.
// Availability: offers[0].availability === 'https://schema.org/InStock'
// Price: offers[0].price (number, CAD) — was $850 CAD as of 2026-11-28

import axios from 'axios'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.walmart.ca/en/ip/6000208547598'

function parseJsonLd(html: string): { inStock: boolean; price: number | null } {
  const matches = [...html.matchAll(/<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)]

  for (const match of matches) {
    try {
      const data = JSON.parse(match[1])
      if (data?.['@type'] !== 'Product') continue
      if (!data.name?.includes('Pro')) continue

      let offers = data.offers
      if (Array.isArray(offers)) offers = offers[0]
      if (!offers) continue

      const availability = offers.availability ?? ''
      const inStock = availability === 'https://schema.org/InStock'

      const rawPrice = offers.price
      const price = rawPrice != null && !Number.isNaN(Number(rawPrice)) ? Number(rawPrice) : null

      return { inStock, price }
    } catch {
      // malformed JSON-LD — try regex fallback
      const availMatch = match[1].match(/"availability"\s*:\s*"([^"]+)"/)
      const priceMatch = match[1].match(/"price"\s*:\s*(\d+\.?\d*)/)
      if (availMatch && match[1].includes('Pro')) {
        const inStock = availMatch[1] === 'https://schema.org/InStock'
        const price = priceMatch ? parseFloat(priceMatch[1]) : null
        return { inStock, price }
      }
    }
  }

  return { inStock: false, price: null }
}

export const walmartChecker: RetailerChecker = {
  name: 'Walmart CA',
  url: URL,

  async check(): Promise<StockResult> {
    const response = await axios.get(URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-CA,en;q=0.9',
      },
    })

    const { inStock, price } = parseJsonLd(response.data as string)
    return { retailer: 'Walmart CA', inStock, price, url: URL }
  },
}
