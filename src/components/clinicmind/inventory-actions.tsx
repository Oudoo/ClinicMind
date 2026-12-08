"use client";

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ClipboardCheck, History, Minus, PackagePlus, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Alert, Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { ApiError, apiFetch, fieldErrors } from "@/lib/http";
import { formatNumber } from "@/lib/utils";
import { countOf, STOCK_CATEGORIES, STOCK_CATEGORY_LABELS, STOCK_UNIT_SUGGESTIONS, type StockCategoryValue, type StockMovementKindValue } from "@/modules/inventory/constants";
import type { StockItemDTO, StockMovementDTO } from "@/modules/inventory/service";
import { financeErrorMessage } from "./finance-shared";
import { StockStatusBadge } from "./inventory-shared";

/** What the forms need from the page: the branches, the suppliers, and today on the clinic's clock. */
export interface InventoryContext {
  clinics: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  timezone: string;
  today: string;
}

const whole = (s: string) => Number(s.replace(/[,\s]/g, ""));
const isCount = (n: number, min = 1) => Number.isInteger(n) && n >= min;

/** Add an item the clinic keeps in stock, with what is on the shelf already if anything is. */
export function NewStockItemButton({ context }: { context: InventoryContext }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        New item
      </Button>
      {open ? <ItemDialog context={context} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

type Sheet = "history" | "edit" | StockMovementKindValue | null;

/**
 * A row's actions. The two things done every day sit on the row (use, and
 * receive); correcting a count, writing off, editing and the history wait
 * behind "More", so the table stays quiet.
 */
export function StockItemActions({ item, context, canWrite }: { item: StockItemDTO; context: InventoryContext; canWrite: boolean }) {
  const [sheet, setSheet] = useState<Sheet>(null);
  const close = () => setSheet(null);
  return (
    <>
      {/* Under the name on a phone (from the start of the line); in a column of their own, on one line, on a wide screen. */}
      <div className="flex flex-wrap gap-1 sm:justify-end lg:flex-nowrap">
        {canWrite && !item.archived ? (
          <>
            <Button type="button" size="sm" onClick={() => setSheet("USED")} disabled={item.quantity === 0} aria-label={`Use ${item.name}`}>
              <Minus className="h-4 w-4" aria-hidden="true" />
              Use
            </Button>
            <Button type="button" size="sm" variant="success" onClick={() => setSheet("RECEIVED")} aria-label={`Receive ${item.name}`}>
              <PackagePlus className="h-4 w-4" aria-hidden="true" />
              Receive
            </Button>
          </>
        ) : null}
        <Button type="button" size="sm" variant="ghost" onClick={() => setSheet("history")} aria-label={canWrite ? `More for ${item.name}` : `History of ${item.name}`}>
          <History className="h-4 w-4" aria-hidden="true" />
          {canWrite ? "More" : "History"}
        </Button>
      </div>
      {sheet === "history" ? <HistoryDialog item={item} context={context} canWrite={canWrite} onPick={setSheet} onClose={close} /> : null}
      {sheet === "edit" ? <ItemDialog item={item} context={context} onClose={close} /> : null}
      {sheet === "RECEIVED" || sheet === "USED" || sheet === "ADJUSTED" || sheet === "WASTED" ? <MovementDialog kind={sheet} item={item} context={context} onClose={close} /> : null}
    </>
  );
}

function ItemDialog({ item, context, onClose }: { item?: StockItemDTO; context: InventoryContext; onClose: () => void }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [name, setName] = useState(item?.name ?? "");
  const [unit, setUnit] = useState(item?.unit ?? "");
  const [category, setCategory] = useState<StockCategoryValue>(item?.category ?? "CONSUMABLES");
  const [sku, setSku] = useState(item?.sku ?? "");
  const [minLevel, setMinLevel] = useState(item ? String(item.minLevel) : "");
  const [maxLevel, setMaxLevel] = useState(item?.maxLevel != null ? String(item.maxLevel) : "");
  const [supplierId, setSupplierId] = useState(item?.supplier?.id ?? "");
  const [clinicId, setClinicId] = useState(context.clinics[0]?.id ?? "");
  const [onShelf, setOnShelf] = useState("");
  const [unitCost, setUnitCost] = useState("");
  const [archived, setArchived] = useState(item?.archived ?? false);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A supplier since archived stays offered for the item that has it.
  const suppliers = item?.supplier && !context.suppliers.some((s) => s.id === item.supplier!.id) ? [item.supplier, ...context.suppliers] : context.suppliers;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const min = minLevel.trim() ? whole(minLevel) : 0;
    const max = maxLevel.trim() ? whole(maxLevel) : null;
    const shelf = onShelf.trim() ? whole(onShelf) : 0;
    const cost = unitCost.trim() ? whole(unitCost) : NaN;
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next.name = "The item's name.";
    if (!unit.trim()) next.unit = "What one of it is: box, vial, piece.";
    if (!isCount(min, 0)) next.minLevel = "A whole number, 0 or more.";
    if (max !== null && (!isCount(max) || max <= min)) next.maxLevel = "A whole number above the alarm level.";
    if (!item && shelf !== 0) {
      if (!isCount(shelf)) next.opening = "A whole number.";
      else if (!isCount(cost, 0)) next.unitCost = "What one cost, whole EGP.";
    }
    setIssues(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    setError(null);
    const details = { name: name.trim(), unit: unit.trim(), category, sku: sku.trim() || undefined, minLevel: min, maxLevel: max, supplierId: supplierId || undefined };
    try {
      if (item) await apiFetch(`/api/inventory/items/${item.id}`, { method: "PATCH", body: { ...details, archived } });
      else await apiFetch("/api/inventory/items", { method: "POST", body: { ...details, clinicId: context.clinics.length > 1 ? clinicId : undefined, ...(shelf ? { opening: { quantity: shelf, unitCost: cost } } : {}) } });
      toast({ tone: "success", title: item ? "Item saved" : "Item added", description: !item && shelf ? `${countOf(shelf, unit.trim())} on the shelf.` : undefined });
      onClose();
      router.refresh();
    } catch (err) {
      const fields = fieldErrors(err);
      setIssues(fields);
      setError(Object.keys(fields).length ? "Please check the highlighted fields." : financeErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const hint = (key: string, fallback?: ReactNode) => (issues[key] ? <span className="text-danger">{issues[key]}</span> : fallback);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={item ? `Edit ${item.name}` : "New item"}
        description={item ? "Its name and levels. What is on hand changes only by receiving, using, correcting the count or writing off." : "Something the clinic keeps in stock: gloves, vials, kits."}
      >
        <form onSubmit={submit} className="space-y-3" noValidate>
          {error ? <Alert>{error}</Alert> : null}
          <Field label="Name" htmlFor={`${id}-name`} hint={hint("name")}>
            <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Counted by the" htmlFor={`${id}-unit`} hint={hint("unit", "box, vial, piece")}>
              <Input id={`${id}-unit`} list={`${id}-units`} value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={30} autoComplete="off" />
              <datalist id={`${id}-units`}>
                {STOCK_UNIT_SUGGESTIONS.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </Field>
            <Field label="Category" htmlFor={`${id}-category`}>
              <Select id={`${id}-category`} value={category} onChange={(e) => setCategory(e.target.value as StockCategoryValue)}>
                {STOCK_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {STOCK_CATEGORY_LABELS[c]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Alarm level" htmlFor={`${id}-min`} hint={hint("minLevel", "Low at this many or fewer: time to reorder")}>
              <Input id={`${id}-min`} inputMode="numeric" value={minLevel} onChange={(e) => setMinLevel(e.target.value)} placeholder="0" />
            </Field>
            <Field label="Limit (optional)" htmlFor={`${id}-max`} hint={hint("maxLevel", "The most to hold: receiving past it asks first")}>
              <Input id={`${id}-max`} inputMode="numeric" value={maxLevel} onChange={(e) => setMaxLevel(e.target.value)} />
            </Field>
          </div>
          {!item ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="On the shelf now (optional)" htmlFor={`${id}-shelf`} hint={hint("opening", "Leave empty to receive it later")}>
                <Input id={`${id}-shelf`} inputMode="numeric" value={onShelf} onChange={(e) => setOnShelf(e.target.value)} />
              </Field>
              {onShelf.trim() ? (
                <Field label="Cost of one (EGP)" htmlFor={`${id}-cost`} hint={hint("unitCost", "What was paid for each")}>
                  <Input id={`${id}-cost`} inputMode="numeric" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} />
                </Field>
              ) : null}
            </div>
          ) : null}
          {!item && context.clinics.length > 1 ? (
            <Field label="Branch" htmlFor={`${id}-clinic`} hint={hint("clinicId")}>
              <Select id={`${id}-clinic`} value={clinicId} onChange={(e) => setClinicId(e.target.value)}>
                {context.clinics.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <details className="rounded-lg border border-border px-3 py-2" open={Boolean(item?.supplier || item?.sku)}>
            <summary className="cursor-pointer text-sm font-medium">Supplier and code</summary>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Bought from (optional)" htmlFor={`${id}-supplier`} hint={hint("supplierId")}>
                <Select id={`${id}-supplier`} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">No supplier</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Code (optional)" htmlFor={`${id}-sku`} hint={hint("sku", "The clinic's or the supplier's")}>
                <Input id={`${id}-sku`} value={sku} onChange={(e) => setSku(e.target.value)} maxLength={60} />
              </Field>
            </div>
          </details>
          {item ? (
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={archived} onChange={(e) => setArchived(e.target.checked)} disabled={item.quantity > 0 && !item.archived} className="mt-0.5" />
              <span>
                No longer kept
                <span className="block text-xs text-muted-foreground">{item.quantity > 0 ? `Only once none is left: ${countOf(item.quantity, item.unit)} on hand. Use or write them off first.` : "Kept with its history, no longer listed."}</span>
              </span>
            </label>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : item ? "Save" : "Add the item"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const MOVEMENT_COPY: Record<StockMovementKindValue, { title: (name: string) => string; description: string; submit: string; busy: string; done: string }> = {
  RECEIVED: { title: (n) => `Receive ${n}`, description: "Stock coming in, at what was paid for it.", submit: "Receive", busy: "Receiving…", done: "Stock received" },
  USED: { title: (n) => `Use ${n}`, description: "Stock taken for the clinic's work.", submit: "Use", busy: "Saving…", done: "Use recorded" },
  ADJUSTED: { title: (n) => `Correct the count of ${n}`, description: "When the shelf and the books disagree: say how many are really there, and why.", submit: "Correct the count", busy: "Saving…", done: "Count corrected" },
  WASTED: { title: (n) => `Write off ${n}`, description: "Stock lost: expired, broken or spoiled. It leaves the books at its cost.", submit: "Write off", busy: "Writing off…", done: "Stock written off" },
};

function MovementDialog({ kind, item, context, onClose }: { kind: StockMovementKindValue; item: StockItemDTO; context: InventoryContext; onClose: () => void }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const copy = MOVEMENT_COPY[kind];
  const [quantity, setQuantity] = useState("");
  const [unitCost, setUnitCost] = useState(item.averageCost !== null ? String(item.averageCost) : "");
  const [occurredOn, setOccurredOn] = useState(context.today);
  const [note, setNote] = useState("");
  // Set when the server refused a receipt for passing the limit: its words, and the next press confirms.
  const [overLimit, setOverLimit] = useState<string | null>(null);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsReason = kind === "ADJUSTED" || kind === "WASTED";
  const n = quantity.trim() ? whole(quantity) : NaN;
  const cost = unitCost.trim() ? whole(unitCost) : NaN;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const next: Record<string, string> = {};
    if (kind === "ADJUSTED") {
      if (!isCount(n, 0)) next.counted = "A whole number, 0 or more.";
      else if (n === item.quantity) next.counted = "That is what the books already say.";
    } else if (!isCount(n)) next.quantity = "A whole number, 1 or more.";
    else if (kind !== "RECEIVED" && n > item.quantity) next.quantity = `Only ${countOf(item.quantity, item.unit)} on hand.`;
    if (kind === "RECEIVED" && !isCount(cost, 0)) next.unitCost = "What one cost, whole EGP.";
    if (needsReason && note.trim().length < 3) next.note = "Say why, in a few words.";
    setIssues(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    setError(null);
    const body =
      kind === "RECEIVED"
        ? { kind, quantity: n, unitCost: cost, note: note.trim() || undefined, occurredOn: occurredOn !== context.today ? occurredOn : undefined, ...(overLimit ? { overLimit: true } : {}) }
        : kind === "ADJUSTED"
          ? { kind, counted: n, note: note.trim() }
          : { kind, quantity: n, note: note.trim() || undefined };
    try {
      const res = await apiFetch<{ item: StockItemDTO; alarm: "LOW" | "OUT" | null }>(`/api/inventory/items/${item.id}/movements`, { method: "POST", body });
      const left = `${countOf(res.item.quantity, res.item.unit)} on hand`;
      // Saved, and the alarm with it: said as news, not as a failure.
      if (res.alarm) toast({ tone: "info", durationMs: 7000, title: res.alarm === "OUT" ? `${res.item.name} has run out` : `${res.item.name} is low`, description: res.alarm === "OUT" ? "Time to reorder." : `${left}: time to reorder.` });
      else toast({ tone: "success", title: copy.done, description: left });
      onClose();
      router.refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === "over_limit") {
        setOverLimit(financeErrorMessage(err));
        return;
      }
      const fields = fieldErrors(err);
      setIssues(fields);
      setError(Object.keys(fields).length ? "Please check the highlighted fields." : financeErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // Changing what is received withdraws a confirmation given for other figures.
  const onQuantity = (value: string) => {
    setQuantity(value);
    setOverLimit(null);
  };
  const hint = (key: string, fallback?: ReactNode) => (issues[key] ? <span className="text-danger">{issues[key]}</span> : fallback);
  const onHand = `${countOf(item.quantity, item.unit)} on hand`;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={copy.title(item.name)} description={copy.description}>
        <form onSubmit={submit} className="space-y-3" noValidate>
          {error ? <Alert>{error}</Alert> : null}
          {kind === "ADJUSTED" ? (
            <Field label={`Counted on the shelf (${item.unit})`} htmlFor={`${id}-quantity`} hint={hint("counted", `The books say ${countOf(item.quantity, item.unit)}`)}>
              <Input id={`${id}-quantity`} inputMode="numeric" value={quantity} onChange={(e) => onQuantity(e.target.value)} autoFocus />
            </Field>
          ) : (
            <div className={kind === "RECEIVED" ? "grid grid-cols-2 gap-3" : undefined}>
              <Field label={`How many (${item.unit})`} htmlFor={`${id}-quantity`} hint={hint("quantity", item.maxLevel !== null && kind === "RECEIVED" ? `${onHand}, limit ${formatNumber(item.maxLevel)}` : onHand)}>
                <Input id={`${id}-quantity`} inputMode="numeric" value={quantity} onChange={(e) => onQuantity(e.target.value)} autoFocus />
              </Field>
              {kind === "RECEIVED" ? (
                <Field label="Cost of one (EGP)" htmlFor={`${id}-cost`} hint={hint("unitCost", isCount(n) && isCount(cost, 0) ? `${formatNumber(n * cost)} EGP in all` : "What was paid for each")}>
                  <Input id={`${id}-cost`} inputMode="numeric" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} />
                </Field>
              ) : null}
            </div>
          )}
          {kind === "RECEIVED" ? (
            <Field label="Received on" htmlFor={`${id}-day`} hint={hint("occurredOn")}>
              <Input id={`${id}-day`} type="date" value={occurredOn} max={context.today} onChange={(e) => setOccurredOn(e.target.value || context.today)} className="w-44" />
            </Field>
          ) : null}
          <Field label={needsReason ? "Why" : "Note (optional)"} htmlFor={`${id}-note`} hint={hint("note", kind === "RECEIVED" ? "The delivery note or bill number" : kind === "USED" ? "What for, if worth saying" : undefined)}>
            <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className="min-h-[3.5rem]" />
          </Field>
          {overLimit ? (
            <Alert>
              {overLimit} Press <strong>Receive anyway</strong> to go ahead, or change how many.
            </Alert>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant={kind === "RECEIVED" ? "success" : kind === "WASTED" ? "danger" : "primary"} disabled={busy}>
              {busy ? copy.busy : overLimit ? "Receive anyway" : copy.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** An item's card: where it stands, everything that moved it, and the actions kept off the row. */
function HistoryDialog({ item, context, canWrite, onPick, onClose }: { item: StockItemDTO; context: InventoryContext; canWrite: boolean; onPick: (sheet: Sheet) => void; onClose: () => void }) {
  const [movements, setMovements] = useState<StockMovementDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    apiFetch<{ movements: StockMovementDTO[] }>(`/api/inventory/items/${item.id}/movements`)
      .then((res) => live && setMovements(res.movements))
      .catch((err: unknown) => live && setError(financeErrorMessage(err)));
    return () => {
      live = false;
    };
  }, [item.id]);
  const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: context.timezone }).format(new Date(iso));
  const signed = (v: number) => (v < 0 ? `−${formatNumber(-v)}` : `+${formatNumber(v)}`);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={item.name} description={`${item.categoryLabel}${item.supplier ? `, from ${item.supplier.name}` : ""}${item.sku ? `, code ${item.sku}` : ""}`} className="max-w-2xl">
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
            <div>
              <dt className="data-label">On hand</dt>
              <dd className="tabular-nums">{countOf(item.quantity, item.unit)}</dd>
            </div>
            <div>
              <dt className="data-label">Value</dt>
              <dd className="tabular-nums">{formatNumber(item.value)} EGP</dd>
            </div>
            <div>
              <dt className="data-label">Alarm level</dt>
              <dd className="tabular-nums">{formatNumber(item.minLevel)}</dd>
            </div>
            <div>
              <dt className="data-label">Limit</dt>
              <dd className="tabular-nums">{item.maxLevel !== null ? formatNumber(item.maxLevel) : "None"}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap items-center gap-2">
            <StockStatusBadge status={item.status} archived={item.archived} />
            {item.averageCost !== null ? <span className="text-xs text-muted-foreground">{formatNumber(item.averageCost)} EGP each on average</span> : null}
          </div>
          {canWrite ? (
            <div className="flex flex-wrap gap-2">
              {!item.archived ? (
                <>
                  <Button type="button" size="sm" variant="outline" onClick={() => onPick("ADJUSTED")}>
                    <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
                    Adjust count
                  </Button>
                  <Button type="button" size="sm" variant="danger-outline" onClick={() => onPick("WASTED")} disabled={item.quantity === 0}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    Write off
                  </Button>
                </>
              ) : null}
              <Button type="button" size="sm" variant="outline" onClick={() => onPick("edit")}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                Edit
              </Button>
            </div>
          ) : null}
          <section aria-label="History" className="space-y-2">
            <h3 className="font-display text-base font-medium">History</h3>
            {error ? <Alert>{error}</Alert> : null}
            {!movements && !error ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
            {movements && !movements.length ? <p className="text-sm text-muted-foreground">Nothing has moved yet. Receive some to start.</p> : null}
            {movements?.length ? (
              <ul className="divide-y divide-border/60 text-sm" data-testid="stock-history">
                {movements.map((m) => (
                  <li key={m.id} className="flex items-start justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p>
                        <span className="font-medium">{m.kindLabel}</span>
                        <span className="text-muted-foreground">
                          {" "}
                          · {when(m.occurredAt)}
                          {m.by ? ` · ${m.by}` : ""}
                        </span>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {m.unitCost !== null ? `${formatNumber(m.unitCost)} EGP each. ` : ""}
                        {m.overLimit ? "Past the limit, confirmed. " : ""}
                        {m.note ?? ""}
                      </p>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p className={m.quantity < 0 ? undefined : "text-success"}>{signed(m.quantity)}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatNumber(m.quantityAfter)} left · {signed(m.valueChange)} EGP
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-xs text-muted-foreground">Nothing here is edited or deleted: a mistake is put right with another movement, such as a count correction.</p>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
