import type { AppointmentStatus, Prisma } from "@prisma/client";
import { audit } from "@/lib/audit";
import { db, notDeleted } from "@/lib/db";
import { BOOKABLE_ROLES, getTenantTimezone, isExclusionViolation } from "@/modules/appointments/service";
import {
  assertDentolizeHeaders,
  doctorNameKey,
  dropRepeats,
  droppedNote,
  holdsSlot,
  mapAppointmentRow,
  mapPatientRow,
  placeholderEmail,
  serviceCategoryOf,
  serviceKeyBase,
  serviceNameKey,
  SKIP,
  slotKey,
  SlotBook,
  uniqueKey,
  withNote,
  writeOrder,
  type AppointmentDraft,
  type PatientDraft,
} from "./dentolize";
import type { ImportKind, ImportSummary } from "./types";
import type { ParsedSheet } from "./xlsx";

/**
 * Writing a Dentolize export into one clinic (Settings → Import data).
 *
 * Rows are written with Prisma directly, never through the booking or patient
 * services: an import is history being copied, so it sends no confirmation,
 * reminder or notification, checks no opening hours and asks about no
 * duplicate phone. A run can be repeated: a patient is known by the file
 * number, a booking by its patient and times, and what is already there is
 * left exactly as it is.
 *
 * Nothing imported may message a patient on its own:
 *  - a booking still ahead is stamped as already reminded (the 48-hour and
 *    2-hour reminders go to the patient's phone when there is no WhatsApp
 *    number, so leaving WhatsApp empty is not enough), and as already asked
 *    and reminded for its service's deposit: an unpaid one still shows under
 *    Deposits to collect for the desk to chase by hand;
 *  - a booking cancelled or missed in the last two weeks carries no "changed
 *    on" time, which is what the recall sweep reads before it writes to a
 *    patient about a missed visit;
 *  - a booking already past is stamped as flagged, so the desk is not told
 *    that yesterday's imported patients "have not checked in".
 *
 * A check (`dryRun`) reads and plans exactly as the import does and writes
 * nothing; a patient, doctor or service it would add stands in the plan under
 * a placeholder id.
 */

export interface ImportActor {
  id?: string | null;
  email?: string | null;
  ip?: string | null;
}

export interface ImportOptions {
  /** Plan everything, write nothing. */
  dryRun?: boolean;
  /** Add the doctors the file names who are not on the team (they cannot sign in). */
  createDoctors?: boolean;
  now?: Date;
}

/** Another import into the same clinic is still writing. */
export class ImportBusyError extends Error {
  constructor() {
    super("An import is already running for this clinic. Wait for it to finish.");
    this.name = "ImportBusyError";
  }
}

// One import at a time per clinic (per server process): two at once could add the same patient twice.
const running = new Set<string>();

export async function importDentolize(tenantId: string, kind: ImportKind, sheet: ParsedSheet, options: ImportOptions = {}, actor: ImportActor = {}): Promise<ImportSummary> {
  assertDentolizeHeaders(kind, sheet.headers);
  if (options.dryRun) return kind === "patients" ? importPatients(tenantId, sheet, options, actor) : importAppointments(tenantId, sheet, options, actor);
  if (running.has(tenantId)) throw new ImportBusyError();
  running.add(tenantId);
  try {
    return await (kind === "patients" ? importPatients(tenantId, sheet, options, actor) : importAppointments(tenantId, sheet, options, actor));
  } finally {
    running.delete(tenantId);
  }
}

// ── Shared ────────────────────────────────────────────────────────────────────

const SKIPPED_LISTED = 50;
const NEW = "new:";

class Skips {
  readonly list: { row: number; reason: string }[] = [];
  private readonly reasons = new Map<string, number>();
  count = 0;

  add(row: number, reason: string): void {
    this.count += 1;
    if (this.list.length < SKIPPED_LISTED) this.list.push({ row, reason });
    this.reasons.set(reason, (this.reasons.get(reason) ?? 0) + 1);
  }

