/**
 * The categories a service can belong to. Shared by the server (validation,
 * pay rules by category) and the browser (Settings → Services), so it must
 * stay free of server-only imports.
 */
export const TREATMENT_CATEGORIES = ["hair", "skin", "laser", "injectables", "dental", "physio", "general", "other"] as const;
export type TreatmentCategory = (typeof TREATMENT_CATEGORIES)[number];
export const TREATMENT_CATEGORY_LABELS: Record<TreatmentCategory, string> = {
  hair: "Hair",
  skin: "Skin",
  laser: "Laser",
  injectables: "Injectables",
  dental: "Dental",
  physio: "Physiotherapy",
  general: "General",
  other: "Other",
};
