/**
 * The vocabulary of inventory, shared by the service, the API and the client
 * components. Deliberately free of server imports.
 */
export const STOCK_CATEGORIES = ["CONSUMABLES", "MEDICINES", "INJECTABLES", "KITS", "DEVICE", "SKINCARE", "CLEANING", "OFFICE", "OTHER"] as const;
export type StockCategoryValue = (typeof STOCK_CATEGORIES)[number];

export const STOCK_CATEGORY_LABELS: Record<StockCategoryValue, string> = {
  CONSUMABLES: "Consumables",
  MEDICINES: "Medicines and anaesthetics",
  INJECTABLES: "Injectables",
  KITS: "Procedure kits",
  DEVICE: "Laser and device supplies",
  SKINCARE: "Skin care products",
  CLEANING: "Cleaning and sterilising",
  OFFICE: "Office and printing",
  OTHER: "Other",
};

export const STOCK_MOVEMENT_KINDS = ["RECEIVED", "USED", "ADJUSTED", "WASTED"] as const;
export type StockMovementKindValue = (typeof STOCK_MOVEMENT_KINDS)[number];

export const STOCK_MOVEMENT_LABELS: Record<StockMovementKindValue, string> = {
  RECEIVED: "Received",
  USED: "Used",
  ADJUSTED: "Count corrected",
  WASTED: "Written off",
};

/** Where an item stands: nothing left, at or below its alarm level, above its limit, or fine. */
export const STOCK_STATUSES = ["OUT", "LOW", "OVER", "OK"] as const;
export type StockStatusValue = (typeof STOCK_STATUSES)[number];

export const STOCK_STATUS_LABELS: Record<StockStatusValue, string> = {
  OUT: "Out",
  LOW: "Low",
  OVER: "Over the limit",
  OK: "In stock",
};

/** The lists on the Inventory page. "Low" is everything at or below its alarm level, what has run out with it. */
export const STOCK_FILTERS = ["all", "low", "out", "over"] as const;
export type StockFilter = (typeof STOCK_FILTERS)[number];

/** The most of one item a branch can hold or move at once: keeps a slip of the hand out of the books. */
export const MAX_STOCK_QUANTITY = 100_000;
/** The most all of one item can be worth, whole EGP (the column is a 32-bit integer). */
export const MAX_STOCK_VALUE = 2_000_000_000;

export const STOCK_UNIT_SUGGESTIONS = ["box", "piece", "vial", "syringe", "bottle", "tube", "pack", "kit", "roll", "pair"] as const;

interface Levels {
  quantity: number;
  minLevel: number;
  maxLevel: number | null;
}

/** Low is at or below the alarm level (out included); the badge says the most pressing of them. */
export const isLowStock = (item: Levels) => item.quantity <= item.minLevel;
export const isOutOfStock = (item: Levels) => item.quantity === 0;
export const isOverLimit = (item: Levels) => item.maxLevel !== null && item.quantity > item.maxLevel;

export function stockStatus(item: Levels): StockStatusValue {
  if (isOutOfStock(item)) return "OUT";
  if (isLowStock(item)) return "LOW";
  if (isOverLimit(item)) return "OVER";
  return "OK";
}

/**
 * "3 boxes", "1 vial": a count with its unit. Units are the clinic's own
 * words, so only a plain single word takes a plural; anything else ("pack of
 * 10") is left as written.
 */
export function countOf(n: number, unit: string): string {
  const count = new Intl.NumberFormat("en-US").format(n);
  const word = unit.trim();
  if (Math.abs(n) === 1 || !/^[a-z]+$/.test(word)) return `${count} ${word}`;
  if (/(s|x|z|ch|sh)$/.test(word)) return `${count} ${word}es`;
  if (/[^aeiou]y$/.test(word)) return `${count} ${word.slice(0, -1)}ies`;
  return `${count} ${word}s`;
}
