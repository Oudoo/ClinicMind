import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ChannelType, MessageDelivery } from "@prisma/client";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/ai/tenant-config";
import { META_DM_LABELS, integrationChannelFor, isMetaDmChannel, metaDmWindowClosed, metaDmWindowClosedReason, type MetaDmChannel } from "./channels";
import { outboundUrlProblem, resolvedUrlProblem } from "./url-guard";

/**
 * Delivery adapters behind `sendPatientMessage`. The tenant's ChannelIntegration
 * decides the path:
 *
 *   - `whatsapp_cloud` — Meta's WhatsApp Cloud API: POST
 *     graph.facebook.com/v20.0/<phoneNumberId>/messages with the access token
 *     from `WHATSAPP_CLOUD_TOKEN` (server env, never stored per tenant). The
 *     same connection carries Messenger and Instagram threads: POST
 *     graph.facebook.com/v21.0/<pageId | instagramAccountId>/messages to the
 *     sender's page-scoped id with the tenant's Page access token (kept
 *     encrypted in the config), inside Meta's 24-hour messaging window.
 *   - `inbox_webhook` — the clinic's own inbox: POST the message JSON to the
 *     configured URL, signed with HMAC-SHA256 (`X-ClinicMind-Signature`) under
 *     the integration's secret (no secret, no send). The secret is kept
 *     encrypted (AES-256-GCM via lib/ai/tenant-config) because signing needs
 *     the raw value; its hash and prefix are stored beside it for display and
 *     inbound verification. The URL passes the SSRF guard (url-guard.ts) and
 *     redirects are never followed.
 *   - `manual` or nothing configured — the message is LOGGED on the record.
 *
 * A failed send never throws: it comes back as FAILED with a reason.
 */
export const PROVIDERS = ["manual", "whatsapp_cloud", "inbox_webhook"] as const;
export type ProviderName = (typeof PROVIDERS)[number];

export const SIGNATURE_HEADER = "x-clinicmind-signature";
export const META_SIGNATURE_HEADER = "x-hub-signature-256";
export const GRAPH_API_BASE = "https://graph.facebook.com/v20.0";
export const PROVIDER_TIMEOUT_MS = 10_000;
/** Meta's error for a free-form message more than 24 hours after the customer's last message. */
export const WHATSAPP_WINDOW_CLOSED = 131047;
/** Messenger and Instagram messaging live on a newer Graph API version than the WhatsApp path. */
export const META_DM_GRAPH_API_BASE = "https://graph.facebook.com/v21.0";
/** Meta's `code: 10` subcodes for a Messenger / Instagram message outside the 24-hour window. */
const META_DM_WINDOW_SUBCODES = new Set([2018278, 2534022]);

export interface IntegrationConfig {
  phoneNumberId?: string;
  /** Messenger: the Facebook Page the clinic answers from (same Meta app as WhatsApp). */
  pageId?: string;
  /** AES-256-GCM ciphertext of the Page access token (Messenger and Instagram sends). */
  pageAccessTokenEncrypted?: string;
  /** The token's last four characters, shown to owners so they know which token is stored. */
  pageAccessTokenHint?: string;
  /** Instagram: the professional account connected to the Page. */
  instagramAccountId?: string;
  outboundUrl?: string;
  /** AES-256-GCM ciphertext of the webhook secret (lib/ai/tenant-config). */
  secretEncrypted?: string;
}

const CONFIG_FIELDS = ["phoneNumberId", "pageId", "pageAccessTokenEncrypted", "pageAccessTokenHint", "instagramAccountId", "outboundUrl", "secretEncrypted"] as const satisfies readonly (keyof IntegrationConfig)[];

export function configOf(value: unknown): IntegrationConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const v = value as Record<string, unknown>;
  const out: IntegrationConfig = {};
  for (const key of CONFIG_FIELDS) {
    const field = v[key];
    if (typeof field === "string" && field) out[key] = field;
  }
  return out;
}

export function isProvider(value: unknown): value is ProviderName {
  return typeof value === "string" && (PROVIDERS as readonly string[]).includes(value);
}

// ── Signatures & secrets ─────────────────────────────────────────────────────

