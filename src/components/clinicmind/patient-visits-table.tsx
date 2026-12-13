import type { ConsultationStatus } from "@prisma/client";
import { Badge, EmptyState } from "@/components/ui/primitives";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatDate, formatTime, humanize } from "@/lib/utils";
import { formatDateInTz, formatTimeInTz } from "@/lib/time";
import { SignedMark } from "@/components/clinicmind/signed-mark";
import type { BadgeTone } from "@/components/clinicmind/patient-shared";

/** One row of the "Visits & consultations" tab: a visit, or a consultation not (yet) signed into one. */
export interface VisitRow {
  id: string;
  kind: "visit" | "consultation";
  date: Date;
  doctor: string | null;
  summary: string | null;
  status: ConsultationStatus | null;
}

const STATUS_TONE: Record<ConsultationStatus, BadgeTone> = {
  RECORDING: "accent",
  TRANSCRIBING: "accent",
  EXTRACTING: "accent",
  PENDING_REVIEW: "warning",
  SIGNED: "success",
  DISCARDED: "default",
};

function excerpt(text: string | null, max = 140): string | null {
  if (!text) return null;
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** Read-only table of visits and consultations. Server component; wrap in a padding-less Card. */
/** `timezone`: the clinic's zone. This renders on the server, whose clock is UTC, so without it times are off by the clinic's offset. */
export function PatientVisitsTable({ rows, timezone }: { rows: VisitRow[]; timezone?: string }) {
  if (!rows.length) {
    return (
      <div className="p-6">
        <EmptyState
          title="No visits yet"
          hint="Signed consultations create visits; pending ones are listed here too."
        />
      </div>
    );
  }
  return (
    <Table>
      <THead>
        <TR className="hover:bg-transparent">
          <TH>Date</TH>
          <TH>Doctor</TH>
          <TH>Summary</TH>
          <TH>Status</TH>
        </TR>
      </THead>
      <TBody>
        {rows.map((row) => (
          <TR key={row.id}>
            <TD className="whitespace-nowrap text-xs tabular-nums">
              {timezone ? formatDateInTz(new Date(row.date), timezone) : formatDate(row.date)}{" "}
              <span className="text-muted-foreground">{timezone ? formatTimeInTz(new Date(row.date), timezone) : formatTime(row.date)}</span>
            </TD>
            <TD className="whitespace-nowrap text-sm">{row.doctor ?? <span className="text-muted-foreground">—</span>}</TD>
            <TD className="min-w-[16rem] max-w-md text-sm text-muted-foreground">
              {excerpt(row.summary) ?? <span className="text-muted-foreground">No summary</span>}
            </TD>
            <TD>
              {row.status === "SIGNED" || !row.status ? (
                <SignedMark by={row.doctor} />
              ) : (
                <Badge tone={STATUS_TONE[row.status]}>{humanize(row.status)}</Badge>
              )}
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}
