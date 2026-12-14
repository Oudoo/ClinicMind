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
    const visitor = { "x-forwarded-for": "203.0.113.5, 10.0.0.1" };
    expect((await ask("?seenFrom=203.0.113.5", visitor)).body.seenFrom).toBe("match");
    const wrong = await ask("?seenFrom=198.51.100.1", visitor);
    expect(wrong.body.seenFrom).toBe("differs");
    expect(JSON.stringify(wrong.body)).not.toContain("203.0.113.5");
    // No address passed on by a proxy: nothing matches.
    expect((await ask("?seenFrom=203.0.113.5")).body.seenFrom).toBe("differs");
    expect((await ask(`?seenFrom=${"1".repeat(80)}`, visitor)).body).not.toHaveProperty("seenFrom");
    // Where the address stands among the forwarding proxies, for diagnosing the one in front of a deploy.
    expect((await ask("?seenFrom=203.0.113.5", visitor)).body.forwardedAt).toBe("first");
    expect((await ask("?seenFrom=10.0.0.1", visitor)).body).toMatchObject({ seenFrom: "differs", forwardedAt: "last" });
    expect((await ask("?seenFrom=203.0.113.5", { "x-forwarded-for": "203.0.113.5" })).body.forwardedAt).toBe("only");
    expect(wrong.body.forwardedAt).toBe("absent");
  });
});
