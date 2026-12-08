import type { NotificationKind, NotificationLevel } from "@prisma/client";

/**
 * Notification vocabulary shared by the server (service, jobs, seed) and the
 * browser (bell, list, preferences form). This file imports nothing that
 * touches the database so client components can use it; service.ts re-exports
 * the constants so the module contract `KIND_LABELS` / `NOTIFICATION_KINDS` /
 * `EMAIL_DEFAULT_ON` from "@/modules/notifications/service" keeps working.
 */

export const NOTIFICATION_KINDS = [
  "BOOKING_CREATED",
  "BOOKING_CANCELLED",
  "BOOKING_CONFLICT",
  "BOOKING_UNCONFIRMED",
  "NO_SHOW",
  "REVIEW_PENDING",
  "ESCALATION",
  "FOLLOW_UP_OVERDUE",
  "INTAKE_SUBMITTED",
  "LEAD_NEW",
  "MESSAGE_INBOUND",
  "CHECK_IN_ANSWERED",
  "PAYMENT_RECORDED",
  "ALERT_RULE",
  "WEEKLY_BRIEF",
  "SAFETY_OVERRIDE",
  "AI_REVIEW",
  "QUOTE_ANSWERED",
  "INSTALMENT_OVERDUE",
  "LAB_ORDER_LATE",
  "LAB_RESULT_IN",
  "STOCK_LOW",
  "WAITLIST_SLOT_OPEN",
  "DEPOSIT_DUE",
  "SYSTEM",
] as const satisfies readonly NotificationKind[];

export const NOTIFICATION_LEVELS = ["INFO", "WARNING", "CRITICAL"] as const satisfies readonly NotificationLevel[];

export const KIND_LABELS: Record<NotificationKind, string> = {
  BOOKING_CREATED: "New booking",
  BOOKING_CANCELLED: "Cancellation",
  BOOKING_CONFLICT: "Double booking refused",
  BOOKING_UNCONFIRMED: "Visits not confirmed",
  NO_SHOW: "No-show",
  REVIEW_PENDING: "Consultation awaiting signature",
  ESCALATION: "Escalation (patient at risk)",
  FOLLOW_UP_OVERDUE: "Follow-up overdue",
  INTAKE_SUBMITTED: "Onboarding form submitted",
  LEAD_NEW: "New lead",
  MESSAGE_INBOUND: "New message from a patient",
  CHECK_IN_ANSWERED: "Check-in answered",
  PAYMENT_RECORDED: "Payment recorded",
  ALERT_RULE: "Metric alert",
  WEEKLY_BRIEF: "Weekly brief",
  SAFETY_OVERRIDE: "Prescribing safety override",
  AI_REVIEW: "Monthly AI review",
  QUOTE_ANSWERED: "Treatment plan answered",
  INSTALMENT_OVERDUE: "Instalment overdue",
  LAB_ORDER_LATE: "Lab result late",
  LAB_RESULT_IN: "Lab result in",
  STOCK_LOW: "Stock low",
  WAITLIST_SLOT_OPEN: "A time opened for the waiting list",
  DEPOSIT_DUE: "Deposit not paid yet",
  SYSTEM: "System",
};

