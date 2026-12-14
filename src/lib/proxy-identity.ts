import { createHash } from "node:crypto";
import { systemDb } from "@/lib/db";
import { hashToken } from "@/lib/auth/tokens";
import { verifyEmbedToken } from "@/lib/embed";
import { normalizeHidden } from "@/modules/clinic-modules/registry";

/**
 * Who a request belongs to, as far as the proxy needs to know: which signed-in
 * session (so its requests are counted against its own budget, not against
 * the network address a whole clinic shares) and which clinic (so a page of a
 * module that clinic switched off is not served).
 *
 * This is not authorization. Every route and page still resolves the session
 * itself (lib/auth/session.ts); an answer here may be up to a minute old, which
 * is fine for a budget and for a page that is merely hidden.
 */
export interface ProxyIdentity {
  /** Stable per session (or per embedded user); never the raw token. */
  key: string;
  /** Stable per person, whichever of their sessions this is. */
  userKey: string;
  tenantId: string;
}

const KNOWN_TTL_MS = 60_000;
const UNKNOWN_TTL_MS = 30_000;
const MAX_KNOWN = 20_000;
const MAX_UNKNOWN = 20_000;
type Entry = { value: ProxyIdentity | null; expires: number };
/**
 * Real sessions and unknown credentials are remembered apart: any number of
 * invented cookies can only push out other invented cookies, never the
 * sessions of the people at work.
 */
const known = new Map<string, Entry>();
const unknown = new Map<string, Entry>();

function remember(cacheKey: string, value: ProxyIdentity | null, now: number): void {
  const [into, other, max] = value ? [known, unknown, MAX_KNOWN] : [unknown, known, MAX_UNKNOWN];
  other.delete(cacheKey);
  into.delete(cacheKey);
  if (into.size >= max) {
    // Oldest first (a Map keeps insertion order); a tenth at a time so this is rare.
    let drop = max / 10;
    for (const key of into.keys()) {
      into.delete(key);
      if (--drop <= 0) break;
    }
  }
  into.set(cacheKey, { value, expires: now + (value ? KNOWN_TTL_MS : UNKNOWN_TTL_MS) });
}

const recall = (cacheKey: string): Entry | undefined => known.get(cacheKey) ?? unknown.get(cacheKey);

/**
 * A session these credentials were resolved to earlier, however long ago,
 * without asking the database. Used when the address is out of anonymous
 * budget: people already at work keep their own budget whatever else is
 * coming from their network.
 */
export function rememberedIdentity(sessionToken: string | null, embedToken: string | null): ProxyIdentity | null {
  for (const cacheKey of cacheKeys(sessionToken, embedToken)) {
    const hit = known.get(cacheKey);
    if (hit?.value) return hit.value;
  }
  return null;
}

/**
 * The session behind the credentials a request carries, or null when they are
 * missing, unknown, expired or revoked. One indexed lookup per session per
 * minute; a database error counts as "not known" and is not remembered.
 */
export async function resolveIdentity(sessionToken: string | null, embedToken: string | null, now: number = Date.now()): Promise<ProxyIdentity | null> {
  if (sessionToken) {
    const cacheKey = sessionCacheKey(sessionToken);
    const hit = recall(cacheKey);
    if (hit && hit.expires > now) {
      if (hit.value) return hit.value;
    } else {
      const value = await lookUpSession(cacheKey.slice(2));
      if (value !== undefined) remember(cacheKey, value, now);
      if (value) return value;
    }
  }
  if (embedToken) {
    const cacheKey = embedCacheKey(embedToken);
    const hit = recall(cacheKey);
    if (hit && hit.expires > now) return hit.value;
    const value = await verifyEmbed(embedToken);
    remember(cacheKey, value, now);
    return value;
  }
  return null;
}

function cacheKeys(sessionToken: string | null, embedToken: string | null): string[] {
  const keys: string[] = [];
  if (sessionToken) keys.push(sessionCacheKey(sessionToken));
  if (embedToken) keys.push(embedCacheKey(embedToken));
  return keys;
}

const sessionCacheKey = (token: string) => `s:${hashToken(token, "session")}`;
const embedCacheKey = (token: string) => `e:${createHash("sha256").update(token).digest("hex")}`;

async function lookUpSession(tokenHash: string): Promise<ProxyIdentity | null | undefined> {
  try {
    const session = await systemDb.session.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        revokedAt: true,
        expiresAt: true,
        user: { select: { status: true, deletedAt: true, tenant: { select: { id: true, status: true, deletedAt: true } } } },
      },
    });
    if (!session || session.revokedAt || session.expiresAt <= new Date()) return null;
    const { user } = session;
    if (user.deletedAt || user.status !== "ACTIVE") return null;
    if (user.tenant.deletedAt || user.tenant.status !== "ACTIVE") return null;
    return { key: `s:${session.id}`, userKey: `u:${session.userId}`, tenantId: user.tenant.id };
  } catch {
    return undefined;
  }
}

async function verifyEmbed(token: string): Promise<ProxyIdentity | null> {
  try {
    const claims = await verifyEmbedToken(token);
    const key = `e:${claims.tenantId}:${claims.userId}`;
    return { key, userKey: key, tenantId: claims.tenantId };
  } catch {
    return null;
  }
}

// ── Hidden modules ───────────────────────────────────────────────────────────

/** Short, so that switching a module off takes effect for everyone within seconds. */
const HIDDEN_TTL_MS = 5_000;
const hiddenByTenant = new Map<string, { value: string[]; expires: number }>();

/** The modules a clinic switched off (Settings, Modules), for the proxy. A database error hides nothing. */
export async function hiddenModulesOf(tenantId: string, now: number = Date.now()): Promise<string[]> {
  const hit = hiddenByTenant.get(tenantId);
  if (hit && hit.expires > now) return hit.value;
  let value: string[] = [];
  try {
    const tenant = await systemDb.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
    const settings = tenant?.settings;
    const modules = settings && typeof settings === "object" && !Array.isArray(settings) ? (settings as Record<string, unknown>).modules : null;
    value = normalizeHidden(modules && typeof modules === "object" ? (modules as { hidden?: unknown }).hidden : null);
  } catch {
    return hit?.value ?? [];
  }
  if (hiddenByTenant.size > 5_000) hiddenByTenant.clear();
  hiddenByTenant.set(tenantId, { value, expires: now + HIDDEN_TTL_MS });
  return value;
}

/** Test hook: forget everything remembered. */
export function resetProxyIdentity(): void {
  known.clear();
  unknown.clear();
  hiddenByTenant.clear();
}
