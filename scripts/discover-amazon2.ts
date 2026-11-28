import { getBrowser, closeBrowser } from '../src/browser.ts'

const browser = await getBrowser()
const page = await browser.newPage()
await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })

try {
  // Search Amazon CA for PS5 Pro
  await page.goto('https://www.amazon.ca/s?k=PS5+Pro+console+playstation+5+pro', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  })
  console.log('Title:', await page.title())
  
  // Get product links
  const links = await page.$$eval('a[href*="/dp/"]', (els) =>
    els.slice(0, 5).map((el: any) => ({ href: el.href, text: el.textContent?.trim().slice(0, 80) }))
  )
  console.log('Product links:', JSON.stringify(links, null, 2))
} catch (e: any) {
  console.error('Error:', e.message)
}
await closeBrowser()
