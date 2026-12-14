import type { UserRole } from "@prisma/client";
import type { Permission } from "@/lib/auth/rbac";

/**
 * The "How do I…" guide: a library of task guides written against the real
 * screens (every label in a step is the label on the screen), searched
 * deterministically and, when an AI provider is configured, turned into an
 * answer by a model that may only use the guides it is given.
 */

export const GUIDE_AREAS = ["Front desk", "Clinical", "Money", "Reports", "Settings", "Your account"] as const;
export type GuideArea = (typeof GUIDE_AREAS)[number];

export interface GuideStep {
  text: string;
  /** A screen this step happens on, linked from the answer. */
  href?: string;
}

export interface GuideAccess {
  /** Any one of these permissions opens the task. */
  anyOf?: Permission[];
  /** Only these roles (in addition to any permission rule). */
  roles?: UserRole[];
  /** Needs the clinician mark (signing, the AI assistant, the evidence panel). */
  clinician?: boolean;
  /** Who that means, in words, for the answer ("Doctors and the clinic owner"). */
  who: string;
}

export interface GuideArticle {
  id: string;
  title: string;
  area: GuideArea;
  /** Ways people ask for this task, in English and Arabic; searched with the title. */
  asks: string[];
  /** Extra search words that are not in the title or steps (synonyms, screen names). */
  keywords?: string[];
  /** Where the task starts. */
  start: { href: string; label: string };
  steps: GuideStep[];
  /** What to know: required fields, what happens next, where the result shows. */
  notes?: string[];
  /**
   * Modules (keys of modules/clinic-modules/registry.ts) the task needs beyond its start screen.
   * A clinic that switched one of them off does not get this guide (see `guidesFor`).
   */
  modules?: string[];
  /** Absent: everyone signed in to the clinic can do it. */
  access?: GuideAccess;
  related?: string[];
}
