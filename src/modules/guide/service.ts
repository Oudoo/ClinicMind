import type { UserRole } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { can } from "@/lib/auth/rbac";
import { scrubNumbers } from "@/lib/ai/deidentify";
import { chatProvider, type TenantAiOverrides } from "@/lib/ai/provider";
import { isMostlyArabic } from "@/modules/assistant/text";
import { GUIDES, guideById } from "./library";
import { CONFIDENT_SCORE, searchGuides, type GuideMatch } from "./search";
import type { GuideArticle, GuideStep } from "./types";

/**
 * Answers "how do I…" questions about ClinicMind itself (POST /api/guide).
 *
 * 1. Search the guide library (search.ts) for the guides that fit.
 * 2. With an AI provider configured, the model writes the answer from those
 *    guides only: numbered steps in the language of the question, naming the
 *    guides it used. An answer that names no guide we sent, or none at all,
 *    is not shown; the best guide is shown instead.
 * 3. Without a provider (the offline `echo`), or when the provider fails,
 *    the best guide is the answer.
 *
 * The question is about the software, never about a patient: numbers in it
 * (phones, file numbers) are scrubbed before it reaches a provider. AI
 * answers are recorded as an AiRun of kind "guide" (no audit row: nothing
 * clinical is read or changed).
 */

export interface GuideActor {
  tenantId: string;
  userId: string | null;
  role: UserRole;
  isClinician: boolean;
}

export function canDo(article: GuideArticle, actor: Pick<GuideActor, "role" | "isClinician">): boolean {
  const access = article.access;
  if (!access) return true;
  if (access.roles && !access.roles.includes(actor.role)) return false;
  if (access.anyOf && !access.anyOf.some((p) => can(actor.role, p))) return false;
  if (access.clinician && !actor.isClinician) return false;
  return true;
}

export interface GuideCard {
  id: string;
  title: string;
  area: string;
  start: { href: string; label: string };
  steps: GuideStep[];
  notes: string[];
  who: string | null;
  /** The person asking can do this task with their role. */
  allowed: boolean;
}

export interface GuideAnswer {
  /** "ai": written by a model from the guides; "guide": the best guide as written; "none": nothing fits. */
  mode: "ai" | "guide" | "none";
  question: string;
  /** One sentence above the steps (AI answers), or null. */
  summary: string | null;
  steps: GuideStep[];
  /** The guide the steps come from (its start screen, notes and who can do it). */
  primary: GuideCard | null;
  /** Other guides that may be what was meant. */
  related: GuideCard[];
  /** Said above the answer: the AI did not answer, the task is not open to this role… */
  notices: string[];
  provider: string | null;
  model: string | null;
  aiRunId: string | null;
  latencyMs: number;
}

export function toCard(article: GuideArticle, actor: Pick<GuideActor, "role" | "isClinician">): GuideCard {
  return {
    id: article.id,
    title: article.title,
    area: article.area,
    start: article.start,
    steps: article.steps,
    notes: article.notes ?? [],
    who: article.access?.who ?? null,
    allowed: canDo(article, actor),
  };
}

/** Guides for the person asking first; a task their role cannot do is still found, with who can. */
function rank(matches: GuideMatch[], actor: GuideActor): GuideMatch[] {
  return [...matches].sort((a, b) => {
    const da = canDo(a.article, actor) ? 0.08 : 0;
    const dbb = canDo(b.article, actor) ? 0.08 : 0;
    return b.score + dbb - (a.score + da);
  });
}

const AiAnswer = z.object({
  guides: z.array(z.string()).max(4).default([]),
  summary: z.string().max(400).nullable().optional(),
  steps: z.array(z.string().min(1).max(400)).max(14).default([]),
  covered: z.boolean().default(true),
});

