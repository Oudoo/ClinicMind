import { NextResponse, type NextRequest } from "next/server";
import { EMBED_COOKIE, SESSION_COOKIE } from "@/lib/auth/constants";
import { clientIp } from "@/lib/auth/request";
import { countLimit, refundCount, type RateLimitResult } from "@/lib/auth/rate-limit";
import { getEmbedOrigins } from "@/lib/embed-origins";
import { INSTANCE } from "@/lib/instance";
import { hiddenModulesOf, rememberedIdentity, resolveIdentity, type ProxyIdentity } from "@/lib/proxy-identity";
import { moduleOfPath } from "@/modules/clinic-modules/registry";

/**
 * Request proxy (the Next.js 16 successor of `middleware.ts`; runs on the Node.js runtime).
 *
 *  - Sends dashboard visitors who carry no credential cookie at all to /login,
 *    preserving the requested path. This is a cheap short-circuit without a DB
 *    round trip; the dashboard layout performs the authoritative session check.
 *  - Budgets the API: a signed-in person's requests against their own session,
 *    everything else against the address it comes from (see "Request budgets").
 *    State is per process; the per-account lockouts in lib/auth are
 *    database-backed.
 *  - Does not serve the pages of a module the clinic switched off (Settings,
 *    Modules): the request is answered with the "switched off" page instead,
 *    on a full load and on a navigation inside the app alike.
 *  - Emits the Content-Security-Policy. `/embed/<slug>` may be framed only by
 *    that tenant's allow-listed origins; every other page refuses to be
 *    framed at all.
 */
export async function proxy(req: NextRequest) {
  const { search } = req.nextUrl;
  const pathname = canonicalPath(req.nextUrl.pathname);

  if (pathname.startsWith("/api/")) {
    const limited = await apiRateLimit(req, pathname);
    if (limited) return limited;
  }

  if (isDashboardPath(pathname)) {
    if (!req.cookies.has(SESSION_COOKIE) && !req.cookies.has(EMBED_COOKIE)) {
      const login = new URL("/login", req.url);
      login.searchParams.set("next", `${pathname}${search}`);
      return withSecurityHeaders(NextResponse.redirect(login), pathname, null);
    }
    const off = await switchedOffModule(req, pathname);
    if (off) {
      const notice = new URL(MODULE_OFF_PATH, req.url);
      notice.searchParams.set("m", off);
      return withSecurityHeaders(NextResponse.rewrite(notice), pathname, null);
    }
  }

  const embedSlug = embedSlugOf(pathname);
  const frameAncestors = embedSlug ? await embedFrameAncestors(embedSlug) : null;

  return withSecurityHeaders(NextResponse.next(), pathname, frameAncestors);
}

/**
 * The path as the router will read it. The router decodes percent-escapes
 * before it matches a page, so `/dashboard/%65vidence` is the evidence page
 * and `/api/%61ssistant` the assistant: every check here is made on the
 * decoded path, or an escaped letter would walk past all of them.
 */
function canonicalPath(raw: string): string {
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    // Not valid escapes: the router refuses it too.
    return raw;
  }
}

function isDashboardPath(pathname: string): boolean {
  return pathname === "/dashboard" || pathname.startsWith("/dashboard/");
}

function embedSlugOf(pathname: string): string | null {
  const m = /^\/embed\/([a-z0-9-]+)\/?$/.exec(pathname);
  return m ? m[1]! : null;
}

async function embedFrameAncestors(slug: string): Promise<string> {
  const cfg = await getEmbedOrigins(slug);
  if (!cfg || !cfg.enabled || cfg.origins.length === 0) return "'self'";
  return `'self' ${cfg.origins.join(" ")}`;
}

// ── Hidden modules ───────────────────────────────────────────────────────────

/** The page shown in place of a module the clinic switched off. */
const MODULE_OFF_PATH = "/dashboard/module-off";

/**
 * The key of the module this page belongs to when its clinic switched it off,
 * else null. Only pages that belong to a module cost a lookup (cached: the
 * session for a minute, the clinic's list for a few seconds).
 */
async function switchedOffModule(req: NextRequest, pathname: string): Promise<string | null> {
  const clinicModule = moduleOfPath(pathname);
  if (!clinicModule) return null;
  const { who } = await identify(req, false);
  // Not signed in after all: the layout sends them to sign in.
  if (!who) return null;
  const hidden = await hiddenModulesOf(who.tenantId);
  return hidden.includes(clinicModule.key) ? clinicModule.key : null;
}

// ── Request budgets ──────────────────────────────────────────────────────────
//
// A whole clinic usually sits behind one network address, so nothing a
// signed-in person does is counted against the address: each session has its
// own budget, sized so that no person at a screen comes near it (twenty
// requests a second, sustained for five minutes) while a script in a loop is
// stopped. However many people work behind one address, they never share one.
//
// What carries no valid sign-in is counted against its address: the public
// pages' calls, requests with a dead or invented cookie, the server-to-server
// calls. A request that carries a cookie is counted there first and given back
// once the cookie proves to be a real session, so a flood of invented cookies
// is stopped before it costs a database lookup each.

