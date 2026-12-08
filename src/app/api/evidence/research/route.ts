import { z } from "zod";
import type { ActingContext } from "@/lib/auth/session";
import { getActingContext } from "@/lib/auth/session";
import { assertCanAskEvidence } from "@/lib/auth/rbac";
import { rateLimit } from "@/lib/auth/rate-limit";
import { crossOriginRejected, isSameOrigin } from "@/lib/auth/request";
import { resolveTenantAi } from "@/lib/ai/tenant-config";
import { handleApiError, ok, tooManyRequests, unauthorized } from "@/lib/api";
import { zText } from "@/lib/validation";
import { answerClinicalQuestion, numberSources, searchLiterature } from "@/modules/evidence/research";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const QUESTION_MAX = 600;

const Body = z.object({
  question: zText(QUESTION_MAX).min(2, "Ask a question"),
  /** The patient the question is about: their de-identified facts go with it, their name and numbers come out of it. */
  patientId: z.preprocess(blank, z.string().min(1).max(64).optional()),
});

const Query = z.object({ q: zText(QUESTION_MAX).min(2, "Ask a question") });

/** Questions per clinician per minute: each one asks PubMed, OpenAlex and the model. */
const LIMIT = 10;

/** A clinician who may ask the evidence panel (the same gate), within their minute's budget; 403 or 429 otherwise. */
function admit(ctx: ActingContext) {
  assertCanAskEvidence(ctx);
  return rateLimit(`evidence-research:${ctx.tenantId}:${ctx.userId ?? "embed"}`, LIMIT, 60_000);
}

/**
 * `POST /api/evidence/research` `{ question, patientId? }` → `ResearchAnswer`: an answer to a
 * clinical question written from the clinic's approved library and the published literature
 * (PubMed, OpenAlex), each claim cited as [n] and each source tagged with its kind of evidence
 * (`{ mode: "answer" | "sources" | "none", answer?, notice, sources: [{ n, title, journal, year,
 * level, url, doi?, pmid?, from, snippet }], sentQuestion, context, provider?, model?, runId,
 * latencyMs }`). Without an AI provider, or when the model's answer is not grounded, the sources
 * alone (`mode: "sources"`, with `notice` saying why). Clinicians only (`evidence:ask` and the
 * clinician mark, as the evidence panel), 10 a minute each. With `patientId`, the patient's de-identified facts go
 * with the question and their name, numbers and e-mail are taken out of it; the question never
 * leaves the clinic otherwise. Logged as an AI run of kind "research".
 */
export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) return crossOriginRejected();
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    const limited = admit(ctx);
    if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

    const input = Body.parse(await req.json().catch(() => null));
    const answer = await answerClinicalQuestion({ tenantId: ctx.tenantId, userId: ctx.userId }, input.question, {
      tenantAi: await resolveTenantAi(ctx.tenantId),
      patientId: input.patientId ?? null,
    });
    return ok(answer);
  } catch (err) {
    return handleApiError(err);
  }
}

/**
 * `GET /api/evidence/research?q=` → `{ sources }`: the literature search alone (PubMed and
 * OpenAlex, merged, each source with its kind of evidence), without the library or an answer.
 * Same guards as POST; long numbers and e-mail addresses are taken out of `q` before it is sent.
 */
export async function GET(req: Request) {
  try {
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    const limited = admit(ctx);
    if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

    const { q } = Query.parse({ q: new URL(req.url).searchParams.get("q") ?? "" });
    return ok({ sources: numberSources(await searchLiterature(q, { limit: 10 })) });
  } catch (err) {
    return handleApiError(err);
  }
}
