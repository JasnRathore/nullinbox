import type { LoginThrottle } from "./types.js";

export interface ThrottleOptions {
  maxFailures: number;
  windowMs: number;
  maxKeys: number;
  now: () => number;
}

const DEFAULT_MAX_FAILURES = 5;
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_KEYS = 10_000;

/**
 * Sliding-window login limiter: at most `maxFailures` failed attempts per key
 * (client address, and username) within `windowMs`. Successful logins clear the
 * key.
 *
 * State is in-process. A serverless platform may run several instances, so
 * this throttles repeated attempts against one instance but is not a global
 * limit. A durable store is the upgrade path; the trusted, small user set does
 * not require one.
 */
export function createLoginThrottle(
  options: Partial<ThrottleOptions> = {},
): LoginThrottle {
  const maxFailures = options.maxFailures ?? DEFAULT_MAX_FAILURES;
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const now = options.now ?? (() => Date.now());
  const failures = new Map<string, number[]>();

  function recent(key: string, at: number): number[] {
    const kept = (failures.get(key) ?? []).filter((ts) => at - ts < windowMs);
    if (kept.length === 0) {
      failures.delete(key);
    } else {
      failures.set(key, kept);
    }
    return kept;
  }

  /** Drop every key whose failures have aged out, then cap the map size. */
  function bound(at: number): void {
    for (const key of [...failures.keys()]) {
      recent(key, at);
    }
    while (failures.size > maxKeys) {
      const oldest = failures.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      failures.delete(oldest);
    }
  }

  return {
    check(key) {
      return recent(key, now()).length < maxFailures;
    },
    fail(key) {
      const at = now();
      const kept = recent(key, at);
      kept.push(at);
      failures.set(key, kept);
      bound(at);
    },
    reset(key) {
      failures.delete(key);
    },
  };
}
