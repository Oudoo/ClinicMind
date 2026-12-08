/**
 * The waiting list over the real route handlers and the test database: a
 * patient put on it on purpose holds no time, the desk books them from it
 * (the asked-for time once it is free, or another free one), and the desk is
 * told once when a time opens on a day somebody is waiting for.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db } from "@/lib/db";
import { startOfDayInTz } from "@/lib/time";
import { POST as createRoute } from "@/app/api/appointments/route";
import { PATCH as patchRoute } from "@/app/api/appointments/[id]/route";
import { POST as transitionRoute } from "@/app/api/appointments/[id]/transition/route";
import { countWaitingList, listWaitingList, WAITING_LIST_HREF } from "@/modules/appointments/service";
import { getAttentionSummary } from "@/modules/notifications/attention";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, runAsSystem, sessionCookieFor } from "@/test/db";

runAsSystem();

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const DAY = 86_400_000;
const TZ = "Africa/Cairo";
/** 5 Apr 2027 (a Monday); Cairo runs on UTC+2 then, so 08:00–17:00 UTC is inside the opening hours. */
const BASE = Date.UTC(2027, 3, 5, 0, 0, 0);

/** A 30-minute slot `day` days after BASE (tests keep off Fridays), `hour` in UTC. */
function slot(day: number, hour: number) {
  const start = new Date(BASE + day * DAY + hour * 3_600_000);
  return { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 30 * 60_000).toISOString() };
}

/** 30 minutes that started a few minutes ago, never before today's midnight on the clinic clock. */
function startedToday() {
  const now = Date.now();
  const start = new Date(Math.max(startOfDayInTz(new Date(now), TZ).getTime(), now - 5 * 60_000));
  return { startsAt: start, endsAt: new Date(start.getTime() + 30 * 60_000) };
}

