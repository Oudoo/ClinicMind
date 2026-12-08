import type { AppointmentStatus, MessageDelivery, Prisma, UserRole } from "@prisma/client";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/rbac";
import { db, notDeleted } from "@/lib/db";
import { formatDateInTz, formatTimeInTz } from "@/lib/time";
import { netPaid } from "@/modules/finance/constants";
import { FinanceError } from "@/modules/finance/errors";
import { sendPatientMessage } from "@/modules/messaging/outbound";
import { isQuiet, readReminderSettings } from "@/modules/messaging/reminder-settings";
import { notify } from "@/modules/notifications/service";
import { patientWhen } from "./confirmation";
import { getTenantTimezone } from "./service";

/**
 * Deposits not paid yet.
 *
 * An appointment NEEDS A DEPOSIT when
 *  - its service asks for one (`Treatment.depositAmount` > 0). The service is
 *    the booking's own (`Appointment.treatmentId`: a lead's booking, an
 *    imported one, or one the desk chose) and, when the booking names none,
 *    the service of the work planned for it (the oldest live `Procedure` with
 *    `appointmentId` = the booking);
 *  - it is still ahead and live (Open or Confirmed: not on the waiting list,
 *    cancelled, missed or done);
 *  - the deposits recorded for it come to less than that amount: payments of
 *    kind DEPOSIT linked to the booking (`Payment.appointmentId`) or to the
 *    work planned for it (`Payment.procedureId`), voided ones aside, less
 *    what was refunded.
 * The DEPOSIT DUE is the difference. Nothing of this is stored: the badge on
 * the booking, the list of deposits to collect, the dashboard line, the job
 * and "Remind now" all read it here, so a payment recorded the usual way
 * takes the booking off every one of them at once.
 *
 * The patient is asked on WhatsApp, in their language, once when the booking
 * is made (the job's next pass, a few minutes after, so a deposit taken at the
 * desk while booking asks nothing) and once more a few days before the visit
 * while it is still unpaid. Each ask is stamped on the booking before it goes
 * (`depositRequestedAt`, `depositReminderSentAt`), so it goes once. As with
 * the visit reminders: never in the quiet hours, never to a patient who said
 * no to reminders or has no number, and with no channel connected the message
 * is written on the patient's conversation (delivery LOGGED) for the desk to
 * send. The desk is told once per booking (DEPOSIT_DUE) when it is that close
 * and still unpaid, whatever the patient could be sent.
 */

export const DEPOSIT_STATUSES: readonly AppointmentStatus[] = ["SCHEDULED", "CONFIRMED"];
export const DEPOSITS_HREF = "/dashboard/finance/deposits";
/** The desk may send one by hand this often per booking, and an automatic one keeps the same distance. */
export const REMIND_EVERY_HOURS = 12;
/** A booking made this recently is not asked yet: the desk may be taking the deposit as it books. */
export const REQUEST_GRACE_MINUTES = 10;
/** The second ask keeps this far from the first. */
const REMINDER_GAP_HOURS = 24;
/** Visits this close are counted apart at the top of the list page. */
export const SOON_DAYS = 3;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BATCH = 100;

/** The template key of each ask, as it is written on the message. */
export const DEPOSIT_TEMPLATE = { request: "appointment:deposit-request", reminder: "appointment:deposit-reminder" } as const;
const TEMPLATES: string[] = Object.values(DEPOSIT_TEMPLATE);
/** The audit entry that marks "the desk was told": a notification can be read away or switched off, this cannot. */
export const DEPOSIT_TOLD_ACTION = "appointment.deposit.due";

type Client = Prisma.TransactionClient;
type Money = { kind: string; amount: number };

/** What the service asks, what was paid of it and what is still due, from the money linked to the booking. */
export function depositPosition(asked: number | null | undefined, money: readonly Money[]): { asked: number; paid: number; due: number } {
  const want = Math.max(0, asked ?? 0);
  const deposits = netPaid(money.filter((m) => m.kind === "DEPOSIT"));
  // A refund gives back the other money paid for the same work first: a deposit stands for as much of it as is still held.
  const held = netPaid(money.filter((m) => m.kind === "DEPOSIT" || m.kind === "PAYMENT" || m.kind === "REFUND"));
  const paid = Math.max(0, Math.min(deposits, held));
  return { asked: want, paid, due: Math.max(0, want - paid) };
}

