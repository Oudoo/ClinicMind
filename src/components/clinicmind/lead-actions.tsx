"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarPlus, Check, Pencil, RotateCcw, Sparkles, UserCheck, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Alert, Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { Textarea } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/http";
import { cn } from "@/lib/utils";
import { PIPELINE_STAGES, STAGE_LABELS, canMoveStage, stageIndex, type LeadSourceKey, type LeadStageKey, type ObjectionTagKey } from "@/modules/crm/shared";
import { LeadBookDialog } from "./lead-book-dialog";
import { LeadConvertDialog } from "./lead-convert-dialog";
import { LostDialog, ReopenDialog } from "./lead-lost-dialog";
import { LeadFormDialog, type LeadFormOptions, type LeadFormValues } from "./lead-new-dialog";
import { crmErrorMessage, type StaffOption } from "./lead-shared";

export interface LeadActionTarget {
  id: string;
  fullName: string;
  phone: string | null;
  stage: LeadStageKey;
  source: LeadSourceKey;
  patientId: string | null;
  objections: ObjectionTagKey[];
}

/** The buttons under a lead's name: edit, book, convert (or open the patient), lose or reopen. */
export function LeadHeaderActions({
  lead,
  form,
  options,
  doctors,
  timezone,
  defaultReason,
  canWrite,
  canBook,
}: {
  lead: LeadActionTarget;
  form: LeadFormValues;
  options: LeadFormOptions;
  doctors: StaffOption[];
  timezone: string;
  defaultReason: string;
  canWrite: boolean;
  canBook: boolean;
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<null | "edit" | "book" | "convert" | "lost" | "reopen" | "enquiry">(null);
  const close = (open: boolean) => !open && setDialog(null);
  const done = () => {
    setDialog(null);
    router.refresh();
  };
  const lost = lead.stage === "LOST";

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canWrite ? (
        <Button variant="outline" size="sm" onClick={() => setDialog("edit")}>
          <Pencil className="h-4 w-4" />
          Edit
        </Button>
      ) : null}
      {canBook && !lost ? (
        <Button size="sm" onClick={() => setDialog("book")}>
          <CalendarPlus className="h-4 w-4" />
          Book consultation
        </Button>
      ) : null}
      {lead.patientId ? (
        <Button asChild variant="outline" size="sm">
          <Link href={`/dashboard/patients/${lead.patientId}`}>
            <UserCheck className="h-4 w-4" />
            Patient record
          </Link>
        </Button>
      ) : canWrite ? (
        <Button variant="outline" size="sm" onClick={() => setDialog("convert")}>
          <UserCheck className="h-4 w-4" />
          Convert to patient
        </Button>
      ) : null}
      {canWrite && !lost && lead.stage !== "WON" ? (
        <Button variant="ghost" size="sm" className="text-danger hover:bg-danger/5" onClick={() => setDialog("lost")}>
          <XCircle className="h-4 w-4" />
          Mark lost
        </Button>
      ) : null}
      {canWrite && lost ? (
        <Button variant="outline" size="sm" onClick={() => setDialog("reopen")}>
          <RotateCcw className="h-4 w-4" />
          Reopen
        </Button>
      ) : null}
      {/* A lead is one service's story: the same person asking about another service starts a new lead. */}
      {canWrite && (lost || lead.stage === "WON") ? (
        <Button variant="outline" size="sm" onClick={() => setDialog("enquiry")}>
          <Sparkles className="h-4 w-4" />
          New enquiry for another service
        </Button>
      ) : null}

      {dialog === "edit" ? <LeadFormDialog mode="edit" leadId={lead.id} initial={form} options={options} onOpenChange={close} onDone={done} /> : null}
      {dialog === "book" ? <LeadBookDialog lead={lead} doctors={doctors} timezone={timezone} defaultReason={defaultReason} onOpenChange={close} onDone={done} /> : null}
      {dialog === "convert" ? <LeadConvertDialog lead={lead} onOpenChange={close} onDone={done} /> : null}
      {dialog === "lost" ? <LostDialog lead={lead} onOpenChange={close} onDone={done} /> : null}
      {dialog === "reopen" ? <ReopenDialog lead={lead} onOpenChange={close} onDone={done} /> : null}
      {dialog === "enquiry" ? <NewEnquiryDialog lead={lead} treatments={options.treatments} onOpenChange={close} /> : null}
    </div>
  );
}

