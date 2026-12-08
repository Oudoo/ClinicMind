/**
 * Stage 0, finding 5: an owner disables a member of staff and changes a role.
 *
 * `PATCH /api/users/[id]` takes `status` (DISABLED | ACTIVE) and `role`, with
 * `users:manage`. Nobody edits an account above their own ceiling or gives a
 * role above it, nobody disables or demotes themselves, and a clinic never
 * loses its last active owner. Disabling ends every session at once; a
 * disabled person cannot sign in, reset a password or accept an invitation,
 * and a link issued before stays dead after the account is enabled again.
 * Real route handlers, the test database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db } from "@/lib/db";
import { issueAuthToken } from "@/lib/auth/auth-tokens";
import { resetRateLimits } from "@/lib/auth/rate-limit";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as forgot } from "@/app/api/auth/password/forgot/route";
import { POST as reset } from "@/app/api/auth/password/reset/route";
import { GET as me } from "@/app/api/me/route";
import { PATCH as patchUser } from "@/app/api/users/[id]/route";
import { POST as reinvite } from "@/app/api/users/[id]/invite/route";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, sessionCookieFor } from "@/test/db";

const mailbox = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; text: string }[] }));
vi.mock("@/lib/mailer", () => ({
  sendMail: async (message: { to: string; subject: string; text: string }) => {
    mailbox.sent.push(message);
  },
  mailer: () => ({ name: "console", send: async () => undefined }),
}));

/** Runs between a token being accepted and the password being stored: where an owner's "Disable" can land. */
const hooks = vi.hoisted(() => ({ beforePasswordStored: null as null | (() => Promise<void>) }));
vi.mock("@/lib/auth/password", async (original) => {
  const real = await original<typeof import("@/lib/auth/password")>();
  return {
    ...real,
    hashPassword: async (password: string) => {
      await hooks.beforePasswordStored?.();
      return real.hashPassword(password);
    },
  };
});

