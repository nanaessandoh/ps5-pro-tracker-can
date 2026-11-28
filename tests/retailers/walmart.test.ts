import { vi, it, expect, beforeEach } from 'vitest'
import axios from 'axios'

vi.mock('axios')

// Walmart CA embeds product data as JSON-LD in the product page HTML.
// Availability: offers.availability === 'https://schema.org/InStock'
// Price: offers.price (number, CAD)

function makeHtml(availability: string, price: number): string {
  return `<html><body>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Product","name":"PlayStation®5 Pro Console","sku":"6000208547598","offers":[{"@type":"Offer","price":${price},"priceCurrency":"CAD","availability":"${availability}"}]}
</script>
</body></html>`
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

it('returns inStock:true and price when JSON-LD has InStock availability', async () => {
  vi.mocked(axios.get).mockResolvedValue({ data: makeHtml('https://schema.org/InStock', 850) })
  const { walmartChecker } = await import('../../src/retailers/walmart.ts')
  const result = await walmartChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(850)
  expect(result.retailer).toBe('Walmart CA')
})

it('returns inStock:false when JSON-LD has OutOfStock availability', async () => {
  vi.mocked(axios.get).mockResolvedValue({ data: makeHtml('https://schema.org/OutOfStock', 850) })
  const { walmartChecker } = await import('../../src/retailers/walmart.ts')
  const result = await walmartChecker.check()
  expect(result.inStock).toBe(false)
})

it('returns price:null when price field is missing', async () => {
  const html = `<html><body>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Product","name":"PlayStation®5 Pro Console","sku":"6000208547598","offers":[{"availability":"https://schema.org/InStock"}]}
</script></body></html>`
  vi.mocked(axios.get).mockResolvedValue({ data: html })
  const { walmartChecker } = await import('../../src/retailers/walmart.ts')
  const result = await walmartChecker.check()
  expect(result.price).toBeNull()
})

it('returns inStock:false when no JSON-LD found in page', async () => {
  vi.mocked(axios.get).mockResolvedValue({ data: '<html><body>Loading...</body></html>' })
  const { walmartChecker } = await import('../../src/retailers/walmart.ts')
  const result = await walmartChecker.check()
  expect(result.inStock).toBe(false)
  expect(result.price).toBeNull()
})

it('sets a request timeout so a hung socket cannot stall the cycle', async () => {
  vi.mocked(axios.get).mockResolvedValue({ data: makeHtml('https://schema.org/InStock', 850) })
  const { walmartChecker } = await import('../../src/retailers/walmart.ts')
  await walmartChecker.check()
  expect(vi.mocked(axios.get).mock.calls[0][1]).toMatchObject({ timeout: expect.any(Number) })
})

it('warns when no product JSON-LD is found (bot-block)', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(axios.get).mockResolvedValue({ data: '<html><body>Loading...</body></html>' })
  const { walmartChecker } = await import('../../src/retailers/walmart.ts')
  await walmartChecker.check()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('[Walmart CA]'))
  warn.mockRestore()
})

it('parses JSON-LD delivered as an array', async () => {
  const html = `<html><body><script type="application/ld+json">[{"@type":"BreadcrumbList"},{"@type":"Product","name":"PlayStation®5 Pro Console","offers":{"price":850,"availability":"https://schema.org/InStock"}}]</script></body></html>`
  vi.mocked(axios.get).mockResolvedValue({ data: html })
  const { walmartChecker } = await import('../../src/retailers/walmart.ts')
  const result = await walmartChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(850)
})

it('flags blocked:true on bot-block and blocked falsy on a real page', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { walmartChecker } = await import('../../src/retailers/walmart.ts')
  vi.mocked(axios.get).mockResolvedValue({ data: '<html><body>Loading...</body></html>' })
  expect((await walmartChecker.check()).blocked).toBe(true)
  vi.mocked(axios.get).mockResolvedValue({ data: makeHtml('https://schema.org/OutOfStock', 850) })
  expect((await walmartChecker.check()).blocked).toBeFalsy()
})
