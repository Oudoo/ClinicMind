import { db } from "@/lib/db";
import { STATUS_LABEL, type AppointmentStatus } from "./transitions";

/** The last recorded change to a booking after it was made: who, when and what. */
export interface LastChange {
  /** The person's name, "The patient" for an answer by message, "The system" for a job. */
  by: string;
  at: Date;
  /** In words: "Status: Completed", "Rescheduled", "Edited". */
  what: string;
}

/** Audit actions that say something was asked or sent, not that the booking changed. */
const NOT_A_CHANGE = ["appointment.create", "appointment.deposit.remind", "appointment.deposit.due", "appointment.confirmation.request"];

/** What the patient does from the message they were sent: nobody on the staff is behind these. */
const BY_THE_PATIENT = ["appointment.confirm", "appointment.confirmation.decline"];

function describe(action: string, after: unknown): string {
  const status = after && typeof after === "object" && "status" in after ? (after as { status?: unknown }).status : null;
  switch (action) {
    case "appointment.transition":
      return typeof status === "string" && status in STATUS_LABEL ? `Status: ${STATUS_LABEL[status as AppointmentStatus]}` : "Status changed";
    case "appointment.reschedule":
      return "Rescheduled";
    case "appointment.update":
      return "Edited";
    case "appointment.confirm":
      return "Confirmed";
    case "appointment.confirmation.decline":
      return "Asked for another time";
    default:
      return action.startsWith("appointment.note") ? "Note" : "Changed";
  }
}

/**
 * Who changed each of these bookings last, read from the audit log (every change to a booking
 * is written there with its actor, so no second record has to be kept in step). A booking nobody
 * touched since it was made is absent from the map.
 */
export async function lastChangesOf(tenantId: string, appointmentIds: readonly string[]): Promise<Map<string, LastChange>> {
  const out = new Map<string, LastChange>();
  if (!appointmentIds.length) return out;
  const rows = await db.auditLog.findMany({
    where: { tenantId, entity: "Appointment", entityId: { in: [...appointmentIds] }, action: { notIn: NOT_A_CHANGE } },
    orderBy: { createdAt: "desc" },
    // Newest first, so the first row met for a booking is its last change; the cap is far above what one patient gathers.
    take: 5000,
    select: { entityId: true, actorId: true, actorEmail: true, action: true, after: true, createdAt: true },
  });
  const latest = rows.filter((r) => {
    if (!r.entityId || out.has(r.entityId)) return false;
    out.set(r.entityId, { by: "", at: r.createdAt, what: describe(r.action, r.after) });
    return true;
  });
  const actorIds = [...new Set(latest.map((r) => r.actorId).filter((id): id is string => Boolean(id)))];
  const names = new Map((actorIds.length ? await db.user.findMany({ where: { tenantId, id: { in: actorIds } }, select: { id: true, fullName: true, email: true } }) : []).map((u) => [u.id, u.fullName ?? u.email]));
  for (const r of latest) {
    const change = out.get(r.entityId!)!;
    // No actor: the patient answering a message (confirm, another time), else a scheduled job.
    // A name only for someone on this clinic's team: an address from outside it (support staff) is not shown to the clinic.
    change.by = (r.actorId ? names.get(r.actorId) : null) ?? (r.actorId || r.actorEmail ? "Support staff" : BY_THE_PATIENT.includes(r.action) ? "The patient" : "The system");
  }
  return out;
}
