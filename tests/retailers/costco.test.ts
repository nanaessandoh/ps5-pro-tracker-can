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
  // Fresh page per newPage() call, matching real Playwright.
  const makePage = () => {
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
    return page
  }
  const browser = { newPage: vi.fn().mockImplementation(async () => makePage()) }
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

it('loads both URLs in parallel, not sequentially', async () => {
  const htmlMap = {
    '4201007359': makeHtml('https://schema.org/InStock', 1189.99, 'PlayStation 5 Pro Bundle with Grey Camo'),
    '4201007541': makeHtml('https://schema.org/InStock', 1194.99, 'PlayStation 5 Pro Console Bundle'),
  }
  const browser = makeMockBrowser(htmlMap)
  // Barrier: each goto resolves only once both have started. Sequential code deadlocks → rejects.
  let started = 0
  let openBarrier!: () => void
  const barrier = new Promise<void>(r => { openBarrier = r })
  const realNewPage = browser.newPage.getMockImplementation()!
  browser.newPage.mockImplementation(async () => {
    const page = await realNewPage()
    const realGoto = page.goto.getMockImplementation()!
    page.goto.mockImplementation(async (url: string) => {
      if (++started === 2) openBarrier()
      await Promise.race([
        barrier,
        new Promise((_, rej) => setTimeout(() => rej(new Error('sequential')), 200)),
      ])
      return realGoto(url)
    })
    return page
  })
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(browser as any)
  const { costcoChecker } = await import('../../src/retailers/costco.ts')
  const result = await costcoChecker.check()
  expect(started).toBe(2)
  // Order preserved: first URL wins when both in stock
  expect(result.url).toContain('4201007359')
})

it('closes every page it opens', async () => {
  const htmlMap = {
    '4201007359': makeHtml('https://schema.org/InStock', 1189.99, 'PlayStation 5 Pro Bundle with Grey Camo'),
    '4201007541': makeHtml('https://schema.org/OutOfStock', 1194.99, 'PlayStation 5 Pro Console Bundle'),
  }
  const browser = makeMockBrowser(htmlMap)
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(browser as any)
  const { costcoChecker } = await import('../../src/retailers/costco.ts')
  await costcoChecker.check()
  const pages = await Promise.all(browser.newPage.mock.results.map(r => r.value))
  expect(pages.length).toBeGreaterThan(0)
  for (const page of pages) expect(page.close).toHaveBeenCalledOnce()
})

it('still reports in-stock when the other URL fails to load', async () => {
  const htmlMap = {
    '4201007359': makeHtml('https://schema.org/InStock', 1189.99, 'PlayStation 5 Pro Bundle with Grey Camo'),
  }
  const browser = makeMockBrowser(htmlMap)
  const realNewPage = browser.newPage.getMockImplementation()!
  browser.newPage.mockImplementation(async () => {
    const page = await realNewPage()
    const realGoto = page.goto.getMockImplementation()!
    page.goto.mockImplementation(async (url: string) => {
      if (url.includes('4201007541')) throw new Error('Timeout 30000ms exceeded')
      return realGoto(url)
    })
    return page
  })
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(browser as any)
  const { costcoChecker } = await import('../../src/retailers/costco.ts')
  const result = await costcoChecker.check()
  expect(result.inStock).toBe(true)
  expect(result.url).toContain('4201007359')
})

it('warns when neither URL has product JSON-LD (bot-block)', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser({}) as any)
  const { costcoChecker } = await import('../../src/retailers/costco.ts')
  await costcoChecker.check()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('[Costco CA]'))
  warn.mockRestore()
})

it('flags blocked:true only when no URL had product JSON-LD', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { getBrowser } = await import('../../src/browser.ts')
  const { costcoChecker } = await import('../../src/retailers/costco.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser({}) as any)
  expect((await costcoChecker.check()).blocked).toBe(true)
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser({
    '4201007541': makeHtml('https://schema.org/OutOfStock', 1194.99, 'PlayStation 5 Pro Console Bundle'),
  }) as any)
  expect((await costcoChecker.check()).blocked).toBeFalsy()
})
