import type { Metadata } from "next";
import { getActingContext } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import {
  addDays,
  dateKeyInTz,
  endOfDayInTz,
  formatDateInTz,
  fromDateKey,
  startOfDayInTz,
  startOfWeekInTz,
} from "@/lib/time";
import { countWaitingList, getTenantTimezone, getWorkingHours, listAppointments, listStaff, listWaitingList } from "@/modules/appointments/service";
import { toAppointmentDTO } from "@/modules/appointments/dto";
import { withDepositsDue } from "@/modules/appointments/deposits";
import { clinicDayLabel } from "@/modules/appointments/rules";
import { withPatientBalances } from "@/modules/finance/ledger";
import { AppointmentCalendar, type CalendarView } from "@/components/clinicmind/appointment-calendar";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Appointments" };

/**
 * `/dashboard/appointments?view=day|week|list|waiting&date=YYYY-MM-DD&doctorId=`
 *
 * The day is a time grid (a column per doctor or room), the week a column per day, the list
 * the month of the chosen day as a table. Boundaries follow the clinic's timezone (first
 * clinic of the tenant); the week starts on Saturday. It opens on today. The waiting list is
 * everyone waiting for a time from today on, whatever day is chosen.
 */
export default async function AppointmentsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; date?: string; doctorId?: string }>;
}) {
  const params = await searchParams;
  const ctx = await getActingContext();
  if (!ctx) return null;

  const timezone = await getTenantTimezone(ctx.tenantId);
  const view: CalendarView = params.view === "week" ? "week" : params.view === "list" ? "list" : params.view === "waiting" ? "waiting" : "day";
  const now = new Date();
  const anchor = (params.date ? fromDateKey(params.date, timezone) : null) ?? startOfDayInTz(now, timezone);
  const doctorFilter = params.doctorId?.trim().slice(0, 64) || undefined;

  const anchorKey = dateKeyInTz(anchor, timezone);
  // The list covers the month of the chosen day.
  const monthStart = fromDateKey(`${anchorKey.slice(0, 7)}-01`, timezone) ?? anchor;
  const nextMonth = fromDateKey(`${dateKeyInTz(addDays(monthStart, 32, timezone), timezone).slice(0, 7)}-01`, timezone) ?? addDays(monthStart, 31, timezone);
  const prevMonth = fromDateKey(`${dateKeyInTz(addDays(monthStart, -1, timezone), timezone).slice(0, 7)}-01`, timezone) ?? addDays(monthStart, -30, timezone);

  const rangeStart = view === "week" ? startOfWeekInTz(anchor, timezone) : view === "list" ? monthStart : anchor;
  const dayCount = view === "week" ? 7 : 1;
  const rangeEnd = view === "list" ? endOfDayInTz(addDays(nextMonth, -1, timezone), timezone) : endOfDayInTz(addDays(rangeStart, dayCount - 1, timezone), timezone);

  const [appointments, waiting, waitingCount, doctors, hours] = await Promise.all([
    view === "waiting" ? [] : listAppointments(ctx.tenantId, { from: rangeStart, to: rangeEnd, doctorId: doctorFilter, ...(view === "list" ? { limit: 2000 } : {}) }),
    view === "waiting" ? listWaitingList(ctx.tenantId, { now, doctorId: doctorFilter }) : [],
    countWaitingList(ctx.tenantId, now),
    // Clinicians, plus the nurses who hold nurse-led procedure sessions.
    listStaff(ctx.tenantId, { kind: "PROCEDURE" }),
    getWorkingHours(ctx.tenantId),
  ]);

  const todayKey = dateKeyInTz(now, timezone);
  const days = Array.from({ length: dayCount }, (_, i) => {
    const day = addDays(rangeStart, i, timezone);
    const key = dateKeyInTz(day, timezone);
    return {
      key,
      // Today is said in words, not only by its colour.
      label: key === todayKey ? `Today ${formatDateInTz(day, timezone, { day: "2-digit", month: "short" })}` : clinicDayLabel(day, timezone),
    };
  });

  const step = dayCount;
  const rangeLabel =
    view === "week"
      ? `${formatDateInTz(rangeStart, timezone, { day: "2-digit", month: "short" })} – ${formatDateInTz(rangeEnd, timezone)}`
      : view === "list"
        ? formatDateInTz(monthStart, timezone, { month: "long", year: "numeric" })
        : formatDateInTz(anchor, timezone, { weekday: "long", day: "2-digit", month: "long", year: "numeric" });

  return (
    <AppointmentCalendar
      view={view}
      timezone={timezone}
      now={now.toISOString()}
      anchorKey={anchorKey}
      todayKey={todayKey}
      rangeLabel={rangeLabel}
      days={days}
      appointments={await withDepositsDue(ctx.tenantId, ctx.role, await withPatientBalances(ctx.tenantId, ctx.role, appointments.map(toAppointmentDTO)), now)}
      waiting={waiting.map((w) => ({
        ...toAppointmentDTO({ ...w, patient: { id: w.patient.id, fullName: w.patient.fullName } }),
        phone: w.patient.phone ?? w.patient.whatsapp,
        waitingSince: w.waitingSince.toISOString(),
      }))}
      waitingCount={waitingCount}
      doctors={doctors}
      hours={hours}
      doctorId={doctorFilter ?? ""}
      nav={{
        prev: dateKeyInTz(view === "list" ? prevMonth : addDays(anchor, -step, timezone), timezone),
        next: dateKeyInTz(view === "list" ? nextMonth : addDays(anchor, step, timezone), timezone),
        today: dateKeyInTz(now, timezone),
      }}
      canWrite={can(ctx.role, "appointments:write")}
      canPay={can(ctx.role, "payments:write")}
      canManage={can(ctx.role, "users:manage")}
      userId={ctx.userId}
    />
  );
}