  byReason(): { reason: string; count: number }[] {
    return [...this.reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
  }
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** File number → the clinic's patient with it (the oldest, should two share one). Archived patients count: they are not added again. */
async function patientsByFileNumber(tenantId: string, numbers: readonly string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const part of chunks(numbers, 5000)) {
    const rows = await db.patient.findMany({
      where: { tenantId, fileNumber: { in: part } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, fileNumber: true },
    });
    for (const r of rows) if (r.fileNumber !== null && !found.has(r.fileNumber)) found.set(r.fileNumber, r.id);
  }
  return found;
}

// ── Patients ──────────────────────────────────────────────────────────────────

function patientData(tenantId: string, d: PatientDraft): Prisma.PatientCreateManyInput {
  return {
    tenantId,
    fileNumber: d.fileNumber,
    fullName: d.fullName,
    gender: d.gender,
    dateOfBirth: d.dateOfBirth,
    phone: d.phone,
    // No WhatsApp number is assumed from the phone: the clinic adds it when the patient gives one.
    whatsapp: null,
    email: d.email,
    address: d.address,
    nationalId: d.nationalId,
    emergencyContact: d.emergencyContact,
    tags: d.tags,
    referredBy: d.referredBy,
    source: d.source,
    notes: d.notes,
    ...(d.createdAt ? { createdAt: d.createdAt } : {}),
  };
}

async function importPatients(tenantId: string, sheet: ParsedSheet, options: ImportOptions, actor: ImportActor): Promise<ImportSummary> {
  const now = options.now ?? new Date();
  const dryRun = Boolean(options.dryRun);
  const timezone = await getTenantTimezone(tenantId);
  const skips = new Skips();
  const drafts: PatientDraft[] = [];
  const seen = new Set<string>();
  for (const row of sheet.rows) {
    const mapped = mapPatientRow(row, { timezone, now });
    if (!mapped.ok) skips.add(row.row, mapped.reason);
    else if (seen.has(mapped.draft.fileNumber)) skips.add(row.row, SKIP.repeatedPatient);
    else {
      seen.add(mapped.draft.fileNumber);
      drafts.push(mapped.draft);
    }
  }

  const existing = await patientsByFileNumber(tenantId, drafts.map((d) => d.fileNumber));
  const fresh = drafts.filter((d) => !existing.has(d.fileNumber));
  let created = fresh.length;
  if (!dryRun) {
    created = 0;
    for (const part of chunks(fresh, 500)) {
      try {
        created += (await db.patient.createMany({ data: part.map((d) => patientData(tenantId, d)) })).count;
      } catch (err) {
        // One row the database refuses must not lose the other 499: write this part a row at a time.
        console.error("[import] a batch of patients failed; writing its rows one by one", err);
        for (const d of part) {
          try {
            await db.patient.create({ data: patientData(tenantId, d), select: { id: true } });
            created += 1;
          } catch (rowErr) {
            console.error(`[import] patient on row ${d.row} could not be saved`, rowErr);
            skips.add(d.row, SKIP.notSaved);
          }
        }
      }
    }
  }

  const notes: string[] = [];
  const unusable = fresh.filter((d) => d.phoneUnusable).length;
  if (unusable) notes.push(`${plural(unusable, "phone number is", "phone numbers are")} not a usable number as written in Dentolize: kept in the patient's notes, with the phone left empty.`);
  const noPhone = fresh.filter((d) => !d.phone && !d.phoneUnusable).length;
  if (noPhone) notes.push(`${plural(noPhone, "patient has", "patients have")} no phone number in the file.`);

  const summary: ImportSummary = {
    kind: "patients",
    dryRun,
    rows: sheet.rows.length,
    created,
    alreadyThere: drafts.length - fresh.length,
    skipped: skips.list,
    skippedCount: skips.count,
    skippedReasons: skips.byReason(),
    patientsAddedFromAppointments: 0,
    doctors: { matched: [], unmatched: [], created: [] },
    servicesCreated: [],
    adjusted: 0,
    notes,
  };
  if (!dryRun) {
    await audit({
      tenantId,
      actorId: actor.id,
      actorEmail: actor.email,
      ip: actor.ip,
      action: "import.dentolize.patients",
      entity: "Tenant",
      entityId: tenantId,
      patientId: null,
      after: { rows: summary.rows, created, alreadyThere: summary.alreadyThere, skipped: skips.count, skippedReasons: summary.skippedReasons },
    });
  }
  return summary;
}

// ── Appointments ──────────────────────────────────────────────────────────────

const ENDED_WITHOUT_VISIT: readonly AppointmentStatus[] = ["CANCELLED", "NO_SHOW"];
const AWAITED: readonly AppointmentStatus[] = ["SCHEDULED", "CONFIRMED"];
/** The recall sweep writes to patients about visits cancelled or missed in the last 14 days; a day more for safety. */
const RECALL_WINDOW_MS = 15 * 86_400_000;

type AppointmentRow = Prisma.AppointmentCreateManyInput;

interface Planned {
  draft: AppointmentDraft;
  data: AppointmentRow;
  adjusted: boolean;
}

/**
 * Write one booking. Should the database refuse it because the room or the
 * doctor is taken at that time (its two no-overlap rules), it is written
 * without the one that clashes, named in its notes instead; the rule's name in
 * the error says which, and when it does not the room goes first, then the
 * doctor. `ok: false` when it still cannot be saved.
 */
export async function insertAppointment(data: AppointmentRow, doctorName: string | null): Promise<{ ok: true; adjusted: boolean } | { ok: false }> {
  const attempt: AppointmentRow = { ...data };
  let adjusted = false;
  for (let tries = 0; tries < 3; tries += 1) {
    try {
      await db.appointment.create({ data: attempt, select: { id: true } });
      return { ok: true, adjusted };
    } catch (err) {
      if (!isExclusionViolation(err)) {
        console.error("[import] a booking could not be saved", err);
        return { ok: false };
      }
      const message = err instanceof Error ? err.message : "";
      const hasRoom = attempt.room !== null && attempt.room !== undefined;
      const hasDoctor = attempt.doctorId !== null && attempt.doctorId !== undefined;
      const onDoctor = message.includes("appointments_doctor_no_overlap");
      if (hasRoom && !(onDoctor && hasDoctor)) {
        attempt.notes = withNote(attempt.notes ?? null, droppedNote({ room: attempt.room ?? null, doctor: null }));
        attempt.room = null;
      } else if (hasDoctor) {
        attempt.notes = withNote(attempt.notes ?? null, droppedNote({ room: null, doctor: doctorName ?? "the doctor" }));
        attempt.doctorId = null;
      } else {
        return { ok: false };
      }
      adjusted = true;
    }
  }
  return { ok: false };
}

async function importAppointments(tenantId: string, sheet: ParsedSheet, options: ImportOptions, actor: ImportActor): Promise<ImportSummary> {
  const now = options.now ?? new Date();
  const dryRun = Boolean(options.dryRun);
  const timezone = await getTenantTimezone(tenantId);
  const clinic = await db.clinic.findFirst({ where: { tenantId, ...notDeleted }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } });
  const clinicId = clinic?.id ?? null;
  const skips = new Skips();
  const notes: string[] = [];

