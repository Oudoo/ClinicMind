import { z } from "zod";
import { NextResponse } from "next/server";
import { handleApiError, tooManyRequests } from "@/lib/api";
import { setPasswordWithToken } from "@/lib/auth/auth-tokens";
import { AUTH_RATE_WINDOW_MS, SESSION_COOKIE, SET_PASSWORD_IP_LIMIT } from "@/lib/auth/constants";
import { PasswordSchema } from "@/lib/auth/password";
import { forgive, rateLimit } from "@/lib/auth/rate-limit";
import { clientIp, crossOriginRejected, isSameOrigin, userAgent } from "@/lib/auth/request";
import { sessionCookieOptions } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

const Body = z.object({
  token: z.string().min(1).max(128),
  password: PasswordSchema,
});

/**
 * Complete an invitation or password reset: consume the single-use token, set
 * the password, activate the user, revoke their other sessions and sign the
 * caller in.
 */
export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) return crossOriginRejected();

    const ip = clientIp(req) ?? "unknown";
    // A budget of wrong or dead links: counted before the link is checked, forgiven when it is
    // good, so a clinic's new staff all setting their passwords from one address use none of it.
    const ipKey = `set-password:ip:${ip}`;
    const byIp = rateLimit(ipKey, SET_PASSWORD_IP_LIMIT, AUTH_RATE_WINDOW_MS);
    if (!byIp.ok) return tooManyRequests(byIp.retryAfterSeconds);

    let result: Awaited<ReturnType<typeof setPasswordWithToken>>;
    try {
      const body = Body.parse(await req.json());
      result = await setPasswordWithToken(body.token, body.password, { ip, userAgent: userAgent(req) });
    } catch (err) {
      // A password that does not meet the rules, or a fault: not a wrong link.
      forgive(ipKey);
      throw err;
    }
    if (result.ok) forgive(ipKey);

    if (!result.ok) {
      return NextResponse.json({ error: `${result.reason}_token` }, { status: 400 });
    }

    const res = NextResponse.json({ ok: true, kind: result.kind, redirectTo: "/dashboard" });
    res.cookies.set(SESSION_COOKIE, result.session.token, sessionCookieOptions(result.session.expiresAt));
    return res;
  } catch (err) {
    return handleApiError(err);
  }
}
