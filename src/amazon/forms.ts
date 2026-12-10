// Reads HTML forms the way Chrome would submit them, for the hybrid and direct buy
// modes. Regex-based on purpose: the pages are Amazon's and the shapes are known
// from the 2026-12-10 capture; a DOM parser would add a dependency for no gain.

export const AMAZON_ORIGIN = 'https://www.amazon.ca'

/** A form submission: absolute amazon.ca action, fields in document order, entities decoded. */
export interface FormRequest {
  action: string
  fields: [string, string][]
}

// The inside of a tag, with quoted values that may contain '>'.
const TAG_BODY = `(?:[^>"']|"[^"]*"|'[^']*')*`
const FORM_OPEN = new RegExp(`<form\\b${TAG_BODY}>`, 'gi')
const INPUT = new RegExp(`<input\\b${TAG_BODY}>`, 'gi')
const CONTROL = new RegExp(
  `<input\\b${TAG_BODY}>|<select\\b${TAG_BODY}>[\\s\\S]*?</select\\s*>|<textarea\\b${TAG_BODY}>[\\s\\S]*?</textarea\\s*>`,
  'gi',
)
const SELECT_OPEN = new RegExp(`^<select\\b${TAG_BODY}>`, 'i')
const OPTION = new RegExp(`<option\\b(${TAG_BODY})>([\\s\\S]*?)(?=<option\\b|</select|$)`, 'gi')
const ATTR = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    }
    return NAMED[e.toLowerCase()] ?? whole
  })
}

/** Attributes of one opening tag; names lower-cased, values decoded, null for bare attributes. */
function attrs(tag: string): Map<string, string | null> {
  const out = new Map<string, string | null>()
  const inner = tag.replace(/^<[a-z]+/i, '').replace(/\/?>$/, '')
  for (const m of inner.matchAll(ATTR)) {
    const name = m[1].toLowerCase()
    if (out.has(name)) continue
    const raw = m[2] ?? m[3] ?? m[4]
    out.set(name, raw === undefined ? null : decode(raw))
  }
  return out
}

// Absolute URL on amazon.ca, or null: cookies must never go to another host.
function onAmazon(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw, AMAZON_ORIGIN)
    return url.origin === AMAZON_ORIGIN ? url.href : null
  } catch {
    return null
  }
}

function findForm(html: string, match: (openTag: string) => boolean): { openTag: string; body: string } | null {
  for (const m of html.matchAll(FORM_OPEN)) {
    if (!match(m[0])) continue
    const start = m.index + m[0].length
    const tags = /<form\b|<\/form\s*>/gi
    tags.lastIndex = start
    let depth = 1
    let end = html.length
    for (let t = tags.exec(html); t !== null; t = tags.exec(html)) {
      depth += t[0].startsWith('</') ? -1 : 1
      if (depth === 0) {
        end = t.index
        break
      }
    }
    return { openTag: m[0], body: html.slice(start, end) }
  }
  return null
}

// Successful controls in document order (HTML form submission rules, the parts Amazon uses).
function fieldsOf(body: string, submitter?: string): [string, string][] {
  const fields: [string, string][] = []
  let submitted = false // only the one button that was "clicked" is sent
  for (const m of body.matchAll(CONTROL)) {
    const control = m[0]
    const kind = control.slice(1, 7).toLowerCase()
    if (kind.startsWith('select')) {
      const a = attrs(control.match(SELECT_OPEN)![0])
      const name = a.get('name')
      if (!name || a.has('disabled')) continue
      const options = [...control.matchAll(OPTION)].map(o => ({ a: attrs(`<option${o[1]}>`), text: o[2] }))
      const chosen = options.find(o => o.a.has('selected')) ?? options[0]
      if (chosen) fields.push([name, chosen.a.get('value') ?? decode(chosen.text.replace(/<[^>]*>/g, '')).trim()])
      continue
    }
    const open = kind.startsWith('textar') ? control.slice(0, control.indexOf('>') + 1) : control
    const a = attrs(open)
    const name = a.get('name')
    if (!name || a.has('disabled')) continue
    if (kind.startsWith('textar')) {
      fields.push([name, decode(control.slice(open.length).replace(/<\/textarea\s*>$/i, ''))])
      continue
    }
    const type = (a.get('type') ?? 'text').toLowerCase()
    const value = a.get('value')
    if (type === 'submit') {
      if (name === submitter && !submitted) {
        fields.push([name, value ?? 'Submit'])
        submitted = true
      }
    } else if (type === 'checkbox' || type === 'radio') {
      if (a.has('checked')) fields.push([name, value ?? 'on'])
    } else if (!['image', 'button', 'reset', 'file'].includes(type)) {
      fields.push([name, value ?? ''])
    }
  }
  return fields
}

/**
 * The first form whose opening tag `match` accepts, as Chrome would submit it:
 * text/hidden inputs, checked checkboxes and radios, selects (selected option, else
 * the first). Submit buttons only when named as `submitter`. Null when no form
 * matches or its action is not on amazon.ca.
 */
export function parseForm(html: string, match: (openTag: string) => boolean, submitter?: string): FormRequest | null {
  const form = findForm(html, match)
  if (form === null) return null
  const action = onAmazon(attrs(form.openTag).get('action'))
  return action === null ? null : { action, fields: fieldsOf(form.body, submitter) }
}

const QUANTITY = /^quantity$|\[quantity\]$/
const DELIVERY_ADDRESS = ['dropdown-selection', 'dropdown-selection-ubb']

/**
 * The Buy Now submission from a product page, as Chrome sends it (capture,
 * 2026-12-10): posted to the Buy Now button's formaction with the #addToCart
 * fields, `submit.buy-now`, quantity 1, and the delivery-address inputs that sit
 * outside the form (without them Amazon answers "out of stock"). Null on any
 * 1-Click sign, or without a Buy Now input.
 */
export function buyNowForm(html: string): FormRequest | null {
  if (/\sid=["']one-click-button["']/.test(html)) return null
  const form = findForm(html, tag => /\sid=["']addToCart["']/.test(tag))
  if (form === null) return null
  const button = [...form.body.matchAll(INPUT)].map(m => m[0]).find(t => attrs(t).get('name') === 'submit.buy-now')
  if (button === undefined || /1-click|one-click/i.test(button)) return null
  const action = onAmazon(attrs(button).get('formaction') ?? attrs(form.openTag).get('action'))
  if (action === null) return null

  const fields = fieldsOf(form.body, 'submit.buy-now').map(([n, v]): [string, string] => [n, QUANTITY.test(n) ? '1' : v])
  for (const name of DELIVERY_ADDRESS) {
    if (fields.some(([n]) => n === name)) continue
    const input = [...html.matchAll(INPUT)].map(m => attrs(m[0])).find(a => a.get('name') === name)
    if (input) fields.push([name, input.get('value') ?? ''])
  }
  return { action, fields }
}

/**
 * Place order on an HTTP checkout page (capture, 2026-12-10): the #spc-form fields,
 * the first enabled `placeYourOrder1` button, and `hasWorkingJavascript=1`, which
 * Chrome adds. Null without an enabled Place order button inside #spc-form.
 */
export function placeOrderForm(html: string): FormRequest | null {
  const form = parseForm(html, tag => /\sid=["']spc-form["']/.test(tag), 'placeYourOrder1')
  if (form === null || !form.fields.some(([n]) => n === 'placeYourOrder1')) return null
  return { action: form.action, fields: [...form.fields, ['hasWorkingJavascript', '1']] }
}
