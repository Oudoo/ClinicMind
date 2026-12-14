"use client";

import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useHiddenModules } from "@/components/dashboard/hidden-modules";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Alert, Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Badge, EmptyState } from "@/components/ui/primitives";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { ApiError, apiFetch } from "@/lib/http";
import { formatNumber } from "@/lib/utils";
import { TREATMENT_CATEGORIES, TREATMENT_CATEGORY_LABELS, type TreatmentCategory } from "@/modules/treatments/categories";

export interface ServiceRow {
  id: string;
  key: string;
  name: string;
  category: string | null;
  consultationFee: number | null;
  priceFrom: number | null;
  priceTo: number | null;
  depositAmount: number | null;
  courseSessions: number | null;
  active: boolean;
  /** Active follow-up protocols for it. */
  protocols: number;
  /** Active items and packages on the price list for it. */
  packages: number;
}

const categoryLabel = (c: string | null) => (c && c in TREATMENT_CATEGORY_LABELS ? TREATMENT_CATEGORY_LABELS[c as TreatmentCategory] : c ?? "—");
const money = (n: number | null) => (n === null ? "—" : `${formatNumber(n)} EGP`);

/** The services table with "Add a service" and an edit button per row (owner only). */
export function ServicesEditor({ rows, canManage }: { rows: ServiceRow[]; canManage: boolean }) {
  const [dialog, setDialog] = useState<null | { mode: "new" } | { mode: "edit"; row: ServiceRow }>(null);
  const router = useRouter();
  const conciergeOff = useHiddenModules().isOff("/dashboard/concierge");
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
        <p className="text-sm text-muted-foreground">
          {rows.filter((r) => r.active).length} offered{rows.some((r) => !r.active) ? ` · ${rows.filter((r) => !r.active).length} no longer offered` : ""}
        </p>
        {canManage ? (
          <Button type="button" size="sm" onClick={() => setDialog({ mode: "new" })}>
            <Plus />
            Add a service
          </Button>
        ) : null}
      </div>
      {rows.length ? (
        <Table>
          <THead>
            <TR className="hover:bg-transparent">
              <TH>Service</TH>
              <TH className="hidden md:table-cell">Category</TH>
              <TH className="hidden text-right lg:table-cell">Consultation fee</TH>
              <TH className="hidden text-right sm:table-cell">Price</TH>
              <TH className="text-right">Sessions</TH>
              <TH className="hidden lg:table-cell">Set up</TH>
              {canManage ? <TH className="w-12" aria-label="Edit" /> : null}
            </TR>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="align-top">
                <TD>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{r.name}</span>
                    {r.active ? null : <Badge tone="warning">Not offered</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground md:hidden">{categoryLabel(r.category)}</div>
                </TD>
                <TD className="hidden text-sm text-muted-foreground md:table-cell">{categoryLabel(r.category)}</TD>
                <TD className="hidden whitespace-nowrap text-right tabular-nums lg:table-cell">{money(r.consultationFee)}</TD>
                <TD className="hidden whitespace-nowrap text-right tabular-nums sm:table-cell">
                  {r.priceFrom === null ? "—" : r.priceTo && r.priceTo !== r.priceFrom ? `${formatNumber(r.priceFrom)}–${formatNumber(r.priceTo)} EGP` : money(r.priceFrom)}
                  {r.depositAmount ? <div className="text-xs text-muted-foreground">deposit {formatNumber(r.depositAmount)} EGP</div> : null}
                </TD>
                <TD className="whitespace-nowrap text-right tabular-nums">{r.courseSessions ? `${r.courseSessions} per course` : "1 visit"}</TD>
                <TD className="hidden text-xs text-muted-foreground lg:table-cell">
                  <Link href={`/dashboard/settings?tab=packages&q=${encodeURIComponent(r.name)}`} className="text-accent underline-offset-2 hover:underline">
                    {r.packages} {r.packages === 1 ? "package or item" : "packages and items"}
                  </Link>
                  {conciergeOff ? null : (
                    <>
                      {" · "}
                      <Link href="/dashboard/concierge?tab=protocols" className="text-accent underline-offset-2 hover:underline">
                        {r.protocols ? `${r.protocols} follow-up ${r.protocols === 1 ? "protocol" : "protocols"}` : "no follow-up protocol"}
                      </Link>
                    </>
                  )}
                </TD>
                {canManage ? (
                  <TD className="pl-0 pr-3 text-right sm:px-5">
                    <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={`Edit ${r.name}`} onClick={() => setDialog({ mode: "edit", row: r })}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                  </TD>
                ) : null}
              </TR>
            ))}
          </TBody>
        </Table>
      ) : (
        <EmptyState inCard title="No services yet" hint={canManage ? "Add the first service the clinic offers." : "The clinic owner adds the services."} />
      )}
      {dialog ? (
        <ServiceDialog
          row={dialog.mode === "edit" ? dialog.row : null}
          onOpenChange={(open) => !open && setDialog(null)}
          onDone={() => {
            setDialog(null);
            router.refresh();
          }}
        />
      ) : null}
    </>
  );
}

