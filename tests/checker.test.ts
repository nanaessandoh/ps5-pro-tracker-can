import { vi, it, expect, beforeEach } from 'vitest'

vi.mock('../src/notify.ts')

import type { RetailerChecker, StockResult } from '../src/types.ts'

function makeChecker(name: string, result: StockResult): RetailerChecker {
  return { name, url: result.url, check: vi.fn().mockResolvedValue(result) }
}

function makeResult(overrides: Partial<StockResult> = {}): StockResult {
  return { retailer: 'Test Retailer', inStock: true, price: 999, url: 'https://example.com', ...overrides }
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

it('calls sendAlert on first in-stock result at price ≤ 1200', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { StockOrchestrator } = await import('../src/checker.ts')
  const result = makeResult({ inStock: true, price: 999 })
  const checker = makeChecker('Best Buy CA', result)
  const orch = new StockOrchestrator([checker], 1200)
  await orch.runCycle()
  expect(vi.mocked(sendAlert)).toHaveBeenCalledOnce()
  expect(vi.mocked(sendAlert)).toHaveBeenCalledWith(result)
})

it('does NOT call sendAlert when retailer stays in-stock on second cycle', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { StockOrchestrator } = await import('../src/checker.ts')
  const result = makeResult({ inStock: true, price: 999 })
  const checker = makeChecker('Best Buy CA', result)
  const orch = new StockOrchestrator([checker], 1200)
  await orch.runCycle()
  await orch.runCycle()
  expect(vi.mocked(sendAlert)).toHaveBeenCalledOnce()
})

it('calls sendAlert again after retailer goes out-of-stock then back in-stock', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { StockOrchestrator } = await import('../src/checker.ts')
  const inStockResult = makeResult({ inStock: true, price: 999 })
  const outResult = makeResult({ inStock: false, price: null })
  const checker: RetailerChecker = {
    name: 'Best Buy CA', url: inStockResult.url,
    check: vi.fn()
      .mockResolvedValueOnce(inStockResult)
      .mockResolvedValueOnce(outResult)
      .mockResolvedValueOnce(inStockResult),
  }
  const orch = new StockOrchestrator([checker], 1200)
  await orch.runCycle() // first in-stock → alert
  await orch.runCycle() // out-of-stock
  await orch.runCycle() // back in-stock → alert again
  expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(2)
})

it('does NOT call sendAlert when price is null', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { StockOrchestrator } = await import('../src/checker.ts')
  const result = makeResult({ inStock: true, price: null })
  const checker = makeChecker('Best Buy CA', result)
  const orch = new StockOrchestrator([checker], 1200)
  await orch.runCycle()
  expect(vi.mocked(sendAlert)).not.toHaveBeenCalled()
})

it('does NOT call sendAlert when price exceeds limit', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { StockOrchestrator } = await import('../src/checker.ts')
  const result = makeResult({ inStock: true, price: 1201 })
  const checker = makeChecker('Best Buy CA', result)
  const orch = new StockOrchestrator([checker], 1200)
  await orch.runCycle()
  expect(vi.mocked(sendAlert)).not.toHaveBeenCalled()
})

it('calls sendAlert when price is exactly the limit (boundary)', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { StockOrchestrator } = await import('../src/checker.ts')
  const result = makeResult({ inStock: true, price: 1200 })
  const checker = makeChecker('Best Buy CA', result)
  const orch = new StockOrchestrator([checker], 1200)
  await orch.runCycle()
  expect(vi.mocked(sendAlert)).toHaveBeenCalledOnce()
})

it('continues processing other checkers when one checker throws', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { StockOrchestrator } = await import('../src/checker.ts')
  const failingChecker: RetailerChecker = {
    name: 'Failing', url: 'https://fail.ca',
    check: vi.fn().mockRejectedValue(new Error('network timeout')),
  }
  const goodResult = makeResult({ retailer: 'Walmart CA', inStock: true, price: 850 })
  const goodChecker = makeChecker('Walmart CA', goodResult)
  const orch = new StockOrchestrator([failingChecker, goodChecker], 1200)
  await orch.runCycle()
  expect(vi.mocked(sendAlert)).toHaveBeenCalledOnce()
})

it('logs a warning when a checker throws', async () => {
  const { StockOrchestrator } = await import('../src/checker.ts')
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = new Error('network timeout')
  const failingChecker: RetailerChecker = {
    name: 'Failing', url: 'https://fail.ca',
    check: vi.fn().mockRejectedValue(error),
  }
  const orch = new StockOrchestrator([failingChecker], 1200)
  await orch.runCycle()
  expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failing'), expect.stringContaining('network timeout'))
  warnSpy.mockRestore()
})

it('skips a cycle when the previous one is still running', async () => {
  const { StockOrchestrator } = await import('../src/checker.ts')
  let release!: (r: StockResult) => void
  const checker: RetailerChecker = {
    name: 'Slow', url: 'https://slow.ca',
    check: vi.fn().mockImplementation(() => new Promise<StockResult>(r => { release = r })),
  }
  const orch = new StockOrchestrator([checker], 1200)
  const first = orch.runCycle()
  const second = orch.runCycle()
  release(makeResult({ inStock: false, price: null }))
  await Promise.all([first, second])
  expect(checker.check).toHaveBeenCalledOnce()

  // Guard releases after completion
  const third = orch.runCycle()
  release(makeResult({ inStock: false, price: null }))
  await third
  expect(checker.check).toHaveBeenCalledTimes(2)
})

