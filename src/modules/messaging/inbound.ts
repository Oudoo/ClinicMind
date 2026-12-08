import type { ChannelType, ObjectionTag, Prisma } from "@prisma/client";
import { z } from "zod";
import { db, notDeleted } from "@/lib/db";
import { audit } from "@/lib/audit";
import { zOptionalText, zText } from "@/lib/validation";
import { notify } from "@/modules/notifications/service";
import { createLead } from "@/modules/crm/service";
import { CHANNELS, channelToSource, normalisePhone, type LeadSourceKey } from "@/modules/crm/shared";
import { claimConfirmationReply, finishConfirmationReply } from "@/modules/appointments/confirmation";
import { META_DM_LABELS, integrationChannelFor, isMetaDmChannel, metaDmContactName, type MetaDmChannel } from "./channels";
import { claimConsentReply, finishConsentReply } from "./consent";
import { getTenantTimezone } from "@/modules/appointments/service";
import { tagObjections } from "./tagger";

/**
 * Inbound messages from the connected channel (WhatsApp Cloud webhook, Meta's
 * Messenger and Instagram deliveries to the same webhook, or the clinic's
 * inbox webhook). The handler finds or opens the thread, stores the message,
 * suggests objection tags, opens a lead for an unknown contact and tells the
 * assigned receptionist. Idempotent on the provider's message id.
 */
export interface InboundMessage {
  channel: ChannelType;
  /**
   * Sender phone in any common format, normalised to E.164 — except on
   * MESSENGER and INSTAGRAM, where it is the sender's page-scoped id (PSID /
   * IGSID): not a phone, never matched against patients, kept as the thread's
   * externalId.
   */
  from: string;
  name?: string | null;
  body: string;
  /** The provider's message id (dedupes retries). */
  externalId?: string | null;
  /** The provider's thread / contact id (WhatsApp wa_id, chat session id). */
  conversationExternalId?: string | null;
  /** Campaign reference (`ref` / `campaign` in the payload): matched against Campaign.externalId. */
  ref?: string | null;
  locale?: string | null;
  receivedAt?: Date | null;
  /** Stored on the message (attachment URLs, the Page or account the delivery was for). */
  meta?: Record<string, unknown> | null;
}

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

/** The generic JSON an inbox webhook posts to `/api/integrations/messaging/inbound/<slug>`. */
export const InboundPayload = z
  .object({
    channel: z.preprocess(blankToUndefined, z.enum(CHANNELS).default("WHATSAPP")),
    from: zText(40).min(5, "from (phone) is required"),
    name: zOptionalText(120),
    body: zText(4000).min(1, "body is required"),
    externalId: zOptionalText(160),
    messageId: zOptionalText(160),
    conversationId: zOptionalText(160),
    threadId: zOptionalText(160),
    ref: zOptionalText(160),
    campaign: zOptionalText(160),
    locale: z.preprocess(blankToUndefined, z.enum(["ar", "en"]).optional()),
    receivedAt: zOptionalText(40),
  })
  .transform(
    (p): InboundMessage => ({
      channel: p.channel,
      from: p.from,
      name: p.name ?? null,
      body: p.body,
      externalId: p.externalId ?? p.messageId ?? null,
      conversationExternalId: p.conversationId ?? p.threadId ?? null,
      ref: p.ref ?? p.campaign ?? null,
      locale: p.locale ?? null,
      receivedAt: p.receivedAt && !Number.isNaN(Date.parse(p.receivedAt)) ? new Date(p.receivedAt) : null,
    }),
  );

/**
 * Messages inside a Meta webhook delivery (`entry[].changes[].value.messages[]`).
 * Non-text messages are kept as a short placeholder so the thread shows them.
 */
