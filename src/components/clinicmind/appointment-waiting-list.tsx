"use client";

import Link from "next/link";
import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/primitives";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatDateInTz, formatTimeInTz } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { WaitingEntryDTO } from "@/modules/appointments/dto";
import { KIND_CHIP, visitType } from "@/modules/appointments/status-colors";

/** Someone who has waited longer than this is counted apart, so the desk sees who to call first. */
export const LONG_WAIT_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Today", "1 day", "9 days": whole days on the list. */
export function waitedWords(since: string, now: Date): string {
  const days = Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / DAY_MS));
  return days === 0 ? "Today" : days === 1 ? "1 day" : `${days} days`;
}

const waitedLong = (since: string, now: Date) => now.getTime() - new Date(since).getTime() > LONG_WAIT_DAYS * DAY_MS;

/**
 * The calendar's waiting list: everyone waiting for a time from today on, whoever asked first
 * at the top. Each row says who, how to reach them, what for, the time they would like and how
 * long they have waited; the desk books them into a free time or takes them off the list.
 */
export function AppointmentWaitingList({
  entries,
  timezone,
  now,
  canWrite,
  filtered,
  onBook,
  onRemove,
}: {
  entries: WaitingEntryDTO[];
  timezone: string;
  now: Date;
  canWrite: boolean;
  /** A doctor is chosen in the bar: the empty state says so. */
  filtered: boolean;
  onBook: (entry: WaitingEntryDTO) => void;
  onRemove: (entry: WaitingEntryDTO) => void;
}) {
  const long = entries.filter((e) => waitedLong(e.waitingSince, now)).length;
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-3" data-testid="waiting-counters">
        {(
          [
            ["Waiting now", entries.length, "border-t-st-waitlist"],
            [`Waiting more than ${LONG_WAIT_DAYS} days`, long, long ? "border-t-warning" : "border-t-border"],
          ] as const
        ).map(([label, n, edge]) => (
          <div key={label} className={cn("rounded-lg border border-border border-t-2 bg-card px-4 py-3 text-center", edge)}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-2xl font-medium tabular-nums">{n}</dd>
          </div>
        ))}
      </dl>

      {entries.length ? (
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <Table data-testid="waiting-list">
            <THead>
              <TR className="hover:bg-transparent">
                <TH>Patient</TH>
                <TH className="hidden md:table-cell">Doctor</TH>
                <TH className="hidden sm:table-cell">Visit</TH>
                <TH>Time they want</TH>
                <TH>Waiting</TH>
                <TH className="hidden lg:table-cell">Note</TH>
                {canWrite ? <TH className="text-right">Actions</TH> : null}
              </TR>
            </THead>
            <TBody>
              {entries.map((e) => {
                const start = new Date(e.startsAt);
                const isLong = waitedLong(e.waitingSince, now);
                return (
                  <TR key={e.id}>
                    <TD>
                      <Link href={`/dashboard/patients/${e.patientId}`} className="font-medium text-accent hover:underline">
                        {e.patient.fullName}
                      </Link>
                      {e.phone ? (
                        <a href={`tel:${e.phone.replace(/\s+/g, "")}`} className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground hover:text-accent hover:underline" dir="ltr">
                          <Phone className="h-3 w-3" aria-hidden="true" />
                          <span className="sr-only">Call </span>
                          {e.phone}
                        </a>
                      ) : (
                        <span className="mt-0.5 block text-xs text-muted-foreground">No phone on file</span>
                      )}
                    </TD>
                    <TD className="hidden md:table-cell">{e.doctor ? <span className="whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs font-medium">{e.doctor.fullName}</span> : <span className="text-muted-foreground">Any doctor</span>}</TD>
                    <TD className="hidden sm:table-cell">
                      <span className={cn("inline-block max-w-[14rem] truncate rounded px-1.5 py-0.5 align-middle text-xs font-medium", KIND_CHIP[e.kind])} dir="auto">
                        {visitType(e)}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap tabular-nums">
                      {formatDateInTz(start, timezone, { weekday: "short", day: "2-digit", month: "short" })}
                      <span className="block text-xs text-muted-foreground">
                        {formatTimeInTz(start, timezone)} – {formatTimeInTz(new Date(e.endsAt), timezone)}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap">
                      <span className={cn("tabular-nums", isLong && "font-medium text-warning")}>{waitedWords(e.waitingSince, now)}</span>
                      <span className="block text-xs text-muted-foreground">since {formatDateInTz(new Date(e.waitingSince), timezone, { day: "2-digit", month: "short" })}</span>
                    </TD>
                    <TD className="hidden max-w-[16rem] text-muted-foreground lg:table-cell" dir="auto">
                      {e.notes ?? ""}
                    </TD>
                    {canWrite ? (
                      <TD>
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <Button type="button" variant="success" size="sm" onClick={() => onBook(e)}>
                            Book
                          </Button>
                          <Button type="button" variant="danger-outline" size="sm" onClick={() => onRemove(e)}>
                            Remove from the list
                          </Button>
                        </div>
                      </TD>
                    ) : null}
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </div>
      ) : (
        <EmptyState
          title={filtered ? "Nobody is waiting for this doctor" : "Nobody is on the waiting list"}
          hint={'To put someone on it, press "New appointment" and tick "Add to the waiting list". A patient also lands here when the time they ask for is taken and you choose "Add to waitlist".'}
        />
      )}
    </div>
  );
}
