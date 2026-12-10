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

// Streamed checks stop at the end of #addToCart; on signed-in pages the title comes later.
it('a page cut at the end of #addToCart (no productTitle) parses as ok and buyable', () => {
  const html = fx('product-buybox-signedin.html')
  const cut = html.slice(0, html.indexOf('</form>', html.indexOf('id="addToCart"')) + '</form>'.length)
  expect(cut).not.toContain('productTitle')
  const state = parseProductPage(cut)
  expect(state).toEqual({ kind: 'ok', asin: 'B0GJGZ278G', buyNow: true, oneClick: false, merchantId: 'A3DWYIK6Y9EEQB', price: 29.27 })
  expect(isBuyable(state, 'B0GJGZ278G', 1200)).toBe(true)
})

it('data-id buy-now-button alone does not set buyNow', () => {
  const html = '<span id="productTitle">x</span><input data-id="buy-now-button">'
  expect(parseProductPage(html)).toMatchObject({ kind: 'ok', buyNow: false })
})
it('1-Click text inside buy-now input sets oneClick', () => {
  const html = '<span id="productTitle">x</span><input id="buy-now-button" value="Buy with 1-Click">'
  expect(parseProductPage(html)).toMatchObject({ buyNow: true, oneClick: true })
})
const withPrice = (blockId: string, price: string) => `<span id="productTitle">x</span><div id="${blockId}"><span class="a-offscreen">${price}</span></div>`
it('price via corePriceDisplay_desktop_feature_div', () => expect(parseProductPage(withPrice('corePriceDisplay_desktop_feature_div', '$1,099.99'))).toMatchObject({ price: 1099.99 }))
it('price via apex_desktop', () => expect(parseProductPage(withPrice('apex_desktop', '$1,099.99'))).toMatchObject({ price: 1099.99 }))
it('price without comma', () => expect(parseProductPage(withPrice('corePrice_feature_div', '$999.99'))).toMatchObject({ price: 999.99 }))

describe('buy-box price', () => {
  const page = (body: string) => `<span id="productTitle">x</span>${body}`
  const priceOf = (body: string) => (parseProductPage(page(body)) as { price: number | null }).price
  const wholeFraction = (cls: string, whole: string, fraction: string) =>
    `<span class="a-price ${cls}"><span class="a-offscreen"> </span><span aria-hidden="true"><span class="a-price-symbol">$</span>` +
    `<span class="a-price-whole">${whole}<span class="a-price-decimal">.</span></span><span class="a-price-fraction">${fraction}</span></span></span>`

  it('reads data-csa-c-price-to-pay', () =>
    expect(priceOf('<div id="corePriceDisplay_desktop_feature_div"><div data-csa-c-price-to-pay="1099.99" class="a-section"></div></div>')).toBe(1099.99))
  it('reads the apex price-to-pay accessibility label', () =>
    expect(priceOf('<div id="apex_desktop"><span id="apex-pricetopay-accessibility-label" class="aok-offscreen"> $1,099.99 </span></div>')).toBe(1099.99))
  it('empty a-offscreen falls back to whole/fraction', () =>
    expect(priceOf(`<div id="corePriceDisplay_desktop_feature_div">${wholeFraction('priceToPay', '1,099', '99')}</div>`)).toBe(1099.99))
  it('falls through a price block with no price to the next block', () =>
    expect(priceOf('<div id="corePrice_feature_div"><span class="a-offscreen"> </span></div>' + '<p>filler</p>'.repeat(600) + '<div id="apex_desktop"><span class="a-price"><span class="a-offscreen">$1,099.99</span></span></div>')).toBe(1099.99))
  it('finds a price far into a long block', () =>
    expect(priceOf(`<div id="corePriceDisplay_desktop_feature_div">${'<div>pad</div>'.repeat(2000)}<span class="a-price"><span class="a-offscreen">$1,099.99</span></span></div>`)).toBe(1099.99))
  it('ignores prices after the block closes (carousels, ads)', () =>
    expect(priceOf('<div id="corePrice_feature_div"><div><span>no price</span></div></div><div class="carousel"><span class="a-price"><span class="a-offscreen">$5.00</span></span></div>')).toBeNull())
  it('strike/list price (a-text-price) does not win over price to pay', () =>
    expect(priceOf(`<div id="apex_desktop"><span class="a-price a-text-price" data-a-strike="true"><span class="a-offscreen">$1,299.99</span></span>${wholeFraction('apex-pricetopay-value', '1,099', '99')}</div>`)).toBe(1099.99))
  it('strike price alone is not a price', () =>
    expect(priceOf('<div id="apex_desktop"><span class="a-price a-text-price"><span class="a-offscreen">$1,299.99</span></span></div>')).toBeNull())
  it('nothing found -> null', () => expect(priceOf('<div id="apex_desktop"><span class="a-offscreen"> </span></div>')).toBeNull())
})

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
const BOOTS = 'spike-output/product-instock-boots.html'
it.skipIf(!existsSync(BOOTS))('real in-stock Amazon.ca page parses', () => {
  expect(parseProductPage(readFileSync(BOOTS, 'utf8'))).toMatchObject({ kind: 'ok', asin: 'B0C87D6Q1T', buyNow: true, merchantId: 'A3DWYIK6Y9EEQB', price: 91.28 })
})
it.skipIf(!existsSync(BOOTS))('real in-stock page without corePrice_feature_div still reads the apex price', () => {
  const html = readFileSync(BOOTS, 'utf8').replaceAll('id="corePrice_feature_div"', 'id="removed_feature_div"')
  expect(parseProductPage(html)).toMatchObject({ kind: 'ok', price: 91.28 })
})
it.skipIf(!existsSync(BOOTS))('real in-stock page without corePrice block or price-to-pay attribute reads the label', () => {
  const html = readFileSync(BOOTS, 'utf8')
    .replaceAll('id="corePrice_feature_div"', 'id="removed_feature_div"')
    .replaceAll('data-csa-c-price-to-pay=', 'data-removed=')
  expect(parseProductPage(html)).toMatchObject({ kind: 'ok', price: 91.28 })
})
it.skipIf(!existsSync(BOOTS))('real in-stock page with only the visible whole/fraction price still reads it', () => {
  const html = readFileSync(BOOTS, 'utf8')
    .replaceAll('id="corePrice_feature_div"', 'id="removed_feature_div"')
    .replaceAll('data-csa-c-price-to-pay=', 'data-removed=')
    .replaceAll('apex-pricetopay-accessibility-label', 'removed-label')
  expect(parseProductPage(html)).toMatchObject({ kind: 'ok', price: 91.28 })
})
