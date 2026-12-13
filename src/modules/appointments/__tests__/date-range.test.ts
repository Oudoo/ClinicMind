import { describe, expect, it } from "vitest";
import { MAX_RANGE_DAYS, resolveRange } from "../date-range";

const TZ = "Africa/Cairo";
/** Sunday 13 December 2026, 15:00 in Cairo (UTC+2). */
const NOW = new Date("2026-12-13T13:00:00Z");

describe("the days a list of appointments covers", () => {
  it("is today unless something else is asked, or the request cannot be read", () => {
    for (const params of [{}, { range: "today" }, { range: "everything" }, { range: "custom" }, { range: "custom", from: "13/12/2026", to: "soon" }]) {
      const r = resolveRange(params, NOW, TZ);
      expect(r.preset, JSON.stringify(params)).toBe("today");
      expect([r.fromKey, r.toKey, r.singleDay]).toEqual(["2026-12-13", "2026-12-13", true]);
      expect(r.label).toBe("Sunday 13 December 2026");
    }
  });

  it("covers whole days on the clinic clock", () => {
    const r = resolveRange({ range: "today" }, NOW, TZ);
    expect(r.from.toISOString()).toBe("2026-12-12T22:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-12-13T21:59:59.999Z");
    // Just after midnight in Cairo is still the evening before in UTC.
    expect(resolveRange({}, new Date("2026-12-13T22:30:00Z"), TZ).fromKey).toBe("2026-12-14");
  });

  it("knows yesterday, tomorrow, the week (from Saturday) and the month", () => {
    expect(resolveRange({ range: "yesterday" }, NOW, TZ).fromKey).toBe("2026-12-12");
    expect(resolveRange({ range: "tomorrow" }, NOW, TZ).toKey).toBe("2026-12-14");
    const week = resolveRange({ range: "week" }, NOW, TZ);
    expect([week.fromKey, week.toKey, week.singleDay]).toEqual(["2026-12-12", "2026-12-18", false]);
    expect(week.label).toBe("12 Dec – 18 Dec 2026");
    const month = resolveRange({ range: "month" }, NOW, TZ);
    expect([month.fromKey, month.toKey]).toEqual(["2026-12-01", "2026-12-31"]);
    expect(resolveRange({ range: "month" }, new Date("2027-02-10T10:00:00Z"), TZ).toKey).toBe("2027-02-28");
    expect(resolveRange({ range: "month" }, new Date("2028-02-10T10:00:00Z"), TZ).toKey).toBe("2028-02-29");
  });

  it("reads custom dates either way round, one date alone as that day, and dates without the word custom", () => {
    const r = resolveRange({ range: "custom", from: "2026-12-10", to: "2026-12-01" }, NOW, TZ);
    expect([r.preset, r.fromKey, r.toKey]).toEqual(["custom", "2026-12-01", "2026-12-10"]);
    expect(r.label).toBe("01 Dec – 10 Dec 2026");
    const one = resolveRange({ range: "custom", from: "2026-11-30" }, NOW, TZ);
    expect([one.fromKey, one.toKey, one.singleDay]).toEqual(["2026-11-30", "2026-11-30", true]);
    expect(resolveRange({ to: "2026-11-30" }, NOW, TZ).preset).toBe("custom");
    expect(resolveRange({ range: "custom", from: "2026-12-28", to: "2027-01-03" }, NOW, TZ).label).toBe("28 Dec 2026 – 03 Jan 2027");
  });

  it("never covers more than a year", () => {
    const r = resolveRange({ range: "custom", from: "2020-01-01", to: "2026-12-31" }, NOW, TZ);
    expect(r.fromKey).toBe("2020-01-01");
    expect(r.toKey).toBe("2020-12-31");
    expect(Math.round((r.to.getTime() - r.from.getTime()) / 86_400_000)).toBe(MAX_RANGE_DAYS);
  });
});
