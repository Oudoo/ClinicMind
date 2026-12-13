"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/primitives";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { KIND_CHIP, STATUS_FILL, visitType } from "@/modules/appointments/status-colors";
import { STATUS_LABEL, type AppointmentKind, type AppointmentStatus } from "@/modules/appointments/transitions";
import { AppointmentStatusBadge } from "./appointment-status";
import { AppointmentStatusDialog } from "./appointment-status-dialog";

/** One booking of the patient, with its dates already written on the clinic clock by the page. */
export interface PatientBookingRow {
  id: string;
  startsAt: string;
  endsAt: string;
  /** "13 Dec 2026" and "10:00 – 10:30". */
  day: string;
  time: string;
  status: AppointmentStatus;
  kind: AppointmentKind;
  reason: string | null;
  room: string | null;
  doctorName: string | null;
  cancelReason: string | null;
  /** Who booked it and when; `by` is null when the booking carries no name (an import, an online booking). */
  created: { by: string | null; on: string };
  /** The last change after the booking was made: who (null when no name was recorded), when and what. Null when nothing changed since. */
  updated: { by: string | null; on: string; what: string } | null;
}

/**
 * A patient's appointments: the one before and the one ahead side by side, then every booking
 * they ever had, newest first, each with who made it and who changed it last. The pencil opens
 * the statuses the booking may be given (for those who may change the book).
 */
