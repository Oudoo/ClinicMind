import { Prisma, type UserRole } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { can, TENANT_ROLES } from "@/lib/auth/rbac";
import { TenantScopeError } from "@/lib/tenant-scope";
import { dateKeyInTz, fromDateKey } from "@/lib/time";
import { zOptionalText, zText } from "@/lib/validation";
import { branchTimezone } from "@/modules/finance/cash";
import { MAX_AMOUNT } from "@/modules/finance/constants";
import { defaultClinicId } from "@/modules/finance/documents";
import { FinanceError } from "@/modules/finance/errors";
import { notify } from "@/modules/notifications/service";
import {
  countOf,
  isLowStock,
  isOutOfStock,
  isOverLimit,
  MAX_STOCK_QUANTITY,
  MAX_STOCK_VALUE,
  STOCK_CATEGORIES,
  STOCK_CATEGORY_LABELS,
  STOCK_FILTERS,
  STOCK_MOVEMENT_LABELS,
  STOCK_STATUS_LABELS,
  STOCK_STATUSES,
  stockStatus,
  type StockCategoryValue,
  type StockFilter,
  type StockMovementKindValue,
  type StockStatusValue,
} from "./constants";
import { averageCost, correctCount, receive, stockAlarm, takeOut, type OnHand, type StockChange } from "./costing";

/**
 * Inventory: the supplies each branch keeps (gloves, syringes, vials, kits),
 * how many are on hand and what they cost.
 *
 * What is on hand changes only through movements: received from a supplier at
 * a cost, used, corrected after a count, or written off (expired, broken).
 * A movement is never changed or deleted; a mistake is corrected by another
 * one, and the database refuses anything else. Value is kept at the weighted
 * average (see costing.ts), in whole EGP.
 *
 * Two levels watch each item. The alarm level: at or below it the item is
 * low, and the movement that takes it there tells the people who keep the
 * stock, once. The limit: the most the clinic wants to hold; a receipt past
 * it is refused until the person says to go ahead. And one hard stop: no more
 * goes out than is on hand.
 */

type Tx = Prisma.TransactionClient;
export type InventoryActor = { id?: string | null; email?: string | null; ip?: string | null; role?: UserRole | null };

const zLevel = z.number().int("Whole units").min(0, "Zero or more").max(MAX_STOCK_QUANTITY, "Too large");
const zQuantity = z.number().int("Whole units").positive("More than zero").max(MAX_STOCK_QUANTITY, "Too large");
const zUnitCost = z.number().int("Whole EGP").min(0, "Zero or more").max(MAX_AMOUNT, "Too large");
const zDayKey = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const zReason = zText(300).min(3, "Say why, in a few words");
const zFlag = z.preprocess((v) => (typeof v === "string" ? ["1", "true", "yes"].includes(v.toLowerCase()) : v), z.boolean().optional());

const itemFields = {
  name: zText(120).min(2, "The item's name"),
  /** The clinic's or the supplier's code for it. */
  sku: zOptionalText(60),
  category: z.enum(STOCK_CATEGORIES).default("CONSUMABLES"),
  /** What one of it is: box, vial, piece. */
  unit: zText(30).min(1, "What one of it is: box, vial, piece"),
  /** The alarm: at or below it the item is low. */
  minLevel: zLevel.default(0),
  /** The limit: the most the clinic wants to hold (none when left out). */
  maxLevel: z.number().int("Whole units").min(1, "One or more").max(MAX_STOCK_QUANTITY, "Too large").nullish(),
  supplierId: zOptionalText(64),
};

const levelsInOrder = (v: { minLevel: number; maxLevel?: number | null }, ctx: z.RefinementCtx) => {
  if (v.maxLevel != null && v.maxLevel <= v.minLevel) ctx.addIssue({ code: "custom", path: ["maxLevel"], message: "Above the alarm level" });
};

