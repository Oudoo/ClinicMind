import type { Prisma, StockCategory } from "@prisma/client";
import type { SeedContext } from "./index";
import { makeRandom } from "./util";
import { fromDateKey } from "../../src/lib/time";
import { correctCount, receive, takeOut, type OnHand } from "../../src/modules/inventory/costing";
import { recordStockMovement } from "../../src/modules/inventory/service";

/**
 * The demo clinic's stock room: about twenty supplies a dermatology and hair
 * clinic keeps (gloves, syringes, anaesthetics, injectables, PRP and peel
 * kits, laser gel), bought from the supplier of materials the expenses step
 * made and two more, with two months behind them: an opening receipt, use on
 * working days, a reorder when one runs down (at a slightly different price,
 * so the average cost moves), a stock take that found a box short and an
 * expired vial written off.
 *
 * The two months are written straight to the table, costed with the same
 * arithmetic the app uses. Today's movements go through the app itself, so
 * their alarms are real: three items are used down to their alarm level, one
 * runs out, and a delivery bought ahead on an offer takes one past its limit.
 *
 * Runs after the expenses step (it needs its supplier).
 */

const TZ = "Africa/Cairo";
const HOUR = 3_600_000;
const MIN = 60_000;
const DAYS_BACK = 60;

/** How an item stands once today's movements are in. */
type Ends = "ok" | "low" | "out" | "over";

interface Spec {
  name: string;
  sku: string;
  category: StockCategory;
  unit: string;
  from: "supplies" | "dermal" | "laser";
  /** What one cost at the first delivery, whole EGP. */
  cost: number;
  min: number;
  max: number;
  /** The chance it is used on a working day, and how many go when it is. */
  often: number;
  uses: [number, number];
  ends?: Ends;
}

const SPECS: Spec[] = [
  { name: "Nitrile gloves, medium (box of 100)", sku: "CON-GLV-M", category: "CONSUMABLES", unit: "box", from: "supplies", cost: 180, min: 6, max: 40, often: 0.9, uses: [1, 2] },
  { name: "Nitrile gloves, large (box of 100)", sku: "CON-GLV-L", category: "CONSUMABLES", unit: "box", from: "supplies", cost: 180, min: 4, max: 30, often: 0.6, uses: [1, 1], ends: "low" },
  { name: "Insulin syringes 1 ml (box of 100)", sku: "CON-SYR-1", category: "CONSUMABLES", unit: "box", from: "supplies", cost: 240, min: 3, max: 20, often: 0.4, uses: [1, 1] },
  { name: "Needles 30G (box of 100)", sku: "CON-NDL-30", category: "CONSUMABLES", unit: "box", from: "supplies", cost: 150, min: 3, max: 20, often: 0.4, uses: [1, 1] },
  { name: "Sterile gauze swabs (pack of 100)", sku: "CON-GAU-100", category: "CONSUMABLES", unit: "pack", from: "supplies", cost: 85, min: 5, max: 40, often: 0.7, uses: [1, 2] },
  { name: "Alcohol swabs (box of 200)", sku: "CON-ALC-200", category: "CONSUMABLES", unit: "box", from: "supplies", cost: 60, min: 2, max: 24, often: 0.6, uses: [1, 1], ends: "out" },
  { name: "Surgical masks (box of 50)", sku: "CON-MSK-50", category: "CONSUMABLES", unit: "box", from: "supplies", cost: 75, min: 4, max: 30, often: 0.6, uses: [1, 1] },
  { name: "Disposable bed roll", sku: "CON-BED-RL", category: "CONSUMABLES", unit: "roll", from: "supplies", cost: 55, min: 6, max: 40, often: 0.8, uses: [1, 2] },
  { name: "Lidocaine 2% vial, 20 ml", sku: "MED-LID-20", category: "MEDICINES", unit: "vial", from: "supplies", cost: 45, min: 8, max: 60, often: 0.8, uses: [1, 3] },
  { name: "Topical anaesthetic cream, 30 g", sku: "MED-TAC-30", category: "MEDICINES", unit: "tube", from: "supplies", cost: 160, min: 5, max: 30, often: 0.7, uses: [1, 2], ends: "low" },
  { name: "Saline 0.9%, 500 ml", sku: "MED-SAL-500", category: "MEDICINES", unit: "bottle", from: "supplies", cost: 35, min: 6, max: 40, often: 0.5, uses: [1, 2] },
  { name: "Botulinum toxin, 100 units", sku: "INJ-BTX-100", category: "INJECTABLES", unit: "vial", from: "dermal", cost: 3_400, min: 4, max: 20, often: 0.5, uses: [1, 2] },
  { name: "Hyaluronic acid filler, 1 ml", sku: "INJ-HAF-1", category: "INJECTABLES", unit: "syringe", from: "dermal", cost: 2_900, min: 5, max: 24, often: 0.5, uses: [1, 2], ends: "low" },
  { name: "Mesotherapy hair cocktail, 5 ml", sku: "INJ-MES-5", category: "INJECTABLES", unit: "vial", from: "dermal", cost: 420, min: 6, max: 40, often: 0.6, uses: [1, 3] },
  { name: "PRP kit", sku: "KIT-PRP", category: "KITS", unit: "kit", from: "dermal", cost: 650, min: 6, max: 30, often: 0.6, uses: [1, 3], ends: "over" },
  { name: "Chemical peel kit, glycolic 50%", sku: "KIT-PEEL-G50", category: "KITS", unit: "kit", from: "dermal", cost: 780, min: 2, max: 12, often: 0.25, uses: [1, 1] },
  { name: "Hair transplant punch, 0.9 mm", sku: "KIT-PUN-09", category: "KITS", unit: "piece", from: "dermal", cost: 520, min: 4, max: 20, often: 0.3, uses: [1, 2] },
  { name: "Laser cooling gel, 5 L", sku: "DEV-GEL-5L", category: "DEVICE", unit: "bottle", from: "laser", cost: 310, min: 2, max: 10, often: 0.2, uses: [1, 1] },
  { name: "Micro-needling cartridges (box of 10)", sku: "DEV-MNC-10", category: "DEVICE", unit: "box", from: "laser", cost: 900, min: 2, max: 12, often: 0.25, uses: [1, 1] },
  { name: "Sunscreen SPF 50, 50 ml", sku: "SKN-SPF-50", category: "SKINCARE", unit: "tube", from: "supplies", cost: 210, min: 8, max: 60, often: 0.7, uses: [1, 3] },
  { name: "Surface disinfectant, 1 L", sku: "CLN-DIS-1L", category: "CLEANING", unit: "bottle", from: "supplies", cost: 95, min: 3, max: 20, often: 0.4, uses: [1, 1] },
];

