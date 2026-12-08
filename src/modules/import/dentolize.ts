import type { AppointmentKind, AppointmentStatus, Gender, LeadSource } from "@prisma/client";
import { zonedTimeToUtc } from "@/lib/time";
import { tidyRoom } from "@/modules/appointments/rooms";
import { canonicalPhone, digitsOnly, normalizeDigits, normalizeNationalId } from "@/modules/patients/search";
import type { TreatmentCategory } from "@/modules/treatments/categories";
import { ImportFileError, type Cell, type SheetRow } from "./xlsx";

/**
 * What a row of a Dentolize export means here: the patients file and the
 * appointments file, one row at a time, into a draft of the record to write
 * (or the reason the row is left out). Nothing in this file reads or writes
 * the database; dentolize-import.ts does that with the drafts.
 *
 * Dates in the export are the clinic's wall clock with no zone: a spreadsheet
 * reader hands them over as a `Date` whose UTC fields are that wall clock, and
 * `instantOf` turns it into the real instant in the clinic's timezone.
 */

export type DentolizeKind = "patients" | "appointments";

// ── Columns ───────────────────────────────────────────────────────────────────

/** Without these the file is not the export it is said to be. */
export const PATIENT_REQUIRED_HEADERS = ["ID", "First Name", "Last Name", "Phone Number"] as const;
export const APPOINTMENT_REQUIRED_HEADERS = ["Start", "End", "Status", "Patient", "Patient ID", "Doctor", "Type"] as const;

const KIND_WORD: Record<DentolizeKind, string> = { patients: "patients", appointments: "appointments" };

function quoted(names: readonly string[]): string {
  const q = names.map((n) => `'${n}'`);
  return q.length > 1 ? `${q.slice(0, -1).join(", ")} or ${q[q.length - 1]}` : (q[0] ?? "");
}

/** The file has the columns of the export it is imported as; otherwise an `ImportFileError` naming the missing ones. */
export function assertDentolizeHeaders(kind: DentolizeKind, headers: readonly string[]): void {
  const have = new Set(headers.map((h) => h.trim()));
  const required = kind === "patients" ? PATIENT_REQUIRED_HEADERS : APPOINTMENT_REQUIRED_HEADERS;
  const missing = required.filter((h) => !have.has(h));
  if (!missing.length) return;
  const other: DentolizeKind = kind === "patients" ? "appointments" : "patients";
  const otherRequired = other === "patients" ? PATIENT_REQUIRED_HEADERS : APPOINTMENT_REQUIRED_HEADERS;
  const isOther = otherRequired.every((h) => have.has(h));
  throw new ImportFileError(
    "wrong_file",
    `This does not look like a Dentolize ${KIND_WORD[kind]} export: no ${quoted(missing)} column.${isOther ? ` It looks like the ${KIND_WORD[other]} export: use the ${KIND_WORD[other]} step for it.` : ""}`,
  );
}

// ── Cells ─────────────────────────────────────────────────────────────────────

/** A cell as tidy text (one space between words), or null when it is empty or not text. */
export function cellText(value: Cell | undefined): string | null {
  if (value === null || value === undefined || value instanceof Date) return null;
  const s = String(value).normalize("NFC").replace(/\s+/g, " ").trim();
  return s || null;
}

function cellTrue(value: Cell | undefined): boolean {
  return value === true || (typeof value === "string" && /^(true|yes|1)$/i.test(value.trim())) || value === 1;
}

const SECOND = 1000;
/** Excel counts days from 1899-12-30; 25569 is 1970-01-01. */
const EXCEL_EPOCH_DAYS = 25569;

/**
 * A date cell as the wall clock it shows: a `Date` whose UTC fields are the
 * clinic's local date and time, to the second. Accepts a real date cell, a
 * date left as an Excel serial number, or "2026-04-12 17:00" typed as text.
 */
export function wallClockOf(value: Cell | undefined): Date | null {
  let ms: number | null = null;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === "number" && value > 1 && value < 100_000) ms = (value - EXCEL_EPOCH_DAYS) * 86_400_000;
  else if (typeof value === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value.trim());
    if (m) ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
  }
  if (ms === null || !Number.isFinite(ms)) return null;
  return new Date(Math.round(ms / SECOND) * SECOND);
}

