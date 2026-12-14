import { z } from "zod";
import { NextResponse } from "next/server";
import { handleApiError, tooManyRequests } from "@/lib/api";
import {
  AUTH_RATE_WINDOW_MS,
  LOGIN_EMAIL_LIMIT,
  LOGIN_IP_LIMIT,
  PASSWORD_MAX_LENGTH,
  SESSION_COOKIE,
} from "@/lib/auth/constants";
import { authenticateWithPassword } from "@/lib/auth/login";
import { forgive, rateLimit } from "@/lib/auth/rate-limit";
import {
  clientIp,
  crossOriginRejected,
  isSameOrigin,
  normalizeEmail,
  safeRedirectPath,
  userAgent,
} from "@/lib/auth/request";
import { createSession, sessionCookieOptions } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

const Body = z.object({
  email: z.string().trim().min(3).max(254).email(),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  /** Tenant slug; only needed when the same credentials exist in several tenants. */
  tenant: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{0,40}$/)
    .optional(),
  /** Path to return to after sign-in (validated server-side). */
  next: z.string().max(512).optional(),
});

/**
 * Password sign-in. On success a server-side `Session` row is created and its
 * token set as an httpOnly, SameSite=Lax cookie. Failures are uniform
 * (`invalid_credentials`) except for `tenant_required`, which is only returned
 * once the password has been verified.
 */
export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) return crossOriginRejected();

    const body = Body.parse(await req.json());
    const email = normalizeEmail(body.email);
    const ip = clientIp(req) ?? "unknown";

    // Budgets of failures: each attempt is counted before the password is checked (so a burst of
    // guesses at the same moment cannot all slip in) and forgiven once it proves right. People who
    // sign in correctly use none of either budget, however many of them share the clinic's address
    // (or one account at the front desk).
    const ipKey = `login:ip:${ip}`;
    const emailKey = `login:email:${email}`;
    const byIp = rateLimit(ipKey, LOGIN_IP_LIMIT, AUTH_RATE_WINDOW_MS);
    if (!byIp.ok) return tooManyRequests(byIp.retryAfterSeconds);
    const byEmail = rateLimit(emailKey, LOGIN_EMAIL_LIMIT, AUTH_RATE_WINDOW_MS);
    if (!byEmail.ok) {
      forgive(ipKey);
      return tooManyRequests(byEmail.retryAfterSeconds);
    }

    let result: Awaited<ReturnType<typeof authenticateWithPassword>>;
    try {
      result = await authenticateWithPassword({
        email,
        password: body.password,
        tenantSlug: body.tenant || null,
        ip,
        userAgent: userAgent(req),
      });
    } catch (err) {
      // Not a wrong password: the attempt is not held against anyone.
      forgive(ipKey);
      forgive(emailKey);
      throw err;
    }

    // `tenant_required` means the password was right and only the clinic is still to be chosen.
    if (result.ok || result.reason === "tenant_required") {
      forgive(ipKey);
      forgive(emailKey);
    }
    if (!result.ok) {
      if (result.reason === "locked") {
        return tooManyRequests(result.retryAfterSeconds, "account_locked");
      }
      return NextResponse.json({ error: result.reason }, { status: 401 });
    }

    const session = await createSession(result.user.id, { ip, userAgent: userAgent(req) });
    const res = NextResponse.json({
      ok: true,
      user: {
        id: result.user.id,
        email: result.user.email,
        fullName: result.user.fullName,
        role: result.user.role,
      },
      tenant: result.user.tenant,
      expiresAt: session.expiresAt.toISOString(),
      // Platform administrators land on the console; everyone else on their clinic.
      redirectTo: safeRedirectPath(body.next) ?? (result.user.role === "SUPER_ADMIN" ? "/platform" : "/dashboard"),
    });
    res.cookies.set(SESSION_COOKIE, session.token, sessionCookieOptions(session.expiresAt));
    return res;
  } catch (err) {
    return handleApiError(err);
  }
}
