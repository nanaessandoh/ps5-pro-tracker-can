// Availability: GET https://www.bestbuy.ca/ecomm-api/availability/products?skus=19492009
// Response: { availabilities: [{ shipping: { purchasable: bool }, pickup: { purchasable: bool } }] }
// Price: product page blocks non-browser requests; read from BESTBUY_PS5_PRO_PRICE env var.
// Set this to the actual current retail price (verify at bestbuy.ca before first run).

import axios from 'axios'
import type { RetailerChecker, StockResult } from '../types.ts'

const URL = 'https://www.bestbuy.ca/en-ca/product/playstation-5-pro-console/19492009'
const AVAILABILITY_API = 'https://www.bestbuy.ca/ecomm-api/availability/products?skus=19492009'

export const bestBuyChecker: RetailerChecker = {
  name: 'Best Buy CA',
  url: URL,

  async check(): Promise<StockResult> {
    const response = await axios.get(AVAILABILITY_API, {
      timeout: 20000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
    })

    const availabilities: Array<{ shipping: { purchasable: boolean } }> =
      response.data?.availabilities ?? []

    const inStock = availabilities.some((a) => a.shipping?.purchasable === true)

    const rawPrice = process.env.BESTBUY_PS5_PRO_PRICE
    const price = rawPrice ? parseFloat(rawPrice) : null

    return { retailer: 'Best Buy CA', inStock, price: Number.isNaN(price as number) ? null : price, url: URL }
  },
}
