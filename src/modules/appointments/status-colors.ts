import { KIND_LABEL, LATE_AFTER_MINUTES, STATUS_LABEL, type AppointmentKind, type AppointmentStatus } from "./transitions";

/**
 * The colour of every appointment status, in one place: the calendar blocks, the dashboard's
 * list, the status pills and the legend all read it, so a status looks the same everywhere.
 * The colours are tokens (globals.css, `--st-*`); each carries white text. Free of server
 * imports, so client components can use it.
 */

/** A status as staff see it: the stored one, or "delayed" for a booking whose time has passed with nobody checked in. */
export type VisualStatus = AppointmentStatus | "DELAYED";

/** The order of the legend: the day from booked to done, then what fell out of it. */
export const VISUAL_STATUSES: readonly VisualStatus[] = ["SCHEDULED", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED", "DELAYED", "CANCELLED", "NO_SHOW", "WAITLISTED"];

export const VISUAL_LABEL: Record<VisualStatus, string> = { ...STATUS_LABEL, DELAYED: "Delayed" };

/** The solid fill of a block or a pill, with its text colour. */
export const STATUS_FILL: Record<VisualStatus, string> = {
  SCHEDULED: "bg-st-open text-white",
  CONFIRMED: "bg-st-confirmed text-white",
  CHECKED_IN: "bg-st-checked-in text-white",
  IN_PROGRESS: "bg-st-in-progress text-white",
  COMPLETED: "bg-st-completed text-white",
  DELAYED: "bg-st-delayed text-white",
  CANCELLED: "bg-st-cancelled text-white",
  NO_SHOW: "bg-st-no-show text-white",
  WAITLISTED: "bg-st-waitlist text-white",
};

/** The same colour as a small mark beside a word. */
export const STATUS_DOT: Record<VisualStatus, string> = {
  SCHEDULED: "bg-st-open",
  CONFIRMED: "bg-st-confirmed",
  CHECKED_IN: "bg-st-checked-in",
  IN_PROGRESS: "bg-st-in-progress",
  COMPLETED: "bg-st-completed",
  DELAYED: "bg-st-delayed",
  CANCELLED: "bg-st-cancelled",
  NO_SHOW: "bg-st-no-show",
  WAITLISTED: "bg-st-waitlist",
};

/** Booked or confirmed, the start has passed by more than the grace time and nobody checked in: delayed. */
export function visualStatus(appointment: { status: AppointmentStatus; startsAt: string | Date }, now: Date): VisualStatus {
  if (appointment.status !== "SCHEDULED" && appointment.status !== "CONFIRMED") return appointment.status;
  const start = new Date(appointment.startsAt).getTime();
  return now.getTime() - start > LATE_AFTER_MINUTES * 60_000 ? "DELAYED" : appointment.status;
}

/**
 * A booking's status in words, as a block or a row prints it: its own status, and for one whose
 * time has passed with nobody checked in, that it is late too ("Confirmed · late"). The colour
 * says "delayed"; the words keep the status itself, so a change to it is seen where it was made.
 */
export function statusWords(appointment: { status: AppointmentStatus; startsAt: string | Date }, now: Date): string {
  return visualStatus(appointment, now) === "DELAYED" ? `${STATUS_LABEL[appointment.status]} · late` : STATUS_LABEL[appointment.status];
}

/** The chip that says what a visit is for, on a coloured block: one tint per kind of visit. */
export const KIND_CHIP: Record<AppointmentKind, string> = {
  CONSULTATION: "bg-sky-100 text-sky-950",
  FOLLOW_UP: "bg-emerald-100 text-emerald-950",
  PROCEDURE: "bg-yellow-300 text-yellow-950",
  CHECK_UP: "bg-pink-100 text-pink-950",
};

/** What the visit is for, in the clinic's own words when it has them. */
export function visitType(appointment: { reason: string | null; kind: AppointmentKind }): string {
  return appointment.reason?.trim() || KIND_LABEL[appointment.kind];
}
