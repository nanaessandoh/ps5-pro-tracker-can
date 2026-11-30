// Availability: GET https://www.bestbuy.ca/ecomm-api/availability/products?skus=19492009
// Response: { availabilities: [{ shipping: { purchasable: bool }, pickup: { purchasable: bool } }] }
// Price: GET https://www.bestbuy.ca/api/offers/v1/products/19492009/offers
// Response: [{ sellerId: 'bbyca', isMarketplace, isWinner, salePrice, regularPrice }]
// Only Best Buy's own (non-marketplace) offer is used. If the offers API fails,
// BESTBUY_PS5_PRO_PRICE is used as a fallback; unset → price null (no alert).

import axios from 'axios'
import type { RetailerChecker, StockResult } from '../types.ts'

const SKU = '19492009'
const URL = `https://www.bestbuy.ca/en-ca/product/playstation-5-pro-console/${SKU}`
const AVAILABILITY_API = `https://www.bestbuy.ca/ecomm-api/availability/products?skus=${SKU}`
const OFFERS_API = `https://www.bestbuy.ca/api/offers/v1/products/${SKU}/offers`
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json',
}

interface Offer {
  sellerId?: string
  isMarketplace?: boolean
  isWinner?: boolean
  salePrice?: number
  regularPrice?: number
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function priceFromOffers(data: unknown): number | null {
  if (!Array.isArray(data)) return null
  const own = (data as Offer[]).filter(o => o?.sellerId === 'bbyca' && !o.isMarketplace)
  const offer = own.find(o => o.isWinner) ?? own[0]
  if (!offer) return null
  return num(offer.salePrice) ?? num(offer.regularPrice)
}

function envPrice(): number | null {
  const raw = process.env.BESTBUY_PS5_PRO_PRICE
  if (!raw) return null
  const n = parseFloat(raw)
  return Number.isNaN(n) ? null : n
}

async function livePrice(): Promise<number | null> {
  try {
    const response = await axios.get(OFFERS_API, { timeout: 20000, headers: HEADERS })
    return priceFromOffers(response.data)
  } catch (err) {
    console.warn('[Best Buy CA] Offers API failed, using BESTBUY_PS5_PRO_PRICE fallback:', err instanceof Error ? err.message : String(err))
    return null
  }
}

// Best Buy's API takes ~10s to first byte on every call, so occasional slow
// responses exceed the timeout. Retry once on timeout / network / 5xx errors;
// 4xx means a real refusal and is not retried.
function isTransient(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status
  if (typeof status === 'number') return status >= 500
  return true
}

async function getAvailability() {
  const opts = { timeout: 20000, headers: HEADERS }
  try {
    return await axios.get(AVAILABILITY_API, opts)
  } catch (err) {
    if (!isTransient(err)) throw err
    console.warn('[Best Buy CA] Availability API failed, retrying once:', err instanceof Error ? err.message : String(err))
    return await axios.get(AVAILABILITY_API, opts)
  }
}

export const bestBuyChecker: RetailerChecker = {
  name: 'Best Buy CA',
  url: URL,

  async check(): Promise<StockResult> {
    const [availability, live] = await Promise.all([
      getAvailability(),
      livePrice(),
    ])

    const availabilities: Array<{ shipping: { purchasable: boolean } }> =
      availability.data?.availabilities ?? []

    const inStock = availabilities.some((a) => a.shipping?.purchasable === true)

    return { retailer: 'Best Buy CA', inStock, price: live ?? envPrice(), url: URL }
  },
}