export interface AppointmentDeposit {
  appointmentId: string;
  treatmentId: string;
  /** The service's name, as the price list has it. */
  service: string;
  asked: number;
  paid: number;
  due: number;
  /** The work planned for the booking, when there is some: a deposit taken now goes towards it. */
  procedureId: string | null;
}

/**
 * The deposit of every upcoming live booking whose service asks for one (all
 * of them, or the ones among `ids`), paid or not: `due` > 0 is "needs a deposit".
 */
export async function loadDeposits(tenantId: string, opts: { now?: Date; ids?: readonly string[] } = {}, client: Client = db): Promise<Map<string, AppointmentDeposit>> {
  const out = new Map<string, AppointmentDeposit>();
  if (opts.ids && !opts.ids.length) return out;
  const bookings = await client.appointment.findMany({
    where: { tenantId, ...notDeleted, status: { in: [...DEPOSIT_STATUSES] }, startsAt: { gt: opts.now ?? new Date() }, ...(opts.ids ? { id: { in: [...opts.ids] } } : {}) },
    select: { id: true, treatmentId: true },
  });
  if (!bookings.length) return out;
  const planned = await client.procedure.findMany({
    where: { tenantId, ...notDeleted, status: { not: "CANCELLED" }, appointmentId: { in: bookings.map((b) => b.id) } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, appointmentId: true, treatmentId: true },
  });
  const workOf = new Map<string, { id: string; treatmentId: string }[]>();
  for (const p of planned) workOf.set(p.appointmentId!, [...(workOf.get(p.appointmentId!) ?? []), p]);
  const serviceOf = (b: { id: string; treatmentId: string | null }) => b.treatmentId ?? workOf.get(b.id)?.[0]?.treatmentId ?? null;

  const serviceIds = [...new Set(bookings.map(serviceOf).filter((id): id is string => Boolean(id)))];
  if (!serviceIds.length) return out;
  const services = new Map(
    (await client.treatment.findMany({ where: { tenantId, id: { in: serviceIds }, depositAmount: { gt: 0 } }, select: { id: true, name: true, depositAmount: true } })).map((t) => [t.id, t]),
  );
  const asking = bookings.filter((b) => services.has(serviceOf(b) ?? ""));
  if (!asking.length) return out;

  const workIds = asking.flatMap((b) => (workOf.get(b.id) ?? []).map((p) => p.id));
  const money = await client.payment.findMany({
    where: {
      tenantId,
      deletedAt: null,
      kind: { in: ["DEPOSIT", "PAYMENT", "REFUND"] },
      OR: [{ appointmentId: { in: asking.map((b) => b.id) } }, ...(workIds.length ? [{ procedureId: { in: workIds } }] : [])],
    },
    select: { kind: true, amount: true, appointmentId: true, procedureId: true },
  });
  for (const b of asking) {
    const service = services.get(serviceOf(b)!)!;
    const work = workOf.get(b.id) ?? [];
    const linked = money.filter((m) => m.appointmentId === b.id || (m.procedureId !== null && work.some((p) => p.id === m.procedureId)));
    out.set(b.id, {
      appointmentId: b.id,
      treatmentId: service.id,
      service: service.name,
      ...depositPosition(service.depositAmount, linked),
      procedureId: work.find((p) => p.treatmentId === service.id)?.id ?? null,
    });
  }
  return out;
}

/** The roles that see money on a booking (the same ones that see the patient's balance there). */
const seesDeposits = (role: UserRole) => can(role, "payments:write") || can(role, "finance:read");

/** Each booking's deposit still due, for a role that sees accounts (the rows as they are otherwise). */
export async function withDepositsDue<T extends { id: string }>(tenantId: string, role: UserRole, rows: T[], now: Date = new Date()): Promise<(T & { depositDue?: number })[]> {
  if (!rows.length || !seesDeposits(role)) return rows;
  const deposits = await loadDeposits(tenantId, { now, ids: rows.map((r) => r.id) });
  return rows.map((r) => {
    const due = deposits.get(r.id)?.due ?? 0;
    return due > 0 ? { ...r, depositDue: due } : r;
  });
}

// ── The list of deposits to collect ──────────────────────────────────────────

export interface DepositMessage {
  at: Date;
  delivery: MessageDelivery;
  /** Sent by a person with "Remind now" (the job's own otherwise). */
  byStaff: boolean;
}

