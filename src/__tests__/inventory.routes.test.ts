/**
 * Inventory over the real route handlers and the test database: items a
 * branch keeps, stock moved only through movements (received at a cost, used,
 * corrected to a count, written off) at the weighted average; never more out
 * than is on hand; a receipt past the item's limit refused until confirmed;
 * the alarm told once per crossing to the people who keep the stock; nothing
 * edited or deleted afterwards (the database refuses it too); roles and
 * isolation.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db } from "@/lib/db";
import { can } from "@/lib/auth/rbac";
import { dateKeyInTz } from "@/lib/time";
import { countOf, stockStatus } from "@/modules/inventory/constants";
import { averageCost, correctCount, receive, stockAlarm, takeOut, valueOut } from "@/modules/inventory/costing";
import { stockValueBefore } from "@/modules/inventory/service";
import { attentionKeysFor } from "@/modules/notifications/attention";
import { GET as itemsGet, POST as itemsPost } from "@/app/api/inventory/items/route";
import { GET as itemGet, PATCH as itemPatch } from "@/app/api/inventory/items/[id]/route";
import { GET as movementsGet, POST as movementsPost } from "@/app/api/inventory/items/[id]/movements/route";
import { GET as attentionRoute } from "@/app/api/notifications/attention/route";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, runAsSystem, sessionCookieFor } from "@/test/db";

runAsSystem();

const TZ = "Africa/Cairo";
const dayKey = (offset: number) => dateKeyInTz(new Date(Date.now() + offset * 86_400_000), TZ);

describe("inventory (pure)", () => {
  it("costs stock at the weighted average: a receipt adds its units at their cost", () => {
    const first = receive({ quantity: 0, value: 0 }, 10, 33);
    expect(first).toMatchObject({ quantity: 10, valueChange: 330, after: { quantity: 10, value: 330 } });
    const second = receive(first.after, 5, 40);
    expect(second.after).toEqual({ quantity: 15, value: 530 });
    expect(averageCost(second.after)).toBe(35);
    expect(averageCost({ quantity: 0, value: 0 })).toBeNull();
  });

  it("takes value out with the units, rounded to whole EGP, the last unit taking what is left", () => {
    // 530 EGP over 15 units: 4 out take round(141.33) = 141.
    const used = takeOut({ quantity: 15, value: 530 }, 4);
    expect(used).toMatchObject({ quantity: -4, valueChange: -141, after: { quantity: 11, value: 389 } });
    // Unit by unit down to nothing: the value never goes below zero and ends at exactly zero.
    let onHand = { quantity: 7, value: 100 };
    const out: number[] = [];
    while (onHand.quantity > 0) {
      const one = takeOut(onHand, 1);
      out.push(-one.valueChange);
      onHand = one.after;
      expect(onHand.value).toBeGreaterThanOrEqual(0);
    }
    expect(onHand).toEqual({ quantity: 0, value: 0 });
    expect(out.reduce((s, v) => s + v, 0)).toBe(100);
    expect(valueOut({ quantity: 3, value: 100 }, 3)).toBe(100);
    expect(valueOut({ quantity: 3, value: 100 }, 1)).toBe(33);
    expect(valueOut({ quantity: 3, value: 100 }, 2)).toBe(67);
  });

  it("corrects a count either way: fewer go out as use does, more come in at the average (or the last price paid)", () => {
    expect(correctCount({ quantity: 10, value: 300 }, 10, null)).toBeNull();
    expect(correctCount({ quantity: 10, value: 300 }, 7, null)).toMatchObject({ quantity: -3, valueChange: -90, after: { quantity: 7, value: 210 } });
    expect(correctCount({ quantity: 10, value: 300 }, 12, null)).toMatchObject({ quantity: 2, valueChange: 60, after: { quantity: 12, value: 360 } });
    expect(correctCount({ quantity: 0, value: 0 }, 2, 45)).toMatchObject({ quantity: 2, valueChange: 90 });
    expect(correctCount({ quantity: 0, value: 0 }, 2, null)).toMatchObject({ quantity: 2, valueChange: 0 });
    expect(correctCount({ quantity: 4, value: 100 }, 0, null)?.after).toEqual({ quantity: 0, value: 0 });
  });

  it("sets the alarm off once per crossing: going low, then running out; never while it stays low or comes in", () => {
    expect(stockAlarm(12, 6, 5)).toBeNull();
    expect(stockAlarm(6, 5, 5)).toBe("LOW");
    expect(stockAlarm(5, 4, 5)).toBeNull();
    expect(stockAlarm(4, 0, 5)).toBe("OUT");
    expect(stockAlarm(9, 0, 5)).toBe("OUT");
    expect(stockAlarm(0, 3, 5)).toBeNull();
    expect(stockAlarm(3, 0, 0)).toBe("OUT");
    expect(stockAlarm(3, 1, 0)).toBeNull();
  });

  it("says where an item stands and counts it with its unit", () => {
    expect(stockStatus({ quantity: 0, minLevel: 0, maxLevel: null })).toBe("OUT");
    expect(stockStatus({ quantity: 5, minLevel: 5, maxLevel: 20 })).toBe("LOW");
    expect(stockStatus({ quantity: 6, minLevel: 5, maxLevel: 20 })).toBe("OK");
    expect(stockStatus({ quantity: 21, minLevel: 5, maxLevel: 20 })).toBe("OVER");
    expect(countOf(1, "box")).toBe("1 box");
    expect(countOf(3, "box")).toBe("3 boxes");
    expect(countOf(2, "vial")).toBe("2 vials");
    expect(countOf(1200, "piece")).toBe("1,200 pieces");
    expect(countOf(4, "pack of 10")).toBe("4 pack of 10");
  });

  it("gives the roles their part: the owner, nurses and the desk keep the stock, a doctor reads it, an assistant neither", () => {
    for (const role of ["SUPER_ADMIN", "CLINIC_OWNER", "NURSE", "RECEPTIONIST"] as const) {
      expect(can(role, "inventory:read"), role).toBe(true);
      expect(can(role, "inventory:write"), role).toBe(true);
    }
    expect(can("DOCTOR", "inventory:read")).toBe(true);
    expect(can("DOCTOR", "inventory:write")).toBe(false);
    expect(can("ASSISTANT", "inventory:read")).toBe(false);
    expect(can("ASSISTANT", "inventory:write")).toBe(false);
    expect(attentionKeysFor("RECEPTIONIST")).toContain("lowStock");
    expect(attentionKeysFor("ASSISTANT")).not.toContain("lowStock");
  });
});

describe.skipIf(!dbTestsEnabled)("inventory routes", () => {
  const created: string[] = [];
  let a: string;
  let b: string;
  let branch: string;
  let ownerId: string;
  let nurseId: string;
  let deskId: string;
  let doctorId: string;
  let ownerCookie: string;
  let nurseCookie: string;
  let deskCookie: string;
  let doctorCookie: string;
  let assistantCookie: string;
  let ownerBCookie: string;

  type Json = Record<string, any>;
  const json = async (res: Response) => ({ res, json: (await res.json()) as Json });
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const list = (query: Record<string, string> = {}, cookie = deskCookie) => itemsGet(request(`/api/inventory/items?${new URLSearchParams(query).toString()}`, { cookie })).then(json);
  const create = (body: Record<string, unknown>, cookie = deskCookie) => itemsPost(request("/api/inventory/items", { method: "POST", cookie, body })).then(json);
  const get = (id: string, cookie = deskCookie) => itemGet(request(`/api/inventory/items/${id}`, { cookie }), params(id)).then(json);
  const edit = (id: string, body: Record<string, unknown>, cookie = deskCookie) => itemPatch(request(`/api/inventory/items/${id}`, { method: "PATCH", cookie, body }), params(id)).then(json);
  const move = (id: string, body: Record<string, unknown>, cookie = nurseCookie) => movementsPost(request(`/api/inventory/items/${id}/movements`, { method: "POST", cookie, body }), params(id)).then(json);
  const history = (id: string, cookie = deskCookie) => movementsGet(request(`/api/inventory/items/${id}/movements`, { cookie }), params(id)).then(json);
  const item = async (name: string, extra: Record<string, unknown> = {}) => (await create({ name, unit: "box", ...extra })).json.item as Json;
  const stockNotes = (userId: string, entityId?: string) => db.notification.findMany({ where: { tenantId: a, userId, kind: "STOCK_LOW", ...(entityId ? { entityId } : {}) }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

  beforeAll(async () => {
    const stamp = Date.now().toString(36);
    const tenantA = await createTenant({ slug: `inv-a-${stamp}` });
    const tenantB = await createTenant({ slug: `inv-b-${stamp}` });
    a = tenantA.id;
    b = tenantB.id;
    created.push(a, b);
    branch = (await db.clinic.findFirstOrThrow({ where: { tenantId: a } })).id;
    ownerId = (await createUser({ tenantId: a, role: "CLINIC_OWNER", fullName: "Owner A" })).id;
    nurseId = (await createUser({ tenantId: a, role: "NURSE", fullName: "Nurse A" })).id;
    deskId = (await createUser({ tenantId: a, role: "RECEPTIONIST", fullName: "Desk A" })).id;
    doctorId = (await createUser({ tenantId: a, role: "DOCTOR", fullName: "Dr. A" })).id;
    ownerCookie = await sessionCookieFor(ownerId);
    nurseCookie = await sessionCookieFor(nurseId);
    deskCookie = await sessionCookieFor(deskId);
    doctorCookie = await sessionCookieFor(doctorId);
    assistantCookie = await sessionCookieFor((await createUser({ tenantId: a, role: "ASSISTANT", fullName: "Assistant A" })).id);
    ownerBCookie = await sessionCookieFor((await createUser({ tenantId: b, role: "CLINIC_OWNER", fullName: "Owner B" })).id);
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  describe("items", () => {
    it("are added by the desk, one of a name at a branch, with their levels; what is on hand is never part of an edit", async () => {
      const supplier = await db.supplier.create({ data: { tenantId: a, name: "Delta Medical Supplies", category: "SUPPLIES" } });
      const made = await create({ name: "Nitrile gloves  M", unit: "box", category: "CONSUMABLES", sku: "GLV-M", minLevel: 5, maxLevel: 40, supplierId: supplier.id });
      expect(made.res.status, JSON.stringify(made.json)).toBe(201);
      expect(made.json.item).toMatchObject({ name: "Nitrile gloves M", unit: "box", categoryLabel: "Consumables", quantity: 0, value: 0, averageCost: null, minLevel: 5, maxLevel: 40, status: "OUT", statusLabel: "Out", archived: false, supplier: { name: "Delta Medical Supplies" }, clinic: { id: branch } });
      const id = made.json.item.id;
      expect((await create({ name: "nitrile gloves m", unit: "box" })).res.status).toBe(409);
      // The limit sits above the alarm level; a name and a unit are needed.
      const bad = await create({ name: "Gauze", unit: "pack", minLevel: 10, maxLevel: 10 });
      expect(bad.res.status).toBe(422);
      expect(bad.json.issues.fieldErrors.maxLevel).toBeTruthy();
      expect((await create({ name: "G", unit: "" })).res.status).toBe(422);

      const edited = await edit(id, { name: "Nitrile gloves M", unit: "box", category: "CONSUMABLES", minLevel: 8, maxLevel: 50, quantity: 99, value: 9_999 });
      expect(edited.res.status, JSON.stringify(edited.json)).toBe(200);
      expect(edited.json.item).toMatchObject({ minLevel: 8, maxLevel: 50, quantity: 0, value: 0, sku: null, supplier: null });
      expect(await db.auditLog.count({ where: { tenantId: a, entity: "StockItem", entityId: id, action: { in: ["stock_item.create", "stock_item.update"] } } })).toBe(2);
    });

    it("can start with what is on the shelf, received as the item is made", async () => {
      const made = await create({ name: "Gauze swabs", unit: "pack", minLevel: 2, opening: { quantity: 12, unitCost: 25 } });
      expect(made.res.status, JSON.stringify(made.json)).toBe(201);
      expect(made.json.item).toMatchObject({ quantity: 12, value: 300, averageCost: 25, status: "OK" });
      const moves = (await history(made.json.item.id)).json.movements;
      expect(moves).toHaveLength(1);
      expect(moves[0]).toMatchObject({ kind: "RECEIVED", kindLabel: "Received", quantity: 12, unitCost: 25, valueChange: 300, quantityAfter: 12, valueAfter: 300, by: "Desk A" });
    });

    it("are archived only once nothing is left, and then take no movement until brought back", async () => {
      const it1 = await item("Expired peel kit", { opening: { quantity: 2, unitCost: 100 } });
      const details = { name: it1.name, unit: "box", category: "CONSUMABLES", minLevel: 0 };
      const early = await edit(it1.id, { ...details, archived: true });
      expect(early.res.status).toBe(409);
      expect(early.json).toMatchObject({ error: "stock_on_hand", onHand: 2 });
      expect((await move(it1.id, { kind: "WASTED", quantity: 2, note: "Past its date" })).res.status).toBe(201);
      const archived = await edit(it1.id, { ...details, archived: true });
      expect(archived.json.item).toMatchObject({ archived: true, quantity: 0 });
      const refused = await move(it1.id, { kind: "RECEIVED", quantity: 1, unitCost: 100 });
      expect(refused.res.status).toBe(409);
      expect(refused.json.error).toBe("archived");
      expect((await list()).json.list.items.map((i: Json) => i.id)).not.toContain(it1.id);
      expect((await list({ archived: "1" })).json.list.items.map((i: Json) => i.id)).toContain(it1.id);
      expect((await edit(it1.id, { ...details, archived: false })).json.item.archived).toBe(false);
      expect(await db.auditLog.count({ where: { tenantId: a, entityId: it1.id, action: { in: ["stock_item.archive", "stock_item.restore"] } } })).toBe(2);
    });
  });

  describe("movements", () => {
    it("keep the item at the weighted average, to exactly nothing when the last unit goes", async () => {
      const it1 = await item("Lidocaine 2% vial", { unit: "vial" });
      const first = await move(it1.id, { kind: "RECEIVED", quantity: 10, unitCost: 33, note: "Delivery note 118" });
      expect(first.res.status, JSON.stringify(first.json)).toBe(201);
      expect(first.json).toMatchObject({ item: { quantity: 10, value: 330 }, movement: { kind: "RECEIVED", quantity: 10, unitCost: 33, valueChange: 330, quantityAfter: 10, valueAfter: 330, by: "Nurse A" }, alarm: null });
      expect((await move(it1.id, { kind: "RECEIVED", quantity: 5, unitCost: 40 })).json.item).toMatchObject({ quantity: 15, value: 530, averageCost: 35 });
      const used = await move(it1.id, { kind: "USED", quantity: 4 });
      expect(used.json).toMatchObject({ item: { quantity: 11, value: 389 }, movement: { kind: "USED", quantity: -4, unitCost: null, valueChange: -141 } });
      const wasted = await move(it1.id, { kind: "WASTED", quantity: 1, note: "Dropped" });
      expect(wasted.json).toMatchObject({ item: { quantity: 10, value: 354 }, movement: { kind: "WASTED", quantity: -1, valueChange: -35, note: "Dropped" } });
      const rest = await move(it1.id, { kind: "USED", quantity: 10 });
      expect(rest.json.item).toMatchObject({ quantity: 0, value: 0, status: "OUT" });
      // The item is the sum of its movements, the newest first in its history.
      const moves = (await history(it1.id)).json.movements as Json[];
      expect(moves.map((m) => m.kind)).toEqual(["USED", "WASTED", "USED", "RECEIVED", "RECEIVED"]);
      expect(moves.reduce((s, m) => s + m.quantity, 0)).toBe(0);
      expect(moves.reduce((s, m) => s + m.valueChange, 0)).toBe(0);
      expect(await db.auditLog.count({ where: { tenantId: a, entity: "StockMovement", action: { in: ["stock.received", "stock.used", "stock.wasted"] }, entityId: { in: moves.map((m) => m.id) } } })).toBe(5);
    });

    it("never let more out than is on hand", async () => {
      const it1 = await item("Insulin syringes 1 ml", { opening: { quantity: 3, unitCost: 60 } });
      const over = await move(it1.id, { kind: "USED", quantity: 5 });
      expect(over.res.status).toBe(409);
      expect(over.json).toMatchObject({ error: "insufficient_stock", onHand: 3, asked: 5 });
      expect(over.json.message).toBe("Only 3 boxes of Insulin syringes 1 ml on hand: 5 boxes cannot go out.");
      expect((await move(it1.id, { kind: "WASTED", quantity: 4, note: "Wet carton" })).json.error).toBe("insufficient_stock");
      expect((await get(it1.id)).json).toMatchObject({ item: { quantity: 3, value: 180 } });
      expect((await get(it1.id)).json.movements).toHaveLength(1);
      // The database holds the line too, whatever the application sends it.
      await expect(db.stockMovement.create({ data: { tenantId: a, itemId: it1.id, kind: "USED", quantity: -4, valueChange: -180, occurredAt: new Date() } })).rejects.toThrow();
      expect((await move(it1.id, { kind: "USED", quantity: 3 })).json.item).toMatchObject({ quantity: 0, value: 0 });
      const none = await move(it1.id, { kind: "USED", quantity: 1 });
      expect(none.json).toMatchObject({ error: "insufficient_stock", message: "No Insulin syringes 1 ml on hand: nothing can go out." });
    });

    it("refuse a receipt past the item's limit until the person says to go ahead", async () => {
      const it1 = await item("PRP kit", { unit: "kit", minLevel: 2, maxLevel: 10, opening: { quantity: 8, unitCost: 450 } });
      const refused = await move(it1.id, { kind: "RECEIVED", quantity: 5, unitCost: 450 });
      expect(refused.res.status).toBe(409);
      expect(refused.json).toMatchObject({ error: "over_limit", limit: 10, onHand: 8, wouldBe: 13 });
      expect(refused.json.message).toContain("over its limit of 10 kits");
      expect((await get(it1.id)).json.item.quantity).toBe(8);
      // Up to the limit needs no confirmation.
      expect((await move(it1.id, { kind: "RECEIVED", quantity: 2, unitCost: 450 })).res.status).toBe(201);
      const confirmed = await move(it1.id, { kind: "RECEIVED", quantity: 3, unitCost: 450, overLimit: true });
      expect(confirmed.res.status, JSON.stringify(confirmed.json)).toBe(201);
      expect(confirmed.json).toMatchObject({ item: { quantity: 13, status: "OVER", statusLabel: "Over the limit" }, movement: { overLimit: true } });
      expect((await list({ filter: "over" })).json.list.items.map((i: Json) => i.id)).toEqual([it1.id]);
      // The flag is only kept when the limit was really passed.
      const it2 = await item("Micro-needling tips", { maxLevel: 50 });
      expect((await move(it2.id, { kind: "RECEIVED", quantity: 5, unitCost: 80, overLimit: true })).json.movement.overLimit).toBe(false);
    });

    it("correct a count with the reason, and write stock off with one", async () => {
      const it1 = await item("Botulinum toxin 100U", { unit: "vial", opening: { quantity: 6, unitCost: 3_000 } });
      expect((await move(it1.id, { kind: "ADJUSTED", counted: 5 })).res.status).toBe(422);
      expect((await move(it1.id, { kind: "ADJUSTED", counted: 6, note: "Stock take" })).res.status).toBe(422);
      const fewer = await move(it1.id, { kind: "ADJUSTED", counted: 5, note: "Stock take: one missing" });
      expect(fewer.res.status, JSON.stringify(fewer.json)).toBe(201);
      expect(fewer.json).toMatchObject({ item: { quantity: 5, value: 15_000 }, movement: { kind: "ADJUSTED", kindLabel: "Count corrected", quantity: -1, valueChange: -3_000 } });
      const more = await move(it1.id, { kind: "ADJUSTED", counted: 7, note: "Two found in the second fridge" });
      expect(more.json).toMatchObject({ item: { quantity: 7, value: 21_000 }, movement: { quantity: 2, valueChange: 6_000 } });
      expect((await move(it1.id, { kind: "WASTED", quantity: 1 })).res.status).toBe(422);
      expect((await move(it1.id, { kind: "WASTED", quantity: 1, note: "Expired" })).json.item).toMatchObject({ quantity: 6, value: 18_000 });
      expect((await move(it1.id, { kind: "USED", quantity: 0 })).res.status).toBe(422);
      expect((await move(it1.id, { kind: "USED", quantity: 1.5 })).res.status).toBe(422);
      expect((await move(it1.id, { kind: "SOLD", quantity: 1 })).res.status).toBe(422);
    });

    it("are never changed or deleted, and what is on hand moves no other way", async () => {
      const it1 = await item("Laser gel 5 L", { unit: "bottle", opening: { quantity: 4, unitCost: 220 } });
      const [m] = (await history(it1.id)).json.movements as Json[];
      await expect(db.stockMovement.update({ where: { id: m!.id }, data: { quantity: 40 } })).rejects.toThrow();
      await expect(db.stockMovement.delete({ where: { id: m!.id } })).rejects.toThrow();
      await expect(db.stockItem.update({ where: { id: it1.id }, data: { quantity: 40 } })).rejects.toThrow();
      await expect(db.stockItem.delete({ where: { id: it1.id } })).rejects.toThrow();
      await expect(db.stockItem.create({ data: { tenantId: a, clinicId: branch, name: "Planted", unit: "box", quantity: 5, value: 50 } })).rejects.toThrow();
      expect((await get(it1.id)).json.item).toMatchObject({ quantity: 4, value: 880 });
    });

    it("take a day in the past, never one ahead or before the item's last movement", async () => {
      const it1 = await item("Alcohol swabs");
      const back = await move(it1.id, { kind: "RECEIVED", quantity: 6, unitCost: 15, occurredOn: dayKey(-3) });
      expect(back.res.status, JSON.stringify(back.json)).toBe(201);
      expect(dateKeyInTz(new Date(back.json.movement.occurredAt), TZ)).toBe(dayKey(-3));
      expect((await move(it1.id, { kind: "USED", quantity: 1, occurredOn: dayKey(-5) })).res.status).toBe(422);
      expect((await move(it1.id, { kind: "USED", quantity: 1, occurredOn: dayKey(1) })).res.status).toBe(422);
      expect((await move(it1.id, { kind: "USED", quantity: 1, occurredOn: "2026-02-31" })).res.status).toBe(422);
      expect((await move(it1.id, { kind: "USED", quantity: 1, occurredOn: dayKey(-3) })).res.status).toBe(201);
      // What it was worth at a moment is the sum of the movements before it.
      const fourDaysAgo = new Date(Date.now() - 4 * 86_400_000);
      const mine = async (before: Date) => (await db.stockMovement.aggregate({ where: { tenantId: a, itemId: it1.id, occurredAt: { lt: before } }, _sum: { valueChange: true } }))._sum.valueChange ?? 0;
      expect(await mine(fourDaysAgo)).toBe(0);
      expect(await mine(new Date())).toBe(75);
      const all = await stockValueBefore(a, new Date(Date.now() + 1_000));
      expect(all.value).toBe((await list()).json.list.summary.value);
      expect((await stockValueBefore(a, new Date(Date.now() + 1_000), { clinicId: branch })).value).toBe(all.value);
    });
  });

  describe("the alarm", () => {
    it("tells the people who keep the stock once when an item goes low, and once when it runs out", async () => {
      const it1 = await item("Hyaluronic filler 1 ml", { unit: "syringe", minLevel: 5, opening: { quantity: 12, unitCost: 2_000 } });
      expect((await move(it1.id, { kind: "USED", quantity: 6 })).json.alarm).toBeNull();
      expect(await stockNotes(ownerId, it1.id)).toHaveLength(0);

      const crossing = await move(it1.id, { kind: "USED", quantity: 1 });
      expect(crossing.json).toMatchObject({ alarm: "LOW", item: { quantity: 5, status: "LOW" } });
      for (const userId of [ownerId, nurseId, deskId]) {
        const notes = await stockNotes(userId, it1.id);
        expect(notes, userId).toHaveLength(1);
        expect(notes[0]).toMatchObject({ level: "WARNING", title: "Hyaluronic filler 1 ml is low: 5 syringes left", href: "/dashboard/finance/inventory?filter=low", entity: "StockItem", readAt: null });
      }
      // A doctor reads the stock but does not keep it.
      expect(await stockNotes(doctorId)).toHaveLength(0);

      // Lower still: the same crossing, nothing new.
      expect((await move(it1.id, { kind: "USED", quantity: 1 })).json.alarm).toBeNull();
      expect((await move(it1.id, { kind: "WASTED", quantity: 1, note: "Broken seal" })).json.alarm).toBeNull();
      expect(await stockNotes(ownerId, it1.id)).toHaveLength(1);

      // Back above the level, then down again: a new crossing, told again; the earlier unread line gives way.
      expect((await move(it1.id, { kind: "RECEIVED", quantity: 10, unitCost: 2_000 })).json.alarm).toBeNull();
      expect((await move(it1.id, { kind: "ADJUSTED", counted: 4, note: "Stock take" })).json.alarm).toBe("LOW");
      let notes = await stockNotes(ownerId, it1.id);
      expect(notes).toHaveLength(2);
      expect(notes.filter((n) => !n.readAt)).toHaveLength(1);

      // The last unit: critical.
      const last = await move(it1.id, { kind: "USED", quantity: 4 });
      expect(last.json).toMatchObject({ alarm: "OUT", item: { quantity: 0, status: "OUT" } });
      notes = await stockNotes(ownerId, it1.id);
      expect(notes).toHaveLength(3);
      expect(notes[2]).toMatchObject({ level: "CRITICAL", title: "Hyaluronic filler 1 ml has run out", readAt: null });
      expect(notes.filter((n) => !n.readAt)).toHaveLength(1);
    });

    it("counts what is low on the overview, for those who may open the inventory", async () => {
      const summary = (await list()).json.list.summary;
      expect(summary.low).toBeGreaterThanOrEqual(summary.out);
      expect(summary.out).toBeGreaterThan(0);
      for (const cookie of [ownerCookie, deskCookie, doctorCookie]) {
        const attention = await attentionRoute(request("/api/notifications/attention", { cookie })).then(json);
        const line = attention.json.items.find((i: Json) => i.key === "lowStock");
        expect(line).toMatchObject({ count: summary.low, href: "/dashboard/finance/inventory?filter=low", tone: "danger" });
        expect(line.label).toBe(`${summary.low} items low on stock`);
      }
      const assistant = await attentionRoute(request("/api/notifications/attention", { cookie: assistantCookie })).then(json);
      expect(assistant.json.items.some((i: Json) => i.key === "lowStock")).toBe(false);
      // The list puts what needs attention first, and "low" holds what ran out with what is nearly gone.
      const low = (await list({ filter: "low" })).json.list.items as Json[];
      expect(low).toHaveLength(summary.low);
      expect(low.every((i) => i.quantity <= i.minLevel)).toBe(true);
      expect((await list({ filter: "out" })).json.list.items).toHaveLength(summary.out);
      const everything = (await list()).json.list.items as Json[];
      const rank = { OUT: 0, LOW: 1, OVER: 2, OK: 3 } as Record<string, number>;
      expect(everything.map((i) => rank[i.status])).toEqual([...everything.map((i) => rank[i.status]!)].sort((x, y) => x - y));
      expect((await list({ q: "botulinum" })).json.list.items.map((i: Json) => i.name)).toEqual(["Botulinum toxin 100U"]);
    });
  });

  describe("roles and isolation", () => {
    it("a doctor reads and moves nothing; an assistant sees none of it; no session, no answer", async () => {
      const it1 = await item("Sterile drapes", { opening: { quantity: 5, unitCost: 30 } });
      expect((await list({}, doctorCookie)).res.status).toBe(200);
      expect((await get(it1.id, doctorCookie)).res.status).toBe(200);
      expect((await create({ name: "Doctor's own", unit: "box" }, doctorCookie)).res.status).toBe(403);
      expect((await edit(it1.id, { name: "Sterile drapes", unit: "box", minLevel: 1 }, doctorCookie)).res.status).toBe(403);
      expect((await move(it1.id, { kind: "USED", quantity: 1 }, doctorCookie)).res.status).toBe(403);
      expect((await list({}, assistantCookie)).res.status).toBe(403);
      expect((await get(it1.id, assistantCookie)).res.status).toBe(403);
      expect((await history(it1.id, assistantCookie)).res.status).toBe(403);
      for (const cookie of [ownerCookie, nurseCookie, deskCookie]) expect((await move(it1.id, { kind: "USED", quantity: 1 }, cookie)).res.status).toBe(201);
      expect((await itemsGet(request("/api/inventory/items"))).status).toBe(401);
      expect((await itemsPost(request("/api/inventory/items", { method: "POST", body: { name: "X", unit: "box" } }))).status).toBe(401);
      expect((await movementsPost(request(`/api/inventory/items/${it1.id}/movements`, { method: "POST", body: { kind: "USED", quantity: 1 } }), params(it1.id))).status).toBe(401);
      // A mutation from another site is refused before anything else.
      const foreign = await movementsPost(request(`/api/inventory/items/${it1.id}/movements`, { method: "POST", cookie: nurseCookie, body: { kind: "USED", quantity: 1 }, headers: { origin: "https://elsewhere.example" } }), params(it1.id));
      expect(foreign.status).toBe(403);
      expect((await get(it1.id)).json.item.quantity).toBe(2);
    });

    it("another clinic's items are not there: not listed, not read, not edited, not moved", async () => {
      const it1 = await item("Tenant A's own gauze", { opening: { quantity: 9, unitCost: 10 } });
      expect((await list({}, ownerBCookie)).json.list).toMatchObject({ items: [], summary: { items: 0, value: 0, low: 0, out: 0, over: 0 } });
      const read = await get(it1.id, ownerBCookie);
      expect(read.res.status).toBe(404);
      expect(read.json).toEqual({ error: "not_found", entity: "stock_item" });
      expect((await history(it1.id, ownerBCookie)).res.status).toBe(404);
      expect((await edit(it1.id, { name: "Taken over", unit: "box", minLevel: 0 }, ownerBCookie)).res.status).toBe(404);
      const moved = await move(it1.id, { kind: "USED", quantity: 9 }, ownerBCookie);
      expect(moved.res.status).toBe(404);
      expect(moved.json).toEqual({ error: "not_found", entity: "stock_item" });
      // Nor can an item be put at another clinic's branch or under its supplier, or listed by its branch.
      const otherBranch = (await db.clinic.findFirstOrThrow({ where: { tenantId: b } })).id;
      const otherSupplier = await db.supplier.create({ data: { tenantId: b, name: "Clinic B's supplier" } });
      expect((await create({ name: "Planted", unit: "box", clinicId: otherBranch })).json).toEqual({ error: "not_found", entity: "clinic" });
      expect((await create({ name: "Planted", unit: "box", supplierId: otherSupplier.id })).json).toEqual({ error: "not_found", entity: "supplier" });
      expect((await list({ clinicId: otherBranch })).res.status).toBe(404);
      expect(await db.stockItem.count({ where: { tenantId: b } })).toBe(0);
      expect(await db.stockMovement.count({ where: { tenantId: b } })).toBe(0);
      expect(await db.stockItem.findUniqueOrThrow({ where: { id: it1.id } })).toMatchObject({ tenantId: a, name: "Tenant A's own gauze", quantity: 9, value: 90 });
      expect(await db.notification.count({ where: { tenantId: b, kind: "STOCK_LOW" } })).toBe(0);
    });
  });
});