  const mapped: AppointmentDraft[] = [];
  for (const row of sheet.rows) {
    const m = mapAppointmentRow(row, { timezone, now });
    if (m.ok) mapped.push(m.draft);
    else skips.add(row.row, m.reason);
  }
  const { kept, repeats } = dropRepeats(mapped);
  let alreadyThere = repeats.length;
  if (repeats.length) {
    notes.push(`${plural(repeats.length, "row repeats", "rows repeat")} another row of the file (the same patient at the same time): one booking is kept for each, the one that got furthest.`);
  }

  // Patients: by file number; one the clinic does not have is added from the row's name and phone.
  const patientIds = await patientsByFileNumber(tenantId, [...new Set(kept.map((d) => d.fileNumber))]);
  const unknown = new Map<string, AppointmentDraft>();
  for (const d of kept) {
    if (patientIds.has(d.fileNumber)) continue;
    const current = unknown.get(d.fileNumber);
    if (!current || (!current.patientName && d.patientName)) unknown.set(d.fileNumber, d);
  }
  const toAdd = [...unknown.values()].filter((d) => d.patientName);
  let patientsAdded = toAdd.length;
  if (dryRun) {
    for (const d of toAdd) patientIds.set(d.fileNumber, `${NEW}${d.fileNumber}`);
  } else if (toAdd.length) {
    patientsAdded = 0;
    const minimal = (d: AppointmentDraft): Prisma.PatientCreateManyInput => ({
      tenantId,
      fileNumber: d.fileNumber,
      fullName: d.patientName ?? "",
      phone: d.patientPhone,
      whatsapp: null,
      ...(d.patientCreatedAt ? { createdAt: d.patientCreatedAt } : {}),
    });
    for (const part of chunks(toAdd, 500)) {
      try {
        patientsAdded += (await db.patient.createMany({ data: part.map(minimal) })).count;
      } catch (err) {
        console.error("[import] a batch of patients from the appointments file failed; writing its rows one by one", err);
        for (const d of part) {
          try {
            await db.patient.create({ data: minimal(d), select: { id: true } });
            patientsAdded += 1;
          } catch (rowErr) {
            console.error(`[import] the patient of row ${d.row} could not be added`, rowErr);
          }
        }
      }
    }
    for (const [number, id] of await patientsByFileNumber(tenantId, toAdd.map((d) => d.fileNumber))) patientIds.set(number, id);
  }
  const withPatient = kept.filter((d) => {
    if (patientIds.has(d.fileNumber)) return true;
    skips.add(d.row, unknown.get(d.fileNumber)?.patientName ? SKIP.patientNotAdded : SKIP.newPatientNoName);
    return false;
  });
  const patientOf = (d: AppointmentDraft) => patientIds.get(d.fileNumber)!;

