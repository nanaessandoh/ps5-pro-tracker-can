// Availability: GET https://www.bestbuy.ca/ecomm-api/availability/products?skus=19492009&locations=184|940|...
// Response: { availabilities: [{ shipping: { purchasable }, pickup: { purchasable, locations?: [{ name, quantityOnHand, hasInventory, isReservable }] } }] }
// Stores restock locally (e.g. Monday drops) while online stays sold out, so
// pickup stock at the watched stores counts as in stock. Without `locations`
// pickup is always NotAvailable; the per-store list needs the
// vnd.bestbuy.standardproduct accept type. No postal code is needed.
// Price: GET https://www.bestbuy.ca/api/offers/v1/products/19492009/offers
// Response: [{ sellerId: 'bbyca', isMarketplace, isWinner, salePrice, regularPrice }]
// Only Best Buy's own (non-marketplace) offer is used. If the offers API fails,
// BESTBUY_PS5_PRO_PRICE is used as a fallback; unset → price null (no alert).

import axios from 'axios'
import type { RetailerChecker, StockResult } from '../types.ts'

const SKU = '19492009'
const URL = `https://www.bestbuy.ca/en-ca/product/playstation-5-pro-console/${SKU}`
const AVAILABILITY_API = 'https://www.bestbuy.ca/ecomm-api/availability/products'
const OFFERS_API = `https://www.bestbuy.ca/api/offers/v1/products/${SKU}/offers`
// Store IDs from GET https://www.bestbuy.ca/api/v2/json/locations?lang=en-CA&postalCode=<postal code>
// Ottawa: Rideau Centre, Ottawa East, St Laurent, Ottawa West, Bayshore, Orleans,
// Barrhaven, Kanata. Gatineau: Gatineau, Promenades Gatineau. (Airport kiosks
// 858/859 are left out: they do not list this SKU.)
const DEFAULT_STORE_IDS = ['184', '940', '183', '928', '177', '627', '402', '975', '263', '972']
const STANDARD_PRODUCT = 'application/vnd.bestbuy.standardproduct.v1+json'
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

interface PickupLocation {
  name?: string
  quantityOnHand?: number
  hasInventory?: boolean
  isReservable?: boolean
}

interface Availability {
  shipping?: { purchasable?: boolean }
  pickup?: { purchasable?: boolean; locations?: PickupLocation[] }
}

function storeIds(): string[] {
  const ids = (process.env.BESTBUY_STORE_IDS ?? '').split(/[|,\s]+/).filter(Boolean)
  return ids.length ? ids : DEFAULT_STORE_IDS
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
  const opts = {
    timeout: 20000,
    headers: { ...HEADERS, Accept: STANDARD_PRODUCT },
    params: { skus: SKU, locations: storeIds().join('|'), accept: STANDARD_PRODUCT, 'accept-language': 'en-CA' },
  }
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

    const availabilities: Availability[] = availability.data?.availabilities ?? []
    const ships = availabilities.some((a) => a.shipping?.purchasable === true)
    const stores = availabilities
      .flatMap((a) => a.pickup?.locations ?? [])
      .filter((l) => l.hasInventory === true || (num(l.quantityOnHand) ?? 0) > 0)
    const pickup = stores.length > 0 || availabilities.some((a) => a.pickup?.purchasable === true)

    const lines: string[] = []
    if (ships) lines.push('Online: ships')
    if (stores.length) lines.push(`Pickup: ${stores.map(storeLabel).join(', ')}`)
    else if (pickup) lines.push('Pickup available')

    return {
      retailer: 'Best Buy CA',
      inStock: ships || pickup,
      price: live ?? envPrice(),
      url: URL,
      ...(lines.length ? { detail: lines.join('\n') } : {}),
    }
  },
}

function storeLabel(l: PickupLocation): string {
  const qty = num(l.quantityOnHand)
  const notes = [qty !== null && qty > 0 ? String(qty) : null, l.isReservable === false ? 'in store only' : null]
    .filter(Boolean)
  return `${l.name ?? 'Unknown store'}${notes.length ? ` (${notes.join(', ')})` : ''}`
}
