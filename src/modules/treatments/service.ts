import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { TenantScopeError } from "@/lib/tenant-scope";
import { TREATMENT_CATEGORIES } from "./categories";

/**
 * The treatment catalogue: what leads enquire about, what procedures are
 * signed as, what a concierge protocol belongs to and how the reports group
 * revenue. Every tenant starts with the clinic's standard list; owners edit
 * prices and add treatments later. Money is whole EGP.
 */
type Client = Prisma.TransactionClient;

export interface TreatmentSeed {
  key: string;
  name: string;
  category: "hair" | "skin" | "laser" | "injectables" | "general";
  consultationFee: number;
  priceFrom: number;
  priceTo: number;
  depositAmount: number;
}

export const DEFAULT_TREATMENTS: readonly TreatmentSeed[] = [
  { key: "hair-transplant", name: "Hair transplant", category: "hair", consultationFee: 500, priceFrom: 45_000, priceTo: 90_000, depositAmount: 5_000 },
  { key: "prp-hair", name: "Hair loss / PRP", category: "hair", consultationFee: 600, priceFrom: 7_500, priceTo: 9_000, depositAmount: 500 },
  { key: "acne", name: "Acne treatment", category: "skin", consultationFee: 600, priceFrom: 1_500, priceTo: 2_200, depositAmount: 0 },
  { key: "pigmentation", name: "Pigmentation / melasma", category: "skin", consultationFee: 600, priceFrom: 3_000, priceTo: 3_500, depositAmount: 500 },
  { key: "laser-hair-removal", name: "Laser hair removal", category: "laser", consultationFee: 0, priceFrom: 1_200, priceTo: 7_200, depositAmount: 0 },
  { key: "botox-fillers", name: "Botox & fillers", category: "injectables", consultationFee: 600, priceFrom: 2_500, priceTo: 12_000, depositAmount: 500 },
  { key: "general-dermatology", name: "General dermatology", category: "general", consultationFee: 600, priceFrom: 800, priceTo: 2_000, depositAmount: 0 },
];

/** Hair transplant has its own lines in the reports: satisfaction from the concierge's week-12 check-in, and enquiries by source. */
export const HAIR_TRANSPLANT_KEY = "hair-transplant";

export async function ensureDefaultTreatments(tenantId: string, client: Client = db): Promise<void> {
  let order = 0;
  for (const t of DEFAULT_TREATMENTS) {
    await client.treatment.upsert({
      where: { tenantId_key: { tenantId, key: t.key } },
      create: { tenantId, ...t, sortOrder: order },
      update: {},
    });
    order += 10;
  }
}

/** Active treatments in display order; a tenant without any gets the defaults first. */
export async function listTreatments(tenantId: string, opts: { includeInactive?: boolean } = {}, client: Client = db) {
  const where = { tenantId, ...(opts.includeInactive ? {} : { active: true }) };
  let rows = await client.treatment.findMany({ where, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  if (!rows.length && !opts.includeInactive) {
    const any = await client.treatment.count({ where: { tenantId } });
    if (!any) {
      await ensureDefaultTreatments(tenantId, client);
      rows = await client.treatment.findMany({ where, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
    }
  }
  return rows;
}

/** The treatment must exist and belong to `tenantId`; 404 otherwise. */
export async function requireTenantTreatment(tenantId: string, treatmentId: string, client: Client = db) {
  const row = await client.treatment.findFirst({ where: { id: treatmentId, tenantId }, select: { id: true, key: true, name: true } });
  if (!row) throw new TenantScopeError("treatment", treatmentId);
  return row;
}

/** `key → name` for labels in reports and pickers. */
export async function treatmentNames(tenantId: string, client: Client = db): Promise<Map<string, string>> {
  const rows = await client.treatment.findMany({ where: { tenantId }, select: { key: true, name: true } });
  return new Map(rows.map((r) => [r.key, r.name]));
}

// ── Editing the catalogue (Settings → Services) ───────────────────────────────

export { TREATMENT_CATEGORIES, TREATMENT_CATEGORY_LABELS, type TreatmentCategory } from "./categories";

const zMoney = z.coerce.number().int().min(0).max(10_000_000);
const zSessions = z.coerce.number().int().min(1).max(200);

export const TreatmentInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  category: z.enum(TREATMENT_CATEGORIES).default("general"),
  consultationFee: zMoney.nullable().optional(),
  priceFrom: zMoney.nullable().optional(),
  priceTo: zMoney.nullable().optional(),
  depositAmount: zMoney.nullable().optional(),
  /** How many sessions (procedures) a course usually takes; empty when it is one visit. */
  courseSessions: zSessions.nullable().optional(),
  active: z.boolean().optional(),
});
export type TreatmentInput = z.input<typeof TreatmentInput>;

export interface Actor {
  id?: string | null;
  email?: string | null;
  ip?: string | null;
}

/** "Laser hair removal" → "laser-hair-removal"; a second service of the same name gets a number. */
async function uniqueKey(tenantId: string, name: string, client: Client): Promise<string> {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "service";
  for (let n = 0; n < 50; n += 1) {
    const key = n ? `${base}-${n + 1}` : base;
    if (!(await client.treatment.findUnique({ where: { tenantId_key: { tenantId, key } }, select: { id: true } }))) return key;
  }
  return `${base}-${Date.now()}`;
}

/** Add a service to the catalogue (the owner, `prices:manage`). */
export async function createTreatment(tenantId: string, rawInput: unknown, actor: Actor = {}) {
  const input = TreatmentInput.parse(rawInput);
  const last = await db.treatment.findFirst({ where: { tenantId }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
  const row = await db.treatment.create({
    data: {
      tenantId,
      key: await uniqueKey(tenantId, input.name, db),
      name: input.name,
      category: input.category,
      consultationFee: input.consultationFee ?? null,
      priceFrom: input.priceFrom ?? null,
      priceTo: input.priceTo ?? null,
      depositAmount: input.depositAmount ?? null,
      courseSessions: input.courseSessions ?? null,
      active: input.active ?? true,
      sortOrder: (last?.sortOrder ?? 0) + 10,
    },
  });
  await audit({ tenantId, actorId: actor.id, actorEmail: actor.email, ip: actor.ip, action: "treatment.create", entity: "Treatment", entityId: row.id, after: row });
  return row;
}

/** Change a service: its name, category, fees, how many sessions a course takes, or whether it is offered. */
export async function updateTreatment(tenantId: string, treatmentId: string, rawInput: unknown, actor: Actor = {}) {
  const input = TreatmentInput.partial().parse(rawInput);
  const before = await db.treatment.findFirst({ where: { id: treatmentId, tenantId } });
  if (!before) throw new TenantScopeError("treatment", treatmentId);
  const data: Prisma.TreatmentUpdateInput = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.category !== undefined) data.category = input.category;
  for (const field of ["consultationFee", "priceFrom", "priceTo", "depositAmount", "courseSessions"] as const) {
    if (input[field] !== undefined) data[field] = input[field];
  }
  if (input.active !== undefined) data.active = input.active;
  const row = await db.treatment.update({ where: { id: treatmentId }, data });
  await audit({ tenantId, actorId: actor.id, actorEmail: actor.email, ip: actor.ip, action: "treatment.update", entity: "Treatment", entityId: row.id, before, after: row });
  return row;
}