/** One line under each kind in the preferences matrix: what triggers it. */
export const KIND_HINTS: Record<NotificationKind, string> = {
  BOOKING_CREATED: "An appointment is booked by the desk, the website or the AI receptionist.",
  BOOKING_CANCELLED: "A patient or the desk cancels an appointment.",
  BOOKING_CONFLICT: "A booking was refused because the slot or the room was taken.",
  BOOKING_UNCONFIRMED: "The day before, the visits of the next open day still unconfirmed, to call.",
  NO_SHOW: "A patient is marked as a no-show.",
  REVIEW_PENDING: "A consultation draft has waited more than 24 hours for your signature.",
  ESCALATION: "A concierge check-in or a lead follow-up needs a human now.",
  FOLLOW_UP_OVERDUE: "A lead follow-up passed its due time without being done.",
  INTAKE_SUBMITTED: "A patient submitted the onboarding form.",
  LEAD_NEW: "A new lead arrived from a campaign, a call or a message.",
  MESSAGE_INBOUND: "A patient wrote to the clinic inbox.",
  CHECK_IN_ANSWERED: "A patient answered a post-procedure check-in.",
  PAYMENT_RECORDED: "A deposit, payment or refund was recorded.",
  ALERT_RULE: "A metric crossed one of the thresholds in Reports.",
  WEEKLY_BRIEF: "The Monday summary of the week behind and ahead.",
  SAFETY_OVERRIDE: "A clinician signed a prescription over a safety stop, with a reason.",
  AI_REVIEW: "On the first of the month: the questions asked of the clinic's AI last month, how they were answered and rated.",
  QUOTE_ANSWERED: "A patient accepted or declined a treatment plan from its link.",
  INSTALMENT_OVERDUE: "An instalment of a payment plan was not paid by its day.",
  LAB_ORDER_LATE: "A lab's result did not come back by its day: chase the lab.",
  LAB_RESULT_IN: "The result of a lab order you asked for came back.",
  STOCK_LOW: "A supply went down to its alarm level, or ran out: time to reorder.",
  WAITLIST_SLOT_OPEN: "An appointment was cancelled, missed or moved on a day someone is waiting for.",
  DEPOSIT_DUE: "An appointment is close and the deposit for its service is still not paid.",
  SYSTEM: "Account, digest and test notifications.",
};

/**
 * Kinds nothing sends any more: kept so old rows still read and filter, left
 * out of the preferences matrix. BOOKING_CONFLICT told the person who had just
 * seen the refusal on screen, once per attempt.
 */
export const RETIRED_KINDS: readonly NotificationKind[] = ["BOOKING_CONFLICT"];

/** Kinds that go to e-mail unless the recipient switched them off. */
export const EMAIL_DEFAULT_ON: readonly NotificationKind[] = ["ESCALATION", "ALERT_RULE", "SAFETY_OVERRIDE"];

/** The shape of a notification once it crossed the API (dates as ISO strings). */
export interface NotificationDTO {
  id: string;
  kind: NotificationKind;
  level: NotificationLevel;
  title: string;
  body: string | null;
  href: string | null;
  entity: string | null;
  entityId: string | null;
  readAt: string | null;
  emailedAt: string | null;
  createdAt: string;
}

export interface NotificationRowLike {
  id: string;
  kind: NotificationKind;
  level: NotificationLevel;
  title: string;
  body: string | null;
  href: string | null;
  entity: string | null;
  entityId: string | null;
  readAt: Date | null;
  emailedAt: Date | null;
  createdAt: Date;
}

export function toNotificationDTO(row: NotificationRowLike): NotificationDTO {
  return {
    id: row.id,
    kind: row.kind,
    level: row.level,
    title: row.title,
    body: row.body,
    href: row.href,
    entity: row.entity,
    entityId: row.entityId,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    emailedAt: row.emailedAt ? row.emailedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Only dashboard-internal paths are followed from a notification (never an external URL). */
export function safeNotificationHref(href: string | null | undefined): string | null {
  if (!href || href.length > 512) return null;
  if (!href.startsWith("/") || href.startsWith("//") || href.startsWith("/\\")) return null;
  if (/[\r\n]/.test(href)) return null;
  return href;
}

/** "just now", "3 min ago", "2 h ago", "yesterday", "5 d ago" or a short date. */
export function relativeTime(iso: string | Date, now: Date = new Date()): string {
  const then = typeof iso === "string" ? new Date(iso) : iso;
  const diffMs = now.getTime() - then.getTime();
  if (!Number.isFinite(diffMs)) return "";
  const sec = Math.round(diffMs / 1000);
  if (sec < 45) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} d ago`;
  if (days < 30) return `${Math.round(days / 7)} wk ago`;
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short" }).format(then);
}
