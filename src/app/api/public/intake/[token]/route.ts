import { NextResponse } from "next/server";
import { handleApiError, notFound } from "@/lib/api";
import { withLinkBudget } from "@/lib/auth/public-link-limit";
import { clientIp } from "@/lib/auth/request";
import {
  INTAKE_PUBLIC_GET_LIMIT,
  INTAKE_PUBLIC_POST_LIMIT,
  getPublicIntake,
  submitPublicIntake,
} from "@/modules/intake/service";
import { intakeErrorResponse } from "../../../intake/_lib/errors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }> };
const NO_STORE = { "Cache-Control": "no-store" };

/** The host the patient opened the link on; on a clinic's own domain only that clinic's tokens resolve. */
function requestHost(req: Request): string | null {
  return req.headers.get("x-forwarded-host") ?? req.headers.get("host");
}

/**
 * `GET /api/public/intake/[token]` — what the onboarding page needs:
 * `{ clinicName, productName, language, kind, prefill, treatments }`.
 * No session: the token is the credential. Unknown, expired, revoked and
 * used-up tokens, and another clinic's token on a clinic's own domain, are
 * all a plain 404; the token is never echoed back.
 */
export async function GET(req: Request, { params }: Params) {
  try {
    const { token } = await params;
    return await withLinkBudget("intake:get", req, token, INTAKE_PUBLIC_GET_LIMIT, async () => {
      const intake = await getPublicIntake(token, { host: requestHost(req) });
      if (!intake) return notFound();
      return NextResponse.json(intake, { headers: NO_STORE });
    });
  } catch (err) {
    return handleApiError(err);
  }
}

/**
 * `POST /api/public/intake/[token]` with the form (see `IntakeFormInput`) →
 * `{ ok: true }`; 422 with field errors, 404 for a dead token, 429 when a link
 * is submitted too often or an address keeps asking for dead links. Creates the PENDING submission, bumps the link's uses
 * and notifies reception.
 */
export async function POST(req: Request, { params }: Params) {
  try {
    const { token } = await params;
    return await withLinkBudget("intake:post", req, token, INTAKE_PUBLIC_POST_LIMIT, async () => {
      try {
        const body: unknown = await req.json().catch(() => null);
        const result = await submitPublicIntake(token, body ?? {}, { ip: clientIp(req), host: requestHost(req) });
        if (!result) return notFound();
        return NextResponse.json(result, { headers: NO_STORE });
      } catch (err) {
        return intakeErrorResponse(err) ?? handleApiError(err);
      }
    });
  } catch (err) {
    return handleApiError(err);
  }
}