/**
 * The pipeline as steps: done ones ticked, the current one highlighted, and
 * every step the rules allow (forward any distance, one back) is a button.
 */
export function LeadStageStepper({ lead, lostAtStage, canWrite }: { lead: { id: string; fullName: string; stage: LeadStageKey }; lostAtStage: LeadStageKey | null; canWrite: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState<LeadStageKey | null>(null);
  const reached = lead.stage === "LOST" ? (lostAtStage ?? "NEW") : lead.stage;

  async function move(stage: LeadStageKey) {
    setBusy(stage);
    try {
      await apiFetch(`/api/leads/${lead.id}/stage`, { method: "POST", body: { stage } });
      toast({ title: `${lead.fullName} → ${STAGE_LABELS[stage]}`, tone: "success" });
      router.refresh();
    } catch (err) {
      toast({ title: "Could not move the lead", description: crmErrorMessage(err), tone: "danger" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 xl:grid-cols-7" aria-label="Pipeline stages">
      {PIPELINE_STAGES.map((stage, i) => {
        const index = stageIndex(stage);
        const state = index < stageIndex(reached) ? "done" : stage === reached ? "current" : "todo";
        const allowed = canWrite && lead.stage !== "LOST" && canMoveStage(lead.stage, stage).ok;
        const body = (
          <>
            <span
              className={cn(
                "tabular-nums flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs",
                state === "done" && "bg-success/15 text-success",
                state === "current" && (lead.stage === "LOST" ? "bg-danger text-white" : "bg-accent text-accent-foreground"),
                state === "todo" && "bg-muted text-muted-foreground",
              )}
              aria-hidden="true"
            >
              {state === "done" ? <Check className="h-3 w-3" /> : i + 1}
            </span>
            <span className="min-w-0 truncate">{STAGE_LABELS[stage]}</span>
          </>
        );
        const cls = cn(
          "flex h-9 w-full items-center gap-2 rounded-md border px-2 text-left text-xs font-medium",
          state === "current" ? (lead.stage === "LOST" ? "border-danger/40 bg-danger/5" : "border-accent bg-accent-muted text-accent") : "border-border",
          state === "todo" && "text-muted-foreground",
        );
        return (
          <li key={stage} aria-current={state === "current" ? "step" : undefined}>
            {allowed ? (
              <button type="button" className={cn(cls, "transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50")} onClick={() => void move(stage)} disabled={busy !== null} aria-label={`Move to ${STAGE_LABELS[stage]}`} title={`Move to ${STAGE_LABELS[stage]}`}>
                {body}
                {busy === stage ? <span className="sr-only">Moving…</span> : null}
              </button>
            ) : (
              <div className={cls} title={state === "current" && lead.stage === "LOST" ? `Lost at ${STAGE_LABELS[stage]}` : undefined}>
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The same person, a new enquiry for another service. The lead it starts from stays as it ended
 * (won or lost); a fresh lead opens at NEW for the chosen service, with the same contact details.
 */
function NewEnquiryDialog({
  lead,
  treatments,
  onOpenChange,
}: {
  lead: LeadActionTarget;
  treatments: LeadFormOptions["treatments"];
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [interest, setInterest] = useState(treatments[0]?.key ?? "");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !interest) return;
    setBusy(true);
    setError(null);
    try {
      const { lead: created } = await apiFetch<{ lead: { id: string } }>(`/api/leads/${lead.id}/new-enquiry`, { method: "POST", body: { interest, notes: notes.trim() || undefined } });
      toast({ title: `New enquiry opened for ${lead.fullName}`, description: "This lead stays as it ended; the new one starts at New.", tone: "success" });
      onOpenChange(false);
      router.push(`/dashboard/leads/${created.id}`);
    } catch (err) {
      setError(crmErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent title="New enquiry for another service" description={`${lead.fullName} is asking about something else. A new lead starts at "New" for it; this one stays as it is.`}>
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <Field label="Service" htmlFor={`${id}-service`}>
            <Select id={`${id}-service`} value={interest} onChange={(e) => setInterest(e.target.value)} autoFocus>
              {treatments.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Note" htmlFor={`${id}-notes`} hint="Optional: what they asked for">
            <Textarea id={`${id}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} className="min-h-[4.5rem]" />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={busy || !interest}>
              {busy ? "Opening…" : "Open the new enquiry"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
