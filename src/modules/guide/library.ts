import { CLINICAL } from "./guides/clinical";
import { FRONT_DESK } from "./guides/front-desk";
import { MONEY_AND_ADMIN } from "./guides/money-and-admin";
import { isHiddenPath } from "@/modules/clinic-modules/registry";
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

/**
 * The guides for a clinic that switched some modules off (Settings, Modules):
 * a guide whose start screen is in a hidden module, or that names one in
 * `modules`, is left out, and so is a step that happens on a hidden module's
 * screen. With nothing hidden this is the library itself.
 */
export function guidesFor(hidden: readonly string[]): readonly GuideArticle[] {
  if (!hidden.length) return GUIDES;
  const out: GuideArticle[] = [];
  for (const guide of GUIDES) {
    if (isHiddenPath(guide.start.href, hidden)) continue;
    if (guide.modules?.some((key) => hidden.includes(key))) continue;
    const steps = guide.steps.filter((step) => !step.href || !isHiddenPath(step.href, hidden));
    if (!steps.length) continue;
    out.push(steps.length === guide.steps.length ? guide : { ...guide, steps });
  }
  return out;
}