/** The real instant of a wall-clock date cell in the clinic's timezone. */
export function instantOf(value: Cell | undefined, timezone: string): Date | null {
  const wall = wallClockOf(value);
  if (!wall) return null;
  return zonedTimeToUtc(
    { year: wall.getUTCFullYear(), month: wall.getUTCMonth() + 1, day: wall.getUTCDate(), hour: wall.getUTCHours(), minute: wall.getUTCMinutes(), second: wall.getUTCSeconds() },
    timezone,
  );
}

// ── Phones ────────────────────────────────────────────────────────────────────

/**
 * Dentolize writes a phone as its country prefix, a separator and the number
 * as it was typed: "+2_01001234567" in the patients file, "+2 01001234567" in
 * the appointments file ("+2" is how it spells Egypt, so with the leading 0 of
 * the local number that is "+201001234567"). Returns the number as the clinic
 * stores it ("+2010…"), or null when what was typed cannot be a phone number.
 */
export function normaliseDentolizePhone(value: Cell | undefined): string | null {
  if (value === null || value === undefined || value instanceof Date) return null;
  const raw = normalizeDigits(String(value)).trim();
  if (!raw) return null;
  const parts = /^(\+\d{1,4})[_\s]+(.+)$/.exec(raw);
  if (!parts) return plausible(canonicalPhone(raw.replace(/_/g, "")));
  const prefix = parts[1]!;
  const typed = parts[2]!.trim();
  const local = digitsOnly(typed);
  if (!local) return null;
  // Typed with its own country code: the prefix in front is not part of it.
  if (typed.startsWith("+")) return plausible(`+${local}`);
  if (local.startsWith("00")) return plausible(`+${local.slice(2)}`);
  if (prefix === "+2" || prefix === "+20") {
    if (local.startsWith("0")) return plausible(`+2${local}`);
    if (local.length === 12 && local.startsWith("20")) return plausible(`+${local}`);
    if (local.length === 10 && local.startsWith("1")) return plausible(`+20${local}`);
    return null;
  }
  return plausible(`${prefix}${local.replace(/^0+/, "")}`);
}

/** A whole number has 8 to 15 digits; an Egyptian one ("+20…") 10 to 12. */
function plausible(phone: string | null): string | null {
  if (!phone) return null;
  const digits = digitsOnly(phone);
  if (digits.length < 8 || digits.length > 15) return null;
  if (phone.startsWith("+20") && (digits.length < 10 || digits.length > 12)) return null;
  return phone;
}

// ── Patients ──────────────────────────────────────────────────────────────────

export interface PatientDraft {
  /** The row in the spreadsheet. */
  row: number;
  /** Dentolize's patient number ("865"), shown to staff as #865. */
  fileNumber: string;
  fullName: string;
  gender: Gender;
  dateOfBirth: Date | null;
  phone: string | null;
  /** The phone column had something that is not a phone number (kept in the notes). */
  phoneUnusable: boolean;
  email: string | null;
  address: string | null;
  nationalId: string | null;
  emergencyContact: string | null;
  tags: string[];
  referredBy: string | null;
  source: LeadSource | null;
  notes: string | null;
  /** When Dentolize created the record; null leaves it to the day of the import. */
  createdAt: Date | null;
}

export type Mapped<T> = { ok: true; draft: T } | { ok: false; reason: string };

export interface MapContext {
  /** The clinic's IANA timezone: the export's dates are its wall clock. */
  timezone: string;
  now: Date;
}

export const SKIP = {
  noFileNumber: "No patient number",
  noName: "No patient name",
  repeatedPatient: "The same patient number is on an earlier row",
  note: "A calendar note, not a booking",
  noTimes: "No start or end time",
  endsBeforeStart: "Ends before it starts",
  newPatientNoName: "The patient is not in the clinic yet and the row has no name",
  patientNotAdded: "The patient is not in the clinic yet and could not be added",
  notSaved: "Could not be saved",
} as const;