const PASSWORD = "correct horse battery staple";
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!dbTestsEnabled)("stage 0: an owner disables a member of staff and changes a role", () => {
  const created: string[] = [];
  let tenantId: string;
  let ownerId: string;
  let owner: string;

  const patch = (cookie: string, id: string, body: unknown) => patchUser(request(`/api/users/${id}`, { method: "PATCH", cookie, body }), idParams(id));
  const signIn = (email: string, password = PASSWORD) => login(request("/api/auth/login", { body: { email, password } }));
  const statusOf = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id } })).status;
  const roleOf = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id } })).role;
  const audited = (action: string, entityId: string) => db.auditLog.findFirst({ where: { tenantId, action, entityId }, orderBy: { createdAt: "desc" } });

  async function expectRefusal(res: Response, status: number, error: string) {
    expect(res.status).toBe(status);
    const body = (await res.json()) as { error: string; message?: string };
    expect(body.error).toBe(error);
    expect(body.message).toBeTruthy();
  }

  beforeAll(async () => {
    const tenant = await createTenant();
    created.push(tenant.id);
    tenantId = tenant.id;
    const ownerUser = await createUser({ tenantId, role: "CLINIC_OWNER", password: PASSWORD, fullName: "Dr. Huda Kamel" });
    ownerId = ownerUser.id;
    owner = await sessionCookieFor(ownerUser.id);
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  beforeEach(() => {
    resetRateLimits();
    mailbox.sent.length = 0;
    hooks.beforePasswordStored = null;
  });

  describe("disabling", () => {
    it("an owner disables a member: every session of theirs ends at once and the change is audited", async () => {
      const nurse = await createUser({ tenantId, role: "NURSE", password: PASSWORD });
      const phone = await sessionCookieFor(nurse.id);
      const desktop = await sessionCookieFor(nurse.id);
      expect((await me(request("/api/me", { cookie: phone }))).status).toBe(200);

      const res = await patch(owner, nurse.id, { status: "DISABLED" });
      expect(res.status).toBe(200);
      expect((await res.json()).user).toMatchObject({ id: nurse.id, status: "DISABLED" });
      expect(await statusOf(nurse.id)).toBe("DISABLED");

      // The rows are revoked, not only refused because of the status: enabling the account later revives none of them.
      const sessions = await db.session.findMany({ where: { userId: nurse.id } });
      expect(sessions).toHaveLength(2);
      expect(sessions.every((s) => s.revokedAt !== null)).toBe(true);
      expect((await me(request("/api/me", { cookie: phone }))).status).toBe(401);
      expect((await me(request("/api/me", { cookie: desktop }))).status).toBe(401);

      const row = await audited("user.disable", nurse.id);
      expect(row).toMatchObject({ actorId: ownerId, before: { status: "ACTIVE" }, after: { status: "DISABLED", sessionsEnded: 2 } });
    });

    it("a disabled member cannot sign in, and signs in again once enabled", async () => {
      const desk = await createUser({ tenantId, role: "RECEPTIONIST", password: PASSWORD });
      const before = await sessionCookieFor(desk.id);
      expect((await patch(owner, desk.id, { status: "DISABLED" })).status).toBe(200);
      const refused = await signIn(desk.email);
      expect(refused.status).toBe(401);
      expect((await refused.json()).error).toBe("invalid_credentials");

      const enabled = await patch(owner, desk.id, { status: "ACTIVE" });
      expect(enabled.status).toBe(200);
      expect((await enabled.json()).user.status).toBe("ACTIVE");
      expect((await signIn(desk.email)).status).toBe(200);
      // A session from before the account was disabled stays ended.
      expect((await me(request("/api/me", { cookie: before }))).status).toBe(401);
      expect(await audited("user.enable", desk.id)).toMatchObject({ actorId: ownerId, before: { status: "DISABLED" }, after: { status: "ACTIVE" } });
    });

    it("a disabled member cannot reset a password: none is sent, and a link sent before no longer works, even after the account is enabled", async () => {
      const doctor = await createUser({ tenantId, role: "DOCTOR", password: PASSWORD });
      const issued = await issueAuthToken(doctor.id, "PASSWORD_RESET");
      expect((await patch(owner, doctor.id, { status: "DISABLED" })).status).toBe(200);

      expect((await forgot(request("/api/auth/password/forgot", { body: { email: doctor.email } }))).status).toBe(200);
      expect(mailbox.sent).toHaveLength(0);
      expect(await db.authToken.count({ where: { userId: doctor.id, usedAt: null } })).toBe(0);

      const stale = await reset(request("/api/auth/password/reset", { body: { token: issued.token, password: "a brand new passphrase" } }));
      expect(stale.status).toBe(400);
      expect((await stale.json()).error).toBe("invalid_token");

      expect((await patch(owner, doctor.id, { status: "ACTIVE" })).status).toBe(200);
      const afterEnable = await reset(request("/api/auth/password/reset", { body: { token: issued.token, password: "a brand new passphrase" } }));
      expect(afterEnable.status).toBe(400);
      expect((await signIn(doctor.email, "a brand new passphrase")).status).toBe(401);
      expect((await signIn(doctor.email)).status).toBe(200);
    });

    it("a disabled member cannot accept an invitation, and none can be issued until the account is enabled", async () => {
      const invited = await createUser({ tenantId, role: "NURSE", status: "INVITED", password: null });
      const first = await reinvite(request(`/api/users/${invited.id}/invite`, { method: "POST", cookie: owner }), idParams(invited.id));
      const token = new URL((await first.json()).inviteUrl).pathname.split("/").pop()!;

      expect((await patch(owner, invited.id, { status: "DISABLED" })).status).toBe(200);
      const accept = await reset(request("/api/auth/password/reset", { body: { token, password: PASSWORD } }));
      expect(accept.status).toBe(400);
      expect(await statusOf(invited.id)).toBe("DISABLED");

      const again = await reinvite(request(`/api/users/${invited.id}/invite`, { method: "POST", cookie: owner }), idParams(invited.id));
      await expectRefusal(again, 409, "user_disabled");
      expect(await db.authToken.count({ where: { userId: invited.id, usedAt: null } })).toBe(0);
    });

    it("an account disabled while its owner is choosing a password stays disabled", async () => {
      const doctor = await createUser({ tenantId, role: "DOCTOR", password: PASSWORD });
      const issued = await issueAuthToken(doctor.id, "PASSWORD_RESET");
      // The link was valid when it was opened; the owner presses "Disable" before the new password is stored.
      hooks.beforePasswordStored = async () => {
        hooks.beforePasswordStored = null;
        expect((await patch(owner, doctor.id, { status: "DISABLED" })).status).toBe(200);
      };
      const res = await reset(request("/api/auth/password/reset", { body: { token: issued.token, password: "a brand new passphrase" } }));
      expect(res.status).toBe(400);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await statusOf(doctor.id)).toBe("DISABLED");
      expect(await db.session.count({ where: { userId: doctor.id, revokedAt: null } })).toBe(0);
    });

    it("an invitation that was never accepted is not accepted by enabling the account", async () => {
      const invited = await createUser({ tenantId, role: "NURSE", status: "INVITED", password: null });
      await expectRefusal(await patch(owner, invited.id, { status: "ACTIVE" }), 409, "invitation_pending");
      expect(await statusOf(invited.id)).toBe("INVITED");
    });
  });

  describe("changing a role", () => {
    it("an owner changes a member's role, the next request already has it, and the change is audited", async () => {
      const member = await createUser({ tenantId, role: "RECEPTIONIST", password: PASSWORD });
      const cookie = await sessionCookieFor(member.id);
      const res = await patch(owner, member.id, { role: "NURSE" });
      expect(res.status).toBe(200);
      expect((await res.json()).user).toMatchObject({ id: member.id, role: "NURSE", status: "ACTIVE" });
      const seen = (await (await me(request("/api/me", { cookie }))).json()) as { user: { role: string }; permissions: string[] };
      expect(seen.user.role).toBe("NURSE");
      expect(seen.permissions).toContain("consultations:read");
      expect(await audited("user.role", member.id)).toMatchObject({ actorId: ownerId, before: { role: "RECEPTIONIST" }, after: { role: "NURSE" } });
    });

    it("nobody gives a role above their own ceiling, or edits an account above it", async () => {
      const member = await createUser({ tenantId, role: "DOCTOR" });
      await expectRefusal(await patch(owner, member.id, { role: "SUPER_ADMIN" }), 403, "role_not_grantable");
      expect(await roleOf(member.id)).toBe("DOCTOR");

      const operator = await createUser({ tenantId, role: "SUPER_ADMIN", isClinician: false });
      await expectRefusal(await patch(owner, operator.id, { status: "DISABLED" }), 403, "role_not_grantable");
      await expectRefusal(await patch(owner, operator.id, { role: "ASSISTANT" }), 403, "role_not_grantable");
      expect(await db.user.findUniqueOrThrow({ where: { id: operator.id } })).toMatchObject({ role: "SUPER_ADMIN", status: "ACTIVE" });
    });

    it("the clinician rule holds when a role changes: a manager who is not a clinician cannot turn a doctor into an owner who signs", async () => {
      const manager = await sessionCookieFor((await createUser({ tenantId, role: "CLINIC_OWNER", isClinician: false })).id);
      const doctor = await createUser({ tenantId, role: "DOCTOR", isClinician: true });
      await expectRefusal(await patch(manager, doctor.id, { role: "CLINIC_OWNER" }), 403, "delegation_ceiling");
      expect(await roleOf(doctor.id)).toBe("DOCTOR");

      // Without the mark the promotion is the manager's to make; with it, a clinician's.
      const plain = await patch(manager, doctor.id, { role: "CLINIC_OWNER", isClinician: false });
      expect(plain.status).toBe(200);
      expect((await plain.json()).user).toMatchObject({ role: "CLINIC_OWNER", isClinician: false });

      const other = await createUser({ tenantId, role: "DOCTOR", isClinician: true });
      const byPhysician = await patch(owner, other.id, { role: "CLINIC_OWNER" });
      expect(byPhysician.status).toBe(200);
      expect((await byPhysician.json()).user).toMatchObject({ role: "CLINIC_OWNER", isClinician: true });
    });
  });

  describe("who may", () => {
    it("nobody disables or demotes themselves", async () => {
      await expectRefusal(await patch(owner, ownerId, { status: "DISABLED" }), 403, "own_account");
      await expectRefusal(await patch(owner, ownerId, { role: "DOCTOR" }), 403, "own_account");
      expect(await db.user.findUniqueOrThrow({ where: { id: ownerId } })).toMatchObject({ role: "CLINIC_OWNER", status: "ACTIVE" });
    });

    it("a member without users:manage changes nobody, and another clinic's member is a 404", async () => {
      const doctor = await createUser({ tenantId, role: "DOCTOR" });
      const target = await createUser({ tenantId, role: "NURSE" });
      const refused = await patch(await sessionCookieFor(doctor.id), target.id, { status: "DISABLED" });
      expect(refused.status).toBe(403);
      expect(await statusOf(target.id)).toBe("ACTIVE");

      const elsewhere = await createTenant();
      created.push(elsewhere.id);
      const stranger = await createUser({ tenantId: elsewhere.id, role: "NURSE" });
      const foreign = await patch(owner, stranger.id, { status: "DISABLED" });
      expect(foreign.status).toBe(404);
      expect(await statusOf(stranger.id)).toBe("ACTIVE");
    });

    it("an unknown status or role, or nothing to change, is a validation error", async () => {
      const target = await createUser({ tenantId, role: "NURSE" });
      expect((await patch(owner, target.id, { status: "INVITED" })).status).toBe(422);
      expect((await patch(owner, target.id, { role: "JANITOR" })).status).toBe(422);
      expect((await patch(owner, target.id, {})).status).toBe(422);
    });
  });

  describe("the last owner", () => {
    let clinic: string;
    let operator: string;
    let soleOwner: { id: string };

    beforeAll(async () => {
      const tenant = await createTenant();
      created.push(tenant.id);
      clinic = tenant.id;
      soleOwner = await createUser({ tenantId: clinic, role: "CLINIC_OWNER" });
      // An invited owner has not arrived and a disabled one has left: neither keeps the clinic running.
      await createUser({ tenantId: clinic, role: "CLINIC_OWNER", status: "INVITED", password: null });
      await createUser({ tenantId: clinic, role: "CLINIC_OWNER", status: "DISABLED" });
      // The only one who can reach the last owner's account: a platform administrator acting in the clinic.
      operator = await sessionCookieFor((await createUser({ tenantId: clinic, role: "SUPER_ADMIN", isClinician: false })).id);
    });

    it("the last active owner of a clinic cannot be disabled", async () => {
      await expectRefusal(await patch(operator, soleOwner.id, { status: "DISABLED" }), 409, "last_owner");
      expect(await statusOf(soleOwner.id)).toBe("ACTIVE");
    });

    it("the last active owner of a clinic cannot be demoted", async () => {
      await expectRefusal(await patch(operator, soleOwner.id, { role: "DOCTOR" }), 409, "last_owner");
      expect(await roleOf(soleOwner.id)).toBe("CLINIC_OWNER");
    });

    it("with a second active owner, the first can be demoted or disabled", async () => {
      const second = await createUser({ tenantId: clinic, role: "CLINIC_OWNER" });
      const third = await createUser({ tenantId: clinic, role: "CLINIC_OWNER" });
      expect((await patch(operator, soleOwner.id, { role: "DOCTOR" })).status).toBe(200);
      expect((await patch(operator, third.id, { status: "DISABLED" })).status).toBe(200);
      // Now the second is the last one.
      await expectRefusal(await patch(operator, second.id, { status: "DISABLED" }), 409, "last_owner");
      await expectRefusal(await patch(operator, second.id, { role: "NURSE" }), 409, "last_owner");
    });

    it("two owners who disable each other at the same moment leave the clinic one active owner", async () => {
      const tenant = await createTenant();
      created.push(tenant.id);
      const one = await createUser({ tenantId: tenant.id, role: "CLINIC_OWNER" });
      const two = await createUser({ tenantId: tenant.id, role: "CLINIC_OWNER" });
      const [cookieOne, cookieTwo] = [await sessionCookieFor(one.id), await sessionCookieFor(two.id)];
      const results = await Promise.all([patch(cookieOne, two.id, { status: "DISABLED" }), patch(cookieTwo, one.id, { status: "DISABLED" })]);
      expect(results.map((r) => r.status).sort()).not.toEqual([200, 200]);
      expect(await db.user.count({ where: { tenantId: tenant.id, role: "CLINIC_OWNER", status: "ACTIVE" } })).toBeGreaterThanOrEqual(1);
    });
  });
});
