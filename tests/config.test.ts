import { it, expect, describe } from 'vitest'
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

describe('parseMemoryLimits', () => {
  it('defaults to warn 1500 MB and restart 3000 MB', async () => {
    const { parseMemoryLimits } = await import('../src/config.ts')
    expect(parseMemoryLimits({})).toEqual({ warnMb: 1500, restartMb: 3000 })
    expect(parseMemoryLimits({ MEMORY_WARN_MB: ' ', MEMORY_RESTART_MB: '' })).toEqual({ warnMb: 1500, restartMb: 3000 })
  })

  it('reads MEMORY_WARN_MB and MEMORY_RESTART_MB', async () => {
    const { parseMemoryLimits } = await import('../src/config.ts')
    expect(parseMemoryLimits({ MEMORY_WARN_MB: '800', MEMORY_RESTART_MB: '2000' })).toEqual({ warnMb: 800, restartMb: 2000 })
  })

  it('rejects non-numbers, values under 100 and restart ≤ warn', async () => {
    const { parseMemoryLimits } = await import('../src/config.ts')
    expect(() => parseMemoryLimits({ MEMORY_WARN_MB: 'lots' })).toThrow('MEMORY_WARN_MB')
    expect(() => parseMemoryLimits({ MEMORY_RESTART_MB: '50' })).toThrow('MEMORY_RESTART_MB')
    expect(() => parseMemoryLimits({ MEMORY_WARN_MB: '2000', MEMORY_RESTART_MB: '2000' })).toThrow('MEMORY_RESTART_MB')
  })
})
