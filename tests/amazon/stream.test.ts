import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createBuyBoxScanner, readUntil } from '../../src/amazon/stream.ts'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const SIGNED_IN = fx('product-buybox-signedin.html')
const formEnd = (html: string) => html.indexOf('</form>', html.indexOf('id="addToCart"')) + '</form>'.length

// A pull-based stream: a chunk is produced only when the reader asks for it.
function chunked(chunks: string[]) {
  const enc = new TextEncoder()
  const pulled: string[] = []
  let cancelled = false
  let i = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= chunks.length) return controller.close()
      pulled.push(chunks[i])
      controller.enqueue(enc.encode(chunks[i++]))
    },
    cancel() { cancelled = true },
  }, { highWaterMark: 0 })
  return { body, pulled, cancelled: () => cancelled }
}

describe('createBuyBoxScanner', () => {
  it('finds the end of #addToCart in the signed-in fixture', () => {
    const end = createBuyBoxScanner()(SIGNED_IN)
    expect(end).toBe(formEnd(SIGNED_IN))
    expect(SIGNED_IN.slice(0, end)).toContain('id="buy-now-button"')
    expect(SIGNED_IN.slice(0, end)).not.toContain('id="productTitle"')
  })

  it('gives the same index for every split point', () => {
    const want = formEnd(SIGNED_IN)
    for (let i = 0; i <= SIGNED_IN.length; i++) {
      const scan = createBuyBoxScanner()
      const first = scan(SIGNED_IN.slice(0, i))
      expect(first === -1 || first === want, `split at ${i}`).toBe(true)
      expect(scan(SIGNED_IN), `split at ${i}`).toBe(want)
    }
  })

  it('gives the same index when fed in many small steps', () => {
    const scan = createBuyBoxScanner()
    let end = -1
    for (let i = 7; end === -1 && i < SIGNED_IN.length + 7; i += 7) end = scan(SIGNED_IN.slice(0, i))
    expect(end).toBe(formEnd(SIGNED_IN))
  })

  it('counts a nested <form> inside #addToCart', () => {
    const html = '<form id="addToCart"><form></form><input id="buy-now-button"></form><p>after</p>'
    expect(createBuyBoxScanner()(html)).toBe(html.indexOf('<p>'))
  })

  it('ignores forms before #addToCart', () => {
    const html = '<form id="nav-search"></form><form method="post" id="addToCart" action="/x"><input></form>tail'
    expect(createBuyBoxScanner()(html)).toBe(html.indexOf('tail'))
  })

  it('returns -1 without #addToCart', () => {
    expect(createBuyBoxScanner()(fx('product-blocked.html'))).toBe(-1)
  })

  it('returns -1 while #addToCart is still open', () => {
    expect(createBuyBoxScanner()('<form id="addToCart"><input id="buy-now-button">')).toBe(-1)
  })
})

describe('readUntil', () => {
  it('stops at the marker and cancels the stream', async () => {
    const s = chunked(['<form id="addToCart">', '</form>', 'TAIL'])
    const r = await readUntil(s.body, createBuyBoxScanner())
    expect(r.html).toBe('<form id="addToCart"></form>')
    expect(r.stoppedEarly).toBe(true)
    expect(s.cancelled()).toBe(true)
    expect(s.pulled).not.toContain('TAIL')
  })

  it('reads everything when the marker never comes', async () => {
    const s = chunked(['<html>', '<body>no form</body>', '</html>'])
    const r = await readUntil(s.body, createBuyBoxScanner())
    expect(r).toEqual({ html: '<html><body>no form</body></html>', bytes: 33, stoppedEarly: false })
  })

  it('stops at maxBytes', async () => {
    const s = chunked(['0123456789', '0123456789', '0123456789', 'TAIL'])
    const r = await readUntil(s.body, () => -1, 25)
    expect(r.stoppedEarly).toBe(true)
    expect(r.bytes).toBe(30)
    expect(s.cancelled()).toBe(true)
    expect(s.pulled).not.toContain('TAIL')
  })

  it('decodes a character split across chunks', async () => {
    const bytes = new TextEncoder().encode('é<form id="addToCart"></form>')
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(bytes.slice(0, 1)); c.enqueue(bytes.slice(1)); c.close() },
    })
    expect((await readUntil(body, createBuyBoxScanner())).html).toBe('é<form id="addToCart"></form>')
  })
})
