/**
 * In-memory rate limiting, two shapes:
 *
 *  - `rateLimit` / `forgive` / `isLimited`: an exact sliding window that
 *    remembers each attempt. For the small budgets (failed sign-ins, wrong
 *    links, questions to the guide), where exactness matters and the lists
 *    stay short.
 *  - `countLimit` / `refundCount`: a sliding-window counter, constant work and
 *    memory per key whatever the budget. For the request budgets in the proxy,
 *    which are in the thousands.
 *
 * State is per process. That is enough to blunt guessing and floods on a
 * single instance and it needs no infrastructure; several instances behind a
 * load balancer would each keep their own buckets. The per-account lockout in
 * lib/auth/login.ts is database-backed and therefore shared across instances.
 *
 * Who a budget belongs to matters more than its size: a whole clinic usually
 * sits behind one network address, so a budget keyed by address is shared by
 * everyone there. Address-keyed budgets are therefore kept for what nobody
 * signed in to (and count failures, not use); a signed-in person's requests
 * are counted against their own session (see lib/proxy-identity.ts).
 */
export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  /** Seconds until the oldest counted attempt leaves the window (0 when ok). */
  retryAfterSeconds: number;
}

const MAX_KEYS = 10_000;
/** Evicting goes a little below the cap, so that a flood of new keys does not evict on every call. */
const EVICT_TO = 9_000;
const PRUNE_EVERY = 1000;
/** Budgets with a window up to this long are evicted before the longer ones. */
const SHORT_WINDOW_MS = 5 * 60_000;

// ── Exact sliding window ─────────────────────────────────────────────────────

/** Each bucket remembers its own window, so one caller's prune never forgets another's longer one. */
const buckets = new Map<string, { hits: number[]; windowMs: number }>();
let callsSincePrune = 0;

/** Keep the bucket and mark it as just used (a Map keeps insertion order: the first keys are the least recently used). */
function store(key: string, hits: number[], windowMs: number): void {
  buckets.delete(key);
  buckets.set(key, { hits, windowMs });
}

export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): RateLimitResult {
  const since = now - windowMs;
  const hits = (buckets.get(key)?.hits ?? []).filter((t) => t > since);

  if (hits.length >= limit) {
    store(key, hits, windowMs);
    const retryAfterSeconds = Math.max(1, Math.ceil((hits[0]! + windowMs - now) / 1000));
    return { ok: false, remaining: 0, retryAfterSeconds };
  }

  hits.push(now);
  store(key, hits, windowMs);
  if (++callsSincePrune >= PRUNE_EVERY || buckets.size > MAX_KEYS) prune(now);
  return { ok: true, remaining: limit - hits.length, retryAfterSeconds: 0 };
}

/**
 * Take back the attempt just counted against `key`: it succeeded, and the
 * budget is one of failures. Budgets of failures are counted before the
 * attempt is checked and forgiven after, never the other way round, so that a
 * burst of attempts at the same moment cannot all slip in under the limit.
 */
export function forgive(key: string): void {
  const bucket = buckets.get(key);
  if (!bucket) return;
  bucket.hits.pop();
  if (!bucket.hits.length) buckets.delete(key);
}

/** The same question without counting an attempt: is this key out of budget? */
export function isLimited(key: string, limit: number, windowMs: number, now: number = Date.now()): RateLimitResult {
  const since = now - windowMs;
  const hits = (buckets.get(key)?.hits ?? []).filter((t) => t > since);
  if (hits.length < limit) return { ok: true, remaining: limit - hits.length, retryAfterSeconds: 0 };
  return { ok: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((hits[0]! + windowMs - now) / 1000)) };
}

function prune(now: number): void {
  callsSincePrune = 0;
  for (const [key, bucket] of buckets) {
    if (!bucket.hits.some((t) => t > now - bucket.windowMs)) buckets.delete(key);
  }
  if (buckets.size <= MAX_KEYS) return;
  // Still over the cap (a flood of distinct keys): forget the least recently used rather than
  // grow, the short-lived budgets first. The long ones are the budgets of failures (wrong
  // passwords, dead links): a flood of other keys must not be a way to wipe those clean.
  let over = buckets.size - EVICT_TO;
  for (const long of [false, true]) {
    for (const [key, bucket] of buckets) {
      if (over <= 0) return;
      if (bucket.windowMs > SHORT_WINDOW_MS !== long) continue;
      buckets.delete(key);
      over--;
    }
  }
}

// ── Sliding-window counter ───────────────────────────────────────────────────

interface Counter {
  /** Start of the current fixed window. */
  start: number;
  count: number;
  /** Count of the window before it. */
  previous: number;
  windowMs: number;
}

const counters = new Map<string, Counter>();
let countsSincePrune = 0;

function rolled(counter: Counter | undefined, windowMs: number, now: number): Counter {
  if (!counter || counter.windowMs !== windowMs) return { start: now, count: 0, previous: 0, windowMs };
  const elapsed = now - counter.start;
  if (elapsed < windowMs) return counter;
  // One window on keeps the last count as "previous"; further on, nothing is left of it.
  return { start: counter.start + Math.floor(elapsed / windowMs) * windowMs, count: 0, previous: elapsed < 2 * windowMs ? counter.count : 0, windowMs };
}

/**
 * Count one request against `key`. The estimate is the current window's count
 * plus the share of the previous window still inside the sliding window: within
 * a few percent of exact, for two numbers per key.
 */
export function countLimit(key: string, limit: number, windowMs: number, now: number = Date.now()): RateLimitResult {
  const counter = rolled(counters.get(key), windowMs, now);
  const intoWindow = (now - counter.start) / windowMs;
  const estimate = counter.previous * (1 - intoWindow) + counter.count;

  if (estimate >= limit) {
    counters.delete(key);
    counters.set(key, counter);
    // Time for enough of the previous window to slide out; at worst the rest of this window.
    const untilNext = counter.start + windowMs - now;
    const excess = estimate - limit + 1;
    const slideOut = counter.previous > 0 ? (excess / counter.previous) * windowMs : untilNext;
    return { ok: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil(Math.min(slideOut, untilNext) / 1000)) };
  }

  counter.count += 1;
  counters.delete(key);
  counters.set(key, counter);
  if (++countsSincePrune >= PRUNE_EVERY || counters.size > MAX_KEYS) pruneCounters(now);
  return { ok: true, remaining: Math.max(0, Math.floor(limit - estimate - 1)), retryAfterSeconds: 0 };
}

/** Give back the request just counted against `key` (it turned out to belong to another budget). */
export function refundCount(key: string): void {
  const counter = counters.get(key);
  if (counter && counter.count > 0) counter.count -= 1;
}

function pruneCounters(now: number): void {
  countsSincePrune = 0;
  for (const [key, counter] of counters) {
    if (now - counter.start >= 2 * counter.windowMs) counters.delete(key);
  }
  if (counters.size > MAX_KEYS) dropOldest(counters, EVICT_TO);
}

/** A Map keeps insertion order and every use re-inserts its key, so the first keys are the least recently used. */
function dropOldest(map: Map<string, unknown>, max: number): void {
  let over = map.size - max;
  if (over <= 0) return;
  for (const key of map.keys()) {
    map.delete(key);
    if (--over <= 0) break;
  }
}

/** Test hook: how many keys each limiter holds. */
export function rateLimitSizes(): { buckets: number; counters: number } {
  return { buckets: buckets.size, counters: counters.size };
}

/** Test hook: forget every bucket. */
export function resetRateLimits(): void {
  buckets.clear();
  counters.clear();
  callsSincePrune = 0;
  countsSincePrune = 0;
}
