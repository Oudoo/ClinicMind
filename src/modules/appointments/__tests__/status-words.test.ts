import { describe, expect, it } from "vitest";
import { statusWords, visualStatus } from "@/modules/appointments/status-colors";
import { STATUS_LABEL } from "@/modules/appointments/transitions";

/**
 * What a booking's block and row print. A booking whose time has passed with nobody checked in is
 * coloured "delayed", but its words keep its own status: before, it read "Delayed" whatever the
 * status, so a change from Open to Confirmed on such a booking could not be seen on the calendar.
 */
describe("a booking's status in words", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();

  it("keeps the status and adds that it is late once the time has passed", () => {
    expect(statusWords({ status: "SCHEDULED", startsAt: at(120) }, now)).toBe("Open · late");
    expect(statusWords({ status: "CONFIRMED", startsAt: at(120) }, now)).toBe("Confirmed · late");
    // The colour still says delayed for both.
    expect(visualStatus({ status: "SCHEDULED", startsAt: at(120) }, now)).toBe("DELAYED");
    expect(visualStatus({ status: "CONFIRMED", startsAt: at(120) }, now)).toBe("DELAYED");
  });

  it("a change of status on a late booking changes its words", () => {
    const late = at(240);
    expect(statusWords({ status: "SCHEDULED", startsAt: late }, now)).not.toBe(statusWords({ status: "CONFIRMED", startsAt: late }, now));
  });

  it("reads the plain status when the booking is ahead, or once the visit moved on", () => {
    expect(statusWords({ status: "SCHEDULED", startsAt: at(-60) }, now)).toBe("Open");
    expect(statusWords({ status: "CONFIRMED", startsAt: at(-60) }, now)).toBe("Confirmed");
    for (const status of ["CHECKED_IN", "IN_PROGRESS", "COMPLETED", "CANCELLED", "NO_SHOW"] as const) {
      expect(statusWords({ status, startsAt: at(240) }, now)).toBe(STATUS_LABEL[status]);
    }
  });
});
