"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/http";
import { formatTimeInTz } from "@/lib/time";
import { cn, formatNumber } from "@/lib/utils";
import type { AppointmentDTO } from "@/modules/appointments/dto";
import { nextStep } from "@/modules/appointments/rules";
import { KIND_CHIP, STATUS_FILL, VISUAL_LABEL, VISUAL_STATUSES, visitType, visualStatus, type VisualStatus } from "@/modules/appointments/status-colors";
import { STATUS_LABEL, transitionLabel, type AppointmentStatus } from "@/modules/appointments/transitions";
import { balanceWords } from "@/modules/finance/ledger-copy";
import { describeApiError } from "./appointment-shared";
import { STATUS_STYLE } from "./appointment-status";
import { NoShowDialog } from "./appointment-no-show-dialog";

/** The dashboard's list of today's appointments; mounts its own toast provider. */
export function TodayBoard(props: { appointments: AppointmentDTO[]; timezone: string; now: string; canWrite: boolean }) {
  return (
    <ToastProvider>
      <Board {...props} />
    </ToastProvider>
  );
}

/**
 * Today, one bar per appointment in the colour of its status: who, with whom, what for and
 * when. The pills above name the colours and filter the list; the round button on a bar takes
 * the visit to its next step (confirm, check in, start, complete) in one press; a booking
 * nobody came to offers "Mark as no-show", which asks first.
 */
function Board({ appointments, timezone, now: renderedAt, canWrite }: { appointments: AppointmentDTO[]; timezone: string; now: string; canWrite: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [only, setOnly] = useState<VisualStatus | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [noShow, setNoShow] = useState<AppointmentDTO | null>(null);

  // The server's clock, kept moving, so a booking turns "delayed" without a reload.
  const [now, setNow] = useState(() => new Date(renderedAt));
  const offset = useRef(0);
  useEffect(() => {
    offset.current = new Date(renderedAt).getTime() - Date.now();
    const timer = window.setInterval(() => setNow(new Date(Date.now() + offset.current)), 30_000);
    return () => window.clearInterval(timer);
  }, [renderedAt]);

  async function advance(a: AppointmentDTO, status: AppointmentStatus) {
    if (pendingId) return;
    setPendingId(a.id);
    try {
      const res = await apiFetch<{ balance?: number }>(`/api/appointments/${a.id}/transition`, { method: "POST", body: { status } });
      toast({ title: `${a.patient.fullName} · ${STATUS_LABEL[status]}`, ...(res.balance ? { description: balanceWords(res.balance) } : {}), tone: "success" });
      router.refresh();
    } catch (err) {
      toast({ title: "Could not update the appointment", description: describeApiError(err), tone: "danger" });
    } finally {
      setPendingId(null);
    }
  }

  const counts = new Map<VisualStatus, number>();
  for (const a of appointments) {
    const v = visualStatus(a, now);
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const shown = only ? appointments.filter((a) => visualStatus(a, now) === only) : appointments;

  return (
    <section aria-label="Today's appointments" className="overflow-hidden rounded-lg border border-border bg-card" data-testid="today-board">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 className="font-display text-base font-medium">
          Appointments <span className="ml-1 text-sm font-normal tabular-nums text-muted-foreground">{appointments.length}</span>
        </h2>
        <Link href="/dashboard/appointments" className="text-sm font-medium text-accent hover:underline">
          Open the calendar
        </Link>
      </div>

      <div className="flex flex-wrap gap-1.5 px-4 pt-3" role="group" aria-label="Show one status">
        {VISUAL_STATUSES.filter((s) => counts.get(s) || s === only).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={only === s}
            onClick={() => setOnly(only === s ? null : s)}
            className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-opacity", STATUS_FILL[s], only && only !== s && "opacity-40")}
          >
            {VISUAL_LABEL[s]}
            <span className="tabular-nums">{counts.get(s) ?? 0}</span>
          </button>
        ))}
      </div>

      {shown.length ? (
        <ul className="space-y-1.5 p-4">
          {shown.map((a) => {
            const status = visualStatus(a, now);
            const step = canWrite ? nextStep(a, now, timezone) : null;
            // Each step keeps its own mark (a tick to confirm, a person to check in), never one icon for all.
            const StepIcon = step ? STATUS_STYLE[step].Icon : null;
            const pending = pendingId === a.id;
            return (
              <li key={a.id} className={cn("flex items-center gap-3 rounded-md px-3 py-2.5 shadow-sm", STATUS_FILL[status], pending && "opacity-70")}>
                {step ? (
                  <button
                    type="button"
                    // A no-show is never one press: the same dialog as everywhere else asks first.
                    onClick={() => (step === "NO_SHOW" ? setNoShow(a) : void advance(a, step))}
                    disabled={pending}
                    aria-label={`${transitionLabel(a.status, step)}: ${a.patient.fullName}`}
                    title={transitionLabel(a.status, step)}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-neutral-900 shadow-sm transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
                  >
                    {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : StepIcon ? <StepIcon className="h-4 w-4" aria-hidden="true" /> : null}
                  </button>
                ) : (
                  <span className="h-8 w-8 shrink-0" aria-hidden="true" />
                )}
                <div className="min-w-0 flex-1">
                  <Link href={`/dashboard/patients/${a.patientId}`} className="block truncate text-[0.9375rem] font-medium hover:underline">
                    {a.patient.fullName}
                  </Link>
                  <span className="mt-0.5 inline-block max-w-full truncate rounded bg-black/25 px-1.5 py-px align-middle text-xs font-medium">{a.doctor?.fullName ?? "No doctor"}</span>
                  {/* On the row's own colour a tinted badge would not read: the same dark chip as the doctor's. */}
                  {a.depositDue ? (
                    <span className="ml-1.5 mt-0.5 inline-block whitespace-nowrap rounded bg-black/25 px-1.5 py-px align-middle text-xs font-medium" data-testid="deposit-due">
                      Deposit due {formatNumber(a.depositDue)} EGP
                    </span>
                  ) : null}
                </div>
                <div className="flex min-w-0 shrink flex-col items-end gap-1">
                  <span className={cn("max-w-[15rem] truncate rounded px-1.5 py-px text-xs font-medium", KIND_CHIP[a.kind])} dir="auto">
                    {visitType(a)}
                  </span>
                  <span className="whitespace-nowrap text-sm font-medium tabular-nums">
                    {formatTimeInTz(new Date(a.startsAt), timezone)} – {formatTimeInTz(new Date(a.endsAt), timezone)}
                    <span className="sr-only">, {VISUAL_LABEL[status]}</span>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">{appointments.length ? "No appointment with this status today." : "Nothing booked today."}</p>
      )}
      {noShow ? (
        <NoShowDialog
          key={noShow.id}
          appointment={noShow}
          timezone={timezone}
          onOpenChange={(open) => {
            if (!open) setNoShow(null);
          }}
          onDone={(marked) => {
            setNoShow(null);
            toast({ title: `${marked.patient.fullName} · ${STATUS_LABEL.NO_SHOW}`, tone: "success" });
            router.refresh();
          }}
        />
      ) : null}
    </section>
  );
}
