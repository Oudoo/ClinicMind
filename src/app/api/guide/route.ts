import { z } from "zod";
import { getActingContext } from "@/lib/auth/session";
import { crossOriginRejected, isSameOrigin } from "@/lib/auth/request";
import { rateLimit } from "@/lib/auth/rate-limit";
import { resolveTenantAi } from "@/lib/ai/tenant-config";
import { handleApiError, ok, tooManyRequests, unauthorized } from "@/lib/api";
import { answerGuideQuestion } from "@/modules/guide/service";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const Body = z.object({
  question: z.string().trim().min(2).max(500),
});

/** Questions per person per minute: plenty for a person, a ceiling for a script. */
const LIMIT = 20;

/**
 * "How do I…" — answers a question about using ClinicMind with steps from the
 * guide library (src/modules/guide). Open to everyone signed in to the clinic;
 * a task their role cannot do is answered with who can.
 *
 * Body: `{ question }`. Response: `GuideAnswer` (mode "ai" | "guide" | "none").
 */
export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) return crossOriginRejected();
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();

    const limited = rateLimit(`guide:${ctx.tenantId}:${ctx.userId ?? "embed"}`, LIMIT, 60_000);
    if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

    const { question } = Body.parse(await req.json());
    const answer = await answerGuideQuestion(
      { tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, isClinician: ctx.isClinician },
      question,
      { tenantAi: await resolveTenantAi(ctx.tenantId) },
    );
    return ok(answer);
  } catch (err) {
    return handleApiError(err);
  }
}
