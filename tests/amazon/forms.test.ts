import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { buyNowForm, parseForm, placeOrderForm } from '../../src/amazon/forms.ts'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const SIGNED_IN = fx('product-buybox-signedin.html')
const cutAtForm = (html: string) => html.slice(0, html.indexOf('</form>', html.indexOf('id="addToCart"')) + '</form>'.length)

describe('buyNowForm', () => {
  it('posts to the Buy Now button formaction with the fields Chrome sends', () => {
    const f = buyNowForm(SIGNED_IN)!
    expect(f.action).toBe('https://www.amazon.ca/checkout/entry/buynow?asin=B0GJGZ278G')
    expect(f.fields).toEqual([
      ['anti-csrftoken-a2z', 'TOKEN1'],
      ['items[0.base][customerVisiblePrice][amount]', '29.27'],
      ['items[0.base][customerVisiblePrice][currencyCode]', 'CAD'],
      ['items[0.base][customerVisiblePrice][displayString]', '$29.27'],
      ['items[0.base][asin]', 'B0GJGZ278G'],
      ['clientName', 'OffersX_OfferDisplay_DetailPage'],
      ['items[0.base][offerListingId]', 'OFFER%2Fabc&def'],
      ['pageLoadTimestampUTC', '2026-12-10T14:52:22.366443574Z'],
      ['offerListingID', 'OFFER%2Fabc&def'],
      ['session-id', 'SESSION'],
      ['ASIN', 'B0GJGZ278G'],
      ['isMerchantExclusive', '0'],
      ['merchantID', 'A3DWYIK6Y9EEQB'],
      ['isAddon', '0'],
      ['nodeID', ''],
      ['viewID', 'glance'],
      ['rsid', '000-0000000-0000000'],
      ['quantity', '1'],
      ['items[0.base][quantity]', '1'],
      ['submit.buy-now', 'Submit'],
      ['pipelineType', 'Chewbacca'],
      ['referrer', 'detail'],
      ['isBuyNow', '1'],
      ['isEligibilityLogicDisabled', '1'],
      ['ref_', 'dp_start-bbf_1_glance_chw'],
      ['dropdown-selection', 'addr0001'],
      ['dropdown-selection-ubb', 'addr0001'],
    ])
  })

  it('gives the same result on the page cut at the end of #addToCart', () => {
    expect(buyNowForm(cutAtForm(SIGNED_IN))).toEqual(buyNowForm(SIGNED_IN))
  })

  it('forces quantity 1 even when another quantity is selected', () => {
    const html = SIGNED_IN
      .replace('<option value="1" selected>', '<option value="1">')
      .replace('<option value="3">', '<option value="3" selected>')
      .replace('name="items[0.base][quantity]" value="1"', 'name="items[0.base][quantity]" value="3"')
    const fields = new Map(buyNowForm(html)!.fields)
    expect(fields.get('quantity')).toBe('1')
    expect(fields.get('items[0.base][quantity]')).toBe('1')
  })

  it('returns null when the page has a 1-Click button', () => {
    expect(buyNowForm(SIGNED_IN.replace('</form>', '<input id="one-click-button" type="submit"></form>'))).toBeNull()
    expect(buyNowForm(fx('product-oneclick.html'))).toBeNull()
  })

  it('returns null when the Buy Now button says 1-Click', () => {
    expect(buyNowForm(SIGNED_IN.replace('title="Buy Now"', 'title="Buy Now with 1-Click"'))).toBeNull()
  })

  it('returns null without a submit.buy-now input', () => {
    expect(buyNowForm(SIGNED_IN.replace('name="submit.buy-now"', 'name="submit.other"'))).toBeNull()
  })

  it('returns null without an #addToCart form', () => {
    expect(buyNowForm(fx('product-blocked.html'))).toBeNull()
  })

  it('returns null when the Buy Now formaction leaves amazon.ca', () => {
    expect(buyNowForm(SIGNED_IN.replace('formaction="/checkout/entry/buynow', 'formaction="https://evil.example/checkout/entry/buynow'))).toBeNull()
  })

  it('falls back to the form action without a formaction', () => {
    const f = buyNowForm(SIGNED_IN.replace(' formaction="/checkout/entry/buynow?asin=B0GJGZ278G"', ''))!
    expect(f.action).toBe('https://www.amazon.ca/gp/product/handle-buy-box/ref=dp_start-bbf_1_glance')
  })
})

