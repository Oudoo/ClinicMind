/**
 * The Dentolize import's reading of a row, without a database: phones, dates
 * (and the junk birthdays the export carries), statuses, kinds of visit,
 * doctors' names, services, missing columns, and one real .xlsx round trip.
 * Every name and number here is invented.
 */
import { describe, expect, it } from "vitest";
import writeXlsxFile from "write-excel-file/node";
import {
  assertDentolizeHeaders,
  birthDateOf,
  doctorNameKey,
  dropRepeats,
  droppedNote,
  fileNumberOf,
  instantOf,
  kindOf,
  leadSourceOf,
  mapAppointmentRow,
  mapPatientRow,
  normaliseDentolizePhone,
  placeholderEmail,
  serviceCategoryOf,
  serviceKeyBase,
  serviceNameKey,
  serviceNameOf,
  SlotBook,
  statusOf,
  uniqueKey,
  wallClockOf,
  writeOrder,
  type AppointmentDraft,
} from "@/modules/import/dentolize";
import { assertXlsxUpload, ImportFileError, MAX_IMPORT_ROWS, readXlsx, sheetFromGrid, type Cell } from "@/modules/import/xlsx";

const TZ = "Africa/Cairo";
const NOW = new Date("2026-12-08T10:00:00Z");
const ctx = { timezone: TZ, now: NOW };
/** A date cell as a spreadsheet reader hands it over: the wall clock in the UTC fields. */
const wall = (y: number, m: number, d: number, h = 0, min = 0) => new Date(Date.UTC(y, m - 1, d, h, min));
const row = (cells: Record<string, Cell>, n = 2) => ({ row: n, cells });

function draftOf(cells: Record<string, Cell>): AppointmentDraft {
  const mapped = mapAppointmentRow(row(cells), ctx);
  if (!mapped.ok) throw new Error(mapped.reason);
  return mapped.draft;
}

const BOOKING: Record<string, Cell> = {
  Start: wall(2026, 3, 10, 17, 0),
  End: wall(2026, 3, 10, 18, 0),
  Status: "Completed",
  Room: "Room  2 ",
  Type: "جلسة علاج طبيعي - Physiotherapy Session",
  Patient: "Nadia Example",
  "Patient ID": "#865",
  "Phone Number": "+2 01012345678",
  Doctor: "Dr. SamiraNabil",
  Created: wall(2026, 3, 1, 12, 30),
  "Last Updated": wall(2026, 3, 10, 18, 5),
};

describe("Dentolize phones", () => {
  it("writes an Egyptian number as +20…, whatever the separator and spacing", () => {
    expect(normaliseDentolizePhone("+2_01012345678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+2 01012345678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+2_ 01012345678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+2_0101 2345678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+2 0 101 2345678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+2_٠١٠١٢٣٤٥٦٧٨")).toBe("+201012345678");
  });

  it("repairs the spellings staff typed: no leading 0, the country code twice, a + inside", () => {
    expect(normaliseDentolizePhone("+2_1012345678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+20_1012345678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+2_201012345678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+2_+20 101 234 5678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+2_00201012345678")).toBe("+201012345678");
    expect(normaliseDentolizePhone("+966_0501234567")).toBe("+966501234567");
    expect(normaliseDentolizePhone("01012345678")).toBe("+201012345678");
  });

  it("refuses what cannot be a phone number", () => {
    expect(normaliseDentolizePhone("+2_12")).toBeNull();
    expect(normaliseDentolizePhone("+2_123456")).toBeNull();
    expect(normaliseDentolizePhone("+2_")).toBeNull();
    expect(normaliseDentolizePhone("")).toBeNull();
    expect(normaliseDentolizePhone(null)).toBeNull();
    expect(normaliseDentolizePhone("+2_0101234567890123")).toBeNull();
  });
});

