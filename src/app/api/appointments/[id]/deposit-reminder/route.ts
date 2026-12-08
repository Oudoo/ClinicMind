import { getActingContext } from "@/lib/auth/session";
import { assertCan } from "@/lib/auth/rbac";
import { clientIp, crossOriginRejected, isSameOrigin } from "@/lib/auth/request";
import { handleApiError, ok, unauthorized } from "@/lib/api";
import { remindDepositNow } from "@/modules/appointments/deposits";
import { FinanceError } from "@/modules/finance/errors";
import { financeErrorResponse } from "../../../procedures/_lib/errors";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * `POST /api/appointments/[id]/deposit-reminder` (`payments:write`) — ask the patient now, on WhatsApp in
 * their language, for the deposit still due on an upcoming appointment. 404 for a booking of another clinic,
 * 409 when no deposit is due any more (`nothing_due`), the patient said no to reminders (`no_consent`) or has
 * no number (`no_phone`), 429 `reminded_recently` with `Retry-After` when one went in the last 12 hours.
 * → `{ delivery, conversationId }` (`delivery` LOGGED: no channel is connected, it is on the conversation to send by hand).
 */
export async function POST(req: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!isSameOrigin(req)) return crossOriginRejected();
    const ctx = await getActingContext(req);
    if (!ctx) return unauthorized();
    assertCan(ctx.role, "payments:write");
    return ok(await remindDepositNow(ctx.tenantId, id, { id: ctx.userId, email: ctx.email, ip: clientIp(req) }));
  } catch (err) {
    const response = financeErrorResponse(err);
    if (response && err instanceof FinanceError && err.status === 429) response.headers.set("Retry-After", String(err.extra.retryAfterSeconds ?? 60));
    return response ?? handleApiError(err);
  }
}
