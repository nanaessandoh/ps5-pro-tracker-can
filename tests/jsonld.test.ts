import { it, expect } from 'vitest'
import { parseProductJsonLd } from '../src/jsonld.ts'

const wrap = (json: string) =>
  `<html><head><script type="application/ld+json">${json}</script></head><body></body></html>`

const product = (offers: unknown, name = 'PlayStation 5 Pro Console', type: unknown = 'Product') =>
  ({ '@context': 'https://schema.org', '@type': type, name, offers })

it('parses a single Product object', () => {
  const html = wrap(JSON.stringify(product({ price: 1099.99, availability: 'https://schema.org/InStock' })))
  expect(parseProductJsonLd(html, 'PlayStation')).toEqual({ found: true, inStock: true, price: 1099.99 })
})

it('parses an array of items', () => {
  const html = wrap(JSON.stringify([{ '@type': 'BreadcrumbList' }, product({ price: 999, availability: 'https://schema.org/InStock' })]))
  expect(parseProductJsonLd(html, 'PlayStation')).toEqual({ found: true, inStock: true, price: 999 })
})

it('parses @graph containers', () => {
  const html = wrap(JSON.stringify({ '@context': 'https://schema.org', '@graph': [product({ price: 999, availability: 'https://schema.org/InStock' })] }))
  expect(parseProductJsonLd(html, 'PlayStation')).toMatchObject({ found: true, inStock: true })
})

it('accepts @type as an array', () => {
  const html = wrap(JSON.stringify(product({ price: 999, availability: 'https://schema.org/InStock' }, undefined, ['Product', 'Thing'])))
  expect(parseProductJsonLd(html, 'PlayStation')).toMatchObject({ found: true, inStock: true })
})

it.each(['http://schema.org/InStock', 'InStock', 'schema:InStock', 'https://schema.org/InStock '])(
  'treats availability %j as in stock',
  (availability) => {
    const html = wrap(JSON.stringify(product({ price: 999, availability })))
    expect(parseProductJsonLd(html, 'PlayStation').inStock).toBe(true)
  }
)

it('treats OutOfStock as not in stock', () => {
  const html = wrap(JSON.stringify(product({ price: 999, availability: 'https://schema.org/OutOfStock' })))
  expect(parseProductJsonLd(html, 'PlayStation')).toEqual({ found: true, inStock: false, price: 999 })
})

it('parses string prices with thousands separators', () => {
  const html = wrap(JSON.stringify(product({ price: '1,099.99', availability: 'https://schema.org/InStock' })))
  expect(parseProductJsonLd(html, 'PlayStation').price).toBe(1099.99)
})

it('falls back to lowPrice for AggregateOffer', () => {
  const html = wrap(JSON.stringify(product({ '@type': 'AggregateOffer', lowPrice: 1049, availability: 'https://schema.org/InStock' })))
  expect(parseProductJsonLd(html, 'PlayStation').price).toBe(1049)
})

it('picks the in-stock offer when offers is an array', () => {
  const html = wrap(JSON.stringify(product([
    { price: 1500, availability: 'https://schema.org/OutOfStock' },
    { price: 1099, availability: 'https://schema.org/InStock' },
  ])))
  expect(parseProductJsonLd(html, 'PlayStation')).toEqual({ found: true, inStock: true, price: 1099 })
})

it('returns price:null for missing or non-numeric price', () => {
  const html = wrap(JSON.stringify(product({ price: 'call', availability: 'https://schema.org/InStock' })))
  expect(parseProductJsonLd(html, 'PlayStation').price).toBeNull()
})

it('ignores products whose name does not match', () => {
  const html = wrap(JSON.stringify(product({ price: 79, availability: 'https://schema.org/InStock' }, 'DualSense Controller')))
  expect(parseProductJsonLd(html, 'PlayStation')).toEqual({ found: false, inStock: false, price: null })
})

it('returns found:false when there is no JSON-LD', () => {
  expect(parseProductJsonLd('<html><body>Just a moment...</body></html>', 'PlayStation'))
    .toEqual({ found: false, inStock: false, price: null })
})

it('uses regex fallback for malformed JSON-LD that names the product', () => {
  const html = wrap(`{"@type":"Product","name":"Sony PlayStation 5 Pro","description":"bad "quote"","offers":{"price":"1099.99","availability":"https://schema.org/InStock"}}`)
  expect(parseProductJsonLd(html, 'PlayStation')).toEqual({ found: true, inStock: true, price: 1099.99 })
})