describe.skipIf(!dbTestsEnabled)("the waiting list", () => {
  const created: string[] = [];
  let a: string;
  let b: string;
  let owner: string;
  let reception: string;
  let doctor: string;
  let doctor2: string;
  let ownerCookie: string;
  let assistantCookie: string;
  const patients: string[] = [];

  async function book(body: Record<string, unknown>, cookie = ownerCookie) {
    const res = await createRoute(request("/api/appointments", { method: "POST", cookie, body }));
    return { status: res.status, json: await res.json() };
  }
  async function transition(id: string, body: Record<string, unknown>) {
    const res = await transitionRoute(request(`/api/appointments/${id}/transition`, { method: "POST", cookie: ownerCookie, body }), params(id));
    return { status: res.status, json: await res.json() };
  }
  async function move(id: string, body: Record<string, unknown>) {
    const res = await patchRoute(request(`/api/appointments/${id}`, { method: "PATCH", cookie: ownerCookie, body }), params(id));
    return { status: res.status, json: await res.json() };
  }
  /** The "a time has opened" notes about one booking, as reception got them (the note is written after the answer). */
  async function opened(appointmentId: string, expected: number) {
    const read = () => db.notification.findMany({ where: { tenantId: a, userId: reception, kind: "WAITLIST_SLOT_OPEN", entityId: appointmentId } });
    for (let i = 0; i < 40 && (await read()).length < expected; i++) await new Promise((r) => setTimeout(r, 50));
    // A little longer, so a second note that should not come would be seen.
    await new Promise((r) => setTimeout(r, 150));
    return read();
  }

  beforeAll(async () => {
    const [ta, tb] = await Promise.all([createTenant({ name: "Waiting A" }), createTenant({ name: "Waiting B" })]);
    a = ta.id;
    b = tb.id;
    created.push(a, b);
    const [o, r, d, d2, assistant] = await Promise.all([
      createUser({ tenantId: a, role: "CLINIC_OWNER", fullName: "Olfat Owner" }),
      createUser({ tenantId: a, role: "RECEPTIONIST", fullName: "Rania Desk" }),
      createUser({ tenantId: a, role: "DOCTOR", fullName: "Dr. Tarek Nabil" }),
      createUser({ tenantId: a, role: "DOCTOR", fullName: "Dr. Dina Lotfy" }),
      createUser({ tenantId: a, role: "ASSISTANT", fullName: "Amal Helper" }),
    ]);
    owner = o.id;
    reception = r.id;
    doctor = d.id;
    doctor2 = d2.id;
    ownerCookie = await sessionCookieFor(o.id);
    assistantCookie = await sessionCookieFor(assistant.id);
    for (const fullName of ["Mariam Zaki", "Yara Fouad", "Hany Sobhy", "Laila Morsi", "Samir Wahba"]) {
      patients.push((await db.patient.create({ data: { tenantId: a, fullName, phone: "+201000000000" } })).id);
    }
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  it("puts a patient on the list on purpose without holding the time", async () => {
    const wanted = slot(0, 9);
    const waiting = await book({ patientId: patients[0], doctorId: doctor, ...wanted, waitlist: true, notes: "Any morning" });
    expect(waiting.status).toBe(201);
    expect(waiting.json.appointment.status).toBe("WAITLISTED");
    expect(waiting.json.appointment.notes).toBe("Any morning");
    expect(waiting.json.appointment.startsAt).toBe(wanted.startsAt);

    // The same doctor and time are still free for somebody else.
    const live = await book({ patientId: patients[1], doctorId: doctor, ...wanted });
    expect(live.status).toBe(201);
    expect(live.json.appointment.status).toBe("SCHEDULED");

    // And the waiting patient may hold a real booking that overlaps the time they asked for.
    const own = await book({ patientId: patients[0], doctorId: doctor2, ...wanted });
    expect(own.status).toBe(201);
    expect(own.json.appointment.status).toBe("SCHEDULED");

    // The other rules stand: a role that cannot book cannot add to the list, and a time in the past is refused.
    expect((await book({ patientId: patients[0], doctorId: doctor, ...slot(0, 10), waitlist: true }, assistantCookie)).status).toBe(403);
    const past = new Date(Date.now() - 3 * DAY);
    const refused = await book({ patientId: patients[0], doctorId: doctor, startsAt: past.toISOString(), endsAt: new Date(past.getTime() + 30 * 60_000).toISOString(), waitlist: true });
    expect(refused.status).toBe(422);
  });

  it("lists everyone waiting from today on, the longest wait first, per clinic", async () => {
    const second = await book({ patientId: patients[2], ...slot(1, 9), waitlist: true });
    expect(second.json.appointment.status).toBe("WAITLISTED");
    // Somebody who has waited nine days, and an entry whose day has passed.
    const old = await db.appointment.create({
      data: { tenantId: a, patientId: patients[3]!, doctorId: doctor, ...slot(2, 9), status: "WAITLISTED", createdAt: new Date(Date.now() - 9 * DAY), statusChangedAt: new Date(Date.now() - 9 * DAY) },
    });
    const gone = new Date(Date.now() - 2 * DAY);
    await db.appointment.create({ data: { tenantId: a, patientId: patients[4]!, startsAt: gone, endsAt: new Date(gone.getTime() + 30 * 60_000), status: "WAITLISTED" } });

    const list = await listWaitingList(a);
    expect(list.map((w) => w.patient.fullName)).toEqual(["Laila Morsi", "Mariam Zaki", "Hany Sobhy"]);
    expect(list[0]).toMatchObject({ id: old.id, doctor: { fullName: "Dr. Tarek Nabil" }, patient: { phone: "+201000000000" } });
    expect(await countWaitingList(a)).toBe(3);
    expect((await listWaitingList(a, { doctorId: doctor })).length).toBe(2);
    // Another clinic sees none of it.
    expect(await listWaitingList(b)).toEqual([]);
    expect(await countWaitingList(b)).toBe(0);

    const summary = await getAttentionSummary(a, reception, "RECEPTIONIST");
    expect(summary.items.find((i) => i.key === "waitingList")).toMatchObject({ count: 3, label: "3 on the waiting list", href: WAITING_LIST_HREF });
    expect((await getAttentionSummary(b, null, "RECEPTIONIST")).items.find((i) => i.key === "waitingList")).toBeUndefined();
  });

  it("books from the list: the asked-for time once it is free, or another free time", async () => {
    // Asked for a time that is taken: it cannot be given as it is.
    const taken = slot(3, 9);
    const holder = await book({ patientId: patients[1], doctorId: doctor, ...taken });
    const blocked = await book({ patientId: patients[2], doctorId: doctor, ...taken, waitlist: true });
    expect(blocked.json.appointment.status).toBe("WAITLISTED");
    expect((await transition(blocked.json.appointment.id, { status: "SCHEDULED" })).status).toBe(409);

    // Another free time takes them off the list (the reschedule form's path).
    const free = slot(3, 11);
    const moved = await move(blocked.json.appointment.id, { ...free, doctorId: doctor, askPatientToConfirm: false });
    expect(moved.status).toBe(200);
    expect(moved.json.appointment).toMatchObject({ status: "SCHEDULED", startsAt: free.startsAt });

    // The asked-for time itself, once nobody holds it.
    const again = await book({ patientId: patients[4], doctorId: doctor, ...taken, waitlist: true });
    expect((await transition(holder.json.appointment.id, { status: "CANCELLED", reason: "Patient called" })).status).toBe(200);
    const promoted = await transition(again.json.appointment.id, { status: "SCHEDULED" });
    expect(promoted.status).toBe(200);
    expect(promoted.json.appointment).toMatchObject({ status: "SCHEDULED", startsAt: taken.startsAt });
  });

  it("tells the desk once when a cancelled booking opens a time somebody is waiting for", async () => {
    const day = 7;
    const held = await book({ patientId: patients[0], doctorId: doctor, ...slot(day, 9) });
    // Two wait that day (one for this doctor, one for any); a third waits for another doctor and does not count.
    await book({ patientId: patients[1], doctorId: doctor, ...slot(day, 11), waitlist: true });
    await book({ patientId: patients[2], ...slot(day, 12), waitlist: true });
    await book({ patientId: patients[3], doctorId: doctor2, ...slot(day, 13), waitlist: true });

    expect((await transition(held.json.appointment.id, { status: "CANCELLED", reason: "Patient called" })).status).toBe(200);
    const notes = await opened(held.json.appointment.id, 1);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ title: "A time has opened on Mon 12 Apr: 2 waiting", href: WAITING_LIST_HREF, level: "INFO" });
    expect(notes[0]?.body).toContain("Dr. Tarek Nabil");
    // The owner, who cancelled it, is told as well: they know what they did, not who is waiting.
    expect(await db.notification.count({ where: { tenantId: a, userId: owner, kind: "WAITLIST_SLOT_OPEN", entityId: held.json.appointment.id } })).toBe(1);
  });

  it("says nothing when nobody waits that day, or when the booking held no time", async () => {
    const lonely = await book({ patientId: patients[0], doctorId: doctor, ...slot(8, 9) });
    await transition(lonely.json.appointment.id, { status: "CANCELLED", reason: "Patient called" });
    expect(await opened(lonely.json.appointment.id, 1)).toHaveLength(0);

    // Taking somebody off the list opens nothing for the others on it.
    const first = await book({ patientId: patients[1], doctorId: doctor, ...slot(9, 9), waitlist: true });
    await book({ patientId: patients[2], doctorId: doctor, ...slot(9, 10), waitlist: true });
    expect((await transition(first.json.appointment.id, { status: "CANCELLED", reason: "No longer needed" })).status).toBe(200);
    expect(await opened(first.json.appointment.id, 1)).toHaveLength(0);
  });

  it("tells the desk once when a booking is moved away from a day somebody is waiting for", async () => {
    const held = await book({ patientId: patients[0], doctorId: doctor, ...slot(14, 9) });
    await book({ patientId: patients[1], doctorId: doctor, ...slot(14, 11), waitlist: true });

    // A note edit moves nothing.
    expect((await move(held.json.appointment.id, { notes: "Bring the scan" })).status).toBe(200);
    expect(await opened(held.json.appointment.id, 1)).toHaveLength(0);

    const moved = await move(held.json.appointment.id, { ...slot(15, 9), askPatientToConfirm: false });
    expect(moved.status).toBe(200);
    const notes = await opened(held.json.appointment.id, 1);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.title).toBe("A time has opened on Mon 19 Apr: 1 waiting");
  });

  it("tells the desk once when a patient who did not come leaves time somebody is waiting for", async () => {
    const now = startedToday();
    const missed = await db.appointment.create({ data: { tenantId: a, patientId: patients[3]!, ...now, status: "SCHEDULED", statusChangedAt: new Date() } });
    await db.appointment.create({ data: { tenantId: a, patientId: patients[4]!, ...now, status: "WAITLISTED", statusChangedAt: new Date() } });

    expect((await transition(missed.id, { status: "NO_SHOW", reason: "Did not answer" })).status).toBe(200);
    const notes = await opened(missed.id, 1);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.title).toMatch(/^A time has opened on .+: 1 waiting$/);
  });
});
