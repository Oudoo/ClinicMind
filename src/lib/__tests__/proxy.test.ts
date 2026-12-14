import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { resetRateLimits } from "@/lib/auth/rate-limit";
import { proxy } from "@/proxy";

// Who a cookie belongs to and what a clinic hid come from the database (lib/proxy-identity.ts,
// tested on its own); here they are these maps.
const { sessions, hidden, lookups } = vi.hoisted(() => ({
  sessions: new Map<string, { key: string; userKey: string; tenantId: string }>(),
  hidden: new Map<string, string[]>(),
  lookups: { count: 0 },
}));

vi.mock("@/lib/proxy-identity", () => ({
  resolveIdentity: vi.fn(async (sessionToken: string | null) => {
    lookups.count++;
    return (sessionToken && sessions.get(sessionToken)) || null;
  }),
  rememberedIdentity: vi.fn((sessionToken: string | null) => (sessionToken && sessions.get(sessionToken)) || null),
  hiddenModulesOf: vi.fn(async (tenantId: string) => hidden.get(tenantId) ?? []),
}));

function run(path: string, headers: Record<string, string> = {}) {
  return proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));
}

vi.mock("@/lib/embed-origins", () => ({
  getEmbedOrigins: vi.fn(async (slug: string) =>
    slug === "demo" ? { enabled: true, origins: ["https://care.example.com"] } : null,
  ),
}));

