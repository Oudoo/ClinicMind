import type { PaymentMethod } from "@prisma/client";
import type { SeedContext, SeedPatient } from "./index";
import { makeRandom } from "./util";
import { formatDateInTz, formatTimeInTz } from "../../src/lib/time";
import { DEPOSITS_HREF, DEPOSIT_TEMPLATE, DEPOSIT_TOLD_ACTION, REQUEST_GRACE_MINUTES, depositMessage, depositPosition, loadDeposits, type DepositStage } from "../../src/modules/appointments/deposits";
import { isQuiet, quietEndOn, readReminderSettings } from "../../src/modules/messaging/reminder-settings";
import { notify } from "../../src/modules/notifications/service";

/**
 * Deposits to collect: upcoming bookings for a service that asks for a
 * deposit, with nothing or only part of it paid, so the desk's list, the
 * "Deposit due" badge in the calendar and the dashboard line have something
 * to show.
 *
 * The finance step plans a few procedures on upcoming bookings and leaves
 * some of their deposits unpaid; how many depends on the day the seed runs.
 * `seedDeposits` (after it, before the receipts are numbered) makes it five
 * or six in all: it names the service on bookings of the coming twelve days
 * that have no planned work and no money yet, a patient each, spread over
 * the days, and takes a part payment on every second one. The others are
 * left unpaid on purpose.
 *
 * `seedDepositRequests` (after the consents) writes what the job would have
 * sent by now: the ask a few minutes after each booking was made, the second
 * ask for the visits within the clinic's reminder days, and the desk's
 * notification for those. A booking made too recently, or a patient who said
 * no to reminders, is left unasked.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TZ = "Africa/Cairo";
const WINDOW_DAYS = 12;
/** Bookings needing a deposit once this step is done, the finance step's included. */
const TARGET = 5;
/** At least this many are this step's own, so one of them is always part paid. */
const OWN_MIN = 2;
const LIVE = ["SCHEDULED", "CONFIRMED"] as const;

/** The deposit service a patient's booking would be for, by what they are treated for; none for the rest. */
const SERVICE_OF_TAG: Record<string, string> = { "hair-transplant": "hair-transplant", "hair-loss": "prp-hair", melasma: "pigmentation", pigmentation: "pigmentation" };
/** When too few of those have a booking ahead: the usual deposit service of each doctor's side. */
const SERVICE_OF_SIDE: Record<SeedPatient["doctorKind"], string> = { hair: "prp-hair", derm: "botox-fillers" };

const PART_METHODS: readonly (readonly [PaymentMethod, number])[] = [
  ["WALLET", 0.4],
  ["BANK_TRANSFER", 0.35],
  ["CARD", 0.25],
];
const METHOD_WORD: Partial<Record<PaymentMethod, string>> = { WALLET: "wallet", BANK_TRANSFER: "bank transfer", CARD: "card" };

