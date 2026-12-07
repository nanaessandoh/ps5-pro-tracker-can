import { vi, it, expect, beforeEach, afterEach } from 'vitest'
import axios from 'axios'

vi.mock('../../src/browser.ts')
vi.mock('axios')

// Staples CA is Cloudflare-protected — Playwright with stealth fetches the page.
// JSON-LD structure: offers is a single Offer object (not array).
// price is a string "1099.99", availability uses schema.org URL.

function makeHtml(availability: string, price: string | number): string {
  return `<html><body>
<script type="application/ld+json">
{"@context":"https://schema.org/","@type":"Product","name":"Sony PlayStation 5 Pro Console","offers":{"@type":"Offer","priceCurrency":"CAD","price":"${price}","availability":"${availability}"}}
</script>
</body></html>`
}

function makeMockBrowser(html: string) {
  const page = {
    setExtraHTTPHeaders: vi.fn().mockResolvedValue(undefined),
    goto: vi.fn().mockResolvedValue(undefined),
    content: vi.fn().mockResolvedValue(html),
    close: vi.fn().mockResolvedValue(undefined),
  }
  const browser = { newPage: vi.fn().mockResolvedValue(page) }
  return browser
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  // Store inventory API: no store stock unless a test says otherwise.
  vi.mocked(axios.post).mockResolvedValue(storeResponse({}))
})

afterEach(() => {
  delete process.env.STAPLES_POSTAL_CODES
})

type Store = { addressLine: string; city: string; availableqty: number }

function storeResponse(stores: Record<string, Store>) {
  return { data: { success: true, availability: { '3103551': stores } } }
}

const store = (addressLine: string, city: string, availableqty: number): Store => ({ addressLine, city, availableqty })

it('returns inStock:true and price when JSON-LD has InStock availability', async () => {
  const html = makeHtml('https://schema.org/InStock', '1099.99')
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { staplesChecker } = await import('../../src/retailers/staples.ts')
  const result = await staplesChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(1099.99)
  expect(result.retailer).toBe('Staples CA')
})

it('returns inStock:false when JSON-LD has OutOfStock availability', async () => {
  const html = makeHtml('https://schema.org/OutOfStock', '1099.99')
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { staplesChecker } = await import('../../src/retailers/staples.ts')
  const result = await staplesChecker.check()
  expect(result.inStock).toBe(false)
})

it('returns price:null when price field is missing', async () => {
  const html = `<html><body>
<script type="application/ld+json">
{"@context":"https://schema.org/","@type":"Product","name":"Sony PlayStation 5 Pro Console","offers":{"@type":"Offer","priceCurrency":"CAD","availability":"https://schema.org/InStock"}}
</script></body></html>`
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { staplesChecker } = await import('../../src/retailers/staples.ts')
  const result = await staplesChecker.check()
  expect(result.price).toBeNull()
})

it('returns inStock:false when no JSON-LD found in page', async () => {
  const html = '<html><body>Just a moment...</body></html>'
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { staplesChecker } = await import('../../src/retailers/staples.ts')
  const result = await staplesChecker.check()
  expect(result.inStock).toBe(false)
  expect(result.price).toBeNull()
})

it('warns when no product JSON-LD is found (bot-block)', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser('<html><body>Just a moment...</body></html>') as any)
  const { staplesChecker } = await import('../../src/retailers/staples.ts')
  await staplesChecker.check()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('[Staples CA]'))
  warn.mockRestore()
})

it('parses http://schema.org/InStock availability variant', async () => {
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(makeHtml('http://schema.org/InStock', 1099.99)) as any)
  const { staplesChecker } = await import('../../src/retailers/staples.ts')
  const result = await staplesChecker.check()
  expect(result.inStock).toBe(true)
})

it('flags blocked:true on bot-block and blocked falsy on a real page', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser('<html><body>Just a moment...</body></html>') as any)
  const { staplesChecker } = await import('../../src/retailers/staples.ts')
  expect((await staplesChecker.check()).blocked).toBe(true)
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(makeHtml('https://schema.org/OutOfStock', 1099.99)) as any)
  expect((await staplesChecker.check()).blocked).toBeFalsy()
})

