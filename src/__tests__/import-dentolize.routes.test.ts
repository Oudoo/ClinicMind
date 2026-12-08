/**
 * Settings → Import data over the real route handler and the test database:
 * the patients file (check, import, import again), the appointments file
 * (calendar notes left out, a patient added from it, doctors matched by name,
 * services added, overlaps), who may import, and that one clinic's import
 * never touches another's. Every name and number here is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import writeXlsxFile from "write-excel-file/node";
import { systemDb as db, withTenant } from "@/lib/db";
import { authenticateWithPassword } from "@/lib/auth/login";
import { POST as importRoute } from "@/app/api/import/dentolize/route";
import { GET as listPatientsRoute } from "@/app/api/patients/route";
import { listDepositsToCollect, sendDepositRequests } from "@/modules/appointments/deposits";
import { sendAppointmentReminders } from "@/modules/appointments/reminders";
import { importDentolize, insertAppointment } from "@/modules/import/dentolize-import";
import type { ImportSummary } from "@/modules/import/types";
import { sheetFromGrid, type Cell } from "@/modules/import/xlsx";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, runAsSystem, sessionCookieFor } from "@/test/db";

// The reminder job is called directly below, as the scheduler calls it: across clinics.
runAsSystem();

/** A date cell: the clinic's wall clock, as Dentolize exports it. */
const wall = (y: number, m: number, d: number, h = 0, min = 0) => new Date(Date.UTC(y, m - 1, d, h, min));
type Row = Record<string, Cell>;

function grid(headers: readonly string[], rows: readonly Row[]): Cell[][] {
  return [[...headers], ...rows.map((r) => headers.map((h) => r[h] ?? null))];
}

async function workbook(headers: readonly string[], rows: readonly Row[]): Promise<Buffer> {
  const cells = grid(headers, rows).map((line) => line.map((v) => (v instanceof Date ? { value: v, type: Date, format: "dd/mm/yyyy hh:mm" } : v)));
  return writeXlsxFile(cells).toBuffer();
}

const PATIENT_HEADERS = ["#", "First Name", "Last Name", "ID", "Phone Number", "Phone Number Valid", "Secondary Number", "Gender", "Details", "Nationality", "Date of Birth", "Birthday Valid", "Referral", "Created", "patientTags", "Balance"] as const;
const PATIENTS: Row[] = [
  { "#": 1, "First Name": "Nadia", "Last Name": "Example", ID: 865, "Phone Number": "+2_01012345678", "Phone Number Valid": true, "Secondary Number": "+2_01112345678", Gender: "female", Nationality: "EG", "Date of Birth": wall(1991, 5, 3), "Birthday Valid": true, Referral: "Instagram", Created: wall(2026, 1, 20, 14, 30), patientTags: "VIP", Balance: 1500 },
  { "#": 2, "First Name": "Omar", "Last Name": "Sample", ID: 0, "Phone Number": "+2_ 0101 2345679", "Phone Number Valid": true, Gender: "male", Nationality: "EG", "Date of Birth": wall(2026, 2, 2, 12, 0), "Birthday Valid": true, Created: wall(2026, 2, 2, 18, 5), Balance: 0 },
  { "#": 3, "First Name": "Laila", "Last Name": "Invented", ID: 12, "Phone Number": "+2_123", "Phone Number Valid": false, Details: "Knee", Nationality: "YE", Referral: "Dr Karim Sample", Created: wall(2026, 3, 1, 10, 0), Balance: 0 },
  { "#": 4, "First Name": null, "Last Name": null, ID: 13, "Phone Number": "+2_01012345670", Created: wall(2026, 3, 1, 10, 0) },
  { "#": 5, "First Name": "Twin", "Last Name": "Row", ID: 865, "Phone Number": "+2_01012345671", Created: wall(2026, 3, 1, 10, 0) },
];

