"use client";

import { useEffect, useState } from "react";
import { SignedMark } from "@/components/clinicmind/signed-mark";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Plus, Receipt, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, SectionTitle } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatDateInTz, formatTimeInTz } from "@/lib/time";
import { cn, formatNumber } from "@/lib/utils";
import { RecordPaymentDialog } from "./payment-record-dialog";
import { RecordProcedureDialog } from "./procedure-record-dialog";
import { ProcedureCancelButton, ProcedureSignButton, ProcedureStageButton, ProcedureStartButton } from "./procedure-actions";
import { stageShare } from "@/modules/finance/charges";
import { PaymentVoidButton } from "./payment-void-button";
import { CreateInvoiceButton } from "./invoice-actions";
import { useHiddenModules } from "@/components/dashboard/hidden-modules";
import { ProcedureCosts } from "./procedure-costs";
import {
  KIND_LABELS,
  KIND_TONE,
  METHOD_LABELS,
  PROCEDURE_STATUS_LABELS,
  STATUS_TONE,
  signedAmount,
  type DoctorOption,
  type InvoiceItem,
  type PaymentItem,
  type PriceOption,
  type ProcedureChoice,
  type ProcedureItem,
  type TreatmentOption,
} from "./finance-shared";

const SHOWN = 6;
const INVOICE_LABEL: Record<string, string> = { DRAFT: "Draft", ISSUED: "Issued", PART_PAID: "Part-paid", PAID: "Paid", CANCELLED: "Cancelled" };
const INVOICE_TONE: Record<string, "default" | "warning" | "accent" | "success" | "danger"> = { DRAFT: "default", ISSUED: "warning", PART_PAID: "accent", PAID: "success", CANCELLED: "danger" };

/**
 * Two tabs of the patient's page. "Procedures" is the work and nothing else: treatment,
 * date, doctor, sessions, status and price; no payment, balance or "take" button. "Payments"
 * is the money: what was billed, received and is owed, the log of every payment (when,
 * receipt, kind, how, what for, who took it, how much; a voided one stays, struck through;
 * what the family paid on this patient's invoices is a row too, so the log adds up to
 * "Received"), then the invoices. Each shows the
 * actions the role may take: record a procedure, start a course and cancel
 * (patients:write), mark a session done or sign (clinicians), record a payment (front
 * desk, nurse, owner), void a payment (owner).
 */
