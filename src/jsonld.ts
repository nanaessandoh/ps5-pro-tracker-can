// Shared schema.org Product JSON-LD parser for retailer pages.
// Handles single objects, arrays, @graph containers, @type arrays,
// availability URL variants, string prices, and AggregateOffer lowPrice.

export interface ProductParse {
  /** false when no matching Product was found (e.g. bot-challenge page). */
  found: boolean
  inStock: boolean
  price: number | null
}

const NOT_FOUND: ProductParse = { found: false, inStock: false, price: null }

const SCRIPT_RE = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi

function isInStock(availability: unknown): boolean {
  if (typeof availability !== 'string') return false
  // Matches https://schema.org/InStock, http://schema.org/InStock, schema:InStock, InStock
  return /(^|[/:])InStock$/.test(availability.trim())
}

function parsePrice(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/[,$\s]/g, '')
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null
  return parseFloat(cleaned)
}

function isProduct(node: any): boolean {
  const type = node?.['@type']
  return Array.isArray(type) ? type.includes('Product') : type === 'Product'
}

function flatten(parsed: unknown): any[] {
  const out: any[] = []
  const visit = (node: any) => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (node && typeof node === 'object') {
      out.push(node)
      if (Array.isArray(node['@graph'])) node['@graph'].forEach(visit)
    }
  }
  visit(parsed)
  return out
}

function fromProduct(node: any): ProductParse | null {
  const offers = Array.isArray(node.offers) ? node.offers : node.offers ? [node.offers] : []
  if (offers.length === 0) return null
  // Prefer an in-stock offer when there are several.
  const offer = offers.find((o: any) => isInStock(o?.availability)) ?? offers[0]
  return {
    found: true,
    inStock: isInStock(offer?.availability),
    price: parsePrice(offer?.price) ?? parsePrice(offer?.lowPrice),
  }
}

function regexFallback(block: string, nameIncludes: string): ProductParse | null {
  if (!block.includes(nameIncludes)) return null
  const avail = block.match(/"availability"\s*:\s*"([^"]+)"/)
  if (!avail) return null
  const price = block.match(/"price"\s*:\s*"?([\d,]+(?:\.\d+)?)"?/)
  return { found: true, inStock: isInStock(avail[1]), price: price ? parsePrice(price[1]) : null }
}

export function parseProductJsonLd(html: string, nameIncludes: string): ProductParse {
  for (const match of html.matchAll(SCRIPT_RE)) {
    const block = match[1]
    let parsed: unknown
    try {
      parsed = JSON.parse(block)
    } catch {
      const fb = regexFallback(block, nameIncludes)
      if (fb) return fb
      continue
    }
    for (const node of flatten(parsed)) {
      if (!isProduct(node)) continue
      if (typeof node.name !== 'string' || !node.name.includes(nameIncludes)) continue
      const result = fromProduct(node)
      if (result) return result
    }
  }
  return NOT_FOUND
}
