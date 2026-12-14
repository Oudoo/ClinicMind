"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useHiddenModules } from "@/components/dashboard/hidden-modules";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Alert, Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { DictationField } from "@/components/clinicmind/dictate-field";
import { PatientPicker, type PatientOption } from "@/components/clinicmind/appointment-patient-picker";
import { ApiError, apiFetch, fieldErrors } from "@/lib/http";
import { dateKeyInTz, formatDateInTz, formatTimeInTz, fromLocalInput } from "@/lib/time";
import { formatNumber } from "@/lib/utils";
import { KIND_LABELS, METHOD_LABELS, PAYMENT_METHODS, type PaymentKindValue, type PaymentMethodValue } from "@/modules/finance/constants";
import { financeErrorMessage, type ProcedureChoice } from "./finance-shared";

interface ProcedureListResponse {
  procedures: { id: string; status: string; performedAt: string; balance: number; treatment: { name: string } }[];
}

/** An active instalment plan the payment can go towards, and what is owed next on it. */
interface PlanChoice {
  id: string;
  title: string;
  patient: { id: string; fullName: string };
  position: { left: number; next: { number: number; owed: number; dueKey: string; state: string } | null };
}

interface OpenInvoice {
  id: string;
  number: string | null;
  due: number;
  patientId: string;
  patientName: string;
}

/** The kinds offered under "More details". A refund is its own action (owner only), never a kind picked here. */
const TAKE_KINDS: PaymentKindValue[] = ["PAYMENT", "DEPOSIT", "CONSULTATION_FEE"];
/** Card and POS are the same card machine to the desk: POS stays readable on old payments, it is not offered. */
const METHODS = PAYMENT_METHODS.filter((m) => m !== "POS");

/** Where the money goes: one choice for an invoice, an instalment plan or a procedure. */
type Towards = "" | `invoice:${string}` | `plan:${string}` | `procedure:${string}`;

/** Later than a few minutes from now: a payment is never dated ahead. */
const isAhead = (d: Date) => d.getTime() > Date.now() + 5 * 60_000;

type ShiftState = { state: "checking" } | { state: "open" } | { state: "none" } | { state: "stale"; day: string } | { state: "unknown" };

/**
 * Take money from a patient, or (`defaults.kind: "REFUND"`, the owner) give
 * it back. The desk sees what it needs with a patient in front of it: what
 * the money pays towards, the method and the amount (what is owed, filled
 * in). The kind, the date and time on the clinic clock, a reference and a
 * note wait under "More details". Cash goes into the cashier's open shift:
 * the form says so as it opens and opens the shift in place, so nothing typed
 * is lost. Other methods need no shift.
 */
