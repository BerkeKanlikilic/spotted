/**
 * A fixed-window limiter in memory, per key. Enough for one web instance: a restart only forgives
 * the current minute. Memory stays bounded: expired keys are dropped once `maxKeys` is reached, and
 * past that the oldest windows go first.
 */
export function createRateLimiter({ limit, windowMs, maxKeys = 10_000, now = () => Date.now() }: { limit: number; windowMs: number; maxKeys?: number; now?: () => number }) {
  const windows = new Map<string, { count: number; resetAt: number }>();
  const prune = (at: number) => {
    for (const [key, w] of windows) if (w.resetAt <= at) windows.delete(key);
    for (const key of windows.keys()) {
      if (windows.size < maxKeys) break;
      windows.delete(key);
    }
  };
  /** Counts one call; false when the key is over its limit for this window. */
  return (key: string): boolean => {
    const at = now();
    const current = windows.get(key);
    if (!current || current.resetAt <= at) {
      if (windows.size >= maxKeys) prune(at);
      windows.delete(key);
      windows.set(key, { count: 1, resetAt: at + windowMs });
      return true;
    }
    current.count++;
    return current.count <= limit;
  };
}
