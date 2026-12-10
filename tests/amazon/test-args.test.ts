import { describe, it, expect } from 'vitest'
import { parseTestArgs } from '../../src/amazon/test-args.ts'

const USAGE = /^Usage: npm run amazon:test-buy -- --asin <ASIN> --mode <browser\|hybrid\|direct> --max-price <N> \[--live\]/
const VALID = ['--asin', 'B0GJGZ278G', '--mode', 'hybrid', '--max-price', '35']

describe('parseTestArgs', () => {
  it('reads the three required flags; dry run by default', () =>
    expect(parseTestArgs(VALID)).toEqual({ asin: 'B0GJGZ278G', mode: 'hybrid', maxPrice: 35, live: false }))

  it('--live in any position, and a decimal price', () =>
    expect(parseTestArgs(['--live', '--max-price', '35.5', '--mode', 'direct', '--asin', 'B0GJGZ278G'])).toEqual({
      asin: 'B0GJGZ278G',
      mode: 'direct',
      maxPrice: 35.5,
      live: true,
    }))

  it.each(['--asin', '--mode', '--max-price'])('missing %s -> usage error', (flag) => {
    const i = VALID.indexOf(flag)
    const args = [...VALID.slice(0, i), ...VALID.slice(i + 2)]
    expect(() => parseTestArgs(args)).toThrow(USAGE)
  })

  it.each(['B0GJGZ278', 'B0GJGZ278GX', 'b0gjgz278g', 'B0GJGZ-78G'])('bad ASIN %s -> usage error', (asin) =>
    expect(() => parseTestArgs(['--asin', asin, '--mode', 'hybrid', '--max-price', '35'])).toThrow(USAGE))

  it.each(['fast', 'Hybrid', ''])('bad mode "%s" -> usage error', (mode) =>
    expect(() => parseTestArgs(['--asin', 'B0GJGZ278G', '--mode', mode, '--max-price', '35'])).toThrow(USAGE))

  it.each(['0', '-5', 'abc', 'Infinity', '35$'])('bad --max-price %s -> usage error', (price) =>
    expect(() => parseTestArgs(['--asin', 'B0GJGZ278G', '--mode', 'hybrid', '--max-price', price])).toThrow(USAGE))

  it('unknown flag -> usage error naming it', () =>
    expect(() => parseTestArgs([...VALID, '--fast'])).toThrow(/--fast/))

  it('flag without a value -> usage error', () =>
    expect(() => parseTestArgs(['--mode', 'hybrid', '--max-price', '35', '--asin'])).toThrow(USAGE))

  it('a flag given twice -> usage error', () =>
    expect(() => parseTestArgs([...VALID, '--asin', 'B0FTMY4YZ2'])).toThrow(USAGE))
})
