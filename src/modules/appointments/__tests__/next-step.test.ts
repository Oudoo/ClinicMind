import { describe, expect, it } from "vitest";
import { nextStep } from "../rules";

const TZ = "Africa/Cairo";
// 13 Dec 2026, 16:16 in Cairo (UTC+2).
const now = new Date("2026-12-13T14:16:00Z");
const slot = (start: string, end: string) => ({ startsAt: new Date(`2026-12-13T${start}:00+02:00`), endsAt: new Date(`2026-12-13T${end}:00+02:00`) });

describe("the one next step on the dashboard's board", () => {
  it("confirms a booking that is still to come, then checks it in", () => {
    expect(nextStep({ status: "SCHEDULED", ...slot("18:00", "18:30") }, now, TZ)).toBe("CONFIRMED");
    expect(nextStep({ status: "CONFIRMED", ...slot("18:00", "18:30") }, now, TZ)).toBe("CHECKED_IN");
  });

  it("still checks in a patient who is late, while check-in is open", () => {
    expect(nextStep({ status: "CONFIRMED", ...slot("15:00", "16:00") }, now, TZ)).toBe("CHECKED_IN");
  });

  it("offers a no-show, not nothing, once check-in has closed on a confirmed booking", () => {
    expect(nextStep({ status: "CONFIRMED", ...slot("10:00", "10:45") }, now, TZ)).toBe("NO_SHOW");
  });

  it("offers a no-show, not Confirm, for an unconfirmed booking whose slot is long over", () => {
    expect(nextStep({ status: "SCHEDULED", ...slot("11:00", "11:20") }, now, TZ)).toBe("NO_SHOW");
  });

  it("moves a patient in the clinic along: start, then complete", () => {
    expect(nextStep({ status: "CHECKED_IN", ...slot("10:00", "10:45") }, now, TZ)).toBe("IN_PROGRESS");
    expect(nextStep({ status: "IN_PROGRESS", ...slot("16:00", "16:30") }, now, TZ)).toBe("COMPLETED");
  });

  it("has no step for a visit that is over", () => {
    expect(nextStep({ status: "COMPLETED", ...slot("10:00", "10:45") }, now, TZ)).toBeNull();
    expect(nextStep({ status: "NO_SHOW", ...slot("10:00", "10:45") }, now, TZ)).toBeNull();
  });

  it("does not offer a no-show for tomorrow's booking", () => {
    const tomorrow = { startsAt: new Date("2026-12-14T15:00:00+02:00"), endsAt: new Date("2026-12-14T16:00:00+02:00") };
    expect(nextStep({ status: "CONFIRMED", ...tomorrow }, now, TZ)).toBeNull();
    expect(nextStep({ status: "SCHEDULED", ...tomorrow }, now, TZ)).toBe("CONFIRMED");
  });
});
