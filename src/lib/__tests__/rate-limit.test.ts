import { beforeEach, describe, expect, it } from "vitest";
import { countLimit, forgive, isLimited, rateLimit, rateLimitSizes, refundCount, resetRateLimits } from "@/lib/auth/rate-limit";

const WINDOW = 60_000;

describe("rate limiter", () => {
  beforeEach(() => resetRateLimits());

  it("allows up to the limit, then blocks with a retry hint", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) {
      const r = rateLimit("k", 3, WINDOW, t0 + i);
      expect(r.ok).toBe(true);
      expect(r.remaining).toBe(2 - i);
    }
    const blocked = rateLimit("k", 3, WINDOW, t0 + 10);
    expect(blocked.ok).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBe(Math.ceil((WINDOW - 10) / 1000));
  });

  it("forgets attempts that left the window", () => {
    const t0 = 5_000_000;
    for (let i = 0; i < 3; i++) rateLimit("k", 3, WINDOW, t0);
    expect(rateLimit("k", 3, WINDOW, t0 + WINDOW - 1).ok).toBe(false);
    expect(rateLimit("k", 3, WINDOW, t0 + WINDOW).ok).toBe(true);
  });

  it("keeps keys independent", () => {
    for (let i = 0; i < 3; i++) rateLimit("ip:a", 3, WINDOW);
    expect(rateLimit("ip:a", 3, WINDOW).ok).toBe(false);
    expect(rateLimit("ip:b", 3, WINDOW).ok).toBe(true);
  });

  it("answers whether a key is out of budget without counting an attempt", () => {
    const t0 = 9_000_000;
    for (let i = 0; i < 50; i++) expect(isLimited("failures", 2, WINDOW, t0).ok).toBe(true);
    rateLimit("failures", 2, WINDOW, t0);
    expect(isLimited("failures", 2, WINDOW, t0)).toMatchObject({ ok: true, remaining: 1 });
    rateLimit("failures", 2, WINDOW, t0 + 1);
    const out = isLimited("failures", 2, WINDOW, t0 + 2);
    expect(out.ok).toBe(false);
    expect(out.retryAfterSeconds).toBeGreaterThan(0);
    expect(isLimited("failures", 2, WINDOW, t0 + WINDOW).ok).toBe(true);
  });

  it("counts an attempt before it is checked and forgives it when it was good", () => {
    const t0 = 3_000_000;
    // Ten attempts land at the same moment, before any of them is known to be wrong: only the budget gets in.
    const let_in = Array.from({ length: 10 }, () => rateLimit("guess", 3, WINDOW, t0).ok).filter(Boolean).length;
    expect(let_in).toBe(3);
    // A good attempt gives its place back; a wrong one keeps it.
    forgive("guess");
    expect(rateLimit("guess", 3, WINDOW, t0 + 1).ok).toBe(true);
    expect(rateLimit("guess", 3, WINDOW, t0 + 2).ok).toBe(false);
    // Any number of good attempts uses nothing.
    for (let i = 0; i < 500; i++) {
      expect(rateLimit("good", 3, WINDOW, t0).ok).toBe(true);
      forgive("good");
    }
    expect(rateLimitSizes().buckets).toBe(1);
    forgive("never-seen");
  });

  it("keeps a long budget through any number of calls on shorter ones", () => {
    const t0 = 4_000_000;
    const LONG = 15 * 60_000;
    for (let i = 0; i < 3; i++) rateLimit("failed:someone", 3, LONG, t0);
    // Thousands of calls with a one-minute window, two minutes later: every prune runs, the long bucket stays.
    for (let i = 0; i < 5_000; i++) rateLimit(`short:${i % 50}`, 1_000_000, WINDOW, t0 + 2 * WINDOW);
    expect(rateLimit("failed:someone", 3, LONG, t0 + 2 * WINDOW).ok).toBe(false);
    // And it is forgotten once its own window has passed.
    expect(rateLimit("failed:someone", 3, LONG, t0 + LONG).ok).toBe(true);
  });

  it("stays bounded under a flood of distinct keys, and the flood does not wipe the budgets of failures", () => {
    const t0 = 6_000_000;
    const LONG = 15 * 60_000;
    for (let i = 0; i < 3; i++) rateLimit("failed:someone", 3, LONG, t0);
    for (let i = 0; i < 40_000; i++) rateLimit(`flood:${i}`, 5, WINDOW, t0 + 1);
    expect(rateLimitSizes().buckets).toBeLessThanOrEqual(10_001);
    expect(rateLimit("failed:someone", 3, LONG, t0 + 2).ok).toBe(false);
    // The newest of the flood is still counted.
    expect(rateLimit("flood:39999", 5, WINDOW, t0 + 2)).toMatchObject({ ok: true, remaining: 3 });
  });
});

