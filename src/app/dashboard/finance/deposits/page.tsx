import type { Metadata } from "next";
import Link from "next/link";
import { Phone } from "lucide-react";
import { getActingContext } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { dateKeyInTz, formatDateInTz, formatTimeInTz } from "@/lib/time";
import { formatNumber } from "@/lib/utils";
import { SOON_DAYS, listDepositsToCollect, type DepositToCollect } from "@/modules/appointments/deposits";
import { readReminderSettings } from "@/modules/messaging/reminder-settings";
import { Badge, Bento, Card, EmptyState, Metric, SectionTitle } from "@/components/ui/primitives";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { NotForRole } from "@/components/clinicmind/report-shared";
import { RemindDepositButton, TakeDepositButton } from "@/components/clinicmind/deposit-actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Deposits to collect" };

const DAY_MS = 24 * 60 * 60 * 1000;
const BLOCKED: Record<NonNullable<DepositToCollect["blocked"]>, { label: string; reason: string }> = {
  no_consent: { label: "No reminders", reason: "The patient asked for no reminders: call instead" },
  no_number: { label: "No number", reason: "No WhatsApp or phone number on file" },
};

/** "Today", "Tomorrow", "In 5 days": how close the visit is, on the clinic's calendar. */
function inDays(startsAt: Date, now: Date, timezone: string): string {
  const key = (d: Date) => Date.parse(`${dateKeyInTz(d, timezone)}T00:00:00Z`);
  const days = Math.round((key(startsAt) - key(now)) / DAY_MS);
  return days <= 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`;
}

/**
 * `/dashboard/finance/deposits` — upcoming appointments whose service asks
 * for a deposit that is not paid in full yet, the soonest first, for whoever
 * takes payments (`payments:write`). Nothing here is stored: a deposit
 * recorded for the appointment takes it off the list. Each row says what was
 * asked, what is paid and what is due, when the patient was last asked and
 * how that went (with no WhatsApp channel connected it says so), and offers
 * the payment form filled in as that deposit and a reminder now.
 */
export default async function DepositsPage() {
  const ctx = await getActingContext();
  if (!ctx) return null;
  if (!can(ctx.role, "payments:write")) {
    return <NotForRole title="Not available for your role" hint="Deposits are collected by the front desk and the clinic owner." />;
  }
  const now = new Date();
  const [list, settings] = await Promise.all([listDepositsToCollect(ctx.tenantId, now), readReminderSettings(ctx.tenantId)]);
  const { timezone } = list;
  const sentOn = (at: Date) => `${formatDateInTz(at, timezone, { day: "numeric", month: "short" })}, ${formatTimeInTz(at, timezone)}`;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

  return (
    <div className="space-y-6">
      <SectionTitle
        title="Deposits to collect"
        description={
          settings.depositRequests
            ? `Upcoming appointments whose service needs a deposit that is not paid in full. The patient is asked on WhatsApp when the appointment is booked and again ${plural(settings.depositReminderDays, "day")} before it. Once the deposit is recorded, the appointment leaves this list.`
            : "Upcoming appointments whose service needs a deposit that is not paid in full. Asking patients on WhatsApp is switched off (Settings, Reminders), so ask them yourself. Once the deposit is recorded, the appointment leaves this list."
        }
      />

      <Bento>
        <Metric label="Deposits to collect" value={formatNumber(list.count)} hint={list.count ? `On ${plural(list.count, "upcoming appointment")}` : "Nothing to collect"} />
        <Metric label="Total due · EGP" value={formatNumber(list.totalDue)} hint="What is still missing, part payments taken off" />
        <Metric label={`In the next ${SOON_DAYS} days`} value={formatNumber(list.soon)} hint={list.soon ? "Collect these first" : "None this close"} tone={list.soon ? "warning" : "default"} />
      </Bento>

      <Card className="overflow-hidden p-0">
        {list.rows.length ? (
          <Table aria-label="Deposits to collect" data-testid="deposits-table">
            <THead>
              <TR className="hover:bg-transparent">
                <TH>Patient</TH>
                <TH className="hidden md:table-cell">Service</TH>
                <TH>Appointment</TH>
                <TH className="hidden text-right lg:table-cell">Asked</TH>
                <TH className="hidden text-right lg:table-cell">Paid</TH>
                <TH className="hidden text-right sm:table-cell">Due · EGP</TH>
                <TH className="hidden xl:table-cell">Last reminded</TH>
                <TH className="hidden text-right sm:table-cell">Actions</TH>
              </TR>
            </THead>
            <TBody>
              {list.rows.map((r) => {
                const soon = r.startsAt.getTime() - now.getTime() <= SOON_DAYS * DAY_MS;
                const actions = (
                  <>
                    <TakeDepositButton appointmentId={r.appointmentId} procedureId={r.procedureId} patient={{ id: r.patient.id, fullName: r.patient.fullName }} due={r.due} timezone={timezone} />
                    <RemindDepositButton
                      appointmentId={r.appointmentId}
                      patientName={r.patient.fullName}
                      blocked={r.blocked ? BLOCKED[r.blocked] : null}
                      again={r.remindAgainAt ? formatTimeInTz(r.remindAgainAt, timezone) : null}
                    />
                  </>
                );
                const reminded = (
                  <>
                    {r.lastMessage ? (
                      <>
                        <span className="whitespace-nowrap">{sentOn(r.lastMessage.at)}</span>
                        {r.lastMessage.delivery === "LOGGED" ? (
                          <span className="block whitespace-nowrap text-warning" title="No WhatsApp channel is connected. The message is written on the patient's conversation for you to send.">
                            Not sent: no channel
                          </span>
                        ) : r.lastMessage.delivery === "FAILED" ? (
                          <span className="block whitespace-nowrap text-danger">Not sent: WhatsApp refused it</span>
                        ) : (
                          <span className="block">{r.lastMessage.byStaff ? "Sent by the desk" : "Sent automatically"}</span>
                        )}
                      </>
                    ) : (
                      "Not yet"
                    )}
                    {r.blocked ? <span className="block">{r.blocked === "no_consent" ? "No reminders (asked)" : "No number on file"}</span> : null}
                  </>
                );
                return (
                  <TR key={r.appointmentId}>
                    <TD>
                      <Link href={`/dashboard/patients/${r.patient.id}`} className="font-medium text-accent hover:underline">
                        {r.patient.fullName}
                      </Link>
                      {r.patient.phone ? (
                        <a href={`tel:${r.patient.phone.replace(/\s+/g, "")}`} className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground hover:text-accent hover:underline" dir="ltr">
                          <Phone className="h-3 w-3" aria-hidden="true" />
                          <span className="sr-only">Call </span>
                          {r.patient.phone}
                        </a>
                      ) : (
                        <span className="mt-0.5 block text-xs text-muted-foreground">No phone on file</span>
                      )}
                      <div className="mt-0.5 text-xs text-muted-foreground md:hidden" dir="auto">
                        {r.service}
                      </div>
                      {/* On a phone the money columns do not fit: what is due stands under the name. */}
                      <div className="mt-1 text-sm tabular-nums sm:hidden">
                        <span className="font-medium">Due {formatNumber(r.due)} EGP</span>
                        {r.paid ? <span className="text-xs text-muted-foreground"> · {formatNumber(r.paid)} of {formatNumber(r.asked)} paid</span> : null}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground xl:hidden">{reminded}</div>
                      <div className="mt-2 flex flex-wrap gap-1 sm:hidden">{actions}</div>
                    </TD>
                    <TD className="hidden md:table-cell" dir="auto">
                      {r.service}
                      {r.doctorName ? <span className="block text-xs text-muted-foreground">{r.doctorName}</span> : null}
                    </TD>
                    <TD className="whitespace-nowrap tabular-nums">
                      {formatDateInTz(r.startsAt, timezone, { weekday: "short", day: "2-digit", month: "short" })}
                      <span className="block text-xs text-muted-foreground">
                        {formatTimeInTz(r.startsAt, timezone)} · <span className={soon ? "font-medium text-warning" : undefined}>{inDays(r.startsAt, now, timezone)}</span>
                      </span>
                    </TD>
                    <TD className="hidden whitespace-nowrap text-right tabular-nums lg:table-cell">{formatNumber(r.asked)}</TD>
                    <TD className="hidden whitespace-nowrap text-right tabular-nums lg:table-cell">{r.paid ? formatNumber(r.paid) : <span className="text-muted-foreground">0</span>}</TD>
                    <TD className="hidden whitespace-nowrap text-right sm:table-cell">
                      <span className="font-medium tabular-nums">{formatNumber(r.due)}</span>
                      {r.paid ? (
                        <span className="mt-0.5 block">
                          <Badge tone="warning">Part paid</Badge>
                        </span>
                      ) : null}
                    </TD>
                    <TD className="hidden text-xs text-muted-foreground xl:table-cell">{reminded}</TD>
                    <TD className="hidden text-right sm:table-cell">
                      <div className="flex flex-col items-end gap-1">{actions}</div>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        ) : (
          <div className="p-6">
            <EmptyState
              title="No deposit to collect"
              hint="An appointment shows here when its service asks for a deposit (set on the service in Settings, Services) and the deposit is not recorded in full. Choose the service when you book."
            />
          </div>
        )}
      </Card>
    </div>
  );
}
