import { describe, it, expect } from 'vitest'
import { errorSummary } from '../../src/amazon/errors.ts'

const PLAYWRIGHT_TIMEOUT =
  'apiRequestContext.get: Timeout 8000ms exceeded.\n' +
  'Call log:\n' +
  '\u001b[2m  - → GET www.amazon.ca/dp/B0FTMY4YZ2\u001b[22m\n' +
  '\u001b[2m  - cookie: session-token=SECRET; at-acbca=Atza|SECRET\u001b[22m\n'

describe('errorSummary', () => {
  it('keeps only the first line of an Error message (drops Playwright call log and cookies)', () => {
    const s = errorSummary(new Error(PLAYWRIGHT_TIMEOUT))
    expect(s).toBe('apiRequestContext.get: Timeout 8000ms exceeded.')
    expect(s).not.toContain('SECRET')
  })

  it('handles non-Error values and strips ANSI codes', () => {
    expect(errorSummary('\u001b[2mboom\u001b[22m\nmore')).toBe('boom')
    expect(errorSummary(42)).toBe('42')
  })

  it('falls back when the first line is empty', () => {
    expect(errorSummary(new Error('\nCall log: cookie: x'))).toBe('unknown error')
  })
})
