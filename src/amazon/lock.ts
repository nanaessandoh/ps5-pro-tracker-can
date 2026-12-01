import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type LockState = { state: 'pending' | 'placed'; at: string; asin: string; orderId: string | null }

export interface Lock {
  read(): LockState | null
  writePending(asin: string): void
  markPlaced(orderId: string | null): void
}

export const DEFAULT_LOCK_PATH: string = join(homedir(), '.ps5-amazon-purchased')

const UNKNOWN_LOCKED: LockState = { state: 'pending', at: 'unknown', asin: 'unknown', orderId: null }

export function fileLock(path: string): Lock {
  const read = (): LockState | null => {
    let raw: string
    try {
      raw = readFileSync(path, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      return { ...UNKNOWN_LOCKED }
    }
    try {
      const v = JSON.parse(raw)
      if (
        v && typeof v === 'object' &&
        (v.state === 'pending' || v.state === 'placed') &&
        typeof v.at === 'string' && typeof v.asin === 'string' &&
        (v.orderId === null || typeof v.orderId === 'string')
      ) {
        return { state: v.state, at: v.at, asin: v.asin, orderId: v.orderId }
      }
    } catch {
      // fall through: unreadable lock counts as locked
    }
    return { ...UNKNOWN_LOCKED }
  }

  return {
    read,
    // Synchronous so the lock is on disk before the order click.
    writePending(asin) {
      const s: LockState = { state: 'pending', at: new Date().toISOString(), asin, orderId: null }
      writeFileSync(path, JSON.stringify(s))
    },
    markPlaced(orderId) {
      const prev = read()
      const s: LockState = {
        state: 'placed',
        at: new Date().toISOString(),
        asin: prev?.asin ?? 'unknown',
        orderId,
      }
      writeFileSync(path, JSON.stringify(s))
    },
  }
}