describe("Dentolize dates", () => {
  it("reads a date cell as the clinic's wall clock, in winter and in summer time", () => {
    // Cairo is UTC+2 in March and UTC+3 in July (summer time).
    expect(instantOf(wall(2026, 3, 10, 17, 0), TZ)?.toISOString()).toBe("2026-03-10T15:00:00.000Z");
    expect(instantOf(wall(2026, 7, 10, 17, 0), TZ)?.toISOString()).toBe("2026-07-10T14:00:00.000Z");
    expect(instantOf(wall(2026, 3, 10, 17, 0), "Europe/London")?.toISOString()).toBe("2026-03-10T17:00:00.000Z");
  });

  it("accepts an Excel serial and a typed date, rounds to the second, and refuses anything else", () => {
    expect(wallClockOf(46091.5)?.toISOString()).toBe("2026-03-10T12:00:00.000Z");
    expect(wallClockOf("2026-03-10 17:00")?.toISOString()).toBe("2026-03-10T17:00:00.000Z");
    expect(wallClockOf(new Date(Date.UTC(2026, 2, 10, 16, 59, 59, 999)))?.toISOString()).toBe("2026-03-10T17:00:00.000Z");
    expect(wallClockOf("soon")).toBeNull();
    expect(wallClockOf(null)).toBeNull();
    expect(wallClockOf(true)).toBeNull();
  });

  it("keeps a believable date of birth and drops the junk ones", () => {
    const created = wall(2026, 4, 11, 16, 20);
    expect(birthDateOf(wall(1991, 5, 3), true, created, NOW)?.toISOString()).toBe("1991-05-03T00:00:00.000Z");
    // Not marked valid.
    expect(birthDateOf(wall(1991, 5, 3), false, created, NOW)).toBeNull();
    expect(birthDateOf(wall(1991, 5, 3), null, created, NOW)).toBeNull();
    // The day the record was made, given as the "birthday".
    expect(birthDateOf(wall(2026, 4, 11, 12, 0), true, created, NOW)).toBeNull();
    // In the future, and before 1900.
    expect(birthDateOf(wall(2031, 1, 1), true, created, NOW)).toBeNull();
    expect(birthDateOf(wall(1899, 12, 31), true, created, NOW)).toBeNull();
    expect(birthDateOf(null, true, created, NOW)).toBeNull();
  });
});

describe("a row of the patients file", () => {
  const cells: Record<string, Cell> = {
    "First Name": " Nadia ",
    "Last Name": "Example  Test",
    ID: 865,
    "Phone Number": "+2_01012345678",
    "Secondary Number": "+2_01112345678",
    Gender: "female",
    Details: "Prefers evening sessions",
    Title: "miss",
    Nationality: "YE",
    Address: "12 Example St",
    "Date of Birth": wall(1991, 5, 3),
    "Birthday Valid": true,
    Referral: "Dr Karim Sample",
    "Referral Details": "colleague",
    patientTags: "VIP, QR Code, vip",
    Created: wall(2026, 1, 20, 14, 30),
    Email: "Nadia@Example.Test",
    "National ID": "2910 5030 1234 56",
  };

  it("maps every field the clinic keeps", () => {
    const mapped = mapPatientRow(row(cells, 7), ctx);
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.draft).toMatchObject({
      row: 7,
      fileNumber: "865",
      fullName: "Nadia Example Test",
      gender: "FEMALE",
      phone: "+201012345678",
      phoneUnusable: false,
      email: "nadia@example.test",
      address: "12 Example St",
      nationalId: "29105030123456",
      tags: ["VIP", "QR Code"],
      referredBy: "Dr Karim Sample — colleague",
      source: "REFERRAL",
    });
    expect(mapped.draft.dateOfBirth?.toISOString()).toBe("1991-05-03T00:00:00.000Z");
    expect(mapped.draft.createdAt?.toISOString()).toBe("2026-01-20T12:30:00.000Z");
    expect(mapped.draft.notes).toBe("Prefers evening sessions\nSecond phone: +201112345678\nTitle: miss\nNationality: YE");
  });

  it("keeps patient number 0, a numeric surname and an unusable phone (in the notes)", () => {
    const mapped = mapPatientRow(row({ "First Name": "Omar", "Last Name": 7, ID: 0, "Phone Number": "+2_123", Nationality: "EG" }), ctx);
    expect(mapped.ok && mapped.draft).toMatchObject({ fileNumber: "0", fullName: "Omar 7", gender: "UNDISCLOSED", phone: null, phoneUnusable: true, notes: "Phone as written in Dentolize: +2_123", source: null, referredBy: null, dateOfBirth: null });
  });

  it("names who referred a patient that a member of staff brought, and reads Instagram as a source", () => {
    const byStaff = mapPatientRow(row({ "First Name": "A", "Last Name": "B", ID: 1, "Phone Number": null, Referral: "user", "From User": "Hala Desk" }), ctx);
    expect(byStaff.ok && byStaff.draft).toMatchObject({ referredBy: "Hala Desk", source: "REFERRAL" });
    expect(leadSourceOf("Instagram")).toBe("INSTAGRAM_ORGANIC");
    expect(leadSourceOf("Other")).toBe("OTHER");
    expect(leadSourceOf("Facebook ads")).toBe("OTHER");
    expect(leadSourceOf("Walk in")).toBe("WALK_IN");
    expect(leadSourceOf(null)).toBeNull();
  });

  it("leaves out a row with no number or no name, saying why", () => {
    expect(mapPatientRow(row({ "First Name": "A", "Last Name": "B", ID: null }), ctx)).toEqual({ ok: false, reason: "No patient number" });
    expect(mapPatientRow(row({ "First Name": " ", "Last Name": null, ID: 4 }), ctx)).toEqual({ ok: false, reason: "No patient name" });
  });

  it("reads a patient number however it is written", () => {
    expect(fileNumberOf("#865")).toBe("865");
    expect(fileNumberOf(" # 865 ")).toBe("865");
    expect(fileNumberOf(865)).toBe("865");
    expect(fileNumberOf("٨٦٥")).toBe("865");
    expect(fileNumberOf(0)).toBe("0");
    expect(fileNumberOf(null)).toBeNull();
    expect(fileNumberOf("#")).toBeNull();
  });
});