/** The last deposit message of each booking, newest first per booking, failed ones included. */
async function lastMessages(tenantId: string, bookings: readonly { id: string; patientId: string }[], since: Date): Promise<Map<string, DepositMessage[]>> {
  const out = new Map<string, DepositMessage[]>();
  if (!bookings.length) return out;
  const ids = new Set(bookings.map((b) => b.id));
  const rows = await db.message.findMany({
    where: { tenantId, direction: "OUTBOUND", templateKey: { in: TEMPLATES }, createdAt: { gte: since }, conversation: { patientId: { in: [...new Set(bookings.map((b) => b.patientId))] } } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true, delivery: true, author: true, meta: true },
  });
  for (const m of rows) {
    const id = (m.meta as { appointmentId?: unknown } | null)?.appointmentId;
    if (typeof id !== "string" || !ids.has(id)) continue;
    out.set(id, [...(out.get(id) ?? []), { at: m.createdAt, delivery: m.delivery, byStaff: m.author === "HUMAN" }]);
  }
  return out;
}

/** Why no message can reach the patient, if none can. */
export type DepositBlock = "no_consent" | "no_number" | null;
const blockOf = (p: { reminderConsent: boolean; phone: string | null; whatsapp: string | null }): DepositBlock => (!p.reminderConsent ? "no_consent" : !(p.whatsapp ?? p.phone) ? "no_number" : null);

export interface DepositToCollect extends AppointmentDeposit {
  startsAt: Date;
  endsAt: Date;
  status: AppointmentStatus;
  patient: { id: string; fullName: string; phone: string | null };
  doctorName: string | null;
  blocked: DepositBlock;
  /** The last message about it, whoever sent it and however it went. */
  lastMessage: DepositMessage | null;
  /** When the desk may send the next one by hand (null: now). */
  remindAgainAt: Date | null;
}

export interface DepositsToCollect {
  timezone: string;
  rows: DepositToCollect[];
  count: number;
  totalDue: number;
  /** Visits within `SOON_DAYS` days. */
  soon: number;
}

/** A message that went (or was written on the conversation) this recently holds the next one. */
const heldUntil = (messages: readonly DepositMessage[] | undefined, now: Date): Date | null => {
  const last = messages?.find((m) => m.delivery !== "FAILED");
  if (!last) return null;
  const until = new Date(last.at.getTime() + REMIND_EVERY_HOURS * HOUR);
  return until > now ? until : null;
};

/** Upcoming bookings that need a deposit, the soonest first. */
export async function listDepositsToCollect(tenantId: string, now: Date = new Date()): Promise<DepositsToCollect> {
  const timezone = await getTenantTimezone(tenantId);
  const due = [...(await loadDeposits(tenantId, { now })).values()].filter((d) => d.due > 0);
  const bookings = due.length
    ? await db.appointment.findMany({
        where: { tenantId, id: { in: due.map((d) => d.appointmentId) } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          startsAt: true,
          endsAt: true,
          status: true,
          doctorId: true,
          patientId: true,
          createdAt: true,
          patient: { select: { id: true, fullName: true, phone: true, whatsapp: true, reminderConsent: true } },
        },
      })
    : [];
  const doctorIds = [...new Set(bookings.map((b) => b.doctorId).filter((id): id is string => Boolean(id)))];
  const doctors = new Map(
    (doctorIds.length ? await db.user.findMany({ where: { tenantId, id: { in: doctorIds } }, select: { id: true, fullName: true, email: true } }) : []).map((d) => [d.id, d.fullName ?? d.email]),
  );
  const oldest = bookings.reduce((t, b) => Math.min(t, b.createdAt.getTime()), now.getTime());
  const messages = await lastMessages(tenantId, bookings, new Date(oldest));
  const byId = new Map(due.map((d) => [d.appointmentId, d]));
  const rows = bookings.map((b): DepositToCollect => {
    const sent = messages.get(b.id);
    return {
      ...byId.get(b.id)!,
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      status: b.status,
      patient: { id: b.patient.id, fullName: b.patient.fullName, phone: b.patient.phone ?? b.patient.whatsapp },
      doctorName: b.doctorId ? (doctors.get(b.doctorId) ?? null) : null,
      blocked: blockOf(b.patient),
      lastMessage: sent?.[0] ?? null,
      remindAgainAt: heldUntil(sent, now),
    };
  });
  return {
    timezone,
    rows,
    count: rows.length,
    totalDue: rows.reduce((sum, r) => sum + r.due, 0),
    soon: rows.filter((r) => r.startsAt.getTime() - now.getTime() <= SOON_DAYS * DAY).length,
  };
}

