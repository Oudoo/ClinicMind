import readXlsxFile from "read-excel-file/node";

/**
 * Reading an uploaded .xlsx export into plain rows: the first sheet, the first
 * row as the column names. Nothing here knows what the columns mean (see
 * dentolize.ts) and nothing touches the database.
 */

/** A file the importer cannot take, with the sentence shown to the owner. */
export class ImportFileError extends Error {
  constructor(
    readonly code: "not_xlsx" | "too_large" | "empty" | "too_many_rows" | "unreadable" | "wrong_file",
    message: string,
  ) {
    super(message);
    this.name = "ImportFileError";
  }
}

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 20_000;

export type Cell = string | number | boolean | Date | null;

export interface ParsedSheet {
  /** Column names as written in the first row, trimmed. */
  headers: string[];
  /** One entry per data row, keyed by column name; blank rows are dropped. */
  rows: SheetRow[];
}

export interface SheetRow {
  /** The row's number in the spreadsheet (the column names are row 1). */
  row: number;
  cells: Record<string, Cell>;
}

/** An .xlsx file is a zip archive: it starts with "PK". */
function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/** Check the name and size before anything is parsed. */
export function assertXlsxUpload(file: { name?: string | null; size: number }): void {
  if (file.name && !/\.xlsx$/i.test(file.name.trim())) {
    throw new ImportFileError("not_xlsx", "Choose the Excel file (.xlsx) exactly as Dentolize exported it.");
  }
  if (file.size === 0) throw new ImportFileError("empty", "The file is empty.");
  if (file.size > MAX_IMPORT_BYTES) throw new ImportFileError("too_large", "The file is over 10 MB. Export a smaller range from Dentolize and import it in parts.");
}

/** Rows as objects, from the grid a spreadsheet reader returns (first row: the column names). */
export function sheetFromGrid(grid: readonly (readonly Cell[])[]): ParsedSheet {
  const head = grid[0] ?? [];
  const headers = head.map((h) => (h === null || h === undefined ? "" : String(h).trim()));
  if (!headers.some(Boolean)) throw new ImportFileError("empty", "The file has no column names in its first row.");
  if (grid.length - 1 > MAX_IMPORT_ROWS) {
    throw new ImportFileError("too_many_rows", `The file has more than ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows. Export a smaller range from Dentolize and import it in parts.`);
  }
  const rows: SheetRow[] = [];
  for (let i = 1; i < grid.length; i += 1) {
    const line = grid[i] ?? [];
    const cells: Record<string, Cell> = {};
    let any = false;
    headers.forEach((name, c) => {
      // A column name used twice: the first one counts.
      if (!name || name in cells) return;
      const value = line[c] ?? null;
      cells[name] = value;
      if (value !== null && value !== "") any = true;
    });
    if (any) rows.push({ row: i + 1, cells });
  }
  return { headers: headers.filter(Boolean), rows };
}

/** Parse the bytes of an .xlsx file (its first sheet). */
export async function readXlsx(bytes: Uint8Array): Promise<ParsedSheet> {
  if (bytes.byteLength > MAX_IMPORT_BYTES) throw new ImportFileError("too_large", "The file is over 10 MB. Export a smaller range from Dentolize and import it in parts.");
  if (!looksLikeZip(bytes)) throw new ImportFileError("not_xlsx", "This is not an Excel .xlsx file. Choose the file exactly as Dentolize exported it.");
  let sheets;
  try {
    // Single-threaded: a worker thread's script is not part of the standalone server build.
    sheets = await readXlsxFile(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { worker: false });
  } catch {
    throw new ImportFileError("unreadable", "The file could not be read as an Excel workbook. Export it again from Dentolize and try once more.");
  }
  const first = sheets[0];
  if (!first || first.data.length === 0) throw new ImportFileError("empty", "The workbook has no rows.");
  return sheetFromGrid(first.data as Cell[][]);
}