const SYSTEM = `You help staff of a clinic use ClinicMind, the clinic's software. You answer "how do I…" questions using ONLY the guides below, which describe the real screens.

Rules:
- Answer with numbered steps a person can follow on screen. Use the exact screen, tab, button and field names from the guides, in the guides' spelling.
- Never invent a screen, button, field, setting or shortcut that is not in the guides. If the guides do not cover the question, set "covered" to false and leave "steps" empty.
- If the question combines tasks, you may join steps from several guides, in the order they are done.
- Keep each step to one short sentence. No more than 10 steps.
- Write the summary and steps in the language of the question (Arabic or English). Keep screen and button names exactly as in the guides, even in an Arabic answer.
- If the guide says the person's role cannot do the task, say who can in the summary.
- This is about using the software only. Never give medical advice.

Reply with JSON only: {"guides": ["<id of each guide you used>"], "summary": "<one sentence>", "steps": ["<step>", "..."], "covered": true}`;

function guideBlock(article: GuideArticle, allowed: boolean): string {
  const lines = [
    `### ${article.id}: ${article.title}`,
    `Starts at: ${article.start.label}`,
    `Who can do it: ${article.access?.who ?? "Everyone in the clinic"}${allowed ? "" : " (NOT the person asking)"}`,
    "Steps:",
    ...article.steps.map((s, i) => `${i + 1}. ${s.text}`),
  ];
  if (article.notes?.length) lines.push("Notes:", ...article.notes.map((n) => `- ${n}`));
  return lines.join("\n");
}

export const MAX_CONTEXT_GUIDES = 5;

export async function answerGuideQuestion(
  actor: GuideActor,
  rawQuestion: string,
  opts: { tenantAi?: TenantAiOverrides; library?: readonly GuideArticle[] } = {},
): Promise<GuideAnswer> {
  const started = Date.now();
  const library = opts.library ?? GUIDES;
  const question = rawQuestion.trim();
  const matches = rank(searchGuides(question, library, 8), actor);
  const arabic = isMostlyArabic(question);

  const base: GuideAnswer = {
    mode: "none",
    question,
    summary: null,
    steps: [],
    primary: null,
    related: [],
    notices: [],
    provider: null,
    model: null,
    aiRunId: null,
    latencyMs: 0,
  };

  const fromGuide = (notices: string[] = []): GuideAnswer => {
    const top = matches[0];
    if (!top || top.score < CONFIDENT_SCORE) {
      return {
        ...base,
        notices,
        related: matches.slice(0, 4).map((m) => toCard(m.article, actor)),
        latencyMs: Date.now() - started,
      };
    }
    const primary = toCard(top.article, actor);
    return {
      ...base,
      mode: "guide",
      steps: top.article.steps,
      primary,
      related: matches.slice(1, 4).map((m) => toCard(m.article, actor)),
      notices: primary.allowed ? notices : [...notices, notAllowed(primary)],
      latencyMs: Date.now() - started,
    };
  };

  const provider = chatProvider(undefined, opts.tenantAi);
  const context = matches.slice(0, MAX_CONTEXT_GUIDES);
  if (provider.name === "echo" || !context.length) return fromGuide();

  const prompt = scrubNumbers(question);
  const contextText = context.map((m) => guideBlock(m.article, canDo(m.article, actor))).join("\n\n");
  const roleLine = `The person asking is: ${actor.role.replaceAll("_", " ").toLowerCase()}${actor.isClinician ? " (marked as a clinician)" : ""}.`;

  let content: string;
  let model: string;
  try {
    const result = await provider.chat(
      [
        { role: "system", content: `${SYSTEM}\n\n${roleLine}\n\n# Guides\n\n${contextText}` },
        { role: "user", content: prompt },
      ],
      { temperature: 0.1, maxTokens: 900, jsonMode: true },
    );
    content = result.content;
    model = result.model;
  } catch (err) {
    console.error("[guide] the AI provider did not answer", err);
    const answer = fromGuide([arabic ? "لم يرد الذكاء الاصطناعي، وهذا أقرب دليل." : "The AI did not answer, so this is the closest guide as written."]);
    answer.aiRunId = await record(actor, prompt, context, null, provider.name, provider.chatModel(), Date.now() - started, String(err));
    return answer;
  }

  const parsed = parseAnswer(content);
  const used = (parsed?.guides ?? []).map((id) => context.find((m) => m.article.id === id)?.article).filter((a): a is GuideArticle => !!a);

  // Shown only when it is grounded: steps, and at least one guide we sent named.
  if (!parsed || !parsed.covered || !parsed.steps.length || !used.length) {
    const answer = fromGuide(
      parsed && !parsed.covered
        ? [arabic ? "الأدلة لا تغطي هذا السؤال. هذه أقرب الأدلة." : "The guides don't cover this exactly. These are the closest ones."]
        : [],
    );
    if (parsed && !parsed.covered) answer.mode = answer.primary ? "guide" : "none";
    answer.provider = provider.name;
    answer.model = model;
    answer.aiRunId = await record(actor, prompt, context, content, provider.name, model, Date.now() - started, null);
    return answer;
  }

  const primaryArticle = used[0]!;
  const primary = toCard(primaryArticle, actor);
  const relatedIds = new Set([primaryArticle.id]);
  const related = [...used.slice(1), ...context.map((m) => m.article)]
    .filter((a) => (relatedIds.has(a.id) ? false : (relatedIds.add(a.id), true)))
    .slice(0, 3)
    .map((a) => toCard(a, actor));

  const latencyMs = Date.now() - started;
  return {
    ...base,
    mode: "ai",
    summary: parsed.summary?.trim() || null,
    steps: parsed.steps.map((text) => ({ text: text.replace(/^\s*\d+[.)]\s*/, "").trim() })),
    primary,
    related,
    notices: primary.allowed ? [] : [notAllowed(primary)],
    provider: provider.name,
    model,
    aiRunId: await record(actor, prompt, context, content, provider.name, model, latencyMs, null),
    latencyMs,
  };
}

