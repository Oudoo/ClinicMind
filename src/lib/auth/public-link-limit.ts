import { createHash } from "node:crypto";
import { tooManyRequests } from "@/lib/api";
import { forgive, rateLimit } from "./rate-limit";
import { clientIp } from "./request";

/**
 * Budgets for the pages a patient opens from a link (the onboarding form, the
 * aftercare check-in, a treatment plan): the token in the link is the
 * credential.
 *
 * Patients often open these in the clinic, on the clinic's network, so use is
 * not counted against the address as a whole:
 *
 *  - each link has its own budget per address. A waiting room full of people,
 *    each on their own link, shares nothing; the desk link every new patient
 *    uses has a budget sized for a busy morning on one network; and nobody
 *    elsewhere can use up a clinic's link for the people in the clinic.
 *  - an address is counted, across all links, only for the ones it gets wrong
 *    (a 404). Each request is counted before the link is checked and forgiven
 *    when the link is good, so a burst of guesses cannot slip in under the limit.
 */
export const PUBLIC_LINK_WINDOW_MS = 15 * 60_000;
/** Dead or unknown links one address may ask for per window, across every kind of link. */
export const PUBLIC_LINK_MISS_LIMIT = 300;

const linkKey = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 32);

/**
 * Run a public link's handler inside its budgets. `scope` names the kind of
 * call ("intake:get"); `limit` is how many of them one address makes on one
 * link per window.
 */
export async function withLinkBudget(scope: string, req: Request, token: string, limit: number, handler: () => Promise<Response>): Promise<Response> {
  const address = clientIp(req) ?? "unknown";
  const missKey = `public-link:miss:${address}`;
  const misses = rateLimit(missKey, PUBLIC_LINK_MISS_LIMIT, PUBLIC_LINK_WINDOW_MS);
  if (!misses.ok) return tooManyRequests(misses.retryAfterSeconds);
  const perLink = rateLimit(`${scope}:${address}:${linkKey(token)}`, limit, PUBLIC_LINK_WINDOW_MS);
  if (!perLink.ok) {
    forgive(missKey);
    return tooManyRequests(perLink.retryAfterSeconds);
  }

  let res: Response;
  try {
    res = await handler();
  } catch (err) {
    forgive(missKey);
    throw err;
  }
  if (res.status !== 404) forgive(missKey);
  return res;
}