/** How many upcoming bookings need a deposit, and how much that is (the dashboard's attention card). */
export async function countDepositsToCollect(tenantId: string, now: Date = new Date()): Promise<{ count: number; totalDue: number }> {
  const due = [...(await loadDeposits(tenantId, { now })).values()].filter((d) => d.due > 0);
  return { count: due.length, totalDue: due.reduce((sum, d) => sum + d.due, 0) };
}

// ── What the patient is sent ─────────────────────────────────────────────────

type Language = "ar" | "en";
const languageOf = (code: string | null | undefined): Language => (code === "en" ? "en" : "ar");
export type DepositStage = keyof typeof DEPOSIT_TEMPLATE;

/** The ask when the booking is made, or the one before the visit, in the patient's language; signed off as the instalment reminders are. */
export function depositMessage(input: {
  stage: DepositStage;
  language: Language;
  patientName: string;
  clinicName: string;
  clinicPhone: string | null;
  service: string;
  /** What is still due. */
  amount: number;
  /** Part of the deposit is already paid: the amount is the rest. */
  partPaid: boolean;
  startsAt: Date;
  timezone: string;
}): string {
  const first = input.patientName.trim().split(/\s+/)[0] || input.patientName;
  const when = patientWhen(input.startsAt, input.timezone, input.language);
  const amount = input.amount.toLocaleString("en-US");
  if (input.language === "ar") {
    const what = input.partPaid ? `باقي العربون ${amount} جنيه` : `عربون ${amount} جنيه`;
    const signOff = `تقدر تدفعه في ${input.clinicName}${input.clinicPhone ? ` أو تكلمنا على ${input.clinicPhone}` : ""}.`;
    // The service in «», as its name may be written in English.
    return input.stage === "request"
      ? `أهلاً ${first}، ميعادك يوم ${when} لـ«${input.service}» محتاج ${what}. من فضلك ادفعه علشان نثبت ميعادك. ${signOff}`
      : `أهلاً ${first}، بنفكرك إن ميعادك يوم ${when} لـ«${input.service}» لسه محتاج ${what}. من فضلك ادفعه علشان نثبت ميعادك. ${signOff}`;
  }
  const what = input.partPaid ? `the rest of its deposit, ${amount} EGP` : `a deposit of ${amount} EGP`;
  const signOff = `You can pay at ${input.clinicName}${input.clinicPhone ? `, or call us on ${input.clinicPhone}` : ""}.`;
  return input.stage === "request"
    ? `Hi ${first}, your appointment on ${when} for ${input.service} needs ${what}. Please pay it to keep your time. ${signOff}`
    : `Hi ${first}, a reminder: your appointment on ${when} for ${input.service} still needs ${what}. Please pay it to keep your time. ${signOff}`;
}

interface Sender {
  tenantId: string;
  clinicName: string;
  clinicPhone: string | null;
  timezone: string;
}

async function senderOf(tenantId: string, timezone: string): Promise<Sender> {
  const [tenant, clinic] = await Promise.all([
    db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
    db.clinic.findFirst({ where: { tenantId, ...notDeleted }, orderBy: { createdAt: "asc" }, select: { phone: true } }),
  ]);
  return { tenantId, clinicName: tenant?.name ?? "", clinicPhone: clinic?.phone ?? null, timezone };
}

function send(
  from: Sender,
  stage: DepositStage,
  booking: { id: string; startsAt: Date; patientId: string; patient: { fullName: string; language: string | null } },
  deposit: AppointmentDeposit,
  by: { id?: string | null } | null,
) {
  return sendPatientMessage(from.tenantId, {
    patientId: booking.patientId,
    body: depositMessage({
      stage,
      language: languageOf(booking.patient.language),
      patientName: booking.patient.fullName,
      clinicName: from.clinicName,
      clinicPhone: from.clinicPhone,
      service: deposit.service,
      amount: deposit.due,
      partPaid: deposit.paid > 0,
      startsAt: booking.startsAt,
      timezone: from.timezone,
    }),
    channel: "WHATSAPP",
    templateKey: DEPOSIT_TEMPLATE[stage],
    author: by ? "HUMAN" : "SYSTEM",
    authorId: by?.id ?? null,
    meta: { appointmentId: booking.id, kind: `deposit-${stage}`, due: deposit.due },
  });
}