/** A price a few percent off the first one, to the nearest 5 EGP (never free). */
const repriced = (cost: number, percent: number) => Math.max(5, Math.round((cost * (100 + percent)) / 500) * 5);

export async function seedInventory(ctx: SeedContext): Promise<void> {
  const { db, tenantId, clinicId } = ctx;
  const r = makeRandom(8_800);
  const owner = ctx.users.find((u) => u.email === "owner@demo.clinic") ?? ctx.users.find((u) => u.role === "CLINIC_OWNER")!;
  const reception = ctx.users.find((u) => u.role === "RECEPTIONIST") ?? owner;
  const nurse = ctx.users.find((u) => u.role === "NURSE") ?? reception;
  const now = ctx.today;
  const dayAt = (offset: number) => {
    const d = ctx.calendarDay(offset);
    return { key: `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`, weekday: d.weekday };
  };
  /** An instant on a day before today, at an hour of the clinic's clock. */
  const at = (offset: number, hour: number, minute: number) => new Date(fromDateKey(dayAt(offset).key, TZ)!.getTime() + hour * HOUR + minute * MIN);

  // Who the stock comes from: the supplier of materials the expenses step made, and two of the stock room's own.
  const supplies = await db.supplier.findFirst({ where: { tenantId, category: "SUPPLIES", archivedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true } });
  const started = at(-DAYS_BACK, 9, 0);
  const more = async (name: string, contactName: string, phone: string, notes: string) =>
    (await db.supplier.create({ data: { tenantId, name, category: "SUPPLIES", contactName, phone, notes, createdById: owner.id, createdAt: started }, select: { id: true } })).id;
  const suppliers = {
    supplies: supplies?.id ?? (await more("Corniche Medical Supplies", "Samir Lotfy", "+20 122 440 1906", "Gloves, syringes and dressings. Delivers twice a week.")),
    dermal: await more("Delta Dermal Distribution", "Rania Fouad", "+20 100 731 5528", "Injectables and procedure kits, kept cold in transit. Orders by Tuesday arrive on Thursday."),
    laser: await more("Lotus Laser Parts", "Tamer Zaki", "+20 111 902 6634", "Gel, tips and cartridges for the laser and the micro-needling pen."),
  };

  const today: { id: string; spec: Spec; onHand: OnHand }[] = [];
  for (const [index, spec] of SPECS.entries()) {
    const item = await db.stockItem.create({
      data: { tenantId, clinicId, name: spec.name, sku: spec.sku, category: spec.category, unit: spec.unit, minLevel: spec.min, maxLevel: spec.max, supplierId: suppliers[spec.from], createdById: owner.id, createdAt: started },
      select: { id: true },
    });
    const rows: Prisma.StockMovementCreateManyInput[] = [];
    let onHand: OnHand = { quantity: 0, value: 0 };
    const put = (kind: "RECEIVED" | "USED" | "ADJUSTED" | "WASTED", change: { quantity: number; valueChange: number; after: OnHand }, when: Date, by: string, extra: { unitCost?: number; note?: string } = {}) => {
      rows.push({ tenantId, itemId: item.id, kind, quantity: change.quantity, valueChange: change.valueChange, unitCost: extra.unitCost ?? null, note: extra.note ?? null, occurredAt: when, createdAt: when, createdById: by });
      onHand = change.after;
    };
    // What a delivery brings: enough to sit well inside the levels.
    const order = Math.max(spec.min + 2, Math.round((spec.max * 2) / 3));
    put("RECEIVED", receive(onHand, order, spec.cost), at(-DAYS_BACK, 9, 10 + index), reception.id, { unitCost: spec.cost, note: "On the shelf when the stock room was counted in" });

    // An item that ends the day low or out is left to run down over its last three weeks.
    const runsDown = spec.ends === "low" || spec.ends === "out";
    let arriving: number | null = null;
    for (let offset = -DAYS_BACK + 1; offset <= -1; offset++) {
      const day = dayAt(offset);
      if (day.weekday === 5) continue; // closed on Fridays
      if (arriving !== null && offset >= arriving) {
        const cost = repriced(spec.cost, r.between(-3, 6));
        put("RECEIVED", receive(onHand, Math.min(order, spec.max - onHand.quantity), cost), at(offset, 9, r.between(5, 50)), reception.id, { unitCost: cost, note: `Delivery note ${r.between(1_100, 9_800)}` });
        arriving = null;
      }
      // Kept one above the alarm level where it is to cross it today, in front of the reader.
      const floor = runsDown ? spec.min + 1 : 0;
      if (r.chance(spec.often) && onHand.quantity > floor) {
        put("USED", takeOut(onHand, Math.min(r.between(spec.uses[0], spec.uses[1]), onHand.quantity - floor)), at(offset, r.between(10, 19), r.between(0, 59)), r.chance(0.7) ? nurse.id : reception.id);
      }
      // Reordered when it reaches the alarm level; the delivery comes a few days on.
      const reorders = !runsDown || offset < -21;
      if (reorders && arriving === null && onHand.quantity <= spec.min + 1 && onHand.quantity < spec.max) arriving = offset + r.between(2, 4);
      // A month in: the stock take finds a box of gloves short, and a vial of toxin past its date.
      if (offset === -30 && index === 0 && onHand.quantity > 1) put("ADJUSTED", correctCount(onHand, onHand.quantity - 1, null)!, at(offset, 20, 15), owner.id, { note: "Stock take: one box short of the books" });
      if (offset === -30 && spec.sku === "INJ-BTX-100" && onHand.quantity > 1) put("WASTED", takeOut(onHand, 1), at(offset, 20, 25), owner.id, { note: "Past its date: found at the stock take" });
    }
    // A delivery still on its way came yesterday, so nothing but today's use takes an item to its alarm level.
    if (onHand.quantity <= spec.min && !runsDown) {
      const cost = repriced(spec.cost, r.between(-3, 6));
      put("RECEIVED", receive(onHand, Math.min(order, spec.max - onHand.quantity), cost), at(-1, 20, 5), reception.id, { unitCost: cost, note: `Delivery note ${r.between(1_100, 9_800)}` });
    }
    // In order, one statement: each row finds what the one before left on hand.
    await db.stockMovement.createMany({ data: rows });
    today.push({ id: item.id, spec, onHand });
  }

  // Today, through the app: three items used down to their alarm level, one used up, and a delivery past its limit.
  let minutesAgo = 180;
  const soon = () => new Date(now.getTime() - (minutesAgo -= 12) * MIN);
  for (const { id, spec, onHand } of today) {
    if (spec.ends === "low") {
      const left = r.between(Math.max(1, spec.min - 2), spec.min);
      await recordStockMovement(tenantId, id, { kind: "USED", quantity: onHand.quantity - left }, { id: nurse.id }, { now: soon() });
    } else if (spec.ends === "out") {
      await recordStockMovement(tenantId, id, { kind: "USED", quantity: onHand.quantity - spec.min }, { id: nurse.id }, { now: soon() });
      await recordStockMovement(tenantId, id, { kind: "USED", quantity: spec.min, note: "The last of them: none on the shelf" }, { id: reception.id }, { now: soon() });
    } else if (spec.ends === "over") {
      const quantity = spec.max - onHand.quantity + r.between(4, 8);
      await recordStockMovement(tenantId, id, { kind: "RECEIVED", quantity, unitCost: repriced(spec.cost, -8), overLimit: true, note: "The supplier's offer for the quarter: bought ahead" }, { id: owner.id }, { now: soon() });
    }
  }
  const ends = (how: Ends) => SPECS.filter((x) => x.ends === how).length;
  console.log(`     ${SPECS.length} stock items from 3 suppliers, ${DAYS_BACK} days of movements; today ${ends("low")} went low, ${ends("out")} ran out, ${ends("over")} is over its limit`);
}
