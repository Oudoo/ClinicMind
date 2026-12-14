import { INSTANCE } from "@/lib/instance";
import { NextResponse } from "next/server";
import { db, rlsStatus } from "@/lib/db";
import { usingDevSecrets } from "@/lib/env";
import { aiStatus } from "@/lib/ai/provider";
import { clientIp } from "@/lib/auth/request";
import pkg from "../../../../package.json";

export const dynamic = "force-dynamic";

const startedAt = Date.now();

/**
 * Liveness + readiness probe. 200 when the database answers, 503 otherwise.
 * Reports only operational facts — never configuration values, and never the
 * caller's address (see `seenFrom`).
 */
export async function GET(req: Request) {
  const t0 = Date.now();
  let database: "up" | "down" = "down";
  try {
    await db.$queryRaw`SELECT 1`;
    database = "up";
  } catch {
    database = "down";
  }
  const dbLatencyMs = Date.now() - t0;
  const healthy = database === "up";
  // Whether the clinic isolation policies bind the app's connection (lib/db.ts).
  const rowLevelSecurity = healthy ? await rlsStatus().then((s) => (s.enforced ? "enforced" : "off"), () => "unknown") : "unknown";
  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      service: "clinicmind",
      version: pkg.version,
      database,
      dbLatencyMs,
      rowLevelSecurity,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      instance: INSTANCE,
      devSecrets: usingDevSecrets,
      ai: aiStatus(),
      ...seenFrom(req),
      ts: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * `?seenFrom=<address>`: does the server see this request coming from that address? Answers
 * "match" or "differs", and where that address stands in the chain of forwarding proxies
 * (`forwardedAt`), never an address itself. The live check asks with its own public address after
 * a deploy, once plainly and once with an invented forwarded-for header of its own, to confirm
 * that the proxy in front of the app passes each visitor's address on and that a visitor cannot
 * put another in its place: the budgets for failed sign-ins and wrong links are kept per address.
 */
function seenFrom(req: Request): { seenFrom?: "match" | "differs"; forwardedAt?: "only" | "first" | "last" | "middle" | "absent" } {
  const claim = new URL(req.url).searchParams.get("seenFrom")?.trim();
  if (!claim || claim.length > 64) return {};
  const chain = (req.headers.get("x-forwarded-for") ?? "").split(",").map((hop) => hop.trim()).filter(Boolean);
  const at = chain.indexOf(claim);
  const forwardedAt = at < 0 ? "absent" : chain.length === 1 ? "only" : at === 0 ? "first" : at === chain.length - 1 ? "last" : "middle";
  return { seenFrom: clientIp(req) === claim ? "match" : "differs", forwardedAt };
}
