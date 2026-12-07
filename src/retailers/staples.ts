// Staples CA is Cloudflare-protected — direct HTTP returns challenge page.
// Playwright with stealth plugin bypasses it successfully.
// JSON-LD offers is a single Offer object; price is a string "1099.99".
//
// Store pickup: POST https://api.staples.ca/ecommerce/inventory/v2.0/request
// with { postal_code, items: [{ sku }], location: 'PickInStore' } returns the
// 5 stores nearest the postal code: { availability: { [sku]: { [storeNumber]:
// { addressLine, city, availableqty } } } }. This API is not behind Cloudflare.
// Stores restock locally while online stays sold out, so pickup stock counts as
// in stock. The price still comes from the product page.

import axios from 'axios'
import { getBrowser } from '../browser.ts'
import { errorSummary } from '../errors.ts'
import { parseProductJsonLd } from '../jsonld.ts'
import type { RetailerChecker, StockResult } from '../types.ts'

const SKU = '3103551'
const URL = `https://www.staples.ca/products/${SKU}-en-sony-playstation-5-pro-console`
const INVENTORY_API = 'https://api.staples.ca/ecommerce/inventory/v2.0/request'
// Together these cover all 10 Ottawa + Gatineau stores: central Ottawa (Bank,
// Donald, Gatineau x2), Kanata (Campeau, Merivale, Barrhaven, Carling) and
// Orleans (Tenth Line). Quebec postal codes return no stores.
const DEFAULT_POSTAL_CODES = ['K1P 1J1', 'K2V 1A5', 'K1C 2L9']
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Content-Type': 'application/json',
  Origin: 'https://www.staples.ca',
  Referer: 'https://www.staples.ca/',
}

interface StoreStock {
  addressLine?: string
  city?: string
  availableqty?: number
}

function postalCodes(): string[] {
  const codes = (process.env.STAPLES_POSTAL_CODES ?? '').split(',').map((c) => c.trim()).filter(Boolean)
  return codes.length ? codes : DEFAULT_POSTAL_CODES
}

async function storesNear(postalCode: string): Promise<Record<string, StoreStock>> {
  const body = { locale: 'en-CA', postal_code: postalCode, items: [{ sku: SKU, quantity: 1000 }], location: 'PickInStore' }
  const response = await axios.post(INVENTORY_API, body, { timeout: 10000, headers: HEADERS })
  return response.data?.availability?.[SKU] ?? {}
}

/** Stores with pickup stock, each listed once. Never throws: a failed lookup is logged and skipped. */
async function storesWithStock(): Promise<StoreStock[]> {
  const settled = await Promise.allSettled(postalCodes().map(storesNear))
  const byNumber = new Map<string, StoreStock>()
  for (const s of settled) {
    if (s.status === 'rejected') {
      console.warn('[Staples CA] Store inventory API failed:', errorSummary(s.reason))
      continue
    }
    for (const [storeNumber, store] of Object.entries(s.value)) byNumber.set(storeNumber, store)
  }
  return [...byNumber.values()].filter((s) => typeof s.availableqty === 'number' && s.availableqty > 0)
}

async function checkPage() {
  const browser = await getBrowser()
  const page = await browser.newPage()
  try {
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
    const html = await page.content()
    const parsed = parseProductJsonLd(html, 'PlayStation')
    if (!parsed.found) console.warn('[Staples CA] No product JSON-LD — likely bot-blocked, skipping this cycle')
    return parsed
  } finally {
    await page.close()
  }
}

const storeLabel = (s: StoreStock) =>
  `${[s.addressLine, s.city].filter(Boolean).join(', ') || 'Unknown store'} (${s.availableqty})`

export const staplesChecker: RetailerChecker = {
  name: 'Staples CA',
  url: URL,

  async check(): Promise<StockResult> {
    const [{ found, inStock: online, price }, stores] = await Promise.all([checkPage(), storesWithStock()])

    const lines: string[] = []
    if (online) lines.push('Online: in stock')
    if (stores.length) lines.push(`Pickup: ${stores.map(storeLabel).join(', ')}`)

    return {
      retailer: 'Staples CA',
      inStock: online || stores.length > 0,
      price,
      url: URL,
      blocked: !found,
      ...(lines.length ? { detail: lines.join('\n') } : {}),
    }
  },
}
