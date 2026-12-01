import { vi, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/browser.ts')

// EB Games is Cloudflare-protected — Playwright with stealth fetches the page.
// JSON-LD is an array; find item with @type === 'Product'.
// price is a number, availability uses schema.org URL.

function makeHtml(availability: string, price: number): string {
  return `<html><body>
<script type="application/ld+json">
[{"@context":"https://schema.org","@type":"Product","name":"PlayStation 5 Pro Console","offers":{"@type":"Offer","price":${price},"priceCurrency":"CAD","availability":"${availability}"}},{"@type":"BreadcrumbList","itemListElement":[]}]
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
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

// check() may wait before retrying a blocked page; flush timers so tests stay fast.
async function runCheck(checker: { check(): Promise<any> }) {
  const p = checker.check()
  await vi.runAllTimersAsync()
  return p
}

function makePage(html: string) {
  return {
    setExtraHTTPHeaders: vi.fn().mockResolvedValue(undefined),
    goto: vi.fn().mockResolvedValue(undefined),
    content: vi.fn().mockResolvedValue(html),
    close: vi.fn().mockResolvedValue(undefined),
  }
}

it('returns inStock:true and price when JSON-LD has InStock availability', async () => {
  const html = makeHtml('https://schema.org/InStock', 959.99)
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  const result = await runCheck(ebGamesChecker)
  expect(result.inStock).toBe(true)
  expect(result.price).toBe(959.99)
  expect(result.retailer).toBe('EB Games CA')
})

it('returns inStock:false when JSON-LD has OutOfStock availability', async () => {
  const html = makeHtml('https://schema.org/OutOfStock', 959.99)
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  const result = await runCheck(ebGamesChecker)
  expect(result.inStock).toBe(false)
})

it('returns price:null when price field is missing', async () => {
  const html = `<html><body>
<script type="application/ld+json">
[{"@context":"https://schema.org","@type":"Product","name":"PlayStation 5 Pro Console","offers":{"@type":"Offer","priceCurrency":"CAD","availability":"https://schema.org/InStock"}}]
</script></body></html>`
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  const result = await runCheck(ebGamesChecker)
  expect(result.price).toBeNull()
})

it('returns inStock:false when no JSON-LD found in page', async () => {
  const html = '<html><body>Just a moment...</body></html>'
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(html) as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  const result = await runCheck(ebGamesChecker)
  expect(result.inStock).toBe(false)
  expect(result.price).toBeNull()
})

it('warns when no product JSON-LD is found (bot-block)', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser('<html><body>Just a moment...</body></html>') as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  await runCheck(ebGamesChecker)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('[EB Games CA]'))
  warn.mockRestore()
})

it('parses http://schema.org/InStock availability variant', async () => {
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(makeHtml('http://schema.org/InStock', 1099.99)) as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  const result = await runCheck(ebGamesChecker)
  expect(result.inStock).toBe(true)
})

it('flags blocked:true on bot-block and blocked falsy on a real page', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser('<html><body>Just a moment...</body></html>') as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  expect((await runCheck(ebGamesChecker)).blocked).toBe(true)
  vi.mocked(getBrowser).mockResolvedValue(makeMockBrowser(makeHtml('https://schema.org/OutOfStock', 1099.99)) as any)
  expect((await runCheck(ebGamesChecker)).blocked).toBeFalsy()
})

const BLOCKED_HTML = '<html><body>Just a moment...</body></html>'

it('retries once with a fresh page when the first load is blocked', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const blockedPage = makePage(BLOCKED_HTML)
  const goodPage = makePage(makeHtml('https://schema.org/InStock', 959.99))
  const browser = { newPage: vi.fn().mockResolvedValueOnce(blockedPage).mockResolvedValueOnce(goodPage) }
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(browser as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  const result = await runCheck(ebGamesChecker)
  expect(browser.newPage).toHaveBeenCalledTimes(2)
  expect(blockedPage.close).toHaveBeenCalled()
  expect(goodPage.close).toHaveBeenCalled()
  expect(result).toMatchObject({ inStock: true, price: 959.99 })
  expect(result.blocked).toBeFalsy()
})

it('reports blocked after the retry is also blocked, and tries only twice', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const browser = { newPage: vi.fn().mockImplementation(async () => makePage(BLOCKED_HTML)) }
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(browser as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  const result = await runCheck(ebGamesChecker)
  expect(browser.newPage).toHaveBeenCalledTimes(2)
  expect(result).toMatchObject({ inStock: false, price: null, blocked: true })
})

it('does not retry when the first load succeeds', async () => {
  const browser = { newPage: vi.fn().mockImplementation(async () => makePage(makeHtml('https://schema.org/OutOfStock', 959.99))) }
  const { getBrowser } = await import('../../src/browser.ts')
  vi.mocked(getBrowser).mockResolvedValue(browser as any)
  const { ebGamesChecker } = await import('../../src/retailers/ebgames.ts')
  await runCheck(ebGamesChecker)
  expect(browser.newPage).toHaveBeenCalledTimes(1)
})
