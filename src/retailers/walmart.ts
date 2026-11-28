// Walmart CA product page embeds JSON-LD with product data.
// Availability: offers[0].availability === 'https://schema.org/InStock'
// Price: offers[0].price (number, CAD) — was $850 CAD as of 2026-11-28

import axios from 'axios'
import { parseProductJsonLd } from '../jsonld.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.walmart.ca/en/ip/6000208547598'

export const walmartChecker: RetailerChecker = {
  name: 'Walmart CA',
  url: URL,

  async check(): Promise<StockResult> {
    const response = await axios.get(URL, {
      timeout: 20000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-CA,en;q=0.9',
      },
    })

    const { found, inStock, price } = parseProductJsonLd(String(response.data ?? ''), 'Pro')
    if (!found) console.warn('[Walmart CA] No product JSON-LD — likely bot-blocked, skipping this cycle')
    return { retailer: 'Walmart CA', inStock, price, url: URL, blocked: !found }
  },
}