function ServiceDialog({ row, onOpenChange, onDone }: { row: ServiceRow | null; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const id = useId();
  const { toast } = useToast();
  const [name, setName] = useState(row?.name ?? "");
  const [category, setCategory] = useState<TreatmentCategory>((row?.category as TreatmentCategory) && TREATMENT_CATEGORIES.includes(row?.category as TreatmentCategory) ? (row!.category as TreatmentCategory) : "general");
  const [consultationFee, setConsultationFee] = useState(row?.consultationFee?.toString() ?? "");
  const [priceFrom, setPriceFrom] = useState(row?.priceFrom?.toString() ?? "");
  const [priceTo, setPriceTo] = useState(row?.priceTo?.toString() ?? "");
  const [deposit, setDeposit] = useState(row?.depositAmount?.toString() ?? "");
  const [sessions, setSessions] = useState(row?.courseSessions?.toString() ?? "");
  const [active, setActive] = useState(row?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Record<string, string>>({});

  const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(/[,\s]/g, "")));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = "Give the service a name.";
    for (const [key, value] of [["consultationFee", consultationFee], ["priceFrom", priceFrom], ["priceTo", priceTo], ["depositAmount", deposit]] as const) {
      const n = num(value);
      if (n !== null && (!Number.isInteger(n) || n < 0)) next[key] = "Whole EGP, 0 or more.";
    }
    const s = num(sessions);
    if (s !== null && (!Number.isInteger(s) || s < 1 || s > 200)) next.courseSessions = "A whole number of sessions, 1 to 200.";
    setIssues(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: name.trim(),
        category,
        consultationFee: num(consultationFee),
        priceFrom: num(priceFrom),
        priceTo: num(priceTo),
        depositAmount: num(deposit),
        courseSessions: s,
        active,
      };
      if (row) await apiFetch(`/api/treatments/${row.id}`, { method: "PATCH", body });
      else await apiFetch("/api/treatments", { method: "POST", body });
      toast({ title: row ? `${body.name} updated` : `${body.name} added`, tone: "success" });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the service.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent title={row ? `Edit ${row.name}` : "Add a service"} description="What the clinic offers, its usual fees and how many sessions a course takes.">
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <Field label="Name" htmlFor={`${id}-name`} hint={issues.name}>
            <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
          </Field>
          <Field label="Category" htmlFor={`${id}-category`}>
            <Select id={`${id}-category`} value={category} onChange={(e) => setCategory(e.target.value as TreatmentCategory)}>
              {TREATMENT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {TREATMENT_CATEGORY_LABELS[c]}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Consultation fee (EGP)" htmlFor={`${id}-fee`} hint={issues.consultationFee ?? "Optional"}>
              <Input id={`${id}-fee`} inputMode="numeric" value={consultationFee} onChange={(e) => setConsultationFee(e.target.value)} />
            </Field>
            <Field label="Deposit (EGP)" htmlFor={`${id}-deposit`} hint={issues.depositAmount ?? "Optional"}>
              <Input id={`${id}-deposit`} inputMode="numeric" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
            </Field>
            <Field label="Price from (EGP)" htmlFor={`${id}-from`} hint={issues.priceFrom ?? "Optional"}>
              <Input id={`${id}-from`} inputMode="numeric" value={priceFrom} onChange={(e) => setPriceFrom(e.target.value)} />
            </Field>
            <Field label="Price to (EGP)" htmlFor={`${id}-to`} hint={issues.priceTo ?? "Optional"}>
              <Input id={`${id}-to`} inputMode="numeric" value={priceTo} onChange={(e) => setPriceTo(e.target.value)} />
            </Field>
          </div>
          <Field label="Sessions per course" htmlFor={`${id}-sessions`} hint={issues.courseSessions ?? "How many procedures a course of this service usually takes. Leave empty for a single visit."}>
            <Input id={`${id}-sessions`} inputMode="numeric" value={sessions} onChange={(e) => setSessions(e.target.value)} placeholder="e.g. 5" className="w-32" />
          </Field>
          {row ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={active} onChange={(e) => setActive(e.target.checked)} />
              Offered to patients (untick to stop offering it; past records keep it)
            </label>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : row ? "Save changes" : "Add service"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