// ── The job ──────────────────────────────────────────────────────────────────

export interface DepositSummary {
  tenants: number;
  /** Asks sent as the booking was made. */
  requested: number;
  /** Asks sent before the visit. */
  reminded: number;
  failed: number;
  /** Bookings the desk was told about. */
  flagged: number;
}

/** One pass for every active clinic (or one): the desk told of close unpaid deposits, then the patients asked. */
export async function sendDepositRequests(now: Date = new Date(), opts: { tenantId?: string } = {}): Promise<DepositSummary> {
  const summary: DepositSummary = { tenants: 0, requested: 0, reminded: 0, failed: 0, flagged: 0 };
  const tenants = await db.tenant.findMany({ where: { status: "ACTIVE", deletedAt: null, ...(opts.tenantId ? { id: opts.tenantId } : {}) }, select: { id: true } });
  for (const tenant of tenants) {
    summary.tenants += 1;
    const due = [...(await loadDeposits(tenant.id, { now })).values()].filter((d) => d.due > 0);
    if (!due.length) continue;
    const [settings, tz] = await Promise.all([readReminderSettings(tenant.id), getTenantTimezone(tenant.id)]);
    const byId = new Map(due.map((d) => [d.appointmentId, d]));
    const bookings = await db.appointment.findMany({
      where: { tenantId: tenant.id, id: { in: due.map((d) => d.appointmentId) }, patient: { deletedAt: null } },
      orderBy: { startsAt: "asc" },
      take: BATCH,
      select: {
        id: true,
        startsAt: true,
        createdAt: true,
        patientId: true,
        depositRequestedAt: true,
        depositReminderSentAt: true,
        patient: { select: { fullName: true, language: true, phone: true, whatsapp: true, reminderConsent: true } },
      },
    });
    const close = (b: { startsAt: Date }) => b.startsAt.getTime() - now.getTime() <= settings.depositReminderDays * DAY;

    summary.flagged += await tellDesk(tenant.id, tz, bookings.filter(close), byId);

    if (!settings.depositRequests || isQuiet(now, tz, settings)) continue;
    const from = await senderOf(tenant.id, tz);
    const messages = await lastMessages(tenant.id, bookings, new Date(now.getTime() - REMIND_EVERY_HOURS * HOUR));
    for (const b of bookings) {
      if (blockOf(b.patient)) continue;
      const stage: DepositStage | null = !b.depositRequestedAt
        ? b.createdAt.getTime() <= now.getTime() - REQUEST_GRACE_MINUTES * MIN
          ? "request"
          : null
        : !b.depositReminderSentAt && close(b) && b.depositRequestedAt.getTime() <= now.getTime() - REMINDER_GAP_HOURS * HOUR
          ? "reminder"
          : null;
      // One the desk sent by hand a few hours ago is the ask: the automatic one waits its turn.
      if (!stage || heldUntil(messages.get(b.id), now)) continue;
      // Claim first: the stamp is what makes each ask go once.
      const claimed = await db.appointment.updateMany({
        where: { id: b.id, tenantId: tenant.id, status: { in: [...DEPOSIT_STATUSES] }, ...(stage === "request" ? { depositRequestedAt: null } : { depositReminderSentAt: null }) },
        data: stage === "request" ? { depositRequestedAt: now } : { depositReminderSentAt: now },
      });
      if (!claimed.count) continue;
      try {
        const message = await send(from, stage, b, byId.get(b.id)!, null);
        if (message.delivery === "FAILED") summary.failed += 1;
        else if (stage === "request") summary.requested += 1;
        else summary.reminded += 1;
      } catch (err) {
        summary.failed += 1;
        console.error(`[appointments] the deposit ${stage} for appointment ${b.id} failed`, err);
      }
    }
  }
  return summary;
}

