// Walmart CA product page embeds JSON-LD with product data.
// Availability: offers[0].availability === 'https://schema.org/InStock'
// Price: offers[0].price (number, CAD) — was $850 CAD as of 2026-11-28

import axios from 'axios'
import { parseProductJsonLd } from '../jsonld.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.walmart.ca/en/ip/6000208547598'

// After a 429, stop requesting until the cooldown ends: retrying straight away
// risks a longer block. Retry-After is honoured, capped at MAX_COOLDOWN_MS.
const DEFAULT_COOLDOWN_MS = 5 * 60_000
const MAX_COOLDOWN_MS = 30 * 60_000
let cooldownUntil = 0

function cooldownMs(retryAfter: unknown): number {
  if (typeof retryAfter !== 'string' || retryAfter.trim() === '') return DEFAULT_COOLDOWN_MS
  const seconds = Number(retryAfter)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now()
  if (!Number.isFinite(ms) || ms <= 0) return DEFAULT_COOLDOWN_MS
  return Math.min(ms, MAX_COOLDOWN_MS)
}

const blockedResult = (): StockResult => ({ retailer: 'Walmart CA', inStock: false, price: null, url: URL, blocked: true })

export const walmartChecker: RetailerChecker = {
  name: 'Walmart CA',
  url: URL,

  async check(): Promise<StockResult> {
    if (Date.now() < cooldownUntil) return blockedResult()

    let response
    try {
      response = await axios.get(URL, {
        timeout: 20000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-CA,en;q=0.9',
        },
      })
    } catch (err) {
      const res = (err as { response?: { status?: number; headers?: Record<string, unknown> } }).response
      if (res?.status !== 429) throw err
      const wait = cooldownMs(res.headers?.['retry-after'])
      cooldownUntil = Date.now() + wait
      console.warn(`[Walmart CA] Rate limited (429) — pausing requests for ${Math.round(wait / 1000)}s`)
      return blockedResult()
    }

    const { found, inStock, price } = parseProductJsonLd(String(response.data ?? ''), 'Pro')
    if (!found) console.warn('[Walmart CA] No product JSON-LD — likely bot-blocked, skipping this cycle')
    return { retailer: 'Walmart CA', inStock, price, url: URL, blocked: !found }
  },
}
