"use client";

import { useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/primitives";
import { DictationField } from "@/components/clinicmind/dictate-field";
import { GuideFooter, GuideSteps, type GuideCardView, type GuideStepView } from "@/components/clinicmind/guide-steps";
import { apiFetch, ApiError } from "@/lib/http";

interface GuideAnswer {
  mode: "ai" | "guide" | "none";
  question: string;
  summary: string | null;
  steps: GuideStepView[];
  primary: GuideCardView | null;
  related: GuideCardView[];
  notices: string[];
  provider: string | null;
  model: string | null;
}

/** A guide opened from "also see": shown as written, without asking again. */
function asAnswer(card: GuideCardView, question: string): GuideAnswer {
  return { mode: "guide", question, summary: null, steps: card.steps, primary: card, related: [], notices: card.allowed ? [] : [`Your role can't do this. ${card.who ?? "Ask the clinic owner"}.`], provider: null, model: null };
}

export function GuideAsk({ suggestions }: { suggestions: string[] }) {
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<GuideAnswer | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);

  async function ask(question: string) {
    const q = question.trim();
    if (q.length < 2 || loading) return;
    setInput(q);
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<GuideAnswer>("/api/guide", { method: "POST", body: { question: q } });
      setAnswer(res);
      requestAnimationFrame(() => answerRef.current?.focus({ preventScroll: false }));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? "Too many questions in a minute. Wait a moment and ask again." : "The question could not be answered. Try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(input);
        }}
        className="space-y-3"
      >
        <div className="flex items-center gap-2">
          <DictationField multiline={false} onDictated={setInput} disabled={loading} className="min-w-0 flex-1">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={500}
              dir="auto"
              placeholder="How do I book an appointment?"
              aria-label="Your question"
              className="h-11 w-full rounded-lg border border-input bg-background px-4 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </DictationField>
          <Button type="submit" size="lg" disabled={loading || input.trim().length < 2}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
            Ask
          </Button>
        </div>
        {suggestions.length ? (
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                dir="auto"
                onClick={() => void ask(s)}
                disabled={loading}
                className="max-w-full truncate rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:border-accent hover:text-accent disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">Ask about using ClinicMind, in English or Arabic. Leave patient details out of the question.</p>
      </form>

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      <div ref={answerRef} tabIndex={-1} aria-live="polite" className="focus:outline-none">
        {answer ? <AnswerView answer={answer} onOpen={(card) => setAnswer(asAnswer(card, answer.question))} /> : null}
      </div>
    </div>
  );
}

function AnswerView({ answer, onOpen }: { answer: GuideAnswer; onOpen: (card: GuideCardView) => void }) {
  if (answer.mode === "none" || !answer.primary) {
    return (
      <Card className="space-y-3">
        <p className="text-sm font-medium">No guide covers that yet</p>
        {answer.notices.map((n) => (
          <p key={n} dir="auto" className="text-sm text-muted-foreground">
            {n}
          </p>
        ))}
        <p className="text-sm text-muted-foreground">Try the name of the screen or the task in a few words, like “cash drawer” or “invite staff”, or browse the guides below.</p>
        <Related cards={answer.related} onOpen={onOpen} label="Closest guides" />
      </Card>
    );
  }

  const card = answer.primary;
  return (
    <Card className="space-y-4">
      <div className="space-y-1">
        <p className="data-label">{answer.mode === "ai" ? "Answer" : card.area}</p>
        <h3 className="text-base font-medium" dir="auto">
          {answer.mode === "ai" && answer.summary ? answer.summary : card.title}
        </h3>
      </div>
      {answer.notices.map((n) => (
        <p key={n} dir="auto" className="rounded-md border border-border px-3 py-2 text-sm text-muted-foreground">
          {n}
        </p>
      ))}
      <GuideSteps steps={answer.steps} />
      <GuideFooter card={card} />
      <p className="text-xs text-muted-foreground">
        {answer.mode === "ai" ? `Written by AI from the guide “${card.title}”. Check the screen if a label differs.` : `From the guide “${card.title}”.`}
      </p>
      <Related cards={answer.related} onOpen={onOpen} label="Also see" />
    </Card>
  );
}

function Related({ cards, onOpen, label }: { cards: GuideCardView[]; onOpen: (card: GuideCardView) => void; label: string }) {
  if (!cards.length) return null;
  return (
    <div className="border-t border-border pt-3">
      <p className="data-label mb-1.5">{label}</p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {cards.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onOpen(c)} className="text-sm text-accent underline-offset-2 hover:underline">
              {c.title}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