/** "#865", 865 or " 865 " → "865"; null when there is none. */
export function fileNumberOf(value: Cell | undefined): string | null {
  if (typeof value === "number") return Number.isFinite(value) ? String(Number.isInteger(value) ? value : Math.trunc(value)) : null;
  const text = cellText(value);
  if (!text) return null;
  const n = normalizeDigits(text).replace(/^#\s*/, "").replace(/\s+/g, "").slice(0, 40);
  return n || null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SOCIAL = /facebook|tiktok|tik tok|google|youtube|snapchat|twitter|linkedin|social|\bads?\b|advert/;

/** The first-touch source a referral names, where the clinic's list has it. */
export function leadSourceOf(referral: string | null): LeadSource | null {
  if (!referral) return null;
  const r = referral.toLowerCase();
  if (r.includes("instagram")) return "INSTAGRAM_ORGANIC";
  if (/\bweb ?site\b/.test(r)) return "WEBSITE";
  if (/walk[\s-]?in/.test(r)) return "WALK_IN";
  if (/^(phone|call|phone call)$/.test(r)) return "PHONE";
  if (/^others?$/.test(r) || SOCIAL.test(r)) return "OTHER";
  // A person or a place by name ("Dr Nadia", a partner gym): someone sent them.
  return "REFERRAL";
}

function dayOf(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * The date of birth, when the export has a believable one: marked valid, from
 * 1900 on, not in the future and before the day the record was created (the
 * export carries the registration day itself as a "birthday" for some
 * patients). Stored at UTC midnight like every date of birth.
 */
export function birthDateOf(value: Cell | undefined, valid: Cell | undefined, created: Cell | undefined, now: Date): Date | null {
  if (!cellTrue(valid)) return null;
  const wall = wallClockOf(value);
  if (!wall) return null;
  const day = dayOf(wall);
  if (wall.getUTCFullYear() < 1900 || day > dayOf(now)) return null;
  const createdWall = wallClockOf(created);
  if (createdWall && day >= dayOf(createdWall)) return null;
  return new Date(day);
}

export function mapPatientRow({ row, cells }: SheetRow, ctx: MapContext): Mapped<PatientDraft> {
  const fileNumber = fileNumberOf(cells["ID"]);
  if (fileNumber === null) return { ok: false, reason: SKIP.noFileNumber };
  const fullName = [cellText(cells["First Name"]), cellText(cells["Last Name"])].filter(Boolean).join(" ").slice(0, 120).trim();
  if (!fullName) return { ok: false, reason: SKIP.noName };

  const gender = cellText(cells["Gender"])?.toLowerCase();
  const rawPhone = cellText(cells["Phone Number"]);
  const phone = normaliseDentolizePhone(cells["Phone Number"]);
  const phoneUnusable = Boolean(rawPhone) && !phone;
  const rawSecond = cellText(cells["Secondary Number"]);
  const rawEmail = cellText(cells["Email"])?.toLowerCase() ?? null;
  const email = rawEmail && EMAIL.test(rawEmail) && rawEmail.length <= 254 ? rawEmail : null;

  const referral = cellText(cells["Referral"]);
  const fromUser = cellText(cells["From User"]);
  // "user" says a member of staff brought them; 'From User' says who.
  const referrer = referral && /^user$/i.test(referral) ? fromUser : referral;
  const referredBy = [referrer, cellText(cells["Referral Details"])].filter(Boolean).join(" — ").slice(0, 200) || null;

  const emergency = [
    [cellText(cells["Emergency First Name"]), cellText(cells["Emergency Last Name"])].filter(Boolean).join(" "),
    cellText(cells["Relationship"]),
    normaliseDentolizePhone(cells["Emergency Phone Number"]) ?? cellText(cells["Emergency Phone Number"]),
  ]
    .filter(Boolean)
    .join(", ")
    .slice(0, 200);

  const nationality = cellText(cells["Nationality"]);
  const notes = [
    cellText(cells["Details"]),
    phoneUnusable ? `Phone as written in Dentolize: ${rawPhone}` : null,
    rawSecond ? `Second phone: ${normaliseDentolizePhone(cells["Secondary Number"]) ?? rawSecond}` : null,
    rawEmail && !email ? `E-mail as written in Dentolize: ${rawEmail}` : null,
    cellText(cells["Title"]) ? `Title: ${cellText(cells["Title"])}` : null,
    nationality && nationality.toUpperCase() !== "EG" ? `Nationality: ${nationality}` : null,
    cellText(cells["Marital Status"]) ? `Marital status: ${cellText(cells["Marital Status"])}` : null,
    cellText(cells["Job"]) ? `Job: ${cellText(cells["Job"])}` : null,
    cellText(cells["Doctor"]) ? `Doctor in Dentolize: ${cellText(cells["Doctor"])}` : null,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);

  const tags: string[] = [];
  for (const tag of (cellText(cells["patientTags"]) ?? "").split(/[,،]/)) {
    const t = tag.trim().slice(0, 30);
    if (t && !tags.some((x) => x.toLowerCase() === t.toLowerCase()) && tags.length < 10) tags.push(t);
  }

  const created = instantOf(cells["Created"], ctx.timezone);
  const nationalId = cellText(cells["National ID"]);

  return {
    ok: true,
    draft: {
      row,
      fileNumber,
      fullName,
      gender: gender === "male" ? "MALE" : gender === "female" ? "FEMALE" : "UNDISCLOSED",
      dateOfBirth: birthDateOf(cells["Date of Birth"], cells["Birthday Valid"], cells["Created"], ctx.now),
      phone,
      phoneUnusable,
      email,
      address: cellText(cells["Address"])?.slice(0, 300) ?? null,
      nationalId: nationalId ? normalizeNationalId(nationalId).slice(0, 40) || null : null,
      emergencyContact: emergency || null,
      tags,
      referredBy,
      source: leadSourceOf(referral),
      notes: notes || null,
      createdAt: created && created.getTime() <= ctx.now.getTime() ? created : null,
    },
  };
}

// ── Appointments ──────────────────────────────────────────────────────────────

/** Dentolize's status words, lower-cased. "Delayed" is a booking running late: still booked. */
const STATUS: Record<string, AppointmentStatus> = {
  open: "SCHEDULED",
  confirmed: "CONFIRMED",
  "checked in": "CHECKED_IN",
  "in progress": "IN_PROGRESS",
  completed: "COMPLETED",
  canceled: "CANCELLED",
  cancelled: "CANCELLED",
  "no show": "NO_SHOW",
  "waiting list": "WAITLISTED",
  delayed: "SCHEDULED",
};

/** The status a Dentolize word maps to; "note" for a calendar note; null for a word this import does not know. */
export function statusOf(value: Cell | undefined): AppointmentStatus | "note" | null {
  const word = cellText(value)?.toLowerCase().replace(/[-_]/g, " ");
  if (!word) return null;
  if (word === "note") return "note";
  return STATUS[word] ?? null;
}

/** What kind of visit a Dentolize appointment type is. */
export function kindOf(type: string | null): AppointmentKind {
  const t = (type ?? "").toLowerCase();
  if (!t || /^others?$/.test(t)) return "CONSULTATION";
  if (t.includes("follow") || t.includes("متابعة") || t.includes("متابعه")) return "FOLLOW_UP";
  if (t.includes("assessment") || t.includes("كشف") || t.includes("check")) return "CONSULTATION";
  return "PROCEDURE";
}

/** The service an appointment type names, or null for the catch-all "others" and an empty type. */
export function serviceNameOf(type: string | null): string | null {
  if (!type || /^others?$/i.test(type)) return null;
  return type.slice(0, 80).trim() || null;
}

/** Two service names are the same service when only capitals and spaces differ. */
export function serviceNameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

/** The start of a service key: the Latin part of the name ("جلسة علاج طبيعي - Physiotherapy Session" → "physiotherapy-session"). */
export function serviceKeyBase(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "service";
}

/** `base`, or `base-2`, `base-3`… when taken; the result is added to `taken`. */
export function uniqueKey(base: string, taken: Set<string>): string {
  let key = base;
  for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`;
  taken.add(key);
  return key;
}

export function serviceCategoryOf(name: string): TreatmentCategory {
  const n = name.toLowerCase();
  if (n.includes("physio") || n.includes("recovery") || n.includes("علاج طبيعي")) return "physio";
  return kindOf(name) === "PROCEDURE" ? "other" : "general";
}

/**
 * The key two spellings of one doctor share: capitals, a leading "Dr" / "Dr.",
 * dots, spaces and dashes do not count ("Dr. KarimElmasry" is "Dr Karim
 * Elmasry"). A name that merely starts with those letters keeps them
 * ("Drew").
 */
export function doctorNameKey(name: string): string {
  const tidy = name.normalize("NFKC").trim();
  const title = /^(?:[Dd][Rr](?=[.\s])|Dr(?=\p{Lu})|[Dd]octor(?=[.\s])|دكتور(?=[.\s])|د(?=[./]))[./\s]*/u.exec(tidy);
  const rest = title ? tidy.slice(title[0].length) : tidy;
  return (rest || tidy).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** The sign-in address of an account made for an imported doctor: on a domain that can never receive mail. */
export const IMPORT_EMAIL_DOMAIN = "import.invalid";

export function placeholderEmail(name: string, taken: Set<string>): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "doctor";
  return `${uniqueKey(`imported-${slug}`, taken)}@${IMPORT_EMAIL_DOMAIN}`;
}

export interface AppointmentDraft {
  row: number;
  /** The patient's Dentolize number, from "#865". */
  fileNumber: string;
  /** For a patient the clinic does not have yet. */
  patientName: string | null;
  patientPhone: string | null;
  patientCreatedAt: Date | null;
  /** The doctor as written in the file, and the key that spelling shares with others. */
  doctorName: string | null;
  doctorKey: string | null;
  startsAt: Date;
  endsAt: Date;
  status: AppointmentStatus;
  room: string | null;
  /** The appointment type as written: the booking's reason. */
  reason: string | null;
  kind: AppointmentKind;
  /** The service the type names (null for "others"). */
  service: string | null;
  cancelReason: string | null;
  checkedInAt: Date | null;
  confirmedAt: Date | null;
  createdAt: Date | null;
  /** When Dentolize last changed the row. */
  updatedAt: Date | null;
  notes: string | null;
}

const CONFIRMED_OR_LATER: readonly AppointmentStatus[] = ["CONFIRMED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED"];
const ENDED_WITHOUT_VISIT: readonly AppointmentStatus[] = ["CANCELLED", "NO_SHOW"];

export function mapAppointmentRow({ row, cells }: SheetRow, ctx: MapContext): Mapped<AppointmentDraft> {
  const status = statusOf(cells["Status"]);
  if (status === "note") return { ok: false, reason: SKIP.note };
  if (status === null) {
    const word = cellText(cells["Status"]);
    return { ok: false, reason: word ? `Status "${word.slice(0, 40)}" is not one this import knows` : "No status" };
  }
  const fileNumber = fileNumberOf(cells["Patient ID"]);
  if (fileNumber === null) return { ok: false, reason: SKIP.noFileNumber };
  const startsAt = instantOf(cells["Start"], ctx.timezone);
  const endsAt = instantOf(cells["End"], ctx.timezone);
  if (!startsAt || !endsAt) return { ok: false, reason: SKIP.noTimes };
  if (endsAt.getTime() <= startsAt.getTime()) return { ok: false, reason: SKIP.endsBeforeStart };

  const type = cellText(cells["Type"]);
  const doctorName = cellText(cells["Doctor"])?.slice(0, 120) ?? null;
  const room = cellText(cells["Room"]);
  const created = instantOf(cells["Created"], ctx.timezone);
  const createdAt = created && created.getTime() <= ctx.now.getTime() ? created : null;
  const updated = instantOf(cells["Last Updated"], ctx.timezone);
  const patientCreated = instantOf(cells["Patient Creation Date"], ctx.timezone);
  const title = cellText(cells["Title"]);
  const notes = [cellText(cells["Details"]), title ? `Title: ${title}` : null].filter(Boolean).join("\n").slice(0, 1500);

  return {
    ok: true,
    draft: {
      row,
      fileNumber,
      patientName: cellText(cells["Patient"])?.slice(0, 120) ?? null,
      patientPhone: normaliseDentolizePhone(cells["Phone Number"]),
      patientCreatedAt: patientCreated && patientCreated.getTime() <= ctx.now.getTime() ? patientCreated : null,
      doctorName,
      doctorKey: doctorName ? doctorNameKey(doctorName) || null : null,
      startsAt,
      endsAt,
      status,
      room: room ? tidyRoom(room).slice(0, 60) || null : null,
      reason: type?.slice(0, 300) ?? null,
      kind: kindOf(type),
      service: serviceNameOf(type),
      cancelReason: ENDED_WITHOUT_VISIT.includes(status) ? (cellText(cells["Cancellation Reason"])?.slice(0, 300) ?? null) : null,
      checkedInAt: instantOf(cells["Checked In"], ctx.timezone),
      confirmedAt: CONFIRMED_OR_LATER.includes(status) ? createdAt : null,
      createdAt,
      updatedAt: updated && updated.getTime() <= ctx.now.getTime() ? updated : null,
      notes: notes || null,
    },
  };
}

// ── Putting a file's bookings in order ────────────────────────────────────────

/** Cancelled, missed and waiting-list bookings hold no slot: the database lets them overlap anything. */
export function holdsSlot(status: AppointmentStatus): boolean {
  return status !== "CANCELLED" && status !== "NO_SHOW" && status !== "WAITLISTED";
}

/** How far a booking got: of two rows for one visit the further one is the visit; of two that clash it keeps its room and doctor. */
const PROGRESS: Record<AppointmentStatus, number> = {
  COMPLETED: 7,
  IN_PROGRESS: 6,
  CHECKED_IN: 5,
  CONFIRMED: 4,
  SCHEDULED: 3,
  NO_SHOW: 2,
  CANCELLED: 1,
  WAITLISTED: 0,
};

export function slotKey(patient: string, startsAt: Date, endsAt: Date): string {
  return `${patient}|${startsAt.getTime()}|${endsAt.getTime()}`;
}

/**
 * One booking per patient and time: Dentolize sometimes holds the same visit
 * twice (an open copy beside the completed one). The row that got furthest is
 * kept; `repeats` are the rows left out.
 */
export function dropRepeats(drafts: readonly AppointmentDraft[]): { kept: AppointmentDraft[]; repeats: AppointmentDraft[] } {
  const best = new Map<string, AppointmentDraft>();
  for (const d of drafts) {
    const key = slotKey(d.fileNumber, d.startsAt, d.endsAt);
    const current = best.get(key);
    if (!current || PROGRESS[d.status] > PROGRESS[current.status]) best.set(key, d);
  }
  const keep = new Set(best.values());
  return { kept: drafts.filter((d) => keep.has(d)), repeats: drafts.filter((d) => !keep.has(d)) };
}

/** The order rows are written in: visits that happened first, so where two clash the one that happened keeps its room and doctor. */
export function writeOrder(drafts: readonly AppointmentDraft[]): AppointmentDraft[] {
  return [...drafts].sort((a, b) => PROGRESS[b.status] - PROGRESS[a.status] || a.startsAt.getTime() - b.startsAt.getTime() || a.row - b.row);
}

interface Span {
  from: number;
  to: number;
}

/**
 * The slots already taken, by doctor and by room, as the database's two
 * no-overlap rules see them (`[start, end)`; a room is its exact spelling).
 */
export class SlotBook {
  private readonly doctors = new Map<string, Span[]>();
  private readonly rooms = new Map<string, Span[]>();

  private static taken(list: Span[] | undefined, from: number, to: number): boolean {
    return Boolean(list?.some((s) => s.from < to && from < s.to));
  }

  /** Which of the two this booking would clash on. */
  clashes(slot: { doctorId: string | null; room: string | null; startsAt: Date; endsAt: Date }): { doctor: boolean; room: boolean } {
    const from = slot.startsAt.getTime();
    const to = slot.endsAt.getTime();
    return {
      doctor: slot.doctorId !== null && SlotBook.taken(this.doctors.get(slot.doctorId), from, to),
      room: slot.room !== null && SlotBook.taken(this.rooms.get(slot.room), from, to),
    };
  }

  add(slot: { doctorId: string | null; room: string | null; startsAt: Date; endsAt: Date }): void {
    const span = { from: slot.startsAt.getTime(), to: slot.endsAt.getTime() };
    if (slot.doctorId !== null) SlotBook.push(this.doctors, slot.doctorId, span);
    if (slot.room !== null) SlotBook.push(this.rooms, slot.room, span);
  }

  private static push(map: Map<string, Span[]>, key: string, span: Span): void {
    const list = map.get(key);
    if (list) list.push(span);
    else map.set(key, [span]);
  }
}

/** The line added to a booking whose room or doctor could not be kept. */
export function droppedNote(dropped: { room: string | null; doctor: string | null }): string | null {
  const what = [dropped.room ? `room ${dropped.room}` : null, dropped.doctor].filter(Boolean);
  return what.length ? `Imported: ${what.join(", ")} (not set on this booking because it overlaps another one)` : null;
}

/** Notes with one more line, inside the column's 2,000 characters. */
export function withNote(notes: string | null, line: string | null): string | null {
  return [notes, line].filter(Boolean).join("\n").slice(0, 2000) || null;
}
