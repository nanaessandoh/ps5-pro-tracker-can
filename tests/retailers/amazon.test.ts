import { vi, it, expect, beforeEach } from 'vitest'

vi.mock('../../src/browser.ts')

// Amazon CA checks #availability span text and #add-to-cart-button existence.
// If bot-blocked (no product elements found), returns inStock:false.

function makeHtml(inStock: boolean, price?: string): string {
  const availText = inStock ? 'In Stock.' : 'Currently unavailable.'
  const priceHtml = price
    ? `<span class="a-price"><span class="a-offscreen">$${price}</span><span class="a-price-whole">${price.split('.')[0]}</span><span class="a-price-fraction">${price.split('.')[1] ?? '00'}</span></span>`
    : ''
  const cartBtn = inStock ? '<input id="add-to-cart-button" type="submit" value="Add to Cart">' : ''
  return `<html><body>
<h1 id="productTitle">PlayStation 5 Pro Console - 2TB</h1>
<div id="availability"><span class="a-size-medium a-color-success">${availText}</span></div>
${priceHtml}
${cartBtn}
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

it('returns inStock:true and price when availability says In Stock', async () => {
  const html = makeHtml(true, '1029.99')
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { amazonChecker } = await import('../../src/retailers/amazon.ts')
  const result = await amazonChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(1029.99)
  expect(result.retailer).toBe('Amazon CA')
})

it('returns inStock:false when availability says Currently unavailable', async () => {
  const html = makeHtml(false, '1029.99')
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { amazonChecker } = await import('../../src/retailers/amazon.ts')
  const result = await amazonChecker.check()
  expect(result.inStock).toBe(false)
})

it('returns inStock:false and price:null when bot-blocked (no product elements)', async () => {
  const html = '<html><body><h1>Amazon.ca</h1></body></html>'
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { amazonChecker } = await import('../../src/retailers/amazon.ts')
  const result = await amazonChecker.check()
  expect(result.inStock).toBe(false)
  expect(result.price).toBeNull()
})

it('returns price:null when no price element found', async () => {
  const html = makeHtml(true)
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { amazonChecker } = await import('../../src/retailers/amazon.ts')
  const result = await amazonChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.price).toBeNull()
})

it('flags blocked:true on bot-block and blocked falsy on a real page', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { getBrowser } = await import('../../src/browser.ts')
  const { amazonChecker } = await import('../../src/retailers/amazon.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser('<html><body>Robot check</body></html>') as any)
  expect((await amazonChecker.check()).blocked).toBe(true)
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(makeHtml(false)) as any)
  expect((await amazonChecker.check()).blocked).toBeFalsy()
})

it('does not override User-Agent (mismatch with navigator.userAgent is a bot signal)', async () => {
  const browser = makeMockBrowser(makeHtml(true, '1029.99'))
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(browser as any)
  const { amazonChecker } = await import('../../src/retailers/amazon.ts')
  await amazonChecker.check()
  const page = await browser.newPage.mock.results[0].value
  for (const [headers] of page.setExtraHTTPHeaders.mock.calls) {
    expect(Object.keys(headers).map((k: string) => k.toLowerCase())).not.toContain('user-agent')
  }
})