const APPOINTMENT_HEADERS = ["#", "Start", "End", "Status", "Room", "Type", "Cancellation Reason", "Checked In", "Patient", "Patient ID", "Phone Number", "Doctor", "Created", "Last Updated", "Details", "Title", "Total Payments"] as const;
const SESSION = "جلسة علاج طبيعي - Physiotherapy Session";
const visit = (n: number, patient: [string, string], start: Date, end: Date, more: Row = {}): Row => ({
  "#": n,
  Start: start,
  End: end,
  Status: "Completed",
  Room: "Room 2",
  Type: SESSION,
  Patient: patient[0],
  "Patient ID": patient[1],
  "Phone Number": "+2 01012345678",
  Doctor: "Dr. SamiraNabil",
  Created: wall(2026, 3, 1, 12, 0),
  "Last Updated": wall(2026, 3, 10, 18, 5),
  "Total Payments": 400,
  ...more,
});
const NADIA: [string, string] = ["Nadia Example", "#865"];
const OMAR: [string, string] = ["Omar Sample", "#0"];
const APPOINTMENTS: Row[] = [
  // 1. A visit that happened, with the clinic's own doctor (spelled differently in the file).
  visit(1, NADIA, wall(2026, 3, 10, 17, 0), wall(2026, 3, 10, 18, 0), { "Checked In": wall(2026, 3, 10, 16, 55) }),
  // 2. A calendar note: no patient.
  { "#": 2, Start: wall(2026, 3, 10, 9, 0), End: wall(2026, 3, 10, 10, 0), Status: "Note", Room: "Room 2", Type: "others", Doctor: "Dr. SamiraNabil", Title: "busy", Created: wall(2026, 3, 1, 12, 0), "Last Updated": wall(2026, 3, 1, 12, 0) },
  // 3. A patient the clinic does not have yet.
  visit(3, ["Hana Newcomer", "#901"], wall(2026, 3, 11, 12, 0), wall(2026, 3, 11, 13, 0), { Room: "Gym", "Phone Number": "+2 01212345678", Type: "Follow Up - متابعة" }),
  // 4. Still open at the same time as visit 1, same doctor and room: it cannot hold either.
  visit(4, OMAR, wall(2026, 3, 10, 17, 30), wall(2026, 3, 10, 18, 30), { Status: "Open" }),
  // 5. Cancelled at that time too: a cancelled booking holds no slot.
  visit(5, OMAR, wall(2026, 3, 10, 17, 0), wall(2026, 3, 10, 18, 0), { Status: "Canceled", "Cancellation Reason": "canceled by patient" }),
  // 6. A doctor who is not on the team, in another room.
  visit(6, OMAR, wall(2026, 3, 12, 15, 0), wall(2026, 3, 12, 16, 0), { Room: "Room 1", Doctor: "Dr Tarek Visiting", Type: "others", Details: "Brought a scan" }),
  // 7. The same visit as 1, entered twice in Dentolize and never closed.
  visit(7, NADIA, wall(2026, 3, 10, 17, 0), wall(2026, 3, 10, 18, 0), { Status: "Open", Room: "Gym" }),
];

