import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Archive, ArrowLeft, Mail, MessageCircle, Phone, ScrollText, Users } from "lucide-react";
import { db, withTenant } from "@/lib/db";
import { getActingContext } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { clientIp, userAgent } from "@/lib/auth/request";
import { getPatient, historyLists, patientReadAccess } from "@/modules/patients/service";
import { auditHref } from "@/modules/audit/query";
import { recordPatientView } from "@/modules/audit/views";
import { ageFrom, cn, formatCalendarDate, formatNumber, initials } from "@/lib/utils";
import { formatDateInTz, formatTimeInTz } from "@/lib/time";
import { STATUS_FILL } from "@/modules/appointments/status-colors";
import { Badge, Card, EmptyState, SectionTitle } from "@/components/ui/primitives";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AppointmentStatusBadge } from "@/components/clinicmind/appointment-status";
import { PatientHeaderActions } from "@/components/clinicmind/patient-actions";
import { MedicalHistoryEditor } from "@/components/clinicmind/patient-history-editor";
import { PatientTimeline } from "@/components/clinicmind/patient-timeline";
import { PatientVisitsTable, type VisitRow } from "@/components/clinicmind/patient-visits-table";
import { PatientNextAppointment } from "@/components/clinicmind/patient-next-appointment";
import { PatientRecalls } from "@/components/clinicmind/patient-recalls";
import { PatientConciergeCard } from "@/components/clinicmind/patient-concierge-card";
import { PatientFinanceCard } from "@/components/clinicmind/patient-finance-card";
import { PatientQuotesCard } from "@/components/clinicmind/patient-quotes-card";
import { PatientInstalmentsCard } from "@/components/clinicmind/patient-instalments-card";
import { PatientLabCard } from "@/components/clinicmind/patient-lab-card";
import { PatientInsuranceCard } from "@/components/clinicmind/patient-insurance-card";
import { PatientLeadCard } from "@/components/clinicmind/patient-lead-card";
import { PatientIntakeCard } from "@/components/clinicmind/patient-intake-card";
import { PatientAccount } from "@/components/clinicmind/patient-account";
import { PatientAppointments, type PatientBookingRow } from "@/components/clinicmind/patient-appointments";
import { lastChangesOf } from "@/modules/appointments/history";
import { readHiddenModules } from "@/modules/clinic-modules/service";
import { BalanceChip } from "@/components/clinicmind/patient-balance";
import { accountPosition, canSeeAccounts, patientBalances } from "@/modules/finance/ledger";
import { getHousehold } from "@/modules/finance/household";
import { getTenantTimezone } from "@/modules/appointments/service";
import { LIVE_STATUSES, STATUS_LABEL } from "@/modules/appointments/transitions";
import { pregnancyLine } from "@/modules/patients/pregnancy";
import { weightLine } from "@/modules/patients/weight";
import { GENDER_LABELS, languageLabel, patientFormValues } from "@/components/clinicmind/patient-shared";

export const dynamic = "force-dynamic";

/** The "Next appointment" card shows the next live booking and three more after it. */
const SHOWN_BY_NEXT_CARD = 4;

/** One session lookup and one patient read per request, shared by the title and the page. */
const actingContext = cache(() => getActingContext());
// Keyed by the capability too, so the title and the page share one read made with the reader's own access.
const loadPatient = cache((tenantId: string, id: string, clinical: boolean) => getPatient(tenantId, id, { clinical }));

/** The browser tab shows the patient's name (audit: it showed the record id). */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const ctx = await actingContext();
  const patient = ctx ? await loadPatient(ctx.tenantId, id, patientReadAccess(ctx.role).clinical) : null;
  return { title: patient ? patient.fullName : "Patient" };
}

/**
 * One patient's record. The header says who they are; the overview opens on what is next
 * (the next appointment, the recalls), then the clinical facts, then money and plans; the
 * other tabs hold the history (timeline, visits), the account and the documents.
 * The clinical facts, the medications and the visits are read and shown only for those
 * who read consultations; the front desk gets the rest of the page.
 */
