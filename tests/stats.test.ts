import { it, expect } from 'vitest'
import { CycleStats } from '../src/stats.ts'

const HOUR = 3600_000
const T0 = new Date('2026-11-28T12:00:00Z').getTime()

it('reports "no cycles" when nothing has been recorded', () => {
  const s = new CycleStats()
  expect(s.summary(T0)).toContain('No completed cycles in the last 24h')
})

it('counts cycles, skips and average duration', () => {
  const s = new CycleStats()
  s.recordCycle(T0, 4000)
  s.recordCycle(T0 + 60_000, 6000)
  s.recordSkip(T0 + 120_000)
  const out = s.summary(T0 + 180_000)
  expect(out).toContain('2 cycles')
  expect(out).toContain('1 skipped')
  expect(out).toContain('avg 5.0s')
})

it('summarises per-retailer ok / error / blocked counts with last error', () => {
  const s = new CycleStats()
  s.recordResult(T0, 'Best Buy CA', { kind: 'ok' })
  s.recordResult(T0, 'Best Buy CA', { kind: 'ok' })
  s.recordResult(T0, 'Walmart CA', { kind: 'error', message: 'timeout of 20000ms exceeded' })
  s.recordResult(T0, 'Walmart CA', { kind: 'blocked' })
  const out = s.summary(T0 + 1000)
  expect(out).toMatch(/Best Buy CA: 2 ok/)
  expect(out).toMatch(/Walmart CA: 0 ok, 1 error, 1 blocked/)
  expect(out).toContain('timeout of 20000ms exceeded')
})

it('reports in-stock sightings with lowest price', () => {
  const s = new CycleStats()
  s.recordResult(T0, 'Costco CA', { kind: 'inStock', price: 1149.99 })
  s.recordResult(T0, 'Costco CA', { kind: 'inStock', price: 1099.99 })
  s.recordResult(T0, 'Costco CA', { kind: 'inStock', price: null })
  const out = s.summary(T0 + 1000)
  expect(out).toMatch(/Costco CA: 3 ok · in stock 3× \(lowest \$1099\.99\)/)
})

it('lists alerts sent and failed', () => {
  const s = new CycleStats()
  s.recordAlert(T0, 'Costco CA', true)
  s.recordAlert(T0, 'Staples CA', false)
  const out = s.summary(T0 + 1000)
  expect(out).toContain('Alerts sent: 1 (Costco CA)')
  expect(out).toContain('Alerts failed: 1 (Staples CA)')
})

it('says no stock seen when nothing was in stock', () => {
  const s = new CycleStats()
  s.recordCycle(T0, 1000)
  s.recordResult(T0, 'Best Buy CA', { kind: 'ok' })
  expect(s.summary(T0 + 1000)).toContain('No stock seen')
})

it('drops events older than 24h', () => {
  const s = new CycleStats()
  s.recordCycle(T0, 1000)
  s.recordResult(T0, 'Best Buy CA', { kind: 'error', message: 'old' })
  s.recordCycle(T0 + 25 * HOUR, 1000)
  const out = s.summary(T0 + 25 * HOUR + 1000)
  expect(out).toContain('1 cycle,')
  expect(out).not.toContain('old')
})

it('keeps memory bounded by pruning on record', () => {
  const s = new CycleStats()
  for (let i = 0; i < 3 * 1440; i++) s.recordCycle(T0 + i * 60_000, 1000)
  expect(s.size()).toBeLessThanOrEqual(1441)
})
