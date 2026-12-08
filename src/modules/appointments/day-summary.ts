import type { AppointmentStatus } from "@prisma/client";
import { isRunningLate } from "./countdown";

/**
 * One day's appointments in the words the desk uses, the same on the Overview
 * and on the schedule: who needs someone first (late, then waiting), who is
 * in, what is still to come, what is over. A booked patient whose time has
 * passed and who has not arrived is "late", not "to come". Pure: no database.
 */
export interface DayBreakdown {
  late: number;
  waiting: number;
  inConsultation: number;
  toCome: number;
  done: number;
  noShow: number;
  cancelled: number;
  waitlisted: number;
}

export function dayBreakdown(list: readonly { startsAt: Date | string; status: AppointmentStatus }[], now: Date): DayBreakdown {
  const out: DayBreakdown = { late: 0, waiting: 0, inConsultation: 0, toCome: 0, done: 0, noShow: 0, cancelled: 0, waitlisted: 0 };
  for (const a of list) {
    switch (a.status) {
      case "SCHEDULED":
      case "CONFIRMED":
        if (isRunningLate(a, now)) out.late++;
        else out.toCome++;
        break;
      case "CHECKED_IN":
        out.waiting++;
        break;
      case "IN_PROGRESS":
        out.inConsultation++;
        break;
      case "COMPLETED":
        out.done++;
        break;
      case "NO_SHOW":
        out.noShow++;
        break;
      case "CANCELLED":
        out.cancelled++;
        break;
      case "WAITLISTED":
        out.waitlisted++;
        break;
    }
  }
  return out;
}

/** "2 late · 1 waiting in the clinic · 3 to come · 4 done": the parts that are not zero, most urgent first. */
export function daySummaryText(b: DayBreakdown, opts: { includeClosed?: boolean } = {}): string {
  const parts: [number, string][] = [
    [b.late, "late"],
    [b.waiting, "waiting in the clinic"],
    [b.inConsultation, "in consultation"],
    [b.toCome, "to come"],
    [b.done, "done"],
    ...(opts.includeClosed === false
      ? []
      : ([
          [b.noShow, b.noShow === 1 ? "no-show" : "no-shows"],
          [b.cancelled, "cancelled"],
          [b.waitlisted, "on the waitlist"],
        ] as [number, string][])),
  ];
  return parts
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`)
    .join(" · ");
}
