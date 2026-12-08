import { getActingContext } from "@/lib/auth/session";
import { assertCan } from "@/lib/auth/rbac";
import { clientIp, crossOriginRejected, isSameOrigin } from "@/lib/auth/request";
import { handleApiError, ok, unauthorized } from "@/lib/api";
import { updateTreatment } from "@/modules/treatments/service";

export const dynamic = "force-dynamic";

/** Change a service (owner, `prices:manage`). Body: any of `TreatmentInput`. `{ treatment }`; 404 for another clinic's. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!isSameOrigin(req)) return crossOriginRejected();
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    assertCan(ctx.role, "prices:manage");
    const { id } = await params;
    const treatment = await updateTreatment(ctx.tenantId, id, await req.json().catch(() => null), { id: ctx.userId, email: ctx.email, ip: clientIp(req) });
    return ok({ treatment });
  } catch (err) {
    return handleApiError(err);
  }
}
