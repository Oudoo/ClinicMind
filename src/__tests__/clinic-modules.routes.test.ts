/**
 * Settings → Modules over the real route handlers and the test database: the
 * owner switches parts of the application off and on; unknown names are
 * dropped; everyone in the clinic reads the choice (the menu needs it) but
 * only the owner changes it; the change is audited; a reminder that leads to a
 * hidden module is not shown; one clinic's choice never reaches another.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db, withTenant } from "@/lib/db";
import { CLINIC_MODULES, MODULE_GROUPS, isHiddenPath, moduleOfPath, normalizeHidden } from "@/modules/clinic-modules/registry";
import { readHiddenModules } from "@/modules/clinic-modules/service";
import { getAttentionSummary } from "@/modules/notifications/attention";
import { GET as modulesGet, PUT as modulesPut } from "@/app/api/tenant/modules/route";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, runAsSystem, sessionCookieFor } from "@/test/db";

runAsSystem();

describe("clinic modules (pure)", () => {
  it("gives every module a group, a dashboard page and a name of its own", () => {
    const groups = new Set(MODULE_GROUPS.map((g) => g.key));
    const keys = new Set<string>();
    for (const m of CLINIC_MODULES) {
      expect(groups.has(m.group), m.key).toBe(true);
      expect(m.href.startsWith("/dashboard/"), m.key).toBe(true);
      expect(keys.has(m.key), m.key).toBe(false);
      keys.add(m.key);
    }
    // The pages nobody can work without are not modules.
    for (const href of ["/dashboard", "/dashboard/appointments", "/dashboard/patients", "/dashboard/settings"]) {
      expect(moduleOfPath(href), href).toBeNull();
    }
  });

  it("finds the module of a page by its most specific address", () => {
    expect(moduleOfPath("/dashboard/evidence")?.key).toBe("evidence");
    expect(moduleOfPath("/dashboard/evidence/abc?x=1")?.key).toBe("evidence");
    expect(moduleOfPath("/dashboard/finance")?.key).toBe("finance");
    expect(moduleOfPath("/dashboard/finance/invoices/inv_1")?.key).toBe("invoices");
    expect(moduleOfPath("/dashboard/finance/suppliers")?.key).toBe("expenses");
    // Follow-ups are the leads page on one of its tabs: one module.
    expect(moduleOfPath("/dashboard/follow-ups")?.key).toBe("leads");
    expect(moduleOfPath("/dashboard/leads?tab=follow-ups")?.key).toBe("leads");
    // Finance is only its own page: a finance page that is no module stays reachable.
    expect(moduleOfPath("/dashboard/finance/prices")).toBeNull();
    expect(moduleOfPath("/dashboard/evidence-notes")).toBeNull();
  });

  it("hides a page only when its own module is off", () => {
    expect(isHiddenPath("/dashboard/evidence", [])).toBe(false);
    expect(isHiddenPath("/dashboard/evidence", ["evidence"])).toBe(true);
    expect(isHiddenPath("/dashboard/finance/invoices/x", ["finance"])).toBe(false);
    expect(isHiddenPath("/dashboard/finance", ["invoices"])).toBe(false);
    expect(isHiddenPath("/dashboard/patients/p1", ["evidence", "invoices"])).toBe(false);
  });

  it("keeps only known names, once each", () => {
    expect(normalizeHidden(["evidence", "nope", "evidence", 7, "lab"])).toEqual(["lab", "evidence"]);
    expect(normalizeHidden(null)).toEqual([]);
    expect(normalizeHidden("evidence")).toEqual([]);
  });
});

describe.skipIf(!dbTestsEnabled)("clinic modules (routes)", () => {
  const created: string[] = [];
  let a: { id: string };
  let b: { id: string };
  let owner: { id: string };
  let ownerCookie: string;
  let receptionCookie: string;
  let ownerBCookie: string;

  const read = async (cookie?: string) => {
    const res = await modulesGet(request("/api/tenant/modules", { cookie }));
    return { res, json: await res.json() };
  };
  const save = async (hidden: unknown, cookie = ownerCookie, headers: Record<string, string> = {}) => {
    const res = await modulesPut(request("/api/tenant/modules", { method: "PUT", cookie, body: { hidden }, headers }));
    return { res, json: await res.json() };
  };

  beforeAll(async () => {
    a = await createTenant({ slug: `mod-a-${Date.now().toString(36)}` });
    b = await createTenant({ slug: `mod-b-${Date.now().toString(36)}` });
    created.push(a.id, b.id);
    owner = await createUser({ tenantId: a.id, role: "CLINIC_OWNER", fullName: "Owner A" });
    const reception = await createUser({ tenantId: a.id, role: "RECEPTIONIST", fullName: "Front Desk" });
    const ownerB = await createUser({ tenantId: b.id, role: "CLINIC_OWNER", fullName: "Owner B" });
    ownerCookie = await sessionCookieFor(owner.id);
    receptionCookie = await sessionCookieFor(reception.id);
    ownerBCookie = await sessionCookieFor(ownerB.id);
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  it("starts with everything on, and lists what can be switched off", async () => {
    const { res, json } = await read(ownerCookie);
    expect(res.status).toBe(200);
    expect(json.hidden).toEqual([]);
    expect(json.modules.map((m: { key: string }) => m.key)).toEqual(CLINIC_MODULES.map((m) => m.key));
    expect(json.groups.map((g: { key: string }) => g.key)).toEqual(["main", "desk", "clinical", "money"]);
  });

  it("lets the owner hide a whole group or one page, dropping unknown names, and audits it", async () => {
    const clinical = CLINIC_MODULES.filter((m) => m.group === "clinical").map((m) => m.key);
    const { res, json } = await save([...clinical, "inventory", "not-a-module", "inventory"]);
    expect(res.status).toBe(200);
    expect(json.hidden).toEqual([...clinical, "inventory"]);
    expect((await read(receptionCookie)).json.hidden).toEqual([...clinical, "inventory"]);

    const logged = await db.auditLog.findFirst({ where: { tenantId: a.id, action: "tenant.modules.update" }, orderBy: { createdAt: "desc" } });
    expect(logged?.actorId).toBe(owner.id);
    expect(logged?.before).toEqual({ hidden: [] });
    expect(logged?.after).toEqual({ hidden: [...clinical, "inventory"] });

    // Other settings of the clinic are left alone.
    const tenant = await db.tenant.findUnique({ where: { id: a.id }, select: { settings: true } });
    expect((tenant?.settings as { modules?: unknown }).modules).toEqual({ hidden: [...clinical, "inventory"] });

    // Back on: nothing was deleted, the list is simply empty again.
    expect((await save(["evidence"])).json.hidden).toEqual(["evidence"]);
    expect((await save([])).json.hidden).toEqual([]);
  });

  it("is the owner's to change: not reception, not signed out, not from another site", async () => {
    expect((await save(["evidence"], receptionCookie)).res.status).toBe(403);
    expect((await modulesPut(request("/api/tenant/modules", { method: "PUT", body: { hidden: ["evidence"] } }))).status).toBe(401);
    expect((await save(["evidence"], ownerCookie, { origin: "https://elsewhere.example" })).res.status).toBe(403);
    expect((await read()).res.status).toBe(401);
    expect((await save("evidence")).res.status).toBe(422);
    expect((await read(ownerCookie)).json.hidden).toEqual([]);
  });

  it("keeps each clinic's choice to itself", async () => {
    await save(["lab", "leads"]);
    expect((await read(ownerBCookie)).json.hidden).toEqual([]);
    expect((await save(["cash"], ownerBCookie)).json.hidden).toEqual(["cash"]);
    expect((await read(ownerCookie)).json.hidden).toEqual(["leads", "lab"]);
    expect(await withTenant(b.id, () => readHiddenModules(b.id))).toEqual(["cash"]);
    await save([]);
  });

  it("stops showing a reminder that leads to a hidden module", async () => {
    const clinic = await db.clinic.findFirstOrThrow({ where: { tenantId: a.id } });
    await db.stockItem.create({ data: { tenantId: a.id, clinicId: clinic.id, name: "Gloves", unit: "box", quantity: 0, minLevel: 2 } });
    const summary = () => withTenant(a.id, () => getAttentionSummary(a.id, owner.id, "CLINIC_OWNER"));

    const shown = await summary();
    const line = shown.items.find((i) => i.href.startsWith("/dashboard/finance/inventory"));
    expect(line).toBeDefined();

    await save(["inventory"]);
    const hidden = await summary();
    expect(hidden.items.some((i) => i.href.startsWith("/dashboard/finance/inventory"))).toBe(false);
    expect(hidden.total).toBe(shown.total - line!.count);
    await save([]);
  });
});
