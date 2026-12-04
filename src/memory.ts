import type { Notification } from './notify.ts'

// Process memory reporting and a guard that warns, then asks for a planned
// restart, before the OS or V8 kills the process. Playwright retains memory
// outside the V8 heap (e.g. response bodies), so the guard watches RSS.

export interface MemoryUsageLike {
  rss: number
  heapUsed: number
  arrayBuffers: number
}

const MB = 1024 * 1024
const toMb = (bytes: number) => Math.round(bytes / MB)

export function formatMemory(u: MemoryUsageLike = process.memoryUsage()): string {
  return `Memory: rss ${toMb(u.rss)} MB, heap ${toMb(u.heapUsed)} MB, buffers ${toMb(u.arrayBuffers)} MB`
}

export interface MemoryGuardOptions {
  warnMb: number
  restartMb: number
  checkEveryMs: number
  notify: (n: Notification) => Promise<void>
  /** Planned shutdown; a supervisor (launchd KeepAlive) starts the process again. */
  restart: (reason: string) => void
  /** Return false to defer the restart (e.g. while a purchase is in progress). */
  canRestart?: () => boolean
  read?: () => MemoryUsageLike
  /** Prefix for the warning title, e.g. "PS5 Tracker". */
  label?: string
}

// After a warning, re-arm only once RSS falls well below the limit, so a
// value hovering at the limit does not send a stream of warnings.
const REARM_RATIO = 0.8

export function startMemoryGuard(o: MemoryGuardOptions): () => void {
  const read = o.read ?? (() => process.memoryUsage())
  let warned = false

  const id = setInterval(() => {
    const usage = read()
    const rssMb = toMb(usage.rss)

    if (rssMb >= o.restartMb) {
      if (o.canRestart && !o.canRestart()) return
      clearInterval(id)
      o.restart(`memory limit: rss ${rssMb} MB ≥ ${o.restartMb} MB`)
      return
    }

    if (rssMb < o.warnMb * REARM_RATIO) warned = false
    if (rssMb >= o.warnMb && !warned) {
      warned = true
      o.notify({
        title: `⚠️ ${o.label ?? 'Process'} memory high`,
        message: `${formatMemory(usage)}\nWarning limit ${o.warnMb} MB; planned restart at ${o.restartMb} MB.`,
        priority: 4,
        tags: ['warning'],
      }).catch(err => console.error('Memory warning notification failed:', err instanceof Error ? err.message : String(err)))
    }
  }, o.checkEveryMs)

  return () => clearInterval(id)
}