describe("request counter", () => {
  beforeEach(() => resetRateLimits());

  it("allows the budget, then blocks until the window slides on", () => {
    const t0 = 2_000_000;
    for (let i = 0; i < 100; i++) expect(countLimit("k", 100, WINDOW, t0 + i).ok).toBe(true);
    const blocked = countLimit("k", 100, WINDOW, t0 + 200);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(WINDOW / 1000);
    // Blocked requests are not counted: a full window later half the budget is back, and two later all of it.
    expect(countLimit("k", 100, WINDOW, t0 + WINDOW).ok).toBe(false);
    expect(countLimit("k", 100, WINDOW, t0 + WINDOW * 1.5).ok).toBe(true);
    expect(countLimit("k", 100, WINDOW, t0 + WINDOW * 3)).toMatchObject({ ok: true, remaining: 99 });
  });

  it("never lets more than about the budget through any window, however the requests fall", () => {
    // A burst at the end of one fixed window and the start of the next is the classic way round a plain counter.
    const t0 = 7_000_000;
    let allowed = 0;
    for (let i = 0; i < 100; i++) if (countLimit("burst", 100, WINDOW, t0 + WINDOW - 100 + i).ok) allowed++;
    for (let i = 0; i < 100; i++) if (countLimit("burst", 100, WINDOW, t0 + WINDOW + i).ok) allowed++;
    expect(allowed).toBeLessThanOrEqual(101);
  });

  it("keeps keys apart and gives a request back", () => {
    for (let i = 0; i < 3; i++) countLimit("a", 3, WINDOW);
    expect(countLimit("a", 3, WINDOW).ok).toBe(false);
    expect(countLimit("b", 3, WINDOW).ok).toBe(true);
    refundCount("a");
    expect(countLimit("a", 3, WINDOW).ok).toBe(true);
    refundCount("never-seen");
  });

  it("carries the last window into the next one, and nothing further", () => {
    const t0 = 8_000_000;
    for (let i = 0; i < 80; i++) countLimit("roll", 100, WINDOW, t0);
    // A quarter into the next window three quarters of the 80 still count: 60, so 40 more fit.
    let allowed = 0;
    for (let i = 0; i < 100; i++) if (countLimit("roll", 100, WINDOW, t0 + WINDOW * 1.25).ok) allowed++;
    expect(allowed).toBe(40);
    // Two windows after the last request nothing is left of either.
    expect(countLimit("roll", 100, WINDOW, t0 + WINDOW * 3.5)).toMatchObject({ ok: true, remaining: 99 });
  });

  it("stays bounded under a flood of distinct keys", () => {
    for (let i = 0; i < 25_000; i++) countLimit(`flood:${i}`, 5, WINDOW, 1_000);
    expect(rateLimitSizes().counters).toBeLessThanOrEqual(10_001);
    // The newest keys are still counted; the flood did not make the earlier ones unlimited for ever either.
    expect(countLimit("flood:24999", 5, WINDOW, 1_001)).toMatchObject({ ok: true, remaining: 3 });
  });
});
