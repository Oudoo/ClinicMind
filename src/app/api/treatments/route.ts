import { getActingContext } from "@/lib/auth/session";
import { assertCan } from "@/lib/auth/rbac";
import { clientIp, crossOriginRejected, isSameOrigin } from "@/lib/auth/request";
import { handleApiError, ok, unauthorized } from "@/lib/api";
import { createTreatment, listTreatments } from "@/modules/treatments/service";

export const dynamic = "force-dynamic";

/** `GET /api/treatments?includeInactive=1` → `{ treatments }`: the clinic's services. Every member of staff can read them. */
export async function GET(req: Request) {
  try {
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    assertCan(ctx.role, "appointments:read");
    const includeInactive = new URL(req.url).searchParams.get("includeInactive") === "1";
    return ok({ treatments: await listTreatments(ctx.tenantId, { includeInactive }) });
  } catch (err) {
    return handleApiError(err);
  }
}

/** Add a service (owner, `prices:manage`). Body: `TreatmentInput`. 201 `{ treatment }`. */
export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) return crossOriginRejected();
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    assertCan(ctx.role, "prices:manage");
    const treatment = await createTreatment(ctx.tenantId, await req.json().catch(() => null), { id: ctx.userId, email: ctx.email, ip: clientIp(req) });
    return ok({ treatment }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