function notAllowed(card: GuideCard): string {
  return `Your role can't do this. ${card.who ?? "Ask the clinic owner"}.`;
}

/** The model's JSON, tolerating a code fence around it. Null when it is not the shape asked for. */
export function parseAnswer(content: string): z.infer<typeof AiAnswer> | null {
  const text = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = AiAnswer.safeParse(JSON.parse(text.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function record(
  actor: GuideActor,
  prompt: string,
  context: GuideMatch[],
  output: string | null,
  provider: string,
  model: string,
  latencyMs: number,
  error: string | null,
): Promise<string | null> {
  const run = await db.aiRun
    .create({
      data: {
        tenantId: actor.tenantId,
        authorId: actor.userId,
        kind: "guide",
        provider,
        model,
        rawPrompt: prompt,
        retrievedContext: context.map((m) => ({ id: m.article.id, score: Math.round(m.score * 100) / 100 })),
        generatedOutput: output,
        status: error ? "FAILED" : "SUCCEEDED",
        error: error?.slice(0, 500) ?? null,
        latencyMs,
      },
      select: { id: true },
    })
    .catch((err: unknown) => {
      console.error("[guide] failed to record the AI run", err);
      return null;
    });
  return run?.id ?? null;
}

/** Questions to suggest to this person: tasks their role does, a few per area. */
export function suggestedQuestions(actor: Pick<GuideActor, "role" | "isClinician">, library: readonly GuideArticle[] = GUIDES, count = 6): string[] {
  const mine = library.filter((a) => canDo(a, actor) && a.asks.length);
  const byArea = new Map<string, GuideArticle[]>();
  for (const a of mine) byArea.set(a.area, [...(byArea.get(a.area) ?? []), a]);
  const out: string[] = [];
  // Round-robin across areas so the suggestions are not all billing.
  for (let i = 0; out.length < count && i < 10; i++) {
    for (const list of byArea.values()) {
      const a = list[i];
      if (a && out.length < count) out.push(a.asks[0]!);
    }
  }
  return out;
}

export { guideById };
