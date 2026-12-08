import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** The shape both the API answer and the server page hand to these views. */
export interface GuideStepView {
  text: string;
  href?: string;
}

export interface GuideCardView {
  id: string;
  title: string;
  area: string;
  start: { href: string; label: string };
  steps: GuideStepView[];
  notes: string[];
  who: string | null;
  allowed: boolean;
}

/** Numbered steps; the number is set in mono like a step in a protocol. */
export function GuideSteps({ steps, className }: { steps: GuideStepView[]; className?: string }) {
  return (
    <ol className={cn("space-y-2.5", className)}>
      {steps.map((step, i) => (
        <li key={i} className="grid grid-cols-[1.75rem_1fr] items-baseline gap-2">
          <span className="font-mono text-xs tabular-nums text-muted-foreground">{String(i + 1).padStart(2, "0")}</span>
          <span dir="auto" className="text-sm leading-relaxed">
            {step.text}
            {step.href ? (
              <Link href={step.href} className="ml-1.5 whitespace-nowrap text-accent underline-offset-2 hover:underline">
                Open
              </Link>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Where to start, what to know and who can do it, under the steps. */
export function GuideFooter({ card }: { card: GuideCardView }) {
  return (
    <div className="space-y-3 border-t border-border pt-4">
      {card.notes.length ? (
        <div>
          <p className="data-label mb-1.5">Good to know</p>
          <ul className="space-y-1 text-sm text-muted-foreground">
            {card.notes.map((n, i) => (
              <li key={i} dir="auto">
                {n}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">{card.who ? card.who : "Everyone in the clinic"}</p>
        {card.allowed ? (
          <Link
            href={card.start.href}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-medium hover:bg-muted"
          >
            Go to {card.start.label}
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        ) : null}
      </div>
    </div>
  );
}
