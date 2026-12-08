"use client";

import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { BookOpenCheck, ExternalLink, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/field";
import { Checkbox, Textarea } from "@/components/ui/input";
import { Badge, EmptyState, type Tone } from "@/components/ui/primitives";
import { Skeleton } from "@/components/ui/skeleton";
import { AnswerRating } from "@/components/clinicmind/answer-rating";
import { DictationField } from "@/components/clinicmind/dictate-field";
import { deidentify } from "@/lib/ai/deidentify";
import { apiFetch, ApiError, fieldErrors } from "@/lib/http";
import { cn } from "@/lib/utils";
import type { EvidenceLevel, ResearchAnswer, ResearchSource } from "@/modules/evidence/research";

const QUESTION_MAX = 600;

/** The kind of evidence, in words, with a tone: the strongest kinds in success, a trial in accent, a case report as a warning. */
const LEVEL_TONE: Record<EvidenceLevel, Tone> = {
  Guideline: "success",
  "Systematic review or meta-analysis": "success",
  "Randomised trial": "accent",
  "Cohort or case-control study": "default",
  "Case report or series": "warning",
  Review: "default",
  Other: "default",
};

export interface EvidenceResearchProps {
  /** The patient the question may be about: their record can go as context, and their name comes out of the question either way. */
  patient?: { id: string; fullName: string } | null;
  /** Inside a narrow side panel (about 420px): tighter spacing, fewer lines. */
  compact?: boolean;
}

/**
 * A clinical question answered from the published literature (PubMed,
 * OpenAlex) and the clinic's approved library, in the spirit of OpenEvidence:
 * the answer cites its sources as [n], each source row says what kind of
 * evidence it is, and nothing identifying a patient leaves the clinic. When
 * no AI provider is configured, or the model's answer was not grounded, the
 * sources are shown alone with a line saying why.
 */
export function EvidenceResearch({ patient = null, compact = false }: EvidenceResearchProps) {
  const id = useId();
  const [question, setQuestion] = useState("");
  const [useRecord, setUseRecord] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ asked: string; answer: ResearchAnswer } | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);

  const trimmed = question.trim();
  const canAsk = trimmed.length >= 2 && !busy;
  const withRecord = Boolean(patient && useRecord);

  async function ask(e?: FormEvent) {
    e?.preventDefault();
    if (!canAsk) return;
    setBusy(true);
    setError(null);
    // With the record as context the server takes the patient's name and numbers out of the
    // question; without it, the browser does, so the name leaves the clinic in neither case.
    const text = withRecord || !patient ? trimmed : deidentify(trimmed, { fullName: patient.fullName });
    try {
      const answer = await apiFetch<ResearchAnswer>("/api/evidence/research", {
        method: "POST",
        body: { question: text, ...(withRecord && patient ? { patientId: patient.id } : {}) },
      });
      setResult({ asked: trimmed, answer });
      requestAnimationFrame(() => answerRef.current?.focus({ preventScroll: false }));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void ask();
    }
  }

  return (
    <section aria-labelledby={`${id}-title`} className={cn("space-y-3", !compact && "sm:space-y-4")} data-testid="evidence-research">
      <div className="space-y-1">
        <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-medium">
          <BookOpenCheck className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          Ask the literature
        </h3>
        <p className="text-xs text-muted-foreground">
          An answer written from the clinic&apos;s approved library and published studies (PubMed, OpenAlex), each claim cited and each source tagged with its kind of evidence.
        </p>
      </div>

      <form onSubmit={(e) => void ask(e)} className="space-y-2">
        <label htmlFor={`${id}-question`} className="data-label block">
          Clinical question
        </label>
        <DictationField onDictated={setQuestion} patientId={patient?.id ?? null} disabled={busy}>
          <Textarea
            id={`${id}-question`}
            rows={compact ? 2 : 3}
            dir="auto"
            maxLength={QUESTION_MAX}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Does low-dose isotretinoin lead to more relapse of acne than the conventional dose?"
            disabled={busy}
            className={cn(compact && "min-h-[4.5rem]")}
          />
        </DictationField>
        {patient ? (
          <label className="flex items-start gap-2 text-xs">
            <Checkbox checked={useRecord} onChange={(e) => setUseRecord(e.target.checked)} disabled={busy} className="mt-0.5 shrink-0" data-testid="evidence-research-use-record" />
            <span className="min-w-0">
              <span className="font-medium text-foreground">Use this patient&apos;s record as context</span>
              <span className="block text-muted-foreground">
                Only de-identified facts leave the clinic: age, sex, weight, pregnancy, allergies, medicines and conditions. Never the name, phone, ID or date of birth; a name or number typed in the question is taken out.
              </span>
            </span>
          </label>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">The answer comes in English; a question in Arabic is fine.</span>
          <Button type="submit" size="sm" disabled={!canAsk} data-testid="evidence-research-ask">
            {busy ? <Loader2 className="animate-spin" /> : <Search />}
            {busy ? "Reading the literature…" : "Ask"}
          </Button>
        </div>
      </form>

      {busy ? <Reading /> : null}
      {error ? <Alert>{error}</Alert> : null}
      <div ref={answerRef} tabIndex={-1} className="focus:outline-none" aria-live="polite">
        {result && !busy ? <ResearchResult key={result.answer.runId ?? result.asked} asked={result.asked} answer={result.answer} compact={compact} /> : null}
      </div>
    </section>
  );
}

/** What went wrong, and what to do: never a bare status code. */
function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 422) return fieldErrors(err).question ?? `Ask a question of 2 to ${QUESTION_MAX} characters.`;
    if (err.status === 429) return "Too many questions in a minute. Wait a moment and ask again.";
    if (err.status === 403) return "Only clinicians ask clinical questions: a doctor, or the owner with the clinician mark.";
    if (err.status === 401) return "Your session has expired. Sign in again.";
    if (err.status === 404) return "The patient's record was not found. Untick the record and ask again, or open the patient afresh.";
    if (err.status >= 500) return "The question could not be answered right now. Try again in a moment.";
    return err.message;
  }
  return "The question could not be sent. Check the connection and try again.";
}