  // Already there: the same patient at the same times, whatever became of that booking since.
  const have = new Set<string>();
  const knownIds = [...new Set(withPatient.map(patientOf))].filter((id) => !id.startsWith(NEW));
  if (knownIds.length) {
    const first = new Date(Math.min(...withPatient.map((d) => d.startsAt.getTime())));
    const last = new Date(Math.max(...withPatient.map((d) => d.startsAt.getTime())));
    for (const part of chunks(knownIds, 5000)) {
      const rows = await db.appointment.findMany({
        where: { tenantId, patientId: { in: part }, startsAt: { gte: first, lte: last } },
        select: { patientId: true, startsAt: true, endsAt: true },
      });
      for (const r of rows) have.add(slotKey(r.patientId, r.startsAt, r.endsAt));
    }
  }
  const fresh = withPatient.filter((d) => {
    if (!have.has(slotKey(patientOf(d), d.startsAt, d.endsAt))) return true;
    alreadyThere += 1;
    return false;
  });

  // Doctors: the team's bookable people by name; the others are added (when asked) or stay a name in the notes.
  const staff = await db.user.findMany({
    where: { tenantId, ...notDeleted, role: { in: [...BOOKABLE_ROLES] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, fullName: true, status: true, isClinician: true },
  });
  const rank = (u: (typeof staff)[number]) => (u.status === "ACTIVE" ? 0 : 2) + (u.isClinician ? 0 : 1);
  const staffByKey = new Map<string, string>();
  for (const u of [...staff].sort((a, b) => rank(a) - rank(b))) {
    const key = u.fullName ? doctorNameKey(u.fullName) : "";
    if (key && !staffByKey.has(key)) staffByKey.set(key, u.id);
  }
  const spellings = new Map<string, string[]>();
  for (const d of fresh) {
    if (!d.doctorKey || !d.doctorName) continue;
    const names = spellings.get(d.doctorKey) ?? [];
    if (!names.includes(d.doctorName)) names.push(d.doctorName);
    spellings.set(d.doctorKey, names);
  }
  const doctorIds = new Map<string, string>();
  const doctors: ImportSummary["doctors"] = { matched: [], unmatched: [], created: [] };
  const doctorsCreated: { id: string; fullName: string; email: string }[] = [];
  const unmatchedKeys: string[] = [];
  for (const [key, names] of spellings) {
    const id = staffByKey.get(key);
    if (id) {
      doctorIds.set(key, id);
      doctors.matched.push(...names);
    } else {
      unmatchedKeys.push(key);
      doctors.unmatched.push(...names);
    }
  }
  if (options.createDoctors && unmatchedKeys.length) {
    // The names already used before "@" by this clinic's accounts: a new placeholder address takes a free one.
    const emails = new Set((await db.user.findMany({ where: { tenantId }, select: { email: true } })).map((u) => u.email.toLowerCase().split("@")[0]!));
    for (const key of unmatchedKeys) {
      const fullName = spellings.get(key)![0]!;
      const email = placeholderEmail(fullName, emails);
      if (dryRun) {
        doctorIds.set(key, `${NEW}${key}`);
      } else {
        // No password and an address that receives no mail: the account is a name on the calendar until the owner invites the person.
        const user = await db.user.create({
          data: { tenantId, clinicId, role: "DOCTOR", email, fullName, passwordHash: null, status: "ACTIVE", isClinician: true },
          select: { id: true },
        });
        doctorIds.set(key, user.id);
        doctorsCreated.push({ id: user.id, fullName, email });
      }
      doctors.created.push(fullName);
    }
  }

  // Services: the clinic's own by name; a type it does not have yet is added to the list, without prices.
  const treatments = await db.treatment.findMany({ where: { tenantId }, orderBy: [{ active: "desc" }, { createdAt: "asc" }], select: { id: true, key: true, name: true, sortOrder: true } });
  const serviceIds = new Map<string, string>();
  for (const t of treatments) if (!serviceIds.has(serviceNameKey(t.name))) serviceIds.set(serviceNameKey(t.name), t.id);
  const keys = new Set(treatments.map((t) => t.key));
  let sortOrder = treatments.reduce((max, t) => Math.max(max, t.sortOrder), 0);
  const servicesCreated: string[] = [];
  for (const name of new Set(fresh.map((d) => d.service).filter((s): s is string => s !== null))) {
    const nameKey = serviceNameKey(name);
    if (serviceIds.has(nameKey)) continue;
    const key = uniqueKey(serviceKeyBase(name), keys);
    sortOrder += 10;
    if (dryRun) {
      serviceIds.set(nameKey, `${NEW}${key}`);
    } else {
      const row = await db.treatment.create({ data: { tenantId, key, name, category: serviceCategoryOf(name), active: true, sortOrder }, select: { id: true } });
      serviceIds.set(nameKey, row.id);
    }
    servicesCreated.push(name);
  }

  // Slots: the database lets no doctor and no room hold two live bookings at once. History does overlap,
  // so a booking that would clash is planned without the room or the doctor it clashes on.
  const book = new SlotBook();
  const holding = fresh.filter((d) => holdsSlot(d.status));
  if (holding.length) {
    const from = new Date(Math.min(...holding.map((d) => d.startsAt.getTime())));
    const to = new Date(Math.max(...holding.map((d) => d.endsAt.getTime())));
    const taken = await db.appointment.findMany({
      where: { tenantId, ...notDeleted, status: { notIn: ["CANCELLED", "NO_SHOW", "WAITLISTED"] }, startsAt: { lt: to }, endsAt: { gt: from } },
      select: { doctorId: true, room: true, startsAt: true, endsAt: true },
    });
    for (const t of taken) book.add(t);
  }

  let adjusted = 0;
  let quietCancellations = 0;
  let ahead = 0;
  const planned: Planned[] = [];
  for (const d of writeOrder(fresh)) {
    let doctorId = d.doctorKey ? (doctorIds.get(d.doctorKey) ?? null) : null;
    let room = d.room;
    let rowNotes = d.notes;
    if (d.doctorName && !doctorId) rowNotes = withNote(rowNotes, `Doctor in Dentolize: ${d.doctorName}`);
    let rowAdjusted = false;
    if (holdsSlot(d.status)) {
      const clash = book.clashes({ doctorId, room, startsAt: d.startsAt, endsAt: d.endsAt });
      if (clash.room || clash.doctor) {
        rowNotes = withNote(rowNotes, droppedNote({ room: clash.room ? room : null, doctor: clash.doctor ? d.doctorName : null }));
        if (clash.room) room = null;
        if (clash.doctor) doctorId = null;
        rowAdjusted = true;
        adjusted += 1;
      }
      book.add({ doctorId, room, startsAt: d.startsAt, endsAt: d.endsAt });
    }
    const isAhead = d.startsAt.getTime() > now.getTime();
    if (isAhead && AWAITED.includes(d.status)) ahead += 1;
    const recentlyEnded = ENDED_WITHOUT_VISIT.includes(d.status) && d.updatedAt !== null && d.updatedAt.getTime() > now.getTime() - RECALL_WINDOW_MS;
    if (recentlyEnded) quietCancellations += 1;
    const treatmentId = d.service ? (serviceIds.get(serviceNameKey(d.service)) ?? null) : null;
    planned.push({
      draft: d,
      adjusted: rowAdjusted,
      data: {
        tenantId,
        clinicId,
        patientId: patientOf(d),
        doctorId,
        room,
        startsAt: d.startsAt,
        endsAt: d.endsAt,
        status: d.status,
        reason: d.reason,
        notes: rowNotes,
        source: "IN_PERSON",
        cancelReason: d.cancelReason,
        statusChangedAt: recentlyEnded ? null : d.updatedAt,
        kind: d.kind,
        treatmentId,
        confirmedAt: d.confirmedAt,
        checkedInAt: d.checkedInAt,
        // See the note at the top: nothing imported is reminded or flagged on its own.
        reminderSentAt: isAhead ? now : null,
        finalReminderSentAt: isAhead ? now : null,
        depositRequestedAt: isAhead ? now : null,
        depositReminderSentAt: isAhead ? now : null,
        lateFlaggedAt: !isAhead && AWAITED.includes(d.status) ? now : null,
        ...(d.createdAt ? { createdAt: d.createdAt } : {}),
      },
    });
  }

  let created = planned.length;
  if (!dryRun) {
    created = 0;
    for (const part of chunks(planned, 200)) {
      try {
        created += (await db.appointment.createMany({ data: part.map((p) => p.data) })).count;
      } catch {
        // The plan was overtaken (a booking made meanwhile) or one row is refused: this part goes in a row at a time,
        // so one failure costs one row.
        for (const p of part) {
          const result = await insertAppointment(p.data, p.draft.doctorName);
          if (!result.ok) {
            if (p.adjusted) adjusted -= 1;
            skips.add(p.draft.row, SKIP.notSaved);
            continue;
          }
          created += 1;
          if (result.adjusted && !p.adjusted) adjusted += 1;
        }
      }
    }
  }

  if (adjusted) {
    notes.push(`${plural(adjusted, "booking overlaps", "bookings overlap")} another one for the same doctor or room: saved without the one that clashes, which is named in the booking's notes.`);
  }
  if (doctors.unmatched.length && !options.createDoctors) {
    notes.push("Bookings of a doctor who is not on the team are saved without a doctor; the name from Dentolize is in the booking's notes.");
  }
  if (ahead) notes.push(`${plural(ahead, "booking is", "bookings are")} still ahead: no automatic reminder goes to these patients.`);
  if (quietCancellations) {
    notes.push(`${plural(quietCancellations, "visit", "visits")} cancelled or missed in the last two weeks: saved so that no automatic message about a missed visit goes out.`);
  }

  const summary: ImportSummary = {
    kind: "appointments",
    dryRun,
    rows: sheet.rows.length,
    created,
    alreadyThere,
    skipped: skips.list,
    skippedCount: skips.count,
    skippedReasons: skips.byReason(),
    patientsAddedFromAppointments: patientsAdded,
    doctors,
    servicesCreated,
    adjusted,
    notes,
  };
  if (!dryRun) {
    await audit({
      tenantId,
      actorId: actor.id,
      actorEmail: actor.email,
      ip: actor.ip,
      action: "import.dentolize.appointments",
      entity: "Tenant",
      entityId: tenantId,
      patientId: null,
      after: {
        rows: summary.rows,
        created,
        alreadyThere,
        skipped: skips.count,
        skippedReasons: summary.skippedReasons,
        patientsAddedFromAppointments: patientsAdded,
        adjusted,
        doctorsCreated,
        servicesCreated,
      },
    });
  }
  return summary;
}
