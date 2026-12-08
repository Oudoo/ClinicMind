/**
 * Settings → Services over the real route handlers and the test database:
 * the catalogue is read by everyone on the staff, added to and changed by the
 * owner only (with the audit trail), how many sessions a course takes is
 * validated, keys stay unique, and another clinic's service is 404.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemDb as db } from "@/lib/db";
import { GET as listRoute, POST as createRoute } from "@/app/api/treatments/route";
import { PATCH as patchRoute } from "@/app/api/treatments/[id]/route";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, sessionCookieFor } from "@/test/db";

const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!dbTestsEnabled)("services (treatments)", () => {
  const created: string[] = [];
  let a: { id: string };
  let ownerCookie: string;
  let receptionCookie: string;
  let doctorCookie: string;
  let ownerBCookie: string;

  async function create(body: unknown, cookie = ownerCookie) {
    const res = await createRoute(request("/api/treatments", { method: "POST", cookie, body }));
    return { res, json: await res.json() };
  }
  async function patch(id: string, body: unknown, cookie = ownerCookie) {
    const res = await patchRoute(request(`/api/treatments/${id}`, { method: "PATCH", cookie, body }), params(id));
    return { res, json: await res.json() };
  }

  beforeAll(async () => {
    const tenantA = await createTenant({ slug: `svc-a-${Date.now().toString(36)}` });
    const tenantB = await createTenant({ slug: `svc-b-${Date.now().toString(36)}` });
    created.push(tenantA.id, tenantB.id);
    a = tenantA;
    const owner = await createUser({ tenantId: a.id, role: "CLINIC_OWNER" });
    const reception = await createUser({ tenantId: a.id, role: "RECEPTIONIST" });
    const doctor = await createUser({ tenantId: a.id, role: "DOCTOR" });
    const ownerB = await createUser({ tenantId: tenantB.id, role: "CLINIC_OWNER" });
    ownerCookie = await sessionCookieFor(owner.id);
    receptionCookie = await sessionCookieFor(reception.id);
    doctorCookie = await sessionCookieFor(doctor.id);
    ownerBCookie = await sessionCookieFor(ownerB.id);
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  it("lists the clinic's services for every member of staff, seeding the defaults for a new clinic", async () => {
    const res = await listRoute(request("/api/treatments", { cookie: receptionCookie }));
    expect(res.status).toBe(200);
    const { treatments } = await res.json();
    expect(treatments.map((t: { key: string }) => t.key)).toContain("hair-transplant");
    expect(treatments.every((t: { active: boolean }) => t.active)).toBe(true);
    expect((await listRoute(request("/api/treatments", { cookie: doctorCookie }))).status).toBe(200);
    expect((await listRoute(request("/api/treatments"))).status).toBe(401);
  });

  it("the owner adds a service with its fees and sessions per course; the key comes from the name and stays unique; it is audited", async () => {
    const { res, json } = await create({ name: "Broken hand rehab", category: "physio", consultationFee: 300, priceFrom: 400, priceTo: 400, courseSessions: 14 });
    expect(res.status).toBe(201);
    expect(json.treatment).toMatchObject({ tenantId: a.id, key: "broken-hand-rehab", name: "Broken hand rehab", category: "physio", consultationFee: 300, priceFrom: 400, courseSessions: 14, active: true });
    const twin = await create({ name: "Broken hand rehab" });
    expect(twin.res.status).toBe(201);
    expect(twin.json.treatment.key).toBe("broken-hand-rehab-2");
    expect(twin.json.treatment.courseSessions).toBeNull();
    expect(await db.auditLog.count({ where: { tenantId: a.id, action: "treatment.create", entityId: json.treatment.id } })).toBe(1);
    const listed = await (await listRoute(request("/api/treatments", { cookie: ownerCookie }))).json();
    expect(listed.treatments.map((t: { id: string }) => t.id)).toContain(json.treatment.id);
  });

  it("validates the input: a name is required, money is whole EGP, sessions are 1 to 200", async () => {
    expect((await create({ name: "" })).res.status).toBe(422);
    expect((await create({ name: "Negative", priceFrom: -5 })).res.status).toBe(422);
    expect((await create({ name: "Too many", courseSessions: 201 })).res.status).toBe(422);
    expect((await create({ name: "Zero sessions", courseSessions: 0 })).res.status).toBe(422);
    expect((await create({ name: "Odd category", category: "surgery" })).res.status).toBe(422);
    expect((await create(null)).res.status).toBe(422);
  });

  it("the owner changes a service (sessions, prices, offered or not) and the change is audited; stopping a service hides it from the default list", async () => {
    const { json } = await create({ name: "Laser course", category: "laser", courseSessions: 6 });
    const id = json.treatment.id as string;
    const { res, json: after } = await patch(id, { courseSessions: 8, priceFrom: 1_000, priceTo: 1_500, active: false });
    expect(res.status).toBe(200);
    expect(after.treatment).toMatchObject({ id, courseSessions: 8, priceFrom: 1_000, priceTo: 1_500, active: false, key: "laser-course" });
    expect(await db.auditLog.count({ where: { tenantId: a.id, action: "treatment.update", entityId: id } })).toBe(1);
    const active = await (await listRoute(request("/api/treatments", { cookie: ownerCookie }))).json();
    expect(active.treatments.map((t: { id: string }) => t.id)).not.toContain(id);
    const all = await (await listRoute(request("/api/treatments?includeInactive=1", { cookie: ownerCookie }))).json();
    expect(all.treatments.map((t: { id: string }) => t.id)).toContain(id);
    const cleared = await patch(id, { courseSessions: null });
    expect(cleared.json.treatment.courseSessions).toBeNull();
  });

  it("only the owner writes; cross-origin is 403; another clinic's service is 404", async () => {
    const { json } = await create({ name: "Owner only" });
    expect((await create({ name: "Desk tries" }, receptionCookie)).res.status).toBe(403);
    expect((await create({ name: "Doctor tries" }, doctorCookie)).res.status).toBe(403);
    expect((await patch(json.treatment.id, { name: "Desk edits" }, receptionCookie)).res.status).toBe(403);
    const cross = await createRoute(request("/api/treatments", { method: "POST", cookie: ownerCookie, body: { name: "X" }, headers: { origin: "https://evil.example" } }));
    expect(cross.status).toBe(403);
    expect((await patch(json.treatment.id, { name: "Foreign" }, ownerBCookie)).res.status).toBe(404);
    expect((await db.treatment.findUniqueOrThrow({ where: { id: json.treatment.id } })).name).toBe("Owner only");
  });
});
