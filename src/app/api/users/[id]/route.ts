import { handleApiError, ok, unauthorized } from "@/lib/api";
import { assertCan } from "@/lib/auth/rbac";
import { getActingContext } from "@/lib/auth/session";
import { clientIp, crossOriginRejected, isSameOrigin } from "@/lib/auth/request";
import { updateMember } from "@/modules/team/members";
import { teamErrorResponse } from "../_lib/refusals";

export const dynamic = "force-dynamic";

/**
 * `PATCH /api/users/[id]` `{ isClinician?, status?: "DISABLED" | "ACTIVE", role? }`
 * → `{ user }` (users:manage). Changes a member of the clinic's team:
 *
 *  - `isClinician`: may this person sign clinical records. On a doctor or a
 *    nurse any user manager sets it; on any other role only a clinician.
 *  - `status`: DISABLED ends every session of the person at once; they cannot
 *    sign in, reset a password or accept an invitation until set to ACTIVE.
 *  - `role`: one the actor may grant; it applies from the person's next request.
 *
 * Refusals, each `{ error, message }`: 403 `own_account` / `own_clinician_mark`
 * (nobody changes their own), 403 `role_not_grantable` (the role, or the
 * account's current role, is above the actor's ceiling), 403
 * `delegation_ceiling` (a clinician mark the actor does not hold), 409
 * `last_owner` (the clinic's only active owner), 409 `invitation_pending`
 * (enabling an account whose invitation was never accepted), 404 `not_found`.
 * Audited as `user.clinician`, `user.role`, `user.disable`, `user.enable`.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!isSameOrigin(req)) return crossOriginRejected();
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    assertCan(ctx.role, "users:manage");

    const user = await updateMember(
      { tenantId: ctx.tenantId, userId: ctx.userId, email: ctx.email, role: ctx.role, isClinician: ctx.isClinician, ip: clientIp(req) },
      id,
      await req.json().catch(() => null),
    );
    return ok({ user });
  } catch (err) {
    return teamErrorResponse(err) ?? handleApiError(err);
  }
}
