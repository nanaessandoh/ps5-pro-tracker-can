import { vi, it, expect } from 'vitest'

// Playwright's default handleSIGINT/SIGTERM/SIGHUP call process.exit(130)
// before our shutdown handler can send the "stopped" notification.
// We own signal handling (src/shutdown.ts), so those must be disabled.

const launch = vi.fn()
vi.mock('playwright-extra', () => ({ chromium: { use: vi.fn(), launch } }))
vi.mock('puppeteer-extra-plugin-stealth', () => ({ default: vi.fn() }))

it('launches Chromium with Playwright signal handlers disabled', async () => {
  const context = { route: vi.fn().mockResolvedValue(undefined), browser: () => null }
  launch.mockResolvedValue({ newContext: vi.fn().mockResolvedValue(context), on: vi.fn(), close: vi.fn() })
  const { getBrowser } = await import('../src/browser.ts')
  await getBrowser()
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  }))
})