it('returns false for a skipped cycle and true for a completed one', async () => {
  const { StockOrchestrator } = await import('../src/checker.ts')
  let release!: (r: StockResult) => void
  const checker: RetailerChecker = {
    name: 'Slow', url: 'https://slow.ca',
    check: vi.fn().mockImplementation(() => new Promise<StockResult>(r => { release = r })),
  }
  const orch = new StockOrchestrator([checker], 1200)
  const first = orch.runCycle()
  const second = orch.runCycle()
  release(makeResult({ inStock: false, price: null }))
  expect(await first).toBe(true)
  expect(await second).toBe(false)
})

it('a failed sendAlert does not stop alerts for other retailers', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { StockOrchestrator } = await import('../src/checker.ts')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(sendAlert).mockRejectedValueOnce(new Error('ntfy 502')).mockResolvedValue(undefined)
  const a = makeChecker('A', makeResult({ retailer: 'A' }))
  const b = makeChecker('B', makeResult({ retailer: 'B' }))
  const orch = new StockOrchestrator([a, b], 1200)
  await expect(orch.runCycle()).resolves.toBe(true)
  expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(2)
  expect(vi.mocked(sendAlert).mock.calls[1][0]).toMatchObject({ retailer: 'B' })
})

it('retries the alert next cycle when sendAlert failed', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { StockOrchestrator } = await import('../src/checker.ts')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(sendAlert).mockRejectedValueOnce(new Error('ntfy 502')).mockResolvedValue(undefined)
  const a = makeChecker('A', makeResult({ retailer: 'A' }))
  const orch = new StockOrchestrator([a], 1200)
  await orch.runCycle()
  await orch.runCycle()
  await orch.runCycle()
  expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(2) // fail, success, then latched
})

it('logs non-Error rejection reasons without crashing', async () => {
  const { StockOrchestrator } = await import('../src/checker.ts')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const checker: RetailerChecker = { name: 'Weird', url: 'x', check: vi.fn().mockRejectedValue('boom') }
  const orch = new StockOrchestrator([checker], 1200)
  await expect(orch.runCycle()).resolves.toBe(true)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Weird'), 'boom')
  warn.mockRestore()
})

function makeStatsSpy() {
  return { recordCycle: vi.fn(), recordSkip: vi.fn(), recordResult: vi.fn(), recordAlert: vi.fn() }
}

it('records every outcome kind into stats', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  vi.mocked(sendAlert).mockResolvedValue(undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { StockOrchestrator } = await import('../src/checker.ts')
  const stats = makeStatsSpy()
  const orch = new StockOrchestrator([
    makeChecker('OK', makeResult({ inStock: false, price: null })),
    makeChecker('Blocked', makeResult({ inStock: false, price: null, blocked: true })),
    makeChecker('Stock', makeResult({ inStock: true, price: 999 })),
    { name: 'Err', url: 'x', check: vi.fn().mockRejectedValue(new Error('timeout')) },
  ], 1200, stats as any)
  await orch.runCycle()
  const outcomes = Object.fromEntries(stats.recordResult.mock.calls.map(([, name, o]) => [name, o]))
  expect(outcomes).toEqual({
    OK: { kind: 'ok' },
    Blocked: { kind: 'blocked' },
    Stock: { kind: 'inStock', price: 999 },
    Err: { kind: 'error', message: 'timeout' },
  })
  expect(stats.recordAlert).toHaveBeenCalledWith(expect.any(Number), 'Stock', true)
  expect(stats.recordCycle).toHaveBeenCalledOnce()
  expect(stats.recordCycle.mock.calls[0][1]).toEqual(expect.any(Number))
})

it('records failed alerts and skipped cycles into stats', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(sendAlert).mockRejectedValue(new Error('ntfy down'))
  const { StockOrchestrator } = await import('../src/checker.ts')
  const stats = makeStatsSpy()
  let release!: (r: StockResult) => void
  const slow: RetailerChecker = {
    name: 'Slow', url: 'x',
    check: vi.fn().mockImplementation(() => new Promise<StockResult>(r => { release = r })),
  }
  const orch = new StockOrchestrator([slow], 1200, stats as any)
  const first = orch.runCycle()
  await orch.runCycle()
  release(makeResult({ inStock: true, price: 999 }))
  await first
  expect(stats.recordSkip).toHaveBeenCalledOnce()
  expect(stats.recordAlert).toHaveBeenCalledWith(expect.any(Number), 'Slow', false)
})

it('records only the first line of an error (no Playwright call log or ANSI codes)', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { StockOrchestrator } = await import('../src/checker.ts')
  const stats = makeStatsSpy()
  const err = new Error(
    'page.goto: net::ERR_NETWORK_IO_SUSPENDED at www.costco.ca/p/-/4201007359\n' +
    'Call log:\n\u001b[2m - navigating to "www.costco.ca/p/-/4201007359"\u001b[22m\n',
  )
  const orch = new StockOrchestrator([{ name: 'Costco', url: 'x', check: vi.fn().mockRejectedValue(err) }], 1200, stats as any)
  await orch.runCycle()
  expect(stats.recordResult.mock.calls[0][2]).toEqual({
    kind: 'error',
    message: 'page.goto: net::ERR_NETWORK_IO_SUSPENDED at www.costco.ca/p/-/4201007359',
  })
})