export function parseMetaPayload(payload: unknown): InboundMessage[] {
  const out: InboundMessage[] = [];
  const root = payload as { entry?: unknown } | null;
  const entries = Array.isArray(root?.entry) ? root!.entry : [];
  for (const entry of entries as { changes?: unknown }[]) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes as { field?: string; value?: Record<string, unknown> }[]) {
      const value = change?.value;
      if (!value || typeof value !== "object") continue;
      const contacts = Array.isArray(value.contacts) ? (value.contacts as { wa_id?: string; profile?: { name?: string } }[]) : [];
      const nameOf = new Map(contacts.map((c) => [c.wa_id ?? "", c.profile?.name ?? null]));
      const messages = Array.isArray(value.messages) ? (value.messages as Record<string, unknown>[]) : [];
      for (const m of messages) {
        const from = typeof m.from === "string" ? m.from : null;
        if (!from) continue;
        const type = typeof m.type === "string" ? m.type : "text";
        const text = (m.text as { body?: string } | undefined)?.body;
        const caption = (m[type] as { caption?: string } | undefined)?.caption;
        const body = type === "text" ? (text ?? "") : `[${type}]${caption ? ` ${caption}` : ""}`;
        if (!body.trim()) continue;
        const ts = typeof m.timestamp === "string" ? Number(m.timestamp) * 1000 : NaN;
        const referral = m.referral as { source_id?: string; source_url?: string } | undefined;
        out.push({
          channel: "WHATSAPP",
          from,
          name: nameOf.get(from) ?? null,
          body: body.slice(0, 4000),
          externalId: typeof m.id === "string" ? m.id : null,
          conversationExternalId: from,
          ref: referral?.source_id ?? null,
          locale: null,
          receivedAt: Number.isFinite(ts) ? new Date(ts) : null,
        });
      }
    }
  }
  return out;
}

// ── Messenger & Instagram ────────────────────────────────────────────────────

/** Attachment types in words, as the thread shows them: `[photo]`, `[voice note]`… */
const ATTACHMENT_WORDS: Record<string, string> = {
  image: "photo",
  video: "video",
  audio: "voice note",
  file: "file",
  location: "location",
  fallback: "link",
  template: "template",
  share: "shared post",
  story_mention: "story mention",
  ig_reel: "reel",
  reel: "reel",
};

export interface MetaDmAttachment {
  /** The word shown in the thread (`photo`). */
  kind: string;
  /** Meta's own type (`image`). */
  type: string;
  /** Meta's short-lived CDN URL, when given. */
  url: string | null;
}

function describeAttachment(raw: unknown): MetaDmAttachment | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as { type?: unknown; payload?: { url?: unknown; sticker_id?: unknown } };
  const type = typeof a.type === "string" && a.type ? a.type : "attachment";
  const kind = a.payload?.sticker_id ? "sticker" : (ATTACHMENT_WORDS[type] ?? type.replace(/_/g, " "));
  return { kind, type, url: typeof a.payload?.url === "string" ? a.payload.url : null };
}

/** Meta stamps these events in milliseconds, but a few payload shapes carry seconds. */
function metaTimestamp(value: unknown): Date | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n < 1e11 ? n * 1000 : n);
}

/**
 * One `messaging[]` event (or a `changes[].value` of field `messages`) of a
 * Messenger or Instagram delivery. Only a person's message comes back: echoes
 * of the Page's own messages, unsends, delivery and read receipts, postbacks
 * and reactions carry nothing for the desk.
 */
function parseMetaDmEvent(event: unknown, channel: MetaDmChannel, accountId: string | null): InboundMessage | null {
  if (!event || typeof event !== "object") return null;
  const e = event as { sender?: { id?: unknown }; timestamp?: unknown; message?: unknown };
  const sender = typeof e.sender?.id === "string" ? e.sender.id : "";
  const message = e.message && typeof e.message === "object" ? (e.message as Record<string, unknown>) : null;
  if (!sender || !message) return null;
  if (message.is_echo === true || message.is_deleted === true || sender === accountId) return null;
  const text = typeof message.text === "string" ? message.text.trim() : "";
  const attachments = Array.isArray(message.attachments) ? message.attachments.map(describeAttachment).filter((a): a is MetaDmAttachment => a !== null) : [];
  const words = attachments.map((a) => `[${a.kind}]`);
  if (message.is_unsupported === true && !text && !words.length) words.push("[unsupported message]");
  const body = [text, ...words].filter(Boolean).join(" ");
  if (!body) return null;
  return {
    channel,
    from: sender,
    name: null,
    body: body.slice(0, 4000),
    externalId: typeof message.mid === "string" && message.mid ? message.mid : null,
    conversationExternalId: sender,
    ref: null,
    locale: null,
    receivedAt: metaTimestamp(e.timestamp),
    meta: { platform: channel.toLowerCase(), accountId, ...(attachments.length ? { attachments } : {}) },
  };
}