export function RecordPaymentDialog({
  timezone,
  patient: presetPatient = null,
  procedures: presetProcedures,
  defaults = {},
  onOpenChange,
  onDone,
}: {
  timezone: string;
  /** Kept for callers; refunds are offered by the caller as their own action (`defaults.kind: "REFUND"`). */
  canRefund?: boolean;
  patient?: PatientOption | null;
  /** The patient's procedures, when the caller already has them; otherwise fetched once a patient is chosen. */
  procedures?: ProcedureChoice[];
  defaults?: { kind?: PaymentKindValue; amount?: number; procedureId?: string; instalmentPlanId?: string; appointmentId?: string };
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const id = useId();
  const refund = defaults.kind === "REFUND";
  const [now] = useState(() => new Date());
  const today = dateKeyInTz(now, timezone);
  const [patient, setPatient] = useState<PatientOption | null>(presetPatient);
  const [kind, setKind] = useState<PaymentKindValue>(defaults.kind ?? "PAYMENT");
  const [method, setMethod] = useState<PaymentMethodValue>("CASH");
  const [amount, setAmount] = useState(defaults.amount && defaults.amount > 0 ? String(defaults.amount) : "");
  const [date, setDate] = useState(today);
  const [time, setTime] = useState(formatTimeInTz(now, timezone));
  const [towards, setTowards] = useState<Towards>(
    defaults.instalmentPlanId ? `plan:${defaults.instalmentPlanId}` : defaults.procedureId ? `procedure:${defaults.procedureId}` : "",
  );
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [choices, setChoices] = useState<ProcedureChoice[] | null>(presetProcedures ?? null);
  const [openInvoices, setOpenInvoices] = useState<OpenInvoice[]>([]);
  const [plans, setPlans] = useState<PlanChoice[]>([]);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [shift, setShift] = useState<ShiftState>({ state: "checking" });
  const [float, setFloat] = useState("");
  const [opening, setOpening] = useState(false);
  const [shiftError, setShiftError] = useState<string | null>(null);

  // Is there a shift for cash taken today? Asked once, as the form opens.
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ shift: { openedAt: string; status: string } | null }>("/api/cash/shift")
      .then((res) => {
        if (cancelled) return;
        if (!res.shift || res.shift.status !== "OPEN") return setShift({ state: "none" });
        const opened = dateKeyInTz(new Date(res.shift.openedAt), timezone);
        setShift(opened < dateKeyInTz(new Date(), timezone) ? { state: "stale", day: opened } : { state: "open" });
      })
      .catch(() => !cancelled && setShift({ state: "unknown" }));
    return () => {
      cancelled = true;
    };
  }, [timezone]);

  // From the finance dashboard: load the chosen patient's open procedures.
  useEffect(() => {
    if (presetProcedures || !patient) return;
    let cancelled = false;
    apiFetch<ProcedureListResponse>(`/api/procedures?patientId=${encodeURIComponent(patient.id)}&pageSize=50`)
      .then((res) => {
        if (cancelled) return;
        setChoices(
          res.procedures
            .filter((p) => p.status !== "CANCELLED")
            .map((p) => ({
              id: p.id,
              balance: p.balance,
              label: `${p.treatment.name} · ${formatDateInTz(new Date(p.performedAt), timezone)}${p.status === "PLANNED" ? " · planned" : p.balance > 0 ? ` · owes ${formatNumber(p.balance)} EGP` : " · paid"}`,
            })),
        );
      })
      .catch(() => !cancelled && setChoices([]));
    return () => {
      cancelled = true;
    };
  }, [patient, presetProcedures, timezone]);

  // The head of a family can pay the members' invoices and plans too.
  useEffect(() => {
    if (!patient) return;
    let cancelled = false;
    apiFetch<{ invoices: OpenInvoice[] }>(`/api/invoices?patientId=${encodeURIComponent(patient.id)}&payable=1&status=OPEN&pageSize=50`)
      .then((res) => {
        if (!cancelled) setOpenInvoices(res.invoices.map((i) => ({ id: i.id, number: i.number, due: i.due, patientId: i.patientId, patientName: i.patientName })).filter((i) => i.due > 0));
      })
      .catch(() => undefined);
    apiFetch<{ plans: PlanChoice[] }>(`/api/instalments?patientId=${encodeURIComponent(patient.id)}&payable=1&view=active&pageSize=20`)
      .then((res) => {
        if (!cancelled) setPlans(res.plans);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [patient]);

  // What each choice may be: an invoice only for a payment, a plan for anything but a consultation fee.
  const invoicesShown = kind === "PAYMENT" ? openInvoices : [];
  const plansShown = kind !== "CONSULTATION_FEE" ? plans : [];
  const [towardsKind, towardsId] = towards ? (towards.split(":") as ["invoice" | "plan" | "procedure", string]) : [null, ""];
  const chosenInvoice = towardsKind === "invoice" ? (invoicesShown.find((i) => i.id === towardsId) ?? null) : null;
  const chosenPlan = towardsKind === "plan" ? (plansShown.find((p) => p.id === towardsId) ?? null) : null;
  const chosenProcedure = towardsKind === "procedure" ? (choices?.find((c) => c.id === towardsId) ?? null) : null;
  const dueOn = (value: Towards): number | null => {
    const [k, v] = value ? value.split(":") : [null, ""];
    if (k === "invoice") return openInvoices.find((i) => i.id === v)?.due ?? null;
    if (k === "plan") return plans.find((p) => p.id === v)?.position.next?.owed ?? null;
    if (k === "procedure") return choices?.find((c) => c.id === v)?.balance ?? null;
    return null;
  };

  function choose(value: Towards) {
    setTowards(value);
    const due = dueOn(value);
    if (!refund && due && due > 0) setAmount(String(due));
  }

  const takenToday = date === today;
  // A clinic that switched the cash drawer off (Settings, Modules) takes cash without a shift.
  const drawerOff = useHiddenModules().isOff("/dashboard/finance/cash");
  const needsShift = !drawerOff && method === "CASH" && takenToday && (shift.state === "none" || shift.state === "stale");

  async function openShiftHere() {
    const value = Number(float.replace(/[,\s]/g, "") || "0");
    if (!Number.isInteger(value) || value < 0) {
      setShiftError("Whole EGP, 0 or more.");
      return;
    }
    setOpening(true);
    setShiftError(null);
    try {
      await apiFetch("/api/cash/shift", { method: "POST", body: { openingFloat: value } });
      setShift({ state: "open" });
      setError(null);
    } catch (err) {
      setShiftError(financeErrorMessage(err));
    } finally {
      setOpening(false);
    }
  }

  // Dated an earlier day: entered late, into no cash drawer, so it says why (the server holds the desk to 7 days back).
  const late = date !== "" && date < dateKeyInTz(new Date(), timezone);
  const noteLabel = kind === "REFUND" ? "Reason" : late ? "Why it is entered late" : "Note";
  const noteHint = kind === "REFUND" ? "Required: why the money goes back" : late ? `Required: it is dated ${date}, so it goes into no cash drawer` : "Optional";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const next: Record<string, string> = {};
    if (!patient) next.patientId = "Choose a patient.";
    const value = Number(amount.replace(/[,\s]/g, ""));
    if (!Number.isInteger(value) || value <= 0) next.amount = "Whole EGP, more than zero.";
    const paidAt = fromLocalInput(`${date}T${time}`, timezone);
    if (!paidAt) next.paidAt = "Enter a valid date and time.";
    else if (isAhead(paidAt)) next.paidAt = "A payment cannot be in the future.";
    if (refund && !note.trim()) next.note = "Say why the money goes back.";
    else if (late && !note.trim()) next.note = "Say why it is entered late: it goes into no cash drawer.";
    setIssues(next);
    if (next.paidAt) setMoreOpen(true);
    if (Object.keys(next).length || !patient || !paidAt) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/api/payments", {
        method: "POST",
        body: {
          patientId: patient.id,
          kind,
          method,
          amount: value,
          paidAt: paidAt.toISOString(),
          procedureId: chosenProcedure?.id,
          invoiceId: chosenInvoice?.id,
          instalmentPlanId: chosenPlan?.id,
          appointmentId: defaults.appointmentId,
          reference: reference.trim() || undefined,
          note: note.trim() || undefined,
        },
      });
      onDone();
    } catch (err) {
      const fields = fieldErrors(err);
      setIssues(fields);
      if (fields.paidAt || fields.reference || (!refund && fields.note) || fields.kind) setMoreOpen(true);
      if (err instanceof ApiError && err.code === "no_shift") {
        setShift({ state: "none" });
        setError(null);
      } else if (err instanceof ApiError && err.code === "stale_shift") {
        const day = (err.body as { day?: string } | null)?.day ?? "an earlier day";
        setShift({ state: "stale", day });
        setError(null);
      } else {
        setError(Object.keys(fields).length ? "Please check the highlighted fields." : financeErrorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  }

  const issue = (key: string) => (issues[key] ? <span className="text-danger">{issues[key]}</span> : undefined);
  const towardsHint =
    issue("invoiceId") ??
    issue("instalmentPlanId") ??
    issue("procedureId") ??
    (chosenPlan?.position.next
      ? `Next: ${chosenPlan.position.next.number === 0 ? "the down payment" : `instalment ${chosenPlan.position.next.number}`} · ${formatNumber(chosenPlan.position.next.owed)} EGP · due ${formatDateInTz(new Date(`${chosenPlan.position.next.dueKey}T12:00:00Z`), timezone)}${chosenPlan.position.next.state === "OVERDUE" ? " · overdue" : ""}`
      : chosenInvoice
        ? `To pay on it: ${formatNumber(chosenInvoice.due)} EGP`
        : chosenProcedure && chosenProcedure.balance > 0
          ? `Balance on it: ${formatNumber(chosenProcedure.balance)} EGP`
          : kind === "PAYMENT" && invoicesShown.length
            ? "The oldest open invoice is paid first"
            : undefined);
  const anyTowards = invoicesShown.length + plansShown.length + (choices?.length ?? 0) > 0;

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent title={refund ? "Give a refund" : "Take a payment"} description={refund ? "Money going back to the patient, out of their credit." : undefined} className="max-w-lg">
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error ? <Alert>{error}</Alert> : null}

          {presetPatient ? (
            <p className="text-sm">
              <span className="data-label mr-2">Patient</span>
              <span className="font-medium">{presetPatient.fullName}</span>
            </p>
          ) : (
            <PatientPicker
              value={patient}
              onChange={(p) => {
                setPatient(p);
                setTowards("");
                setChoices(null);
                setOpenInvoices([]);
                setPlans([]);
              }}
              error={issues.patientId}
            />
          )}

          {patient && anyTowards ? (
            <Field label={refund ? "From" : "Pays towards"} htmlFor={`${id}-towards`} hint={towardsHint}>
              <Select id={`${id}-towards`} value={towards} onChange={(e) => choose(e.target.value as Towards)} disabled={choices === null && !presetProcedures}>
                <option value="">{refund ? "The patient's credit" : invoicesShown.length ? "Oldest open invoice first" : "Nothing in particular"}</option>
                {invoicesShown.length ? (
                  <optgroup label="Invoices">
                    {invoicesShown.map((i) => (
                      <option key={i.id} value={`invoice:${i.id}`}>
                        {i.number} · {formatNumber(i.due)} EGP to pay{i.patientId !== patient.id ? ` · ${i.patientName}` : ""}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {plansShown.length ? (
                  <optgroup label="Instalment plans">
                    {plansShown.map((p) => (
                      <option key={p.id} value={`plan:${p.id}`}>
                        {p.title} · {formatNumber(p.position.left)} EGP left{p.patient.id !== patient.id ? ` · ${p.patient.fullName}` : ""}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {choices?.length ? (
                  <optgroup label="Procedures">
                    {choices.map((c) => (
                      <option key={c.id} value={`procedure:${c.id}`}>
                        {c.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </Select>
            </Field>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Method" htmlFor={`${id}-method`} hint={issue("method")}>
              <Select id={`${id}-method`} value={method} onChange={(e) => setMethod(e.target.value as PaymentMethodValue)}>
                {METHODS.map((m) => (
                  <option key={m} value={m}>
                    {METHOD_LABELS[m]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Amount (EGP)" htmlFor={`${id}-amount`} hint={issue("amount")}>
              <Input
                id={`${id}-amount`}
                inputMode="numeric"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                aria-invalid={issues.amount ? true : undefined}
                placeholder="e.g. 2500"
                required
                autoFocus={!amount}
              />
            </Field>
          </div>

          {needsShift ? (
            <div className="space-y-3 rounded-lg border border-border bg-muted/50 p-3" role="status">
              {shift.state === "stale" ? (
                <p className="text-sm">
                  Your cash drawer shift from {shift.day} is still open. Close it before taking cash today, or take this payment by card or another method.{" "}
                  <Link href="/dashboard/finance/cash" target="_blank" className="font-medium text-accent underline-offset-2 hover:underline">
                    Open the cash drawer in a new tab
                  </Link>
                </p>
              ) : (
                <>
                  <p className="text-sm">Cash goes into your cash drawer shift, and you haven&apos;t opened one today. Open it here; the payment stays as you typed it.</p>
                  <div className="flex items-end gap-2">
                    <div className="min-w-0 flex-1">
                      <Field label="Cash in the drawer (EGP)" htmlFor={`${id}-float`}>
                        <Input id={`${id}-float`} inputMode="numeric" value={float} onChange={(e) => setFloat(e.target.value)} placeholder="0" />
                      </Field>
                    </div>
                    <Button type="button" variant="outline" onClick={() => void openShiftHere()} disabled={opening} className="h-10 shrink-0">
                      {opening ? "Opening…" : "Open my shift"}
                    </Button>
                  </div>
                  {shiftError ? <p className="text-xs text-danger">{shiftError}</p> : null}
                </>
              )}
            </div>
          ) : null}

          {refund ? (
            <Field label="Reason" htmlFor={`${id}-note`} hint={issue("note") ?? "Required: why the money goes back"}>
              <DictationField onDictated={setNote} disabled={busy} patientId={patient?.id ?? null}>
                <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="min-h-[4.5rem]" />
              </DictationField>
            </Field>
          ) : null}

          <details open={moreOpen} onToggle={(e) => setMoreOpen((e.target as HTMLDetailsElement).open)} className="group rounded-lg border border-border">
            <summary className="cursor-pointer list-none px-3 py-2 text-sm text-muted-foreground hover:text-foreground">
              More details
              <span className="ml-1 text-xs">
                ({[!refund && kind !== "PAYMENT" ? KIND_LABELS[kind] : null, takenToday ? "today" : date, reference ? "reference" : null, !refund && note ? "note" : null].filter(Boolean).join(" · ")})
              </span>
            </summary>
            <div className="space-y-3 border-t border-border p-3">
              {!refund ? (
                <Field label="What it is" htmlFor={`${id}-kind`} hint={issue("kind")}>
                  <Select
                    id={`${id}-kind`}
                    value={kind}
                    onChange={(e) => {
                      const k = e.target.value as PaymentKindValue;
                      setKind(k);
                      if ((k !== "PAYMENT" && towardsKind === "invoice") || (k === "CONSULTATION_FEE" && towardsKind === "plan")) setTowards("");
                    }}
                  >
                    {TAKE_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {KIND_LABELS[k]}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
              <div className="grid grid-cols-2 gap-3">
                <Field label="Date" htmlFor={`${id}-date`} hint={issue("paidAt") ?? (takenToday ? undefined : "Entered for an earlier day: in no cash drawer, and it must say why")}>
                  <Input id={`${id}-date`} type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} aria-invalid={issues.paidAt ? true : undefined} />
                </Field>
                <Field label={`Time (${timezone.split("/").pop()?.replace("_", " ")})`} htmlFor={`${id}-time`}>
                  <Input id={`${id}-time`} type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                </Field>
              </div>
              <Field label="Reference" htmlFor={`${id}-reference`} hint={issue("reference") ?? "Optional · receipt, card machine or transfer number"}>
                <DictationField multiline={false} onDictated={setReference} disabled={busy}>
                  <Input id={`${id}-reference`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} />
                </DictationField>
              </Field>
              {!refund ? (
                <Field label={noteLabel} htmlFor={`${id}-note`} hint={issue("note") ?? noteHint}>
                  <DictationField onDictated={setNote} disabled={busy} patientId={patient?.id ?? null}>
                    <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="min-h-[4.5rem]" />
                  </DictationField>
                </Field>
              ) : null}
            </div>
          </details>

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant={refund ? "danger" : "success"} disabled={busy || needsShift}>
              {busy ? "Saving…" : refund ? "Give the refund" : amount && Number(amount.replace(/[,\s]/g, "")) > 0 ? `Take ${formatNumber(Number(amount.replace(/[,\s]/g, "")))} EGP` : "Take payment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
