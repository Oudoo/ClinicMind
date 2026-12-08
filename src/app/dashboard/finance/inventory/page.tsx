import type { Metadata } from "next";
import Link from "next/link";
import { getActingContext } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { TenantScopeError } from "@/lib/tenant-scope";
import { cn, formatNumber } from "@/lib/utils";
import { countOf, STOCK_FILTERS, type StockFilter } from "@/modules/inventory/constants";
import { inventoryFormContext, listStock } from "@/modules/inventory/service";
import { Bento, Card, EmptyState, Metric, SectionTitle } from "@/components/ui/primitives";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FilterForm } from "@/components/ui/filter-form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { NotForRole } from "@/components/clinicmind/report-shared";
import { NewStockItemButton, StockItemActions } from "@/components/clinicmind/inventory-actions";
import { StockStatusBadge } from "@/components/clinicmind/inventory-shared";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Inventory" };

type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const FILTER_LABELS: Record<StockFilter, string> = { all: "All", low: "Low", out: "Out", over: "Over the limit" };

/**
 * `/dashboard/finance/inventory?filter=all|low|out|over&clinicId=&q=&archived=1`
 * — what the clinic keeps in stock: how many of each and what they cost, what
 * is at or below its alarm level (first in the list), and the movements that
 * change it (receive, use, correct the count, write off).
 */
