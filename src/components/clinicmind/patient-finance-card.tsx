import { cache } from "react";
import type { UserRole } from "@prisma/client";
import { can } from "@/lib/auth/rbac";
import { db } from "@/lib/db";
import { getTenantTimezone } from "@/modules/appointments/service";
import { familyPayments, listPayments } from "@/modules/finance/payments";
import { listProcedures } from "@/modules/finance/procedures";
import { listReportDoctors } from "@/modules/reporting/service";
import { listTreatments } from "@/modules/treatments/service";
import { listPriceList } from "@/modules/finance/prices";
import { listBillable, listInvoices } from "@/modules/finance/invoices";
import { accountPosition } from "@/modules/finance/ledger";
import { discountLimitOf } from "@/modules/finance/discounts";
import { procedureCosts } from "@/modules/finance/doctor-pay";
import { FinancePatientPanel } from "./finance-patient-panel";
import { toPriceOptions, type InvoiceItem, type PaymentItem, type ProcedureItem } from "./finance-shared";

/**
 * Procedures and payments for this patient: signed procedures, deposits, balance, record a payment.
 * Rendered by the patient page. Server component: fetch what it needs itself.
 *
 * Who sees what: every role that reads patients sees the procedures with
 * their balance; the payment list follows the payments API (roles that take
 * payments, and the owner). Recording a procedure needs patients:write,
 * signing consultations:sign, recording a payment payments:write, voiding a
 * payment the owner (tenant:manage).
 */
export async function PatientFinanceCard({
  tenantId,
  role,
  patientId,
  canWrite,
  section,
}: {
  tenantId: string;
  userId: string | null;
  role: UserRole;
  patientId: string;
  canWrite: boolean;
  /** Which half the tab shows: the work done, or the money (invoices and the payment log). */
  section: "procedures" | "payments";
}) {
  const props = await loadFinance(tenantId, role, patientId, canWrite);
  return props ? <FinancePatientPanel {...props} section={section} /> : null;
}

