import type { Metadata } from "next";
import LeadsPage from "../leads/page";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Follow-ups" };

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * `/dashboard/follow-ups` — the desk's follow-up calls, as a page of its own in the menu.
 * It is the leads page open on its follow-ups tab; the filters and scopes work the same.
 */
export default async function FollowUpsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  return LeadsPage({ searchParams: Promise.resolve({ ...sp, tab: "follow-ups" }) });
}
