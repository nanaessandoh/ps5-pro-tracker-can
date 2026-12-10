import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { startTicker } from '../../src/amazon/ticker.ts'

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

// A tick that takes `ms` and records when it started and how many ran at once.
function recorder(ms: number | (() => number)) {
  const starts: number[] = []
  let running = 0
  let maxRunning = 0
  const tick = vi.fn(async () => {
    starts.push(Date.now())
    running++
    maxRunning = Math.max(maxRunning, running)
    try {
      const d = typeof ms === 'function' ? ms() : ms
      if (d > 0) await sleep(d)
    } finally {
      running--
    }
  })
  return { tick, starts, maxRunning: () => maxRunning }
}

describe('startTicker', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('one in flight, 100 ms delay, 30 ms ticks → starts at 0, 100, 200', async () => {
    const r = recorder(30)
    const t = startTicker({ tick: r.tick, maxInFlight: 1, delayMs: () => 100 })
    await vi.advanceTimersByTimeAsync(250)
    t.stop()
    expect(r.starts).toEqual([0, 100, 200])
  })

  it('one in flight, tick longer than delay → next starts as soon as it ends', async () => {
    const r = recorder(250)
    const t = startTicker({ tick: r.tick, maxInFlight: 1, delayMs: () => 100 })
    await vi.advanceTimersByTimeAsync(600)
    t.stop()
    expect(r.starts).toEqual([0, 250, 500])
    expect(r.maxRunning()).toBe(1)
  })

  it('two in flight, 300 ms delay, 600 ms ticks → starts at 0, 300, 600, 900, never more than 2 running', async () => {
    const r = recorder(600)
    const t = startTicker({ tick: r.tick, maxInFlight: 2, delayMs: () => 300 })
    await vi.advanceTimersByTimeAsync(1000)
    t.stop()
    expect(r.starts).toEqual([0, 300, 600, 900])
    expect(r.maxRunning()).toBe(2)
  })

  it('delay changes take effect on the next start', async () => {
    let delay = 100
    const r = recorder(() => { delay = 1000; return 10 })
    const t = startTicker({ tick: r.tick, maxInFlight: 1, delayMs: () => delay })
    await vi.advanceTimersByTimeAsync(1500)
    t.stop()
    expect(r.starts).toEqual([0, 1000])
  })

  it('a longer delay set while a start is already scheduled still applies', async () => {
    let delay = 300
    const r = recorder(10)
    const t = startTicker({ tick: r.tick, maxInFlight: 2, delayMs: () => delay })
    await vi.advanceTimersByTimeAsync(100)
    delay = 5000 // e.g. backoff began
    await vi.advanceTimersByTimeAsync(1000)
    t.stop()
    expect(r.starts).toEqual([0])
  })

  it('0 ms delay with instant ticks → starts at least 50 ms apart', async () => {
    const r = recorder(0)
    const t = startTicker({ tick: r.tick, maxInFlight: 1, delayMs: () => 0 })
    await vi.advanceTimersByTimeAsync(160)
    t.stop()
    expect(r.starts).toEqual([0, 50, 100, 150])
  })

  it('a rejected tick does not stop the ticker', async () => {
    let n = 0
    const tick = vi.fn(async () => { if (n++ === 0) throw new Error('boom') })
    const t = startTicker({ tick, maxInFlight: 1, delayMs: () => 100 })
    await vi.advanceTimersByTimeAsync(250)
    t.stop()
    expect(tick).toHaveBeenCalledTimes(3)
    expect(console.error).toHaveBeenCalled()
  })

  it('stop() prevents further starts', async () => {
    const r = recorder(30)
    const t = startTicker({ tick: r.tick, maxInFlight: 1, delayMs: () => 100 })
    await vi.advanceTimersByTimeAsync(10)
    t.stop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.starts).toEqual([0])
  })
})
