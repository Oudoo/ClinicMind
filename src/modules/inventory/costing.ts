/**
 * What stock costs, at the weighted average: a receipt adds its units at what
 * they cost; units going out take their share of the value with them, rounded
 * to whole EGP, so the last unit out takes whatever is left and nothing on
 * hand is worth exactly nothing. Pure: the service and the seed both use it.
 */
export interface OnHand {
  quantity: number;
  /** What is on hand cost, whole EGP. */
  value: number;
}

export interface StockChange {
  /** Units in (more than zero) or out (less than zero). */
  quantity: number;
  /** What it does to the value, whole EGP (signed). */
  valueChange: number;
}

const after = (onHand: OnHand, change: StockChange): OnHand => ({ quantity: onHand.quantity + change.quantity, value: onHand.value + change.valueChange });

/** `quantity` units in at `unitCost` each. */
export function receive(onHand: OnHand, quantity: number, unitCost: number): StockChange & { after: OnHand } {
  const change = { quantity, valueChange: quantity * unitCost };
  return { ...change, after: after(onHand, change) };
}

/** The value that leaves with `quantity` units: their share of what is on hand, all of it with the last unit. */
export function valueOut(onHand: OnHand, quantity: number): number {
  if (quantity >= onHand.quantity) return onHand.value;
  return Math.round((onHand.value * quantity) / onHand.quantity);
}

/** `quantity` units out (used or written off). The caller refuses more than is on hand first. */
export function takeOut(onHand: OnHand, quantity: number): StockChange & { after: OnHand } {
  const change = { quantity: -quantity, valueChange: -valueOut(onHand, quantity) };
  return { ...change, after: after(onHand, change) };
}

/**
 * A count that differs from the books: fewer go out as use does; more come in
 * at the average cost of what is on hand, or at the last price paid when
 * nothing was (nothing known: at no cost). Null when the count agrees.
 */
export function correctCount(onHand: OnHand, counted: number, lastUnitCost: number | null): (StockChange & { after: OnHand }) | null {
  const difference = counted - onHand.quantity;
  if (difference === 0) return null;
  if (difference < 0) return takeOut(onHand, -difference);
  const valueChange = onHand.quantity > 0 ? Math.round((onHand.value * difference) / onHand.quantity) : difference * (lastUnitCost ?? 0);
  const change = { quantity: difference, valueChange };
  return { ...change, after: after(onHand, change) };
}

/** What one unit on hand cost on average, to the nearest EGP; null with nothing on hand. */
export const averageCost = (onHand: OnHand): number | null => (onHand.quantity > 0 ? Math.round(onHand.value / onHand.quantity) : null);

/**
 * The alarm a movement sets off, once per crossing: "LOW" when it takes the
 * item from above its alarm level to at or below it, "OUT" when it takes the
 * last unit. Stock that is already low and goes lower sets off nothing until
 * it runs out; stock coming in never does.
 */
export function stockAlarm(before: number, afterQuantity: number, minLevel: number): "LOW" | "OUT" | null {
  if (afterQuantity >= before) return null;
  if (afterQuantity === 0) return "OUT";
  if (before > minLevel && afterQuantity <= minLevel) return "LOW";
  return null;
}