/**
 * Messages inside a Messenger (`object: "page"`) or Instagram (`object:
 * "instagram"`) webhook delivery: `entry[].messaging[]`, or Instagram's
 * `entry[].changes[]` with field `messages`. The sender's page-scoped id is
 * the thread key (`from` and `conversationExternalId`); attachments become
 * their type in words with the URL kept in `meta`.
 */
export function parseMetaDmPayload(payload: unknown): InboundMessage[] {
  const root = payload as { object?: unknown; entry?: unknown } | null;
  const channel: MetaDmChannel | null = root?.object === "page" ? "MESSENGER" : root?.object === "instagram" ? "INSTAGRAM" : null;
  if (!channel) return [];
  const out: InboundMessage[] = [];
  const entries = Array.isArray(root?.entry) ? root.entry : [];
  for (const entry of entries as { id?: unknown; messaging?: unknown; changes?: unknown }[]) {
    const accountId = typeof entry?.id === "string" ? entry.id : null;
    const events: unknown[] = Array.isArray(entry?.messaging) ? [...entry.messaging] : [];
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes as { field?: unknown; value?: unknown }[]) {
      if (change?.field === "messages" && change.value && typeof change.value === "object") events.push(change.value);
    }
    for (const event of events) {
      const parsed = parseMetaDmEvent(event, channel, accountId);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

// ── Whose delivery it is ─────────────────────────────────────────────────────

/** The ids a clinic's Meta connection answers for (the same fields as its stored config). */
export interface MetaAccountIds {
  phoneNumberId?: string;
  pageId?: string;
  instagramAccountId?: string;
}

/** A part of a delivery that names another account: which kind of id, and the id (null when it named none). */
export interface IgnoredMetaPart {
  kind: "phone_number_id" | "page_id" | "instagram_account_id";
  id: string | null;
}

const metaId = (value: unknown): string | null => (typeof value === "string" && value ? value : typeof value === "number" ? String(value) : null);

/**
 * The parts of a Meta delivery addressed to this clinic. Every clinic on the
 * Meta app shares one app secret, so the signature says the delivery is
 * Meta's, not whose it is: that is the phone number id of each WhatsApp
 * change (`value.metadata.phone_number_id`), or the Page / Instagram account
 * id of each Messenger / Instagram entry (`entry[].id`). A part whose id is
 * not the clinic's own, or that names none, or for a kind the clinic has not
 * connected, is left out and reported in `ignored`.
 */
export function scopeMetaDelivery(payload: unknown, own: MetaAccountIds): { payload: unknown; ignored: IgnoredMetaPart[] } {
  const ignored: IgnoredMetaPart[] = [];
  if (!payload || typeof payload !== "object") return { payload, ignored };
  const root = payload as { object?: unknown; entry?: unknown };
  const entries: unknown[] = Array.isArray(root.entry) ? root.entry : [];

  if (root.object === "page" || root.object === "instagram") {
    const kind = root.object === "page" ? "page_id" : "instagram_account_id";
    const mine = root.object === "page" ? own.pageId : own.instagramAccountId;
    const kept = entries.filter((entry) => {
      const id = metaId((entry as { id?: unknown } | null)?.id);
      if (mine && id === mine) return true;
      ignored.push({ kind, id });
      return false;
    });
    return { payload: { ...root, entry: kept }, ignored };
  }

  const kept: unknown[] = [];
  for (const entry of entries) {
    const changes: unknown[] = Array.isArray((entry as { changes?: unknown } | null)?.changes) ? (entry as { changes: unknown[] }).changes : [];
    const mine = changes.filter((change) => {
      const value = (change as { value?: { metadata?: { phone_number_id?: unknown }; messages?: unknown; statuses?: unknown } } | null)?.value;
      const id = metaId(value?.metadata?.phone_number_id);
      if (own.phoneNumberId && id === own.phoneNumberId) return true;
      // Account-level notices (a template's review, a quality rating) name no number and carry nothing to store: not worth a warning.
      if (Array.isArray(value?.messages) || Array.isArray(value?.statuses)) ignored.push({ kind: "phone_number_id", id });
      return false;
    });
    if (mine.length) kept.push({ ...(entry as object), changes: mine });
  }
  return { payload: { ...root, entry: kept }, ignored };
}

export interface InboundResult {
  conversationId: string;
  messageId: string;
  leadId: string | null;
  patientId: string | null;
  createdConversation: boolean;
  createdLead: boolean;
  duplicate: boolean;
  objections: ObjectionTag[];
  /** The message answered a request to confirm a moved appointment (1 or 2), and changed it. */
  appointmentReply: { answer: "confirm" | "decline"; appointmentId: string } | null;
}

/** Store an inbound message for the tenant (see module doc). */
export async function handleInbound(tenantId: string, msg: InboundMessage): Promise<InboundResult> {
  // On Messenger and Instagram the sender is a page-scoped id, not a number: the
  // thread is keyed by it, and nobody is matched to a patient or lead by phone.
  const metaDm = isMetaDmChannel(msg.channel) ? msg.channel : null;
  const phone = metaDm ? null : normalisePhone(msg.from);
  const threadKey = msg.conversationExternalId ?? (metaDm ? msg.from : null);
  const address = phone ?? msg.from;
  /** Who the sender is called when no name is known: their number, or "Messenger contact 1234". */
  const anonymousName = metaDm ? metaDmContactName(metaDm, msg.from) : address;
  const arrived = new Date();
  // The provider's timestamp is kept, unless it claims to come from the future.
  const now = msg.receivedAt && msg.receivedAt.getTime() <= arrived.getTime() ? msg.receivedAt : arrived;

  const stored = await db.$transaction(async (tx) => {
    // One contact's messages are stored one at a time: a provider retry or a
    // burst from a new number must not race into a duplicate message or into
    // two threads for the same person.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inbound:${tenantId}:${msg.channel}:${address}`}))`;

    if (msg.externalId) {
      const existing = await tx.message.findFirst({
        where: { tenantId, externalId: msg.externalId, direction: "INBOUND" },
        select: { id: true, conversationId: true, conversation: { select: { leadId: true, patientId: true, objections: true } } },
      });
      if (existing) {
        const result: InboundResult = {
          conversationId: existing.conversationId,
          messageId: existing.id,
          leadId: existing.conversation.leadId,
          patientId: existing.conversation.patientId,
          createdConversation: false,
          createdLead: false,
          duplicate: true,
          objections: existing.conversation.objections,
          appointmentReply: null,
        };
        return { duplicate: true as const, result };
      }
    }

    // The thread: by the provider's thread id, else the latest thread of this number on the channel.
    let conversation = threadKey
      ? await tx.conversation.findFirst({ where: { tenantId, channel: msg.channel, externalId: threadKey }, orderBy: { updatedAt: "desc" } })
      : null;
    if (!conversation && phone) {
      conversation = await tx.conversation.findFirst({ where: { tenantId, channel: msg.channel, contactPhone: phone }, orderBy: { updatedAt: "desc" } });
    }

    // A number finds its patient or lead; a Messenger / Instagram id finds nobody until the desk links the thread.
    const [patient, lead] = await Promise.all([
      conversation?.patientId
        ? tx.patient.findFirst({ where: { id: conversation.patientId, tenantId }, select: { id: true, fullName: true, language: true } })
        : phone
          ? tx.patient.findFirst({ where: { tenantId, ...notDeleted, OR: [{ phone }, { whatsapp: phone }] }, select: { id: true, fullName: true, language: true } })
          : null,
      conversation?.leadId
        ? tx.lead.findFirst({ where: { id: conversation.leadId, tenantId }, select: { id: true, fullName: true } })
        : phone
          ? tx.lead.findFirst({ where: { tenantId, ...notDeleted, OR: [{ phone }, { whatsapp: phone }] }, orderBy: { createdAt: "desc" }, select: { id: true, fullName: true } })
          : null,
    ]);

    let createdConversation = false;
    if (!conversation) {
      conversation = await tx.conversation.create({
        data: {
          tenantId,
          channel: msg.channel,
          externalId: threadKey,
          patientId: patient?.id ?? null,
          leadId: lead?.id ?? null,
          contactName: msg.name ?? patient?.fullName ?? lead?.fullName ?? null,
          contactPhone: phone,
          locale: msg.locale ?? patient?.language ?? "ar",
          status: "WAITING_ON_CLINIC",
          createdAt: now,
        },
      });
      createdConversation = true;
    }

    const message = await tx.message.create({
      data: {
        tenantId,
        conversationId: conversation.id,
        direction: "INBOUND",
        body: msg.body,
        author: "PATIENT",
        delivery: "DELIVERED",
        externalId: msg.externalId ?? null,
        meta: msg.meta ? (msg.meta as Prisma.InputJsonValue) : undefined,
        deliveredAt: now,
        createdAt: now,
      },
      select: { id: true },
    });

    // Objection suggestions (the AI's job online; the keyword tagger offline). Confirmed tags are left alone.
    const suggested = tagObjections(msg.body) as ObjectionTag[];
    const objections = conversation.objectionsConfirmedAt ? conversation.objections : ([...new Set([...conversation.objections, ...suggested])] as ObjectionTag[]);

    // "1" or "2" to a request to confirm a moved appointment (appointments/confirmation.ts).
    const patientId = conversation.patientId ?? patient?.id ?? null;
    const reply = patientId ? await claimConfirmationReply(tx, tenantId, patientId, msg.body, now) : null;
    // "STOP" / "START" about the clinic's automatic messages (messaging/consent.ts).
    const consent = patientId && !reply ? await claimConsentReply(tx, tenantId, patientId, msg.body, now) : null;
    // A confirmation, or a STOP / START, answers itself: the thread keeps the turn it had.
    const settled = (reply?.applied === true && reply.answer === "confirm") || consent !== null;

    const updated = await tx.conversation.update({
      where: { id: conversation.id },
      data: {
        lastInboundAt: now,
        status: settled ? conversation.status : "WAITING_ON_CLINIC",
        closedAt: settled ? conversation.closedAt : null,
        objections,
        patientId: conversation.patientId ?? patient?.id ?? null,
        leadId: conversation.leadId ?? lead?.id ?? null,
        contactName: conversation.contactName ?? msg.name ?? null,
        contactPhone: conversation.contactPhone ?? phone,
        externalId: conversation.externalId ?? threadKey,
        updatedAt: now,
      },
    });
    return { duplicate: false as const, conversation: updated, messageId: message.id, patient, lead, createdConversation, objections, reply, consent };
  });

  if (stored.duplicate) return stored.result;
  const { conversation, messageId, patient, lead, createdConversation, objections, reply, consent } = stored;

  // Unknown contact: a lead opens itself so nobody falls through the cracks.
  let leadId = conversation.leadId;
  let createdLead = false;
  if (!leadId && !conversation.patientId) {
    const campaign = msg.ref ? await db.campaign.findFirst({ where: { tenantId, externalId: msg.ref }, select: { id: true, source: true } }) : null;
    // Attribution stays honest: a WhatsApp message counts as the ad only when it carries
    // the ad's referral; without one the desk sets the real source when they learn it.
    const source: LeadSourceKey = campaign?.source ?? (msg.channel === "WHATSAPP" ? (msg.ref ? "CLICK_TO_WHATSAPP_AD" : "OTHER") : channelToSource(msg.channel));
    const channelWord = msg.channel === "WHATSAPP" ? "WhatsApp" : metaDm ? META_DM_LABELS[metaDm] : msg.channel.toLowerCase().replace("_", " ");
    const created = await createLead(
      tenantId,
      {
        // A Messenger / Instagram sender has no number and, from the webhook, no name: a placeholder the desk renames.
        fullName: msg.name?.trim() || anonymousName,
        phone: phone ?? undefined,
        source,
        campaignId: campaign?.id,
        conversationId: conversation.id,
        notes: `Opened from an inbound ${channelWord} message${msg.channel === "WHATSAPP" && !msg.ref ? " (no ad referral)" : ""}.`,
      },
      {},
      { via: "webhook" },
    );
    leadId = created.id;
    createdLead = true;
  }

  // The answer to a confirmation request: audited and the patient thanked. A
  // confirmation needs nobody; a request for another time tells reception.
  const settled = (reply?.applied === true && reply.answer === "confirm") || Boolean(consent);
  let replyNotice: { title: string; body: string } | null = null;
  if (reply?.applied) {
    try {
      replyNotice = await finishConfirmationReply(tenantId, reply, { messageId, conversationId: conversation.id, timezone: await getTenantTimezone(tenantId) });
    } catch (err) {
      console.error("[messaging] could not finish a confirmation reply", err);
    }
  }

  if (consent) {
    try {
      await finishConsentReply(tenantId, consent, { messageId, conversationId: conversation.id, language: patient?.language ?? null });
    } catch (err) {
      console.error("[messaging] could not finish a consent reply", err);
    }
  }

  // Awaited so the desk is told before the webhook is answered; a failure is logged, never fatal.
  if (!settled) {
    const displayName = patient?.fullName ?? lead?.fullName ?? msg.name ?? anonymousName;
    try {
      await notify(tenantId, {
        kind: "MESSAGE_INBOUND",
        title: replyNotice?.title ?? `New message from ${displayName}`,
        body: replyNotice?.body ?? (msg.body.length > 140 ? `${msg.body.slice(0, 137)}…` : msg.body),
        href: `/dashboard/conversations?c=${conversation.id}`,
        entity: "Conversation",
        entityId: conversation.id,
        userIds: conversation.assignedToId ? [conversation.assignedToId] : [],
        roles: conversation.assignedToId ? [] : ["RECEPTIONIST"],
      });
    } catch (err) {
      console.error("[messaging] MESSAGE_INBOUND notification failed", err);
    }
  }

  try {
    await db.channelIntegration.updateMany({ where: { tenantId, channel: integrationChannelFor(msg.channel) }, data: { lastInboundAt: now } });
  } catch (err) {
    console.error("[messaging] could not stamp lastInboundAt", err);
  }

  if (createdConversation) {
    await audit({
      tenantId,
      action: "conversation.inbound.open",
      entity: "Conversation",
      entityId: conversation.id,
      after: { channel: msg.channel, contactPhone: phone, externalId: conversation.externalId, patientId: conversation.patientId, leadId },
    });
  }

  return {
    conversationId: conversation.id,
    messageId,
    leadId,
    patientId: conversation.patientId,
    createdConversation,
    createdLead,
    duplicate: false,
    objections,
    appointmentReply: reply?.applied ? { answer: reply.answer, appointmentId: reply.appointmentId } : null,
  };
}

// ── Delivery receipts ────────────────────────────────────────────────────────

export type ReceiptStatus = "SENT" | "DELIVERED" | "READ" | "FAILED";

/** A provider's word on one outbound message: WhatsApp's `statuses[]`, or the inbox webhook's `message.status`. */
export interface DeliveryReceipt {
  /** Our message id (the inbox webhook echoes the `messageId` it was sent). */
  messageId?: string | null;
  /** The provider's id for the message (WhatsApp's wamid). */
  externalId?: string | null;
  status: ReceiptStatus;
  at?: Date | null;
  reason?: string | null;
}

const RECEIPT_STATUS: Record<string, ReceiptStatus> = { sent: "SENT", delivered: "DELIVERED", read: "READ", failed: "FAILED" };

/** `statuses[]` inside a Meta webhook delivery (`entry[].changes[].value.statuses[]`). */
export function parseMetaStatuses(payload: unknown): DeliveryReceipt[] {
  const out: DeliveryReceipt[] = [];
  const root = payload as { entry?: unknown } | null;
  const entries = Array.isArray(root?.entry) ? root!.entry : [];
  for (const entry of entries as { changes?: unknown }[]) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes as { value?: Record<string, unknown> }[]) {
      const statuses = Array.isArray(change?.value?.statuses) ? (change.value.statuses as Record<string, unknown>[]) : [];
      for (const s of statuses) {
        const status = typeof s.status === "string" ? RECEIPT_STATUS[s.status] : undefined;
        if (!status || typeof s.id !== "string") continue;
        const ts = typeof s.timestamp === "string" ? Number(s.timestamp) * 1000 : NaN;
        const error = Array.isArray(s.errors) ? (s.errors[0] as { title?: string; message?: string; code?: number } | undefined) : undefined;
        out.push({
          externalId: s.id,
          status,
          at: Number.isFinite(ts) ? new Date(ts) : null,
          reason: error ? [error.code, error.title ?? error.message].filter(Boolean).join(" ").slice(0, 300) || null : null,
        });
      }
    }
  }
  return out;
}