export const StockItemInput = z
  .object({
    /** The branch that keeps it (the first when left out). */
    clinicId: zOptionalText(64),
    ...itemFields,
    /** What is on the shelf already, received as the item is made. */
    opening: z.object({ quantity: zQuantity, unitCost: zUnitCost }).optional(),
  })
  .superRefine(levelsInOrder);

/** The details as the form holds them. Never what is on hand: that moves only through movements. */
export const StockItemEdit = z
  .object({
    ...itemFields,
    /** No longer kept (only once nothing is left), or brought back. */
    archived: z.boolean().optional(),
  })
  .superRefine(levelsInOrder);

const movementFields = {
  /** The day it happened (today when left out); never before the item's last movement. */
  occurredOn: zDayKey.optional(),
};

export const StockMovementInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("RECEIVED"),
    quantity: zQuantity,
    /** What one unit cost, whole EGP. */
    unitCost: zUnitCost,
    note: zOptionalText(300),
    /** Go ahead although it takes the item past its limit. */
    overLimit: z.boolean().optional(),
    ...movementFields,
  }),
  z.object({ kind: z.literal("USED"), quantity: zQuantity, note: zOptionalText(300), ...movementFields }),
  z.object({ kind: z.literal("WASTED"), quantity: zQuantity, note: zReason, ...movementFields }),
  /** A count correction: how many are really there. */
  z.object({ kind: z.literal("ADJUSTED"), counted: zLevel, note: zReason, ...movementFields }),
]);
export type StockMovementInput = z.infer<typeof StockMovementInput>;

export const StockListQuery = z.object({
  filter: z.enum(STOCK_FILTERS).default("all").catch("all"),
  clinicId: zOptionalText(64),
  q: zOptionalText(120),
  /** With the items no longer kept. */
  archived: zFlag,
});

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface StockItemDTO {
  id: string;
  clinic: { id: string; name: string };
  name: string;
  sku: string | null;
  category: StockCategoryValue;
  categoryLabel: string;
  unit: string;
  /** On hand, and what it cost (whole EGP). */
  quantity: number;
  value: number;
  /** What one unit on hand cost on average; null with nothing on hand. */
  averageCost: number | null;
  minLevel: number;
  maxLevel: number | null;
  supplier: { id: string; name: string } | null;
  status: StockStatusValue;
  statusLabel: string;
  archived: boolean;
  createdAt: string;
}

export interface StockMovementDTO {
  id: string;
  kind: StockMovementKindValue;
  kindLabel: string;
  quantity: number;
  unitCost: number | null;
  valueChange: number;
  quantityAfter: number;
  valueAfter: number;
  overLimit: boolean;
  note: string | null;
  occurredAt: string;
  by: string | null;
}

export interface StockSummary {
  /** Items kept (archived ones aside). */
  items: number;
  /** What is on hand cost, whole EGP. */
  value: number;
  /** At or below the alarm level, what has run out with it. */
  low: number;
  out: number;
  over: number;
}

export interface StockList {
  filter: StockFilter;
  clinicId: string | null;
  items: StockItemDTO[];
  summary: StockSummary;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const itemInclude = {
  clinic: { select: { id: true, name: true } },
  supplier: { select: { id: true, name: true } },
} satisfies Prisma.StockItemInclude;

type ItemRow = Prisma.StockItemGetPayload<{ include: typeof itemInclude }>;

function toDTO(i: ItemRow): StockItemDTO {
  const status = stockStatus(i);
  return {
    id: i.id,
    clinic: i.clinic,
    name: i.name,
    sku: i.sku,
    category: i.category,
    categoryLabel: STOCK_CATEGORY_LABELS[i.category],
    unit: i.unit,
    quantity: i.quantity,
    value: i.value,
    averageCost: averageCost(i),
    minLevel: i.minLevel,
    maxLevel: i.maxLevel,
    supplier: i.supplier,
    status,
    statusLabel: STOCK_STATUS_LABELS[status],
    archived: !!i.archivedAt,
    createdAt: i.createdAt.toISOString(),
  };
}

async function namesOf(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (!unique.length) return new Map();
  const users = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true, email: true } });
  return new Map(users.map((u) => [u.id, u.fullName ?? u.email]));
}

