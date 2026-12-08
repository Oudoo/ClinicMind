import { getActingContext } from "@/lib/auth/session";
import { assertCan, type Permission } from "@/lib/auth/rbac";
import { clientIp } from "@/lib/auth/request";
import type { InventoryActor } from "@/modules/inventory/service";

export type IdParams = { params: Promise<{ id: string }> };

/** The request's session with `permission` checked, and the actor the inventory service records. */
export async function inventoryContext(req: Request, permission: Permission) {
  const ctx = await getActingContext(req);
  if (!ctx) return null;
  assertCan(ctx.role, permission);
  const actor: InventoryActor = { id: ctx.userId, email: ctx.email, ip: clientIp(req), role: ctx.role };
  return { ctx, actor };
}
