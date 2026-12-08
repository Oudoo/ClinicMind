import { CLINICAL } from "./guides/clinical";
import { FRONT_DESK } from "./guides/front-desk";
import { MONEY_AND_ADMIN } from "./guides/money-and-admin";
import type { GuideArticle } from "./types";

/**
 * Every guide, written against the screens as they are (button, tab and field
 * names are the screens' own). When a screen changes, change its guide: the
 * AI answers only from these, so a stale guide gives a stale answer.
 */
export const GUIDES: readonly GuideArticle[] = [...FRONT_DESK, ...CLINICAL, ...MONEY_AND_ADMIN];

const BY_ID = new Map(GUIDES.map((g) => [g.id, g]));

export function guideById(id: string): GuideArticle | undefined {
  return BY_ID.get(id);
}