describe("proxy", () => {
  it("sends an uncredentialed dashboard visit to /login and remembers the path", async () => {
    const res = await run("/dashboard/patients?q=ahmed");
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/dashboard/patients?q=ahmed");
  });

  it("passes a request that carries a session cookie through to the layout", async () => {
    const res = await run("/dashboard", { cookie: "cm_session=anything" });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("never redirects API or public paths — those enforce auth themselves", async () => {
    for (const path of ["/api/patients", "/api/me", "/login", "/", "/embed/demo"]) {
      expect((await run(path)).status).toBe(200);
    }
  });

  it("denies framing everywhere except the embed surface", async () => {
    expect((await run("/login")).headers.get("x-frame-options")).toBe("DENY");
    expect((await run("/login")).headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect((await run("/dashboard")).headers.get("x-frame-options")).toBe("DENY");
    expect((await run("/embed/demo")).headers.get("x-frame-options")).toBeNull();
    expect((await run("/embed/demo")).headers.get("content-security-policy")).toContain(
      "frame-ancestors 'self' https://care.example.com",
    );
    expect((await run("/embed/unknown")).headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
  });
});

describe("proxy request budgets", () => {
  beforeEach(() => {
    resetRateLimits();
    sessions.clear();
    hidden.clear();
    lookups.count = 0;
  });

  const from = (address: string, cookie?: string) => ({ "x-forwarded-for": address, ...(cookie ? { cookie } : {}) });
  const flood = async (path: string, headers: Record<string, string>, times: number) => {
    let last = 200;
    for (let i = 0; i < times; i++) last = (await run(path, headers)).status;
    return last;
  };

  it("gives every signed-in session its own budget, however many share one address", async () => {
    sessions.set("anna", { key: "s:anna", userKey: "u:anna", tenantId: "t1" });
    sessions.set("basel", { key: "s:basel", userKey: "u:basel", tenantId: "t1" });
    const office = "203.0.113.9";
    // One person's script in a loop uses up that session only.
    expect(await flood("/api/patients", from(office, "cm_session=anna"), 6_000)).toBe(200);
    const blocked = await run("/api/patients", from(office, "cm_session=anna"));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    // The colleague at the next desk, behind the same address, is untouched; so is someone not signed in.
    expect((await run("/api/patients", from(office, "cm_session=basel"))).status).toBe(200);
    expect((await run("/api/public/quotes/abc", from(office))).status).toBe(200);
  });

  it("counts nothing a signed-in person does against the address", async () => {
    const office = "203.0.113.20";
    // Forty people at work for five minutes: far more requests than the anonymous budget of the address.
    for (let person = 0; person < 40; person++) {
      sessions.set(`p${person}`, { key: `s:p${person}`, userKey: `u:p${person}`, tenantId: "t1" });
      expect(await flood("/api/appointments", from(office, `cm_session=p${person}`), 200)).toBe(200);
    }
    expect(await flood("/api/public/quotes/abc", from(office), 5_999)).toBe(200);
  });

  it("budgets what carries no valid sign-in by address, invented cookies included", async () => {
    const stranger = "198.51.100.7";
    expect(await flood("/api/patients", from(stranger), 3_000)).toBe(200);
    expect(await flood("/api/patients", from(stranger, "cm_session=made-up"), 3_000)).toBe(200);
    expect((await run("/api/patients", from(stranger))).status).toBe(429);
    expect((await run("/api/patients", from(stranger, "cm_session=made-up-again"))).status).toBe(429);
    // Once the address is out of budget, unknown cookies are no longer looked up at all.
    const before = lookups.count;
    await flood("/api/patients", from(stranger, "cm_session=another"), 50);
    expect(lookups.count).toBe(before);
    // Another address is unaffected.
    expect((await run("/api/patients", from("198.51.100.8"))).status).toBe(200);
  });

  it("keeps a session already at work going when its address is flooded", async () => {
    sessions.set("anna", { key: "s:anna", userKey: "u:anna", tenantId: "t1" });
    const office = "203.0.113.30";
    expect((await run("/api/patients", from(office, "cm_session=anna"))).status).toBe(200);
    expect(await flood("/api/patients", from(office), 6_001)).toBe(429);
    expect((await run("/api/patients", from(office, "cm_session=anna"))).status).toBe(200);
  });

  it("budgets the AI endpoints per person, not per address and not per sign-in", async () => {
    sessions.set("doctor", { key: "s:doctor", userKey: "u:doctor", tenantId: "t1" });
    sessions.set("doctor-again", { key: "s:doctor-2", userKey: "u:doctor", tenantId: "t1" });
    sessions.set("nurse", { key: "s:nurse", userKey: "u:nurse", tenantId: "t1" });
    const office = "203.0.113.40";
    expect(await flood("/api/assistant", from(office, "cm_session=doctor"), 300)).toBe(200);
    expect((await run("/api/assistant", from(office, "cm_session=doctor"))).status).toBe(429);
    expect((await run("/api/patients/p1/history/extract", from(office, "cm_session=doctor"))).status).toBe(429);
    // Signing in again does not buy a new budget.
    expect((await run("/api/assistant", from(office, "cm_session=doctor-again"))).status).toBe(429);
    // The doctor's other work goes on, and so does the nurse's dictation behind the same address.
    expect((await run("/api/patients", from(office, "cm_session=doctor"))).status).toBe(200);
    expect((await run("/api/consultations/transcribe", from(office, "cm_session=nurse"))).status).toBe(200);
  });

  it("reads an escaped path as the router does: the budgets are not walked past with %61", async () => {
    sessions.set("doctor", { key: "s:doctor", userKey: "u:doctor", tenantId: "t1" });
    const office = "203.0.113.41";
    expect(await flood("/api/%61ssistant", from(office, "cm_session=doctor"), 300)).toBe(200);
    expect((await run("/api/assistant", from(office, "cm_session=doctor"))).status).toBe(429);
    expect((await run("/api/%61ssistant", from(office, "cm_session=doctor"))).status).toBe(429);
    const stranger = "198.51.100.41";
    expect(await flood("/%61pi/patients", from(stranger), 6_000)).toBe(200);
    expect((await run("/%61pi/patients", from(stranger))).status).toBe(429);
    // Escapes that are not valid are left to the router, which refuses them.
    expect((await run("/api/%zz", from("198.51.100.42"))).status).toBe(200);
  });

  it("leaves sign-in and health to their own budgets", async () => {
    expect(await flood("/api/auth/login", from("198.51.100.50"), 6_500)).toBe(200);
    expect(await flood("/api/health", from("198.51.100.50"), 6_500)).toBe(200);
  });
});

describe("proxy and the modules a clinic switched off", () => {
  beforeEach(() => {
    resetRateLimits();
    sessions.clear();
    hidden.clear();
    lookups.count = 0;
    sessions.set("owner", { key: "s:owner", userKey: "u:owner", tenantId: "clinic-a" });
    sessions.set("other", { key: "s:other", userKey: "u:other", tenantId: "clinic-b" });
    hidden.set("clinic-a", ["evidence", "invoices"]);
  });

  const rewrite = (res: Response) => res.headers.get("x-middleware-rewrite");

  it("answers every page of a hidden module with the switched-off page", async () => {
    for (const path of ["/dashboard/evidence", "/dashboard/evidence/review?x=1", "/dashboard/finance/invoices/inv_1"]) {
      const res = await run(path, { cookie: "cm_session=owner" });
      const target = new URL(rewrite(res)!);
      expect(target.pathname, path).toBe("/dashboard/module-off");
      expect(target.searchParams.get("m"), path).toBe(path.includes("evidence") ? "evidence" : "invoices");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
    }
  });

  it("serves the modules that are on, the pages that are no module, and another clinic's pages", async () => {
    for (const path of ["/dashboard/lab", "/dashboard/finance", "/dashboard/patients/p1", "/dashboard"]) {
      const res = await run(path, { cookie: "cm_session=owner" });
      expect(rewrite(res), path).toBeNull();
      expect(res.headers.get("x-middleware-next"), path).toBe("1");
    }
    expect(rewrite(await run("/dashboard/evidence", { cookie: "cm_session=other" }))).toBeNull();
  });

  it("asks who is signed in only for pages that belong to a module", async () => {
    await run("/dashboard/patients", { cookie: "cm_session=owner" });
    await run("/dashboard", { cookie: "cm_session=owner" });
    expect(lookups.count).toBe(0);
    await run("/dashboard/lab", { cookie: "cm_session=owner" });
    expect(lookups.count).toBe(1);
  });

  it("leaves a visitor whose cookie is not a session to the sign-in check", async () => {
    const res = await run("/dashboard/evidence", { cookie: "cm_session=stale" });
    expect(rewrite(res)).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("is not walked past with an escaped letter in the address", async () => {
    for (const path of ["/dashboard/%65vidence", "/d%61shboard/evidence", "/dashboard/evidence%2Freview", "/dashboard/finance/%69nvoices/inv_1"]) {
      const res = await run(path, { cookie: "cm_session=owner" });
      expect(new URL(rewrite(res)!).pathname, path).toBe("/dashboard/module-off");
    }
    // Without a cookie an escaped dashboard address is sent to sign in like any other.
    expect((await run("/d%61shboard/evidence")).status).toBe(307);
  });

  it("stops looking invented cookies up once their address is out of budget, and keeps known people working", async () => {
    const office = { "x-forwarded-for": "203.0.113.60" };
    // The owner is known from an earlier request.
    expect(rewrite(await run("/dashboard/evidence", { ...office, cookie: "cm_session=owner" }))).not.toBeNull();
    for (let i = 0; i < 6_000; i++) await run("/dashboard/lab", { ...office, cookie: `cm_session=invented-${i}` });
    const before = lookups.count;
    for (let i = 0; i < 50; i++) {
      const res = await run("/dashboard/lab", { ...office, cookie: `cm_session=more-${i}` });
      // Still passed on: the layout turns a visitor who is not signed in away.
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }
    expect(lookups.count).toBe(before);
    expect(rewrite(await run("/dashboard/evidence", { ...office, cookie: "cm_session=owner" }))).not.toBeNull();
  });
});
