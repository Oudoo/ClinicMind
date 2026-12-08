import { describe, expect, it } from "vitest";
import { dayBreakdown, daySummaryText } from "../day-summary";

const now = new Date("2026-11-28T10:58:00Z");
const at = (hhmm: string) => new Date(`2026-11-28T${hhmm}:00Z`);

describe("the day in the desk's words", () => {
  it("counts a booked patient whose time has passed as late, not to come", () => {
    const b = dayBreakdown(
      [
        { startsAt: at("10:00"), status: "SCHEDULED" },
        { startsAt: at("10:30"), status: "CONFIRMED" },
        { startsAt: at("10:58"), status: "SCHEDULED" },
        { startsAt: at("12:00"), status: "CONFIRMED" },
        { startsAt: at("09:30"), status: "CHECKED_IN" },
        { startsAt: at("09:00"), status: "IN_PROGRESS" },
        { startsAt: at("08:30"), status: "COMPLETED" },
        { startsAt: at("08:00"), status: "NO_SHOW" },
        { startsAt: at("13:00"), status: "CANCELLED" },
      ],
      now,
    );
    expect(b).toMatchObject({ late: 2, toCome: 2, waiting: 1, inConsultation: 1, done: 1, noShow: 1, cancelled: 1 });
    expect(daySummaryText(b)).toBe("2 late · 1 waiting in the clinic · 1 in consultation · 2 to come · 1 done · 1 no-show · 1 cancelled");
    expect(daySummaryText(b, { includeClosed: false })).toBe("2 late · 1 waiting in the clinic · 1 in consultation · 2 to come · 1 done");
  });

  it("says nothing for an empty day", () => {
    expect(daySummaryText(dayBreakdown([], now))).toBe("");
  });
});
