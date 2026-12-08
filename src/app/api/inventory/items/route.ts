import { isSameOrigin, crossOriginRejected } from "@/lib/auth/request";
import { handleApiError, ok, unauthorized } from "@/lib/api";
import { createStockItem, listStock } from "@/modules/inventory/service";
import { financeErrorResponse } from "../../procedures/_lib/errors";
import { inventoryContext } from "../_lib/context";

export const dynamic = "force-dynamic";

/**
 * `GET /api/inventory/items` (`inventory:read`) `?filter=all|low|out|over&clinicId=&q=&archived=1`
 * — the supplies a branch keeps (or every branch's), what needs attention first, with the figures of all of them.
 * → `{ list }`.
 */
export async function GET(req: Request) {
  try {
    const c = await inventoryContext(req, "inventory:read");
    if (!c) return unauthorized();
    return ok({ list: await listStock(c.ctx.tenantId, Object.fromEntries(new URL(req.url).searchParams)) });
  } catch (err) {
    return financeErrorResponse(err) ?? handleApiError(err);
  }
}

/**
 * `POST /api/inventory/items` (`inventory:write`)
 * `{ name, unit, category?, sku?, minLevel?, maxLevel?, supplierId?, clinicId?, opening?: { quantity, unitCost } }`
 * — 409 when the branch has an item of that name. → 201 `{ item }`.
 */
export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) return crossOriginRejected();
    const c = await inventoryContext(req, "inventory:write");
    if (!c) return unauthorized();
    return ok({ item: await createStockItem(c.ctx.tenantId, await req.json().catch(() => null), c.actor) }, { status: 201 });
  } catch (err) {
    return financeErrorResponse(err) ?? handleApiError(err);
  }
}
