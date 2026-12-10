import axios from 'axios'

/**
 * Pings an external dead-man's-switch (e.g. healthchecks.io). If pings stop —
 * kill -9, power loss, sleep, OOM — the service alerts you. No-op when unset.
 * Never throws.
 */
export async function pingHealthcheck(url: string | undefined, suffix = ''): Promise<void> {
  if (!url) return
  try {
    await axios.get(`${url.replace(/\/$/, '')}${suffix}`, { timeout: 10000 })
  } catch (err) {
    console.warn('Healthcheck ping failed:', err instanceof Error ? err.message : String(err))
  }
}

/**
 * A ping that sends at most once per `everyMs`, for callers that succeed far more often
 * (the Amazon watcher checks several times a second). No-op when unset. Never throws.
 */
export function pingEvery(url: string | undefined, everyMs: number, now: () => number = Date.now): () => void {
  let last = -Infinity
  return () => {
    if (!url) return
    const t = now()
    if (t - last < everyMs) return
    last = t
    void pingHealthcheck(url)
  }
}
