"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Alert, Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/input";
import { apiFetch } from "@/lib/http";
import { formatDateTimeInTz } from "@/lib/time";
import { cn } from "@/lib/utils";
import { statusOptions } from "@/modules/appointments/rules";
import { STATUS_FILL } from "@/modules/appointments/status-colors";
import { MAX_REASON_LENGTH, STATUS_LABEL, type AppointmentStatus } from "@/modules/appointments/transitions";
import { describeApiError } from "./appointment-shared";

/** What the form needs to know about the booking: enough for the dashboard, the calendar and a patient's own list. */
export interface StatusTarget {
  id: string;
  status: AppointmentStatus;
  startsAt: string | Date;
  endsAt: string | Date;
  patientName: string;
  doctorName?: string | null;
}

/** Said beside a choice so the person knows what picking it means. */
const HINT: Partial<Record<AppointmentStatus, string>> = {
  SCHEDULED: "Booked, not confirmed by the patient yet",
  CONFIRMED: "The patient said they are coming",
  CHECKED_IN: "The patient is at the clinic, waiting",
  IN_PROGRESS: "The patient is with the doctor",
  COMPLETED: "The visit took place",
  NO_SHOW: "The patient did not come",
  CANCELLED: "The booking is called off, for good",
};

/**
 * "Change status": every status this booking may be given now, the usual next steps first and
 * then the corrections (a step back, or a visit closed the wrong way). A choice the clock does
 * not allow yet is shown with its reason rather than left out, so nobody wonders where it went.
 * Cancelling asks why; a no-show may say what happened. Saved through the same route as every
 * other status change, so it is checked, written to the patient's timeline and audited.
 */
export function AppointmentStatusDialog({
  appointment: a,
  timezone,
  now,
  onOpenChange,
  onDone,
}: {
  appointment: StatusTarget;
  timezone: string;
  now: Date;
  onOpenChange: (open: boolean) => void;
  onDone: (status: AppointmentStatus) => void;
}) {
  const reasonId = useId();
  // What the booking's own records refuse (a completed visit with work on it cannot become a
  // no-show) is asked of the server, so the choice is never offered and then refused on saving.
  const asksRecords = a.status === "COMPLETED";
  const [records, setRecords] = useState<Partial<Record<AppointmentStatus, string>> | null>(asksRecords ? null : {});
  useEffect(() => {
    if (!asksRecords) return;
    let live = true;
    apiFetch<{ blocked: Partial<Record<AppointmentStatus, string>> }>(`/api/appointments/${a.id}/transition`)
      .then((res) => live && setRecords(res.blocked ?? {}))
      // No answer: the choice stays open, and saving it still checks.
      .catch(() => live && setRecords({}));
    return () => {
      live = false;
    };
  }, [a.id, asksRecords]);
  const options = statusOptions(a, now, timezone).map((o) => {
    if (o.blocked || o.status !== "NO_SHOW" || !asksRecords) return o;
    return { ...o, blocked: records ? (records.NO_SHOW ?? null) : "Checking what is recorded on this visit…" };
  });
  const [choice, setChoice] = useState<AppointmentStatus | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asksReason = choice === "CANCELLED" || choice === "NO_SHOW";
  const reasonMissing = choice === "CANCELLED" && !reason.trim();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !choice) return;
    if (reasonMissing) {
      setError("Say why the appointment is cancelled.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/appointments/${a.id}/transition`, { method: "POST", body: { status: choice, ...(asksReason && reason.trim() ? { reason: reason.trim() } : {}) } });
      onDone(choice);
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent title={`Change status · ${a.patientName}`} description={`${formatDateTimeInTz(new Date(a.startsAt), timezone)}${a.doctorName ? ` · ${a.doctorName}` : ""}`}>
        <form onSubmit={submit} className="space-y-4" noValidate data-testid="status-dialog">
          {error ? <Alert>{error}</Alert> : null}
          <p className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Now</span>
            <span className={cn("inline-flex h-6 items-center rounded-md px-2 text-xs font-medium", STATUS_FILL[a.status])}>{STATUS_LABEL[a.status]}</span>
          </p>
          {options.length ? (
            <fieldset className="space-y-1.5">
              <legend className="data-label mb-1.5">Change to</legend>
              {options.map((o) => (
                <label
                  key={o.status}
                  className={cn(
                    "flex items-start gap-3 rounded-md border px-3 py-2.5 text-sm transition-colors",
                    o.blocked ? "cursor-not-allowed border-border bg-muted/50 text-muted-foreground" : "cursor-pointer border-border hover:bg-muted",
                    choice === o.status && "border-accent bg-accent-muted",
                  )}
                >
                  <input
                    type="radio"
                    name="status"
                    value={o.status}
                    checked={choice === o.status}
                    disabled={Boolean(o.blocked) || busy}
                    onChange={() => {
                      setChoice(o.status);
                      setError(null);
                    }}
                    className="mt-0.5 h-4 w-4 accent-[hsl(var(--accent))]"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {STATUS_LABEL[o.status]}
                      {o.correction ? <span className="rounded bg-muted px-1.5 py-px text-[0.6875rem] font-medium text-muted-foreground">Correction</span> : null}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{o.blocked ?? HINT[o.status]}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <p className="rounded-md border border-border bg-muted/50 px-3 py-2.5 text-sm text-muted-foreground">
              A {STATUS_LABEL[a.status].toLowerCase()} appointment is final. Book the patient again from the calendar.
            </p>
          )}
          {asksReason ? (
            <Field label={choice === "CANCELLED" ? "Why is it cancelled?" : "What happened"} htmlFor={reasonId} hint={`${choice === "CANCELLED" ? "Required" : "Optional"} · up to ${MAX_REASON_LENGTH} characters`}>
              <Textarea id={reasonId} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={MAX_REASON_LENGTH} />
            </Field>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                Close
              </Button>
            </DialogClose>
            {options.length ? (
              <Button type="submit" variant={choice === "CANCELLED" || choice === "NO_SHOW" ? "danger" : "success"} disabled={busy || !choice}>
                {busy ? "Saving…" : "Save status"}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
