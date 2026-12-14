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
import { CLINIC_MODULES, MODULE_GROUPS, MODULE_KEYS, hiddenLinkCss, isHiddenPath, moduleOfPath, normalizeHidden } from "@/modules/clinic-modules/registry";
import { GUIDES, guidesFor } from "@/modules/guide/library";
import { hiddenModulesOf, rememberedIdentity, resetProxyIdentity, resolveIdentity } from "@/lib/proxy-identity";
import { revokeSession } from "@/lib/auth/session";
import { SESSION_COOKIE } from "@/lib/auth/constants";
import { POST as paymentRoute } from "@/app/api/payments/route";
import { POST as guideRoute } from "@/app/api/guide/route";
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

  it("takes every link into a hidden module off the screen, and no other", () => {
    expect(hiddenLinkCss([])).toBe("");
    const css = hiddenLinkCss(["evidence", "finance", "leads"]);
    expect(css.endsWith("{display:none !important}")).toBe(true);
    const selectors = css.slice(0, css.indexOf("{")).split(",");
    expect(selectors).toContain('a[href="/dashboard/evidence"]');
    expect(selectors).toContain('a[href^="/dashboard/evidence/"]');
    expect(selectors).toContain('a[href^="/dashboard/evidence?"]');
    // Follow-ups belong to Leads.
    expect(selectors).toContain('a[href^="/dashboard/follow-ups?"]');
    // Finance is only its own page: the invoices under it are another module, and stay.
    expect(selectors).toContain('a[href="/dashboard/finance"]');
    expect(selectors).not.toContain('a[href^="/dashboard/finance/"]');
    expect(css).not.toContain("/dashboard/patients");
    // The rule matches by address prefix, so no module's pages may sit under another's (but under Finance, which is exact).
    for (const m of CLINIC_MODULES) {
      for (const other of CLINIC_MODULES) {
        if (m === other || other.exact) continue;
        for (const href of [m.href, ...(m.also ?? [])]) {
          for (const base of [other.href, ...(other.also ?? [])]) expect(href.startsWith(`${base}/`), `${m.key} under ${other.key}`).toBe(false);
        }
      }
    }
  });

  it("leaves the guides of a hidden module out, and the steps that happen on its screens", () => {
    expect(guidesFor([])).toBe(GUIDES);
    const ids = (hidden: string[]) => guidesFor(hidden).map((g) => g.id);

    // A guide that starts on a hidden module's screen goes; the others stay as written.
    expect(ids(["lab"])).not.toContain("send-lab-order");
    expect(ids(["lab"])).toContain("book-appointment");
    expect(guidesFor(["lab"]).find((g) => g.id === "book-appointment")).toBe(GUIDES.find((g) => g.id === "book-appointment"));
    // So does one that starts elsewhere but is about the module.
    expect(ids(["invoices"])).not.toContain("create-invoice");
    expect(ids(["instalments"])).not.toContain("instalment-plan");
    expect(ids(["consultations"])).not.toContain("start-consultation-from-appointment");
    expect(ids(["evidence"])).not.toContain("ask-evidence");
    expect(ids(["evidence"])).toContain("sign-consultation");
    // A guide that only passes through a hidden screen keeps its other steps.
    const confirm = guidesFor(["recalls"]).find((g) => g.id === "confirm-appointment")!;
    expect(confirm.steps).toHaveLength(1);
    expect(confirm.steps.some((s) => s.href?.startsWith("/dashboard/recalls"))).toBe(false);

    // With everything off, nothing that is left starts on, links to or is tagged with a module.
    const left = guidesFor(MODULE_KEYS);
    expect(left.length).toBeGreaterThan(15);
    for (const g of left) {
      expect(moduleOfPath(g.start.href), g.id).toBeNull();
      expect(g.modules ?? [], g.id).toEqual([]);
      for (const step of g.steps) if (step.href) expect(moduleOfPath(step.href), g.id).toBeNull();
    }
    // Every tag names a real module.
    for (const g of GUIDES) for (const key of g.modules ?? []) expect(MODULE_KEYS, g.id).toContain(key);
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

  it("tells the proxy whose session a cookie is and what that clinic hid, so the hidden pages are not served", async () => {
    resetProxyIdentity();
    const tokenOf = (cookie: string) => cookie.slice(SESSION_COOKIE.length + 1);
    const mine = await resolveIdentity(tokenOf(ownerCookie), null);
    expect(mine?.tenantId).toBe(a.id);
    // Two people of one clinic are two budgets; the key is never the token itself.
    const desk = await resolveIdentity(tokenOf(receptionCookie), null);
    expect(desk?.tenantId).toBe(a.id);
    expect(desk?.key).not.toBe(mine?.key);
    expect(mine?.key).not.toContain(tokenOf(ownerCookie));
    // The same person signed in twice: two sessions, one person (the AI budget is theirs, not the session's).
    const again = await resolveIdentity(tokenOf(await sessionCookieFor(owner.id)), null);
    expect(again?.key).not.toBe(mine?.key);
    expect(again?.userKey).toBe(mine?.userKey);
    expect(desk?.userKey).not.toBe(mine?.userKey);
    expect((await resolveIdentity(tokenOf(ownerBCookie), null))?.tenantId).toBe(b.id);
    expect(await resolveIdentity("not-a-session", null)).toBeNull();
    expect(await resolveIdentity(null, "not-an-embed-token")).toBeNull();
    expect(await resolveIdentity(null, null)).toBeNull();
    expect(rememberedIdentity(tokenOf(ownerCookie), null)).toEqual(mine);
    expect(rememberedIdentity("not-a-session", null)).toBeNull();
    // Any number of invented cookies pushes no real session out of memory.
    for (let i = 0; i < 300; i++) await resolveIdentity(`invented-${i}`, null);
    expect(rememberedIdentity(tokenOf(ownerCookie), null)).toEqual(mine);

    // A revoked session stops being one (looked up afresh: the cache is a minute long).
    const gone = await createUser({ tenantId: a.id, role: "NURSE", fullName: "Leaving Nurse" });
    const goneCookie = await sessionCookieFor(gone.id);
    const session = await db.session.findFirstOrThrow({ where: { userId: gone.id } });
    await revokeSession(session.id);
    expect(await resolveIdentity(tokenOf(goneCookie), null)).toBeNull();

    expect(await hiddenModulesOf(a.id, 1_000)).toEqual([]);
    await save(["evidence", "quotes"]);
    // Remembered for a few seconds, then read again.
    expect(await hiddenModulesOf(a.id, 2_000)).toEqual([]);
    expect(await hiddenModulesOf(a.id, 1_000 + 60_000)).toEqual(["quotes", "evidence"]);
    // The other clinic's own choice (it hid its cash drawer above), not this one's.
    expect(await hiddenModulesOf(b.id, 1_000)).toEqual(["cash"]);
    expect(await hiddenModulesOf("no-such-clinic", 1_000)).toEqual([]);
    await save([]);
    resetProxyIdentity();
  });

  it("answers how-to questions only from the guides of the modules the clinic uses", async () => {
    const ask = async (question: string) => {
      const res = await guideRoute(request("/api/guide", { method: "POST", cookie: ownerCookie, body: { question } }));
      return (await res.json()) as { primary: { id: string } | null; related: { id: string }[] };
    };
    const before = await ask("How do I send a lab order?");
    expect(before.primary?.id).toBe("send-lab-order");
    await save(["lab"]);
    const after = await ask("How do I send a lab order?");
    expect([after.primary?.id, ...after.related.map((r) => r.id)]).not.toContain("send-lab-order");
    expect([after.primary?.id, ...after.related.map((r) => r.id)]).not.toContain("record-lab-result");
    await save([]);
  });

  it("takes cash without a shift while the cash drawer is switched off, and asks for one again when it is back", async () => {
    const patient = await db.patient.create({ data: { tenantId: a.id, fullName: "Cash Without Drawer", phone: "+201001119911" } });
    const pay = async (method: string) => {
      const res = await paymentRoute(request("/api/payments", { method: "POST", cookie: receptionCookie, body: { patientId: patient.id, kind: "PAYMENT", method, amount: 200 } }));
      return { res, json: await res.json() };
    };
    expect((await pay("CASH")).json.error).toBe("no_shift");

    await save(["cash"]);
    const taken = await pay("CASH");
    expect(taken.res.status).toBe(201);
    expect(await db.payment.findUniqueOrThrow({ where: { id: taken.json.payment.id } })).toMatchObject({ method: "CASH", shiftId: null, amount: 200 });

    await save([]);
    expect((await pay("CASH")).json.error).toBe("no_shift");
  });

  it("puts no money into a shift left open when the cash drawer was switched off, and picks the shift up again when it is back", async () => {
    const clinic = await db.clinic.findFirstOrThrow({ where: { tenantId: a.id } });
    const reception = await db.user.findFirstOrThrow({ where: { tenantId: a.id, role: "RECEPTIONIST" } });
    const shift = await db.cashShift.create({ data: { tenantId: a.id, clinicId: clinic.id, userId: reception.id, openingFloat: 0, openedAt: new Date() } });
    const patient = await db.patient.create({ data: { tenantId: a.id, fullName: "Shift Left Open", phone: "+201001119922" } });
    const pay = async (method: string) => {
      const res = await paymentRoute(request("/api/payments", { method: "POST", cookie: receptionCookie, body: { patientId: patient.id, kind: "PAYMENT", method, amount: 100 } }));
      expect(res.status).toBe(201);
      return db.payment.findUniqueOrThrow({ where: { id: (await res.json()).payment.id } });
    };
    expect((await pay("CASH")).shiftId).toBe(shift.id);

    // Switching it off is not refused; from then on the shift takes nothing, cash or card.
    expect((await save(["cash"])).res.status).toBe(200);
    expect((await pay("CASH")).shiftId).toBeNull();
    expect((await pay("CARD")).shiftId).toBeNull();

    await save([]);
    expect((await pay("CASH")).shiftId).toBe(shift.id);
    await db.cashShift.update({ where: { id: shift.id }, data: { status: "CLOSED", closedAt: new Date() } });
  });
});
