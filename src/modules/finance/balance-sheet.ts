import { dateKeyInTz } from "@/lib/time";
import { stockValueBefore } from "@/modules/inventory/service";
import { toCsv } from "@/modules/reporting/csv";
import { billsOwedOn } from "./expenses";
import { owedByAgeReport } from "./monthly-reports";
import type { ReportScope } from "./reports";

/**
 * The balance sheet: what the clinic holds and what it owes on a day, from
 * the figures the other pages already keep, and the difference between them.
 * It defines no figure of its own:
 *
 *   inventory at cost   = the stock movements up to the day (modules/inventory)
 *   owed by patients    = "Owed by age": what is due on their open invoices
 *   owed by insurers    = "Owed by age": each payer's claims (modules/insurance)
 *   owed to suppliers   = the bills dated up to the day, less what was paid by then (expenses.ts)
 *   patients in credit  = the money patients paid ahead ("Balances & invoices")
 *
 * Stock and bills can be worked out as of any day. What patients and payers
 * owe, and patients' credit, are only kept as they stand now: for a day in
 * the past those lines say so rather than guess. What the books do not hold
 * (bank balances, equipment, loans, the owner's capital) is named as left
 * out, and so are the cash in the drawers and doctors' pay not paid yet:
 * neither has a figure here that is true of a given day.
 */
export type BalanceLineKey = "inventory" | "patients" | "payers" | "bills" | "credit";

export interface BalanceLine {
  key: BalanceLineKey;
  label: string;
  amount: number;
  /** "day": as of the day chosen. "now": only kept as it stands today. */
  asOf: "day" | "now";
  /** What the figure is made of, in a line. */
  detail: string;
  /** Where it is kept, line by line. */
  href: string;
}

export interface BalanceSheetReport {
  /** The day chosen (YYYY-MM-DD) and today, on the clinic's clock. */
  date: string;
  today: string;
  /** A day before today: the lines only kept "now" are marked. */
  past: boolean;
  holds: BalanceLine[];
  owes: BalanceLine[];
  totals: { holds: number; owes: number; net: number };
  /** What a full balance sheet has that the clinic's books here do not. */
  notIncluded: string[];
}

/** Named on the page and in the file, so the net position is never read as the clinic's worth. */
export const BALANCE_SHEET_LEFT_OUT = [
  "Money in the bank, and cash in the drawers or the safe",
  "Equipment, devices and furniture",
  "Loans and what is owed on them",
  "The owner's capital and drawings",
  "Doctors' pay earned and not paid yet",
  "Work done and not invoiced yet",
] as const;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export async function balanceSheetReport(scope: ReportScope, now: Date = new Date()): Promise<BalanceSheetReport> {
  const date = scope.period.fromKey;
  const today = dateKeyInTz(now, scope.timezone);
  // The end of the day chosen: everything dated before it counts.
  const before = scope.period.to;
  const [stock, owed, bills] = await Promise.all([
    stockValueBefore(scope.tenantId, before, { clinicId: scope.clinicId }),
    owedByAgeReport(scope, now),
    // The owner's report: every bill, salaries with the rest.
    billsOwedOn(scope.tenantId, date, { before, clinicId: scope.clinicId, role: "CLINIC_OWNER" }),
  ]);
  const patients = owed.rows.find((r) => r.kind === "PATIENTS");
  const payers = owed.rows.filter((r) => r.kind !== "PATIENTS");
  const payersOwe = payers.reduce((s, r) => s + r.total, 0);
  const claims = payers.reduce((s, r) => s + r.count, 0);

  const holds: BalanceLine[] = [
    {
      key: "inventory",
      label: "Inventory, at cost",
      amount: stock.value,
      asOf: "day",
      detail: stock.items ? `${count(stock.items, "item")} on the shelves, at the average price paid` : "Nothing on the shelves",
      href: `/dashboard/finance/inventory${scope.clinicId ? `?clinicId=${scope.clinicId}` : ""}`,
    },
    {
      key: "patients",
      label: "Owed by patients",
      amount: patients?.total ?? 0,
      asOf: "now",
      detail: patients?.count ? `Due on ${count(patients.count, "open invoice")}` : "No invoice with anything due",
      href: "/dashboard/finance/reports?report=owed",
    },
    {
      key: "payers",
      label: "Owed by insurers and companies",
      amount: payersOwe,
      asOf: "now",
      detail: claims ? `On ${count(claims, "claim")} from ${count(payers.length, "payer")}` : "No claim with anything owed",
      href: "/dashboard/finance/insurance",
    },
  ];
  const owes: BalanceLine[] = [
    {
      key: "bills",
      label: "Owed to suppliers",
      amount: bills.amount,
      asOf: "day",
      detail: bills.bills ? `${count(bills.bills, "bill")} not paid in full` : "No bill left to pay",
      href: "/dashboard/finance/expenses?view=due",
    },
    {
      key: "credit",
      label: "Patients in credit",
      amount: owed.credit,
      asOf: "now",
      detail: `${owed.inCredit ? `Paid ahead by ${count(owed.inCredit, "patient")}, held for them` : "No patient has paid ahead"}${scope.clinicId && owed.inCredit ? " (the whole clinic's: credit belongs to no branch)" : ""}`,
      href: "/dashboard/finance/reports?report=balances",
    },
  ];
  const totals = { holds: holds.reduce((s, l) => s + l.amount, 0), owes: owes.reduce((s, l) => s + l.amount, 0), net: 0 };
  totals.net = totals.holds - totals.owes;
  return { date, today, past: date < today, holds, owes, totals, notIncluded: [...BALANCE_SHEET_LEFT_OUT] };
}

/** "as of 3 Dec" or "as it stands now": the line's own date, said when the day chosen is in the past. */
export const balanceLineAsOf = (line: BalanceLine, r: Pick<BalanceSheetReport, "date" | "today" | "past">) => (line.asOf === "now" && r.past ? `As it stands now (${r.today}), not on ${r.date}` : `As of ${r.date}`);

export async function balanceSheetCsv(scope: ReportScope, now: Date = new Date()): Promise<{ filename: string; csv: string }> {
  const r = await balanceSheetReport(scope, now);
  const rows = (side: string, lines: BalanceLine[]) => lines.map((l) => [side, l.label, l.amount, balanceLineAsOf(l, r), l.detail]);
  return {
    filename: `balance-sheet-${r.date}.csv`,
    csv: toCsv(
      ["Side", "Line", "Amount (EGP)", "Counted", "What it is"],
      [
        ...rows("Holds", r.holds),
        ["Holds", "Total", r.totals.holds, "", ""],
        ...rows("Owes", r.owes),
        ["Owes", "Total", r.totals.owes, "", ""],
        ["Net position", "Holds less owes", r.totals.net, "", ""],
        ...r.notIncluded.map((what) => ["Not included", what, "", "", ""]),
      ],
    ),
  };
}