/** Read once per page, whichever of the two tabs asks: both show the same account. */
const loadFinance = cache(async (tenantId: string, role: UserRole, patientId: string, canWrite: boolean) => {
  if (!can(role, "patients:read")) return null;
  const seesPayments = can(role, "payments:write") || can(role, "finance:read");
  const canPay = canWrite && can(role, "payments:write");
  const canRecordProcedure = canWrite;
  const [patient, timezone, procedures, payments, family, treatments, doctors, prices, invoices, billable, position, discountLimit] = await Promise.all([
    db.patient.findFirst({ where: { id: patientId, tenantId }, select: { id: true, fullName: true } }),
    getTenantTimezone(tenantId),
    listProcedures(tenantId, { patientId, page: 1, pageSize: 100 }),
    // The log keeps what was taken back too, marked as such.
    seesPayments ? listPayments(tenantId, { patientId, includeVoided: true, page: 1, pageSize: 100 }) : Promise.resolve(null),
    // Money that crossed between this account and the family's: the log shows it, so its total is the account's.
    seesPayments ? familyPayments(tenantId, patientId) : Promise.resolve(null),
    canRecordProcedure ? listTreatments(tenantId) : Promise.resolve([]),
    canRecordProcedure ? listReportDoctors(tenantId) : Promise.resolve([]),
    canRecordProcedure ? listPriceList(tenantId) : Promise.resolve(null),
    seesPayments ? listInvoices(tenantId, { patientId, pageSize: 50 }) : Promise.resolve(null),
    canPay ? listBillable(tenantId, patientId) : Promise.resolve(null),
    seesPayments ? db.$transaction((tx) => accountPosition(tx, tenantId, [{ id: patientId, fullName: "" }])) : Promise.resolve(null),
    canRecordProcedure ? discountLimitOf(tenantId, role) : Promise.resolve(0),
  ]);
  if (!patient) return null;
  // What each procedure cost the clinic: for the roles that see payments.
  const costs = seesPayments ? await procedureCosts(tenantId, procedures.procedures.map((p) => p.id)) : null;

  const procedureItems: ProcedureItem[] = procedures.procedures.map((p) => ({
    id: p.id,
    patientId: p.patientId,
    treatmentName: p.treatment.name,
    treatmentKey: p.treatment.key,
    performedAt: p.performedAt.toISOString(),
    doctorName: p.doctor?.fullName ?? null,
    price: p.price,
    discount: p.discount,
    status: p.status,
    paid: p.paid,
    balance: p.status === "SIGNED" ? p.balance : p.status === "STARTED" ? p.charged - p.paid : p.status === "PLANNED" ? Math.max(0, p.balance) : 0,
    stages: p.stages,
    stagesDone: p.stagesDone,
    charged: p.charged,
    startedAt: p.startedAt ? p.startedAt.toISOString() : null,
    zeroChargeReason: p.zeroChargeReason,
    notes: p.notes,
    cancelReason: p.cancelReason,
    undated: p.undated,
    quoteNumber: p.quoteItem?.quote.number ?? null,
    ...(costs ? { materials: (p.priceItem?.materialCost ?? 0) * Math.max(1, p.quantity), costs: costs.get(p.id) ?? [] } : {}),
  }));
  const takerIds = payments ? [...new Set([...payments.payments, ...(family?.byOthers ?? [])].map((p) => p.createdById).filter((id): id is string => Boolean(id)))] : [];
  const takers = new Map((takerIds.length ? await db.user.findMany({ where: { tenantId, id: { in: takerIds } }, select: { id: true, fullName: true, email: true } }) : []).map((u) => [u.id, u.fullName ?? u.email]));
  const paymentItems: PaymentItem[] | null = payments
    ? payments.payments.map((p) => ({
        id: p.id,
        patientId: p.patientId,
        patientName: p.patient.fullName,
        kind: p.kind,
        method: p.method,
        amount: p.amount,
        paidAt: p.paidAt.toISOString(),
        reference: p.reference,
        note: p.note,
        procedureLabel: p.procedure?.treatment.name ?? null,
        imported: Boolean(p.importBatchId),
        receiptNumber: p.receiptNumber,
        takenBy: (p.createdById && takers.get(p.createdById)) || null,
        voided: p.deletedAt !== null,
        forOthers: (family?.forOthers ?? []).filter((f) => f.paymentId === p.id).map((f) => ({ name: f.payeeName, invoiceNumber: f.invoiceNumber, amount: f.amount })),
      }))
    : null;
  // What the family paid on this patient's invoices: a row each, in with the patient's own by date.
  const fromFamily: PaymentItem[] = (family?.byOthers ?? []).map((f) => ({
    id: `family:${f.id}`,
    patientId,
    patientName: patient.fullName,
    kind: f.kind,
    method: f.method,
    amount: f.amount,
    paidAt: f.paidAt.toISOString(),
    reference: f.reference,
    note: null,
    procedureLabel: null,
    imported: f.imported,
    receiptNumber: f.receiptNumber,
    takenBy: (f.createdById && takers.get(f.createdById)) || null,
    voided: false,
    paidBy: f.payerName,
    invoiceNumber: f.invoiceNumber,
  }));
  const logItems = paymentItems ? [...paymentItems, ...fromFamily].sort((a, b) => b.paidAt.localeCompare(a.paidAt)) : null;
  const invoiceItems: InvoiceItem[] | null = invoices
    ? invoices.invoices.map((i) => ({ id: i.id, number: i.number, status: i.status, total: i.total, paid: i.paid, writtenOff: i.writtenOff, date: i.issuedAt ?? i.createdAt }))
    : null;

  return {
    patient: { id: patient.id, fullName: patient.fullName },
    timezone: timezone,
    procedures: procedureItems,
    payments: logItems,
    invoices: invoiceItems,
    billable: billable ? { count: billable.charges.length, total: billable.total } : null,
    credit: position ? position.credit : null,
    account: position
      ? { billed: position.billed, received: position.received, balance: position.balance, claimed: position.claimed, writtenOff: position.writtenOff, paidOwn: position.paidOwn, paidByOthers: position.paidByOthers, paidForOthers: position.paidForOthers }
      : null,
    discountLimit: discountLimit,
    treatments: treatments.map((t) => ({ id: t.id, key: t.key, name: t.name, priceFrom: t.priceFrom, priceTo: t.priceTo, depositAmount: t.depositAmount, courseSessions: t.courseSessions })),
    priceItems: prices ? toPriceOptions(prices.items) : [],
    doctors: doctors,
    canRecordProcedure: canRecordProcedure,
    canSign: canWrite && can(role, "consultations:sign"),
    canPay: canPay,
    canVoid: can(role, "tenant:manage"),
  };
});