const WINDOW_MS = 5 * 60 * 1000;
/** Every request of one signed-in session. */
const SESSION_LIMIT = 6_000;
/**
 * The AI endpoints (each call costs money at the provider), per person across
 * all their sessions: signing in again does not buy a new budget. Sized for an
 * account several people share at one desk.
 */
const USER_AI_LIMIT = 300;
/** Everything from one address that carries no valid sign-in. */
const ANONYMOUS_LIMIT = 6_000;
/** Minting embed sessions: the embedding site's own server calls this, once per page load of each of its users. */
const EMBED_TOKEN_LIMIT = 1_200;
/** Inbound message webhooks from one address (the provider's servers). */
const WEBHOOK_LIMIT = 12_000;

function isAiPath(p: string): boolean {
  return (
    p === "/api/assistant" ||
    p === "/api/consultations/extract" ||
    p === "/api/consultations/transcribe" ||
    /^\/api\/patients\/[^/]+\/history\/extract$/.test(p)
  );
}

/**
 * Whose request this is. It is counted against its address first and given
 * back when its cookie proves to be a real session; an address that is out of
 * budget gets no more lookups for cookies not seen before, while the sessions
 * already known there keep working. `anonymous` is the address's verdict, for
 * a request that turns out to belong to nobody.
 */
async function identify(req: NextRequest, bearerToo: boolean): Promise<{ who: ProxyIdentity | null; anonymous: RateLimitResult }> {
  const anonymousKey = `anonymous:${clientAddress(req)}`;
  const anonymous = countLimit(anonymousKey, ANONYMOUS_LIMIT, WINDOW_MS);
  const sessionToken = req.cookies.get(SESSION_COOKIE)?.value ?? null;
  const bearer = bearerToo ? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null : null;
  const embedToken = req.cookies.get(EMBED_COOKIE)?.value ?? bearer;
  if (!sessionToken && !embedToken) return { who: null, anonymous };

  if (!anonymous.ok) return { who: rememberedIdentity(sessionToken, embedToken), anonymous };
  const who = await resolveIdentity(sessionToken, embedToken);
  if (who) refundCount(anonymousKey);
  return { who, anonymous };
}

async function apiRateLimit(req: NextRequest, pathname: string): Promise<NextResponse | null> {
  // Sign-in, password and health endpoints keep their own budgets (failed attempts per address and per account).
  if (pathname.startsWith("/api/auth/") || pathname === "/api/health") return null;
  const address = clientAddress(req);
  if (pathname === "/api/embed/token") return verdict(countLimit(`embed-token:${address}`, EMBED_TOKEN_LIMIT, WINDOW_MS));
  // Message webhooks arrive from the provider's few addresses for every clinic at once, so they
  // get a budget of their own; the route verifies each one and budgets them per clinic.
  if (pathname.startsWith("/api/integrations/messaging/inbound/")) return verdict(countLimit(`webhook:${address}`, WEBHOOK_LIMIT, WINDOW_MS));

  const { who, anonymous } = await identify(req, true);
  if (!who) return verdict(anonymous);

  const session = countLimit(`session:${who.key}`, SESSION_LIMIT, WINDOW_MS);
  if (!session.ok) return verdict(session);
  if (isAiPath(pathname)) return verdict(countLimit(`ai:${who.userKey}`, USER_AI_LIMIT, WINDOW_MS));
  return null;
}

function verdict(result: RateLimitResult): NextResponse | null {
  if (result.ok) return null;
  return NextResponse.json(
    { error: "rate_limited", retryAfterSeconds: result.retryAfterSeconds },
    { status: 429, headers: { "Retry-After": String(result.retryAfterSeconds), "Cache-Control": "no-store" } },
  );
}

function clientAddress(req: NextRequest): string {
  return clientIp(req) ?? "unknown";
}

// ── Security headers ─────────────────────────────────────────────────────────

const isDev = process.env.NODE_ENV !== "production";

function contentSecurityPolicy(frameAncestors: string): string {
  return [
    "default-src 'self'",
    // Next.js injects inline bootstrap scripts; dev needs eval for fast refresh.
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
}

function withSecurityHeaders(res: NextResponse, pathname: string, embedFrameAncestors: string | null): NextResponse {
  // Which of the host's processes of the app answered (see lib/instance).
  res.headers.set("X-App-Instance", INSTANCE);
  // Patient photos set their own, stricter policy (default-src 'none'; sandbox).
  if (pathname.startsWith("/api/concierge/files/")) {
    res.headers.set("X-Frame-Options", "DENY");
    return res;
  }
  const isEmbed = pathname.startsWith("/embed");
  if (isEmbed) {
    res.headers.set("Content-Security-Policy", contentSecurityPolicy(embedFrameAncestors ?? "'self'"));
  } else {
    res.headers.set("X-Frame-Options", "DENY");
    res.headers.set("Content-Security-Policy", contentSecurityPolicy("'none'"));
  }
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|embed.js|logo.png|logo-mark.png|icon.png|apple-icon.png).*)"],
};