/** `{ event: "message.status", messageId | externalId, status, reason?, at? }` from the clinic's inbox webhook. */
export const ReceiptPayload = z
  .object({
    event: z.literal("message.status"),
    messageId: zOptionalText(64),
    externalId: zOptionalText(160),
    status: z.enum(["sent", "delivered", "read", "failed"]),
    reason: zOptionalText(300),
    at: zOptionalText(40),
  })
  .refine((v) => Boolean(v.messageId || v.externalId), { message: "messageId or externalId is required", path: ["messageId"] })
  .transform(
    (v): DeliveryReceipt => ({
      messageId: v.messageId ?? null,
      externalId: v.externalId ?? null,
      status: RECEIPT_STATUS[v.status]!,
      reason: v.reason ?? null,
      at: v.at && !Number.isNaN(Date.parse(v.at)) ? new Date(v.at) : null,
    }),
  );

export function isReceiptPayload(json: unknown): boolean {
  return Boolean(json) && typeof json === "object" && !Array.isArray(json) && (json as { event?: unknown }).event === "message.status";
}

/** Receipts only move a message forward: a late "delivered" never undoes "read", "failed" never follows "delivered". */
const RECEIPT_RANK: Record<string, number> = { QUEUED: 0, LOGGED: 0, SENT: 1, FAILED: 1.5, DELIVERED: 2, READ: 3 };