// Store pickup: POST https://api.staples.ca/ecommerce/inventory/v2.0/request
// returns the 5 stores nearest a postal code with availableqty each.
async function checkWith(html: string) {
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { staplesChecker } = await import('../../src/retailers/staples.ts')
  return staplesChecker.check()
}

function storesByPostalCode(map: Record<string, Record<string, Store>>) {
  vi.mocked(axios.post).mockImplementation(async (_url: string, body: any) => storeResponse(map[body.postal_code] ?? {}))
}

const outOfStockPage = () => makeHtml('https://schema.org/OutOfStock', '1099.99')

it('asks for pickup stock near Ottawa, Kanata and Orleans by default', async () => {
  await checkWith(outOfStockPage())
  const calls = vi.mocked(axios.post).mock.calls
  expect(calls.map(c => (c[1] as any).postal_code)).toEqual(['K1P 1J1', 'K2V 1A5', 'K1C 2L9'])
  for (const [url, body, config] of calls) {
    expect(url).toBe('https://api.staples.ca/ecommerce/inventory/v2.0/request')
    expect(body).toMatchObject({ location: 'PickInStore', items: [{ sku: '3103551', quantity: 1000 }] })
    expect(config).toMatchObject({ timeout: expect.any(Number), headers: { Origin: 'https://www.staples.ca' } })
  }
})

it('uses STAPLES_POSTAL_CODES when set (comma separated)', async () => {
  process.env.STAPLES_POSTAL_CODES = 'K2J 4A7, K1V 9B4'
  await checkWith(outOfStockPage())
  expect(vi.mocked(axios.post).mock.calls.map(c => (c[1] as any).postal_code)).toEqual(['K2J 4A7', 'K1V 9B4'])
})

it('is in stock when a nearby store has stock even though online is out of stock', async () => {
  storesByPostalCode({ 'K1P 1J1': { '131': store('403 Bank Street', 'Ottawa', 2), '17': store('1233 Donald Street Unit 20', 'Ottawa', 0) } })
  const result = await checkWith(outOfStockPage())
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(1099.99)
  expect(result.detail).toBe('Pickup: 403 Bank Street, Ottawa (2)')
})

it('lists a store once when two postal codes return it', async () => {
  storesByPostalCode({
    'K1P 1J1': { '107': store('55a Boulevard du Plateau', 'Gatineau', 1) },
    'K2V 1A5': { '107': store('55a Boulevard du Plateau', 'Gatineau', 1), '87': store('8141 Campeau Drive', 'Ottawa', 3) },
  })
  const result = await checkWith(outOfStockPage())
  expect(result.detail).toBe('Pickup: 55a Boulevard du Plateau, Gatineau (1), 8141 Campeau Drive, Ottawa (3)')
})

it('says online in stock alongside store pickup', async () => {
  storesByPostalCode({ 'K1C 2L9': { '158': store('2085 Tenth Line Road', 'Ottawa', 1) } })
  const result = await checkWith(makeHtml('https://schema.org/InStock', '1099.99'))
  expect(result.inStock).toBe(true)
  expect(result.detail).toBe('Online: in stock\nPickup: 2085 Tenth Line Road, Ottawa (1)')
})

it('is out of stock with no detail when every store has zero', async () => {
  storesByPostalCode({ 'K1P 1J1': { '131': store('403 Bank Street', 'Ottawa', 0) } })
  const result = await checkWith(outOfStockPage())
  expect(result.inStock).toBe(false)
  expect(result.detail).toBeUndefined()
})

it('keeps the page result and warns when the store inventory API fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(axios.post).mockRejectedValue(new Error('timeout of 10000ms exceeded'))
  const result = await checkWith(makeHtml('https://schema.org/InStock', '1099.99'))
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(1099.99)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('[Staples CA]'), expect.anything())
})