/** `sha256=<hex>` of HMAC-SHA256(secret, rawBody): the format Meta uses too. */
export function signBody(secret: string, rawBody: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

/** Constant-time check of a presented signature (with or without the `sha256=` prefix). */
export function signatureMatches(secret: string, rawBody: string, presented: string | null | undefined): boolean {
  if (!presented) return false;
  const expected = signBody(secret, rawBody).slice("sha256=".length);
  const given = presented.trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]+$/.test(given) || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

export function hashWebhookSecret(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** A fresh webhook secret: the raw value (shown once), its hash, prefix and ciphertext. */
export function generateWebhookSecret(): { raw: string; hash: string; prefix: string; encrypted: string } {
  const raw = `cmwh_${randomBytes(24).toString("base64url")}`;
  return { raw, hash: hashWebhookSecret(raw), prefix: raw.slice(0, 10), encrypted: encryptSecret(raw) };
}

/** The raw webhook secret of an integration, or null when none is set or it no longer decrypts. */
export function integrationSecret(config: IntegrationConfig): string | null {
  if (!config.secretEncrypted) return null;
  try {
    return decryptSecret(config.secretEncrypted);
  } catch {
    return null;
  }
}

/** The raw Page access token of a Meta connection, or null when none is stored or it no longer decrypts. */
export function pageAccessToken(config: IntegrationConfig): string | null {
  if (!config.pageAccessTokenEncrypted) return null;
  try {
    return decryptSecret(config.pageAccessTokenEncrypted);
  } catch {
    return null;
  }
}

/** Store a Page access token: its ciphertext and a four-character hint, never the token itself. */
export function storePageAccessToken(config: IntegrationConfig, token: string): IntegrationConfig {
  return { ...config, pageAccessTokenEncrypted: encryptSecret(token), pageAccessTokenHint: token.slice(-4) };
}

// ── Delivery ─────────────────────────────────────────────────────────────────

export interface DeliveryRequest {
  tenantId: string;
  channel: ChannelType;
  /** Destination phone (E.164) when known. */
  to: string | null;
  /** The thread's platform-scoped recipient id (Messenger PSID, Instagram IGSID; WhatsApp's wa_id) when known. */
  recipientId?: string | null;
  /** When the person last wrote on the thread: Meta's messaging window is counted from it. */
  lastInboundAt?: Date | null;
  body: string;
  messageId: string;
  conversationId: string;
  meta?: Record<string, unknown>;
}

export interface DeliveryResult {
  delivery: MessageDelivery;
  externalId: string | null;
  failedReason: string | null;
  provider: ProviderName | "none";
}

type FetchLike = typeof fetch;
let fetchImpl: FetchLike | null = null;

/** Test hook: route provider calls through a fake fetch (null restores the real one). */
export function __setMessagingFetchForTests(fn: FetchLike | null): void {
  fetchImpl = fn;
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    return await (fetchImpl ?? fetch)(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function describeFailure(err: unknown): string {
  if (err instanceof Error && err.name === "AbortError") return `timeout after ${PROVIDER_TIMEOUT_MS / 1000} s`;
  return err instanceof Error ? err.message : String(err);
}

/** The tenant's connection for a channel (Messenger and Instagram ride on the WhatsApp row: one Meta app). */
export async function getIntegration(tenantId: string, channel: ChannelType) {
  return db.channelIntegration.findUnique({ where: { tenantId_channel: { tenantId, channel: integrationChannelFor(channel) } } });
}

/** Deliver one outbound message through the tenant's provider for the channel. */
export async function deliverOutbound(req: DeliveryRequest): Promise<DeliveryResult> {
  const integration = await getIntegration(req.tenantId, req.channel).catch(() => null);
  if (!integration || !integration.enabled || !isProvider(integration.provider) || integration.provider === "manual") {
    return { delivery: "LOGGED", externalId: null, failedReason: null, provider: integration?.provider === "manual" ? "manual" : "none" };
  }
  const config = configOf(integration.config);
  const result =
    integration.provider === "whatsapp_cloud"
      ? isMetaDmChannel(req.channel)
        ? await sendViaMetaDm(req, config, req.channel)
        : await sendViaWhatsAppCloud(req, config)
      : await sendViaInboxWebhook(req, config, integration.secretHash);
  if (result.delivery === "SENT") {
    try {
      await db.channelIntegration.update({ where: { id: integration.id }, data: { lastOutboundAt: new Date() } });
    } catch (err) {
      console.error("[messaging] could not stamp lastOutboundAt", err);
    }
  }
  return result;
}

async function sendViaWhatsAppCloud(req: DeliveryRequest, config: IntegrationConfig): Promise<DeliveryResult> {
  const token = process.env.WHATSAPP_CLOUD_TOKEN?.trim();
  const fail = (reason: string): DeliveryResult => ({ delivery: "FAILED", externalId: null, failedReason: reason, provider: "whatsapp_cloud" });
  if (!token) return fail("WHATSAPP_CLOUD_TOKEN is not set on the server");
  if (!config.phoneNumberId) return fail("No WhatsApp phone number id configured");
  const to = req.to?.replace(/[^0-9]/g, "");
  if (!to) return fail("The contact has no phone number");
  try {
    const res = await timedFetch(`${GRAPH_API_BASE}/${encodeURIComponent(config.phoneNumberId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body: req.body } }),
    });
    const json = (await res.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } } | null;
    if (json?.error?.code === WHATSAPP_WINDOW_CLOSED) {
      return fail("Outside WhatsApp's 24-hour window: the patient has to write first, or Meta needs an approved template");
    }
    if (!res.ok) return fail(`HTTP ${res.status}${json?.error?.message ? `: ${json.error.message}` : ""}`);
    return { delivery: "SENT", externalId: json?.messages?.[0]?.id ?? null, failedReason: null, provider: "whatsapp_cloud" };
  } catch (err) {
    return fail(describeFailure(err));
  }
}

/** `<base>/<objectId>/<path>` for a Meta object id: digits only, and the strict URL rules hold even for this fixed host. */
function graphUrl(base: string, objectId: string, path: string): string | null {
  if (!/^[0-9]{1,40}$/.test(objectId)) return null;
  const url = `${base}/${objectId}/${path}`;
  return outboundUrlProblem(url, { strict: true }) ? null : url;
}

function isMetaDmWindowError(error: { code?: number; error_subcode?: number; message?: string } | undefined): boolean {
  if (!error) return false;
  if (error.code === 10 && error.error_subcode !== undefined && META_DM_WINDOW_SUBCODES.has(error.error_subcode)) return true;
  return /outside (of )?(the )?(allowed|24.hour|messaging) window|24 hours have passed/i.test(error.message ?? "");
}

/**
 * Messenger (`/<pageId>/messages`) and Instagram (`/<instagramAccountId>/messages`)
 * through the Graph API: `{ recipient: { id }, message: { text }, messaging_type:
 * "RESPONSE" }` with the tenant's Page access token. A reply outside Meta's
 * 24-hour window is refused here, in plain words, before any call is made.
 */
async function sendViaMetaDm(req: DeliveryRequest, config: IntegrationConfig, channel: MetaDmChannel): Promise<DeliveryResult> {
  const fail = (reason: string): DeliveryResult => ({ delivery: "FAILED", externalId: null, failedReason: reason, provider: "whatsapp_cloud" });
  const label = META_DM_LABELS[channel];
  const accountId = channel === "MESSENGER" ? config.pageId : config.instagramAccountId;
  if (!accountId) return fail(channel === "MESSENGER" ? "Add the Facebook Page ID in Settings → Messaging" : "Add the Instagram account ID in Settings → Messaging");
  const token = pageAccessToken(config);
  if (!token) return fail(config.pageAccessTokenEncrypted ? "The Page access token cannot be read; paste it again in Settings → Messaging" : "Add the Page access token in Settings → Messaging");
  if (!req.recipientId) return fail(`The conversation has no ${label} recipient: the patient has to write first`);
  if (metaDmWindowClosed(req.lastInboundAt)) return fail(metaDmWindowClosedReason(channel));
  const url = graphUrl(META_DM_GRAPH_API_BASE, accountId, "messages");
  if (!url) return fail(`The ${channel === "MESSENGER" ? "Page" : "Instagram account"} ID is not a Meta object id (digits)`);
  try {
    const res = await timedFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ recipient: { id: req.recipientId }, messaging_type: "RESPONSE", message: { text: req.body } }),
    });
    const json = (await res.json().catch(() => null)) as { message_id?: string; recipient_id?: string; error?: { message?: string; code?: number; error_subcode?: number } } | null;
    if (isMetaDmWindowError(json?.error)) return fail(metaDmWindowClosedReason(channel));
    if (!res.ok) return fail(`HTTP ${res.status}${json?.error?.message ? `: ${json.error.message}` : ""}`);
    return { delivery: "SENT", externalId: json?.message_id ?? null, failedReason: null, provider: "whatsapp_cloud" };
  } catch (err) {
    return fail(describeFailure(err));
  }
}

async function sendViaInboxWebhook(req: DeliveryRequest, config: IntegrationConfig, secretHash: string | null): Promise<DeliveryResult> {
  const fail = (reason: string): DeliveryResult => ({ delivery: "FAILED", externalId: null, failedReason: reason, provider: "inbox_webhook" });
  if (!config.outboundUrl) return fail("No outbound URL configured");
  // Every outbound call is signed so the clinic's inbox can tell it came from us.
  const secret = integrationSecret(config);
  if (!secret) return fail(secretHash ? "The webhook secret cannot be read; generate a new one" : "Generate the webhook secret first (Settings → Messaging)");
  const unsafe = await resolvedUrlProblem(config.outboundUrl);
  if (unsafe) return fail(`Outbound URL refused: ${unsafe}`);
  const payload = JSON.stringify({
    event: "message.outbound",
    messageId: req.messageId,
    conversationId: req.conversationId,
    channel: req.channel,
    to: req.to,
    recipientId: req.recipientId ?? null,
    body: req.body,
    sentAt: new Date().toISOString(),
    meta: req.meta ?? {},
  });
  try {
    const res = await timedFetch(config.outboundUrl, {
      method: "POST",
      // A redirect could point anywhere (including the server's own network): never follow one.
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "x-clinicmind-event": "message.outbound",
        [SIGNATURE_HEADER]: signBody(secret, payload),
      },
      body: payload,
    });
    if (res.status >= 300 && res.status < 400) return fail(`HTTP ${res.status}: redirects are not followed`);
    if (!res.ok) return fail(`HTTP ${res.status}`);
    const json = (await res.json().catch(() => null)) as { id?: string; externalId?: string } | null;
    return { delivery: "SENT", externalId: json?.externalId ?? json?.id ?? null, failedReason: null, provider: "inbox_webhook" };
  } catch (err) {
    return fail(describeFailure(err));
  }
}
