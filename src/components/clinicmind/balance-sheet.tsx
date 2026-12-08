import Link from "next/link";
import { formatDateInTz, fromDateKey } from "@/lib/time";
import { formatNumber } from "@/lib/utils";
import { balanceSheetReport, type BalanceLine } from "@/modules/finance/balance-sheet";
import type { ReportScope } from "@/modules/finance/reports";
import { Badge, Bento, Card, SectionTitle } from "@/components/ui/primitives";
import { Alert } from "@/components/ui/field";
import { Kpi } from "@/components/ui/kpi";

/**
 * The balance sheet (modules/finance/balance-sheet.ts): what the clinic holds
 * and owes on a day, each line linked to the page that keeps it, and what the
 * books here do not hold said plainly beside the net position. A server
 * component; the finance reports page shows it.
 */

/** Whole EGP, a true minus sign for a position below zero. */
const egp = (v: number) => (v < 0 ? `−${formatNumber(-v)}` : formatNumber(v));

export async function BalanceSheet({ scope }: { scope: ReportScope }) {
  const r = await balanceSheetReport(scope);
  const tz = scope.timezone;
  const day = (key: string) => formatDateInTz(fromDateKey(key, tz)!, tz, { day: "numeric", month: "short", year: "numeric" });
  const on = r.past ? `on ${day(r.date)}` : "today";
  const side = (title: string, description: string, lines: BalanceLine[], total: number, testId: string) => (
    <Card className="min-w-0 space-y-3" data-testid={testId}>
      <SectionTitle title={title} description={description} />
      <ul className="divide-y divide-border/60">
        {lines.map((l) => (
          <li key={l.key} className="flex items-start justify-between gap-3 py-2.5" data-testid={`balance-line-${l.key}`}>
            <div className="min-w-0">
              <Link href={l.href} className="font-medium underline-offset-2 hover:underline">
                {l.label}
              </Link>
              <p className="text-sm text-muted-foreground">{l.detail}</p>
              {l.asOf === "now" && r.past ? (
                <p className="mt-1">
                  <Badge tone="warning">As it stands now, not on {day(r.date)}</Badge>
                </p>
              ) : null}
            </div>
            <p className="shrink-0 whitespace-nowrap text-right font-medium tabular-nums">{egp(l.amount)}</p>
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-3 border-t border-border pt-3 font-medium">
        <span>Total</span>
        <span className="tabular-nums">{egp(total)} EGP</span>
      </div>
    </Card>
  );
  return (
    <div className="space-y-4" data-testid="balance-sheet">
      <Bento className="lg:grid-cols-3">
        <Kpi label="The clinic holds · EGP" value={egp(r.totals.holds)} hint="stock, and what it is owed" />
        <Kpi label="The clinic owes · EGP" value={egp(r.totals.owes)} hint="bills to pay, and money held for patients" />
        <Kpi label="Net position · EGP" value={egp(r.totals.net)} tone={r.totals.net < 0 ? "warning" : "accent"} hint={`holds less owes, ${on}`} />
      </Bento>

      {r.past ? (
        <Alert tone="info">
          Stock and bills are as they were at the end of {day(r.date)}. What patients, insurers and companies owe, and patients&apos; credit, are only kept as they stand now: those lines are marked, and the net position mixes the two.
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {side("What the clinic holds", "Stock on the shelves at what was paid for it, and money owed to the clinic.", r.holds, r.totals.holds, "balance-holds")}
        {side("What the clinic owes", "Bills not paid yet, and money patients paid ahead that is still theirs.", r.owes, r.totals.owes, "balance-owes")}
      </div>

      <Card className="space-y-2 text-sm" aria-label="What is not in it" data-testid="balance-left-out">
        <h2 className="font-display text-base font-medium">What is not in it</h2>
        <p className="text-muted-foreground">The net position is not what the clinic is worth. These are not kept in the clinic&apos;s books here, or have no figure that is true of a given day, so they are left out rather than guessed:</p>
        <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
          {r.notIncluded.map((what) => (
            <li key={what}>{what}</li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
