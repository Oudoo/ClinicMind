import { getActingContext } from "@/lib/auth/session";
import { assertCan } from "@/lib/auth/rbac";
import { clientIp, crossOriginRejected, isSameOrigin } from "@/lib/auth/request";
import { handleApiError, ok, unauthorized } from "@/lib/api";
import { CLINIC_MODULES, MODULE_GROUPS } from "@/modules/clinic-modules/registry";
import { readHiddenModules, saveHiddenModules } from "@/modules/clinic-modules/service";

export const dynamic = "force-dynamic";

/** `GET /api/tenant/modules` → `{ hidden, modules, groups }`: what the clinic switched off, and everything that can be. Any signed-in member (the menu needs it). */
export async function GET(req: Request) {
  try {
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    return ok({ hidden: await readHiddenModules(ctx.tenantId), modules: CLINIC_MODULES.map(({ key, label, group }) => ({ key, label, group })), groups: MODULE_GROUPS });
  } catch (err) {
    return handleApiError(err);
  }
}

/** `PUT /api/tenant/modules` `{ hidden: string[] }` (module keys; unknown ones are dropped; the owner only) → `{ hidden }`. Audited. */
export async function PUT(req: Request) {
  try {
    if (!isSameOrigin(req)) return crossOriginRejected();
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    assertCan(ctx.role, "tenant:manage");
    const hidden = await saveHiddenModules(ctx.tenantId, await req.json().catch(() => null), { id: ctx.userId, email: ctx.email, ip: clientIp(req) });
    return ok({ hidden });
  } catch (err) {
    return handleApiError(err);
  }
}