/** Reception and the owner hear once per booking that its deposit is still unpaid this close to the visit. */
async function tellDesk(tenantId: string, tz: string, bookings: readonly { id: string; startsAt: Date; patient: { fullName: string } }[], deposits: Map<string, AppointmentDeposit>): Promise<number> {
  if (!bookings.length) return 0;
  const told = new Set(
    (await db.auditLog.findMany({ where: { tenantId, entity: "Appointment", entityId: { in: bookings.map((b) => b.id) }, action: DEPOSIT_TOLD_ACTION }, select: { entityId: true } })).map((r) => r.entityId),
  );
  let flagged = 0;
  for (const b of bookings) {
    if (told.has(b.id)) continue;
    const deposit = deposits.get(b.id)!;
    // The mark first, so a pass that fails half way never tells twice.
    await audit({ tenantId, action: DEPOSIT_TOLD_ACTION, entity: "Appointment", entityId: b.id, after: { service: deposit.service, asked: deposit.asked, paid: deposit.paid, due: deposit.due } });
    await notify(tenantId, {
      kind: "DEPOSIT_DUE",
      level: "WARNING",
      title: `Deposit not paid: ${b.patient.fullName}`,
      body: `${deposit.service} on ${formatDateInTz(b.startsAt, tz, { weekday: "short", day: "2-digit", month: "short" })} at ${formatTimeInTz(b.startsAt, tz)} · ${deposit.due.toLocaleString("en-US")} EGP still to collect.`,
      href: DEPOSITS_HREF,
      entity: "Appointment",
      entityId: b.id,
      roles: ["RECEPTIONIST", "CLINIC_OWNER"],
    }).catch((err: unknown) => console.error("[appointments] could not tell the desk about an unpaid deposit", err));
    flagged += 1;
  }
  return flagged;
}

// ── Remind now ───────────────────────────────────────────────────────────────

export interface DepositActor {
  id?: string | null;
  email?: string | null;
  ip?: string | null;
}

/**
 * The desk sends the ask now: only for a booking that still needs a deposit,
 * not to a patient who said no or has no number, and once per booking in
 * `REMIND_EVERY_HOURS` hours (429 with the seconds left). Audited.
 */
export async function remindDepositNow(tenantId: string, appointmentId: string, actor: DepositActor = {}, now: Date = new Date()): Promise<{ delivery: MessageDelivery; conversationId: string }> {
  const booking = await db.appointment.findFirst({
    where: { id: appointmentId, tenantId, ...notDeleted },
    select: {
      id: true,
      startsAt: true,
      patientId: true,
      depositRequestedAt: true,
      patient: { select: { fullName: true, language: true, phone: true, whatsapp: true, reminderConsent: true } },
    },
  });
  if (!booking) throw new FinanceError(404, "not_found", `appointment ${appointmentId} not found in tenant`, { entity: "appointment" });
  const deposit = (await loadDeposits(tenantId, { now, ids: [booking.id] })).get(booking.id);
  if (!deposit || deposit.due <= 0) throw new FinanceError(409, "nothing_due", "no deposit is due", { message: "No deposit is due on this appointment any more." });
  const blocked = blockOf(booking.patient);
  if (blocked === "no_consent") throw new FinanceError(409, "no_consent", "the patient said no to reminders", { message: "The patient asked for no reminders: call them instead." });
  if (blocked === "no_number") throw new FinanceError(409, "no_phone", "no number", { message: "The patient has no WhatsApp or phone number." });
  const until = heldUntil((await lastMessages(tenantId, [booking], new Date(now.getTime() - REMIND_EVERY_HOURS * HOUR))).get(booking.id), now);
  const timezone = await getTenantTimezone(tenantId);
  if (until) {
    const retryAfterSeconds = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
    throw new FinanceError(429, "reminded_recently", "reminded less than 12 hours ago", {
      retryAfterSeconds,
      message: `The patient was reminded less than ${REMIND_EVERY_HOURS} hours ago. Try again after ${formatTimeInTz(until, timezone)}.`,
    });
  }
  // Asked by hand before the job got to it: that is the ask of when it was booked.
  const stage: DepositStage = booking.depositRequestedAt ? "reminder" : "request";
  if (stage === "request") await db.appointment.updateMany({ where: { id: booking.id, tenantId, depositRequestedAt: null }, data: { depositRequestedAt: now } });
  const sent = await send(await senderOf(tenantId, timezone), stage, booking, deposit, { id: actor.id ?? null });
  await audit({
    tenantId,
    actorId: actor.id,
    actorEmail: actor.email,
    ip: actor.ip,
    action: "appointment.deposit.remind",
    entity: "Appointment",
    entityId: booking.id,
    after: { service: deposit.service, due: deposit.due, delivery: sent.delivery },
  });
  return { delivery: sent.delivery, conversationId: sent.conversationId };
}