describe.skipIf(!dbTestsEnabled)("importing from Dentolize", () => {
  const created: string[] = [];
  let a: { id: string };
  let b: { id: string };
  let ownerCookie: string;
  let receptionCookie: string;
  let ownerBCookie: string;
  let samira: { id: string };
  let patientsFile: Buffer;
  let appointmentsFile: Buffer;

  function upload(file: Buffer | Blob, fields: Record<string, string>, opts: { cookie?: string; name?: string; origin?: string } = {}): Request {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.set(k, v);
    body.set("file", file instanceof Blob ? file : new File([new Uint8Array(file)], opts.name ?? "export.xlsx"), opts.name ?? "export.xlsx");
    const headers = new Headers();
    if (opts.cookie) headers.set("cookie", opts.cookie);
    if (opts.origin) headers.set("origin", opts.origin);
    return new Request("http://localhost:3000/api/import/dentolize", { method: "POST", headers, body });
  }
  async function post(file: Buffer, fields: Record<string, string>, opts: { cookie?: string; name?: string; origin?: string } = {}) {
    const res = await importRoute(upload(file, fields, { cookie: ownerCookie, ...opts }));
    const text = await res.text();
    return { res, text, json: JSON.parse(text) as ImportSummary & { error?: string; message?: string } };
  }
  const patientOf = (tenantId: string, fileNumber: string) => db.patient.findFirstOrThrow({ where: { tenantId, fileNumber } });

  beforeAll(async () => {
    const stamp = Date.now().toString(36);
    a = await createTenant({ slug: `imp-a-${stamp}` });
    b = await createTenant({ slug: `imp-b-${stamp}` });
    created.push(a.id, b.id);
    const owner = await createUser({ tenantId: a.id, role: "CLINIC_OWNER", fullName: "Owner Person", isClinician: false });
    const reception = await createUser({ tenantId: a.id, role: "RECEPTIONIST" });
    samira = await createUser({ tenantId: a.id, role: "DOCTOR", fullName: "Dr Samira Nabil" });
    const ownerB = await createUser({ tenantId: b.id, role: "CLINIC_OWNER" });
    ownerCookie = await sessionCookieFor(owner.id);
    receptionCookie = await sessionCookieFor(reception.id);
    ownerBCookie = await sessionCookieFor(ownerB.id);
    // The other clinic has a patient with the same file number, and its own doctor of the same name.
    await db.patient.create({ data: { tenantId: b.id, fullName: "Other Clinic Patient", fileNumber: "865", phone: "+201000000001" } });
    await createUser({ tenantId: b.id, role: "DOCTOR", fullName: "Dr Samira Nabil" });
    patientsFile = await workbook(PATIENT_HEADERS, PATIENTS);
    appointmentsFile = await workbook(APPOINTMENT_HEADERS, APPOINTMENTS);
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  it("only the owner imports: 401 without a session, 403 for reception and from another origin; nothing is written", async () => {
    expect((await importRoute(upload(patientsFile, { kind: "patients" }))).status).toBe(401);
    expect((await post(patientsFile, { kind: "patients" }, { cookie: receptionCookie })).res.status).toBe(403);
    expect((await post(patientsFile, { kind: "patients" }, { origin: "https://evil.example" })).res.status).toBe(403);
    expect(await db.patient.count({ where: { tenantId: a.id } })).toBe(0);
  });

  it("refuses a file that is not the export it is said to be, with a sentence for the owner", async () => {
    const wrongKind = await post(appointmentsFile, { kind: "patients" });
    expect(wrongKind.res.status).toBe(422);
    expect(wrongKind.json).toMatchObject({ error: "invalid_file" });
    expect(wrongKind.json.message).toContain("This does not look like a Dentolize patients export: no 'ID', 'First Name' or 'Last Name' column.");
    expect(wrongKind.json.message).toContain("It looks like the appointments export");
    expect((await post(patientsFile, { kind: "patients" }, { name: "patients.csv" })).res.status).toBe(422);
    const notExcel = await post(Buffer.from("ID,First Name\n1,A\n"), { kind: "patients" });
    expect(notExcel.res.status).toBe(422);
    expect(notExcel.json.message).toMatch(/not an Excel \.xlsx file/);
    expect((await post(patientsFile, { kind: "invoices" })).res.status).toBe(422);
    expect((await post(patientsFile, {})).res.status).toBe(422);
    const tooLarge = await importRoute(upload(new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.xlsx"), { kind: "patients" }, { cookie: ownerCookie, name: "big.xlsx" }));
    expect(tooLarge.status).toBe(413);
    expect(await db.patient.count({ where: { tenantId: a.id } })).toBe(0);
  });

  it("checks the patients file without writing, then imports it; the answer carries counts, never a patient", async () => {
    const check = await post(patientsFile, { kind: "patients", dryRun: "1" });
    expect(check.res.status).toBe(200);
    expect(check.json).toMatchObject({ kind: "patients", dryRun: true, rows: 5, created: 3, alreadyThere: 0, skippedCount: 2 });
    expect(check.json.skipped).toEqual([
      { row: 5, reason: "No patient name" },
      { row: 6, reason: "The same patient number is on an earlier row" },
    ]);
    expect(await db.patient.count({ where: { tenantId: a.id } })).toBe(0);
    expect(await db.auditLog.count({ where: { tenantId: a.id, action: "import.dentolize.patients" } })).toBe(0);

    const done = await post(patientsFile, { kind: "patients" });
    expect(done.res.status).toBe(200);
    expect(done.json).toMatchObject({ ...check.json, dryRun: false });
    for (const text of [check.text, done.text]) {
      for (const secret of ["Nadia", "Omar", "Laila", "01012345678", "Knee"]) expect(text).not.toContain(secret);
    }

    const nadia = await patientOf(a.id, "865");
    expect(nadia).toMatchObject({ fullName: "Nadia Example", gender: "FEMALE", phone: "+201012345678", whatsapp: null, tags: ["VIP"], source: "INSTAGRAM_ORGANIC", referredBy: "Instagram", notes: "Second phone: +201112345678", language: "ar" });
    expect(nadia.dateOfBirth?.toISOString()).toBe("1991-05-03T00:00:00.000Z");
    // 14:30 on the clinic's wall (Cairo, UTC+2 in January).
    expect(nadia.createdAt.toISOString()).toBe("2026-01-20T12:30:00.000Z");
    const omar = await patientOf(a.id, "0");
    // The "birthday" is the day the record was made: not kept.
    expect(omar).toMatchObject({ fullName: "Omar Sample", gender: "MALE", phone: "+201012345679", dateOfBirth: null, source: null, notes: null });
    const laila = await patientOf(a.id, "12");
    expect(laila).toMatchObject({ gender: "UNDISCLOSED", phone: null, source: "REFERRAL", referredBy: "Dr Karim Sample" });
    expect(laila.notes).toBe("Knee\nPhone as written in Dentolize: +2_123\nNationality: YE");

    const entries = await db.auditLog.findMany({ where: { tenantId: a.id, action: "import.dentolize.patients" } });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ entity: "Tenant", entityId: a.id, patientId: null });
    expect(entries[0]!.after).toMatchObject({ rows: 5, created: 3, alreadyThere: 0, skipped: 2 });
    // No audit entry per row.
    expect(await db.auditLog.count({ where: { tenantId: a.id, action: { startsWith: "patient." } } })).toBe(0);
  });

  it("importing the patients file again adds nobody and changes nobody", async () => {
    await db.patient.updateMany({ where: { tenantId: a.id, fileNumber: "865" }, data: { phone: "+201099999999" } });
    const again = await post(patientsFile, { kind: "patients" });
    expect(again.json).toMatchObject({ created: 0, alreadyThere: 3, skippedCount: 2 });
    expect(await db.patient.count({ where: { tenantId: a.id } })).toBe(3);
    expect((await patientOf(a.id, "865")).phone).toBe("+201099999999");
    await db.patient.updateMany({ where: { tenantId: a.id, fileNumber: "865" }, data: { phone: "+201012345678" } });
  });

  it("finds a patient by file number, with or without the #, and only the whole number", async () => {
    const search = async (q: string) => {
      const res = await listPatientsRoute(request(`/api/patients?q=${encodeURIComponent(q)}`, { cookie: ownerCookie }));
      const body = (await res.json()) as { patients: { fileNumber: string | null; exact: boolean }[] };
      return body.patients.map((p) => `${p.fileNumber}${p.exact ? "!" : ""}`);
    };
    expect(await search("#865")).toEqual(["865!"]);
    expect(await search("865")).toEqual(["865!"]);
    expect(await search("# 12")).toEqual(["12!"]);
    expect(await search("#0")).toEqual(["0!"]);
    expect(await search("#86")).toEqual([]);
    // The other clinic's #865 is never found from here.
    expect(await search("Other Clinic")).toEqual([]);
  });

  it("checks the appointments file: notes left out, the new patient, the doctors, the services and the overlap, with nothing written", async () => {
    const check = await post(appointmentsFile, { kind: "appointments", dryRun: "1" });
    expect(check.res.status).toBe(200);
    expect(check.json).toMatchObject({
      kind: "appointments",
      dryRun: true,
      rows: 7,
      created: 5,
      // Row 8 repeats row 2 (the same visit entered twice).
      alreadyThere: 1,
      skippedCount: 1,
      skipped: [{ row: 3, reason: "A calendar note, not a booking" }],
      skippedReasons: [{ reason: "A calendar note, not a booking", count: 1 }],
      patientsAddedFromAppointments: 1,
      doctors: { matched: ["Dr. SamiraNabil"], unmatched: ["Dr Tarek Visiting"], created: [] },
      servicesCreated: [SESSION, "Follow Up - متابعة"],
      adjusted: 1,
    });
    for (const secret of ["Nadia", "Omar", "Hana", "01012345678", "scan"]) expect(check.text).not.toContain(secret);
    expect(await db.appointment.count({ where: { tenantId: a.id } })).toBe(0);
    expect(await db.patient.count({ where: { tenantId: a.id } })).toBe(3);
    expect(await db.treatment.count({ where: { tenantId: a.id } })).toBe(0);
    expect(await db.user.count({ where: { tenantId: a.id } })).toBe(3);

    const withDoctors = await post(appointmentsFile, { kind: "appointments", dryRun: "1", createDoctors: "1" });
    expect(withDoctors.json.doctors).toEqual({ matched: ["Dr. SamiraNabil"], unmatched: ["Dr Tarek Visiting"], created: ["Dr Tarek Visiting"] });
    expect(await db.user.count({ where: { tenantId: a.id } })).toBe(3);
  });

  it("imports the appointments as history: clinic time, status, kind, service, doctor by name, and no message to anyone", async () => {
    const done = await post(appointmentsFile, { kind: "appointments" });
    expect(done.res.status).toBe(200);
    expect(done.json).toMatchObject({ dryRun: false, rows: 7, created: 5, alreadyThere: 1, skippedCount: 1, patientsAddedFromAppointments: 1, adjusted: 1 });
    expect(done.json.doctors).toEqual({ matched: ["Dr. SamiraNabil"], unmatched: ["Dr Tarek Visiting"], created: [] });

    const nadia = await patientOf(a.id, "865");
    const omar = await patientOf(a.id, "0");
    const clinic = await db.clinic.findFirstOrThrow({ where: { tenantId: a.id } });
    const session = await db.treatment.findFirstOrThrow({ where: { tenantId: a.id, name: SESSION } });
    expect(session).toMatchObject({ key: "physiotherapy-session", category: "physio", active: true, priceFrom: null });
    expect(await db.treatment.findFirstOrThrow({ where: { tenantId: a.id, name: "Follow Up - متابعة" } })).toMatchObject({ key: "follow-up", category: "general" });
    // "others" is not a service.
    expect(await db.treatment.count({ where: { tenantId: a.id } })).toBe(2);

    // The visit that happened: 17:00 on the clinic's wall is 15:00 UTC in March; the completed copy won over the open one.
    const visits = await db.appointment.findMany({ where: { tenantId: a.id, patientId: nadia.id } });
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({ status: "COMPLETED", doctorId: samira.id, room: "Room 2", kind: "PROCEDURE", reason: SESSION, treatmentId: session.id, clinicId: clinic.id, source: "IN_PERSON", cancelReason: null, notes: null, createdById: null });
    expect(visits[0]!.startsAt.toISOString()).toBe("2026-03-10T15:00:00.000Z");
    expect(visits[0]!.endsAt.toISOString()).toBe("2026-03-10T16:00:00.000Z");
    expect(visits[0]!.createdAt.toISOString()).toBe("2026-03-01T10:00:00.000Z");
    expect(visits[0]!.confirmedAt?.toISOString()).toBe("2026-03-01T10:00:00.000Z");
    expect(visits[0]!.checkedInAt?.toISOString()).toBe("2026-03-10T14:55:00.000Z");
    expect(visits[0]!.statusChangedAt?.toISOString()).toBe("2026-03-10T16:05:00.000Z");

    // The patient the clinic did not have: name, phone and number, no WhatsApp.
    const hana = await patientOf(a.id, "901");
    expect(hana).toMatchObject({ fullName: "Hana Newcomer", phone: "+201212345678", whatsapp: null });
    expect(await db.appointment.findFirstOrThrow({ where: { tenantId: a.id, patientId: hana.id } })).toMatchObject({ kind: "FOLLOW_UP", status: "COMPLETED", room: "Gym", doctorId: samira.id });

    const omars = await db.appointment.findMany({ where: { tenantId: a.id, patientId: omar.id }, orderBy: [{ startsAt: "asc" }, { status: "asc" }] });
    expect(omars.map((o) => o.status)).toEqual(["CANCELLED", "SCHEDULED", "COMPLETED"]);
    const [cancelled, clashing, visiting] = omars;
    // Cancelled bookings hold no slot: room and doctor are kept.
    expect(cancelled).toMatchObject({ cancelReason: "canceled by patient", room: "Room 2", doctorId: samira.id, confirmedAt: null });
    // Open at the time of the visit that happened: saved without the room and the doctor, both named in the notes.
    expect(clashing).toMatchObject({ room: null, doctorId: null, lateFlaggedAt: expect.any(Date) });
    expect(clashing!.notes).toBe("Imported: room Room 2, Dr. SamiraNabil (not set on this booking because it overlaps another one)");
    // A doctor who is not on the team: no doctor, the name kept.
    expect(visiting).toMatchObject({ doctorId: null, room: "Room 1", kind: "CONSULTATION", treatmentId: null, reason: "others" });
    expect(visiting!.notes).toBe("Brought a scan\nDoctor in Dentolize: Dr Tarek Visiting");

    const entries = await db.auditLog.findMany({ where: { tenantId: a.id, action: "import.dentolize.appointments" } });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.after).toMatchObject({ rows: 7, created: 5, alreadyThere: 1, skipped: 1, patientsAddedFromAppointments: 1, adjusted: 1, doctorsCreated: [], servicesCreated: [SESSION, "Follow Up - متابعة"] });
    expect(await db.auditLog.count({ where: { tenantId: a.id, action: { startsWith: "appointment." } } })).toBe(0);
    // Nothing was sent and nobody was notified.
    expect(await db.message.count({ where: { tenantId: a.id } })).toBe(0);
    expect(await db.notification.count({ where: { tenantId: a.id } })).toBe(0);
    expect(await db.recall.count({ where: { tenantId: a.id } })).toBe(0);
  });

  it("importing the appointments file again adds nothing, even after a booking changed here", async () => {
    const omar = await patientOf(a.id, "0");
    expect((await db.appointment.updateMany({ where: { tenantId: a.id, patientId: omar.id, status: "SCHEDULED" }, data: { status: "CANCELLED", cancelReason: "Never came" } })).count).toBe(1);
    const again = await post(appointmentsFile, { kind: "appointments", createDoctors: "1" });
    expect(again.json).toMatchObject({ created: 0, alreadyThere: 6, skippedCount: 1, patientsAddedFromAppointments: 0, adjusted: 0, servicesCreated: [] });
    // Nothing new to book, so no doctor is added either.
    expect(again.json.doctors).toEqual({ matched: [], unmatched: [], created: [] });
    expect(await db.appointment.count({ where: { tenantId: a.id } })).toBe(5);
    expect(await db.patient.count({ where: { tenantId: a.id } })).toBe(4);
    expect(await db.user.count({ where: { tenantId: a.id } })).toBe(3);
    expect(await db.treatment.count({ where: { tenantId: a.id } })).toBe(2);
  });

  it("adds a doctor who is not on the team when asked: on the calendar, unable to sign in", async () => {
    const file = await workbook(APPOINTMENT_HEADERS, [
      visit(1, NADIA, wall(2026, 3, 20, 11, 0), wall(2026, 3, 20, 12, 0), { Doctor: "Dr Tarek Visiting", Room: "Room 1" }),
      visit(2, OMAR, wall(2026, 3, 20, 12, 0), wall(2026, 3, 20, 13, 0), { Doctor: "Dr. TarekVisiting", Room: "Room 1" }),
    ]);
    const done = await post(file, { kind: "appointments", createDoctors: "1" });
    expect(done.json).toMatchObject({ created: 2, adjusted: 0, servicesCreated: [] });
    // Two spellings, one person.
    expect(done.json.doctors).toEqual({ matched: [], unmatched: ["Dr Tarek Visiting", "Dr. TarekVisiting"], created: ["Dr Tarek Visiting"] });
    const tarek = await db.user.findFirstOrThrow({ where: { tenantId: a.id, fullName: "Dr Tarek Visiting" } });
    expect(tarek).toMatchObject({ role: "DOCTOR", status: "ACTIVE", isClinician: true, passwordHash: null, email: "imported-dr-tarek-visiting@import.invalid" });
    expect(await db.appointment.count({ where: { tenantId: a.id, doctorId: tarek.id } })).toBe(2);
    const entry = await db.auditLog.findFirstOrThrow({ where: { tenantId: a.id, action: "import.dentolize.appointments" }, orderBy: { createdAt: "desc" } });
    expect(entry.after).toMatchObject({ doctorsCreated: [{ id: tarek.id, fullName: "Dr Tarek Visiting", email: tarek.email }] });

    // No password is set, so no password opens the account.
    for (const password of ["", "password", "correct horse battery staple"]) {
      expect(await authenticateWithPassword({ email: tarek.email, password })).toEqual({ ok: false, reason: "invalid_credentials" });
    }
    expect(await db.session.count({ where: { userId: tarek.id } })).toBe(0);

    // A later file with the same doctor finds the account instead of making another.
    const later = await workbook(APPOINTMENT_HEADERS, [visit(1, NADIA, wall(2026, 3, 21, 11, 0), wall(2026, 3, 21, 12, 0), { Doctor: "dr tarek visiting", Room: "Room 1" })]);
    expect((await post(later, { kind: "appointments", createDoctors: "1" })).json.doctors).toEqual({ matched: ["dr tarek visiting"], unmatched: [], created: [] });
    expect(await db.user.count({ where: { tenantId: a.id, email: { endsWith: "@import.invalid" } } })).toBe(1);
  });

  it("plans around bookings already on the calendar, and the database's own refusal costs a booking its room or doctor, never the booking", async () => {
    const nadia = await patientOf(a.id, "865");
    const omar = await patientOf(a.id, "0");
    const hana = await patientOf(a.id, "901");
    const slot = { startsAt: new Date("2026-04-02T09:00:00Z"), endsAt: new Date("2026-04-02T10:00:00Z") };
    // Booked here, not imported: Dr Samira in Room 9 at 11:00 on the clinic's wall.
    await db.appointment.create({ data: { tenantId: a.id, patientId: hana.id, doctorId: samira.id, room: "Room 9", status: "CONFIRMED", ...slot } });

    // The file has another patient with her at that time, in another room: the room is kept, the doctor is not.
    const file = await workbook(APPOINTMENT_HEADERS, [visit(1, NADIA, wall(2026, 4, 2, 11, 30), wall(2026, 4, 2, 12, 30), { Room: "Room 8" })]);
    expect((await post(file, { kind: "appointments" })).json).toMatchObject({ created: 1, adjusted: 1 });
    const planned = await db.appointment.findFirstOrThrow({ where: { tenantId: a.id, patientId: nadia.id, room: "Room 8" } });
    expect(planned).toMatchObject({ doctorId: null, notes: "Imported: Dr. SamiraNabil (not set on this booking because it overlaps another one)" });

    // The plan overtaken (a booking made meanwhile): the database refuses the row, and it is written without what clashes.
    await withTenant(a.id, async () => {
      const base = { tenantId: a.id, patientId: omar.id, status: "COMPLETED" as const, ...slot };
      expect(await insertAppointment({ ...base, room: "Room 9", doctorId: null, notes: "Kept" }, null)).toEqual({ ok: true, adjusted: true });
      expect(await db.appointment.findFirstOrThrow({ where: { tenantId: a.id, patientId: omar.id, startsAt: slot.startsAt, notes: { startsWith: "Kept" } } })).toMatchObject({
        room: null,
        notes: "Kept\nImported: room Room 9 (not set on this booking because it overlaps another one)",
      });
      expect(await insertAppointment({ ...base, room: "Room 7", doctorId: samira.id }, "Dr Samira Nabil")).toEqual({ ok: true, adjusted: true });
      expect(await db.appointment.findFirstOrThrow({ where: { tenantId: a.id, patientId: omar.id, room: "Room 7" } })).toMatchObject({
        doctorId: null,
        notes: "Imported: Dr Samira Nabil (not set on this booking because it overlaps another one)",
      });
      // Both taken: both dropped, in two steps.
      expect(await insertAppointment({ ...base, room: "Room 9", doctorId: samira.id, reason: "both" }, "Dr Samira Nabil")).toEqual({ ok: true, adjusted: true });
      expect(await db.appointment.findFirstOrThrow({ where: { tenantId: a.id, reason: "both" } })).toMatchObject({ room: null, doctorId: null });
      // Nothing clashes: written as it is.
      expect(await insertAppointment({ ...base, startsAt: new Date("2026-04-03T09:00:00Z"), endsAt: new Date("2026-04-03T10:00:00Z"), room: "Room 9", doctorId: samira.id }, "Dr Samira Nabil")).toEqual({ ok: true, adjusted: false });
      // A row the database refuses for another reason is not saved, and says so.
      expect(await insertAppointment({ ...base, patientId: "no-such-patient", room: null, doctorId: null }, null)).toEqual({ ok: false });
    });
  });

  it("an imported booking still ahead is never reminded on its own, and a fresh cancellation starts no missed-visit message", async () => {
    // 13:00 in Cairo on 1 June 2026: outside the quiet hours.
    const now = new Date("2026-06-01T10:00:00Z");
    const sheet = sheetFromGrid(
      grid(APPOINTMENT_HEADERS, [
        // Tomorrow at 18:00: inside the 48-hour reminder's window.
        visit(1, NADIA, wall(2026, 6, 2, 18, 0), wall(2026, 6, 2, 19, 0), { Status: "Open", Room: "Room 3", Created: wall(2026, 5, 20, 12, 0), "Last Updated": wall(2026, 5, 20, 12, 0) }),
        // Cancelled three days ago, and one cancelled in March.
        visit(2, OMAR, wall(2026, 5, 30, 18, 0), wall(2026, 5, 30, 19, 0), { Status: "Canceled", Room: "Room 3", Created: wall(2026, 5, 20, 12, 0), "Last Updated": wall(2026, 5, 29, 12, 0) }),
        visit(3, OMAR, wall(2026, 3, 30, 18, 0), wall(2026, 3, 30, 19, 0), { Status: "No Show", Room: "Room 3", "Last Updated": wall(2026, 3, 30, 20, 0) }),
      ]),
    );
    const summary = await withTenant(a.id, () => importDentolize(a.id, "appointments", sheet, { now }));
    expect(summary).toMatchObject({ created: 3, adjusted: 0 });
    expect(summary.notes).toEqual([
      "1 booking is still ahead: no automatic reminder goes to these patients.",
      "1 visit cancelled or missed in the last two weeks: saved so that no automatic message about a missed visit goes out.",
    ]);

    const ahead = await db.appointment.findFirstOrThrow({ where: { tenantId: a.id, startsAt: new Date("2026-06-02T15:00:00Z") } });
    expect(ahead).toMatchObject({ status: "SCHEDULED", reminderSentAt: now, finalReminderSentAt: now, depositRequestedAt: now, depositReminderSentAt: now, lateFlaggedAt: null, confirmationRequestedAt: null });
    const recent = await db.appointment.findFirstOrThrow({ where: { tenantId: a.id, startsAt: new Date("2026-05-30T15:00:00Z") } });
    expect(recent).toMatchObject({ status: "CANCELLED", statusChangedAt: null });
    const old = await db.appointment.findFirstOrThrow({ where: { tenantId: a.id, startsAt: new Date("2026-03-30T16:00:00Z") } });
    expect(old.statusChangedAt?.toISOString()).toBe("2026-03-30T18:00:00.000Z");

    // The reminder job, run for this clinic at that moment, has nothing to send for the imported booking…
    expect(await sendAppointmentReminders(now, { tenantId: a.id })).toMatchObject({ sent: 0, failed: 0 });
    expect(await db.message.count({ where: { tenantId: a.id } })).toBe(0);
    // …nor does the deposit job ask for the deposit of its service: the desk sees it under Deposits to collect and is told, the patient is not written to.
    const implant = await db.treatment.create({ data: { tenantId: a.id, key: "implant-with-deposit", name: "Implant", depositAmount: 1_000 } });
    await db.appointment.update({ where: { id: ahead.id }, data: { treatmentId: implant.id } });
    expect((await listDepositsToCollect(a.id, now)).rows.map((r) => [r.appointmentId, r.due])).toEqual([[ahead.id, 1_000]]);
    expect(await sendDepositRequests(now, { tenantId: a.id })).toEqual({ tenants: 1, requested: 0, reminded: 0, failed: 0, flagged: 1 });
    expect(await db.message.count({ where: { tenantId: a.id } })).toBe(0);
    await db.appointment.update({ where: { id: ahead.id }, data: { treatmentId: null } });
    // …while a booking made here for the same time is one it does pick up (the patient has a phone and no WhatsApp).
    const hana = await patientOf(a.id, "901");
    await db.appointment.create({ data: { tenantId: a.id, patientId: hana.id, status: "SCHEDULED", startsAt: ahead.startsAt, endsAt: ahead.endsAt, createdAt: new Date("2026-05-20T10:00:00Z") } });
    const control = await sendAppointmentReminders(now, { tenantId: a.id });
    expect(control.sent + control.failed).toBe(1);
  });

  it("one clinic's import never reads or writes another's", async () => {
    // Clinic B kept its one patient and gained nothing from A's files.
    expect(await db.patient.count({ where: { tenantId: b.id } })).toBe(1);
    expect(await db.appointment.count({ where: { tenantId: b.id } })).toBe(0);
    expect(await db.treatment.count({ where: { tenantId: b.id } })).toBe(0);
    expect(await db.auditLog.count({ where: { tenantId: b.id, action: { startsWith: "import." } } })).toBe(0);
    // No appointment of A hangs on B's patient or B's doctor of the same name.
    const foreign = await db.appointment.count({ where: { tenantId: a.id, OR: [{ patient: { tenantId: b.id } }, { doctorId: { in: (await db.user.findMany({ where: { tenantId: b.id }, select: { id: true } })).map((u) => u.id) } }] } });
    expect(foreign).toBe(0);

    // B imports the same appointments file: its own #865 is used, the others are added to B, and A does not change.
    const before = { patients: await db.patient.count({ where: { tenantId: a.id } }), appointments: await db.appointment.count({ where: { tenantId: a.id } }) };
    const inB = await post(appointmentsFile, { kind: "appointments" }, { cookie: ownerBCookie });
    expect(inB.json).toMatchObject({ created: 5, patientsAddedFromAppointments: 2, alreadyThere: 1 });
    expect(inB.json.doctors).toEqual({ matched: ["Dr. SamiraNabil"], unmatched: ["Dr Tarek Visiting"], created: [] });
    const patientB = await patientOf(b.id, "865");
    expect(patientB.fullName).toBe("Other Clinic Patient");
    expect(await db.appointment.count({ where: { tenantId: b.id, patientId: patientB.id } })).toBe(1);
    expect(await db.appointment.count({ where: { tenantId: b.id, patient: { tenantId: { not: b.id } } } })).toBe(0);
    expect(await db.appointment.count({ where: { tenantId: b.id, doctorId: samira.id } })).toBe(0);
    expect({ patients: await db.patient.count({ where: { tenantId: a.id } }), appointments: await db.appointment.count({ where: { tenantId: a.id } }) }).toEqual(before);
  });
});
