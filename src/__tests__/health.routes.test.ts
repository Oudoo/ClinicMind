/**
 * The health probe over the real route handler: it answers whether it sees a
 * request coming from a given address (the live check asks with its own after
 * a deploy) without ever saying which address it does see.
 */
import { describe, expect, it } from "vitest";
import { GET as health } from "@/app/api/health/route";
import { dbTestsEnabled, request } from "@/test/db";

describe.skipIf(!dbTestsEnabled)("health probe", () => {
  const ask = async (query: string, headers: Record<string, string> = {}) => {
    const res = await health(request(`/api/health${query}`, { headers }));
    return { res, body: (await res.json()) as Record<string, unknown> };
  };

  it("reports the service and the database, and nothing about the caller unless asked", async () => {
    const { res, body } = await ask("", { "x-forwarded-for": "203.0.113.5" });
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: "ok", database: "up" });
    expect(body).not.toHaveProperty("seenFrom");
    expect(JSON.stringify(body)).not.toContain("203.0.113.5");
  });

  it("says whether it sees the request from the address named, never which address it sees", async () => {
    // The visitor sent a forwarded-for header of their own; the proxy in front added the address it saw.
    const visitor = { "x-forwarded-for": "198.51.100.200, 203.0.113.5" };
    const seen = await ask("?seenFrom=203.0.113.5", visitor);
    expect(seen.body).toMatchObject({ seenFrom: "match", forwardedAt: "last" });
    // The address the visitor put in front is not taken for theirs.
    expect((await ask("?seenFrom=198.51.100.200", visitor)).body).toMatchObject({ seenFrom: "differs", forwardedAt: "first" });
    const wrong = await ask("?seenFrom=198.51.100.1", visitor);
    expect(wrong.body).toMatchObject({ seenFrom: "differs", forwardedAt: "absent" });
    expect(JSON.stringify(wrong.body)).not.toContain("203.0.113.5");
    expect((await ask("?seenFrom=203.0.113.5", { "x-forwarded-for": "203.0.113.5" })).body).toMatchObject({ seenFrom: "match", forwardedAt: "only" });
    // No address passed on by a proxy: nothing matches.
    expect((await ask("?seenFrom=203.0.113.5")).body.seenFrom).toBe("differs");
    expect((await ask(`?seenFrom=${"1".repeat(80)}`, visitor)).body).not.toHaveProperty("seenFrom");
  });
});
