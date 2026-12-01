import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { parseProductPage, isBuyable } from '../../src/amazon/parse.ts'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

it('parses in-stock Amazon.ca page', () => {
  expect(parseProductPage(fx('product-instock.html'))).toEqual({ kind: 'ok', asin: 'B0DGYL8TDZ', buyNow: true, oneClick: false, merchantId: 'A3DWYIK6Y9EEQB', price: 1099.99 })
})
it('third-party-only page: no buyNow, null merchant, null price', () => {
  expect(parseProductPage(fx('product-oos-thirdparty.html'))).toMatchObject({ kind: 'ok', buyNow: false, merchantId: null, price: null })
})
it('captcha page is blocked', () => expect(parseProductPage(fx('product-blocked.html'))).toEqual({ kind: 'blocked', reason: 'captcha' }))
it('logged out', () => expect(parseProductPage(fx('product-loggedout.html'))).toEqual({ kind: 'loggedOut' }))
it('detects one-click', () => expect(parseProductPage(fx('product-oneclick.html'))).toMatchObject({ oneClick: true }))
it('no productTitle is blocked', () => expect(parseProductPage('<html></html>')).toEqual({ kind: 'blocked', reason: 'no productTitle' }))

describe('isBuyable', () => {
  const ok = parseProductPage(fx('product-instock.html'))
  it('true for in-stock fixture under cap', () => expect(isBuyable(ok, 'B0DGYL8TDZ', 1200)).toBe(true))
  it('true at cap', () => expect(isBuyable({ ...ok, price: 1200 } as any, 'B0DGYL8TDZ', 1200)).toBe(true))
  it('false above cap', () => expect(isBuyable({ ...ok, price: 1200.01 } as any, 'B0DGYL8TDZ', 1200)).toBe(false))
  it('false on null price', () => expect(isBuyable({ ...ok, price: null } as any, 'B0DGYL8TDZ', 1200)).toBe(false))
  it('false on other seller', () => expect(isBuyable({ ...ok, merchantId: 'AXXXX' } as any, 'B0DGYL8TDZ', 1200)).toBe(false))
  it('false on ASIN mismatch', () => expect(isBuyable(ok, 'B0FTMY4YZ2', 1200)).toBe(false))
  it('false on one-click', () => expect(isBuyable({ ...ok, oneClick: true } as any, 'B0DGYL8TDZ', 1200)).toBe(false))
  it('false when not ok', () => expect(isBuyable({ kind: 'loggedOut' }, 'B0DGYL8TDZ', 1200)).toBe(false))
})

// Real-page regression, runs only where the gitignored spike captures exist:
it.skipIf(!existsSync('spike-output/sample-ok.html'))('real PS5 out-of-stock page is not buyable', () => {
  const s = parseProductPage(readFileSync('spike-output/sample-ok.html', 'utf8'))
  expect(s).toMatchObject({ kind: 'ok', asin: 'B0DGYL8TDZ', buyNow: false, merchantId: null })
})
it.skipIf(!existsSync('spike-output/product-instock-boots.html'))('real in-stock Amazon.ca page parses', () => {
  expect(parseProductPage(readFileSync('spike-output/product-instock-boots.html', 'utf8'))).toMatchObject({ kind: 'ok', asin: 'B0C87D6Q1T', buyNow: true, merchantId: 'A3DWYIK6Y9EEQB' })
})