export default async function InventoryPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const ctx = await getActingContext();
  if (!ctx) return null;
  if (!can(ctx.role, "inventory:read")) {
    return (
      <div className="space-y-6">
        <SectionTitle title="Inventory" />
        <NotForRole title="Not available for your role" hint="The inventory is for the front desk, the nurses, the doctors and the clinic owner." />
      </div>
    );
  }
  const q = first(sp.q)?.trim() ?? "";
  const archived = first(sp.archived) === "1";
  const query = { filter: first(sp.filter), clinicId: first(sp.clinicId) || undefined, q: q || undefined, archived };
  const [list, context] = await Promise.all([
    // A branch that is not the clinic's (an old link): every branch instead.
    listStock(ctx.tenantId, query).catch((err: unknown) => {
      if (err instanceof TenantScopeError) return listStock(ctx.tenantId, { ...query, clinicId: undefined });
      throw err;
    }),
    inventoryFormContext(ctx.tenantId),
  ]);
  const canWrite = can(ctx.role, "inventory:write");
  const { summary } = list;
  const branches = context.clinics.length > 1;
  const counts: Record<StockFilter, number> = { all: summary.items, low: summary.low, out: summary.out, over: summary.over };
  const filterHref = (filter: StockFilter) => {
    const params = new URLSearchParams({ ...(filter !== "all" ? { filter } : {}), ...(list.clinicId ? { clinicId: list.clinicId } : {}), ...(q ? { q } : {}), ...(archived ? { archived: "1" } : {}) });
    const text = params.toString();
    return `/dashboard/finance/inventory${text ? `?${text}` : ""}`;
  };
  const plural = (n: number, word: string) => `${formatNumber(n)} ${word}${n === 1 ? "" : "s"}`;
  const nothing = q
    ? { title: "No item matches", hint: "Try another name or code." }
    : list.filter === "low"
      ? { title: "Nothing is low", hint: "Every item is above its alarm level." }
      : list.filter === "out"
        ? { title: "Nothing has run out", hint: "Every item has some on hand." }
        : list.filter === "over"
          ? { title: "Nothing is over its limit", hint: "No item holds more than its limit." }
          : { title: "No item yet", hint: canWrite ? "Add what the clinic keeps with New item: gloves, vials, kits." : "The front desk, the nurses or the owner add what the clinic keeps." };

  return (
    <div className="space-y-6">
      <SectionTitle
        title="Inventory"
        description="What the clinic keeps in stock: how many of each, what they cost, and what is running low. Stock changes only by receiving, using, correcting a count or writing off."
        action={canWrite ? <NewStockItemButton context={context} /> : undefined}
      />

      <Bento>
        <Metric label="Items" value={formatNumber(summary.items)} hint={list.clinicId ? "Kept at this branch" : "Kept in stock"} />
        <Metric label="Stock value · EGP" value={formatNumber(summary.value)} hint="What is on hand cost, at the average price paid" tone="accent" />
        <Metric label="Low" value={formatNumber(summary.low)} hint={summary.low ? "At or below their alarm level: time to reorder" : "Nothing at its alarm level"} tone={summary.low ? "warning" : "default"} />
        <Metric label="Out" value={formatNumber(summary.out)} hint={summary.out ? "None left on hand" : "Nothing has run out"} tone={summary.out ? "warning" : "default"} />
      </Bento>

      <nav aria-label="Stock lists" className="-mx-1 overflow-x-auto px-1">
        <ul className="inline-flex h-auto min-w-max items-center gap-0.5 rounded-lg bg-muted p-1 sm:gap-1">
          {STOCK_FILTERS.map((f) => {
            const active = f === list.filter;
            return (
              <li key={f}>
                <Link
                  href={filterHref(f)}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-3",
                    active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {FILTER_LABELS[f]}
                  {f !== "all" && counts[f] ? (
                    <span className={cn("rounded-md px-1.5 text-xs tabular-nums", f === "over" ? "bg-card text-muted-foreground" : "bg-danger/10 text-danger")} title={`${plural(counts[f], "item")}`}>
                      {counts[f]}
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <Card className="overflow-hidden p-0">
        <FilterForm className="flex flex-wrap items-end gap-3 border-b border-border p-4" role="search" aria-label="Search the inventory">
          {list.filter !== "all" ? <input type="hidden" name="filter" value={list.filter} /> : null}
          <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs text-muted-foreground">
            Search
            <Input name="q" defaultValue={q} placeholder="An item's name or code" />
          </label>
          {branches ? (
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              Branch
              <Select name="clinicId" defaultValue={list.clinicId ?? ""} className="w-52">
                <option value="">Every branch</option>
                {context.clinics.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
          <label className="flex h-10 items-center gap-2 text-sm">
            <Checkbox name="archived" value="1" defaultChecked={archived} />
            With those no longer kept
          </label>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </FilterForm>
        {list.items.length ? (
          <Table aria-label="Inventory" data-testid="stock-table">
            <THead>
              <TR className="hover:bg-transparent">
                <TH>Item</TH>
                <TH className="hidden xl:table-cell">Category</TH>
                <TH className="text-right">On hand</TH>
                <TH className="hidden text-right md:table-cell">Alarm level</TH>
                <TH className="hidden text-right md:table-cell">Limit</TH>
                <TH className="hidden text-right sm:table-cell">Value</TH>
                <TH className="hidden sm:table-cell">Status</TH>
                <TH className="hidden text-right sm:table-cell">Act</TH>
              </TR>
            </THead>
            <TBody>
              {list.items.map((item) => (
                <TR key={item.id} className={item.archived ? "text-muted-foreground" : undefined} data-status={item.status}>
                  <TD>
                    <div className="font-medium">{item.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {[item.sku, item.supplier?.name, branches ? item.clinic.name : null].filter(Boolean).join(" · ")}
                    </div>
                    <div className="text-xs text-muted-foreground xl:hidden">{item.categoryLabel}</div>
                    <div className="text-xs text-muted-foreground md:hidden">
                      Alarm at {formatNumber(item.minLevel)}
                      {item.maxLevel !== null ? `, limit ${formatNumber(item.maxLevel)}` : ""}
                    </div>
                    <div className="mt-2 space-y-2 sm:hidden">
                      <StockStatusBadge status={item.status} archived={item.archived} />
                      <StockItemActions item={item} context={context} canWrite={canWrite} />
                    </div>
                  </TD>
                  <TD className="hidden text-xs xl:table-cell">{item.categoryLabel}</TD>
                  <TD className="whitespace-nowrap text-right align-top tabular-nums sm:align-middle">{countOf(item.quantity, item.unit)}</TD>
                  <TD className="hidden whitespace-nowrap text-right tabular-nums md:table-cell">{formatNumber(item.minLevel)}</TD>
                  <TD className="hidden whitespace-nowrap text-right tabular-nums md:table-cell">{item.maxLevel !== null ? formatNumber(item.maxLevel) : <span className="text-muted-foreground">None</span>}</TD>
                  <TD className="hidden whitespace-nowrap text-right tabular-nums sm:table-cell">{formatNumber(item.value)}</TD>
                  <TD className="hidden sm:table-cell">
                    <StockStatusBadge status={item.status} archived={item.archived} />
                  </TD>
                  <TD className="hidden text-right sm:table-cell">
                    <StockItemActions item={item} context={context} canWrite={canWrite} />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        ) : (
          <div className="p-6">
            <EmptyState title={nothing.title} hint={nothing.hint} />
          </div>
        )}
        {list.items.length ? (
          <p className="border-t border-border px-4 py-3 text-right text-sm">
            <span className="data-label mr-2">{plural(list.items.length, "item")} listed, worth</span>
            <span className="tabular-nums">{formatNumber(list.items.reduce((s, i) => s + i.value, 0))} EGP</span>
          </p>
        ) : null}
      </Card>
    </div>
  );
}
