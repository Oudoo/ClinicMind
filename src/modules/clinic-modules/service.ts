import { cache } from "react";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { audit } from "@/lib/audit";
import { readTenantSetting, updateTenantSettings } from "@/lib/tenant-settings";
import { MODULE_KEYS, normalizeHidden } from "./registry";

/** Where the choice is kept: `settings.modules = { hidden: [...] }` on the clinic. Nothing stored means everything is on. */
const SETTINGS_KEY = "modules";

export const ModulesInput = z.object({
  hidden: z.array(z.string().max(40)).max(MODULE_KEYS.length * 2),
});

/** The modules this clinic switched off. Read once per request, however many parts of the page ask. */
export const readHiddenModules = cache(async (tenantId: string): Promise<string[]> => {
  const stored = await readTenantSetting<{ hidden?: unknown } | null>(tenantId, SETTINGS_KEY, null);
  return normalizeHidden(stored?.hidden);
});

/**
 * Is this module switched off, read inside the caller's transaction? For the few rules that a
 * hidden module would otherwise leave without a screen (no money goes into a shift while the
 * cash drawer is off).
 */
export async function isModuleOff(tx: Prisma.TransactionClient, tenantId: string, key: string): Promise<boolean> {
  const stored = await readTenantSetting<{ hidden?: unknown } | null>(tenantId, SETTINGS_KEY, null, tx);
  return normalizeHidden(stored?.hidden).includes(key);
}

/** Save the list of hidden modules (unknown names are dropped). Audited with what changed. */
export async function saveHiddenModules(tenantId: string, raw: unknown, actor: { id?: string | null; email?: string | null; ip?: string | null } = {}): Promise<string[]> {
  const input = ModulesInput.parse(raw);
  const before = normalizeHidden((await readTenantSetting<{ hidden?: unknown } | null>(tenantId, SETTINGS_KEY, null))?.hidden);
  const hidden = normalizeHidden(input.hidden);
  await updateTenantSettings(tenantId, { [SETTINGS_KEY]: { hidden } });
  await audit({ tenantId, actorId: actor.id, actorEmail: actor.email, ip: actor.ip, action: "tenant.modules.update", entity: "Tenant", entityId: tenantId, before: { hidden: before }, after: { hidden } });
  return hidden;
}
