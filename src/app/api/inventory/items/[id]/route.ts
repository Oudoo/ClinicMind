import { isSameOrigin, crossOriginRejected } from "@/lib/auth/request";
import { handleApiError, ok, unauthorized } from "@/lib/api";
import { getStockItem, listStockMovements, updateStockItem } from "@/modules/inventory/service";
import { financeErrorResponse } from "../../../procedures/_lib/errors";
import { inventoryContext, type IdParams } from "../../_lib/context";

export const dynamic = "force-dynamic";

/** `GET /api/inventory/items/[id]` (`inventory:read`) — the item with its movements, the newest first. → `{ item, movements }`. */
export async function GET(req: Request, { params }: IdParams) {
  try {
    const { id } = await params;
    const c = await inventoryContext(req, "inventory:read");
    if (!c) return unauthorized();
    const [item, movements] = await Promise.all([getStockItem(c.ctx.tenantId, id), listStockMovements(c.ctx.tenantId, id)]);
    return ok({ item, movements });
  } catch (err) {
    return financeErrorResponse(err) ?? handleApiError(err);
  }
}

/**
 * `PATCH /api/inventory/items/[id]` (`inventory:write`)
 * `{ name, unit, category, sku?, minLevel, maxLevel?, supplierId?, archived? }` — the details as the form holds
 * them; what is on hand is not among them (it moves through movements only). Archiving needs nothing on hand
 * (409 `stock_on_hand`). → `{ item }`.
 */
export async function PATCH(req: Request, { params }: IdParams) {
  try {
    const { id } = await params;
    if (!isSameOrigin(req)) return crossOriginRejected();
    const c = await inventoryContext(req, "inventory:write");
    if (!c) return unauthorized();
    return ok({ item: await updateStockItem(c.ctx.tenantId, id, await req.json().catch(() => null), c.actor) });
  } catch (err) {
    return financeErrorResponse(err) ?? handleApiError(err);
  }
}