describe("a row of the appointments file", () => {
  it("maps Dentolize's statuses, and knows a calendar note from a booking", () => {
    expect(statusOf("Open")).toBe("SCHEDULED");
    expect(statusOf("Confirmed")).toBe("CONFIRMED");
    expect(statusOf("Checked In")).toBe("CHECKED_IN");
    expect(statusOf("In Progress")).toBe("IN_PROGRESS");
    expect(statusOf("Completed")).toBe("COMPLETED");
    expect(statusOf("Canceled")).toBe("CANCELLED");
    expect(statusOf("No Show")).toBe("NO_SHOW");
    expect(statusOf("Waiting List")).toBe("WAITLISTED");
    expect(statusOf("Delayed")).toBe("SCHEDULED");
    expect(statusOf(" completed ")).toBe("COMPLETED");
    expect(statusOf("Note")).toBe("note");
    expect(statusOf("Teleported")).toBeNull();
    expect(statusOf(null)).toBeNull();
  });

  it("tells the kind of visit from the type", () => {
    expect(kindOf("Follow Up - متابعة")).toBe("FOLLOW_UP");
    expect(kindOf("كشف علاج طبيعي Physiotherapy Assessment")).toBe("CONSULTATION");
    expect(kindOf("كشف عظام")).toBe("CONSULTATION");
    expect(kindOf("SO check")).toBe("CONSULTATION");
    expect(kindOf("others")).toBe("CONSULTATION");
    expect(kindOf(null)).toBe("CONSULTATION");
    expect(kindOf("جلسة علاج طبيعي - Physiotherapy Session")).toBe("PROCEDURE");
    expect(kindOf("Iv Drip - المحاليل الطبية")).toBe("PROCEDURE");
    expect(kindOf("cupping - حجامة")).toBe("PROCEDURE");
    expect(kindOf("Recovery Session")).toBe("PROCEDURE");
  });

  it("maps a completed visit: clinic time, room, type, patient and doctor", () => {
    const d = draftOf({ ...BOOKING, "Checked In": wall(2026, 3, 10, 16, 55), "Cancellation Reason": "no" });
    expect(d).toMatchObject({
      fileNumber: "865",
      patientName: "Nadia Example",
      patientPhone: "+201012345678",
      doctorName: "Dr. SamiraNabil",
      doctorKey: "samiranabil",
      status: "COMPLETED",
      room: "Room 2",
      reason: "جلسة علاج طبيعي - Physiotherapy Session",
      kind: "PROCEDURE",
      service: "جلسة علاج طبيعي - Physiotherapy Session",
      // A reason left on a visit that happened is not a cancellation.
      cancelReason: null,
    });
    expect(d.startsAt.toISOString()).toBe("2026-03-10T15:00:00.000Z");
    expect(d.endsAt.toISOString()).toBe("2026-03-10T16:00:00.000Z");
    expect(d.createdAt?.toISOString()).toBe("2026-03-01T10:30:00.000Z");
    expect(d.confirmedAt?.toISOString()).toBe("2026-03-01T10:30:00.000Z");
    expect(d.checkedInAt?.toISOString()).toBe("2026-03-10T14:55:00.000Z");
    expect(d.updatedAt?.toISOString()).toBe("2026-03-10T16:05:00.000Z");
  });

  it("keeps why a visit was cancelled, and does not call an open booking confirmed", () => {
    expect(draftOf({ ...BOOKING, Status: "Canceled", "Cancellation Reason": " canceled by patient " })).toMatchObject({ status: "CANCELLED", cancelReason: "canceled by patient", confirmedAt: null });
    expect(draftOf({ ...BOOKING, Status: "Open" })).toMatchObject({ status: "SCHEDULED", confirmedAt: null });
    expect(draftOf({ ...BOOKING, Type: "others" })).toMatchObject({ kind: "CONSULTATION", service: null, reason: "others" });
  });

  it("leaves out notes, rows without a patient or times, and statuses it does not know", () => {
    const reason = (cells: Record<string, Cell>) => {
      const mapped = mapAppointmentRow(row(cells), ctx);
      return mapped.ok ? null : mapped.reason;
    };
    expect(reason({ ...BOOKING, Status: "Note", Patient: null, "Patient ID": null })).toBe("A calendar note, not a booking");
    expect(reason({ ...BOOKING, "Patient ID": null })).toBe("No patient number");
    expect(reason({ ...BOOKING, End: null })).toBe("No start or end time");
    expect(reason({ ...BOOKING, End: wall(2026, 3, 10, 17, 0) })).toBe("Ends before it starts");
    expect(reason({ ...BOOKING, Status: "Teleported" })).toBe('Status "Teleported" is not one this import knows');
  });
});

