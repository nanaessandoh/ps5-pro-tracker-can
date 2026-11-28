import { it, expect, afterAll } from 'vitest'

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

afterAll(async () => {
  const { closeBrowser } = await import('../src/browser.ts')
  await closeBrowser()
})
