import type { Prisma, UserRole } from "@prisma/client";
import { db, notDeleted } from "@/lib/db";
import { can, type Permission } from "@/lib/auth/rbac";
import { dateKeyInTz, endOfDayInTz, formatDateInTz, formatDateTimeInTz, formatTimeInTz, isSameDayInTz, startOfDayInTz } from "@/lib/time";
import { countDepositsToCollect, DEPOSITS_HREF } from "@/modules/appointments/deposits";
import { getTenantTimezone, WAITING_LIST_HREF } from "@/modules/appointments/service";
import { lowStockCounts } from "@/modules/inventory/service";
import { isHiddenPath } from "@/modules/clinic-modules/registry";
import { readHiddenModules } from "@/modules/clinic-modules/service";

/**
 * "Needs attention now": the handful of counts a person should act on before
 * anything else, with a link each. Rendered by the overview card and returned
 * by GET /api/notifications/attention. Role-aware: an owner sees the clinic,
 * a doctor their own escalations and drafts, the desk the queue it works.
 */
export type AttentionKey = "late" | "staleShift" | "escalations" | "followUps" | "reviewPending" | "noShows" | "depositsDue" | "waitingList" | "lowStock" | "intake" | "unread";
export type AttentionTone = "default" | "warning" | "danger";

export interface AttentionItem {
  key: AttentionKey;
  count: number;
  /** e.g. "2 open escalations" */
  label: string;
  /** One line of explanation, e.g. "1 not yet acknowledged · oldest target 14:30" */
  detail: string;
  href: string;
  tone: AttentionTone;
  /** Set for escalations: the oldest target time and whether it already passed. */
  due?: { at: string; overdue: boolean };
}

export interface AttentionSummary {
  items: AttentionItem[];
  /** Sum of the counts shown. 0 means "Nothing waiting". */
  total: number;
  timezone: string;
  generatedAt: string;
}

export const REVIEW_PENDING_AFTER_HOURS = 24;

const ALL_KEYS: readonly AttentionKey[] = ["late", "staleShift", "escalations", "followUps", "reviewPending", "noShows", "depositsDue", "waitingList", "lowStock", "intake", "unread"];

const SCOPES: Record<UserRole, readonly AttentionKey[]> = {
  SUPER_ADMIN: ALL_KEYS,
  CLINIC_OWNER: ALL_KEYS,
  // Clinicians: what blocks their own patients and their own signatures.
  DOCTOR: ["escalations", "reviewPending", "waitingList", "lowStock", "unread"],
  NURSE: ["late", "staleShift", "escalations", "followUps", "depositsDue", "waitingList", "lowStock", "intake", "unread"],
  // The desk: who is late, its own drawer, then the follow-up queue, no-shows, deposits to collect, the waiting list, supplies running low and onboarding forms.
  RECEPTIONIST: ["late", "staleShift", "followUps", "noShows", "depositsDue", "waitingList", "lowStock", "intake", "unread"],
  ASSISTANT: ["waitingList", "unread"],
};

/** Lines that follow a permission, whatever the role's list says: the page they open asks for the same one. */
const NEEDS: Partial<Record<AttentionKey, Permission>> = { waitingList: "appointments:read", depositsDue: "payments:write", lowStock: "inventory:read" };

/** Which lines a role sees, in display order. */
export function attentionKeysFor(role: UserRole): readonly AttentionKey[] {
  return (SCOPES[role] ?? ["unread"]).filter((key) => {
    const permission = NEEDS[key];
    return !permission || can(role, permission);
  });
}

