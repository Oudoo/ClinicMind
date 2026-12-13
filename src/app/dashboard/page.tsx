import Link from "next/link";
import type { UserRole } from "@prisma/client";
import { CalendarDays, ChevronDown, Plus } from "lucide-react";
import { getActingContext } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { getOverview } from "@/modules/analytics/service";
import { Button } from "@/components/ui/button";
import { Card, SectionTitle, EmptyState, StatStrip, type Stat } from "@/components/ui/primitives";
import { DeltaChip, Columns, HBars } from "@/components/ui/kpi";
import { formatNumber } from "@/lib/utils";
import { NextAppointmentHero } from "@/components/clinicmind/next-appointment-hero";
import { AttentionCard } from "@/components/clinicmind/attention-card";
import { TodayBoard } from "@/components/clinicmind/today-board";
import { getTenantTimezone, listAppointments, listStaff } from "@/modules/appointments/service";
import { resolveRange } from "@/modules/appointments/date-range";
import { toAppointmentDTO } from "@/modules/appointments/dto";
import { withDepositsDue } from "@/modules/appointments/deposits";
import { listInvoices } from "@/modules/finance/invoices";
import { daySummaryText } from "@/modules/appointments/day-summary";
import { readHiddenModules } from "@/modules/clinic-modules/service";

export const dynamic = "force-dynamic";

const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** Weekday of a local date key (YYYY-MM-DD) without timezone drift. */
const weekdayOf = (key: string) => WEEKDAY[new Date(`${key}T12:00:00Z`).getUTCDay()] ?? key;
/** "22 Oct" from a local date key, built from the digits so server and browser agree. */
const dayMonth = (key: string) => `${Number(key.slice(8, 10))} ${(MONTH[Number(key.slice(5, 7)) - 1] ?? "").slice(0, 3)}`;
const longDay = (key: string) => `${weekdayOf(key)} ${Number(key.slice(8, 10))} ${MONTH[Number(key.slice(5, 7)) - 1] ?? ""}`;
const span = (from: string, to: string) => `${dayMonth(from)}–${dayMonth(to)}`;
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

const NO_SHOW_TARGET = 0.08;

type StatKey = "today" | "upcoming" | "noShow" | "drafts" | "signed" | "active" | "patients" | "ai";

/**
 * Which clinic figures a role reads, in order: the desk its bookings, a clinician the notes
 * to sign, the owner all of them. The day's work (who is next, what is waiting) comes first
 * on the page for everyone; the figures support it. Four lead; an owner's other four follow
 * as one quiet line instead of a second row of equal tiles.
 */
function statsFor(role: UserRole): { lead: StatKey[]; more: StatKey[] } {
  switch (role) {
    case "RECEPTIONIST":
    case "ASSISTANT":
      return { lead: ["today", "upcoming", "noShow", "patients"], more: [] };
    case "DOCTOR":
    case "NURSE":
      return { lead: ["today", "drafts", "active", "signed"], more: [] };
    default:
      return { lead: ["today", "noShow", "drafts", "signed"], more: ["upcoming", "active", "patients", "ai"] };
  }
}

/** The most appointments the board reads at once (a month of a busy clinic fits). */
const BOARD_LIMIT = 1000;

/**
 * `/dashboard?range=today|tomorrow|yesterday|week|month|custom&from=YYYY-MM-DD&to=YYYY-MM-DD&doctorId=`
 *
 * The figures above are always today's; the appointments board follows the days and the doctor
 * in the address (today and everyone when nothing is asked).
 */