export async function seedDeposits(ctx: SeedContext): Promise<void> {
  const { db, tenantId } = ctx;
  const r = makeRandom(6_161);
  const now = ctx.today;
  const reception = ctx.users.find((u) => u.role === "RECEPTIONIST") ?? ctx.users[0]!;
  const services = new Map((await db.treatment.findMany({ where: { tenantId, active: true, depositAmount: { gt: 0 } }, select: { id: true, key: true, name: true, depositAmount: true } })).map((t) => [t.key, t]));
  if (!services.size) return;

  const already = [...(await loadDeposits(tenantId, { now }, db)).values()].filter((d) => d.due > 0).length;
  const wanted = Math.max(OWN_MIN, TARGET - already);

  // Made at least a few hours ago (the job has had its pass), not in the next hours (it is still ahead when the pages are opened).
  const ahead = await db.appointment.findMany({
    where: {
      tenantId,
      deletedAt: null,
      status: { in: [...LIVE] },
      treatmentId: null,
      startsAt: { gt: new Date(now.getTime() + 20 * HOUR), lt: new Date(now.getTime() + WINDOW_DAYS * DAY) },
      createdAt: { lt: new Date(now.getTime() - 3 * HOUR) },
    },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    select: { id: true, patientId: true, kind: true, startsAt: true, createdAt: true },
  });
  const ids = ahead.map((a) => a.id);
  const [planned, money] = await Promise.all([
    db.procedure.findMany({ where: { tenantId, appointmentId: { in: ids } }, select: { appointmentId: true } }),
    db.payment.findMany({ where: { tenantId, appointmentId: { in: ids } }, select: { appointmentId: true } }),
  ]);
  const taken = new Set([...planned, ...money].map((x) => x.appointmentId));
  const patients = new Map(ctx.patients.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const free = ahead.filter((a) => {
    if (taken.has(a.id) || seen.has(a.patientId) || !patients.has(a.patientId)) return false;
    seen.add(a.patientId);
    return true;
  });
  // A transplant is booked as a procedure; any other visit of a transplant patient is for PRP.
  const fitting = (a: (typeof free)[number]) => {
    const key = SERVICE_OF_TAG[patients.get(a.patientId)!.tag];
    return services.get(key === "hair-transplant" && a.kind !== "PROCEDURE" ? "prp-hair" : (key ?? ""));
  };
  const fits = free.filter((a) => fitting(a));
  const pool = fits.length >= wanted ? fits : [...fits, ...free.filter((a) => !fitting(a) && services.has(SERVICE_OF_SIDE[patients.get(a.patientId)!.doctorKind]))].sort((x, y) => x.startsAt.getTime() - y.startsAt.getTime());
  // Spread over the window, the soonest first: one is always within the next days.
  const count = Math.min(wanted, pool.length);
  const chosen = Array.from({ length: count }, (_, i) => pool[count === 1 ? 0 : Math.floor((i * (pool.length - 1)) / (count - 1))]!);

  let part = 0;
  for (const [i, a] of chosen.entries()) {
    const service = fitting(a) ?? services.get(SERVICE_OF_SIDE[patients.get(a.patientId)!.doctorKind])!;
    await db.appointment.update({ where: { id: a.id }, data: { treatmentId: service.id } });
    if (i % 2 === 0) continue;
    // Part of it sent after the clinic asked: two fifths, in round hundreds.
    const amount = Math.max(100, Math.round((service.depositAmount! * 0.4) / 100) * 100);
    const method = r.weighted(PART_METHODS);
    const earliest = Math.max(a.createdAt.getTime() + 2 * HOUR, now.getTime() - 6 * DAY);
    const paidAt = new Date(Math.min(earliest + r.between(1, 20) * HOUR, now.getTime() - r.between(30, 240) * MIN));
    const reference = method === "BANK_TRANSFER" ? `TRF-${r.between(100_000, 999_999)}` : `POS-${r.between(10_000_000, 99_999_999)}`;
    const payment = await db.payment.create({
      data: { tenantId, patientId: a.patientId, appointmentId: a.id, kind: "DEPOSIT", method, amount, paidAt, reference, note: "Part of the deposit; the rest on the day", createdById: reception.id, createdAt: paidAt },
      select: { id: true },
    });
    await db.timelineEvent.create({
      data: { tenantId, patientId: a.patientId, kind: "PAYMENT", title: `Deposit — ${amount.toLocaleString("en-US")} EGP (${METHOD_WORD[method]})`, body: `Towards ${service.name} · Ref ${reference}`, refId: payment.id, occurredAt: paidAt },
    });
    part += 1;
  }
  console.log(`     deposits to collect: ${already} from planned work, ${chosen.length} more named (${part} part paid)`);
}

export async function seedDepositRequests(ctx: SeedContext): Promise<void> {
  const { db, tenantId } = ctx;
  const now = ctx.today;
  const [settings, tenant, clinic] = await Promise.all([
    readReminderSettings(tenantId),
    db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } }),
    db.clinic.findFirst({ where: { tenantId, deletedAt: null }, orderBy: { createdAt: "asc" }, select: { phone: true } }),
  ]);
  if (!settings.depositRequests) return;
  /** The job's pass a few minutes after `t`, or after the quiet hours `t` falls in. */
  const pass = (t: Date, minutes: number) => {
    const awake = !isQuiet(t, TZ, settings) ? t : quietEndOn(t, TZ, settings).getTime() > t.getTime() ? quietEndOn(t, TZ, settings) : quietEndOn(t, TZ, settings, 1);
    return new Date(awake.getTime() + minutes * MIN);
  };

  const deposits = [...(await loadDeposits(tenantId, { now }, db)).values()].filter((d) => d.due > 0);
  const bookings = await db.appointment.findMany({
    where: { tenantId, id: { in: deposits.map((d) => d.appointmentId) } },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      startsAt: true,
      createdAt: true,
      patient: { select: { id: true, fullName: true, language: true, phone: true, whatsapp: true, reminderConsent: true } },
    },
  });
  const byId = new Map(deposits.map((d) => [d.appointmentId, d]));
  const paid = await db.payment.findMany({
    where: { tenantId, deletedAt: null, kind: { in: ["DEPOSIT", "PAYMENT", "REFUND"] }, OR: [{ appointmentId: { in: bookings.map((b) => b.id) } }, { procedureId: { in: deposits.map((d) => d.procedureId).filter((id): id is string => Boolean(id)) } }] },
    select: { kind: true, amount: true, paidAt: true, appointmentId: true, procedureId: true },
  });

  let requested = 0;
  let reminded = 0;
  let told = 0;
  for (const [index, b] of bookings.entries()) {
    const deposit = byId.get(b.id)!;
    const p = b.patient;
    const dueAt = (t: Date) =>
      depositPosition(
        deposit.asked,
        paid.filter((m) => (m.appointmentId === b.id || (m.procedureId !== null && m.procedureId === deposit.procedureId)) && m.paidAt.getTime() <= t.getTime()),
      );
    const say = async (stage: DepositStage, at: Date) => {
      const position = dueAt(at);
      const body = depositMessage({
        stage,
        language: p.language === "en" ? "en" : "ar",
        patientName: p.fullName,
        clinicName: tenant.name,
        clinicPhone: clinic?.phone ?? null,
        service: deposit.service,
        amount: position.due,
        partPaid: position.paid > 0,
        startsAt: b.startsAt,
        timezone: TZ,
      });
      await write(p, at, body, DEPOSIT_TEMPLATE[stage], { appointmentId: b.id, kind: `deposit-${stage}`, due: position.due });
    };
    const close = b.startsAt.getTime() - now.getTime() <= settings.depositReminderDays * DAY;

    // The desk hears of a close one whatever the patient can be sent.
    if (close) {
      const at = new Date(Math.max(b.startsAt.getTime() - settings.depositReminderDays * DAY, b.createdAt.getTime()) + (4 + (index % 5)) * MIN);
      if (at.getTime() < now.getTime()) {
        await db.auditLog.create({ data: { tenantId, action: DEPOSIT_TOLD_ACTION, entity: "Appointment", entityId: b.id, after: { service: deposit.service, asked: deposit.asked, paid: deposit.paid, due: deposit.due }, createdAt: at } });
        const before = new Date();
        await notify(tenantId, {
          kind: "DEPOSIT_DUE",
          level: "WARNING",
          title: `Deposit not paid: ${p.fullName}`,
          body: `${deposit.service} on ${formatDateInTz(b.startsAt, TZ, { weekday: "short", day: "2-digit", month: "short" })} at ${formatTimeInTz(b.startsAt, TZ)} · ${deposit.due.toLocaleString("en-US")} EGP still to collect.`,
          href: DEPOSITS_HREF,
          entity: "Appointment",
          entityId: b.id,
          roles: ["RECEPTIONIST", "CLINIC_OWNER"],
        });
        await db.notification.updateMany({ where: { tenantId, kind: "DEPOSIT_DUE", entityId: b.id, createdAt: { gte: before } }, data: { createdAt: at } });
        told += 1;
      }
    }

    if (!p.reminderConsent || !(p.whatsapp ?? p.phone)) continue;
    const asked = pass(new Date(b.createdAt.getTime() + REQUEST_GRACE_MINUTES * MIN), 2 + (index % 4));
    if (asked.getTime() >= now.getTime() || dueAt(asked).due <= 0) continue;
    await say("request", asked);
    requested += 1;
    // Once more for a visit this close, a day or more after the first ask.
    const again = pass(new Date(Math.max(b.startsAt.getTime() - settings.depositReminderDays * DAY, asked.getTime() + DAY)), 3 + (index % 4));
    const second = close && again.getTime() < now.getTime() && dueAt(again).due > 0 ? again : null;
    if (second) {
      await say("reminder", second);
      reminded += 1;
    }
    await db.appointment.update({ where: { id: b.id }, data: { depositRequestedAt: asked, depositReminderSentAt: second } });
  }
  console.log(`     deposit requests: ${requested} asked, ${reminded} reminded, the desk told of ${told}`);

  /** One automatic WhatsApp message on the patient's thread, dated when the job sent it (no channel is connected: it is logged). */
  async function write(p: (typeof bookings)[number]["patient"], when: Date, body: string, templateKey: string, meta: { appointmentId: string; kind: string; due: number }) {
    const found = await db.conversation.findFirst({ where: { tenantId, patientId: p.id, channel: "WHATSAPP" }, orderBy: { updatedAt: "desc" }, select: { id: true, lastOutboundAt: true, updatedAt: true } });
    const conversation =
      found ??
      (await db.conversation.create({
        data: { tenantId, patientId: p.id, channel: "WHATSAPP", contactName: p.fullName, contactPhone: p.whatsapp ?? p.phone, locale: p.language, status: "WAITING_ON_PATIENT", createdAt: when, updatedAt: when },
        select: { id: true, lastOutboundAt: true, updatedAt: true },
      }));
    await db.message.create({ data: { tenantId, conversationId: conversation.id, direction: "OUTBOUND", body, author: "SYSTEM", delivery: "LOGGED", templateKey, meta, createdAt: when } });
    await db.conversation.update({
      where: { id: conversation.id },
      data: {
        lastOutboundAt: !conversation.lastOutboundAt || conversation.lastOutboundAt < when ? when : conversation.lastOutboundAt,
        updatedAt: conversation.updatedAt < when ? when : conversation.updatedAt,
      },
    });
  }
}
