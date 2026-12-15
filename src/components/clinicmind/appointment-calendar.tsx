"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarPlus, ChevronLeft, ChevronRight, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/primitives";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/http";
import { balanceWords } from "@/modules/finance/ledger-copy";
import { dateKeyInTz, formatDateInTz, formatTimeInTz, fromDateKey } from "@/lib/time";
import { cn, formatNumber } from "@/lib/utils";
import type { AppointmentDTO, WaitingEntryDTO } from "@/modules/appointments/dto";
import { availableTransitions, isClosedDay } from "@/modules/appointments/rules";
import { KIND_CHIP, STATUS_FILL, VISUAL_LABEL, VISUAL_STATUSES, statusWords, visitType, visualStatus, type VisualStatus } from "@/modules/appointments/status-colors";
import { isReschedulable, STATUS_LABEL, transitionLabel, type AppointmentStatus, type WorkingHours } from "@/modules/appointments/transitions";
import { AppointmentDayGrid, type GridColumn } from "./appointment-day-grid";
import { AppointmentStatusBadge } from "./appointment-status";
import { AppointmentStatusDialog } from "./appointment-status-dialog";
import { CancelAppointmentDialog } from "./appointment-cancel-dialog";
import { NewAppointmentDialog } from "./appointment-new-dialog";
import { NoShowDialog } from "./appointment-no-show-dialog";
import { AppointmentNotesDialog } from "./appointment-notes-dialog";
import { RescheduleAppointmentDialog } from "./appointment-reschedule-dialog";
import { AppointmentWaitingList } from "./appointment-waiting-list";
import { RecordPaymentDialog } from "./payment-record-dialog";
import { DepositDueBadge, describeApiError, describeConfirmation, NEXT_STATUS, staffLabel, type StaffOption } from "./appointment-shared";

export type CalendarView = "day" | "week" | "list" | "waiting";

const VIEW_LABEL: Record<CalendarView, string> = { day: "Day", week: "Week", list: "List", waiting: "Waiting list" };

export interface CalendarDay {
  /** `YYYY-MM-DD` on the clinic clock. */
  key: string;
  /** e.g. "Sat 17 Oct"; today reads "Today 17 Oct". */
  label: string;
}

export interface AppointmentCalendarProps {
  view: CalendarView;
  timezone: string;
  /** The server's clock when the page was rendered (ISO): "late" marks and the next step follow it. */
  now: string;
  /** The selected day (`YYYY-MM-DD`). */
  anchorKey: string;
  todayKey: string;
  /** Human label of the visible range. */
  rangeLabel: string;
  days: CalendarDay[];
  appointments: AppointmentDTO[];
  /** The waiting list view: everyone waiting from today on, whoever asked first at the top. */
  waiting?: WaitingEntryDTO[];
  /** How many are on the waiting list, said on its tab from every view. */
  waitingCount?: number;
  /** Clinicians (and nurses, for nurse-led procedures) the schedule can be filtered by. */
  doctors: StaffOption[];
  /** The clinic's opening hours (booking form default time and closed-day hint). */
  hours: WorkingHours;
  /** Current doctor filter ("" for all). */
  doctorId: string;
  nav: { prev: string; next: string; today: string; prevRange?: { from: string; to: string }; nextRange?: { from: string; to: string } };
  /** The list between two chosen dates (`YYYY-MM-DD`) rather than a whole month. */
  customRange?: { from: string; to: string } | null;
  canWrite: boolean;
  /** May take a payment for a visit (payments:write). */
  canPay?: boolean;
  /** May remove other people's dictated notes and back-enter or book outside the hours (users:manage). */
  canManage?: boolean;
  userId?: string | null;
}

/** The schedule page's client tree; mounts its own toast provider. */
export function AppointmentCalendar(props: AppointmentCalendarProps) {
  return (
    <ToastProvider>
      <Calendar {...props} />
    </ToastProvider>
  );
}

