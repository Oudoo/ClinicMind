/**
 * Deposits not paid yet, over the real services, route handlers and the test
 * database: which bookings need a deposit and how much is due (no deposit
 * service, unpaid, part paid, paid, voided, refunded, through planned work,
 * on the waiting list, cancelled, done, past); the list of deposits to
 * collect, the badge and the dashboard line; the job that asks the patient
 * once when the booking is made and once before the visit, never after it is
 * paid, never with the setting off, in the quiet hours or for a booking
 * stamped as an import writes it, and tells the desk once; "Remind now" with
 * its permission, its 12-hour limit and its audit entry; clinic isolation.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db, withTenant } from "@/lib/db";
import { zonedParts } from "@/lib/time";
import { POST as createAppointmentRoute } from "@/app/api/appointments/route";
import { PATCH as patchAppointmentRoute } from "@/app/api/appointments/[id]/route";
import { POST as transitionRoute } from "@/app/api/appointments/[id]/transition/route";
import { POST as remindRoute } from "@/app/api/appointments/[id]/deposit-reminder/route";
import { POST as paymentRoute } from "@/app/api/payments/route";
import {
  DEPOSITS_HREF,
  depositMessage,
  depositPosition,
  listDepositsToCollect,
  loadDeposits,
  REMIND_EVERY_HOURS,
  sendDepositRequests,
  withDepositsDue,
} from "@/modules/appointments/deposits";
import { DEFAULT_REMINDER_SETTINGS, saveReminderSettings, type ReminderSettings } from "@/modules/messaging/reminder-settings";
import { getAttentionSummary } from "@/modules/notifications/attention";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, runAsSystem, sessionCookieFor } from "@/test/db";

// The job is called directly below, as the scheduler calls it: across clinics.
runAsSystem();

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TZ = "Africa/Cairo";
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const json = async (res: Response) => ({ status: res.status, json: await res.json(), headers: res.headers });

describe("what is due of a deposit, and the words that ask for it", () => {
  it("the deposit asked, less the deposits still held", () => {
    expect(depositPosition(500, [])).toEqual({ asked: 500, paid: 0, due: 500 });
    expect(depositPosition(500, [{ kind: "DEPOSIT", amount: 200 }])).toEqual({ asked: 500, paid: 200, due: 300 });
    expect(depositPosition(500, [{ kind: "DEPOSIT", amount: 500 }])).toEqual({ asked: 500, paid: 500, due: 0 });
    // Two part deposits make it up; more than asked leaves nothing due.
    expect(depositPosition(500, [{ kind: "DEPOSIT", amount: 200 }, { kind: "DEPOSIT", amount: 400 }])).toEqual({ asked: 500, paid: 600, due: 0 });
    // Given back: due again.
    expect(depositPosition(500, [{ kind: "DEPOSIT", amount: 500 }, { kind: "REFUND", amount: 500 }])).toEqual({ asked: 500, paid: 0, due: 500 });
    expect(depositPosition(500, [{ kind: "DEPOSIT", amount: 500 }, { kind: "REFUND", amount: 200 }])).toEqual({ asked: 500, paid: 300, due: 200 });
    // A refund gives back the other money paid for the same work first.
    expect(depositPosition(500, [{ kind: "DEPOSIT", amount: 500 }, { kind: "PAYMENT", amount: 1_000 }, { kind: "REFUND", amount: 400 }])).toEqual({ asked: 500, paid: 500, due: 0 });
    // A plain payment or a consultation fee is not a deposit.
    expect(depositPosition(500, [{ kind: "PAYMENT", amount: 500 }, { kind: "CONSULTATION_FEE", amount: 300 }])).toEqual({ asked: 500, paid: 0, due: 500 });
    // A service that asks for none.
    expect(depositPosition(null, [])).toEqual({ asked: 0, paid: 0, due: 0 });
    expect(depositPosition(0, [{ kind: "DEPOSIT", amount: 100 }])).toEqual({ asked: 0, paid: 100, due: 0 });
  });

  it("asks in the patient's language, signed off with the clinic and its phone", () => {
    // 11:00 on the clinic clock, Wednesday 12 January 2028.
    const base = { patientName: "Mona Adel", clinicName: "Aura", clinicPhone: "+20 2 5550 0100", service: "Hair transplant", amount: 500, partPaid: false, startsAt: new Date("2028-01-12T09:00:00Z"), timezone: TZ };
    const request = depositMessage({ ...base, stage: "request", language: "en" });
    expect(request).toMatch(/^Hi Mona, your appointment on .*12 January at 11:00 am for Hair transplant needs a deposit of 500 EGP\. Please pay it to keep your time\. You can pay at Aura, or call us on \+20 2 5550 0100\.$/);
    const reminder = depositMessage({ ...base, stage: "reminder", language: "en", amount: 1_300, partPaid: true, clinicPhone: null });
    expect(reminder).toMatch(/^Hi Mona, a reminder: your appointment on .* still needs the rest of its deposit, 1,300 EGP\. Please pay it to keep your time\. You can pay at Aura\.$/);
    const arabic = depositMessage({ ...base, stage: "request", language: "ar", patientName: "هالة منصور", clinicName: "أورا" });
    expect(arabic).toContain("أهلاً هالة");
    expect(arabic).toContain("عربون 500 جنيه");
    expect(arabic).toContain("«Hair transplant»");
    expect(arabic).toContain("+20 2 5550 0100");
    expect(depositMessage({ ...base, stage: "reminder", language: "ar", partPaid: true })).toContain("باقي العربون 500 جنيه");
    // Plain words: no long dash anywhere.
    for (const text of [request, reminder, arabic]) expect(text).not.toContain("—");
  });
});

describe.skipIf(!dbTestsEnabled)("deposits not paid yet", () => {
  const created: string[] = [];

  /** A clinic with its desk, a service that asks for a 500 EGP deposit and one that asks for none; awake whenever the tests run. */
  async function clinic(name: string) {
    const tenant = await createTenant({ name });
    created.push(tenant.id);
    await db.clinic.updateMany({ where: { tenantId: tenant.id }, data: { phone: "+20 2 5550 0100" } });
    const [owner, reception, doctor] = await Promise.all([
      createUser({ tenantId: tenant.id, role: "CLINIC_OWNER", fullName: "Olfat Owner" }),
      createUser({ tenantId: tenant.id, role: "RECEPTIONIST", fullName: "Rania Desk" }),
      createUser({ tenantId: tenant.id, role: "DOCTOR", fullName: "Dr. Tarek Nabil" }),
    ]);
    const [transplant, check] = await Promise.all([
      db.treatment.create({ data: { tenantId: tenant.id, key: "hair-transplant", name: "Hair transplant", depositAmount: 500 } }),
      db.treatment.create({ data: { tenantId: tenant.id, key: "skin-check", name: "Skin check", depositAmount: null } }),
    ]);
    const id = tenant.id;
    const settings = (patch: Partial<ReminderSettings> = {}) => {
      // A one-hour quiet window twelve hours from now, so the clinic is awake whenever the tests run.
      const hour = zonedParts(new Date(), TZ).hour;
      const at = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;
      return saveReminderSettings(id, { ...DEFAULT_REMINDER_SETTINGS, quietStart: at(hour + 12), quietEnd: at(hour + 13), ...patch });
    };
    await settings();
    let n = 0;
    const patient = (fullName: string, data: { language?: string; whatsapp?: string | null; phone?: string | null; reminderConsent?: boolean } = {}) => {
      n += 1;
      return db.patient.create({ data: { tenantId: id, fullName, whatsapp: `+20100000${String(1000 + n)}`, language: "en", ...data } });
    };
    let booked = 0;
    /**
     * A booking `days` from now (an hour old unless said otherwise, so the job's grace has passed).
     * Each starts half an hour and a minute after the one before: a doctor holds one booking at a time.
     */
    const visit = (patientId: string, days: number, data: { treatmentId?: string | null; status?: "SCHEDULED" | "CONFIRMED" | "WAITLISTED" | "CANCELLED" | "COMPLETED" | "NO_SHOW"; createdAt?: Date; depositRequestedAt?: Date; depositReminderSentAt?: Date } = {}) => {
      const startsAt = new Date(Date.now() + days * DAY + booked * 31 * MIN);
      booked += 1;
      return db.appointment.create({
        data: { tenantId: id, patientId, doctorId: doctor.id, startsAt, endsAt: new Date(startsAt.getTime() + 30 * MIN), status: "SCHEDULED", treatmentId: transplant.id, createdAt: new Date(Date.now() - HOUR), ...data },
      });
    };
    const paid = (patientId: string, kind: "DEPOSIT" | "PAYMENT" | "REFUND", amount: number, link: { appointmentId?: string; procedureId?: string; deletedAt?: Date }) =>
      db.payment.create({ data: { tenantId: id, patientId, kind, amount, method: "CARD", paidAt: new Date(), ...link } });
    const messages = (patientId: string) => db.message.findMany({ where: { tenantId: id, conversation: { patientId } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return {
      id,
      owner,
      reception,
      doctor,
      transplant,
      check,
      ownerCookie: await sessionCookieFor(owner.id),
      receptionCookie: await sessionCookieFor(reception.id),
      doctorCookie: await sessionCookieFor(doctor.id),
      settings,
      patient,
      visit,
      paid,
      messages,
    };
  }

  const remind = (id: string, cookie?: string, headers?: Record<string, string>) => remindRoute(request(`/api/appointments/${id}/deposit-reminder`, { method: "POST", cookie, headers }), params(id)).then(json);

  afterAll(async () => {
    await deleteTenants(created);
  });

  describe("which bookings need one", () => {
    let c: Awaited<ReturnType<typeof clinic>>;
    const ids: Record<string, string> = {};

    beforeAll(async () => {
      c = await clinic("Deposits A");
      const [mona, karim, salma, nour] = await Promise.all([c.patient("Mona Adel"), c.patient("Karim Lotfy"), c.patient("Salma Hosny"), c.patient("Nour Sabry", { whatsapp: null, phone: "+201000002222" })]);
      const make = async (key: string, patientId: string, days: number, data: Parameters<typeof c.visit>[2] = {}) => {
        ids[key] = (await c.visit(patientId, days, data)).id;
        return ids[key]!;
      };
      await make("unpaid", mona.id, 6);
      await c.paid(karim.id, "DEPOSIT", 200, { appointmentId: await make("part", karim.id, 2, { status: "CONFIRMED" }) });
      await c.paid(salma.id, "DEPOSIT", 500, { appointmentId: await make("paid", salma.id, 3) });
      await c.paid(salma.id, "DEPOSIT", 500, { appointmentId: await make("voided", salma.id, 9), deletedAt: new Date() });
      const refunded = await make("refunded", nour.id, 12);
      await c.paid(nour.id, "DEPOSIT", 500, { appointmentId: refunded });
      await c.paid(nour.id, "REFUND", 500, { appointmentId: refunded });
      // A plain payment linked to the booking is not its deposit.
      await c.paid(mona.id, "PAYMENT", 500, { appointmentId: await make("otherMoney", mona.id, 15) });
      // No service on the booking: the work planned for it names the service, and holds the deposit.
      const planned = await make("planned", karim.id, 4, { treatmentId: null });
      const work = await db.procedure.create({ data: { tenantId: c.id, patientId: karim.id, treatmentId: c.transplant.id, appointmentId: planned, performedAt: new Date(Date.now() + 4 * DAY), price: 30_000 } });
      await c.paid(karim.id, "DEPOSIT", 150, { procedureId: work.id });
      ids.work = work.id;
      // Cancelled work names no service.
      const dropped = await make("droppedWork", mona.id, 5, { treatmentId: null });
      await db.procedure.create({ data: { tenantId: c.id, patientId: mona.id, treatmentId: c.transplant.id, appointmentId: dropped, performedAt: new Date(), price: 30_000, status: "CANCELLED" } });

      await make("noDepositService", mona.id, 7, { treatmentId: c.check.id });
      await make("noService", mona.id, 8, { treatmentId: null });
      await make("waitlisted", salma.id, 5, { status: "WAITLISTED" });
      await make("cancelled", salma.id, 5, { status: "CANCELLED" });
      await make("missed", salma.id, -2, { status: "NO_SHOW" });
      await make("done", salma.id, -3, { status: "COMPLETED" });
      // Still open in the diary, but its time has gone.
      await make("past", salma.id, -1);
    });

    it("an upcoming live booking whose service asks for a deposit that is not held in full", async () => {
      const deposits = await loadDeposits(c.id);
      const due = (key: string) => deposits.get(ids[key]!);
      expect(due("unpaid")).toMatchObject({ service: "Hair transplant", asked: 500, paid: 0, due: 500, procedureId: null });
      expect(due("part")).toMatchObject({ asked: 500, paid: 200, due: 300 });
      expect(due("paid")).toMatchObject({ asked: 500, paid: 500, due: 0 });
      expect(due("voided")).toMatchObject({ paid: 0, due: 500 });
      expect(due("refunded")).toMatchObject({ paid: 0, due: 500 });
      expect(due("otherMoney")).toMatchObject({ paid: 0, due: 500 });
      expect(due("planned")).toMatchObject({ service: "Hair transplant", asked: 500, paid: 150, due: 350, procedureId: ids.work });
      for (const key of ["droppedWork", "noDepositService", "noService", "waitlisted", "cancelled", "missed", "done", "past"]) expect(due(key), key).toBeUndefined();
      // Asked for some of them only: the same answers.
      const some = await loadDeposits(c.id, { ids: [ids.part!, ids.cancelled!] });
      expect([...some.keys()]).toEqual([ids.part]);
    });

    it("the list of deposits to collect: the soonest first, with what was asked, paid and is due", async () => {
      const list = await listDepositsToCollect(c.id);
      expect(list.rows.map((r) => [r.patient.fullName, r.asked, r.paid, r.due])).toEqual([
        ["Karim Lotfy", 500, 200, 300],
        ["Karim Lotfy", 500, 150, 350],
        ["Mona Adel", 500, 0, 500],
        ["Salma Hosny", 500, 0, 500],
        ["Nour Sabry", 500, 0, 500],
        ["Mona Adel", 500, 0, 500],
      ]);
      expect(list).toMatchObject({ timezone: TZ, count: 6, totalDue: 2_650, soon: 1 });
      expect(list.rows[0]).toMatchObject({ appointmentId: ids.part, status: "CONFIRMED", service: "Hair transplant", doctorName: "Dr. Tarek Nabil", blocked: null, lastMessage: null, remindAgainAt: null });
      // The phone when there is no WhatsApp number.
      expect(list.rows[4]!.patient.phone).toBe("+201000002222");
    });

    it("the badge on a booking for whoever sees accounts, and the dashboard line for whoever takes payments", async () => {
      const rows = [{ id: ids.unpaid! }, { id: ids.part! }, { id: ids.paid! }, { id: ids.waitlisted! }];
      expect(await withDepositsDue(c.id, "RECEPTIONIST", rows)).toEqual([{ id: ids.unpaid, depositDue: 500 }, { id: ids.part, depositDue: 300 }, { id: ids.paid }, { id: ids.waitlisted }]);
      expect(await withDepositsDue(c.id, "DOCTOR", rows)).toEqual(rows);

      const desk = (await getAttentionSummary(c.id, c.reception.id, "RECEPTIONIST")).items.find((i) => i.key === "depositsDue");
      expect(desk).toMatchObject({ count: 6, label: "6 deposits to collect", href: DEPOSITS_HREF, detail: "2,650 EGP not paid yet on upcoming appointments" });
      expect((await getAttentionSummary(c.id, c.doctor.id, "DOCTOR")).items.some((i) => i.key === "depositsDue")).toBe(false);
    });

    it("recording the deposit the usual way takes the booking off the list, with no other step", async () => {
      const unpaid = await db.appointment.findUniqueOrThrow({ where: { id: ids.unpaid! } });
      const res = await paymentRoute(request("/api/payments", { method: "POST", cookie: c.receptionCookie, body: { patientId: unpaid.patientId, kind: "DEPOSIT", method: "CARD", amount: 500, appointmentId: unpaid.id } })).then(json);
      expect(res.status).toBe(201);
      const list = await listDepositsToCollect(c.id);
      expect(list.rows.some((r) => r.appointmentId === unpaid.id)).toBe(false);
      expect(list).toMatchObject({ count: 5, totalDue: 2_150 });
      expect(await withDepositsDue(c.id, "RECEPTIONIST", [{ id: unpaid.id }])).toEqual([{ id: unpaid.id }]);
      // Nothing was written on the booking to make it so.
      expect(await db.appointment.findUniqueOrThrow({ where: { id: unpaid.id } })).toMatchObject({ depositRequestedAt: null, depositReminderSentAt: null, updatedAt: unpaid.updatedAt });
    });
  });

  describe("the job that asks the patient and tells the desk", () => {
    it("asks once when the booking is made and once more before the visit, never twice; the desk is told once", async () => {
      const c = await clinic("Deposits job");
      const now = new Date();
      const [mona, hala] = await Promise.all([c.patient("Mona Adel"), c.patient("هالة منصور", { language: "ar" })]);
      const first = await c.visit(mona.id, 10);
      // Made two minutes ago: the desk may still be taking the deposit.
      const fresh = await c.visit(hala.id, 20, { createdAt: new Date(now.getTime() - 2 * MIN) });

      expect(await sendDepositRequests(now, { tenantId: c.id })).toEqual({ tenants: 1, requested: 1, reminded: 0, failed: 0, flagged: 0 });
      const asked = await c.messages(mona.id);
      expect(asked).toHaveLength(1);
      // No channel is connected: the message is written on the conversation, not sent.
      expect(asked[0]).toMatchObject({ direction: "OUTBOUND", author: "SYSTEM", templateKey: "appointment:deposit-request", delivery: "LOGGED", meta: { appointmentId: first.id, kind: "deposit-request", due: 500 } });
      expect(asked[0]!.body).toContain("needs a deposit of 500 EGP. Please pay it to keep your time. You can pay at Deposits job, or call us on +20 2 5550 0100.");
      expect((await db.appointment.findUniqueOrThrow({ where: { id: first.id } })).depositRequestedAt).toEqual(now);
      expect(await c.messages(hala.id)).toHaveLength(0);

      // The next pass has nothing to do; a quarter of an hour later the fresh booking is asked, in Arabic.
      expect(await sendDepositRequests(new Date(now.getTime() + MIN), { tenantId: c.id })).toMatchObject({ requested: 0, reminded: 0 });
      expect(await sendDepositRequests(new Date(now.getTime() + 15 * MIN), { tenantId: c.id })).toMatchObject({ requested: 1, reminded: 0, flagged: 0 });
      const arabic = await c.messages(hala.id);
      expect(arabic).toHaveLength(1);
      expect(arabic[0]!.body).toContain("عربون 500 جنيه");

      // Three days before: too early for the second ask. Two days before (less an hour): it goes, and the desk is told.
      expect(await sendDepositRequests(new Date(now.getTime() + 7 * DAY), { tenantId: c.id })).toMatchObject({ requested: 0, reminded: 0, flagged: 0 });
      const close = new Date(now.getTime() + 8 * DAY + HOUR);
      expect(await sendDepositRequests(close, { tenantId: c.id })).toEqual({ tenants: 1, requested: 0, reminded: 1, failed: 0, flagged: 1 });
      const both = await c.messages(mona.id);
      expect(both.map((m) => m.templateKey)).toEqual(["appointment:deposit-request", "appointment:deposit-reminder"]);
      expect(both[1]!.body).toContain("a reminder: your appointment on");
      expect((await db.appointment.findUniqueOrThrow({ where: { id: first.id } })).depositReminderSentAt).toEqual(close);

      const notes = await db.notification.findMany({ where: { tenantId: c.id, kind: "DEPOSIT_DUE" } });
      expect(notes.map((n) => n.userId).sort()).toEqual([c.owner.id, c.reception.id].sort());
      expect(notes[0]).toMatchObject({ level: "WARNING", title: "Deposit not paid: Mona Adel", href: DEPOSITS_HREF, entity: "Appointment", entityId: first.id });
      expect(notes[0]!.body).toContain("500 EGP still to collect.");

      // Never a third ask, never a second note; the other booking is still far off.
      expect(await sendDepositRequests(new Date(close.getTime() + HOUR), { tenantId: c.id })).toEqual({ tenants: 1, requested: 0, reminded: 0, failed: 0, flagged: 0 });
      expect(await sendDepositRequests(new Date(close.getTime() + DAY), { tenantId: c.id })).toMatchObject({ requested: 0, reminded: 0, flagged: 0 });
      expect(await c.messages(mona.id)).toHaveLength(2);
      expect(await db.notification.count({ where: { tenantId: c.id, kind: "DEPOSIT_DUE" } })).toBe(2);
      expect((await c.messages(fresh.patientId)).length).toBe(1);

      // The list says when the patient was last asked, and that it was not sent.
      const row = (await listDepositsToCollect(c.id)).rows.find((r) => r.appointmentId === first.id)!;
      expect(row.lastMessage).toMatchObject({ delivery: "LOGGED", byStaff: false });
    });

    it("never after the deposit is paid; a part payment is asked for the rest", async () => {
      const c = await clinic("Deposits paid");
      const now = new Date();
      const [mona, karim] = await Promise.all([c.patient("Mona Adel"), c.patient("Karim Lotfy")]);
      const settled = await c.visit(mona.id, 1);
      const part = await c.visit(karim.id, 6);
      // Taken at the desk as the booking was made, the usual way.
      expect((await paymentRoute(request("/api/payments", { method: "POST", cookie: c.receptionCookie, body: { patientId: mona.id, kind: "DEPOSIT", method: "CARD", amount: 500, appointmentId: settled.id } }))).status).toBe(201);
      await c.paid(karim.id, "DEPOSIT", 200, { appointmentId: part.id });

      expect(await sendDepositRequests(now, { tenantId: c.id })).toEqual({ tenants: 1, requested: 1, reminded: 0, failed: 0, flagged: 0 });
      expect(await c.messages(mona.id)).toHaveLength(0);
      expect(await db.notification.count({ where: { tenantId: c.id, kind: "DEPOSIT_DUE" } })).toBe(0);
      expect((await c.messages(karim.id))[0]!.body).toContain("needs the rest of its deposit, 300 EGP.");

      // Paid in full before the second ask is due: no second ask, no note for the desk.
      await c.paid(karim.id, "DEPOSIT", 300, { appointmentId: part.id });
      expect(await sendDepositRequests(new Date(now.getTime() + 5 * DAY), { tenantId: c.id })).toEqual({ tenants: 1, requested: 0, reminded: 0, failed: 0, flagged: 0 });
      expect(await c.messages(karim.id)).toHaveLength(1);
      expect((await listDepositsToCollect(c.id)).count).toBe(0);
    });

    it("not with the setting off, not in the quiet hours; the desk is told all the same", async () => {
      const c = await clinic("Deposits off");
      const now = new Date();
      const mona = await c.patient("Mona Adel");
      const soon = await c.visit(mona.id, 1);

      await c.settings({ depositRequests: false });
      expect(await sendDepositRequests(now, { tenantId: c.id })).toEqual({ tenants: 1, requested: 0, reminded: 0, failed: 0, flagged: 1 });
      expect(await c.messages(mona.id)).toHaveLength(0);
      expect((await db.appointment.findUniqueOrThrow({ where: { id: soon.id } })).depositRequestedAt).toBeNull();

      // On again, but it is night on the clinic clock: it waits.
      const hour = zonedParts(now, TZ).hour;
      const at = (h: number) => `${String((h + 24) % 24).padStart(2, "0")}:00`;
      await c.settings({ quietStart: at(hour - 1), quietEnd: at(hour + 2) });
      expect(await sendDepositRequests(now, { tenantId: c.id })).toMatchObject({ requested: 0, reminded: 0, flagged: 0 });
      expect(await c.messages(mona.id)).toHaveLength(0);

      await c.settings();
      expect(await sendDepositRequests(now, { tenantId: c.id })).toMatchObject({ requested: 1, reminded: 0, flagged: 0 });
      expect(await c.messages(mona.id)).toHaveLength(1);

      // "Remind this many days before" moves the second ask and the desk's note.
      const karim = await c.patient("Karim Lotfy");
      const later = await c.visit(karim.id, 4, { depositRequestedAt: new Date(now.getTime() - 2 * DAY) });
      expect(await sendDepositRequests(now, { tenantId: c.id })).toMatchObject({ reminded: 0, flagged: 0 });
      await c.settings({ depositReminderDays: 5 });
      expect(await sendDepositRequests(now, { tenantId: c.id })).toMatchObject({ requested: 0, reminded: 1, flagged: 1 });
      expect((await c.messages(karim.id)).map((m) => m.meta)).toEqual([{ appointmentId: later.id, kind: "deposit-reminder", due: 500 }]);
    });

    it("never for a booking on the waiting list or cancelled, an imported one, a patient who said no or has no number", async () => {
      const c = await clinic("Deposits never");
      const now = new Date();
      const [waiting, gone, imported, refused, unreachable] = await Promise.all([
        c.patient("Mona Adel"),
        c.patient("Karim Lotfy"),
        c.patient("Salma Hosny"),
        c.patient("Nour Sabry", { reminderConsent: false }),
        c.patient("Hany Sobhy", { whatsapp: null, phone: null }),
      ]);
      const listed = await c.visit(waiting.id, 6, { status: "WAITLISTED" });
      await c.visit(gone.id, 6, { status: "CANCELLED" });
      // As the import writes a booking still ahead: both asks stamped as already made.
      const copied = await c.visit(imported.id, 1, { depositRequestedAt: new Date(now.getTime() - 3 * DAY), depositReminderSentAt: new Date(now.getTime() - 3 * DAY) });
      await c.visit(refused.id, 6);
      await c.visit(unreachable.id, 6);

      // The desk still hears about the imported one, which is tomorrow and unpaid.
      expect(await sendDepositRequests(now, { tenantId: c.id })).toEqual({ tenants: 1, requested: 0, reminded: 0, failed: 0, flagged: 1 });
      expect(await db.message.count({ where: { tenantId: c.id } })).toBe(0);
      const list = await listDepositsToCollect(c.id);
      expect(list.rows.map((r) => [r.patient.fullName, r.blocked])).toEqual([
        ["Salma Hosny", null],
        ["Nour Sabry", "no_consent"],
        ["Hany Sobhy", "no_number"],
      ]);
      expect(list.rows[0]!.appointmentId).toBe(copied.id);

      // Booked from the waiting list: now it needs the deposit, and the next pass asks.
      const booked = await transitionRoute(request(`/api/appointments/${listed.id}/transition`, { method: "POST", cookie: c.ownerCookie, body: { status: "SCHEDULED" } }), params(listed.id));
      expect(booked.status).toBe(200);
      expect(await sendDepositRequests(now, { tenantId: c.id })).toMatchObject({ requested: 1, reminded: 0 });
      expect((await c.messages(waiting.id)).map((m) => m.templateKey)).toEqual(["appointment:deposit-request"]);
    });

    it("a booking moved to another day is reminded again before the new day", async () => {
      const c = await clinic("Deposits moved");
      const mona = await c.patient("Mona Adel");
      const asked = new Date(Date.now() - 5 * DAY);
      const visit = await c.visit(mona.id, 1, { depositRequestedAt: asked, depositReminderSentAt: new Date(Date.now() - DAY) });
      // A Monday far ahead, inside the opening hours.
      const res = await patchAppointmentRoute(
        request(`/api/appointments/${visit.id}`, { method: "PATCH", cookie: c.ownerCookie, body: { startsAt: "2030-11-04T09:00:00.000Z", endsAt: "2030-11-04T09:30:00.000Z" } }),
        params(visit.id),
      );
      expect(res.status).toBe(200);
      expect(await db.appointment.findUniqueOrThrow({ where: { id: visit.id } })).toMatchObject({ depositRequestedAt: asked, depositReminderSentAt: null });
    });
  });

  describe("Remind now", () => {
    let c: Awaited<ReturnType<typeof clinic>>;
    let other: Awaited<ReturnType<typeof clinic>>;

    beforeAll(async () => {
      [c, other] = await Promise.all([clinic("Deposits desk"), clinic("Deposits other")]);
    });

    it("the desk asks now, once in twelve hours per booking, and it is written in the audit trail", async () => {
      const mona = await c.patient("Mona Adel");
      const visit = await c.visit(mona.id, 6, { createdAt: new Date() });

      const sent = await remind(visit.id, c.receptionCookie);
      expect(sent).toMatchObject({ status: 200, json: { delivery: "LOGGED" } });
      const [message] = await c.messages(mona.id);
      expect(message).toMatchObject({ author: "HUMAN", authorId: c.reception.id, templateKey: "appointment:deposit-request", delivery: "LOGGED", conversationId: sent.json.conversationId });
      // Asked by hand before the job got to it: that was the ask of when it was booked.
      expect((await db.appointment.findUniqueOrThrow({ where: { id: visit.id } })).depositRequestedAt).not.toBeNull();
      const entry = await db.auditLog.findFirstOrThrow({ where: { tenantId: c.id, action: "appointment.deposit.remind", entityId: visit.id } });
      expect(entry).toMatchObject({ actorId: c.reception.id, entity: "Appointment", after: { service: "Hair transplant", due: 500, delivery: "LOGGED" } });

      // Again at once, by anyone: refused, with how long to wait.
      const again = await remind(visit.id, c.ownerCookie);
      expect(again).toMatchObject({ status: 429, json: { error: "reminded_recently" } });
      expect(again.json.message).toMatch(/^The patient was reminded less than 12 hours ago\. Try again after \d\d:\d\d\.$/);
      const wait = Number(again.headers.get("Retry-After"));
      expect(wait).toBeGreaterThan(REMIND_EVERY_HOURS * 3_600 - 120);
      expect(wait).toBeLessThanOrEqual(REMIND_EVERY_HOURS * 3_600);
      expect(again.json.retryAfterSeconds).toBe(wait);
      expect(await c.messages(mona.id)).toHaveLength(1);
      expect(await db.auditLog.count({ where: { tenantId: c.id, action: "appointment.deposit.remind", entityId: visit.id } })).toBe(1);

      // The list shows who sent it and from when the desk may send again.
      const row = (await listDepositsToCollect(c.id)).rows.find((r) => r.appointmentId === visit.id)!;
      expect(row.lastMessage).toMatchObject({ byStaff: true, delivery: "LOGGED" });
      expect(row.remindAgainAt!.getTime()).toBe(message!.createdAt.getTime() + REMIND_EVERY_HOURS * HOUR);

      // The job keeps the same distance from the desk's message: its second ask, due tomorrow, waits.
      await db.appointment.update({ where: { id: visit.id }, data: { startsAt: new Date(Date.now() + DAY), endsAt: new Date(Date.now() + DAY + 30 * MIN), depositRequestedAt: new Date(Date.now() - 2 * DAY) } });
      expect(await sendDepositRequests(new Date(), { tenantId: c.id })).toMatchObject({ requested: 0, reminded: 0 });

      // Thirteen hours on, the desk may ask again: it is the reminder now.
      await db.message.update({ where: { id: message!.id }, data: { createdAt: new Date(Date.now() - 13 * HOUR) } });
      expect(await remind(visit.id, c.receptionCookie)).toMatchObject({ status: 200, json: { delivery: "LOGGED" } });
      expect((await c.messages(mona.id)).map((m) => m.templateKey)).toEqual(["appointment:deposit-request", "appointment:deposit-reminder"]);
    });

    it("only whoever takes payments, signed in, from the clinic's own pages", async () => {
      const karim = await c.patient("Karim Lotfy");
      const visit = await c.visit(karim.id, 6);
      expect((await remind(visit.id)).status).toBe(401);
      expect(await remind(visit.id, c.doctorCookie)).toMatchObject({ status: 403, json: { error: "forbidden" } });
      expect((await remind(visit.id, c.receptionCookie, { origin: "https://evil.example" })).status).toBe(403);
      expect(await c.messages(karim.id)).toHaveLength(0);
      expect((await db.appointment.findUniqueOrThrow({ where: { id: visit.id } })).depositRequestedAt).toBeNull();
    });

    it("refused when there is nothing to ask for, or nobody to ask", async () => {
      const [paid, waiting, refused, unreachable] = await Promise.all([
        c.patient("Salma Hosny"),
        c.patient("Nour Sabry"),
        c.patient("Hany Sobhy", { reminderConsent: false }),
        c.patient("Laila Morsi", { whatsapp: null, phone: null }),
      ]);
      const settled = await c.visit(paid.id, 6);
      await c.paid(paid.id, "DEPOSIT", 500, { appointmentId: settled.id });
      expect(await remind(settled.id, c.receptionCookie)).toMatchObject({ status: 409, json: { error: "nothing_due", message: "No deposit is due on this appointment any more." } });
      expect(await remind((await c.visit(waiting.id, 6, { status: "WAITLISTED" })).id, c.receptionCookie)).toMatchObject({ status: 409, json: { error: "nothing_due" } });
      expect(await remind((await c.visit(waiting.id, 7, { treatmentId: c.check.id })).id, c.receptionCookie)).toMatchObject({ status: 409, json: { error: "nothing_due" } });
      expect(await remind((await c.visit(refused.id, 6)).id, c.receptionCookie)).toMatchObject({ status: 409, json: { error: "no_consent" } });
      expect(await remind((await c.visit(unreachable.id, 6)).id, c.receptionCookie)).toMatchObject({ status: 409, json: { error: "no_phone" } });
      expect(await remind("no-such-appointment", c.receptionCookie)).toMatchObject({ status: 404, json: { error: "not_found" } });
      for (const p of [paid, waiting, refused, unreachable]) expect(await c.messages(p.id)).toHaveLength(0);
    });

    it("one clinic never sees, asks for or books against another's", async () => {
      const mona = await c.patient("Mona Adel");
      const theirs = await other.patient("Yara Fouad");
      const visit = await c.visit(mona.id, 6);
      const elsewhere = await other.visit(theirs.id, 3, { treatmentId: other.transplant.id });

      // The other clinic's owner cannot remind this clinic's patient: the booking does not exist for them.
      expect(await remind(visit.id, other.ownerCookie)).toMatchObject({ status: 404, json: { error: "not_found" } });
      expect(await c.messages(mona.id)).toHaveLength(0);
      expect(await db.auditLog.count({ where: { action: "appointment.deposit.remind", entityId: visit.id } })).toBe(0);
      expect((await db.appointment.findUniqueOrThrow({ where: { id: visit.id } })).depositRequestedAt).toBeNull();

      // Each list, badge and dashboard line holds its own clinic's bookings only.
      const mine = await listDepositsToCollect(c.id);
      const yours = await listDepositsToCollect(other.id);
      expect(mine.rows.some((r) => r.appointmentId === elsewhere.id)).toBe(false);
      expect(yours.rows.map((r) => r.appointmentId)).toEqual([elsewhere.id]);
      expect(await withDepositsDue(other.id, "CLINIC_OWNER", [{ id: visit.id }, { id: elsewhere.id }])).toEqual([{ id: visit.id }, { id: elsewhere.id, depositDue: 500 }]);
      expect((await getAttentionSummary(other.id, other.owner.id, "CLINIC_OWNER")).items.find((i) => i.key === "depositsDue")).toMatchObject({ count: 1 });

      // The job run for one clinic writes nothing in the other.
      const before = await db.message.count({ where: { tenantId: c.id } });
      expect(await sendDepositRequests(new Date(), { tenantId: other.id })).toMatchObject({ tenants: 1, requested: 1 });
      expect(await db.message.count({ where: { tenantId: c.id } })).toBe(before);
      expect((await db.appointment.findUniqueOrThrow({ where: { id: visit.id } })).depositRequestedAt).toBeNull();

      // A deposit recorded in one clinic cannot name the other's booking.
      const crossed = await paymentRoute(request("/api/payments", { method: "POST", cookie: other.ownerCookie, body: { patientId: theirs.id, kind: "DEPOSIT", method: "CARD", amount: 500, appointmentId: visit.id } }));
      expect(crossed.status).toBe(404);
      // Read as this clinic: the request above left the other clinic's scope behind, and row-level security hides this booking from it.
      expect((await withTenant(c.id, () => loadDeposits(c.id, { ids: [visit.id] }))).get(visit.id)).toMatchObject({ paid: 0, due: 500 });

      // Nor can a booking name the other clinic's service.
      const booking = await createAppointmentRoute(
        request("/api/appointments", {
          method: "POST",
          cookie: other.ownerCookie,
          body: { patientId: theirs.id, doctorId: other.doctor.id, startsAt: "2030-11-04T09:00:00.000Z", endsAt: "2030-11-04T09:30:00.000Z", treatmentId: c.transplant.id },
        }),
      );
      expect(booking.status).toBe(404);
      const own = await createAppointmentRoute(
        request("/api/appointments", {
          method: "POST",
          cookie: other.ownerCookie,
          body: { patientId: theirs.id, doctorId: other.doctor.id, startsAt: "2030-11-04T09:00:00.000Z", endsAt: "2030-11-04T09:30:00.000Z", treatmentId: other.transplant.id },
        }),
      ).then(json);
      expect(own.status).toBe(201);
      expect((await loadDeposits(other.id, { ids: [own.json.appointment.id] })).get(own.json.appointment.id)).toMatchObject({ service: "Hair transplant", due: 500 });
    });
  });
});