export function FinancePatientPanel({
  section,
  patient,
  timezone,
  procedures,
  payments,
  invoices = null,
  billable = null,
  credit = null,
  account = null,
  discountLimit = 100,
  treatments,
  priceItems = [],
  doctors,
  canRecordProcedure,
  canSign,
  canPay,
  canVoid,
}: {
  /** Which tab this is: the work done, or the invoices and the payment log. */
  section: "procedures" | "payments";
  patient: { id: string; fullName: string };
  timezone: string;
  procedures: ProcedureItem[];
  /** null when the role may not see the payment list. */
  payments: PaymentItem[] | null;
  /** The patient's invoices (null when the role may not see them). */
  invoices?: InvoiceItem[] | null;
  /** Charges on no invoice yet (for the roles that invoice). */
  billable?: { count: number; total: number } | null;
  /** Paid ahead, not yet put towards an invoice. */
  credit?: number | null;
  /** The account as the ledger has it (for the roles that see payments): what was billed, received, and the balance. */
  account?: { billed: number; received: number; balance: number; claimed?: number; writtenOff?: number; paidOwn?: number; paidByOthers?: number; paidForOthers?: number } | null;
  /** The largest discount the user's role may give (a percentage of the price). */
  discountLimit?: number;
  treatments: TreatmentOption[];
  /** The price list as of today (the dialog reprices for another day). */
  priceItems?: PriceOption[];
  doctors: DoctorOption[];
  canRecordProcedure: boolean;
  canSign: boolean;
  canPay: boolean;
  canVoid: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  // A clinic that switched Invoices off sees the money itself here, not the invoices.
  const invoicesOff = useHiddenModules().isOff("/dashboard/finance/invoices");
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // "Take N EGP" elsewhere (the schedule, the header) lands here with `?pay=1`: the payment opens straight away.
  const payAsked = canPay && searchParams.get("pay") ? true : false;
  const [dialog, setDialog] = useState<null | { kind: "procedure" } | { kind: "refund" } | { kind: "payment"; procedureId?: string; amount?: number }>(() =>
    payAsked ? { kind: "payment", amount: payOwing(account, procedures) } : null,
  );
  const [allProcedures, setAllProcedures] = useState(false);
  // What was taken back is in the log but in no total.
  const livePayments = payments ? payments.filter((p) => !p.voided) : null;

  const signed = procedures.filter((p) => p.status === "SIGNED");
  const started = procedures.filter((p) => p.status === "STARTED");
  // From the ledger when the role sees payments; otherwise from the procedures: signed work, and the
  // sessions of courses under way charged so far.
  const billed = account ? account.billed : signed.reduce((s, p) => s + p.price - p.discount, 0) + started.reduce((s, p) => s + p.charged, 0);
  const owing = account ? account.balance : [...signed, ...started].reduce((s, p) => s + Math.max(0, p.balance), 0);

  // Then bring the card into view and drop the flag, so a later "Take" opens it again.
  useEffect(() => {
    if (!payAsked) return;
    // Arriving from a link on this same page keeps the card mounted: open the payment here too.
    window.setTimeout(() => setDialog((d) => d ?? { kind: "payment", amount: payOwing(account, procedures) }), 0);
    document.getElementById("money")?.scrollIntoView({ block: "start" });
    const rest = new URLSearchParams(searchParams.toString());
    rest.delete("pay");
    router.replace(rest.size ? `${pathname}?${rest}` : pathname, { scroll: false });
    // Once per landing: the flag is gone after this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payAsked]);
  const paid = account ? account.received : livePayments ? livePayments.reduce((s, p) => s + signedAmount(p), 0) : null;
  const date = (iso: string) => formatDateInTz(new Date(iso), timezone);
  const dateTime = (iso: string) => `${formatDateInTz(new Date(iso), timezone)} ${formatTimeInTz(new Date(iso), timezone)}`;
  const choices: ProcedureChoice[] = procedures
    .filter((p) => p.status !== "CANCELLED")
    .map((p) => ({
      id: p.id,
      balance: p.balance,
      label: `${p.treatmentName} · ${date(p.performedAt)}${p.status === "PLANNED" ? " · planned" : p.balance > 0 ? ` · owes ${formatNumber(p.balance)} EGP` : p.status === "STARTED" ? " · paid ahead" : " · paid"}`,
    }));
  const done = (title: string) => {
    setDialog(null);
    toast({ tone: "success", title });
    router.refresh();
  };

  const shownProcedures = allProcedures ? procedures : procedures.slice(0, SHOWN);
  const money = section === "payments";
  const procedureLabel = (p: ProcedureItem) => (p.undated ? `${p.treatmentName} (accepted ${date(p.performedAt)})` : `${p.treatmentName} on ${date(p.performedAt)}`);
  // The work with a price to show: everything not cancelled, and a cancelled one that still has a cost on it.
  const priced = procedures.filter((p) => p.status !== "CANCELLED" || (p.costs?.length ?? 0) > 0);
  // The figures beside Billed, Received and Balance: what insurers were asked for, what was written off.
  const extraFigures = (account?.claimed ? 1 : 0) + (account?.writtenOff ? 1 : 0);

  return (
    <Card id="money" className="scroll-mt-20 space-y-4">
      <SectionTitle
        title={money ? "Payments" : "Procedures"}
        description={money ? "What was billed, every payment received and what is still owed." : payments ? "What was done, by whom and when. Prices, costs and payments are on the Payments tab." : "What was done, by whom and when."}
        action={
          !money ? null : owing > 0 && canPay ? (
            <Button size="sm" variant="success" onClick={() => setDialog({ kind: "payment", amount: owing })}>
              <Receipt className="h-4 w-4" aria-hidden="true" />
              Take {formatNumber(owing)} EGP
            </Button>
          ) : owing > 0 ? (
            <Badge tone="warning">owes {formatNumber(owing)} EGP</Badge>
          ) : owing < 0 ? (
            <Badge tone="accent">in credit {formatNumber(-owing)} EGP</Badge>
          ) : signed.length ? (
            <Badge tone="success">settled</Badge>
          ) : null
        }
      />
      {money ? (
      <dl className={cn("grid gap-2 rounded-lg bg-muted/60 p-3 text-center", extraFigures === 2 ? "grid-cols-2 sm:grid-cols-5" : extraFigures === 1 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3")} data-testid="account-figures">
        <div>
          <dt className="data-label">Billed</dt>
          <dd className="text-sm tabular-nums">{formatNumber(billed)}</dd>
        </div>
        <div>
          <dt className="data-label" title="Every payment in the log below, consultation fees and deposits included, less refunds">Received</dt>
          <dd className="text-sm tabular-nums">{paid === null ? "—" : formatNumber(paid)}</dd>
        </div>
        {account?.claimed ? (
          <div>
            <dt className="data-label" title="Claimed from the patient's insurer or company, less what it refused">Claimed</dt>
            <dd className="text-sm tabular-nums">{formatNumber(account.claimed)}</dd>
          </div>
        ) : null}
        {account?.writtenOff ? (
          <div>
            <dt className="data-label" title="Written off by the owner: owed no more, and not received">Written off</dt>
            <dd className="text-sm tabular-nums">{formatNumber(account.writtenOff)}</dd>
          </div>
        ) : null}
        <div>
          <dt className="data-label">Balance</dt>
          <dd className={owing > 0 ? "text-sm tabular-nums text-warning" : owing < 0 ? "text-sm tabular-nums text-accent" : "text-sm tabular-nums"}>{formatNumber(owing)}</dd>
        </div>
      </dl>
      ) : null}

      {(canRecordProcedure && !money) || (canPay && money) ? (
        <div className="flex flex-wrap gap-2">
          {canRecordProcedure && !money ? (
            <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "procedure" })}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Record a procedure
            </Button>
          ) : null}
          {canPay && money ? (
            <Button size="sm" variant={owing > 0 ? "success-outline" : "success"} onClick={() => setDialog({ kind: "payment" })}>
              <Receipt className="h-4 w-4" aria-hidden="true" />
              {owing > 0 ? "Take another amount" : "Take a payment"}
            </Button>
          ) : null}
          {money && canVoid && (owing < 0 || (credit ?? 0) > 0) ? (
            <Button size="sm" variant="danger-outline" onClick={() => setDialog({ kind: "refund" })}>
              <Undo2 className="h-4 w-4" aria-hidden="true" />
              Give a refund
            </Button>
          ) : null}
          {money && canPay && !invoicesOff && billable && billable.count > 0 ? <CreateInvoiceButton patientId={patient.id} count={billable.count} total={billable.total} /> : null}
        </div>
      ) : null}
      {money && credit && credit > 0 ? (
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{formatNumber(credit)} EGP paid ahead</span>: held as credit, it goes towards the next invoice.
        </p>
      ) : null}

      {money ? null : (
      <section aria-label="Procedures" className="space-y-2">
        <h3 className="data-label">Procedures</h3>
        {procedures.length ? (
          <ul className="space-y-2">
            {shownProcedures.map((p) => {
              const label = procedureLabel(p);
              const net = p.price - p.discount;
              // The work and nothing of the money: what it costs, what was paid and the lab's bill are on the Payments tab.
              return (
                <li key={p.id} className="rounded-md border border-border p-3">
                  <div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{p.treatmentName}</span>
                        {p.status === "SIGNED" ? <SignedMark by={p.doctorName} /> : <Badge tone={STATUS_TONE[p.status]}>{PROCEDURE_STATUS_LABELS[p.status]}</Badge>}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {p.undated ? (
                          <span>
                            Accepted <span className="tabular-nums">{date(p.performedAt)}</span>
                            {p.quoteNumber ? <span className="font-mono"> · {p.quoteNumber}</span> : null} · no day yet
                          </span>
                        ) : (
                          <span className="tabular-nums">{date(p.performedAt)}</span>
                        )}
                        {p.doctorName ? ` · ${p.doctorName}` : ""}
                      </p>
                      {p.stages > 1 && (p.status === "PLANNED" || p.status === "STARTED") ? (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {p.status === "PLANNED"
                            ? `${p.stages} sessions planned`
                            : p.stagesDone
                              ? `${p.stagesDone} of ${p.stages} sessions done`
                              : `Started ${p.startedAt ? date(p.startedAt) : ""} · no session done yet`}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {p.status === "CANCELLED" && p.cancelReason ? <p className="mt-1 text-xs text-muted-foreground">Cancelled: {p.cancelReason}</p> : null}
                  {p.notes ? <p className="mt-1 text-xs text-muted-foreground">{p.notes}</p> : null}
                  {(p.status === "PLANNED" || p.status === "STARTED") && (canSign || canRecordProcedure) ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {p.status === "PLANNED" && p.stages > 1 && canRecordProcedure ? <ProcedureStartButton procedureId={p.id} label={label} stages={p.stages} timezone={timezone} /> : null}
                      {p.status === "PLANNED" && p.stages === 1 && canSign ? <ProcedureSignButton procedureId={p.id} label={label} /> : null}
                      {p.status === "STARTED" && canSign ? (
                        <>
                          <ProcedureStageButton
                            procedureId={p.id}
                            label={label}
                            nextStage={p.stagesDone + 1}
                            stages={p.stages}
                            share={stageShare(net, p.stages, p.stagesDone + 1)}
                            timezone={timezone}
                          />
                          {p.stages - p.stagesDone > 1 ? <ProcedureSignButton procedureId={p.id} label={label} left={{ sessions: p.stages - p.stagesDone, amount: net - p.charged }} /> : null}
                        </>
                      ) : null}
                      {(p.status === "PLANNED" || p.status === "STARTED") && canRecordProcedure ? <ProcedureCancelButton procedureId={p.id} label={label} /> : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState title="No procedures yet" hint={canRecordProcedure ? "Record one from the consultation's plan." : "Procedures appear once recorded."} />
        )}
        {procedures.length > SHOWN ? (
          <button type="button" className="text-xs text-accent underline-offset-2 hover:underline" onClick={() => setAllProcedures((v) => !v)}>
            {allProcedures ? "Show fewer" : `Show all ${procedures.length}`}
          </button>
        ) : null}
      </section>
      )}

      {money && payments ? (
        <section aria-label="Payment log" className="space-y-2">
          <h3 className="data-label">
            Payment log <span className="font-normal tabular-nums text-muted-foreground">{payments.length}</span>
          </h3>
          {payments.length ? (
            <div className="overflow-x-auto rounded-md border border-border">
              <Table data-testid="payment-log">
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH>Date</TH>
                    <TH>Receipt</TH>
                    <TH>Type</TH>
                    <TH>Method</TH>
                    <TH>For</TH>
                    <TH>Taken by</TH>
                    <TH className="text-right">Amount (EGP)</TH>
                    {canVoid ? <TH className="w-px" /> : null}
                  </TR>
                </THead>
                <TBody>
                  {payments.map((p) => {
                    const amount = signedAmount(p);
                    return (
                      <TR key={p.id} className={p.voided ? "text-muted-foreground" : undefined}>
                        <TD className="whitespace-nowrap tabular-nums">{dateTime(p.paidAt)}</TD>
                        <TD className="whitespace-nowrap font-mono text-xs">
                          {p.receiptNumber ?? (p.reference ? null : "—")}
                          {p.reference ? <span className="block font-sans text-muted-foreground">Ref {p.reference}</span> : null}
                        </TD>
                        <TD>
                          <span className="flex flex-wrap items-center gap-1">
                            <Badge tone={p.voided ? "default" : KIND_TONE[p.kind]}>{KIND_LABELS[p.kind]}</Badge>
                            {p.paidBy ? <Badge tone="accent">Paid by {p.paidBy}</Badge> : null}
                            {p.voided ? <Badge tone="danger">Voided</Badge> : null}
                            {p.imported ? <Badge>POS import</Badge> : null}
                          </span>
                        </TD>
                        <TD className="whitespace-nowrap">{METHOD_LABELS[p.method]}</TD>
                        <TD className="min-w-[10rem]">
                          {p.paidBy ? <span>Invoice <span className="font-mono text-xs">{p.invoiceNumber ?? ""}</span></span> : (p.procedureLabel ?? <span className="text-muted-foreground">On account</span>)}
                          {p.note ? <span className="block text-xs text-muted-foreground">{p.note}</span> : null}
                          {(p.forOthers ?? []).map((f) => (
                            <span key={`${f.name}:${f.invoiceNumber}`} className="block text-xs text-muted-foreground">
                              {formatNumber(f.amount)} of it paid {f.name}&apos;s invoice <span className="font-mono">{f.invoiceNumber ?? ""}</span>
                            </span>
                          ))}
                        </TD>
                        <TD className="whitespace-nowrap">{p.takenBy ?? <span className="text-muted-foreground">Not recorded</span>}</TD>
                        <TD className={cn("whitespace-nowrap text-right tabular-nums", p.voided ? "line-through" : amount < 0 ? "text-danger" : "font-medium")}>
                          {amount < 0 ? "−" : ""}
                          {formatNumber(Math.abs(amount))}
                        </TD>
                        {canVoid ? <TD>{p.voided || p.paidBy ? null : <PaymentVoidButton paymentId={p.id} label={`${KIND_LABELS[p.kind]} of ${formatNumber(p.amount)} EGP on ${date(p.paidAt)}`} />}</TD> : null}
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
              {/* The log adds up to "Received" above: said here in so many numbers. */}
              {account ? (
                <dl className="space-y-1 border-t border-border bg-muted/40 px-3 py-2.5 text-sm" data-testid="payment-log-total">
                  {account.paidByOthers || account.paidForOthers ? (
                    <>
                      <div className="flex items-baseline justify-between gap-3 text-muted-foreground">
                        <dt>Paid by {patient.fullName}</dt>
                        <dd className="tabular-nums">{formatNumber(account.paidOwn ?? 0)}</dd>
                      </div>
                      {account.paidByOthers ? (
                        <div className="flex items-baseline justify-between gap-3 text-muted-foreground">
                          <dt>Paid by family on {patient.fullName}&apos;s invoices</dt>
                          <dd className="tabular-nums">+{formatNumber(account.paidByOthers)}</dd>
                        </div>
                      ) : null}
                      {account.paidForOthers ? (
                        <div className="flex items-baseline justify-between gap-3 text-muted-foreground">
                          <dt>Of it, paid on family members&apos; invoices</dt>
                          <dd className="tabular-nums">−{formatNumber(account.paidForOthers)}</dd>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                  <div className="flex items-baseline justify-between gap-3 font-medium">
                    <dt>Total received (EGP)</dt>
                    <dd className="tabular-nums">{formatNumber(account.received)}</dd>
                  </div>
                </dl>
              ) : null}
            </div>
          ) : (
            <EmptyState title="No payments yet" hint={canPay ? "Record a deposit, a payment or the consultation fee." : "Payments appear once recorded."} />
          )}
          {payments.length >= 100 ? <p className="text-xs text-muted-foreground">The latest 100 payments. The Account tab has the whole ledger.</p> : null}
        </section>
      ) : null}

      {/* What each piece of work costs the patient, and what it cost the clinic: here with the rest of the money, not among the procedures. */}
      {money && priced.length ? (
        <section aria-label="Procedure prices" className="space-y-2" data-testid="procedure-prices">
          <h3 className="data-label">
            Procedure prices <span className="font-normal tabular-nums text-muted-foreground">{priced.length}</span>
          </h3>
          <ul className="space-y-2">
            {(allProcedures ? priced : priced.slice(0, SHOWN)).map((p) => {
              const net = p.price - p.discount;
              return (
                <li key={p.id} className="rounded-md border border-border p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{p.treatmentName}</span>
                        {p.status === "SIGNED" ? null : <Badge tone={STATUS_TONE[p.status]}>{PROCEDURE_STATUS_LABELS[p.status]}</Badge>}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {p.undated ? "No day yet" : <span className="tabular-nums">{date(p.performedAt)}</span>}
                        {p.doctorName ? ` · ${p.doctorName}` : ""}
                        {p.stages > 1 ? ` · ${p.stagesDone} of ${p.stages} sessions done, each charged as it is done` : ""}
                      </p>
                      {p.zeroChargeReason ? <p className="mt-0.5 text-xs text-muted-foreground">No charge: {p.zeroChargeReason}</p> : null}
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="data-label">Price</div>
                      <div className="text-sm tabular-nums">{formatNumber(net)} EGP</div>
                      {p.discount ? <div className="tabular-nums text-xs text-muted-foreground">−{formatNumber(p.discount)} discount</div> : null}
                    </div>
                  </div>
                  {p.costs ? (
                    <ProcedureCosts procedureId={p.id} label={procedureLabel(p)} materials={p.materials ?? 0} costs={p.costs} timezone={timezone} canAdd={canPay && p.status !== "CANCELLED"} canVoid={canVoid} />
                  ) : null}
                </li>
              );
            })}
          </ul>
          {priced.length > SHOWN ? (
            <button type="button" className="text-xs text-accent underline-offset-2 hover:underline" onClick={() => setAllProcedures((v) => !v)}>
              {allProcedures ? "Show fewer" : `Show all ${priced.length}`}
            </button>
          ) : null}
        </section>
      ) : null}

      {money && !invoicesOff && invoices && invoices.length ? (
        <section aria-label="Invoices" className="space-y-2">
          <h3 className="data-label">Invoices</h3>
          <ul className="divide-y divide-border rounded-md border border-border">
            {invoices.map((inv) => (
              <li key={inv.id} className="flex items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <Link href={`/dashboard/finance/invoices/${inv.id}`} className="font-mono text-xs font-medium underline-offset-2 hover:underline">
                    {inv.number ?? "Draft"}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {date(inv.date)}
                    {inv.status === "PART_PAID" ? ` · ${formatNumber(inv.paid)} of ${formatNumber(inv.total)} paid` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm tabular-nums">{formatNumber(inv.total)}</span>
                  <Badge tone={inv.status === "PAID" && inv.writtenOff ? "default" : (INVOICE_TONE[inv.status] ?? "default")}>
                    {inv.status === "PAID" && inv.writtenOff ? "Written off" : (INVOICE_LABEL[inv.status] ?? inv.status)}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {dialog?.kind === "procedure" ? (
        <RecordProcedureDialog
          timezone={timezone}
          treatments={treatments}
          priceItems={priceItems}
          doctors={doctors}
          canDeposit={canPay}
          patient={patient}
          discountLimit={discountLimit}
          onOpenChange={(v) => (!v ? setDialog(null) : undefined)}
          onDone={() => done("Procedure recorded")}
        />
      ) : null}
      {dialog?.kind === "payment" ? (
        <RecordPaymentDialog
          timezone={timezone}
          patient={patient}
          procedures={choices}
          defaults={{ procedureId: dialog.procedureId, amount: dialog.amount }}
          onOpenChange={(v) => (!v ? setDialog(null) : undefined)}
          onDone={() => done("Payment recorded")}
        />
      ) : null}
      {dialog?.kind === "refund" ? (
        <RecordPaymentDialog
          timezone={timezone}
          patient={patient}
          procedures={choices}
          defaults={{ kind: "REFUND" }}
          onOpenChange={(v) => (!v ? setDialog(null) : undefined)}
          onDone={() => done("Refund recorded")}
        />
      ) : null}
    </Card>
  );
}

/** What the patient owes, as the card works it out, for a payment opened from elsewhere (undefined when nothing is owed). */
function payOwing(account: { balance: number } | null, procedures: ProcedureItem[]): number | undefined {
  const owing = account ? account.balance : procedures.filter((p) => p.status === "SIGNED" || p.status === "STARTED").reduce((s, p) => s + Math.max(0, p.balance), 0);
  return owing > 0 ? owing : undefined;
}
