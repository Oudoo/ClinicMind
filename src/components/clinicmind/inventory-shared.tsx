import { AlertTriangle, ArrowUpToLine, Ban, CircleCheck, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/primitives";
import { STOCK_STATUS_LABELS, type StockStatusValue } from "@/modules/inventory/constants";
import type { BadgeTone } from "./patient-shared";

/** How each state reads: its tone and a mark of its own, so none is told by colour alone. */
const STYLE: Record<StockStatusValue, { tone: BadgeTone; Icon: LucideIcon }> = {
  OUT: { tone: "danger", Icon: Ban },
  LOW: { tone: "warning", Icon: AlertTriangle },
  OVER: { tone: "accent", Icon: ArrowUpToLine },
  OK: { tone: "success", Icon: CircleCheck },
};

/** Where an item stands: out, low (at or below its alarm level), over its limit, or in stock. */
export function StockStatusBadge({ status, archived = false }: { status: StockStatusValue; archived?: boolean }) {
  if (archived) return <Badge>No longer kept</Badge>;
  const { tone, Icon } = STYLE[status];
  return (
    <Badge tone={tone} className="gap-1">
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      {STOCK_STATUS_LABELS[status]}
    </Badge>
  );
}
