"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { BookOpenCheck, MessageSquareText, Sparkles, X } from "lucide-react";
import { AssistantChat } from "@/components/clinicmind/assistant-chat";
import { EvidenceResearch } from "@/components/clinicmind/evidence-research";
import { cn } from "@/lib/utils";

type Pane = "chat" | "evidence";

/**
 * The clinic's AI at the bottom left of every screen, for clinicians: a round button that opens a
 * panel with two sections. "Chat" answers from the clinic's own records with citations; "Evidence"
 * answers a clinical question from the published literature and the clinic's approved library,
 * each source named and graded. The panel floats over the page and closes with Escape.
 */
export function AssistantDock({ chat, evidence }: { chat: boolean; evidence: boolean }) {
  const pathname = usePathname() ?? "";
  const [open, setOpen] = useState(false);
  const [pane, setPane] = useState<Pane>(chat ? "chat" : "evidence");

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // The full-page assistant has the same chat; the button would only cover it.
  if ((!chat && !evidence) || pathname.startsWith("/dashboard/assistant")) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="assistant-dock"
        aria-label={open ? "Close the assistant" : "Open the assistant"}
        title={open ? "Close the assistant" : "Ask the clinic's AI"}
        className={cn(
          "fixed bottom-4 left-4 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-accent text-accent-foreground shadow-lg transition-colors hover:bg-accent/90 print:hidden",
          open && "bg-foreground text-background hover:bg-foreground/90",
        )}
      >
        {open ? <X className="h-5 w-5" aria-hidden="true" /> : <Sparkles className="h-5 w-5" aria-hidden="true" />}
      </button>

      {open ? (
        <section
          id="assistant-dock"
          role="dialog"
          aria-label="Assistant"
          className="fixed bottom-20 left-4 z-40 flex h-[min(42rem,calc(100vh-6.5rem))] w-[min(27rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-lg border border-border bg-card shadow-xl print:hidden"
        >
          <header className="flex shrink-0 items-center gap-1 border-b border-border p-1.5">
            {chat ? <DockTab active={pane === "chat"} onClick={() => setPane("chat")} icon={MessageSquareText} label="Chat" hint="From the clinic's records" /> : null}
            {evidence ? <DockTab active={pane === "evidence"} onClick={() => setPane("evidence")} icon={BookOpenCheck} label="Evidence" hint="From the literature" /> : null}
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {pane === "chat" && chat ? (
              <AssistantChat embedded />
            ) : (
              <div className="p-4">
                <EvidenceResearch compact />
              </div>
            )}
          </div>
        </section>
      ) : null}
    </>
  );
}

function DockTab({ active, onClick, icon: Icon, label, hint }: { active: boolean; onClick: () => void; icon: typeof Sparkles; label: string; hint: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex flex-1 items-center gap-2 rounded-md px-3 py-2 text-left text-sm transition-colors",
        active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
      )}
    >
      <Icon className={cn("h-4 w-4 shrink-0", active ? "text-accent" : "")} aria-hidden="true" />
      <span className="min-w-0">
        <span className="block leading-tight">{label}</span>
        <span className="block text-xs font-normal text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}
