import { vi, it, expect, beforeEach, afterEach, describe } from 'vitest'
import { formatMemory, startMemoryGuard } from '../src/memory.ts'

const MB = 1024 * 1024
const usage = (rssMb: number) => ({ rss: rssMb * MB, heapUsed: 40 * MB, arrayBuffers: 2 * MB })

describe('formatMemory', () => {
  it('reports rss, heap and buffers in MB', () => {
    expect(formatMemory({ rss: 312.4 * MB, heapUsed: 45.6 * MB, arrayBuffers: 2 * MB }))
      .toBe('Memory: rss 312 MB, heap 46 MB, buffers 2 MB')
  })

  it('defaults to the current process', () => {
    expect(formatMemory()).toMatch(/^Memory: rss \d+ MB, heap \d+ MB, buffers \d+ MB$/)
  })
})

describe('startMemoryGuard', () => {
  let rss: number
  let notify: ReturnType<typeof vi.fn>
  let restart: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    rss = 200
    notify = vi.fn().mockResolvedValue(undefined)
    restart = vi.fn()
  })
  afterEach(() => vi.useRealTimers())

  const start = (extra: Partial<Parameters<typeof startMemoryGuard>[0]> = {}) =>
    startMemoryGuard({ warnMb: 1500, restartMb: 3000, checkEveryMs: 60_000, read: () => usage(rss), notify, restart, ...extra })

  it('does nothing while below the warning limit', () => {
    start()
    vi.advanceTimersByTime(5 * 60_000)
    expect(notify).not.toHaveBeenCalled()
    expect(restart).not.toHaveBeenCalled()
  })

  it('warns once (priority < 5) when rss crosses the warning limit', () => {
    start()
    rss = 1600
    vi.advanceTimersByTime(60_000)
    vi.advanceTimersByTime(5 * 60_000)
    expect(notify).toHaveBeenCalledOnce()
    const n = notify.mock.calls[0][0]
    expect(n.priority).toBeLessThan(5)
    expect(n.message).toContain('rss 1600 MB')
    expect(n.message).toContain('1500 MB')
  })

  it('re-arms the warning after memory drops below 80% of the limit', () => {
    start()
    rss = 1600; vi.advanceTimersByTime(60_000)
    rss = 1300; vi.advanceTimersByTime(60_000) // above 80%: still armed off
    rss = 1600; vi.advanceTimersByTime(60_000)
    expect(notify).toHaveBeenCalledTimes(1)
    rss = 1100; vi.advanceTimersByTime(60_000)
    rss = 1600; vi.advanceTimersByTime(60_000)
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('requests one restart with a reason at the restart limit, then stops checking', () => {
    start()
    rss = 3100
    vi.advanceTimersByTime(60_000)
    vi.advanceTimersByTime(5 * 60_000)
    expect(restart).toHaveBeenCalledOnce()
    expect(restart.mock.calls[0][0]).toBe('memory limit: rss 3100 MB ≥ 3000 MB')
  })

  it('defers the restart while canRestart() is false', () => {
    let busy = true
    start({ canRestart: () => !busy })
    rss = 3100
    vi.advanceTimersByTime(3 * 60_000)
    expect(restart).not.toHaveBeenCalled()
    busy = false
    vi.advanceTimersByTime(60_000)
    expect(restart).toHaveBeenCalledOnce()
  })

  it('keeps running when the warning notification fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    notify.mockRejectedValue(new Error('offline'))
    start()
    rss = 1600; vi.advanceTimersByTime(60_000)
    await vi.runOnlyPendingTimersAsync()
    rss = 3100; vi.advanceTimersByTime(60_000)
    expect(restart).toHaveBeenCalledOnce()
  })

  it('returns a stop function', () => {
    const stop = start()
    stop()
    rss = 3100
    vi.advanceTimersByTime(5 * 60_000)
    expect(restart).not.toHaveBeenCalled()
  })
})