export default async function PatientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  // `?tab=account` opens a tab (from the finance reports); anything else, the overview.
  const sp = await searchParams;
  // `?pay=1` (take a payment) lands on the payments tab.
  const asked = sp.pay ? "payments" : sp.tab;
  const ctx = await actingContext();
  if (!ctx) return null;

  const patient = await loadPatient(ctx.tenantId, id, patientReadAccess(ctx.role).clinical);
  if (!patient) notFound();

  // Opening a record is logged (who, when, from where) once the page has been sent.
  const requestHeaders = await headers();
  const view = {
    tenantId: ctx.tenantId,
    patientId: patient.id,
    actorId: ctx.userId,
    actorEmail: ctx.email,
    ip: clientIp({ headers: requestHeaders }),
    device: userAgent({ headers: requestHeaders }),
  };
  // Runs after the response, outside the render: it enters the clinic's database scope itself.
  after(() => withTenant(view.tenantId, () => recordPatientView(view)).catch((err) => console.error("[audit] could not log a record view", err)));

  // Cards of modules the clinic switched off (Settings, Modules) are left out of the record.
  const off = new Set(await readHiddenModules(ctx.tenantId));
  const archived = patient.deletedAt !== null;
  const canWrite = can(ctx.role, "patients:write");
  // Absent for a reader without clinical access: the service did not read them.
  const history = patient.clinical ? historyLists(patient.medicalHistory) : null;
  const age = ageFrom(patient.dateOfBirth);
  const activeMeds = patient.clinical ? patient.medications.filter((m) => m.active) : [];
  const stoppedMeds = patient.clinical ? patient.medications.filter((m) => !m.active) : [];
  const visits = patient._count.visits;
  // What the patient owes and who pays for them: for the roles that take payments and the owner.
  const seesAccounts = canSeeAccounts(ctx.role);
  // The payment log follows the payments API: the roles that take payments, and the owner.
  const seesPayments = can(ctx.role, "payments:write") || can(ctx.role, "finance:read");
  const [balance, household] = seesAccounts
    ? await Promise.all([patientBalances(db, ctx.tenantId, [patient.id]).then((b) => b.get(patient.id) ?? 0), getHousehold(ctx.tenantId, patient.id)])
    : [null, null];
  const timezone = await getTenantTimezone(ctx.tenantId);
  // Every booking of the patient, newest first, for the summary cards and the Appointments tab.
  const now = new Date();
  const [bookings, position] = await Promise.all([
    db.appointment.findMany({
      where: { tenantId: ctx.tenantId, patientId: patient.id, deletedAt: null },
      orderBy: { startsAt: "desc" },
      take: 300,
      select: { id: true, startsAt: true, endsAt: true, status: true, kind: true, reason: true, room: true, doctorId: true, cancelReason: true, createdById: true, createdAt: true, statusChangedAt: true },
    }),
    // The same figure as "Received" on the Payments tab: the patient's payments and what family paid for them.
    seesAccounts ? db.$transaction((tx) => accountPosition(tx, ctx.tenantId, [{ id: patient.id, fullName: patient.fullName }])) : Promise.resolve(null),
  ]);
  // The doctors of the bookings and the people who made them, named in one read; who changed each last, from the audit log.
  const staffIds = [...new Set(bookings.flatMap((b) => [b.doctorId, b.createdById]).filter((d): d is string => Boolean(d)))];
  const [staff, lastChanges] = await Promise.all([
    staffIds.length ? db.user.findMany({ where: { tenantId: ctx.tenantId, id: { in: staffIds } }, select: { id: true, fullName: true, email: true } }) : Promise.resolve([]),
    lastChangesOf(ctx.tenantId, bookings.map((b) => b.id)),
  ]);
  const doctorNames = new Map(staff.map((u) => [u.id, u.fullName ?? u.email]));
  const live = (st: string) => (LIVE_STATUSES as readonly string[]).includes(st);
  const nextBooking = [...bookings].reverse().find((b) => b.startsAt.getTime() >= now.getTime() && live(b.status)) ?? null;
  const prevBooking = bookings.find((b) => b.startsAt.getTime() < now.getTime() && b.status !== "CANCELLED" && b.status !== "WAITLISTED") ?? null;
  const tally = {
    open: bookings.filter((b) => live(b.status) || b.status === "WAITLISTED").length,
    completed: bookings.filter((b) => b.status === "COMPLETED").length,
    cancelled: bookings.filter((b) => b.status === "CANCELLED" || b.status === "NO_SHOW").length,
  };
  const stamp = (d: Date) => `${formatDateInTz(d, timezone, { day: "2-digit", month: "short", year: "numeric" })} ${formatTimeInTz(d, timezone)}`;
  const bookingRows: PatientBookingRow[] = bookings.map((b) => {
    const change = lastChanges.get(b.id);
    return {
      id: b.id,
      startsAt: b.startsAt.toISOString(),
      endsAt: b.endsAt.toISOString(),
      day: formatDateInTz(b.startsAt, timezone, { day: "2-digit", month: "short", year: "numeric" }),
      time: `${formatTimeInTz(b.startsAt, timezone)} – ${formatTimeInTz(b.endsAt, timezone)}`,
      status: b.status,
      kind: b.kind,
      reason: b.reason,
      room: b.room,
      doctorName: (b.doctorId && doctorNames.get(b.doctorId)) || null,
      cancelReason: b.cancelReason,
      created: { by: (b.createdById && doctorNames.get(b.createdById)) || null, on: stamp(b.createdAt) },
      // A status changed before changes were recorded with a name (an import, an older booking) still shows when and to what.
      updated: change
        ? { by: change.by, on: stamp(change.at), what: change.what }
        : b.statusChangedAt
          ? { by: null, on: stamp(b.statusChangedAt), what: `Status: ${STATUS_LABEL[b.status]}` }
          : null,
    };
  });
  const totalPaid = position?.received ?? 0;
  const dayOf = (d: Date) => formatDateInTz(d, timezone, { day: "2-digit", month: "short", year: "numeric" });
  // The bookings ahead are on the "Next appointment" card; this list is only for what it cannot show
  // (more than four, or a booking that is not live, such as a waitlisted one).
  const upcoming = patient.upcomingAppointments;
  const showUpcoming = upcoming.length > SHOWN_BY_NEXT_CARD || upcoming.some((a) => !(LIVE_STATUSES as readonly string[]).includes(a.status));

  const visitRows: VisitRow[] = !patient.clinical ? [] : [
    ...patient.visits.map(
      (v): VisitRow => ({
        id: `visit-${v.id}`,
        kind: "visit",
        date: v.createdAt,
        doctor: v.doctor?.fullName ?? v.doctor?.email ?? null,
        summary: v.summary ?? v.notes,
        status: v.consultation?.status ?? null,
      }),
    ),
    ...patient.consultations
      .filter((c) => !c.visitId)
      .map(
        (c): VisitRow => ({
          id: `consultation-${c.id}`,
          kind: "consultation",
          date: c.createdAt,
          doctor: c.doctor?.fullName ?? c.doctor?.email ?? null,
          summary: c.summary,
          status: c.status,
        }),
      ),
  ].sort((a, b) => b.date.getTime() - a.date.getTime());

  const who = [GENDER_LABELS[patient.gender], age !== null ? `${age} ${age === 1 ? "year" : "years"}` : "age unknown", patient.dateOfBirth ? `born ${formatCalendarDate(patient.dateOfBirth)}` : null, languageLabel(patient.language)]
    .filter(Boolean)
    .join(" · ");
  const seen = [
    visits ? `${visits} ${visits === 1 ? "visit" : "visits"}${patient.lastVisitAt ? `, the last on ${dayOf(patient.lastVisitAt)}` : ""}` : "No visit yet",
    `registered ${dayOf(patient.createdAt)}`,
  ].join(" · ");

  return (
    <div className="space-y-6">
      <Link href="/dashboard/patients" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Patients
      </Link>

      {/* Who the patient is: name, state, the facts the desk reads before anything else. */}
      <Card>
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-accent-muted text-base font-medium text-accent">
              {initials(patient.fullName)}
            </span>
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-[1.375rem] font-medium leading-7 tracking-[-0.02em]">{patient.fullName}</h1>
                {patient.fileNumber ? (
                  <span className="rounded-md border border-border px-1.5 py-0.5 font-mono text-xs tabular-nums text-muted-foreground" title="File number">
                    #{patient.fileNumber}
                  </span>
                ) : null}
                {archived ? (
                  <Badge className="gap-1">
                    <Archive className="h-3 w-3" aria-hidden="true" />
                    Archived
                  </Badge>
                ) : null}
                <BalanceChip balance={balance} payPatientId={can(ctx.role, "payments:write") && !archived ? patient.id : undefined} />
              </div>
              <p className="text-sm text-muted-foreground">{who}</p>
              <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm tabular-nums">
                <ContactItem icon={Phone} label="Phone" value={patient.phone} />
                <ContactItem icon={MessageCircle} label="WhatsApp" value={patient.whatsapp} />
                <ContactItem icon={Mail} label="E-mail" value={patient.email} />
              </dl>
              <p className="text-sm text-muted-foreground">
                <span data-testid="patient-weight">{weightLine(patient, timezone)}</span>
                {patient.gender !== "MALE" ? (
                  <>
                    {" · "}
                    <span data-testid="patient-pregnancy">{pregnancyLine(patient, timezone)}</span>
                  </>
                ) : null}
              </p>
              <p className="text-sm text-muted-foreground">{seen}</p>
              {household && household.role !== "none" ? (
                <p className="flex items-center gap-1.5 text-sm">
                  <Users className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  {household.role === "member" && household.head ? (
                    <span>
                      Paid for by{" "}
                      <Link href={`/dashboard/patients/${household.head.id}`} className="font-medium text-accent underline-offset-2 hover:underline">
                        {household.head.fullName}
                      </Link>
                    </span>
                  ) : (
                    <span>
                      Pays for {household.members.length} family {household.members.length === 1 ? "member" : "members"}
                    </span>
                  )}
                </p>
              ) : null}
              {patient.tags.length ? (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {patient.tags.map((t) => (
                    <Badge key={t}>{t}</Badge>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
          {canWrite ? <PatientHeaderActions patientId={patient.id} fullName={patient.fullName} archived={archived} form={patientFormValues(patient, timezone)} /> : null}
        </div>
      </Card>

      {/* The patient at a glance: the account, the appointment before and the one ahead, what was paid, the count of visits. */}
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="patient-summary">
        {seesAccounts && balance !== null ? (
          <div className={cn("rounded-lg border px-4 py-3", balance > 0 ? "border-danger/30 bg-danger/5" : "border-success/30 bg-success/5")}>
            <dt className="text-sm text-muted-foreground">{balance > 0 ? "Remaining to pay" : balance < 0 ? "In credit" : "Account"}</dt>
            <dd className="mt-1 text-xl font-medium tabular-nums">
              {balance === 0 ? "Settled" : `${formatNumber(Math.abs(balance))} EGP`}
            </dd>
          </div>
        ) : null}
        <div className="rounded-lg border border-warning/30 bg-warning/5 px-4 py-3">
          <dt className="text-sm text-muted-foreground">Previous and next appointment</dt>
          <dd className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs font-medium">
            <span className={cn("inline-flex h-6 items-center rounded-md px-2", prevBooking ? STATUS_FILL[prevBooking.status] : "bg-muted text-muted-foreground")}>← {prevBooking ? dayOf(prevBooking.startsAt) : "None"}</span>
            <span className={cn("inline-flex h-6 items-center rounded-md px-2", nextBooking ? STATUS_FILL[nextBooking.status] : "bg-muted text-muted-foreground")}>→ {nextBooking ? dayOf(nextBooking.startsAt) : "None booked"}</span>
          </dd>
        </div>
        {seesAccounts ? (
          <div className="rounded-lg border border-accent/25 bg-accent-muted px-4 py-3">
            <dt className="text-sm text-muted-foreground" title="Everything received on this patient's account, less refunds: the total of the payment log">Total payments</dt>
            <dd className="mt-1 text-xl font-medium tabular-nums">{formatNumber(totalPaid)} EGP</dd>
          </div>
        ) : null}
        <div className="rounded-lg border border-border bg-card px-4 py-3">
          <dt className="text-sm text-muted-foreground">Appointments</dt>
          <dd className="mt-1 flex items-baseline gap-3 text-sm tabular-nums">
            <span><span className="text-xl font-medium">{tally.open}</span> open</span>
            <span><span className="text-xl font-medium">{tally.completed}</span> completed</span>
            <span><span className="text-xl font-medium">{tally.cancelled}</span> cancelled</span>
          </dd>
        </div>
      </dl>

      <Tabs
        defaultValue={
          asked === "account" && seesAccounts ? "account" : asked === "timeline" || (asked === "visits" && patient.clinical) || asked === "documents" || asked === "procedures" || asked === "appointments" || (asked === "payments" && seesPayments) ? asked : "overview"
        }
      >
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="appointments">Appointments</TabsTrigger>
          <TabsTrigger value="timeline">Timeline</TabsTrigger>
          {patient.clinical ? <TabsTrigger value="visits">Visits &amp; consultations</TabsTrigger> : null}
          <TabsTrigger value="procedures">Procedures</TabsTrigger>
          {seesPayments ? <TabsTrigger value="payments">Payments</TabsTrigger> : null}
          {seesAccounts ? <TabsTrigger value="account">Account</TabsTrigger> : null}
          <TabsTrigger value="documents">Documents</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          {/*
           * Three blocks, in reading order on a phone: what is next, then the clinical facts and the
           * money, then the rest of the record. On a wide screen the first and the last share the
           * side column (the first row is sized to the first block, so the last sits right under it).
           */}
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3 lg:grid-rows-[auto_1fr]">
            <div className="space-y-4 lg:col-start-3 lg:row-start-1">
              <PatientNextAppointment tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} />
              {showUpcoming ? (
                <Card className="overflow-hidden p-0">
                  <div className="px-5 pt-5">
                    <SectionTitle title="All bookings ahead" />
                  </div>
                  <ul className="mt-2 divide-y divide-border">
                    {upcoming.map((a) => {
                      const where = [a.doctor?.fullName ?? a.doctor?.email, a.clinic?.name].filter(Boolean);
                      return (
                        <li key={a.id} className="flex items-start justify-between gap-3 px-5 py-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium tabular-nums">
                              {dayOf(a.startsAt)} · {formatTimeInTz(a.startsAt, timezone)}–{formatTimeInTz(a.endsAt, timezone)}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">{[a.reason, ...where].filter(Boolean).join(" · ")}</p>
                          </div>
                          <AppointmentStatusBadge status={a.status} />
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              ) : null}
              {off.has("recalls") ? null : <PatientRecalls tenantId={ctx.tenantId} role={ctx.role} patientId={patient.id} archived={archived} />}
            </div>

            <div className="space-y-4 lg:col-span-2 lg:col-start-1 lg:row-span-2 lg:row-start-1">
              {history ? (
                <Card>
                  <SectionTitle title="Medical history" action={canWrite && !archived ? <MedicalHistoryEditor patientId={patient.id} history={history} /> : null} />
                  <dl className="mt-3 divide-y divide-border">
                    <FactRow label="Chronic conditions" items={history.chronicConditions} />
                    <FactRow label="Allergies" items={history.allergies} />
                    <FactRow label="Diagnoses" items={history.diagnoses} />
                    <FactRow label="Surgeries" items={history.surgeries} />
                  </dl>
                </Card>
              ) : null}

              {patient.clinical ? (
                <Card className="overflow-hidden p-0">
                  <div className="px-5 pt-5">
                    <SectionTitle
                      title="Medications"
                      description={activeMeds.length ? `${activeMeds.length} active, prescribed when a consultation was signed.` : "Prescribed when a consultation is signed."}
                    />
                  </div>
                  {activeMeds.length ? (
                    <Table className="mt-4">
                      <THead>
                        <TR className="hover:bg-transparent">
                          <TH>Medication</TH>
                          <TH>Dosage</TH>
                          <TH className="hidden sm:table-cell">Frequency</TH>
                          <TH className="hidden md:table-cell">Since</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {activeMeds.map((m) => (
                          <TR key={m.id}>
                            <TD className="font-medium">{m.name}</TD>
                            <TD className="text-muted-foreground">{m.dosage ?? "—"}</TD>
                            <TD className="hidden text-muted-foreground sm:table-cell">{m.frequency ?? "—"}</TD>
                            <TD className="hidden whitespace-nowrap tabular-nums text-muted-foreground md:table-cell">{m.startDate ? dayOf(m.startDate) : "—"}</TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  ) : (
                    <p className="px-5 pb-5 pt-3 text-sm text-muted-foreground">No active medication.</p>
                  )}
                  {stoppedMeds.length ? (
                    <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
                      Stopped: {stoppedMeds.map((m) => `${m.name}${m.stoppedAt ? ` (${dayOf(m.stoppedAt)})` : ""}`).join(", ")}
                    </p>
                  ) : null}
                </Card>
              ) : null}

              {off.has("lab") ? null : <PatientLabCard tenantId={ctx.tenantId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} />}
              {off.has("concierge") ? null : <PatientConciergeCard tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} />}
              {off.has("quotes") ? null : <PatientQuotesCard tenantId={ctx.tenantId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} />}
              {off.has("instalments") ? null : <PatientInstalmentsCard tenantId={ctx.tenantId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} />}
              {off.has("insurance") ? null : <PatientInsuranceCard tenantId={ctx.tenantId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} />}
            </div>

            <div className="space-y-4 lg:col-start-3 lg:row-start-2">
              <Card>
                <SectionTitle title="Details" />
                <dl className="mt-2 divide-y divide-border">
                  <DetailRow label="Emergency contact" value={patient.emergencyContact} />
                  <DetailRow label="Address" value={patient.address} />
                  <DetailRow label="WhatsApp reminders" value={patient.reminderConsent ? "Agreed" : `Declined${patient.reminderConsentAt ? ` on ${dayOf(patient.reminderConsentAt)}` : ""}`} />
                  <DetailRow label="Offers and news" value={patient.marketingConsent ? `Agreed${patient.marketingConsentAt ? ` on ${dayOf(patient.marketingConsentAt)}` : ""}` : "Not agreed"} />
                  <DetailRow label="Notes" value={patient.notes} multiline />
                </dl>
                {can(ctx.role, "audit:read") ? (
                  <Link href={auditHref({ patient: patient.id })} className="mt-3 inline-flex items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                    <ScrollText className="h-3.5 w-3.5" aria-hidden="true" />
                    Who opened or changed this record
                  </Link>
                ) : null}
              </Card>
              {off.has("leads") ? null : <PatientLeadCard tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} />}
              <PatientIntakeCard tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} />
            </div>
          </div>
        </TabsContent>

        {/* The appointment before and the one ahead, then every booking the patient ever had, newest first, with who made and who last changed each. */}
        <TabsContent value="appointments">
          <div className="space-y-3">
            <dl className="grid grid-cols-3 gap-3">
              {(
                [
                  ["Open", tally.open, "border-t-st-open"],
                  ["Completed", tally.completed, "border-t-st-completed"],
                  ["Cancelled or no show", tally.cancelled, "border-t-st-cancelled"],
                ] as const
              ).map(([label, n, edge]) => (
                <div key={label} className={cn("rounded-lg border border-border border-t-2 bg-card px-4 py-3 text-center", edge)}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="mt-0.5 text-2xl font-medium tabular-nums">
                    {n}
                    <span className="ml-1.5 text-xs font-normal text-muted-foreground">{bookings.length ? `${Math.round((n / bookings.length) * 100)}%` : ""}</span>
                  </dd>
                </div>
              ))}
            </dl>
            <PatientAppointments
              rows={bookingRows}
              previousId={prevBooking?.id ?? null}
              nextId={nextBooking?.id ?? null}
              patientName={patient.fullName}
              timezone={timezone}
              now={now.toISOString()}
              canWrite={can(ctx.role, "appointments:write") && !archived}
            />
          </div>
        </TabsContent>

        {/* What was done, with recording a procedure. */}
        <TabsContent value="procedures">
          <PatientFinanceCard tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} section="procedures" />
        </TabsContent>

        {/* What was paid: the invoices and the log of every payment, with taking one; `?pay=1` lands here. */}
        {seesPayments ? (
          <TabsContent value="payments">
            <PatientFinanceCard tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} section="payments" />
          </TabsContent>
        ) : null}

        <TabsContent value="timeline">
          <Card className="overflow-hidden p-0">
            <PatientTimeline events={patient.timeline} timezone={timezone} />
          </Card>
        </TabsContent>

        {patient.clinical ? (
          <TabsContent value="visits">
            <Card className="overflow-hidden p-0">
              <PatientVisitsTable rows={visitRows} timezone={timezone} />
            </Card>
          </TabsContent>
        ) : null}

        {seesAccounts ? (
          <TabsContent value="account">
            <PatientAccount tenantId={ctx.tenantId} role={ctx.role} patientId={patient.id} canWrite={canWrite && !archived} />
          </TabsContent>
        ) : null}

        <TabsContent value="documents">
          <EmptyState title="No documents" hint="Document uploads arrive in a later release." />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ContactItem({ icon: Icon, label, value }: { icon: typeof Phone; label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="flex items-center gap-1.5">
      <dt className="sr-only">{label}</dt>
      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <dd>{value}</dd>
    </div>
  );
}

/** One list of the medical history as a row: what the patient lives with is a fact, written plainly. */
function FactRow({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)]">
      <dt className="data-label">{label}</dt>
      <dd className="text-sm">{items.length ? items.join(", ") : <span className="text-muted-foreground">None recorded</span>}</dd>
    </div>
  );
}

function DetailRow({ label, value, multiline = false }: { label: string; value: string | null; multiline?: boolean }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[8.5rem_minmax(0,1fr)] lg:grid-cols-1 xl:grid-cols-[8.5rem_minmax(0,1fr)]">
      <dt className="data-label">{label}</dt>
      <dd className={multiline ? "whitespace-pre-wrap break-words text-sm" : "break-words text-sm"}>{value || <span className="text-muted-foreground">—</span>}</dd>
    </div>
  );
}
