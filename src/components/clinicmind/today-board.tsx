"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Pencil } from "lucide-react";
import { Input, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/http";
import { dateKeyInTz, formatTimeInTz } from "@/lib/time";
import { cn, formatNumber } from "@/lib/utils";
import type { AppointmentDTO } from "@/modules/appointments/dto";
import { RANGE_LABEL, RANGE_PRESETS, type RangePreset } from "@/modules/appointments/date-range";
import { clinicDayLabel, nextStep } from "@/modules/appointments/rules";
import { KIND_CHIP, STATUS_FILL, VISUAL_LABEL, VISUAL_STATUSES, statusWords, visitType, visualStatus, type VisualStatus } from "@/modules/appointments/status-colors";
import { STATUS_LABEL, transitionLabel, type AppointmentStatus } from "@/modules/appointments/transitions";
import { balanceWords } from "@/modules/finance/ledger-copy";
import { describeApiError, staffLabel, type StaffOption } from "./appointment-shared";
import { STATUS_STYLE } from "./appointment-status";
import { NoShowDialog } from "./appointment-no-show-dialog";
import { AppointmentStatusDialog } from "./appointment-status-dialog";

/** The days the board covers, as the dashboard page resolved them from the address. */
export interface BoardRange {
  preset: RangePreset;
  fromKey: string;
  toKey: string;
  label: string;
  singleDay: boolean;
  /** The list stopped at the most the page reads at once. */
  capped: boolean;
}

interface BoardProps {
  appointments: AppointmentDTO[];
  timezone: string;
  now: string;
  canWrite: boolean;
  range: BoardRange;
  doctors: StaffOption[];
  doctorId: string;
}

/** The dashboard's list of appointments (today's unless other days are chosen); mounts its own toast provider. */
export function TodayBoard(props: BoardProps) {
  return (
    <ToastProvider>
      <Board {...props} />
    </ToastProvider>
  );
}

/**
 * One bar per appointment in the colour of its status: who, with whom, what for and when.
 * Above them, what to show: the days (today, another day, or any two dates), one doctor,
 * one stage of the visit. Days and doctor are in the address, so the choice survives a
 * reload and can be shared; the stage is picked on the page. The round button on a bar
 * takes the visit to its next step in one press (a booking nobody came to offers "Mark as no-show",
 * which asks first); the pencil opens every status it may be given.
 */
function Board({ appointments, timezone, now: renderedAt, canWrite, range, doctors, doctorId }: BoardProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [only, setOnly] = useState<VisualStatus | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [noShow, setNoShow] = useState<AppointmentDTO | null>(null);
  // "Custom dates" was picked and its two dates are not applied yet.
  const [customOpen, setCustomOpen] = useState(false);
  const showCustom = customOpen || range.preset === "custom";

  // The server's clock, kept moving, so a booking turns "delayed" without a reload.
  const [now, setNow] = useState(() => new Date(renderedAt));
  const offset = useRef(0);
  useEffect(() => {
    offset.current = new Date(renderedAt).getTime() - Date.now();
    const timer = window.setInterval(() => setNow(new Date(Date.now() + offset.current)), 30_000);
    return () => window.clearInterval(timer);
  }, [renderedAt]);

  /** The dashboard's address for a choice of days and doctor. */
  function go(next: { preset?: RangePreset; from?: string; to?: string; doctorId?: string }) {
    const preset = next.preset ?? range.preset;
    const doctor = next.doctorId ?? doctorId;
    const params = new URLSearchParams();
    if (preset === "custom") {
      params.set("range", "custom");
      params.set("from", next.from ?? range.fromKey);
      params.set("to", next.to ?? range.toKey);
    } else if (preset !== "today") {
      params.set("range", preset);
    }
    if (doctor) params.set("doctorId", doctor);
    const query = params.toString();
    router.push(query ? `/dashboard?${query}` : "/dashboard");
  }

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

  // Under more than one day, each day gets its heading.
  const groups: { key: string; label: string; rows: AppointmentDTO[] }[] = [];
  for (const a of shown) {
    const start = new Date(a.startsAt);
    const key = dateKeyInTz(start, timezone);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(a);
    else groups.push({ key, label: clinicDayLabel(start, timezone), rows: [a] });
  }
  const editing = editId ? (appointments.find((a) => a.id === editId) ?? null) : null;
  const filtered = range.preset !== "today" || Boolean(doctorId) || only !== null;

  return (
    <section aria-label="Appointments" className="overflow-hidden rounded-lg border border-border bg-card" data-testid="today-board">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border px-4 py-3">
        <h2 className="font-display text-base font-medium">
          Appointments <span className="ml-1 text-sm font-normal tabular-nums text-muted-foreground">{appointments.length}</span>
          <span className="ml-2 text-sm font-normal text-muted-foreground" data-testid="board-range">
            {range.label}
          </span>
        </h2>
        <Link href={`/dashboard/appointments?view=${range.singleDay ? "day" : "list"}&date=${range.fromKey}${range.singleDay ? "" : `&from=${range.fromKey}&to=${range.toKey}`}${doctorId ? `&doctorId=${doctorId}` : ""}`} className="text-sm font-medium text-accent hover:underline">
          Open the calendar
        </Link>
      </div>

      {/* What to show: which days, whose appointments, at which stage. */}
      <div className="grid grid-cols-1 gap-2 border-b border-border bg-muted/30 px-4 py-3 sm:grid-cols-3" data-testid="board-filters">
        <label className="flex flex-col gap-1">
          <span className="data-label">Date</span>
          <Select
            aria-label="Date"
            value={showCustom ? "custom" : range.preset}
            onChange={(e) => {
              const preset = e.target.value as RangePreset;
              if (preset === "custom") {
                setCustomOpen(true);
              } else {
                setCustomOpen(false);
                go({ preset });
              }
            }}
            className="h-9 w-full bg-card"
          >
            {RANGE_PRESETS.map((p) => (
              <option key={p} value={p}>
                {RANGE_LABEL[p]}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="data-label">Doctor</span>
          <Select aria-label="Doctor" value={doctorId} onChange={(e) => go({ doctorId: e.target.value })} className="h-9 w-full bg-card">
            <option value="">All doctors</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {staffLabel(d)}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="data-label">Progress</span>
          <Select aria-label="Progress" value={only ?? ""} onChange={(e) => setOnly((e.target.value || null) as VisualStatus | null)} className="h-9 w-full bg-card">
            <option value="">All stages</option>
            {VISUAL_STATUSES.map((st) => (
              <option key={st} value={st}>
                {VISUAL_LABEL[st]} ({counts.get(st) ?? 0})
              </option>
            ))}
          </Select>
        </label>
        {/* Keyed by the dates shown, so the fields follow the address (the back button included). */}
        {showCustom ? <CustomDates key={`${range.fromKey}:${range.toKey}`} from={range.fromKey} to={range.toKey} onApply={(from, to) => go({ preset: "custom", from, to })} /> : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 px-4 pt-3" role="group" aria-label="Show one status">
        {VISUAL_STATUSES.filter((st) => counts.get(st) || st === only).map((st) => (
          <button
            key={st}
            type="button"
            aria-pressed={only === st}
            onClick={() => setOnly(only === st ? null : st)}
            className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-opacity", STATUS_FILL[st], only && only !== st && "opacity-40")}
          >
            {VISUAL_LABEL[st]}
            <span className="tabular-nums">{counts.get(st) ?? 0}</span>
          </button>
        ))}
        {filtered ? (
          <button
            type="button"
            onClick={() => {
              setOnly(null);
              setCustomOpen(false);
              if (range.preset !== "today" || doctorId) router.push("/dashboard");
            }}
            className="inline-flex h-7 items-center rounded-md px-2 text-xs font-medium text-accent hover:bg-muted"
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {range.capped ? (
        <p className="border-b border-border bg-st-delayed/10 px-4 py-2 text-xs" role="status" data-testid="board-capped">
          Showing the first {appointments.length} appointments of these dates. Choose fewer days or one doctor to see the rest.
        </p>
      ) : null}

      {shown.length ? (
        <div className="space-y-3 p-4">
          {groups.map((g) => (
            <div key={g.key} className="space-y-1.5">
              {range.singleDay ? null : (
                <h3 className="data-label flex items-baseline gap-2 pt-1">
                  {g.label}
                  <span className="font-normal tabular-nums text-muted-foreground">{g.rows.length}</span>
                </h3>
              )}
              <ul className="space-y-1.5">
                {g.rows.map((a) => {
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
                        <span className="hidden h-8 w-8 shrink-0 sm:block" aria-hidden="true" />
                      )}
                      {/* On a phone the name takes the row and the type, time and status sit under it; side by side from a tablet up. */}
                      <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                      <div className="min-w-0 sm:flex-1">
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
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:shrink sm:flex-col sm:flex-nowrap sm:items-end sm:gap-1">
                        <span className={cn("max-w-full truncate rounded px-1.5 py-px text-xs font-medium sm:max-w-[15rem]", KIND_CHIP[a.kind])} dir="auto">
                          {visitType(a)}
                        </span>
                        <span className="whitespace-nowrap text-sm font-medium tabular-nums">
                          {formatTimeInTz(new Date(a.startsAt), timezone)} – {formatTimeInTz(new Date(a.endsAt), timezone)}
                          <span className="ml-1.5 rounded bg-black/25 px-1.5 py-px text-xs font-medium">{statusWords(a, now)}</span>
                        </span>
                      </div>
                      </div>
                      {canWrite ? (
                        <button
                          type="button"
                          onClick={() => setEditId(a.id)}
                          aria-label={`Edit status: ${a.patient.fullName}`}
                          title="Edit status"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-black/20 transition-colors hover:bg-black/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="board-empty">
          {appointments.length ? "No appointment at this stage." : range.preset === "today" && !doctorId ? "Nothing booked today." : "No appointment matches these filters."}
        </p>
      )}

      {editing ? (
        <AppointmentStatusDialog
          key={editing.id}
          appointment={{ id: editing.id, status: editing.status, startsAt: editing.startsAt, endsAt: editing.endsAt, patientName: editing.patient.fullName, doctorName: editing.doctor?.fullName ?? null }}
          timezone={timezone}
          now={now}
          onOpenChange={(open) => {
            if (!open) setEditId(null);
          }}
          onDone={(status) => {
            setEditId(null);
            toast({ title: `${editing.patient.fullName} · ${STATUS_LABEL[status]}`, tone: "success" });
            router.refresh();
          }}
        />
      ) : null}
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

/** The two dates of a custom stretch: typed here, applied together. */
function CustomDates({ from, to, onApply }: { from: string; to: string; onApply: (from: string, to: string) => void }) {
  const [dates, setDates] = useState({ from, to });
  return (
    <form
      className="flex flex-wrap items-end gap-2 sm:col-span-3"
      data-testid="board-custom-dates"
      onSubmit={(e) => {
        e.preventDefault();
        if (dates.from && dates.to) onApply(dates.from, dates.to);
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="data-label">From</span>
        <Input type="date" aria-label="From" required value={dates.from} max={dates.to || undefined} onChange={(e) => setDates((d) => ({ ...d, from: e.target.value }))} className="h-9 w-40 bg-card" />
      </label>
      <label className="flex flex-col gap-1">
        <span className="data-label">To</span>
        <Input type="date" aria-label="To" required value={dates.to} min={dates.from || undefined} onChange={(e) => setDates((d) => ({ ...d, to: e.target.value }))} className="h-9 w-40 bg-card" />
      </label>
      <Button type="submit" variant="outline" disabled={!dates.from || !dates.to}>
        Show these dates
      </Button>
    </form>
  );
}