function Reading() {
  return (
    <div role="status" className="space-y-3 border-t border-border pt-3" data-testid="evidence-research-loading">
      <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Reading the literature…
      </p>
      <div className="space-y-2" aria-hidden="true">
        <Skeleton className="h-3 w-11/12" />
        <Skeleton className="h-3 w-4/5" />
        <Skeleton className="h-3 w-2/3" />
      </div>
    </div>
  );
}

function ResearchResult({ asked, answer, compact }: { asked: string; answer: ResearchAnswer; compact: boolean }) {
  const id = useId();
  const anchor = (n: number) => `${id}-source-${n}`;
  return (
    <div className="space-y-3 border-t border-border pt-3" data-testid="evidence-research-answer">
      {answer.sentQuestion !== asked ? (
        <p className="text-xs text-muted-foreground" dir="auto">
          Asked as: “{answer.sentQuestion}” (the patient&apos;s name and numbers taken out).
        </p>
      ) : null}
      {answer.context.length ? <p className="text-xs text-muted-foreground">Sent with the question: {answer.context.join(" · ")}.</p> : null}

      {answer.mode === "none" ? (
        <EmptyState
          inCard
          title="Nothing was found"
          hint="Neither the clinic's library nor PubMed or OpenAlex returned a source for this question. Try fewer, more specific words: the drug, the condition, the outcome."
        />
      ) : (
        <>
          {answer.mode === "answer" && answer.answer ? <AnswerText text={answer.answer} anchor={anchor} /> : null}
          {answer.notice ? (
            <Alert tone="info" data-testid="evidence-research-notice">
              {answer.notice}
            </Alert>
          ) : null}
          <div>
            <p className="data-label mb-1">Sources</p>
            <ol className="divide-y divide-border" aria-label="Sources">
              {answer.sources.map((s) => (
                <SourceRow key={s.n} s={s} id={anchor(s.n)} compact={compact} />
              ))}
            </ol>
          </div>
          <p className="text-xs text-muted-foreground">
            {answer.mode === "answer"
              ? "Written from the sources above by the clinic's AI; check the source before acting on it."
              : "Found in the clinic's library, PubMed and OpenAlex; read the source before acting on it."}
          </p>
          <AnswerRating runId={answer.runId} />
        </>
      )}
    </div>
  );
}

type Block = { kind: "heading"; text: string } | { kind: "list"; items: string[] } | { kind: "paragraph"; text: string };

const KNOWN_HEADING = /^(summary|what the evidence says|strength of (the )?evidence|practical points|key points|bottom line)$/i;

