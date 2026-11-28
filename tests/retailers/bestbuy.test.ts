import { vi, it, expect, beforeEach, afterEach } from 'vitest'
import axios from 'axios'

vi.mock('axios')

// Best Buy CA availability API response shape:
// { availabilities: [{ sku, shipping: { purchasable: bool, status: string }, pickup: { purchasable: bool } }] }
// Price: fetched from BESTBUY_PS5_PRO_PRICE env var (product page blocks non-browser)

const inStockResponse = {
  data: {
    availabilities: [{
      sku: '19492009',
      shipping: { purchasable: true, status: 'InStock' },
      pickup: { purchasable: false, status: 'NotAvailable' },
    }]
  }
}

const outOfStockResponse = {
  data: {
    availabilities: [{
      sku: '19492009',
      shipping: { purchasable: false, status: 'SoldOutOnline' },
      pickup: { purchasable: false, status: 'NotAvailable' },
    }]
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  process.env.BESTBUY_PS5_PRO_PRICE = '899.99'
  process.env.NTFY_TOPIC = 'test'
})

afterEach(() => {
  delete process.env.BESTBUY_PS5_PRO_PRICE
})

it('returns inStock:true and price from env when shipping.purchasable is true', async () => {
  vi.mocked(axios.get).mockResolvedValue(inStockResponse)
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(899.99)
  expect(result.retailer).toBe('Best Buy CA')
})

it('returns inStock:false when shipping.purchasable is false', async () => {
  vi.mocked(axios.get).mockResolvedValue(outOfStockResponse)
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.inStock).toBe(false)
})

it('returns price:null when BESTBUY_PS5_PRO_PRICE env var is not set', async () => {
  delete process.env.BESTBUY_PS5_PRO_PRICE
  vi.mocked(axios.get).mockResolvedValue(inStockResponse)
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.price).toBeNull()
})

it('returns inStock:false when API returns empty availabilities', async () => {
  vi.mocked(axios.get).mockResolvedValue({ data: { availabilities: [] } })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.inStock).toBe(false)
})

it('sets a request timeout so a hung socket cannot stall the cycle', async () => {
  vi.mocked(axios.get).mockResolvedValue(inStockResponse)
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  await bestBuyChecker.check()
  expect(vi.mocked(axios.get).mock.calls[0][1]).toMatchObject({ timeout: expect.any(Number) })
})
