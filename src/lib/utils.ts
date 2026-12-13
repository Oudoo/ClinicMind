import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Tailwind-aware className combiner. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Locale-aware date formatting used across the clinical UI. */
export function formatDate(date: Date | string, locale = "en-GB") {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

/**
 * A calendar date with no time of day (a date of birth): stored as midnight
 * UTC, so it is formatted in UTC and shows the same day in every time zone.
 */
export function formatCalendarDate(date: Date | string, locale = "en-GB") {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}

export function formatTime(date: Date | string, locale = "en-GB") {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(d);
}

export function formatNumber(n: number, locale = "en-US") {
  return new Intl.NumberFormat(locale).format(n);
}

/**
 * Completed years since a date of birth (stored as midnight UTC), counted on
 * the calendar so the age changes on the birthday itself. Null for a missing,
 * invalid or future date, so no screen ever shows a negative age.
 */
export function ageFrom(dob?: Date | string | null, now: Date = new Date()): number | null {
  if (!dob) return null;
  const d = typeof dob === "string" ? new Date(dob) : dob;
  if (Number.isNaN(d.getTime()) || d.getTime() > now.getTime()) return null;
  let age = now.getUTCFullYear() - d.getUTCFullYear();
  const beforeBirthday =
    now.getUTCMonth() < d.getUTCMonth() || (now.getUTCMonth() === d.getUTCMonth() && now.getUTCDate() < d.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age;
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * A stored value as the interface says it: "PART_PAID" → "Part paid", "whatsapp_cloud" →
 * "Whatsapp cloud". For a status, kind or channel that has no label of its own yet; prefer a
 * label map where the wording matters ("NO_SHOW" → "No-show").
 */
export function humanize(value: string | null | undefined): string {
  const words = (value ?? "").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

/** A staff role as the clinic says it. */
export const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: "Platform administrator",
  CLINIC_OWNER: "Clinic owner",
  DOCTOR: "Doctor",
  NURSE: "Nurse",
  RECEPTIONIST: "Reception",
  ASSISTANT: "Assistant",
};
export const roleLabel = (role: string | null | undefined): string => (role ? ROLE_LABEL[role] ?? humanize(role) : "");

/** The text's first letter is Arabic or Hebrew (the rule `dir="auto"` follows). */
export function startsRtl(text: string): boolean {
  const first = text.match(/[A-Za-z\u00C0-\u024F\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/)?.[0];
  return Boolean(first && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(first));
}