function Calendar({
  view,
  timezone,
  now: renderedAt,
  anchorKey,
  todayKey,
  rangeLabel,
  days,
  appointments,
  waiting = [],
  waitingCount = 0,
  doctors,
  hours,
  doctorId,
  nav,
  customRange = null,
  canWrite,
  canPay = false,
  canManage = false,
  userId = null,
}: AppointmentCalendarProps) {
  const router = useRouter();
  const { toast } = useToast();
  // A new booking, with the slot pressed on the grid when there was one.
  const [newSlot, setNewSlot] = useState<{ time?: string; doctorId?: string } | null>(null);
  const newOpen = newSlot !== null;
  const setNewOpen = (open: boolean) => setNewSlot(open ? {} : null);
  // The booking opened from a block, read from the live list so it follows every change.
  const [detailId, setDetailId] = useState<string | null>(null);
  // Statuses taken out of view from the legend.
  const [hidden, setHidden] = useState<ReadonlySet<VisualStatus>>(new Set());
  // Columns of the day: a doctor each, or a room each. Null follows what the day's bookings carry.
  const [columnsBy, setColumnsBy] = useState<"doctors" | "rooms" | null>(null);
  const [cancelTarget, setCancelTarget] = useState<AppointmentDTO | null>(null);
  const [noShowTarget, setNoShowTarget] = useState<AppointmentDTO | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<AppointmentDTO | null>(null);
  // Someone on the waiting list being given a time (the reschedule form, worded as a booking).
  const [bookTarget, setBookTarget] = useState<AppointmentDTO | null>(null);
  const [notesTarget, setNotesTarget] = useState<AppointmentDTO | null>(null);
  const [payTarget, setPayTarget] = useState<AppointmentDTO | null>(null);
  const [statusTarget, setStatusTarget] = useState<AppointmentDTO | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  // The clock the list is read against: the server's at first, then kept moving on the
  // server's time (this device's clock may be off), so a patient turns "late" without a reload.
  const [now, setNow] = useState(() => new Date(renderedAt));
  const offset = useRef(0);
  useEffect(() => {
    offset.current = new Date(renderedAt).getTime() - Date.now();
    const timer = window.setInterval(() => setNow(new Date(Date.now() + offset.current)), 30_000);
    return () => window.clearInterval(timer);
  }, [renderedAt]);

  // `range: null` leaves a custom stretch (back to the month); another view never carries one.
  const href = (overrides: Partial<{ view: CalendarView; date: string; doctorId: string; range: { from: string; to: string } | null }>) => {
    const next = { view, date: anchorKey, doctorId, range: customRange, ...overrides };
    const params = new URLSearchParams();
    params.set("view", next.view);
    params.set("date", next.range && next.view === "list" ? next.range.from : next.date);
    if (next.doctorId) params.set("doctorId", next.doctorId);
    if (next.range && next.view === "list") {
      params.set("from", next.range.from);
      params.set("to", next.range.to);
    }
    return `/dashboard/appointments?${params.toString()}`;
  };

  // "Go to date": typed a digit at a time, the field passes through dates nobody means (the year 0202),
  // so it waits for a pause and a believable year; leaving the field or Enter goes at once.
  const dateRef = useRef<HTMLInputElement>(null);
  const dateTimer = useRef<number | null>(null);
  useEffect(() => {
    const el = dateRef.current;
    if (el && document.activeElement !== el) el.value = anchorKey;
  }, [anchorKey]);
  useEffect(
    () => () => {
      if (dateTimer.current) window.clearTimeout(dateTimer.current);
    },
    [],
  );
  const goToDate = (value: string, wait: number) => {
    if (dateTimer.current) window.clearTimeout(dateTimer.current);
    const year = Number(value.slice(0, 4));
    if (value === anchorKey || !fromDateKey(value, timezone) || year < 2000 || year > 2100) return;
    const target = href({ date: value, range: null });
    dateTimer.current = window.setTimeout(() => router.push(target), wait);
  };

  async function transition(appointment: AppointmentDTO, status: AppointmentStatus) {
    if (pendingId) return;
    setPendingId(appointment.id);
    try {
      const res = await apiFetch<{ balance?: number }>(`/api/appointments/${appointment.id}/transition`, { method: "POST", body: { status } });
      toast({
        title: `${appointment.patient.fullName} · ${STATUS_LABEL[status]}`,
        // Checked in: what the patient owes (or has in credit), there and then.
        ...(res.balance ? { description: balanceWords(res.balance) } : {}),
        tone: "success",
      });
      router.refresh();
    } catch (err) {
      toast({ title: "Could not update the appointment", description: describeApiError(err), tone: "danger" });
    } finally {
      setPendingId(null);
    }
  }

  const shown = appointments.filter((a) => !hidden.has(visualStatus(a, now)));
  const counts = new Map<VisualStatus, number>();
  for (const a of appointments) {
    const v = visualStatus(a, now);
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const detail = detailId ? (appointments.find((a) => a.id === detailId) ?? null) : null;
  // One dialog at a time: an action chosen in the booking's panel closes the panel first.
  const from = <T,>(open: (a: T) => void) => (a: T) => {
    setDetailId(null);
    open(a);
  };

  // The day's columns.
  const withRoom = appointments.filter((a) => a.room).length;
  const mode = columnsBy ?? (withRoom * 2 > appointments.length ? "rooms" : "doctors");
  const columns: GridColumn[] = [];
  if (view === "day") {
    if (mode === "rooms") {
      const rooms = [...new Set(appointments.map((a) => a.room).filter((r): r is string => Boolean(r)))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      columns.push(...rooms.map((r) => ({ key: r, label: r })));
      if (appointments.some((a) => !a.room) || !rooms.length) columns.push({ key: "", label: "No room" });
    } else {
      const booked = new Set(appointments.map((a) => a.doctorId).filter(Boolean));
      const staff = doctorId ? doctors.filter((d) => d.id === doctorId) : doctors.length <= 8 ? doctors : doctors.filter((d) => booked.has(d.id));
      columns.push(...staff.map((d) => ({ key: d.id, label: staffLabel(d) })));
      // Someone booked who is no longer on the list still has their column.
      for (const a of appointments) {
        if (a.doctorId && a.doctor && !columns.some((c) => c.key === a.doctorId)) columns.push({ key: a.doctorId, label: a.doctor.fullName });
      }
      if (appointments.some((a) => !a.doctorId) || !columns.length) columns.push({ key: "", label: "No doctor" });
    }
  }

  const byDay = new Map<string, AppointmentDTO[]>();
  for (const a of shown) {
    const key = dateKeyInTz(new Date(a.startsAt), timezone);
    byDay.set(key, [...(byDay.get(key) ?? []), a]);
  }
  const unit = customRange ? "dates" : view === "list" ? "month" : view;
  const period = customRange ? "these dates" : "the month";
  const group = (list: readonly VisualStatus[]) => list.reduce((n, s) => n + (counts.get(s) ?? 0), 0);

  return (
    <div className="space-y-3">
      {/* One bar: where you are, what you are looking at, and the one thing people come here to do. */}
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        {view === "waiting" ? (
          <h2 className="font-display text-xl font-medium tracking-[-0.01em] text-accent">Waiting list</h2>
        ) : (
          <nav aria-label="Date navigation" className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center overflow-hidden rounded-lg border border-border bg-card">
              <Link href={href(nav.prevRange ? { range: nav.prevRange } : { date: nav.prev })} aria-label={`Previous ${unit}`} className="flex h-9 w-9 items-center justify-center hover:bg-muted">
                <ChevronLeft className="h-4 w-4" />
              </Link>
              <Link href={href({ date: nav.today, range: null })} className="flex h-9 items-center border-x border-border px-3 text-sm font-medium text-accent hover:bg-muted">
                Today
              </Link>
              <Link href={href(nav.nextRange ? { range: nav.nextRange } : { date: nav.next })} aria-label={`Next ${unit}`} className="flex h-9 w-9 items-center justify-center hover:bg-muted">
                <ChevronRight className="h-4 w-4" />
              </Link>
            </div>
            <h2 className="ml-1 font-display text-xl font-medium tracking-[-0.01em] text-accent">{rangeLabel}</h2>
            {/* Straight to any day: the arrows are for the next one, this is for the one three months away. */}
            {customRange ? null : (
            <Input
              ref={dateRef}
              type="date"
              aria-label="Go to date"
              title="Go to date"
              defaultValue={anchorKey}
              onChange={(e) => goToDate(e.target.value, 800)}
              onBlur={(e) => goToDate(e.target.value, 0)}
              onKeyDown={(e) => {
                if (e.key === "Enter") goToDate(e.currentTarget.value, 0);
              }}
              className="h-9 w-40 bg-card"
              data-testid="calendar-date"
            />
            )}
          </nav>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {view === "day" && withRoom > 0 ? (
            <div role="group" aria-label="Columns" className="inline-flex h-9 items-center gap-1 rounded-lg bg-muted p-1">
              {(["doctors", "rooms"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => setColumnsBy(m)}
                  className={cn("inline-flex h-7 items-center rounded-md px-3 text-sm font-medium transition-colors", mode === m ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
                >
                  {m === "doctors" ? "Doctors" : "Rooms"}
                </button>
              ))}
            </div>
          ) : null}
          {/* Choosing a doctor shows their schedule at once. */}
          <Select key={doctorId} aria-label="Doctor" defaultValue={doctorId} onChange={(e) => router.push(href({ doctorId: e.target.value }))} className="h-9 w-full bg-card sm:w-48">
            <option value="">All doctors</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {staffLabel(d)}
              </option>
            ))}
          </Select>
          <div role="group" aria-label="View" className="inline-flex h-9 items-center gap-1 rounded-lg bg-muted p-1">
            {(["day", "week", "list", "waiting"] as const).map((v) => (
              <Link
                key={v}
                href={href({ view: v })}
                aria-current={view === v ? "page" : undefined}
                className={cn("inline-flex h-7 items-center rounded-md px-3 text-sm font-medium transition-colors", view === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {VIEW_LABEL[v]}
                {v === "waiting" && waitingCount ? <span className="ml-1.5 rounded bg-st-waitlist px-1.5 text-xs tabular-nums text-white">{waitingCount}</span> : null}
              </Link>
            ))}
          </div>
          {canWrite ? (
            <Button type="button" variant="success" onClick={() => setNewOpen(true)}>
              <CalendarPlus className="h-4 w-4" />
              New appointment
            </Button>
          ) : null}
        </div>
      </div>

      {/* The list between any two dates, instead of a whole month. */}
      {view === "list" ? (
        <RangeForm
          key={customRange ? `${customRange.from}:${customRange.to}` : "month"}
          range={customRange}
          onApply={(range) => router.push(href({ range }))}
          monthHref={customRange ? href({ range: null, date: customRange.from }) : null}
        />
      ) : null}

      {/* The colours, named: each is also a switch that takes its bookings out of view. */}
      <div className={cn("flex flex-wrap items-center gap-1.5", view === "waiting" && "hidden")} role="group" aria-label="Statuses shown" data-testid="status-legend">
        {VISUAL_STATUSES.map((s) => {
          const off = hidden.has(s);
          const n = counts.get(s) ?? 0;
          return (
            <button
              key={s}
              type="button"
              aria-pressed={!off}
              title={off ? `Show ${VISUAL_LABEL[s].toLowerCase()}` : `Hide ${VISUAL_LABEL[s].toLowerCase()}`}
              onClick={() =>
                setHidden((prev) => {
                  const next = new Set(prev);
                  if (next.has(s)) next.delete(s);
                  else next.add(s);
                  return next;
                })
              }
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-opacity",
                off ? "bg-muted text-muted-foreground line-through" : STATUS_FILL[s],
                !off && n === 0 && "opacity-60",
              )}
            >
              {VISUAL_LABEL[s]}
              <span className="tabular-nums">{n}</span>
            </button>
          );
        })}
        {hidden.size ? (
          <button type="button" onClick={() => setHidden(new Set())} className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-accent hover:bg-muted">
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Show all
          </button>
        ) : (
          <span className="inline-flex items-center gap-1 px-1 text-xs text-muted-foreground">
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            Press a colour to hide it
          </span>
        )}
      </div>

      {view === "waiting" ? (
        <AppointmentWaitingList
          entries={waiting}
          timezone={timezone}
          now={now}
          canWrite={canWrite}
          filtered={Boolean(doctorId)}
          onBook={setBookTarget}
          onRemove={setCancelTarget}
        />
      ) : view === "day" ? (
        <AppointmentDayGrid
          appointments={shown}
          columns={columns}
          columnOf={(a) => (mode === "rooms" ? (a.room ?? "") : (a.doctorId ?? ""))}
          timezone={timezone}
          hours={hours}
          now={now}
          isToday={anchorKey === todayKey}
          showDoctor={mode === "rooms"}
          onOpen={(a) => setDetailId(a.id)}
          {...(canWrite ? { onCreate: (time: string, key: string) => setNewSlot({ time, ...(mode === "doctors" && key ? { doctorId: key } : {}) }) } : {})}
        />
      ) : view === "week" ? (
        // One surface for the week: a column a day, every booking a block in its status colour.
        <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-border bg-border shadow-[0_1px_2px_rgba(26,32,44,0.04)] md:grid-cols-2 xl:grid-cols-7">
          {days.map((day) => {
            const list = byDay.get(day.key) ?? [];
            const isToday = day.key === todayKey;
            const date = fromDateKey(day.key, timezone);
            return (
              <section key={day.key} aria-label={day.label} className="min-w-0 bg-card md:last:col-span-2 xl:last:col-span-1">
                <div className={cn("flex items-center justify-between gap-2 border-b border-border px-2.5 py-2", isToday && "bg-accent-muted")}>
                  <Link
                    href={href({ view: "day", date: day.key })}
                    aria-current={isToday ? "date" : undefined}
                    className={cn("truncate text-sm font-medium hover:underline", isToday ? "text-accent" : "text-foreground")}
                  >
                    {day.label}
                  </Link>
                  <span className={cn("text-xs tabular-nums", isToday ? "text-accent" : "text-muted-foreground")} title={`${list.length} booked`}>
                    {list.length}
                  </span>
                </div>
                {list.length ? (
                  <div className="space-y-1 p-1.5">
                    {list.map((a) => {
                      const status = visualStatus(a, now);
                      return (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => setDetailId(a.id)}
                          aria-label={`${formatTimeInTz(new Date(a.startsAt), timezone)} ${a.patient.fullName}, ${statusWords(a, now)}${a.depositDue ? `, deposit due ${formatNumber(a.depositDue)} EGP` : ""}`}
                          title={[statusWords(a, now), a.depositDue ? `Deposit due ${formatNumber(a.depositDue)} EGP` : null, visitType(a), a.doctor?.fullName].filter(Boolean).join(" · ")}
                          className={cn("block w-full rounded-md px-2 py-1.5 text-left shadow-sm transition-[filter] hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground", STATUS_FILL[status], pendingId === a.id && "opacity-60")}
                        >
                          <span className="block text-xs tabular-nums text-white/90">
                            {formatTimeInTz(new Date(a.startsAt), timezone)}
                            {doctorId || !a.doctor ? "" : ` · ${a.doctor.fullName}`}
                          </span>
                          <span className="block truncate text-sm font-medium">{a.patient.fullName}</span>
                          <span className="block truncate text-xs text-white/90" dir="auto">
                            {visitType(a)}
                          </span>
                          {/* The status in words: two shades of one colour are not told apart at a glance. */}
                          <span className="mt-1 flex flex-wrap items-center gap-1">
                            <span className="inline-block max-w-full truncate rounded bg-black/25 px-1.5 py-px text-[0.6875rem] font-medium leading-4" data-testid="block-status">
                              {statusWords(a, now)}
                            </span>
                            {/* A deposit still to pay is said on the block, so the desk sees it without opening the booking. */}
                            {a.depositDue ? (
                              <span className="inline-block max-w-full truncate rounded bg-white px-1.5 py-px text-[0.6875rem] font-medium leading-4 text-neutral-900" data-testid="block-deposit">
                                Deposit due {formatNumber(a.depositDue)} EGP
                              </span>
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="px-2.5 py-3 text-xs text-muted-foreground">{date && isClosedDay(date, hours, timezone) ? "Closed" : "Nothing booked"}</p>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="space-y-3">
          {/* The month (or the chosen dates) in three numbers, as the desk counts it. */}
          <dl className="grid grid-cols-3 gap-3" data-testid="list-counters">
            {(
              [
                ["Open", group(["SCHEDULED", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS", "DELAYED", "WAITLISTED"]), "border-t-st-open"],
                ["Completed", group(["COMPLETED"]), "border-t-st-completed"],
                ["Cancelled or no show", group(["CANCELLED", "NO_SHOW"]), "border-t-st-cancelled"],
              ] as const
            ).map(([label, n, edge]) => (
              <div key={label} className={cn("rounded-lg border border-border border-t-2 bg-card px-4 py-3 text-center", edge)}>
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="mt-0.5 text-2xl font-medium tabular-nums">
                  {n}
                  <span className="ml-1.5 text-xs font-normal text-muted-foreground">{appointments.length ? `${Math.round((n / appointments.length) * 100)}%` : ""}</span>
                </dd>
              </div>
            ))}
          </dl>
          {shown.length ? (
            <div className="overflow-hidden rounded-lg border border-border bg-card">
              <Table>
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH>Patient</TH>
                    <TH>Status</TH>
                    <TH>Day</TH>
                    <TH className="hidden md:table-cell">Doctor</TH>
                    <TH className="hidden lg:table-cell">Room</TH>
                    <TH className="hidden sm:table-cell">Type</TH>
                  </TR>
                </THead>
                <TBody>
                  {shown.map((a) => {
                    const start = new Date(a.startsAt);
                    return (
                      <TR key={a.id} className="cursor-pointer" onClick={() => setDetailId(a.id)}>
                        <TD>
                          <Link href={`/dashboard/patients/${a.patientId}`} onClick={(e) => e.stopPropagation()} className="font-medium text-accent hover:underline">
                            {a.patient.fullName}
                          </Link>
                        </TD>
                        <TD>
                          <AppointmentStatusBadge status={a.status} awaitingSince={a.confirmationRequestedAt} />
                          {a.depositDue ? (
                            <span className="mt-1 block">
                              <DepositDueBadge due={a.depositDue} />
                            </span>
                          ) : null}
                        </TD>
                        <TD className="whitespace-nowrap tabular-nums">
                          {formatDateInTz(start, timezone, { day: "2-digit", month: "short", year: "numeric" })}
                          <span className="block text-xs text-muted-foreground">
                            {formatTimeInTz(start, timezone)} – {formatTimeInTz(new Date(a.endsAt), timezone)}
                          </span>
                        </TD>
                        <TD className="hidden md:table-cell">{a.doctor ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-medium">{a.doctor.fullName}</span> : <span className="text-muted-foreground">—</span>}</TD>
                        <TD className="hidden text-muted-foreground lg:table-cell">{a.room ?? "—"}</TD>
                        <TD className="hidden sm:table-cell">
                          <span className={cn("inline-block max-w-[16rem] truncate rounded px-1.5 py-0.5 align-middle text-xs font-medium", KIND_CHIP[a.kind])} dir="auto">
                            {visitType(a)}
                          </span>
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
              {appointments.length >= 2000 ? <p className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">Showing the first 2,000 of {period}. Choose a doctor or fewer days to narrow it.</p> : null}
            </div>
          ) : (
            <EmptyState title={appointments.length ? "Every status is hidden" : customRange ? "Nothing booked on these dates" : "Nothing booked this month"} hint={appointments.length ? "Press a colour above to bring its bookings back." : undefined} />
          )}
        </div>
      )}

      {detail ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setDetailId(null))}>
          <DialogContent
            title={detail.patient.fullName}
            description={`${formatDateInTz(new Date(detail.startsAt), timezone, { weekday: "long", day: "2-digit", month: "short" })} · ${formatTimeInTz(new Date(detail.startsAt), timezone)} – ${formatTimeInTz(new Date(detail.endsAt), timezone)}`}
          >
            <BookingPanel
              appointment={detail}
              timezone={timezone}
              now={now}
              canWrite={canWrite}
              pending={pendingId === detail.id}
              onTransition={(status) => void transition(detail, status)}
              onCancel={from(setCancelTarget)}
              onNoShow={from(setNoShowTarget)}
              onReschedule={from(setRescheduleTarget)}
              onNotes={from(setNotesTarget)}
              onStatus={from(setStatusTarget)}
              {...(canPay ? { onPay: from(setPayTarget) } : {})}
            />
          </DialogContent>
        </Dialog>
      ) : null}

      {newOpen ? (
        <NewAppointmentDialog
          timezone={timezone}
          hours={hours}
          canOverride={canManage}
          defaultDate={anchorKey}
          defaultDoctorId={newSlot?.doctorId ?? doctorId}
          {...(newSlot?.time ? { defaultTime: newSlot.time } : {})}
          onOpenChange={(open) => {
            if (!open) setNewOpen(false);
          }}
          onDone={(appointment, waitlisted) => {
            setNewOpen(false);
            toast({
              title: waitlisted ? "Added to the waiting list" : "Appointment booked",
              description: `${appointment.patient.fullName} with ${appointment.doctor?.fullName ?? "no doctor"}`,
              tone: "success",
            });
            router.refresh();
          }}
        />
      ) : null}

      {cancelTarget ? (
        <CancelAppointmentDialog
          key={cancelTarget.id}
          appointment={cancelTarget}
          timezone={timezone}
          waiting={cancelTarget.status === "WAITLISTED"}
          onOpenChange={(open) => {
            if (!open) setCancelTarget(null);
          }}
          onDone={(appointment) => {
            const waited = cancelTarget.status === "WAITLISTED";
            setCancelTarget(null);
            toast({ title: `${appointment.patient.fullName} · ${waited ? "Removed from the waiting list" : "Cancelled"}`, tone: "success" });
            router.refresh();
          }}
        />
      ) : null}

      {noShowTarget ? (
        <NoShowDialog
          key={noShowTarget.id}
          appointment={noShowTarget}
          timezone={timezone}
          onOpenChange={(open) => {
            if (!open) setNoShowTarget(null);
          }}
          onDone={(appointment) => {
            setNoShowTarget(null);
            toast({ title: `${appointment.patient.fullName} · ${STATUS_LABEL.NO_SHOW}`, tone: "success" });
            router.refresh();
          }}
        />
      ) : null}

      {statusTarget ? (
        <AppointmentStatusDialog
          key={statusTarget.id}
          appointment={{ id: statusTarget.id, status: statusTarget.status, startsAt: statusTarget.startsAt, endsAt: statusTarget.endsAt, patientName: statusTarget.patient.fullName, doctorName: statusTarget.doctor?.fullName ?? null }}
          timezone={timezone}
          now={now}
          onOpenChange={(open) => {
            if (!open) setStatusTarget(null);
          }}
          onDone={(status) => {
            toast({ title: `${statusTarget.patient.fullName} · ${STATUS_LABEL[status]}`, tone: "success" });
            // Back to the booking it was opened from, which now reads the new status.
            setDetailId(statusTarget.id);
            setStatusTarget(null);
            router.refresh();
          }}
        />
      ) : null}

      {notesTarget ? (
        <AppointmentNotesDialog
          key={notesTarget.id}
          appointment={notesTarget}
          timezone={timezone}
          canWrite={canWrite}
          canManage={canManage}
          userId={userId}
          onOpenChange={(open) => {
            if (!open) setNotesTarget(null);
          }}
          onChanged={() => router.refresh()}
        />
      ) : null}

      {payTarget ? (
        <RecordPaymentDialog
          key={payTarget.id}
          timezone={timezone}
          patient={{ id: payTarget.patientId, fullName: payTarget.patient.fullName }}
          // A booking whose deposit is still due opens the form as that deposit.
          defaults={payTarget.depositDue ? { appointmentId: payTarget.id, kind: "DEPOSIT", amount: payTarget.depositDue } : { appointmentId: payTarget.id }}
          onOpenChange={(open) => {
            if (!open) setPayTarget(null);
          }}
          onDone={() => {
            setPayTarget(null);
            toast({ title: `${payTarget.depositDue ? "Deposit" : "Payment"} recorded · ${payTarget.patient.fullName}`, tone: "success" });
            router.refresh();
          }}
        />
      ) : null}

      {rescheduleTarget ? (
        <RescheduleAppointmentDialog
          key={rescheduleTarget.id}
          appointment={rescheduleTarget}
          timezone={timezone}
          hours={hours}
          canOverride={canManage}
          onOpenChange={(open) => {
            if (!open) setRescheduleTarget(null);
          }}
          onDone={(appointment, waitlisted, confirmation) => {
            setRescheduleTarget(null);
            toast({
              title: waitlisted ? "Moved to the waiting list" : "Appointment rescheduled",
              description: describeConfirmation(confirmation, appointment.patient.fullName) ?? appointment.patient.fullName,
              tone: confirmation && !confirmation.requested ? "info" : "success",
            });
            router.refresh();
          }}
        />
      ) : null}

      {bookTarget ? (
        <RescheduleAppointmentDialog
          key={bookTarget.id}
          appointment={bookTarget}
          timezone={timezone}
          hours={hours}
          canOverride={canManage}
          booking
          onOpenChange={(open) => {
            if (!open) setBookTarget(null);
          }}
          onDone={(appointment, _waitlisted, confirmation) => {
            setBookTarget(null);
            const start = new Date(appointment.startsAt);
            toast({
              title: `${appointment.patient.fullName} · Booked from the waiting list`,
              description:
                describeConfirmation(confirmation, appointment.patient.fullName) ??
                `${formatDateInTz(start, timezone, { weekday: "short", day: "2-digit", month: "short" })} at ${formatTimeInTz(start, timezone)}`,
              tone: confirmation && !confirmation.requested ? "info" : "success",
            });
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * A booking opened from the calendar: what it is, with whom, where it stands, and the moves the
 * visit allows now. The usual next step is the one green button; the rest sit beside it.
 */
function BookingPanel({
  appointment: a,
  timezone,
  now,
  canWrite,
  pending,
  onTransition,
  onCancel,
  onNoShow,
  onReschedule,
  onNotes,
  onStatus,
  onPay,
}: {
  appointment: AppointmentDTO;
  timezone: string;
  now: Date;
  canWrite: boolean;
  pending: boolean;
  onTransition: (status: AppointmentStatus) => void;
  onCancel: (a: AppointmentDTO) => void;
  onNoShow: (a: AppointmentDTO) => void;
  onReschedule: (a: AppointmentDTO) => void;
  onNotes: (a: AppointmentDTO) => void;
  onStatus: (a: AppointmentDTO) => void;
  onPay?: (a: AppointmentDTO) => void;
}) {
  const status = visualStatus(a, now);
  const allowed = canWrite ? availableTransitions(a, now, timezone) : [];
  const next = NEXT_STATUS[a.status];
  const step = next && allowed.includes(next) ? next : null;
  const others = allowed.filter((s) => s !== step && s !== "CANCELLED" && s !== "NO_SHOW");
  const facts: [string, React.ReactNode][] = [
    ["Type", <span key="t" className={cn("inline-block max-w-full truncate rounded px-1.5 py-0.5 align-middle text-xs font-medium", KIND_CHIP[a.kind])} dir="auto">{visitType(a)}</span>],
    ["Doctor", a.doctor?.fullName ?? "No doctor assigned"],
    ...(a.room ? ([["Room", a.room]] as [string, React.ReactNode][]) : []),
    ...(a.cancelReason ? ([["Reason given", a.cancelReason]] as [string, React.ReactNode][]) : []),
    ...(a.notes ? ([["Note", a.notes]] as [string, React.ReactNode][]) : []),
    ...(a.patientBalance ? ([["Account", balanceWords(a.patientBalance)]] as [string, React.ReactNode][]) : []),
    ...(a.depositDue ? ([["Deposit", <DepositDueBadge key="d" due={a.depositDue} />]] as [string, React.ReactNode][]) : []),
  ];
  return (
    <div className="space-y-4">
      <p className="flex flex-wrap items-center gap-2" data-testid="booking-status">
        <span className={cn("inline-flex h-7 items-center gap-2 rounded-md px-2.5 text-sm font-medium", STATUS_FILL[status])}>
          <span className={cn("h-2 w-2 rounded-full bg-white/80")} aria-hidden="true" />
          {STATUS_LABEL[a.status]}
        </span>
        {/* What the colour adds to the status: the time has passed, or the patient was asked and has not answered. */}
        {status === "DELAYED" ? <span className="inline-flex h-7 items-center rounded-md bg-muted px-2.5 text-sm font-medium">Late: the time has passed</span> : null}
        {status === "SCHEDULED" && a.confirmationRequestedAt ? <span className="inline-flex h-7 items-center rounded-md bg-muted px-2.5 text-sm font-medium">Awaiting the patient&apos;s reply</span> : null}
      </p>
      <dl className="divide-y divide-border border-y border-border">
        {facts.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 py-2 text-sm">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {step ? (
          <Button type="button" variant="success" disabled={pending} onClick={() => onTransition(step)}>
            {transitionLabel(a.status, step)}
          </Button>
        ) : null}
        {others.map((s) => (
          <Button key={s} type="button" variant="outline" disabled={pending} onClick={() => onTransition(s)}>
            {transitionLabel(a.status, s)}
          </Button>
        ))}
        {onPay ? (
          <Button type="button" variant="success-outline" onClick={() => onPay(a)}>
            {a.depositDue ? "Take the deposit" : "Take a payment"}
          </Button>
        ) : null}
        {canWrite && isReschedulable(a.status) ? (
          <Button type="button" variant="outline" onClick={() => onReschedule(a)}>
            Reschedule
          </Button>
        ) : null}
        {canWrite ? (
          <Button type="button" variant="outline" onClick={() => onNotes(a)}>
            Notes{a.notesCount ? ` (${a.notesCount})` : ""}
          </Button>
        ) : null}
        {/* Every status the booking may be given, corrections included (a wrong press put right). */}
        {canWrite ? (
          <Button type="button" variant="outline" onClick={() => onStatus(a)}>
            Change status
          </Button>
        ) : null}
        <Button asChild variant="outline">
          <Link href={`/dashboard/patients/${a.patientId}`}>Patient record</Link>
        </Button>
      </div>
      {allowed.includes("NO_SHOW") || allowed.includes("CANCELLED") ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          {allowed.includes("NO_SHOW") ? (
            <Button type="button" variant="danger-outline" size="sm" onClick={() => onNoShow(a)}>
              Did not come
            </Button>
          ) : null}
          {allowed.includes("CANCELLED") ? (
            <Button type="button" variant="danger-outline" size="sm" onClick={() => onCancel(a)}>
              Cancel the appointment
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The list's two dates: typed here, applied together; "Whole month" goes back to the month. */
function RangeForm({ range, onApply, monthHref }: { range: { from: string; to: string } | null; onApply: (range: { from: string; to: string }) => void; monthHref: string | null }) {
  const [dates, setDates] = useState({ from: range?.from ?? "", to: range?.to ?? "" });
  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-card px-3 py-2.5"
      data-testid="calendar-range"
      onSubmit={(e) => {
        e.preventDefault();
        if (dates.from && dates.to) onApply(dates.from <= dates.to ? dates : { from: dates.to, to: dates.from });
      }}
    >
      <span className="data-label self-center pr-1">Custom dates</span>
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        From
        <Input type="date" aria-label="From" required value={dates.from} onChange={(e) => setDates((d) => ({ ...d, from: e.target.value }))} className="h-9 w-40" />
      </label>
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        To
        <Input type="date" aria-label="To" required value={dates.to} onChange={(e) => setDates((d) => ({ ...d, to: e.target.value }))} className="h-9 w-40" />
      </label>
      <Button type="submit" variant="outline" disabled={!dates.from || !dates.to}>
        Show these dates
      </Button>
      {monthHref ? (
        <Link href={monthHref} className="inline-flex h-9 items-center px-2 text-sm font-medium text-accent hover:underline">
          Whole month
        </Link>
      ) : null}
    </form>
  );
}