async function loadItem(client: Tx | typeof db, tenantId: string, id: string): Promise<ItemRow> {
  const row = await client.stockItem.findFirst({ where: { id, tenantId }, include: itemInclude });
  if (!row) throw new TenantScopeError("stock_item", id);
  return row;
}

async function requireBranch(tx: Tx, tenantId: string, clinicId: string | undefined): Promise<string> {
  const id = clinicId ?? (await defaultClinicId(tx, tenantId));
  if (!id) throw new FinanceError(409, "no_branch", "the clinic has no branch", { message: "Add a branch (a location) to the clinic first." });
  const clinic = await tx.clinic.findFirst({ where: { id, tenantId, deletedAt: null }, select: { id: true } });
  if (!clinic) throw new TenantScopeError("clinic", id);
  return id;
}

async function requireSupplier(tx: Tx, tenantId: string, supplierId: string | undefined): Promise<string | null> {
  if (!supplierId) return null;
  const supplier = await tx.supplier.findFirst({ where: { id: supplierId, tenantId }, select: { id: true } });
  if (!supplier) throw new TenantScopeError("supplier", supplierId);
  return supplier.id;
}

const duplicateItem = () => new FinanceError(409, "duplicate", "an item of that name exists at the branch", { message: "An item of that name exists at this branch already." });
const isUniqueClash = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

