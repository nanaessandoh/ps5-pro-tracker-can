import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileLock } from '../../src/amazon/lock.ts'

describe('fileLock', () => {
  let dir: string
  let path: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'amazon-lock-'))
    path = join(dir, 'lock')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('absent -> null', () => expect(fileLock(path).read()).toBeNull())

  it('pending then placed round-trips', () => {
    const lock = fileLock(path)
    lock.writePending('B0DGYL8TDZ')
    expect(lock.read()).toMatchObject({ state: 'pending', asin: 'B0DGYL8TDZ', orderId: null })
    lock.markPlaced('702-1-1')
    expect(lock.read()).toMatchObject({ state: 'placed', asin: 'B0DGYL8TDZ', orderId: '702-1-1' })
  })

  it('markPlaced accepts null order id', () => {
    const lock = fileLock(path)
    lock.writePending('B0DGYL8TDZ')
    lock.markPlaced(null)
    expect(lock.read()).toMatchObject({ state: 'placed', orderId: null })
  })

  it('corrupt file reads as locked', () => {
    writeFileSync(path, 'not json')
    expect(fileLock(path).read()).toEqual({ state: 'pending', at: 'unknown', asin: 'unknown', orderId: null })
  })

  it('valid JSON of wrong shape reads as locked', () => {
    writeFileSync(path, '{"foo":1}')
    expect(fileLock(path).read()).toMatchObject({ state: 'pending', asin: 'unknown' })
  })
})
