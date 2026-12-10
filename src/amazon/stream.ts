// Streamed product checks: read the page only until the buy box (#addToCart form)
// has arrived. On a signed-in page it ends ~430 KB into a 2+ MB page (~0.7 s of ~1.5 s).

// Longest tail that may hold an unfinished `</form >` token, and an unfinished
// `<form … id="addToCart"` opening tag, between two calls.
const TOKEN_TAIL = 16
const OPEN_TAG_TAIL = 512

/**
 * Returns a scanner that is fed the whole text read so far, call after call. It
 * returns the index just past the `</form>` that closes `<form … id="addToCart">`
 * (nested forms counted), or -1 while that has not arrived. Each call scans only
 * text it has not finished with, and never counts a tag twice.
 */
export function createBuyBoxScanner(): (html: string) => number {
  let searchFrom = 0
  let formStart = -1
  let pos = 0
  let depth = 0

  return (html: string): number => {
    if (formStart === -1) {
      const open = /<form\b[^>]*\sid="addToCart"/g
      open.lastIndex = searchFrom
      const m = open.exec(html)
      if (m === null) {
        searchFrom = Math.max(searchFrom, html.length - OPEN_TAG_TAIL)
        return -1
      }
      formStart = m.index
      pos = formStart
    }

    const tags = /<form\b|<\/form\s*>/g
    tags.lastIndex = pos
    let lastEnd = pos
    for (let m = tags.exec(html); m !== null; m = tags.exec(html)) {
      const end = m.index + m[0].length
      const closing = m[0].startsWith('</')
      // An opening `<form` touching the end may be cut (`<formation`): finish it next
      // call. A closing tag is complete once its `>` has arrived.
      if (!closing && end >= html.length) {
        pos = m.index
        return -1
      }
      depth += closing ? -1 : 1
      lastEnd = end
      if (depth === 0) return end
    }
    pos = Math.max(lastEnd, html.length - TOKEN_TAIL)
    return -1
  }
}

/**
 * Reads a response body as UTF-8 until `stopAt` returns an index (the text is cut
 * there), the body ends, or `maxBytes` have been read. The stream is cancelled in
 * every case, so an early stop closes the connection instead of downloading the rest.
 */
export async function readUntil(
  body: ReadableStream<Uint8Array>,
  stopAt: (html: string) => number,
  maxBytes = 4_000_000,
): Promise<{ html: string; bytes: number; stoppedEarly: boolean }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let html = ''
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return { html: html + decoder.decode(), bytes, stoppedEarly: false }
      bytes += value.byteLength
      html += decoder.decode(value, { stream: true })
      const end = stopAt(html)
      if (end >= 0) return { html: html.slice(0, end), bytes, stoppedEarly: true }
      if (bytes >= maxBytes) return { html, bytes, stoppedEarly: true }
    }
  } finally {
    // Not awaited: a slow cancel must not hold up the check.
    reader.cancel().catch(() => {})
  }
}