describe('parseForm', () => {
  const form = (body: string) => `<form id="f" action="/a?x=1&amp;y=2">${body}</form>`
  const byId = (tag: string) => /\sid="f"/.test(tag)

  it('decodes the action and resolves it on amazon.ca', () =>
    expect(parseForm(form(''), byId)!.action).toBe('https://www.amazon.ca/a?x=1&y=2'))

  it('includes checked checkboxes only, and skips disabled and nameless inputs', () => {
    const f = parseForm(form(
      '<input type="checkbox" name="a" value="1"><input type="checkbox" name="b" value="2" checked>' +
      '<input type="hidden" name="c" value="3" disabled><input type="hidden" value="4"><input name="d" value="&quot;q&quot;">',
    ), byId)!
    expect(f.fields).toEqual([['b', '2'], ['d', '"q"']])
  })

  it('leaves out submit buttons unless named as the submitter', () => {
    const body = '<input type="submit" name="s1" value="One"><input type="submit" name="s2">'
    expect(parseForm(form(body), byId)!.fields).toEqual([])
    expect(parseForm(form(body), byId, 's2')!.fields).toEqual([['s2', 'Submit']])
  })

  it('reads the selected option of a select, else the first', () => {
    const f = parseForm(form(
      '<select name="x"><option value="a">A</option><option value="b" selected>B</option></select>' +
      '<select name="y"><option value="c">C</option><option value="d">D</option></select>',
    ), byId)!
    expect(f.fields).toEqual([['x', 'b'], ['y', 'c']])
  })

  it('returns null when no form matches', () => expect(parseForm(form(''), () => false)).toBeNull())

  it.each(['https://evil.example/x', '//evil.example/x', 'https://www.amazon.ca.evil.example/x', 'javascript:alert(1)'])(
    'returns null when the action %s is not on amazon.ca', (action) =>
      expect(parseForm(`<form id="f" action="${action}"><input name="a" value="1"></form>`, byId)).toBeNull())

  it('reads values with > inside quotes', () =>
    expect(parseForm(form('<input name="a" value="x>y"><input name="b" value=\'z\'>'), byId)!.fields).toEqual([['a', 'x>y'], ['b', 'z']]))
})

describe('placeOrderForm', () => {
  const HTTP = fx('checkout-http.html')
  const ENABLED = '<input id="placeOrder" name="placeYourOrder1" title="Place your order" data-client-component'

  it('posts #spc-form with the first enabled Place order button and hasWorkingJavascript', () => {
    expect(placeOrderForm(HTTP)).toEqual({
      action:
        'https://www.amazon.ca/checkout/p/p-000-0000000-0000000/spc/place-order?pipelineType=Chewbacca&isBuyNow=1&referrer=spc&ref_=chk_spc_chw_placeOrder',
      fields: [
        ['anti-csrftoken-a2z', 'TOKEN2'],
        ['subtotalLineType', 'ITEMS_TAX_EXCLUSIVE'],
        ['placeYourOrder1', 'Place your order'],
        ['hasWorkingJavascript', '1'],
      ],
    })
  })

  it('sends one Place order field when two buttons are enabled', () => {
    const two = HTTP.replace('disabled="disabled" ', '')
    expect(placeOrderForm(two)!.fields.filter(([n]) => n === 'placeYourOrder1')).toHaveLength(1)
  })

  it('returns null without an enabled Place order button', () => {
    expect(placeOrderForm(fx('checkout-no-placeorder.html'))).toBeNull()
    expect(placeOrderForm(HTTP.replace(ENABLED, ENABLED.replace('<input ', '<input disabled ')))).toBeNull()
  })

  it('returns null when the button is outside #spc-form', () => {
    const outside = HTTP.replace('<span id="submitOrderButtonId"', '</form><form id="other"><span id="submitOrderButtonId"')
    expect(placeOrderForm(outside)).toBeNull()
  })

  it('returns null without #spc-form', () => expect(placeOrderForm(HTTP.replace('id="spc-form"', 'id="x"'))).toBeNull())
})
