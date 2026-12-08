import type { UserRole, UserStatus } from "@prisma/client";
import { z } from "zod";
import { db, systemDb } from "@/lib/db";
import { audit } from "@/lib/audit";
import { canGrantClinicianMark, grantableRoles } from "@/lib/auth/rbac";
import { revokeAllSessions } from "@/lib/auth/session";

/**
 * Changes to a member of the clinic's team by someone who manages users: the
 * clinician mark, the role, and disabling or enabling the account.
 *
 * The rules, all checked on the rows as they are when the change is made:
 *  - nobody edits an account above their own ceiling, or gives a role above
 *    it (`grantableRoles`);
 *  - nobody disables or demotes themselves, or changes their own clinician
 *    mark;
 *  - nobody hands out a clinician mark they do not hold, and a role change
 *    counts: turning a doctor who signs into an owner who signs is giving an
 *    owner the mark (`canGrantClinicianMark`);
 *  - a clinic keeps at least one active owner;
 *  - disabling ends every session of the person at once and kills any
 *    invitation or reset link they hold, so enabling the account later brings
 *    back neither.
 */

/** A refusal: a machine code, the HTTP status, and a sentence an owner can act on. */
export class TeamError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "TeamError";
  }
}

export const delegationCeiling = () =>
  new TeamError("delegation_ceiling", 403, "Only a clinician can mark an owner, a receptionist or an assistant as a clinician. Ask an owner who is a clinician.");

export const MemberUpdateInput = z
  .object({
    /** May this person sign clinical notes and procedures (with their role's permission)? */
    isClinician: z.boolean().optional(),
    /** DISABLED ends their access; ACTIVE gives a disabled account its access back. */
    status: z.enum(["ACTIVE", "DISABLED"]).optional(),
    role: z.enum(["SUPER_ADMIN", "CLINIC_OWNER", "DOCTOR", "NURSE", "RECEPTIONIST", "ASSISTANT"]).optional(),
  })
  .refine((v) => v.isClinician !== undefined || v.status !== undefined || v.role !== undefined, { message: "Nothing to change" });

export interface TeamActor {
  tenantId: string;
  userId: string | null;
  email: string | null;
  role: UserRole;
  isClinician: boolean;
  ip?: string | null;
}

const memberSelect = { id: true, email: true, fullName: true, role: true, status: true, isClinician: true } as const;

export async function updateMember(actor: TeamActor, id: string, rawInput: unknown) {
  const input = MemberUpdateInput.parse(rawInput);
  const { tenantId } = actor;

  if (id === actor.userId) {
    // Otherwise the last person able to undo the change could be the one it locks out.
    if (input.status !== undefined || input.role !== undefined) {
      throw new TeamError("own_account", 403, "You cannot disable your own account or change your own role. Ask another owner.");
    }
    throw new TeamError("own_clinician_mark", 403, "Another owner who is a clinician changes your own clinician mark.");
  }

  const { before, user } = await db.$transaction(async (tx) => {
    // One change to a clinic's team at a time: two owners disabling each other at the same
    // moment would otherwise both pass the checks below and leave the clinic without an owner.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`team:${tenantId}`}))`;

    // The session was resolved before the lock: the actor may have been disabled or demoted since.
    const self = actor.userId ? await tx.user.findFirst({ where: { id: actor.userId, tenantId, deletedAt: null, status: "ACTIVE" }, select: { id: true } }) : null;
    if (!self) throw new TeamError("forbidden", 403, "Your account can no longer manage the team.");

    const before = await tx.user.findFirst({ where: { id, tenantId, deletedAt: null }, select: memberSelect });
    if (!before) throw new TeamError("not_found", 404, "No such member in this clinic.");

    const mayGrant = grantableRoles(actor.role);
    if (!mayGrant.includes(before.role)) throw new TeamError("role_not_grantable", 403, "You cannot change an account with that role.");
    const role = input.role ?? before.role;
    if (!mayGrant.includes(role)) throw new TeamError("role_not_grantable", 403, "You cannot give that role.");

    const isClinician = input.isClinician ?? before.isClinician;
    const givesMark = isClinician && (!before.isClinician || role !== before.role);
    if (givesMark && !canGrantClinicianMark(actor, role)) throw delegationCeiling();

    let status: UserStatus = before.status;
    if (input.status === "DISABLED") status = "DISABLED";
    else if (input.status === "ACTIVE" && before.status === "INVITED") {
      throw new TeamError("invitation_pending", 409, "This person has not accepted their invitation yet. Send the invitation again instead.");
    } else if (input.status === "ACTIVE") status = "ACTIVE";

    const wasActiveOwner = before.role === "CLINIC_OWNER" && before.status === "ACTIVE";
    if (wasActiveOwner && !(role === "CLINIC_OWNER" && status === "ACTIVE")) {
      const others = await tx.user.count({ where: { tenantId, deletedAt: null, role: "CLINIC_OWNER", status: "ACTIVE", id: { not: before.id } } });
      if (others === 0) throw new TeamError("last_owner", 409, "This is the clinic's only active owner. Make someone else an owner first.");
    }

    const user = await tx.user.update({ where: { id: before.id }, data: { isClinician, role, status }, select: memberSelect });
    return { before, user };
  });

  let sessionsEnded = 0;
  if ((before.status === "DISABLED") !== (user.status === "DISABLED")) {
    // On disabling, and again on enabling: a sign-in or a link that slipped in while the account was
    // being disabled must not come alive with it. Sessions and links hang off the user, not the
    // clinic's rows: the system connection, by this user's id only.
    sessionsEnded = await revokeAllSessions(user.id);
    await systemDb.authToken.deleteMany({ where: { userId: user.id, usedAt: null } });
  }

  const entry = { tenantId, actorId: actor.userId, actorEmail: actor.email, ip: actor.ip, entity: "User", entityId: user.id } as const;
  if (before.isClinician !== user.isClinician) {
    await audit({ ...entry, action: "user.clinician", before: { isClinician: before.isClinician }, after: { isClinician: user.isClinician } });
  }
  if (before.role !== user.role) {
    await audit({ ...entry, action: "user.role", before: { role: before.role }, after: { role: user.role } });
  }
  if (before.status !== user.status) {
    await audit({
      ...entry,
      action: user.status === "DISABLED" ? "user.disable" : "user.enable",
      before: { status: before.status },
      after: user.status === "DISABLED" ? { status: user.status, sessionsEnded } : { status: user.status },
    });
  }
  return user;
}