async function assertNameFree(tx: Tx, tenantId: string, clinicId: string, name: string, exceptId?: string) {
  const clash = await tx.stockItem.findFirst({ where: { tenantId, clinicId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  if (clash) throw duplicateItem();
}

/** Lock the item for this transaction: one movement at a time works from what is really on hand. */
async function lockItem(tx: Tx, tenantId: string, id: string): Promise<ItemRow> {
  await tx.$queryRaw`SELECT id FROM "stock_items" WHERE id = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
  return loadItem(tx, tenantId, id);
}

/** Everyone who keeps the stock hears of an item running low: the roles that may move it. */
const STOCK_KEEPERS: UserRole[] = TENANT_ROLES.filter((role) => can(role, "inventory:write"));

// ── Reading ──────────────────────────────────────────────────────────────────

const STATUS_ORDER = new Map<StockStatusValue, number>(STOCK_STATUSES.map((s, i) => [s, i]));

/** A branch's items (or every branch's): what needs attention first, then by name; with the figures of all of them. */
export async function listStock(tenantId: string, rawQuery: unknown = {}): Promise<StockList> {
  const query = StockListQuery.parse(rawQuery);
  if (query.clinicId && !(await db.clinic.findFirst({ where: { id: query.clinicId, tenantId, deletedAt: null }, select: { id: true } }))) throw new TenantScopeError("clinic", query.clinicId);
  const rows = await db.stockItem.findMany({
    where: { tenantId, ...(query.clinicId ? { clinicId: query.clinicId } : {}), ...(query.archived ? {} : { archivedAt: null }) },
    include: itemInclude,
  });
  const kept = rows.filter((r) => !r.archivedAt);
  const summary: StockSummary = {
    items: kept.length,
    value: kept.reduce((s, r) => s + r.value, 0),
    low: kept.filter(isLowStock).length,
    out: kept.filter(isOutOfStock).length,
    over: kept.filter(isOverLimit).length,
  };
  const words = query.q?.toLowerCase();
  const wanted = (r: ItemRow) => {
    if (query.filter !== "all" && r.archivedAt) return false;
    if (query.filter === "low" && !isLowStock(r)) return false;
    if (query.filter === "out" && !isOutOfStock(r)) return false;
    if (query.filter === "over" && !isOverLimit(r)) return false;
    return !words || [r.name, r.sku, r.supplier?.name].some((text) => text?.toLowerCase().includes(words));
  };
  const items = rows
    .filter(wanted)
    .map(toDTO)
    .sort((a, b) => Number(a.archived) - Number(b.archived) || STATUS_ORDER.get(a.status)! - STATUS_ORDER.get(b.status)! || a.name.localeCompare(b.name));
  return { filter: query.filter, clinicId: query.clinicId ?? null, items, summary };
}

/** How many items are at or below their alarm level, and how many of them have run out (the overview's line). */
export async function lowStockCounts(tenantId: string): Promise<{ low: number; out: number }> {
  const rows = await db.stockItem.findMany({ where: { tenantId, archivedAt: null }, select: { quantity: true, minLevel: true, maxLevel: true } });
  return { low: rows.filter(isLowStock).length, out: rows.filter(isOutOfStock).length };
}

export async function getStockItem(tenantId: string, id: string): Promise<StockItemDTO> {
  return toDTO(await loadItem(db, tenantId, id));
}

/** An item's movements, the newest first. */
export async function listStockMovements(tenantId: string, itemId: string, opts: { take?: number } = {}): Promise<StockMovementDTO[]> {
  await loadItem(db, tenantId, itemId);
  const rows = await db.stockMovement.findMany({ where: { tenantId, itemId }, orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }, { id: "desc" }], take: Math.min(Math.max(opts.take ?? 100, 1), 500) });
  const names = await namesOf(rows.map((m) => m.createdById));
  return rows.map((m) => movementDTO(m, names));
}

function movementDTO(m: Prisma.StockMovementGetPayload<object>, names: Map<string, string>): StockMovementDTO {
  return {
    id: m.id,
    kind: m.kind,
    kindLabel: STOCK_MOVEMENT_LABELS[m.kind],
    quantity: m.quantity,
    unitCost: m.unitCost,
    valueChange: m.valueChange,
    quantityAfter: m.quantityAfter,
    valueAfter: m.valueAfter,
    overLimit: m.overLimit,
    note: m.note,
    occurredAt: m.occurredAt.toISOString(),
    by: m.createdById ? (names.get(m.createdById) ?? null) : null,
  };
}

/** What the forms need: the branches, the suppliers to choose from, and today on the clinic clock. */
export async function inventoryFormContext(tenantId: string, now: Date = new Date()) {
  const [clinics, suppliers] = await Promise.all([
    db.clinic.findMany({ where: { tenantId, deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, name: true, timezone: true } }),
    db.supplier.findMany({ where: { tenantId, archivedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  const timezone = await branchTimezone(db, tenantId, clinics[0]?.id ?? null);
  return { clinics: clinics.map((c) => ({ id: c.id, name: c.name })), suppliers, timezone, today: dateKeyInTz(now, timezone) };
}

/**
 * What the stock was worth at a moment: the sum of every movement before it,
 * at one branch or all of them. The balance sheet's inventory line.
 */
export async function stockValueBefore(tenantId: string, before: Date, opts: { clinicId?: string | null } = {}): Promise<{ value: number; items: number }> {
  const sums = await db.stockMovement.groupBy({
    by: ["itemId"],
    where: { tenantId, occurredAt: { lt: before }, ...(opts.clinicId ? { item: { clinicId: opts.clinicId } } : {}) },
    _sum: { quantity: true, valueChange: true },
  });
  return { value: sums.reduce((s, g) => s + (g._sum.valueChange ?? 0), 0), items: sums.filter((g) => (g._sum.quantity ?? 0) > 0).length };
}

// ── Items ────────────────────────────────────────────────────────────────────

/** Add an item to a branch's stock, with what is on the shelf already when given (received as it is made). */
export async function createStockItem(tenantId: string, rawInput: unknown, actor: InventoryActor = {}, opts: { now?: Date } = {}): Promise<StockItemDTO> {
  const input = StockItemInput.parse(rawInput);
  const now = opts.now ?? new Date();
  const name = input.name.replace(/\s+/g, " ");
  if (input.opening && input.opening.quantity * input.opening.unitCost > MAX_STOCK_VALUE) throw tooMuchValue("opening");
  let id: string;
  try {
    id = await db.$transaction(async (tx) => {
      const clinicId = await requireBranch(tx, tenantId, input.clinicId);
      const supplierId = await requireSupplier(tx, tenantId, input.supplierId);
      await assertNameFree(tx, tenantId, clinicId, name);
      const item = await tx.stockItem.create({
        data: { tenantId, clinicId, name, sku: input.sku ?? null, category: input.category, unit: input.unit, minLevel: input.minLevel, maxLevel: input.maxLevel ?? null, supplierId, createdById: actor.id ?? null, createdAt: now },
        select: { id: true },
      });
      if (input.opening) {
        const change = receive({ quantity: 0, value: 0 }, input.opening.quantity, input.opening.unitCost);
        await tx.stockMovement.create({
          data: { tenantId, itemId: item.id, kind: "RECEIVED", quantity: change.quantity, unitCost: input.opening.unitCost, valueChange: change.valueChange, note: "On the shelf when the item was added", occurredAt: now, createdById: actor.id ?? null, createdAt: now },
        });
      }
      return item.id;
    });
  } catch (err) {
    if (isUniqueClash(err)) throw duplicateItem();
    throw err;
  }
  await audit({
    tenantId,
    actorId: actor.id,
    actorEmail: actor.email,
    ip: actor.ip,
    action: "stock_item.create",
    entity: "StockItem",
    entityId: id,
    after: { name, category: input.category, unit: input.unit, minLevel: input.minLevel, maxLevel: input.maxLevel ?? null, supplierId: input.supplierId ?? null, opening: input.opening ?? null },
  });
  return getStockItem(tenantId, id);
}

/** Save an item's details (never what is on hand), and archive it once nothing is left or bring it back. */
export async function updateStockItem(tenantId: string, id: string, rawInput: unknown, actor: InventoryActor = {}, opts: { now?: Date } = {}): Promise<StockItemDTO> {
  const input = StockItemEdit.parse(rawInput);
  const now = opts.now ?? new Date();
  const name = input.name.replace(/\s+/g, " ");
  let before: ItemRow;
  let archivedAt: Date | null;
  try {
    ({ before, archivedAt } = await db.$transaction(async (tx) => {
      const row = await lockItem(tx, tenantId, id);
      const supplierId = await requireSupplier(tx, tenantId, input.supplierId);
      await assertNameFree(tx, tenantId, row.clinicId, name, id);
      const next = input.archived === undefined ? row.archivedAt : input.archived ? (row.archivedAt ?? now) : null;
      if (next && !row.archivedAt && row.quantity > 0) {
        throw new FinanceError(409, "stock_on_hand", "an item with stock on hand is not archived", {
          onHand: row.quantity,
          message: `${countOf(row.quantity, row.unit)} of ${row.name} still on hand: use them or write them off first, then archive it.`,
        });
      }
      await tx.stockItem.update({
        where: { id },
        data: { name, sku: input.sku ?? null, category: input.category, unit: input.unit, minLevel: input.minLevel, maxLevel: input.maxLevel ?? null, supplierId, archivedAt: next, updatedById: actor.id ?? null },
      });
      return { before: row, archivedAt: next };
    }));
  } catch (err) {
    if (isUniqueClash(err)) throw duplicateItem();
    throw err;
  }
  const archiving = !before.archivedAt !== !archivedAt;
  await audit({
    tenantId,
    actorId: actor.id,
    actorEmail: actor.email,
    ip: actor.ip,
    action: archiving ? (archivedAt ? "stock_item.archive" : "stock_item.restore") : "stock_item.update",
    entity: "StockItem",
    entityId: id,
    before: { name: before.name, sku: before.sku, category: before.category, unit: before.unit, minLevel: before.minLevel, maxLevel: before.maxLevel, supplierId: before.supplierId, archived: !!before.archivedAt },
    after: { name, sku: input.sku ?? null, category: input.category, unit: input.unit, minLevel: input.minLevel, maxLevel: input.maxLevel ?? null, supplierId: input.supplierId ?? null, archived: !!archivedAt },
  });
  return getStockItem(tenantId, id);
}

// ── Movements ────────────────────────────────────────────────────────────────

const tooMuchValue = (path: string) => new z.ZodError([{ code: "custom", path: [path], message: "Too much for one item: check the quantity and the cost" }]);

/** When a movement dated `key` happened: now for today, else noon of that day on the branch's clock; never before the last one. */
function momentOf(key: string | undefined, timezone: string, now: Date, last: Date | null): Date {
  const today = dateKeyInTz(now, timezone);
  if (key !== undefined && key !== today) {
    const start = fromDateKey(key, timezone);
    if (!start) throw new z.ZodError([{ code: "custom", path: ["occurredOn"], message: "Not a real date" }]);
    if (key > today) throw new z.ZodError([{ code: "custom", path: ["occurredOn"], message: "Not a day ahead" }]);
    const lastDay = last ? dateKeyInTz(last, timezone) : null;
    // The history stays in order: what was on hand after each movement is what the next one found.
    if (lastDay && key < lastDay) throw new z.ZodError([{ code: "custom", path: ["occurredOn"], message: `Not before the item's last movement (${lastDay})` }]);
    const noon = new Date(start.getTime() + 12 * 3_600_000);
    return last && noon.getTime() <= last.getTime() ? new Date(last.getTime() + 1) : noon;
  }
  return last && now.getTime() <= last.getTime() ? new Date(last.getTime() + 1) : now;
}

export interface StockMovementResult {
  item: StockItemDTO;
  movement: StockMovementDTO;
  /** The alarm this movement set off: the item went low, or ran out. */
  alarm: "LOW" | "OUT" | null;
}

/**
 * Move stock: receive it at a cost (refused past the item's limit unless
 * `overLimit` says to go ahead), use it or write it off (never more than is
 * on hand), or correct it to what was counted. The item is locked while its
 * movement is worked out; the people who keep the stock are told when it
 * goes low or runs out.
 */
export async function recordStockMovement(tenantId: string, itemId: string, rawInput: unknown, actor: InventoryActor = {}, opts: { now?: Date } = {}): Promise<StockMovementResult> {
  const input = StockMovementInput.parse(rawInput);
  const now = opts.now ?? new Date();
  const { before, movementId } = await db.$transaction(async (tx) => {
    const item = await lockItem(tx, tenantId, itemId);
    if (item.archivedAt) throw new FinanceError(409, "archived", "an archived item takes no movement", { message: `${item.name} is no longer kept: bring it back (Edit) before moving stock.` });
    const onHand: OnHand = { quantity: item.quantity, value: item.value };
    const last = await tx.stockMovement.findFirst({ where: { tenantId, itemId }, orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }], select: { occurredAt: true } });
    const occurredAt = momentOf(input.occurredOn, await branchTimezone(tx, tenantId, item.clinicId), now, last?.occurredAt ?? null);

    let change: StockChange;
    let unitCost: number | null = null;
    let overLimit = false;
    if (input.kind === "RECEIVED") {
      const received = receive(onHand, input.quantity, input.unitCost);
      if (received.after.quantity > MAX_STOCK_QUANTITY) throw new z.ZodError([{ code: "custom", path: ["quantity"], message: "Too many for one item" }]);
      if (received.after.value > MAX_STOCK_VALUE) throw tooMuchValue("unitCost");
      if (item.maxLevel !== null && received.after.quantity > item.maxLevel) {
        if (!input.overLimit) {
          throw new FinanceError(409, "over_limit", "the receipt takes the item past its limit", {
            limit: item.maxLevel,
            onHand: item.quantity,
            wouldBe: received.after.quantity,
            message: `This takes ${item.name} to ${countOf(received.after.quantity, item.unit)}, over its limit of ${countOf(item.maxLevel, item.unit)}. Receive it anyway only if that is meant.`,
          });
        }
        overLimit = true;
      }
      change = received;
      unitCost = input.unitCost;
    } else if (input.kind === "ADJUSTED") {
      const lastReceipt = onHand.quantity > 0 ? null : await tx.stockMovement.findFirst({ where: { tenantId, itemId, kind: "RECEIVED" }, orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }], select: { unitCost: true } });
      const corrected = correctCount(onHand, input.counted, lastReceipt?.unitCost ?? null);
      if (!corrected) throw new z.ZodError([{ code: "custom", path: ["counted"], message: `The books say ${countOf(item.quantity, item.unit)} too: nothing to correct` }]);
      if (corrected.after.value > MAX_STOCK_VALUE) throw tooMuchValue("counted");
      change = corrected;
    } else {
      if (input.quantity > onHand.quantity) {
        throw new FinanceError(409, "insufficient_stock", "no more goes out than is on hand", {
          onHand: item.quantity,
          asked: input.quantity,
          message: item.quantity ? `Only ${countOf(item.quantity, item.unit)} of ${item.name} on hand: ${countOf(input.quantity, item.unit)} cannot go out.` : `No ${item.name} on hand: nothing can go out.`,
        });
      }
      change = takeOut(onHand, input.quantity);
    }
    const movement = await tx.stockMovement.create({
      data: { tenantId, itemId, kind: input.kind, quantity: change.quantity, unitCost, valueChange: change.valueChange, overLimit, note: input.note ?? null, occurredAt, createdById: actor.id ?? null, createdAt: now },
      select: { id: true },
    });
    return { before: item, movementId: movement.id };
  });

  const [item, row] = await Promise.all([getStockItem(tenantId, itemId), db.stockMovement.findFirstOrThrow({ where: { id: movementId, tenantId } })]);
  const movement = movementDTO(row, await namesOf([row.createdById]));
  await audit({
    tenantId,
    actorId: actor.id,
    actorEmail: actor.email,
    ip: actor.ip,
    action: `stock.${input.kind.toLowerCase()}`,
    entity: "StockMovement",
    entityId: movement.id,
    before: { itemId, name: before.name, quantity: before.quantity, value: before.value },
    after: { itemId, kind: input.kind, quantity: movement.quantity, unitCost: movement.unitCost, valueChange: movement.valueChange, quantityAfter: movement.quantityAfter, valueAfter: movement.valueAfter, overLimit: movement.overLimit, note: movement.note, occurredAt: movement.occurredAt },
  });

  const alarm = stockAlarm(before.quantity, item.quantity, item.minLevel);
  if (alarm) {
    const reorder = item.supplier ? ` It comes from ${item.supplier.name}.` : "";
    await notify(tenantId, {
      kind: "STOCK_LOW",
      level: alarm === "OUT" ? "CRITICAL" : "WARNING",
      title: alarm === "OUT" ? `${item.name} has run out` : `${item.name} is low: ${countOf(item.quantity, item.unit)} left`,
      body: alarm === "OUT" ? `Nothing left at ${item.clinic.name}.${reorder}` : `At or below its alarm level of ${countOf(item.minLevel, item.unit)} at ${item.clinic.name}.${reorder}`,
      href: "/dashboard/finance/inventory?filter=low",
      entity: "StockItem",
      entityId: item.id,
      roles: STOCK_KEEPERS,
      // One unread line per item: running out replaces "low" for those who have not read it yet.
      supersede: true,
    }).catch((err) => console.error("[inventory] low-stock notification failed", err));
  }
  return { item, movement, alarm };
}