/** Roles whose escalation and draft counts are limited to rows assigned to them. */
export function attentionIsPersonal(role: UserRole): boolean {
  return role === "DOCTOR";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function getAttentionSummary(
  tenantId: string,
  userId: string | null,
  role: UserRole,
  now: Date = new Date(),
): Promise<AttentionSummary> {
  const keys = attentionKeysFor(role);
  const personal = attentionIsPersonal(role);
  const timezone = await getTenantTimezone(tenantId);
  const dayStart = startOfDayInTz(now, timezone);
  const dayEnd = endOfDayInTz(now, timezone);
  const reviewCutoff = new Date(now.getTime() - REVIEW_PENDING_AFTER_HOURS * 3_600_000);
  const want = (k: AttentionKey) => keys.includes(k);

  const escalationWhere: Prisma.EscalationWhereInput = {
    tenantId,
    status: { in: ["OPEN", "ACKNOWLEDGED"] },
    ...(personal && userId ? { assignedToId: userId } : {}),
  };
  const followUpWhere: Prisma.LeadFollowUpWhereInput = { tenantId, doneAt: null, dueAt: { lt: now }, lead: { ...notDeleted } };
  const reviewWhere: Prisma.ConsultationWhereInput = {
    tenantId,
    status: "PENDING_REVIEW",
    createdAt: { lt: reviewCutoff },
    ...(personal && userId ? { doctorId: userId } : {}),
  };
  // From today on, as the calendar's waiting list counts it; a clinician sees the people waiting for them.
  const waitingWhere: Prisma.AppointmentWhereInput = {
    tenantId,
    ...notDeleted,
    status: "WAITLISTED",
    startsAt: { gte: dayStart },
    ...(personal && userId ? { doctorId: userId } : {}),
  };
  const noShowWhere: Prisma.AppointmentWhereInput = { tenantId, ...notDeleted, status: "NO_SHOW", startsAt: { gte: dayStart, lte: dayEnd } };

  // Booked today, the start passed a minute ago or more, not arrived: the same "late" as the schedule.
  const lateWhere: Prisma.AppointmentWhereInput = { tenantId, ...notDeleted, status: { in: ["SCHEDULED", "CONFIRMED"] }, startsAt: { gte: dayStart, lte: new Date(now.getTime() - 60_000) } };

  const [late, staleShift, stock] = await Promise.all([
    want("late") ? db.appointment.findMany({ where: lateWhere, orderBy: { startsAt: "asc" }, take: 20, select: { startsAt: true, patient: { select: { fullName: true } } } }) : [],
    // The person's own drawer left open from an earlier day: no cash is taken until it is closed.
    want("staleShift") && userId ? db.cashShift.findFirst({ where: { tenantId, userId, status: "OPEN", openedAt: { lt: dayStart } }, select: { openedAt: true } }) : null,
    want("lowStock") ? lowStockCounts(tenantId) : null,
  ]);

  // The same count as the page it opens: upcoming bookings whose deposit is not paid in full.
  const deposits = want("depositsDue") ? await countDepositsToCollect(tenantId, now) : { count: 0, totalDue: 0 };

  const [waitingList, longestWait] = await Promise.all([
    want("waitingList") ? db.appointment.count({ where: waitingWhere }) : 0,
    want("waitingList") ? db.appointment.findFirst({ where: waitingWhere, orderBy: { createdAt: "asc" }, select: { createdAt: true } }) : null,
  ]);

  const [escalations, unacknowledged, oldestEscalation, followUps, oldestFollowUp, reviewPending, noShows, intake, unread, critical] =
    await Promise.all([
      want("escalations") ? db.escalation.count({ where: escalationWhere }) : 0,
      want("escalations") ? db.escalation.count({ where: { ...escalationWhere, status: "OPEN" } }) : 0,
      want("escalations")
        ? db.escalation.findFirst({ where: escalationWhere, orderBy: { dueAt: "asc" }, select: { dueAt: true } })
        : null,
      want("followUps") ? db.leadFollowUp.count({ where: followUpWhere }) : 0,
      want("followUps")
        ? db.leadFollowUp.findFirst({ where: followUpWhere, orderBy: { dueAt: "asc" }, select: { dueAt: true } })
        : null,
      want("reviewPending") ? db.consultation.count({ where: reviewWhere }) : 0,
      want("noShows") ? db.appointment.count({ where: noShowWhere }) : 0,
      want("intake") ? db.intakeSubmission.count({ where: { tenantId, status: "PENDING" } }) : 0,
      want("unread") && userId ? db.notification.count({ where: { tenantId, userId, readAt: null } }) : 0,
      want("unread") && userId ? db.notification.count({ where: { tenantId, userId, readAt: null, level: "CRITICAL" } }) : 0,
    ]);

  const items: AttentionItem[] = [];
  for (const key of keys) {
    switch (key) {
      case "late": {
        if (!late.length) break;
        const names = late.slice(0, 3).map((a) => `${a.patient.fullName} (${formatTimeInTz(a.startsAt, timezone)})`);
        items.push({
          key,
          count: late.length,
          label: plural(late.length, "patient late", "patients late"),
          detail: `${names.join(" · ")}${late.length > 3 ? ` · ${late.length - 3} more` : ""}: not arrived yet`,
          href: "/dashboard/appointments?view=day",
          tone: "warning",
        });
        break;
      }
      case "staleShift": {
        if (!staleShift) break;
        items.push({
          key,
          count: 1,
          label: "Your cash shift is still open",
          detail: `opened ${formatDateInTz(staleShift.openedAt, timezone)}: close it before taking cash today`,
          href: "/dashboard/finance/cash",
          tone: "danger",
        });
        break;
      }
      case "escalations": {
        if (!escalations) break;
        const due = oldestEscalation?.dueAt ?? null;
        const overdue = Boolean(due && due.getTime() < now.getTime());
        const when = due ? (isSameDayInTz(due, now, timezone) ? formatTimeInTz(due, timezone) : formatDateTimeInTz(due, timezone)) : null;
        items.push({
          key,
          count: escalations,
          label: plural(escalations, personal ? "escalation assigned to you" : "open escalation"),
          detail: `${unacknowledged} not yet acknowledged${when ? ` · oldest target ${when}${overdue ? " (overdue)" : ""}` : ""}`,
          href: "/dashboard/concierge",
          tone: overdue ? "danger" : "warning",
          ...(due ? { due: { at: due.toISOString(), overdue } } : {}),
        });
        break;
      }
      case "followUps": {
        if (!followUps) break;
        const oldest = oldestFollowUp?.dueAt ?? null;
        items.push({
          key,
          count: followUps,
          label: plural(followUps, "follow-up overdue", "follow-ups overdue"),
          detail: oldest ? `due and not done · oldest was due ${formatDateInTz(oldest, timezone)}` : "due and not done",
          href: "/dashboard/leads?tab=follow-ups",
          tone: "warning",
        });
        break;
      }
      case "reviewPending": {
        if (!reviewPending) break;
        items.push({
          key,
          count: reviewPending,
          label: plural(reviewPending, personal ? "draft of yours awaiting signature" : "consultation awaiting signature", personal ? "drafts of yours awaiting signature" : "consultations awaiting signature"),
          detail: `waiting more than ${REVIEW_PENDING_AFTER_HOURS} h to be signed`,
          href: "/dashboard/consultations",
          tone: "warning",
        });
        break;
      }
      case "noShows": {
        if (!noShows) break;
        items.push({
          key,
          count: noShows,
          label: plural(noShows, "no-show today", "no-shows today"),
          detail: "patients to call back and rebook",
          href: `/dashboard/appointments?date=${dateKeyInTz(now, timezone)}`,
          tone: "warning",
        });
        break;
      }
      case "depositsDue": {
        if (!deposits.count) break;
        items.push({
          key,
          count: deposits.count,
          label: plural(deposits.count, "deposit to collect", "deposits to collect"),
          detail: `${deposits.totalDue.toLocaleString("en-US")} EGP not paid yet on upcoming appointments`,
          href: DEPOSITS_HREF,
          tone: "warning",
        });
        break;
      }
      case "waitingList": {
        if (!waitingList) break;
        const days = longestWait ? Math.floor((now.getTime() - longestWait.createdAt.getTime()) / 86_400_000) : 0;
        items.push({
          key,
          count: waitingList,
          label: `${waitingList} on the waiting list`,
          detail: days > 0 ? `waiting for a time · the longest for ${plural(days, "day")}` : "waiting for a time to open",
          href: personal && userId ? `${WAITING_LIST_HREF}&doctorId=${userId}` : WAITING_LIST_HREF,
          tone: "default",
        });
        break;
      }
      case "intake": {
        if (!intake) break;
        items.push({
          key,
          count: intake,
          label: plural(intake, "onboarding submission pending", "onboarding submissions pending"),
          detail: "forms to accept into the registry or reject",
          href: "/dashboard/patients/intake",
          tone: "default",
        });
        break;
      }
      case "lowStock": {
        if (!stock?.low) break;
        items.push({
          key,
          count: stock.low,
          label: plural(stock.low, "item low on stock", "items low on stock"),
          detail: stock.out ? `${stock.out === stock.low ? (stock.out === 1 ? "it has" : "all have") : `${stock.out} of them ${stock.out === 1 ? "has" : "have"}`} run out: time to reorder` : "at or below their alarm level: time to reorder",
          href: "/dashboard/finance/inventory?filter=low",
          tone: stock.out ? "danger" : "warning",
        });
        break;
      }
      case "unread": {
        if (!unread) break;
        items.push({
          key,
          count: unread,
          label: plural(unread, "unread notification"),
          detail: critical ? `${plural(critical, "critical alert")} among them` : "waiting in your bell",
          href: "/dashboard/notifications",
          tone: critical ? "danger" : "default",
        });
        break;
      }
    }
  }

  // A line that leads to a module the clinic switched off is not shown: there is nowhere to act on it.
  const hidden = await readHiddenModules(tenantId);
  const open = hidden.length ? items.filter((item) => !isHiddenPath(item.href, hidden)) : items;

  return {
    items: open.slice(0, 8),
    total: open.reduce((sum, i) => sum + i.count, 0),
    timezone,
    generatedAt: now.toISOString(),
  };
}