export function receiptAdvances(current: string, next: ReceiptStatus): boolean {
  return (RECEIPT_RANK[next] ?? 0) > (RECEIPT_RANK[current] ?? 0);
}

/** Apply receipts to the tenant's outbound messages; returns how many changed. Unknown ids are ignored. */
export async function applyDeliveryReceipts(tenantId: string, receipts: readonly DeliveryReceipt[]): Promise<number> {
  let applied = 0;
  for (const receipt of receipts) {
    const id = receipt.messageId ?? null;
    const externalId = receipt.externalId ?? null;
    if (!id && !externalId) continue;
    const message = await db.message.findFirst({
      where: { tenantId, direction: "OUTBOUND", ...(id ? { id } : { externalId }) },
      select: { id: true, delivery: true, deliveredAt: true },
    });
    if (!message || !receiptAdvances(message.delivery, receipt.status)) continue;
    const at = receipt.at ?? new Date();
    await db.message.update({
      where: { id: message.id },
      data: {
        delivery: receipt.status,
        ...(receipt.status === "DELIVERED" || receipt.status === "READ" ? { deliveredAt: message.deliveredAt ?? at, failedReason: null } : {}),
        ...(receipt.status === "FAILED" ? { failedReason: receipt.reason ?? "The provider reported a failure" } : {}),
        ...(externalId && id ? { externalId } : {}),
      },
    });
    applied += 1;
  }
  return applied;
}
