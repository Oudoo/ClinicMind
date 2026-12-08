/**
 * What an import run reports, shared by the server and Settings → Import data
 * (no server imports here). A check (dry run) and the import itself answer in
 * the same shape: for a check the numbers say what would happen.
 */
export type ImportKind = "patients" | "appointments";

export interface ImportSummary {
  kind: ImportKind;
  dryRun: boolean;
  /** Data rows in the file. */
  rows: number;
  /** Patients or bookings added (to be added, for a check). */
  created: number;
  /** Rows whose patient or booking the clinic already has: left as they are. */
  alreadyThere: number;
  /** The first 50 rows left out, by their row in the spreadsheet. */
  skipped: { row: number; reason: string }[];
  skippedCount: number;
  /** Every reason a row was left out, with how many rows. */
  skippedReasons: { reason: string; count: number }[];
  /** Appointments file only: patients it names whom the clinic did not have. */
  patientsAddedFromAppointments: number;
  /** Doctors named in the file: on the team already, not on it, and added by this run. */
  doctors: { matched: string[]; unmatched: string[]; created: string[] };
  /** Services added to the clinic's list because the file's bookings name them. */
  servicesCreated: string[];
  /** Bookings saved without their room or doctor because they overlap another booking. */
  adjusted: number;
  /** Plain sentences about anything else worth knowing. */
  notes: string[];
}