export function PatientAppointments({
  rows,
  previousId,
  nextId,
  patientName,
  timezone,
  now,
  canWrite,
}: {
  rows: PatientBookingRow[];
  previousId: string | null;
  nextId: string | null;
  patientName: string;
  timezone: string;
  now: string;
  canWrite: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [edit, setEdit] = useState<{ id: string; at: Date } | null>(null);
  // The server's clock carried forward to the moment the form opens: a page left open still knows a visit has started.
  const offset = useRef(0);
  useEffect(() => {
    offset.current = new Date(now).getTime() - Date.now();
  }, [now]);
  const setEditId = (id: string | null) => setEdit(id ? { id, at: new Date(Date.now() + offset.current) } : null);
  const editing = edit ? (rows.find((r) => r.id === edit.id) ?? null) : null;
  const previous = rows.find((r) => r.id === previousId) ?? null;
  const next = rows.find((r) => r.id === nextId) ?? null;

  return (
    <div className="space-y-3">
      {/* The appointment before and the one ahead. */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="patient-prev-next">
        <Neighbour label="Previous appointment" row={previous} empty="No earlier appointment" canWrite={canWrite} onEdit={setEditId} />
        <Neighbour label="Upcoming appointment" row={next} empty="None booked" canWrite={canWrite} onEdit={setEditId} />
      </div>

      {rows.length ? (
        <Card className="overflow-hidden p-0">
          <Table data-testid="patient-appointments">
            <THead>
              <TR className="hover:bg-transparent">
                <TH>Day</TH>
                <TH>Status</TH>
                <TH className="hidden sm:table-cell">Doctor</TH>
                <TH className="hidden xl:table-cell">Room</TH>
                <TH>Type</TH>
                <TH className="hidden md:table-cell">Created by</TH>
                <TH className="hidden md:table-cell">Last updated by</TH>
                {canWrite ? <TH className="w-px text-right">Status</TH> : null}
              </TR>
            </THead>
            <TBody>
              {rows.map((b) => (
                <TR key={b.id}>
                  <TD className="whitespace-nowrap tabular-nums">
                    {b.day}
                    <span className="block text-xs text-muted-foreground">{b.time}</span>
                    {b.id === nextId ? <span className="mt-0.5 block text-[0.6875rem] font-medium text-accent">Upcoming</span> : b.id === previousId ? <span className="mt-0.5 block text-[0.6875rem] font-medium text-muted-foreground">Previous</span> : null}
                  </TD>
                  <TD>
                    <AppointmentStatusBadge status={b.status} />
                    {b.cancelReason ? (
                      <span className="mt-0.5 block max-w-[14rem] truncate text-xs text-muted-foreground" title={b.cancelReason}>
                        {b.cancelReason}
                      </span>
                    ) : null}
                    {/* On a phone the two "by" columns are folded under the status. */}
                    <span className="mt-1 block text-xs text-muted-foreground md:hidden">
                      Created by {b.created.by ?? "not recorded"}
                      {b.updated ? ` · last updated by ${b.updated.by}` : ""}
                    </span>
                  </TD>
                  <TD className="hidden sm:table-cell">{b.doctorName ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-medium">{b.doctorName}</span> : <span className="text-muted-foreground">—</span>}</TD>
                  <TD className="hidden text-muted-foreground xl:table-cell">{b.room ?? "—"}</TD>
                  <TD>
                    <span className={cn("inline-block max-w-[14rem] truncate rounded px-1.5 py-0.5 align-middle text-xs font-medium", KIND_CHIP[b.kind])} dir="auto">
                      {visitType(b)}
                    </span>
                  </TD>
                  <TD className="hidden md:table-cell">
                    <Who by={b.created.by} on={b.created.on} />
                  </TD>
                  <TD className="hidden md:table-cell">
                    {b.updated ? <Who by={b.updated.by} on={b.updated.on} what={b.updated.what} /> : <span className="text-xs text-muted-foreground">No change since it was booked</span>}
                  </TD>
                  {canWrite ? (
                    <TD className="text-right">
                      <Button type="button" variant="outline" size="sm" onClick={() => setEditId(b.id)} aria-label={`Edit status of the appointment on ${b.day}`}>
                        <Pencil />
                        Edit
                      </Button>
                    </TD>
                  ) : null}
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      ) : (
        <EmptyState title="No appointment yet" hint="Bookings made for this patient appear here." />
      )}

      {editing ? (
        <AppointmentStatusDialog
          key={editing.id}
          appointment={{ id: editing.id, status: editing.status, startsAt: editing.startsAt, endsAt: editing.endsAt, patientName, doctorName: editing.doctorName }}
          timezone={timezone}
          now={edit?.at ?? new Date(now)}
          onOpenChange={(open) => {
            if (!open) setEditId(null);
          }}
          onDone={(status) => {
            setEditId(null);
            toast({ title: `${patientName} · ${STATUS_LABEL[status]}`, tone: "success" });
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function Who({ by, on, what }: { by: string | null; on: string; what?: string }) {
  return (
    <span className="block text-sm">
      {by ?? <span className="text-muted-foreground">Not recorded</span>}
      <span className="block whitespace-nowrap text-xs tabular-nums text-muted-foreground">
        {on}
        {what ? ` · ${what}` : ""}
      </span>
    </span>
  );
}

/** The appointment before, or the one ahead, as a card. */
function Neighbour({ label, row, empty, canWrite, onEdit }: { label: string; row: PatientBookingRow | null; empty: string; canWrite: boolean; onEdit: (id: string) => void }) {
  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3">
      <p className="data-label">{label}</p>
      {row ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1">
            <p className="text-[0.9375rem] font-medium tabular-nums">
              {row.day} <span className="font-normal text-muted-foreground">· {row.time}</span>
            </p>
            <p className="mt-0.5 truncate text-sm text-muted-foreground" dir="auto">
              {[visitType(row), row.doctorName, row.room].filter(Boolean).join(" · ")}
            </p>
          </div>
          <span className={cn("inline-flex h-6 items-center rounded-md px-2 text-xs font-medium", STATUS_FILL[row.status])}>{STATUS_LABEL[row.status]}</span>
          {canWrite ? (
            <Button type="button" variant="outline" size="sm" onClick={() => onEdit(row.id)} aria-label={`Edit status of the ${label.toLowerCase()}`}>
              <Pencil />
              Edit
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">{empty}</p>
      )}
    </div>
  );
}
