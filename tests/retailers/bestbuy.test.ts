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
  delete process.env.BESTBUY_STORE_IDS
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

// Store pickup: the availability API reports per-store stock only when given
// store IDs (`locations`) and the vnd.bestbuy.standardproduct accept type.
const OTTAWA_GATINEAU = '184|940|183|928|177|627|402|975|263|972'

const store = (locationKey: string, name: string, quantityOnHand: number, o: Record<string, unknown> = {}) => ({
  locationKey, name, quantityOnHand, hasInventory: quantityOnHand > 0, isReservable: quantityOnHand > 0, ...o,
})

const pickupResponse = (pickup: Record<string, unknown>, shippingPurchasable = false) => ({
  data: {
    availabilities: [{
      sku: '19492009',
      shipping: { purchasable: shippingPurchasable, status: shippingPurchasable ? 'InStock' : 'SoldOutOnline' },
      pickup,
    }]
  }
})

function availabilityCall() {
  const call = vi.mocked(axios.get).mock.calls.find(([url]) => !String(url).includes('/offers'))
  if (!call) throw new Error('availability API not called')
  return call[1] as { params?: Record<string, string>; headers?: Record<string, string> }
}

it('asks for stock at the Ottawa and Gatineau stores by default', async () => {
  routeGets({ offers: [bbOffer()], availability: outOfStockResponse })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  await bestBuyChecker.check()
  const config = availabilityCall()
  expect(config.params?.locations).toBe(OTTAWA_GATINEAU)
  expect(config.params?.skus).toBe('19492009')
  expect(config.headers?.Accept).toBe('application/vnd.bestbuy.standardproduct.v1+json')
})

it('uses BESTBUY_STORE_IDS when set (comma or pipe separated)', async () => {
  process.env.BESTBUY_STORE_IDS = '975, 940|627'
  routeGets({ offers: [bbOffer()], availability: outOfStockResponse })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  await bestBuyChecker.check()
  expect(availabilityCall().params?.locations).toBe('975|940|627')
})

it('is in stock when a nearby store has inventory even though online is sold out', async () => {
  routeGets({
    offers: [bbOffer()],
    availability: pickupResponse({
      purchasable: true,
      status: 'InStock',
      locations: [store('184', 'Best Buy Express Rideau Centre', 0), store('975', 'Kanata', 3)],
    }),
  })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(1049.99)
  expect(result.detail).toBe('Pickup: Kanata (3)')
})

it('lists every store with stock and flags stock that cannot be reserved online', async () => {
  routeGets({
    offers: [bbOffer()],
    availability: pickupResponse({
      purchasable: true,
      status: 'InStock',
      locations: [store('940', 'Ottawa East', 2), store('972', 'Gatineau', 1, { isReservable: false })],
    }),
  })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.detail).toBe('Pickup: Ottawa East (2), Gatineau (1, in store only)')
})

it('is in stock when pickup is purchasable even without a per-store list', async () => {
  routeGets({ offers: [bbOffer()], availability: pickupResponse({ purchasable: true, status: 'InStock' }) })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.detail).toBe('Pickup available')
})

it('is out of stock when every store has zero on hand', async () => {
  routeGets({
    offers: [bbOffer()],
    availability: pickupResponse({
      purchasable: false,
      status: 'OutOfStock',
      locations: [store('184', 'Best Buy Express Rideau Centre', 0), store('975', 'Kanata', 0)],
    }),
  })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.inStock).toBe(false)
  expect(result.detail).toBeUndefined()
})

it('says online shipping when it ships, alongside any store pickup', async () => {
  routeGets({
    offers: [bbOffer()],
    availability: pickupResponse({ purchasable: true, status: 'InStock', locations: [store('928', 'Ottawa West', 4)] }, true),
  })
  const { bestBuyChecker } = await import('../../src/retailers/bestbuy.ts')
  const result = await bestBuyChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.detail).toBe('Online: ships\nPickup: Ottawa West (4)')
})
