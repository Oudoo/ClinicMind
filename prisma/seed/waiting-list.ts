import type { SeedContext } from "./index";
import { makeRandom } from "./util";

/**
 * The waiting list the desk opens in the calendar: six to seven people over
 * the coming two weeks, each once, two of them waiting more than a week.
 *
 * The core seed puts a few upcoming bookings on the list at random, so how
 * many there are (and whether somebody is on it twice) changes with the day
 * the seed runs. This step settles it before anything else reads the diary:
 * an entry too far ahead, a second one for the same patient or one too many
 * is cancelled as the desk would cancel it, and people with nothing booked
 * are added until there are enough. Then every entry gets the day it was put
 * on the list and, most of them, the note the desk took.
 */

const DAY = 86_400_000;
const WINDOW_DAYS = 13;
const TARGET = 6;
const MOST = 7;
/** Days on the list, the longest first: two have waited more than a week. */
const WAITED_DAYS = [12, 9, 6, 4, 3, 2, 1];
const NOTES = ["Any morning", "Can come at short notice", "After 5 pm only", null, "Wants the same doctor", "Call the mobile first", null];
const WANTED_TIMES: readonly (readonly [number, number])[] = [[10, 30], [12, 0], [14, 30], [17, 0], [18, 30]];
const REASONS = { derm: ["Skin check", "Acne follow-up", "Pigmentation review"], hair: ["Hair loss consultation", "PRP session", "Transplant assessment"] } as const;

export async function seedWaitingList(ctx: SeedContext): Promise<void> {
  const { db, tenantId, clinicId } = ctx;
  const r = makeRandom(7_117);
  const now = ctx.today;
  const end = new Date(now.getTime() + WINDOW_DAYS * DAY);

  const listed = await db.appointment.findMany({
    where: { tenantId, deletedAt: null, status: "WAITLISTED", startsAt: { gt: now } },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    select: { id: true, patientId: true, startsAt: true },
  });
  const kept: { id: string; patientId: string; startsAt: Date }[] = [];
  const dropped: string[] = [];
  for (const a of listed) {
    if (a.startsAt > end || kept.length >= MOST || kept.some((k) => k.patientId === a.patientId)) dropped.push(a.id);
    else kept.push(a);
  }
  if (dropped.length) {
    await db.appointment.updateMany({ where: { id: { in: dropped } }, data: { status: "CANCELLED", cancelReason: "No longer needed: taken off the waiting list", statusChangedAt: now } });
  }

  // People who hold a later time and wait for an earlier one: first those with nothing in these
  // two weeks, in the seed's own order, so the same ones are chosen every time. Somebody with
  // nothing booked at all is left alone: the treatment plans step needs one for the recall list.
  const ahead = await db.appointment.findMany({
    where: { tenantId, deletedAt: null, startsAt: { gt: now }, status: { notIn: ["CANCELLED", "NO_SHOW"] } },
    select: { patientId: true, startsAt: true },
  });
  const later = new Set(ahead.filter((a) => a.startsAt > end).map((a) => a.patientId));
  const soon = new Set(ahead.filter((a) => a.startsAt <= end).map((a) => a.patientId));
  const waitingFor = (p: { id: string }) => kept.some((k) => k.patientId === p.id);
  const free = [...ctx.patients.filter((p) => later.has(p.id) && !soon.has(p.id)), ...ctx.patients.filter((p) => soon.has(p.id))].filter((p) => !waitingFor(p));
  const staff = ctx.users.find((u) => u.role === "RECEPTIONIST") ?? ctx.users[0]!;
  for (let i = 0; kept.length < TARGET && i < free.length; i++) {
    const patient = free[i]!;
    let offset = r.between(1, WINDOW_DAYS - 1);
    if (ctx.calendarDay(offset).weekday === 5) offset += offset < WINDOW_DAYS - 1 ? 1 : -1; // closed on Fridays
    const day = ctx.calendarDay(offset);
    const [hour, minute] = r.pick(WANTED_TIMES);
    const startsAt = ctx.zoned(day.y, day.m, day.d, hour, minute);
    const doctor = ctx.users.find((u) => u.kind === patient.doctorKind) ?? null;
    const reason = r.pick(REASONS[patient.doctorKind]);
    const row = await db.appointment.create({
      data: {
        tenantId,
        clinicId,
        patientId: patient.id,
        doctorId: doctor?.id ?? null,
        kind: "CONSULTATION",
        startsAt,
        endsAt: new Date(startsAt.getTime() + 30 * 60_000),
        status: "WAITLISTED",
        reason,
        source: r.pick(["VOICE", "WHATSAPP", "IN_PERSON"] as const),
        createdById: staff.id,
      },
      select: { id: true, patientId: true, startsAt: true },
    });
    await db.timelineEvent.create({
      data: { tenantId, patientId: patient.id, kind: "APPOINTMENT", title: `Appointment — ${reason}`, body: "On the waiting list: no firm time yet.", refId: row.id, occurredAt: startsAt },
    });
    kept.push(row);
  }

  // Whoever wants the soonest time asked first.
  kept.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  for (const [i, entry] of kept.entries()) {
    const since = new Date(now.getTime() - (WAITED_DAYS[i] ?? 1) * DAY - r.between(1, 5) * 3_600_000);
    await db.appointment.update({ where: { id: entry.id }, data: { createdAt: since, statusChangedAt: since, notes: NOTES[i] ?? null } });
  }
}