export default async function OverviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const ctx = await getActingContext();
  const m = ctx ? await getOverview(ctx.tenantId) : null;
  const trend = m?.appointmentTrend ?? [];
  const thisWeek = trend.slice(-7);
  const lastWeek = trend.slice(0, Math.max(0, trend.length - 7));
  const noShow = m?.noShowRate ?? 0;
  const w = m?.windows ?? null;
  // Each chip's tooltip names both values and both windows.
  const labels = w
    ? {
        week: [`in the last 7 days (${span(w.weekFrom, w.today)})`, `in the 7 days before (${span(w.prevWeekFrom, w.prevWeekTo)})`],
        fortnight: [`in the last 14 days (${span(w.fortnightFrom, w.today)})`, `in the 14 days before (${span(w.prevFortnightFrom, w.prevFortnightTo)})`],
        registry: ["patients now", `patients 7 days ago (start of ${dayMonth(w.weekFrom)})`],
        today: [`today (${dayMonth(w.today)})`, `the same day last week (${dayMonth(w.sameDayLastWeek)})`],
      }
    : null;

  const booked = m?.appointmentsToday ?? 0;
  const day = [
    w ? longDay(w.today) : null,
    m ? (booked ? `${formatNumber(booked)} ${booked === 1 ? "appointment" : "appointments"}: ${daySummaryText(m.todayBreakdown, { includeClosed: false }) || "none left today"}` : "no appointments today") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const all: Record<StatKey, Stat> = {
    today: {
      label: "Appointments today",
      value: formatNumber(booked),
      delta: <DeltaChip current={booked} previous={m?.appointmentsSameDayLastWeek} goodWhen="up" currentLabel={labels?.today[0]} previousLabel={labels?.today[1]} />,
      hint: m ? daySummaryText(m.todayBreakdown, { includeClosed: false }) || "none left today" : undefined,
    },
    upcoming: {
      label: "Next 7 days",
      value: formatNumber(m?.upcoming7 ?? 0),
      hint: `${formatNumber(m?.upcoming ?? 0)} booked in total`,
    },
    noShow: {
      label: "No-show rate, 14 days",
      value: pct(noShow),
      tone: noShow > NO_SHOW_TARGET ? "warning" : "default",
      // A rate moves in percentage points; no chip until both windows had bookings due.
      delta: m?.noShowDue ? (
        <DeltaChip current={noShow} previous={m.noShowRatePrev} goodWhen="down" format={pct} mode="points" currentLabel={labels?.fortnight[0]} previousLabel={labels?.fortnight[1]} />
      ) : null,
      hint: m?.noShowDue
        ? `${formatNumber(m.noShows)} of ${formatNumber(m.noShowDue)} past bookings · ${noShow > NO_SHOW_TARGET ? "above" : "within"} the ${pct(NO_SHOW_TARGET)} target`
        : "no booking was due yet",
    },
    drafts: {
      label: "Drafts to sign",
      value: formatNumber(m?.pendingReview ?? 0),
      tone: m?.pendingReview ? "warning" : "default",
      hint: "consultations awaiting a clinician",
    },
    signed: {
      label: "Signed visits, 14 days",
      value: formatNumber(m?.signedVisits14 ?? 0),
      delta: <DeltaChip current={m?.signedVisits14 ?? 0} previous={m?.signedVisitsPrev14} goodWhen="up" currentLabel={labels?.fortnight[0]} previousLabel={labels?.fortnight[1]} />,
    },
    active: {
      label: "Open consultations",
      value: formatNumber(m?.activeConsultations ?? 0),
      hint: "recording, transcribing, extracting or in review",
    },
    patients: {
      label: "Total patients",
      value: formatNumber(m?.patients ?? 0),
      // Growth of the registry: the total now against the total 7 days ago.
      delta: <DeltaChip current={m?.patients ?? 0} previous={m?.patientsWeekAgo} goodWhen="up" format={formatNumber} currentLabel={labels?.registry[0]} previousLabel={labels?.registry[1]} />,
      hint: `${formatNumber(m?.patientsNew7 ?? 0)} new this week`,
    },
    ai: {
      label: "AI interactions, 7 days",
      value: formatNumber(m?.aiInteractions ?? 0),
      delta: <DeltaChip current={m?.aiInteractions ?? 0} previous={m?.aiInteractionsPrev} goodWhen="up" currentLabel={labels?.week[0]} previousLabel={labels?.week[1]} />,
      hint: "extractions, answers and transcriptions",
    },
  };
  const role = ctx?.role ?? "ASSISTANT";
  const desk = role === "RECEPTIONIST" || role === "ASSISTANT";
  const clinician = role === "DOCTOR" || role === "NURSE";
  const figures = statsFor(role);

  // Today's book, and what is waiting to be paid (for the roles that take money).
  const now = new Date();
  const timezone = ctx ? await getTenantTimezone(ctx.tenantId) : "UTC";
  // The invoices card follows the Invoices module: switched off, it is not shown.
  const takesMoney = Boolean(ctx && can(ctx.role, "payments:write") && !(await readHiddenModules(ctx.tenantId)).includes("invoices"));
  const range = resolveRange({ range: one(sp.range), from: one(sp.from), to: one(sp.to) }, now, timezone);
  const doctorId = one(sp.doctorId)?.trim().slice(0, 64) || "";
  const readsBook = Boolean(ctx && can(ctx.role, "appointments:read"));
  const [listed, unpaid, doctors] = ctx
    ? await Promise.all([
        readsBook ? listAppointments(ctx.tenantId, { from: range.from, to: range.to, ...(doctorId ? { doctorId } : {}), limit: BOARD_LIMIT }) : Promise.resolve([]),
        takesMoney ? listInvoices(ctx.tenantId, { status: "OPEN", pageSize: 6 }) : Promise.resolve(null),
        // Clinicians, plus the nurses who hold nurse-led procedure sessions (the calendar's list).
        readsBook ? listStaff(ctx.tenantId, { kind: "PROCEDURE" }) : Promise.resolve([]),
      ])
    : [[], null, []];

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <SectionTitle
          title="Today"
          description={day || undefined}
          action={
            ctx && can(ctx.role, "appointments:read") ? (
              <Button asChild variant="outline">
                <Link href="/dashboard/appointments">
                  <CalendarDays />
                  Calendar
                </Link>
              </Button>
            ) : null
          }
        />
        {/* The day's book in colour, and beside it what is waiting: money to take, things to do. */}
        {ctx ? (
          <>
            {/* A clinician's own next patient leads: the visit to start is one press away. */}
            {clinician ? <NextAppointmentHero tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} /> : null}
            <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]">
              <TodayBoard
                appointments={await withDepositsDue(ctx.tenantId, ctx.role, listed.map(toAppointmentDTO), now)}
                timezone={timezone}
                now={now.toISOString()}
                canWrite={can(ctx.role, "appointments:write")}
                range={{ preset: range.preset, fromKey: range.fromKey, toKey: range.toKey, label: range.label, singleDay: range.singleDay, capped: listed.length >= BOARD_LIMIT }}
                doctors={doctors}
                doctorId={doctorId}
              />
              <div className="space-y-4">
                {unpaid ? (
                  <section aria-label="Invoices to collect" className="overflow-hidden rounded-lg border border-border bg-card" data-testid="unpaid-invoices">
                    <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
                      <h2 className="font-display text-base font-medium">
                        Invoices to collect <span className="ml-1 text-sm font-normal tabular-nums text-muted-foreground">{unpaid.total}</span>
                      </h2>
                      <Link href="/dashboard/finance/invoices?status=OPEN" className="text-sm font-medium text-accent hover:underline">
                        View all
                      </Link>
                    </div>
                    {unpaid.invoices.length ? (
                      <ul className="divide-y divide-border">
                        {unpaid.invoices.map((inv) => {
                          const share = inv.total > 0 ? Math.round(((inv.total - inv.due) / inv.total) * 100) : 0;
                          return (
                            <li key={inv.id} className="flex items-center gap-3 px-4 py-3">
                              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-danger/50 text-[0.6875rem] font-medium tabular-nums" title={`${share}% paid`}>
                                {share}%
                              </span>
                              <div className="min-w-0 flex-1">
                                <Link href={`/dashboard/patients/${inv.patientId}?tab=payments`} className="block truncate text-sm font-medium text-accent hover:underline">
                                  {inv.patientName}
                                </Link>
                                <p className="text-xs tabular-nums text-muted-foreground">
                                  {formatNumber(inv.total)} EGP · <span className="font-medium text-danger">{formatNumber(inv.due)} left</span>
                                </p>
                              </div>
                              <Button asChild variant="success" size="sm">
                                <Link href={`/dashboard/patients/${inv.patientId}?pay=1`}>
                                  <Plus />
                                  Payment
                                </Link>
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="px-4 py-6 text-center text-sm text-muted-foreground">Every invoice is paid.</p>
                    )}
                  </section>
                ) : null}
                <AttentionCard tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} />
              </div>
            </div>
          </>
        ) : null}
      </div>

      {/* The figures and charts stay one press away: the day's work is not buried under them. */}
      <details className="group rounded-lg border border-border bg-card" data-testid="overview-more">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
          <span>
            Clinic figures and charts
            <span className="ml-2 font-normal text-muted-foreground">
              {formatNumber(booked)} today · {formatNumber(m?.upcoming7 ?? 0)} in the next 7 days · no-show rate {pct(noShow)}
            </span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="space-y-6 border-t border-border p-4">
      <section className="space-y-3">
        <StatStrip stats={figures.lead.map((key) => all[key])} data-testid="overview-figures" />
        {figures.more.length ? (
          <dl className="flex flex-wrap gap-x-8 gap-y-2 px-1 text-sm" data-testid="overview-figures-more">
            {figures.more.map((key) => (
              <div key={key} className="flex items-baseline gap-2">
                <dt className="text-muted-foreground">{all[key].label}</dt>
                <dd className="font-medium tabular-nums">{all[key].value}</dd>
                {all[key].delta ? <dd>{all[key].delta}</dd> : null}
              </div>
            ))}
          </dl>
        ) : null}
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className={desk ? "lg:col-span-3" : "lg:col-span-2"}>
          <SectionTitle title="Appointment volume" description="Booked appointments per day, this week against last week." />
          <div className="mt-4">
            {thisWeek.length ? (
              <Columns
                items={thisWeek.map((d, i) => ({ label: weekdayOf(d.day).slice(0, 3), value: d.count, compare: lastWeek[i]?.count }))}
                highlight={thisWeek.length - 1}
                note="Dark: this week, today in ink. Light: the same weekday last week."
              />
            ) : (
              <EmptyState title="No appointments yet" hint="The chart fills as bookings are made." />
            )}
          </div>
        </Card>

        {/* What the clinic treats is a clinician's and an owner's question, not the desk's. */}
        {desk ? null : (
          <Card>
            <SectionTitle title="Diagnoses" description="Most frequent across the patient population." />
            <div className="mt-4">
              {m?.diagnoses.length ? (
                <HBars items={m.diagnoses.map((d) => ({ label: d.label, value: d.count }))} labelWidth="w-32 sm:w-40" />
              ) : (
                <EmptyState title="No diagnosis data yet" hint="Diagnoses populate as consultations are signed." />
              )}
            </div>
          </Card>
        )}
      </div>
        </div>
      </details>
    </div>
  );
}
