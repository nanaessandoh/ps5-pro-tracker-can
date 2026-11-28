import { chromium } from 'playwright-extra'
import StealthPlugin from 'puppeteer-extra-plugin-stealth'
import type { Browser } from 'playwright'

chromium.use(StealthPlugin())

let instance: Browser | null = null

export async function getBrowser(): Promise<Browser> {
  if (!instance) {
    instance = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
  }
  return instance
}

export async function closeBrowser(): Promise<void> {
  if (instance) {
    await instance.close()
    instance = null
  }
}
