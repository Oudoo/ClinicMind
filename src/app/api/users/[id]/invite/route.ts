import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { handleApiError, ok, unauthorized } from "@/lib/api";
import { assertCan, canGrantClinicianMark } from "@/lib/auth/rbac";
import { getActingContext } from "@/lib/auth/session";
import { inviteUser } from "@/lib/auth/auth-tokens";
import { clientIp, crossOriginRejected, isSameOrigin } from "@/lib/auth/request";
import { delegationCeiling } from "../../_lib/refusals";

export const dynamic = "force-dynamic";

/**
 * Re-issue the invitation of a staff member who has not set a password yet.
 * The link comes back to the caller, so for an account that carries the
 * clinician mark the same ceiling applies as when giving the mark (403
 * `delegation_ceiling`): a doctor's or a nurse's invitation any user manager
 * re-issues, anyone else's only a clinician. 409 `user_disabled` for a
 * disabled account.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!isSameOrigin(req)) return crossOriginRejected();
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    assertCan(ctx.role, "users:manage");

    const user = await db.user.findFirst({
      where: { id, tenantId: ctx.tenantId, deletedAt: null },
      select: { id: true, email: true, fullName: true, status: true, passwordHash: true, role: true, isClinician: true },
    });
    if (!user) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (user.status !== "INVITED" && user.passwordHash) {
      return NextResponse.json({ error: "already_active" }, { status: 409 });
    }
    // A link issued now would sit unused until the account is enabled, and then work.
    if (user.status === "DISABLED") {
      return NextResponse.json({ error: "user_disabled", message: "This account is disabled. Enable it before sending an invitation." }, { status: 409 });
    }
    if (user.isClinician && !canGrantClinicianMark(ctx, user.role)) return delegationCeiling();

    const invite = await inviteUser({
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      tenantName: ctx.tenantName,
    });

    await audit({
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorEmail: ctx.email,
      ip: clientIp(req),
      action: "user.invite.resend",
      entity: "User",
      entityId: user.id,
    });

    return ok({ inviteUrl: invite.url, inviteExpiresAt: invite.expiresAt.toISOString() });
  } catch (err) {
    return handleApiError(err);
  }
}
