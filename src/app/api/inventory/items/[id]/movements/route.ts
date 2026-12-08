import { isSameOrigin, crossOriginRejected } from "@/lib/auth/request";
import { handleApiError, ok, unauthorized } from "@/lib/api";
import { listStockMovements, recordStockMovement } from "@/modules/inventory/service";
import { financeErrorResponse } from "../../../../procedures/_lib/errors";
import { inventoryContext, type IdParams } from "../../../_lib/context";

export const dynamic = "force-dynamic";

/** `GET /api/inventory/items/[id]/movements` (`inventory:read`) — the item's movements, the newest first. → `{ movements }`. */
export async function GET(req: Request, { params }: IdParams) {
  try {
    const { id } = await params;
    const c = await inventoryContext(req, "inventory:read");
    if (!c) return unauthorized();
    return ok({ movements: await listStockMovements(c.ctx.tenantId, id) });
  } catch (err) {
    return financeErrorResponse(err) ?? handleApiError(err);
  }
}

/**
 * `POST /api/inventory/items/[id]/movements` (`inventory:write`) — move stock, one of:
 * `{ kind: "RECEIVED", quantity, unitCost, note?, overLimit? }` (409 `over_limit` past the item's limit, until
 * `overLimit: true`), `{ kind: "USED", quantity, note? }` and `{ kind: "WASTED", quantity, note }` (409
 * `insufficient_stock` for more than is on hand), `{ kind: "ADJUSTED", counted, note }` (a count correction);
 * each with `occurredOn?` (YYYY-MM-DD). Nothing is edited or deleted afterwards.
 * → 201 `{ item, movement, alarm }`, `alarm` "LOW" or "OUT" when this movement set it off.
 */
export async function POST(req: Request, { params }: IdParams) {
  try {
    const { id } = await params;
    if (!isSameOrigin(req)) return crossOriginRejected();
    const c = await inventoryContext(req, "inventory:write");
    if (!c) return unauthorized();
    return ok(await recordStockMovement(c.ctx.tenantId, id, await req.json().catch(() => null), c.actor), { status: 201 });
  } catch (err) {
    return financeErrorResponse(err) ?? handleApiError(err);
  }
}
