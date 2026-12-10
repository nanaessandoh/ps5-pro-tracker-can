import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { parseCheckoutPage, parseOrderConfirmation, normalisePostal, orderIdsIn, isBankCheck } from '../../src/amazon/parse.ts'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

it('reads checkout summary', () => expect(parseCheckoutPage(fx('checkout.html'))).toEqual({ itemsSubtotal: 91.28, orderTotal: 103.15, postalCode: 'K1A0B1', paymentPresent: true, placeOrderPresent: true, soldOut: false, sellerIds: ['A3DWYIK6Y9EEQB'] }))
it('missing place order button', () => expect(parseCheckoutPage(fx('checkout-no-placeorder.html')).placeOrderPresent).toBe(false))
it('placeOrder id counts as place order', () => expect(parseCheckoutPage('<input id="placeOrder">').placeOrderPresent).toBe(true))
it('data-id placeOrder does not count', () => expect(parseCheckoutPage('<input data-id="placeOrder">').placeOrderPresent).toBe(false))
it('empty page yields nulls', () => expect(parseCheckoutPage('<html></html>')).toEqual({ itemsSubtotal: null, orderTotal: null, postalCode: null, paymentPresent: false, placeOrderPresent: false, soldOut: false, sellerIds: [] }))
it('empty payment text is not present', () => expect(parseCheckoutPage('<h2 id="payment-option-text-default"><span> </span></h2>').paymentPresent).toBe(false))
it('normalises postal', () => expect(normalisePostal(' k1a 0b1 ')).toBe('K1A0B1'))
it('confirmation with order id', () => expect(parseOrderConfirmation(fx('confirmation.html'), 'https://www.amazon.ca/gp/buy/thankyou/handlers/display.html')).toEqual({ placed: true, orderId: '702-1234567-1234567' }))
it('confirmation by text alone', () => expect(parseOrderConfirmation('<h1>ORDER PLACED, THANK YOU</h1>', 'https://www.amazon.ca/x')).toEqual({ placed: true, orderId: null }))
it('checkout page is not a confirmation', () => expect(parseOrderConfirmation(fx('checkout.html'), 'https://www.amazon.ca/checkout/p/p-1/spc').placed).toBe(false))
it.skipIf(!existsSync('spike-output/checkout.html'))('real checkout capture parses', () => {
  expect(parseCheckoutPage(readFileSync('spike-output/checkout.html', 'utf8'))).toMatchObject({ itemsSubtotal: 91.28, orderTotal: 103.15, paymentPresent: true, placeOrderPresent: true, sellerIds: ['A3DWYIK6Y9EEQB'] })
})
const sellerSection = (href: string) =>
  `<p class="a-size-small lineitem-seller-section"><span>Sold by </span><a class="a-link-normal" href="${href}"><span>Seller</span></a></p>`
it('one seller id per line item', () =>
  expect(parseCheckoutPage(sellerSection('/sp?marketplaceID=M&amp;seller=A3DWYIK6Y9EEQB') + sellerSection('/sp?seller=AOTHER123')).sellerIds).toEqual(['A3DWYIK6Y9EEQB', 'AOTHER123']))
it('seller section without a seller link yields an empty id', () =>
  expect(parseCheckoutPage('<p class="lineitem-seller-section"><span>Sold by Someone</span></p>').sellerIds).toEqual(['']))

// 2026-12-04: the item sold out between Buy Now and checkout (quantity set to 0).
it('detects an item that sold out at checkout', () => {
  const s = parseCheckoutPage(fx('checkout-soldout.html'))
  expect(s.soldOut).toBe(true)
  expect(s.placeOrderPresent).toBe(false)
  expect(s.sellerIds).toEqual(['A3DWYIK6Y9EEQB'])
})

it('detects the "Items Out of Stock" checkout page', () => {
  expect(parseCheckoutPage(fx('checkout-portal-oos.html')).soldOut).toBe(true)
  expect(orderIdsIn(fx('checkout-portal-oos.html'))).toEqual([])
})

// 2026-12-04: the session id ('sid', same 3-7-7 shape as an order number) on a
// product page was taken for an order and locked the bot.
it('session, purchase, placeholder and embedded ids are not order ids', () => {
  expect(orderIdsIn(fx('product-session-ids.html'))).toEqual([])
  expect(orderIdsIn(fx('checkout-soldout.html'))).toEqual([])
})

it('a real order id is found next to a session id', () => {
  const html = `<script>var x = { 'sid':'111-2222222-3333333' }</script>` + fx('confirmation.html')
  expect(orderIdsIn(html)).toEqual(['702-1234567-1234567'])
  expect(parseOrderConfirmation(html, 'https://www.amazon.ca/gp/buy/thankyou/handlers/display.html').orderId).toBe('702-1234567-1234567')
})

it('a confirmation whose only id is the session id has no order id', () =>
  expect(parseOrderConfirmation(`<h1>Order placed, thank you</h1><script>'sid':'111-2222222-3333333'</script>`, 'https://www.amazon.ca/x').orderId).toBeNull())

describe('isBankCheck', () => {
  it('true on the "Verify payment" bank-check page', () => expect(isBankCheck(fx('bankcheck.html'))).toBe(true))
  it.each(['checkout.html', 'checkout-http.html', 'checkout-soldout.html', 'confirmation.html'])(
    'false on %s', (name) => expect(isBankCheck(fx(name))).toBe(false))
})
