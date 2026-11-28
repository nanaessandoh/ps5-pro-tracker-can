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
