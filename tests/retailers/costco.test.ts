import { vi, it, expect, beforeEach } from 'vitest'

vi.mock('../../src/browser.ts')

// Costco CA has two PS5 Pro bundle URLs; checker returns first in-stock result.
// JSON-LD: single Product object, offers.price is number, schema.org availability.

function makeHtml(availability: string, price: number, name: string): string {
  return `<html><body>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"Product","name":"${name}","offers":{"@type":"Offer","price":${price},"priceCurrency":"CAD","availability":"${availability}"}}
</script>
</body></html>`
}

function makeMockBrowser(htmlMap: Record<string, string>) {
  const page = {
    setExtraHTTPHeaders: vi.fn().mockResolvedValue(undefined),
    goto: vi.fn().mockImplementation(async (url: string) => { (page as any)._currentUrl = url }),
    content: vi.fn().mockImplementation(async () => {
      const url = (page as any)._currentUrl ?? ''
      const key = Object.keys(htmlMap).find(k => url.includes(k))
      return key ? htmlMap[key] : '<html><body></body></html>'
    }),
    close: vi.fn().mockResolvedValue(undefined),
  }
  const browser = { newPage: vi.fn().mockResolvedValue(page) }
  return browser
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

it('returns inStock:true and price when first URL is in stock', async () => {
  const htmlMap = {
    '4201007359': makeHtml('https://schema.org/InStock', 1189.99, 'PlayStation 5 Pro Bundle with Grey Camo'),
    '4201007541': makeHtml('https://schema.org/OutOfStock', 1194.99, 'PlayStation 5 Pro Console Bundle'),
  }
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(htmlMap) as any)
  const { costcoChecker } = await import('../../src/retailers/costco.ts')
  const result = await costcoChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(1189.99)
  expect(result.retailer).toBe('Costco CA')
  expect(result.url).toContain('4201007359')
})

it('returns inStock:true from second URL when first is out of stock', async () => {
  const htmlMap = {
    '4201007359': makeHtml('https://schema.org/OutOfStock', 1189.99, 'PlayStation 5 Pro Bundle with Grey Camo'),
    '4201007541': makeHtml('https://schema.org/InStock', 1194.99, 'PlayStation 5 Pro Console Bundle'),
  }
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(htmlMap) as any)
  const { costcoChecker } = await import('../../src/retailers/costco.ts')
  const result = await costcoChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(1194.99)
  expect(result.url).toContain('4201007541')
})

it('returns inStock:false when both URLs are out of stock', async () => {
  const htmlMap = {
    '4201007359': makeHtml('https://schema.org/OutOfStock', 1189.99, 'PlayStation 5 Pro Bundle with Grey Camo'),
    '4201007541': makeHtml('https://schema.org/OutOfStock', 1194.99, 'PlayStation 5 Pro Console Bundle'),
  }
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(htmlMap) as any)
  const { costcoChecker } = await import('../../src/retailers/costco.ts')
  const result = await costcoChecker.check()
  expect(result.inStock).toBe(false)
})

it('returns price:null when price field is missing', async () => {
  const htmlMap = {
    '4201007359': `<html><body><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"PlayStation 5 Pro Console","offers":{"availability":"https://schema.org/InStock"}}</script></body></html>`,
    '4201007541': `<html><body></body></html>`,
  }
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(htmlMap) as any)
  const { costcoChecker } = await import('../../src/retailers/costco.ts')
  const result = await costcoChecker.check()
  expect(result.price).toBeNull()
})
