import { it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { parseCheckoutPage, parseOrderConfirmation, normalisePostal } from '../../src/amazon/parse.ts'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

it('reads checkout summary', () => expect(parseCheckoutPage(fx('checkout.html'))).toEqual({ itemsSubtotal: 91.28, orderTotal: 103.15, postalCode: 'K1A0B1', paymentPresent: true, placeOrderPresent: true }))
it('missing place order button', () => expect(parseCheckoutPage(fx('checkout-no-placeorder.html')).placeOrderPresent).toBe(false))
it('placeOrder id counts as place order', () => expect(parseCheckoutPage('<input id="placeOrder">').placeOrderPresent).toBe(true))
it('data-id placeOrder does not count', () => expect(parseCheckoutPage('<input data-id="placeOrder">').placeOrderPresent).toBe(false))
it('empty page yields nulls', () => expect(parseCheckoutPage('<html></html>')).toEqual({ itemsSubtotal: null, orderTotal: null, postalCode: null, paymentPresent: false, placeOrderPresent: false }))
it('empty payment text is not present', () => expect(parseCheckoutPage('<h2 id="payment-option-text-default"><span> </span></h2>').paymentPresent).toBe(false))
it('normalises postal', () => expect(normalisePostal(' k1a 0b1 ')).toBe('K1A0B1'))
it('confirmation with order id', () => expect(parseOrderConfirmation(fx('confirmation.html'), 'https://www.amazon.ca/gp/buy/thankyou/handlers/display.html')).toEqual({ placed: true, orderId: '702-1234567-1234567' }))
it('confirmation by text alone', () => expect(parseOrderConfirmation('<h1>ORDER PLACED, THANK YOU</h1>', 'https://www.amazon.ca/x')).toEqual({ placed: true, orderId: null }))
it('checkout page is not a confirmation', () => expect(parseOrderConfirmation(fx('checkout.html'), 'https://www.amazon.ca/checkout/p/p-1/spc').placed).toBe(false))
it.skipIf(!existsSync('spike-output/checkout.html'))('real checkout capture parses', () => {
  expect(parseCheckoutPage(readFileSync('spike-output/checkout.html', 'utf8'))).toMatchObject({ itemsSubtotal: 91.28, orderTotal: 103.15, paymentPresent: true, placeOrderPresent: true })
})
