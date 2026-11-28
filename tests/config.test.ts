import { it, expect } from 'vitest'
import { parsePollInterval } from '../src/config.ts'

it('defaults to 60000 when unset or empty', () => {
  expect(parsePollInterval(undefined)).toBe(60000)
  expect(parsePollInterval('')).toBe(60000)
})

it('parses a valid value', () => {
  expect(parsePollInterval('90000')).toBe(90000)
})

it.each(['abc', '0', '-5', '1.5x', 'NaN'])('throws on invalid value %j (NaN would make setInterval fire every 1ms)', (v) => {
  expect(() => parsePollInterval(v)).toThrow('POLL_INTERVAL_MS')
})

it('rejects intervals under 10s to avoid hammering retailers', () => {
  expect(() => parsePollInterval('500')).toThrow('POLL_INTERVAL_MS')
})