describe("doctors and services by name", () => {
  it("matches a doctor whatever the title, dots, spaces and capitals", () => {
    const key = doctorNameKey("Dr Karim Elmasry");
    expect(key).toBe("karimelmasry");
    expect(doctorNameKey("Dr. KarimElmasry")).toBe(key);
    expect(doctorNameKey("dr.karim  el-masry")).toBe(key);
    expect(doctorNameKey("DrKarim Elmasry")).toBe(key);
    expect(doctorNameKey("Doctor Karim Elmasry")).toBe(key);
    expect(doctorNameKey("Karim Elmasry")).toBe(key);
    expect(doctorNameKey("د. منى سامي")).toBe(doctorNameKey("منى سامي"));
  });

  it("does not take a name that starts with those letters for a title, nor two doctors for one", () => {
    expect(doctorNameKey("Drew Carter")).toBe("drewcarter");
    expect(doctorNameKey("DRAKE")).toBe("drake");
    expect(doctorNameKey("Dr")).toBe("dr");
    expect(doctorNameKey("Dr Karim Masry")).not.toBe(doctorNameKey("Dr Karim Elmasry"));
  });

  it("gives an imported doctor an address nobody can receive mail at, never one already used", () => {
    const taken = new Set<string>(["imported-dr-mona"]);
    expect(placeholderEmail("Dr Sami", taken)).toBe("imported-dr-sami@import.invalid");
    expect(placeholderEmail("Dr. Sami", taken)).toBe("imported-dr-sami-2@import.invalid");
    expect(placeholderEmail("Dr Mona", taken)).toBe("imported-dr-mona-2@import.invalid");
    expect(placeholderEmail("د. منى", taken)).toBe("imported-doctor@import.invalid");
  });

  it("names a service after the type, keyed by its Latin part, in the right category", () => {
    expect(serviceNameOf("others")).toBeNull();
    expect(serviceNameOf(null)).toBeNull();
    expect(serviceNameOf("Follow Up - متابعة")).toBe("Follow Up - متابعة");
    expect(serviceNameKey("Follow  Up - متابعة")).toBe(serviceNameKey("follow up - متابعة"));
    expect(serviceKeyBase("جلسة علاج طبيعي - Physiotherapy Session")).toBe("physiotherapy-session");
    expect(serviceKeyBase("Iv Drip - المحاليل الطبية")).toBe("iv-drip");
    expect(serviceKeyBase("حجامة")).toBe("service");
    const taken = new Set(["follow-up"]);
    expect(uniqueKey("follow-up", taken)).toBe("follow-up-2");
    expect(uniqueKey("follow-up", taken)).toBe("follow-up-3");
    expect(uniqueKey("cupping", taken)).toBe("cupping");
    expect(serviceCategoryOf("جلسة علاج طبيعي - Physiotherapy Session")).toBe("physio");
    expect(serviceCategoryOf("Recovery Session")).toBe("physio");
    expect(serviceCategoryOf("كشف عظام - Orthopedic Assessment")).toBe("general");
    expect(serviceCategoryOf("Follow Up - متابعة")).toBe("general");
    expect(serviceCategoryOf("cupping - حجامة")).toBe("other");
  });
});

