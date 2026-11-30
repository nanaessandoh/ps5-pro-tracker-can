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

function routeGets(map: { offers?: unknown; offersError?: Error; availability?: unknown }) {
  vi.mocked(axios.get).mockImplementation(async (url: string) => {
    if (url.includes('/offers')) {
      if (map.offersError) throw map.offersError
      return { data: map.offers }
    }
    return map.availability ?? inStockResponse
  })
}

const bbOffer = (o: Record<string, unknown> = {}) => ({
  sellerId: 'bbyca', isWinner: true, isMarketplace: false, regularPrice: 1099.99, salePrice: 1049.99, ...o,
})

it('uses the live Best Buy sale price from the offers API', async () => {
  routeGets({ offers: [bbOffer()] })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.price).toBe(1049.99)
})

it('ignores marketplace sellers and prefers the bbyca offer', async () => {
  routeGets({ offers: [
    bbOffer({ sellerId: 'scalper', isMarketplace: true, isWinner: true, salePrice: 1599 }),
    bbOffer({ isWinner: false, salePrice: 1099.99 }),
  ] })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  expect((await bestBuyChecker.check()).price).toBe(1099.99)
})

it('falls back to regularPrice when salePrice is missing', async () => {
  routeGets({ offers: [bbOffer({ salePrice: undefined })] })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  expect((await bestBuyChecker.check()).price).toBe(1099.99)
})

it('falls back to BESTBUY_PS5_PRO_PRICE when the offers API fails', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  routeGets({ offersError: new Error('403') })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(899.99)
})

it('returns price:null when offers API fails and no env fallback is set', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  delete process.env.BESTBUY_PS5_PRO_PRICE
  routeGets({ offersError: new Error('403') })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  expect((await bestBuyChecker.check()).price).toBeNull()
})

it('retries the availability API once after a timeout', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const timeout = Object.assign(new Error('timeout of 20000ms exceeded'), { code: 'ECONNABORTED' })
  let availabilityCalls = 0
  vi.mocked(axios.get).mockImplementation(async (url: string) => {
    if (url.includes('/offers')) return { data: [bbOffer()] }
    if (availabilityCalls++ === 0) throw timeout
    return inStockResponse
  })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(availabilityCalls).toBe(2)
  expect(result.inStock).toBe(true)
})

it('throws when the availability API times out twice', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const timeout = Object.assign(new Error('timeout of 20000ms exceeded'), { code: 'ECONNABORTED' })
  let availabilityCalls = 0
  vi.mocked(axios.get).mockImplementation(async (url: string) => {
    if (url.includes('/offers')) return { data: [bbOffer()] }
    availabilityCalls++
    throw timeout
  })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  await expect(bestBuyChecker.check()).rejects.toThrow('timeout')
  expect(availabilityCalls).toBe(2)
})

it('does not retry the availability API on a 4xx response', async () => {
  const forbidden = Object.assign(new Error('Request failed with status code 403'), { response: { status: 403 } })
  let availabilityCalls = 0
  vi.mocked(axios.get).mockImplementation(async (url: string) => {
    if (url.includes('/offers')) return { data: [bbOffer()] }
    availabilityCalls++
    throw forbidden
  })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  await expect(bestBuyChecker.check()).rejects.toThrow('403')
  expect(availabilityCalls).toBe(1)
})
