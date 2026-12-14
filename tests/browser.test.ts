import { it, expect, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import v8 from 'node:v8'
import { runInNewContext } from 'node:vm'
import type { Page } from 'playwright'

// A full GC on demand, without --expose-gc on the command line.
v8.setFlagsFromString('--expose-gc')
const gc = runInNewContext('gc') as () => void

// Tests run against real Playwright browser — no mock.
// getBrowser() must return the same instance across calls (singleton).
// closeBrowser() must reset it so the next call creates a fresh browser.

it('returns same Browser instance on repeated calls', async () => {
  const { getBrowser, closeBrowser } = await import('../src/browser.ts')
  const b1 = await getBrowser()
  const b2 = await getBrowser()
  expect(b1).toBe(b2)
  await closeBrowser()
}, 30000)

it('closeBrowser resets instance so next call returns a new browser', async () => {
  const { getBrowser, closeBrowser } = await import('../src/browser.ts')
  const b1 = await getBrowser()
  await closeBrowser()
  const b2 = await getBrowser()
  expect(b1).not.toBe(b2)
  await closeBrowser()
}, 30000)

it('concurrent first calls share one launch', async () => {
  const { getBrowser, closeBrowser } = await import('../src/browser.ts')
  const [b1, b2, b3] = await Promise.all([getBrowser(), getBrowser(), getBrowser()])
  expect(b1).toBe(b2)
  expect(b2).toBe(b3)
  await closeBrowser()
}, 30000)

it('relaunches after the browser disconnects (crash)', async () => {
  const { getBrowser, closeBrowser } = await import('../src/browser.ts')
  const b1 = await getBrowser()
  await b1.browser()!.close() // simulate crash outside closeBrowser()
  const b2 = await getBrowser()
  expect(b2).not.toBe(b1)
  const page = await b2.newPage()
  await page.close()
  await closeBrowser()
}, 30000)

it('does not load images', async () => {
  const hits: string[] = []
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? '')
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html')
      res.end('<html><body><img src="/x.png"><script type="application/ld+json">{}</script></body></html>')
    } else {
      res.setHeader('Content-Type', 'image/png')
      res.end('')
    }
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo

  const { getBrowser, closeBrowser } = await import('../src/browser.ts')
  const ctx = await getBrowser()
  const page = await ctx.newPage()
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' })
  } finally {
    await page.close()
    await closeBrowser()
    server.close()
  }
  expect(hits).toContain('/')
  expect(hits).not.toContain('/x.png')
}, 30000)

// playwright-extra 4.3.6 caches every page it hands to the stealth plugin in
// module-level Maps and never removes them, so every closed page stayed in
// memory (the tracker's heap grew ~300 MB a day). patches/ makes them WeakMaps.
it('lets a closed page be garbage collected', async () => {
  const { getBrowser, closeBrowser } = await import('../src/browser.ts')
  const ctx = await getBrowser()
  let page: Page | null = await ctx.newPage()
  await page.goto('about:blank')
  const ref = new WeakRef(page)
  await page.close()
  page = null
  for (let i = 0; i < 20 && ref.deref(); i++) {
    await new Promise(resolve => setTimeout(resolve, 100))
    gc()
  }
  // A boolean: on failure Vitest would try to serialize the whole Page.
  const collected = ref.deref() === undefined
  await closeBrowser()
  expect(collected).toBe(true)
}, 30000)

afterAll(async () => {
  const { closeBrowser } = await import('../src/browser.ts')
  await closeBrowser()
})