/** A heading line as the model may write it: "## Summary", "**Summary**", "Summary:" or just "Summary". */
function headingOf(line: string): string | null {
  const md = /^#{1,4}\s+(.+?)\s*#*$/.exec(line);
  if (md) return md[1]!.replace(/\*\*/g, "").replace(/:$/, "").trim();
  const bold = /^\*\*(.{2,60}?)\*\*:?$/.exec(line);
  if (bold) return bold[1]!.replace(/:$/, "").trim();
  const bare = line.replace(/:$/, "").trim();
  return bare.length <= 60 && KNOWN_HEADING.test(bare) ? bare : null;
}

/** The answer's lines as headings, bullet lists and paragraphs. */
export function answerBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
    paragraph = [];
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const heading = headingOf(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", text: heading });
      continue;
    }
    // "**Summary:** the answer…" — a heading and its first line together.
    const inline = /^\*\*([^*]{2,60}?):?\*\*:?\s+(.+)$/.exec(line);
    if (inline && KNOWN_HEADING.test(inline[1]!.trim())) {
      flush();
      blocks.push({ kind: "heading", text: inline[1]!.trim() });
      paragraph.push(inline[2]!);
      continue;
    }
    const item = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
    if (item) {
      flush();
      const last = blocks[blocks.length - 1];
      if (last?.kind === "list") last.items.push(item[1]!);
      else blocks.push({ kind: "list", items: [item[1]!] });
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}

function AnswerText({ text, anchor }: { text: string; anchor: (n: number) => string }) {
  return (
    <div className="space-y-2 text-sm" data-testid="evidence-research-text">
      {answerBlocks(text).map((b, i) => {
        if (b.kind === "heading")
          return (
            <p key={i} className="data-label pt-1">
              {b.text}
            </p>
          );
        if (b.kind === "list")
          return (
            <ul key={i} className="list-disc space-y-1 ps-5">
              {b.items.map((item, j) => (
                <li key={j}>
                  <Inline text={item} anchor={anchor} />
                </li>
              ))}
            </ul>
          );
        return (
          <p key={i}>
            <Inline text={b.text} anchor={anchor} />
          </p>
        );
      })}
    </div>
  );
}

/** Text with its [n] markers as superscript links to the source rows, and **bold** as bold. */
function Inline({ text, anchor }: { text: string; anchor: (n: number) => string }) {
  const parts = text.split(/(\[\d+\]|\*\*[^*]+\*\*)/g).filter(Boolean);
  return (
    <>
      {parts.map((part, i) => {
        const marker = /^\[(\d+)\]$/.exec(part);
        if (marker) {
          const n = Number(marker[1]);
          return (
            <a key={i} href={`#${anchor(n)}`} className="ms-0.5 align-super font-mono text-[0.7em] text-accent no-underline hover:underline" aria-label={`Source ${n}`}>
              [{n}]
            </a>
          );
        }
        if (part.startsWith("**") && part.endsWith("**")) return <strong key={i} className="font-medium">{part.slice(2, -2)}</strong>;
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

function SourceRow({ s, id, compact }: { s: ResearchSource; id: string; compact: boolean }) {
  const where = [s.journal, s.year].filter(Boolean).join(" · ");
  return (
    <li id={id} className="flex gap-2 scroll-mt-4 py-2.5 first:pt-0 last:pb-0" data-testid="evidence-research-source">
      <span className="shrink-0 pt-px font-mono text-xs tabular-nums text-accent">[{s.n}]</span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className={cn("break-words font-medium leading-snug", compact ? "text-xs" : "text-sm")} dir="auto">
          <a href={s.url} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:text-accent hover:underline">
            {s.title}
            <ExternalLink className="ms-1 inline h-3 w-3 align-[-1px] text-muted-foreground" aria-hidden="true" />
          </a>
        </p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge tone={LEVEL_TONE[s.level] ?? "default"}>{s.level}</Badge>
          {s.from === "library" ? <Badge tone="accent">Clinic library</Badge> : null}
          {where ? <span className="min-w-0 break-words text-xs text-muted-foreground">{where}</span> : null}
        </div>
        {s.snippet ? (
          <p className={cn("text-xs text-muted-foreground", compact ? "line-clamp-2" : "line-clamp-3")} dir="auto">
            {s.snippet}
          </p>
        ) : null}
      </div>
    </li>
  );
}
