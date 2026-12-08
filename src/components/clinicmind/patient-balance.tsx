import Link from "next/link";
import { Badge } from "@/components/ui/primitives";
import { formatNumber } from "@/lib/utils";
import { balanceWords } from "@/modules/finance/ledger-copy";

/**
 * The patient's balance: "In credit 600 EGP" as a chip (nothing, or
 * "Settled", when the account is square). What is owed is something to do,
 * so with `payPatientId` it is a link, "Take 2,400 EGP", that opens the
 * payment on the patient's record with the amount filled in; without it, the
 * chip "Owes 2,400 EGP". Shown to the roles that take payments, on the
 * patient header and wherever patients check in.
 */
export function BalanceChip({
  balance,
  showSettled = false,
  payPatientId,
  className,
}: {
  balance: number | null | undefined;
  showSettled?: boolean;
  /** Owed money becomes "Take N EGP", opening the payment on this patient's record. */
  payPatientId?: string;
  className?: string;
}) {
  if (balance === null || balance === undefined) return null;
  if (balance === 0) return showSettled ? <Badge tone="success" className={className}>Settled</Badge> : null;
  if (balance > 0 && payPatientId) {
    return (
      <Link
        href={`/dashboard/patients/${payPatientId}?pay=1`}
        title="What the patient owes now: take it"
        className={`inline-flex h-6 items-center whitespace-nowrap rounded-md border border-warning/40 px-2 text-xs font-medium tabular-nums text-warning transition-colors hover:bg-warning/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${className ?? ""}`}
      >
        Take {formatNumber(balance)} EGP
      </Link>
    );
  }
  return (
    <Badge tone={balance > 0 ? "warning" : "accent"} className={className} title={balance > 0 ? "What the patient owes now" : "Paid ahead, not yet used"}>
      {balanceWords(balance)}
    </Badge>
  );
}
