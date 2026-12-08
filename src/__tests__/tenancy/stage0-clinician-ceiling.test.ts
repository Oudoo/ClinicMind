/**
 * Stage 0, finding 4: nobody hands out a clinician mark they do not hold.
 *
 * The clinician mark on a doctor or a nurse is routine: anyone who manages
 * users gives it. On any other role (owner, receptionist, assistant) it is
 * what lets an administrative account sign clinical records, so only an
 * actor who is a clinician themselves may give it: when inviting, when
 * editing the mark, and when re-issuing the invitation of an account that
 * already carries it. Refusal: 403 `delegation_ceiling`.
 * Real route handlers, the test database.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db } from "@/lib/db";
import { POST as invite } from "@/app/api/users/route";
import { PATCH as patchUser } from "@/app/api/users/[id]/route";
import { POST as reinvite } from "@/app/api/users/[id]/invite/route";
import { canGrantClinicianMark } from "@/lib/auth/rbac";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, sessionCookieFor, uniqueSlug } from "@/test/db";

const idParams = (id: string) => ({ params: Promise.resolve({ id }) });
const address = () => `${uniqueSlug("staff")}@example.test`;

describe("stage 0: who may give the clinician mark", () => {
  it("anyone gives it to a doctor or a nurse; only a clinician gives it to any other role", () => {
    for (const role of ["DOCTOR", "NURSE"] as const) {
      expect(canGrantClinicianMark({ isClinician: false }, role)).toBe(true);
      expect(canGrantClinicianMark({ isClinician: true }, role)).toBe(true);
    }
    for (const role of ["SUPER_ADMIN", "CLINIC_OWNER", "RECEPTIONIST", "ASSISTANT"] as const) {
      expect(canGrantClinicianMark({ isClinician: false }, role)).toBe(false);
      expect(canGrantClinicianMark({ isClinician: true }, role)).toBe(true);
    }
  });
});

describe.skipIf(!dbTestsEnabled)("stage 0: nobody hands out a clinician mark they do not hold", () => {
  const created: string[] = [];
  let tenantId: string;
  /** An owner-level administrator who is not a clinician (a practice manager). */
  let manager: string;
  /** The physician-owner. */
  let physician: string;

  const inviteAs = (cookie: string, body: Record<string, unknown>) => invite(request("/api/users", { cookie, body }));
  const markAs = (cookie: string, id: string, isClinician: boolean) => patchUser(request(`/api/users/${id}`, { method: "PATCH", cookie, body: { isClinician } }), idParams(id));
  const reinviteAs = (cookie: string, id: string) => reinvite(request(`/api/users/${id}/invite`, { method: "POST", cookie }), idParams(id));

  async function expectCeiling(res: Response) {
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("delegation_ceiling");
    expect(body.message).toMatch(/clinician/i);
  }

  beforeAll(async () => {
    const tenant = await createTenant();
    created.push(tenant.id);
    tenantId = tenant.id;
    manager = await sessionCookieFor((await createUser({ tenantId, role: "CLINIC_OWNER", isClinician: false, fullName: "Practice Manager" })).id);
    physician = await sessionCookieFor((await createUser({ tenantId, role: "CLINIC_OWNER", isClinician: true, fullName: "Dr. Salma Aziz" })).id);
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  describe("inviting", () => {
    for (const [role, label] of [
      ["CLINIC_OWNER", "an owner"],
      ["RECEPTIONIST", "a receptionist"],
      ["ASSISTANT", "an assistant"],
    ] as const) {
      it(`a manager who is not a clinician cannot invite ${label} as a clinician`, async () => {
        const email = address();
        await expectCeiling(await inviteAs(manager, { email, role, isClinician: true }));
        expect(await db.user.count({ where: { tenantId, email } })).toBe(0);
        expect(await db.auditLog.count({ where: { tenantId, action: "user.invite", after: { path: ["email"], equals: email } } })).toBe(0);
      });
    }

    it("a manager who is not a clinician still invites a doctor and a nurse as clinicians, and anyone without the mark", async () => {
      const doctor = await inviteAs(manager, { email: address(), role: "DOCTOR" });
      expect(doctor.status).toBe(201);
      expect((await doctor.json()).user.isClinician).toBe(true);
      const nurse = await inviteAs(manager, { email: address(), role: "NURSE", isClinician: true });
      expect(nurse.status).toBe(201);
      expect((await nurse.json()).user.isClinician).toBe(true);
      const desk = await inviteAs(manager, { email: address(), role: "RECEPTIONIST" });
      expect(desk.status).toBe(201);
      expect((await desk.json()).user.isClinician).toBe(false);
      const owner = await inviteAs(manager, { email: address(), role: "CLINIC_OWNER", isClinician: false });
      expect(owner.status).toBe(201);
      expect((await owner.json()).user.isClinician).toBe(false);
    });

    it("an owner who is a clinician invites another owner as a clinician, and the invitation is audited", async () => {
      const email = address();
      const res = await inviteAs(physician, { email, role: "CLINIC_OWNER", isClinician: true });
      expect(res.status).toBe(201);
      const { user } = (await res.json()) as { user: { id: string; isClinician: boolean } };
      expect(user.isClinician).toBe(true);
      const row = await db.auditLog.findFirst({ where: { tenantId, action: "user.invite", entityId: user.id } });
      expect(row?.after).toMatchObject({ role: "CLINIC_OWNER", isClinician: true });
    });
  });

  describe("editing the mark", () => {
    it("a manager who is not a clinician cannot mark an owner, a receptionist or an assistant as a clinician", async () => {
      for (const role of ["CLINIC_OWNER", "RECEPTIONIST", "ASSISTANT"] as const) {
        const target = await createUser({ tenantId, role, isClinician: false });
        await expectCeiling(await markAs(manager, target.id, true));
        expect((await db.user.findUniqueOrThrow({ where: { id: target.id } })).isClinician).toBe(false);
        expect(await db.auditLog.count({ where: { tenantId, action: "user.clinician", entityId: target.id } })).toBe(0);
      }
    });

    it("a manager who is not a clinician marks a doctor and a nurse, and takes the mark away from anyone", async () => {
      for (const role of ["DOCTOR", "NURSE"] as const) {
        const target = await createUser({ tenantId, role, isClinician: false });
        expect((await markAs(manager, target.id, true)).status).toBe(200);
        expect((await db.user.findUniqueOrThrow({ where: { id: target.id } })).isClinician).toBe(true);
      }
      // Taking a mark away gives nobody anything.
      const owner = await createUser({ tenantId, role: "CLINIC_OWNER", isClinician: true });
      expect((await markAs(manager, owner.id, false)).status).toBe(200);
      expect((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).isClinician).toBe(false);
    });

    it("an owner who is a clinician marks a receptionist, and the change is audited", async () => {
      const target = await createUser({ tenantId, role: "RECEPTIONIST", isClinician: false });
      expect((await markAs(physician, target.id, true)).status).toBe(200);
      const row = await db.auditLog.findFirst({ where: { tenantId, action: "user.clinician", entityId: target.id } });
      expect(row?.after).toEqual({ isClinician: true });
    });
  });

  describe("re-issuing an invitation", () => {
    it("a manager who is not a clinician cannot re-issue the invitation of an owner who carries the mark", async () => {
      // An account with the mark and no password yet (invited by a clinician, or imported): whoever
      // gets its invitation link becomes a clinician.
      const target = await createUser({ tenantId, role: "CLINIC_OWNER", isClinician: true, status: "INVITED", password: null });
      await expectCeiling(await reinviteAs(manager, target.id));
      expect(await db.authToken.count({ where: { userId: target.id } })).toBe(0);
      expect(await db.auditLog.count({ where: { tenantId, action: "user.invite.resend", entityId: target.id } })).toBe(0);

      const allowed = await reinviteAs(physician, target.id);
      expect(allowed.status).toBe(200);
      expect((await allowed.json()).inviteUrl).toContain("/invite/");
    });

    it("a manager who is not a clinician still re-issues the invitation of a doctor, and of an owner without the mark", async () => {
      const doctor = await createUser({ tenantId, role: "DOCTOR", isClinician: true, status: "INVITED", password: null });
      expect((await reinviteAs(manager, doctor.id)).status).toBe(200);
      const owner = await createUser({ tenantId, role: "CLINIC_OWNER", isClinician: false, status: "INVITED", password: null });
      expect((await reinviteAs(manager, owner.id)).status).toBe(200);
      expect(await db.auditLog.count({ where: { tenantId, action: "user.invite.resend", entityId: { in: [doctor.id, owner.id] } } })).toBe(2);
    });
  });
});
