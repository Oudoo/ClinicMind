"use client";

import { zonedParts } from "@/lib/time";
import { cn, formatNumber } from "@/lib/utils";
import type { AppointmentDTO } from "@/modules/appointments/dto";
import { KIND_CHIP, STATUS_FILL, statusWords, visitType, visualStatus } from "@/modules/appointments/status-colors";
import type { WorkingHours } from "@/modules/appointments/transitions";

export interface GridColumn {
  /** A doctor's id or a room's name; "" is the column of bookings without one. */
  key: string;
  label: string;
}

/** Height of half an hour, in pixels: an hour's visit has room for a name, the time and two chips. */
const HALF_HOUR = 60;
const PX_PER_MINUTE = HALF_HOUR / 30;
/** A block is never shorter than this, so a 5-minute booking can still be read and pressed. */
const MIN_BLOCK = 26;

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** "1:30 pm" from minutes after midnight, written by hand so the server and the browser agree. */
export function clockLabel(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

interface Placed {
  appointment: AppointmentDTO;
  start: number;
  end: number;
  lane: number;
  lanes: number;
}

/** Bookings of one column that overlap share its width side by side, like the paper book. */
function place(list: { appointment: AppointmentDTO; start: number; end: number }[]): Placed[] {
  const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end);
  const placed: Placed[] = [];
  let cluster: Placed[] = [];
  let clusterEnd = -1;
  const close = () => {
    const lanes = Math.max(1, ...cluster.map((p) => p.lane + 1));
    for (const p of cluster) p.lanes = lanes;
    placed.push(...cluster);
    cluster = [];
  };
  for (const item of sorted) {
    if (cluster.length && item.start >= clusterEnd) close();
    const taken = new Set(cluster.filter((p) => p.end > item.start).map((p) => p.lane));
    let lane = 0;
    while (taken.has(lane)) lane += 1;
    cluster.push({ ...item, lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, item.end);
  }
  if (cluster.length) close();
  return placed;
}

/**
 * One day as a time grid: a column per doctor (or per room), half-hour rows, and every booking a
 * block in the colour of its status, as tall as it is long. Pressing a block opens the booking;
 * pressing an empty slot starts a new one at that time in that column.
 */
export function AppointmentDayGrid({
  appointments,
  columns,
  columnOf,
  timezone,
  hours,
  now,
  isToday,
  showDoctor,
  onOpen,
  onCreate,
}: {
  appointments: AppointmentDTO[];
  columns: GridColumn[];
  columnOf: (appointment: AppointmentDTO) => string;
  timezone: string;
  hours: WorkingHours;
  now: Date;
  isToday: boolean;
  /** Blocks name the doctor (the columns are rooms) rather than the room. */
  showDoctor: boolean;
  onOpen: (appointment: AppointmentDTO) => void;
  /** Start a booking at `time` (`HH:mm`) in the column `key`; absent for people who cannot book. */
  onCreate?: (time: string, columnKey: string) => void;
}) {
  const timed = appointments.map((appointment) => {
    const s = zonedParts(new Date(appointment.startsAt), timezone);
    const start = s.hour * 60 + s.minute;
    const length = Math.max(5, Math.round((new Date(appointment.endsAt).getTime() - new Date(appointment.startsAt).getTime()) / 60_000));
    return { appointment, start, end: Math.min(24 * 60, start + length) };
  });

  // The opening hours, widened to whole hours and to anything booked outside them.
  const from = Math.floor(Math.min(minutesOf(hours.start), ...timed.map((t) => t.start)) / 60) * 60;
  const to = Math.ceil(Math.max(minutesOf(hours.end), ...timed.map((t) => t.end)) / 60) * 60;
  const slots = Array.from({ length: Math.max(2, (to - from) / 30) }, (_, i) => from + i * 30);
  const height = slots.length * HALF_HOUR;

  const nowParts = zonedParts(now, timezone);
  const nowMinutes = nowParts.hour * 60 + nowParts.minute;
  const nowTop = isToday && nowMinutes >= from && nowMinutes <= to ? (nowMinutes - from) * PX_PER_MINUTE : null;

  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card shadow-[0_1px_2px_rgba(26,32,44,0.04)]" data-testid="day-grid">
      <div className="grid min-w-max" style={{ gridTemplateColumns: `4.75rem repeat(${columns.length}, minmax(11rem, 1fr))` }}>
        {/* The column names stay in view while the day scrolls under them. */}
        <div className="sticky top-0 z-20 border-b border-border bg-card" />
        {columns.map((c) => (
          <div key={c.key} className="sticky top-0 z-20 truncate border-b border-l border-border bg-card px-2 py-2 text-center text-sm font-medium" title={c.label}>
            {c.label}
          </div>
        ))}

        <div className="relative" style={{ height }} aria-hidden="true">
          {slots.map((minute, i) => (
            <div key={minute} className="absolute inset-x-0 px-2 pt-1 text-xs tabular-nums text-muted-foreground" style={{ top: i * HALF_HOUR }}>
              {clockLabel(minute)}
            </div>
          ))}
        </div>

        {columns.map((column) => {
          const placed = place(timed.filter((t) => columnOf(t.appointment) === column.key));
          return (
            <div key={column.key} className="relative border-l border-border" style={{ height }} role="group" aria-label={column.label}>
              {slots.map((minute, i) =>
                onCreate ? (
                  <button
                    key={minute}
                    type="button"
                    onClick={() => onCreate(hhmm(minute), column.key)}
                    aria-label={`Book ${clockLabel(minute)}, ${column.label}`}
                    className={cn("absolute inset-x-0 border-t border-border transition-colors hover:bg-accent-muted focus-visible:bg-accent-muted focus-visible:outline-none", i % 2 === 1 && "border-dashed border-border/60")}
                    style={{ top: i * HALF_HOUR, height: HALF_HOUR }}
                  />
                ) : (
                  <div key={minute} className={cn("absolute inset-x-0 border-t border-border", i % 2 === 1 && "border-dashed border-border/60")} style={{ top: i * HALF_HOUR, height: HALF_HOUR }} />
                ),
              )}

              {placed.map(({ appointment, start, end, lane, lanes }) => {
                const status = visualStatus(appointment, now);
                const blockHeight = Math.max(MIN_BLOCK, (end - start) * PX_PER_MINUTE - 2);
                const tall = blockHeight >= 84;
                const roomy = blockHeight >= 46;
                const type = visitType(appointment);
                const who = showDoctor ? appointment.doctor?.fullName : appointment.room;
                const words = statusWords(appointment, now);
                // A deposit still to pay is said on the block too, so the desk sees it without opening the booking.
                const deposit = appointment.depositDue ? `Deposit due ${formatNumber(appointment.depositDue)} EGP` : null;
                // With its amount where a third line has the room for it, in two words on a shorter block.
                const depositChip = deposit ? (
                  <span className="shrink-0 rounded bg-white px-1.5 py-px text-[0.6875rem] font-medium leading-4 text-neutral-900" data-testid="block-deposit">
                    {tall ? deposit : "Deposit due"}
                  </span>
                ) : null;
                const label = [`${clockLabel(start)} to ${clockLabel(end)}`, appointment.patient.fullName, words, deposit].filter(Boolean).join(", ");
                return (
                  <button
                    key={appointment.id}
                    type="button"
                    onClick={() => onOpen(appointment)}
                    aria-label={label}
                    title={[`${clockLabel(start)} – ${clockLabel(end)}`, appointment.patient.fullName, words, deposit, type, appointment.doctor?.fullName, appointment.room].filter(Boolean).join("\n")}
                    className={cn(
                      "absolute z-10 flex flex-col items-start gap-1 overflow-hidden rounded-md px-2 py-1 text-left shadow-sm ring-1 ring-black/10 transition-[filter,box-shadow] hover:z-[15] hover:brightness-110 hover:shadow-md focus-visible:z-[15] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground",
                      STATUS_FILL[status],
                    )}
                    style={{
                      top: (start - from) * PX_PER_MINUTE + 1,
                      height: blockHeight,
                      left: `calc(${(lane / lanes) * 100}% + 2px)`,
                      width: `calc(${100 / lanes}% - 4px)`,
                    }}
                  >
                    {/* The status in words on every block: two shades of one colour are not told apart at a glance. */}
                    <span className="flex w-full min-w-0 items-center gap-1.5 text-sm font-medium leading-5">
                      <span className="min-w-0 truncate">{appointment.patient.fullName}</span>
                      {/* A short booking has no second line: its time and status go on the first. */}
                      {roomy ? null : (
                        <>
                          <span className="shrink-0 text-xs font-normal tabular-nums text-white/90">{clockLabel(start)}</span>
                          <span className="shrink-0 rounded bg-black/25 px-1.5 py-px text-[0.6875rem] leading-4" data-testid="block-status">{words}</span>
                          {depositChip}
                        </>
                      )}
                    </span>
                    {roomy ? (
                      <span className="flex w-full min-w-0 items-center gap-1 text-xs leading-4 text-white/90">
                        <span className="shrink-0 tabular-nums">{clockLabel(start)}</span>
                        <span className="shrink-0 rounded bg-black/25 px-1.5 py-px text-[0.6875rem] font-medium text-white" data-testid="block-status">{words}</span>
                        {/* Two lines only: the deposit takes the place of the doctor or room, which the tooltip and the booking's panel still say. */}
                        {tall ? null : depositChip}
                        {who && (tall || !depositChip) ? <span className="truncate rounded bg-black/25 px-1.5 py-px font-medium text-white">{who}</span> : null}
                      </span>
                    ) : null}
                    {tall ? (
                      <span className="flex w-full min-w-0 items-center gap-1">
                        <span className={cn("min-w-0 truncate rounded px-1.5 py-px text-xs font-medium leading-4", KIND_CHIP[appointment.kind])} dir="auto">
                          {type}
                        </span>
                        {depositChip}
                      </span>
                    ) : null}
                  </button>
                );
              })}

              {nowTop !== null ? <div className="pointer-events-none absolute inset-x-0 z-[16] border-t-2 border-danger" style={{ top: nowTop }} aria-hidden="true" /> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
