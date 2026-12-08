import { NextResponse } from "next/server";
import { getActingContext } from "@/lib/auth/session";
import { assertCan } from "@/lib/auth/rbac";
import { clientIp, crossOriginRejected, isSameOrigin } from "@/lib/auth/request";
import { handleApiError, ok, unauthorized } from "@/lib/api";
import { importDentolize, ImportBusyError } from "@/modules/import/dentolize-import";
import { assertXlsxUpload, ImportFileError, readXlsx } from "@/modules/import/xlsx";

export const dynamic = "force-dynamic";
/** A full export (thousands of rows) is read and written within the one request. */
export const maxDuration = 300;

const json = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const refuse = (status: number, error: string, message: string) => new NextResponse(JSON.stringify({ error, message }), { status, headers: json });

/**
 * Import a Dentolize Excel export into the clinic (the owner, `tenant:manage`).
 *
 * Multipart: `file` (the .xlsx as exported, at most 10 MB and 20,000 rows),
 * `kind` = `patients` | `appointments`, `dryRun` = "1" to check the file
 * without writing anything, `createDoctors` = "1" to add the doctors the
 * appointments file names who are not on the team (they cannot sign in).
 *
 * 200 with an `ImportSummary` (modules/import/types.ts): counts, the doctors'
 * names (staff) and row numbers with reasons, never a patient's details.
 * 422 `invalid_file` with a sentence for the owner when the file is not the
 * export it is said to be; 413 over 10 MB; 409 `import_running` while another
 * import into the same clinic is still writing. One audit entry per import
 * (`import.dentolize.patients` / `import.dentolize.appointments`).
 */
export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) return crossOriginRejected();
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    assertCan(ctx.role, "tenant:manage");

    const form = await req.formData().catch(() => null);
    if (!form) return refuse(422, "invalid_body", "The file did not arrive whole. Files over 10 MB are not accepted; otherwise try again.");
    const kind = form.get("kind");
    if (kind !== "patients" && kind !== "appointments") return refuse(422, "validation_error", "Say which file this is: patients or appointments.");
    const file = form.get("file");
    if (!(file instanceof Blob)) return refuse(422, "file_required", "Choose the Excel file to import.");
    const name = "name" in file && typeof file.name === "string" ? file.name : null;
    assertXlsxUpload({ name, size: file.size });

    const sheet = await readXlsx(new Uint8Array(await file.arrayBuffer()));
    const summary = await importDentolize(
      ctx.tenantId,
      kind,
      sheet,
      { dryRun: form.get("dryRun") === "1", createDoctors: form.get("createDoctors") === "1" },
      { id: ctx.userId, email: ctx.email, ip: clientIp(req) },
    );
    return ok(summary);
  } catch (err) {
    if (err instanceof ImportFileError) return refuse(err.code === "too_large" ? 413 : 422, "invalid_file", err.message);
    if (err instanceof ImportBusyError) return refuse(409, "import_running", err.message);
    return handleApiError(err);
  }
}
