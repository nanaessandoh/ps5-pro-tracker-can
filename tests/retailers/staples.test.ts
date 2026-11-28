import { vi, it, expect, beforeEach } from 'vitest'

vi.mock('../../src/browser.ts')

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
})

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