describe("putting a file's bookings in order", () => {
  it("keeps one booking for a visit the file holds twice: the one that got furthest", () => {
    const open = draftOf({ ...BOOKING, Status: "Open" });
    const done = draftOf(BOOKING);
    const other = draftOf({ ...BOOKING, "Patient ID": "#12" });
    const { kept, repeats } = dropRepeats([open, done, other]);
    expect(kept).toEqual([done, other]);
    expect(repeats).toEqual([open]);
  });

  it("writes visits that happened first, then by time", () => {
    const open = draftOf({ ...BOOKING, Status: "Open" });
    const cancelled = draftOf({ ...BOOKING, Status: "Canceled" });
    const later = draftOf({ ...BOOKING, Start: wall(2026, 3, 11, 9, 0), End: wall(2026, 3, 11, 10, 0) });
    const done = draftOf(BOOKING);
    expect(writeOrder([open, cancelled, later, done])).toEqual([done, later, open, cancelled]);
  });

  it("sees a clash the way the database does: same doctor or same room, times overlapping, back to back allowed", () => {
    const book = new SlotBook();
    const at = (h: number, m = 0) => new Date(Date.UTC(2026, 2, 10, h, m));
    book.add({ doctorId: "d1", room: "Room 1", startsAt: at(15), endsAt: at(16) });
    expect(book.clashes({ doctorId: "d1", room: "Room 2", startsAt: at(15, 30), endsAt: at(16, 30) })).toEqual({ doctor: true, room: false });
    expect(book.clashes({ doctorId: "d2", room: "Room 1", startsAt: at(14, 30), endsAt: at(15, 1) })).toEqual({ doctor: false, room: true });
    expect(book.clashes({ doctorId: "d1", room: "Room 1", startsAt: at(16), endsAt: at(17) })).toEqual({ doctor: false, room: false });
    expect(book.clashes({ doctorId: null, room: null, startsAt: at(15), endsAt: at(16) })).toEqual({ doctor: false, room: false });
    expect(book.clashes({ doctorId: "d1", room: "room 1", startsAt: at(15), endsAt: at(16) })).toEqual({ doctor: true, room: false });
    expect(droppedNote({ room: "Room 1", doctor: "Dr Sami" })).toBe("Imported: room Room 1, Dr Sami (not set on this booking because it overlaps another one)");
    expect(droppedNote({ room: null, doctor: null })).toBeNull();
  });
});

describe("the file itself", () => {
  const PATIENT_HEADERS = ["#", "First Name", "Last Name", "ID", "Phone Number"];

  it("names the missing columns, and says when the other export was chosen", () => {
    expect(() => assertDentolizeHeaders("patients", PATIENT_HEADERS)).not.toThrow();
    expect(() => assertDentolizeHeaders("patients", ["#", "Last Name", "ID", "Phone Number"])).toThrow("This does not look like a Dentolize patients export: no 'First Name' column.");
    expect(() => assertDentolizeHeaders("patients", ["Name", "Mobile"])).toThrow("no 'ID', 'First Name', 'Last Name' or 'Phone Number' column");
    const appointmentHeaders = ["#", "Start", "End", "Status", "Room", "Type", "Patient", "Patient ID", "Phone Number", "Doctor"];
    expect(() => assertDentolizeHeaders("appointments", appointmentHeaders)).not.toThrow();
    expect(() => assertDentolizeHeaders("patients", appointmentHeaders)).toThrow(/no 'ID', 'First Name' or 'Last Name' column\. It looks like the appointments export: use the appointments step for it\./);
    expect(() => assertDentolizeHeaders("appointments", PATIENT_HEADERS)).toThrow(ImportFileError);
  });

  it("refuses a file that is not .xlsx, is empty, too large or has too many rows", () => {
    expect(() => assertXlsxUpload({ name: "patients.xlsx", size: 1000 })).not.toThrow();
    expect(() => assertXlsxUpload({ name: "patients.csv", size: 1000 })).toThrow(/\.xlsx/);
    expect(() => assertXlsxUpload({ name: "patients.xlsx", size: 0 })).toThrow("The file is empty.");
    expect(() => assertXlsxUpload({ name: "patients.xlsx", size: 10 * 1024 * 1024 + 1 })).toThrow(/over 10 MB/);
    const grid: Cell[][] = [["ID"], ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => [i])];
    expect(() => sheetFromGrid(grid)).toThrow(/more than 20,000 rows/);
    expect(() => sheetFromGrid([[null, " "]])).toThrow(/no column names/);
  });

  it("turns a grid into rows by column name, numbered as in the spreadsheet, without the blank ones", () => {
    const sheet = sheetFromGrid([
      [" ID ", "First Name", null, "ID"],
      [1, "A", "x", 99],
      [null, null, null, null],
      [3, "C", null, null],
    ]);
    expect(sheet.headers).toEqual(["ID", "First Name", "ID"]);
    expect(sheet.rows).toEqual([
      { row: 2, cells: { ID: 1, "First Name": "A" } },
      { row: 4, cells: { ID: 3, "First Name": "C" } },
    ]);
  });

  it("reads a real .xlsx: text, numbers, booleans and dates as the wall clock", async () => {
    const buffer = await writeXlsxFile([
      [...PATIENT_HEADERS, "Created", "Phone Number Valid"],
      [1, "Nadia", "Example", 865, "+2_01012345678", { value: wall(2026, 1, 20, 14, 30), type: Date, format: "dd/mm/yyyy hh:mm" }, true],
      [2, "Omar", "Sample", 0, "+2_01112345678", { value: wall(2026, 2, 1, 9, 0), type: Date, format: "dd/mm/yyyy hh:mm" }, false],
    ]).toBuffer();
    const sheet = await readXlsx(new Uint8Array(buffer));
    expect(sheet.headers).toEqual([...PATIENT_HEADERS, "Created", "Phone Number Valid"]);
    expect(sheet.rows).toHaveLength(2);
    expect(sheet.rows[0]!.cells).toMatchObject({ "First Name": "Nadia", ID: 865, "Phone Number": "+2_01012345678", "Phone Number Valid": true });
    expect(instantOf(sheet.rows[0]!.cells["Created"], TZ)?.toISOString()).toBe("2026-01-20T12:30:00.000Z");
    const mapped = mapPatientRow(sheet.rows[1]!, ctx);
    expect(mapped.ok && mapped.draft).toMatchObject({ row: 3, fileNumber: "0", fullName: "Omar Sample", phone: "+201112345678" });
  });

  it("refuses bytes that are not a workbook", async () => {
    await expect(readXlsx(new TextEncoder().encode("ID,First Name\n1,A\n"))).rejects.toThrow(/not an Excel \.xlsx file/);
    await expect(readXlsx(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]))).rejects.toThrow(/could not be read as an Excel workbook/);
  });
});
