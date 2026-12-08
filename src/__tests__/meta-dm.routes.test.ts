/**
 * Facebook Messenger and Instagram direct messages over the real route handlers
 * and the test database: Meta's `object: "page"` and `object: "instagram"`
 * deliveries to the WhatsApp Cloud webhook (threads on MESSENGER / INSTAGRAM
 * keyed by the sender's page-scoped id, linked to no patient, deduplicated by
 * mid, echoes and receipts ignored, attachments in words with the URL in meta),
 * the inbox filter and thread for those channels, the outbound Graph API calls
 * with fetch mocked (URL, body and token per channel, the 24-hour refusal) and
 * the integration settings (Page ID, Instagram account ID, the write-only Page
 * access token redacted in the status and the audit log).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db, withoutScope } from "@/lib/db";
import { POST as inboundRoute } from "@/app/api/integrations/messaging/inbound/[tenantSlug]/route";
import { GET as statusRoute, PATCH as updateRoute } from "@/app/api/messaging/integration/route";
import { POST as secretRoute } from "@/app/api/messaging/integration/secret/route";
import { GET as listRoute } from "@/app/api/conversations/route";
import { GET as threadRoute, PATCH as patchRoute } from "@/app/api/conversations/[id]/route";
import { POST as replyRoute } from "@/app/api/conversations/[id]/messages/route";
import { CHANNELS, CHANNEL_LABELS, channelToSource } from "@/modules/crm/shared";
import { integrationChannelFor, metaDmContactName, metaDmWindowClosed, metaDmWindowClosedReason } from "@/modules/messaging/channels";
import { parseMetaDmPayload } from "@/modules/messaging/inbound";
import { __setMessagingFetchForTests, configOf, signBody } from "@/modules/messaging/provider";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, sessionCookieFor } from "@/test/db";

const PAGE_ID = "123456789012345";
const IG_ID = "17841400000000001";
const PAGE_TOKEN = "EAAGtestPageToken-0123456789abcdef";
const PSID = "24680135790";
const IGSID = "1357924680";
const APP_SECRET = "meta-app-secret";

/** A Messenger delivery: `entry[].messaging[]` events for the Page. */
function messengerDelivery(...events: Record<string, unknown>[]) {
  return { object: "page", entry: [{ id: PAGE_ID, time: Date.now(), messaging: events }] };
}
/** An Instagram delivery in the `messaging[]` shape. */
function instagramDelivery(...events: Record<string, unknown>[]) {
  return { object: "instagram", entry: [{ id: IG_ID, time: Date.now(), messaging: events }] };
}
const fromPerson = (senderId: string, accountId: string, message: Record<string, unknown>, timestamp: number | string = Date.now() - 60_000) => ({
  sender: { id: senderId },
  recipient: { id: accountId },
  timestamp,
  message,
});

describe("Messenger & Instagram payloads (pure)", () => {
  it("reads Messenger messages, words attachments, keeps the URL in meta and drops echoes and receipts", () => {
    const parsed = parseMetaDmPayload(
      messengerDelivery(
        fromPerson(PSID, PAGE_ID, { mid: "m_1", text: "  Do you do laser?  " }, 1767225600000),
        fromPerson(PSID, PAGE_ID, { mid: "m_2", attachments: [{ type: "image", payload: { url: "https://cdn.example/photo.jpg" } }] }),
        fromPerson(PSID, PAGE_ID, { mid: "m_3", text: "Here", attachments: [{ type: "video", payload: { url: "https://cdn.example/v.mp4" } }, { type: "audio", payload: { url: "https://cdn.example/a.mp4" } }] }),
        fromPerson(PSID, PAGE_ID, { mid: "m_4", attachments: [{ type: "image", payload: { url: "https://cdn.example/s.png", sticker_id: 369239263222822 } }] }),
        fromPerson(PSID, PAGE_ID, { mid: "m_5", attachments: [{ type: "location", payload: { coordinates: { lat: 30.04, long: 31.23 } } }] }),
        fromPerson(PAGE_ID, PSID, { mid: "m_echo", is_echo: true, text: "Our reply" }),
        { sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: Date.now(), delivery: { mids: ["m_out"], watermark: Date.now() } },
        { sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: Date.now(), read: { watermark: Date.now() } },
        { sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: Date.now(), postback: { title: "Get started", payload: "START" } },
        fromPerson(PSID, PAGE_ID, { mid: "m_empty", text: "   " }),
      ),
    );
    expect(parsed.map((m) => [m.channel, m.from, m.externalId, m.body])).toEqual([
      ["MESSENGER", PSID, "m_1", "Do you do laser?"],
      ["MESSENGER", PSID, "m_2", "[photo]"],
      ["MESSENGER", PSID, "m_3", "Here [video] [voice note]"],
      ["MESSENGER", PSID, "m_4", "[sticker]"],
      ["MESSENGER", PSID, "m_5", "[location]"],
    ]);
    expect(parsed[0]).toMatchObject({ conversationExternalId: PSID, name: null, ref: null, meta: { platform: "messenger", accountId: PAGE_ID } });
    expect(parsed[0]!.receivedAt?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(parsed[1]!.meta).toEqual({ platform: "messenger", accountId: PAGE_ID, attachments: [{ kind: "photo", type: "image", url: "https://cdn.example/photo.jpg" }] });
    expect((parsed[4]!.meta as { attachments: { url: string | null }[] }).attachments[0]!.url).toBeNull();
  });

  it("reads Instagram messages in both shapes (messaging[] and changes[] of field messages), in seconds or milliseconds", () => {
    const seconds = Math.floor(Date.now() / 1000) - 30;
    const parsed = parseMetaDmPayload({
      object: "instagram",
      entry: [
        { id: IG_ID, time: Date.now(), messaging: [fromPerson(IGSID, IG_ID, { mid: "ig_1", text: "Is it painful?" }), fromPerson(IGSID, IG_ID, { mid: "ig_del", is_deleted: true }), fromPerson(IGSID, IG_ID, { mid: "ig_unsup", is_unsupported: true })] },
        {
          id: IG_ID,
          time: Date.now(),
          changes: [
            { field: "messages", value: fromPerson(IGSID, IG_ID, { mid: "ig_2", attachments: [{ type: "story_mention", payload: { url: "https://lookaside.example/story" } }] }, String(seconds)) },
            { field: "comments", value: { text: "not a message" } },
          ],
        },
      ],
    });
    expect(parsed.map((m) => [m.channel, m.from, m.externalId, m.body])).toEqual([
      ["INSTAGRAM", IGSID, "ig_1", "Is it painful?"],
      ["INSTAGRAM", IGSID, "ig_unsup", "[unsupported message]"],
      ["INSTAGRAM", IGSID, "ig_2", "[story mention]"],
    ]);
    expect(parsed[2]!.receivedAt?.getTime()).toBe(seconds * 1000);
    expect(parsed[2]!.meta).toMatchObject({ platform: "instagram", attachments: [{ kind: "story mention", type: "story_mention", url: "https://lookaside.example/story" }] });
    expect(parseMetaDmPayload({ object: "whatsapp_business_account", entry: [{ messaging: [fromPerson(PSID, PAGE_ID, { mid: "x", text: "hi" })] }] })).toEqual([]);
    expect(parseMetaDmPayload(null)).toEqual([]);
    expect(parseMetaDmPayload({ object: "page", entry: "nope" })).toEqual([]);
  });

  it("channel helpers: the CRM lists and labels both channels, they ride on the WhatsApp row, and the window is 24 hours", () => {
    expect(CHANNELS).toContain("MESSENGER");
    expect(CHANNELS).toContain("INSTAGRAM");
    expect(CHANNEL_LABELS.MESSENGER).toBe("Messenger");
    expect(CHANNEL_LABELS.INSTAGRAM).toBe("Instagram");
    expect(integrationChannelFor("MESSENGER")).toBe("WHATSAPP");
    expect(integrationChannelFor("INSTAGRAM")).toBe("WHATSAPP");
    expect(integrationChannelFor("SMS")).toBe("SMS");
    expect(channelToSource("INSTAGRAM")).toBe("INSTAGRAM_ORGANIC");
    expect(channelToSource("MESSENGER")).toBe("OTHER");
    expect(channelToSource("WEB_CHAT")).toBe("WEBSITE");
    expect(metaDmContactName("MESSENGER", PSID)).toBe("Messenger contact 5790");
    expect(metaDmContactName("INSTAGRAM", "")).toBe("Instagram contact");
    const now = new Date("2026-12-08T12:00:00Z");
    expect(metaDmWindowClosed(null, now)).toBe(true);
    expect(metaDmWindowClosed(new Date("2026-12-07T12:00:01Z"), now)).toBe(false);
    expect(metaDmWindowClosed("2026-12-07T11:59:59Z", now)).toBe(true);
    expect(metaDmWindowClosedReason("MESSENGER")).toBe("Messenger allows replies within 24 hours of the patient's last message");
    expect(metaDmWindowClosedReason("INSTAGRAM")).toBe("Instagram allows replies within 24 hours of the patient's last message");
  });

  it("configOf keeps the Meta fields and drops anything else", () => {
    expect(configOf({ phoneNumberId: "1", pageId: PAGE_ID, pageAccessTokenEncrypted: "v1.x", pageAccessTokenHint: "cdef", instagramAccountId: IG_ID, junk: 1, outboundUrl: "" })).toEqual({
      phoneNumberId: "1",
      pageId: PAGE_ID,
      pageAccessTokenEncrypted: "v1.x",
      pageAccessTokenHint: "cdef",
      instagramAccountId: IG_ID,
    });
  });
});

describe.skipIf(!dbTestsEnabled)("Messenger & Instagram in the inbox", () => {
  const created: string[] = [];
  const env = { ...process.env };
  let a: { id: string; slug: string };
  let ownerCookie: string;
  let receptionCookie: string;
  let assistantCookie: string;
  let reception: { id: string };
  let patientA: { id: string };
  let messengerConversationId: string;
  let instagramConversationId: string;

  const slugParams = (tenantSlug: string) => ({ params: Promise.resolve({ tenantSlug }) });
  const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

  // Meta calls the webhook from outside any database scope, with its app-secret signature.
  function deliver(payload: unknown, secret = APP_SECRET) {
    const raw = JSON.stringify(payload);
    return withoutScope(() =>
      inboundRoute(
        new Request(`http://localhost:3000/api/integrations/messaging/inbound/${a.slug}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-hub-signature-256": signBody(secret, raw) },
          body: raw,
        }),
        slugParams(a.slug),
      ),
    );
  }
  const patchIntegration = (body: unknown, cookie = ownerCookie) => updateRoute(request("/api/messaging/integration", { method: "PATCH", cookie, body }));
  const status = async (cookie = ownerCookie) => (await (await statusRoute(request("/api/messaging/integration", { cookie }))).json()).integration;
  const thread = async (id: string) => (await (await threadRoute(request(`/api/conversations/${id}`, { cookie: receptionCookie }), idParams(id))).json()).conversation;
  async function reply(conversationId: string, body: string) {
    const res = await replyRoute(request(`/api/conversations/${conversationId}/messages`, { method: "POST", cookie: receptionCookie, body: { body } }), idParams(conversationId));
    expect(res.status).toBe(201);
    return (await res.json()) as { message: { id: string; externalId: string | null }; delivery: string; failedReason: string | null };
  }
  const CLOUD = { provider: "whatsapp_cloud", phoneNumberId: "109876543210" };

  beforeAll(async () => {
    const tenantA = await createTenant({ slug: `meta-a-${Date.now().toString(36)}`, name: "Aura Meta Clinic" });
    created.push(tenantA.id);
    a = tenantA;
    const owner = await createUser({ tenantId: a.id, role: "CLINIC_OWNER", fullName: "Owner A" });
    reception = await createUser({ tenantId: a.id, role: "RECEPTIONIST", fullName: "Desk A" });
    const assistant = await createUser({ tenantId: a.id, role: "ASSISTANT", fullName: "Assistant A" });
    ownerCookie = await sessionCookieFor(owner.id);
    receptionCookie = await sessionCookieFor(reception.id);
    assistantCookie = await sessionCookieFor(assistant.id);
    patientA = await db.patient.create({ data: { tenantId: a.id, fullName: "Hala Mansour", phone: "+201011112222", whatsapp: "+201011112222", language: "ar" } });
    // A patient whose number happens to look like the Messenger sender's id: a PSID must never be read as a phone.
    await db.patient.create({ data: { tenantId: a.id, fullName: "Not The Sender", phone: `+${PSID}` } });
    // The owner generates the webhook secret, which creates the WHATSAPP connection row.
    expect((await secretRoute(request("/api/messaging/integration/secret", { method: "POST", cookie: ownerCookie }))).status).toBe(200);
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
  });

  afterEach(() => {
    __setMessagingFetchForTests(null);
  });

  afterAll(async () => {
    for (const key of ["WHATSAPP_APP_SECRET", "WHATSAPP_CLOUD_TOKEN"]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    await deleteTenants(created);
  });

  describe("integration settings", () => {
    it("saves the Page ID, Instagram account ID and the write-only Page access token; the token never leaves the server", async () => {
      const res = await patchIntegration({ ...CLOUD, pageId: PAGE_ID, pageAccessToken: PAGE_TOKEN, instagramAccountId: IG_ID });
      expect(res.status).toBe(200);
      const { integration } = await res.json();
      expect(integration).toMatchObject({ provider: "whatsapp_cloud", enabled: true, phoneNumberId: "109876543210", pageId: PAGE_ID, instagramAccountId: IG_ID, pageAccessTokenSet: true, pageAccessTokenHint: "…cdef" });
      expect(JSON.stringify(integration)).not.toContain(PAGE_TOKEN);

      const row = await db.channelIntegration.findUniqueOrThrow({ where: { tenantId_channel: { tenantId: a.id, channel: "WHATSAPP" } } });
      const config = row.config as Record<string, unknown>;
      expect(JSON.stringify(config)).not.toContain(PAGE_TOKEN);
      expect(String(config.pageAccessTokenEncrypted)).toMatch(/^v1\./);
      expect(config).toMatchObject({ pageId: PAGE_ID, instagramAccountId: IG_ID, pageAccessTokenHint: "cdef" });
      expect(config.pageAccessToken).toBeUndefined();

      // Staff who cannot manage the tenant see that a token is set, not its hint; nobody sees the token.
      const forAssistant = await status(assistantCookie);
      expect(forAssistant).toMatchObject({ pageId: PAGE_ID, instagramAccountId: IG_ID, pageAccessTokenSet: true, pageAccessTokenHint: null });
      expect(JSON.stringify(forAssistant)).not.toContain(PAGE_TOKEN);

      const audits = await db.auditLog.findMany({ where: { tenantId: a.id, action: "messaging.integration.update" } });
      expect(audits.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(audits.map((x) => [x.before, x.after]))).not.toContain(PAGE_TOKEN);
      expect(audits.at(-1)!.after).toMatchObject({ pageId: PAGE_ID, instagramAccountId: IG_ID, pageAccessTokenSet: true });
    });

    it("validates the ids and the token; blank keeps the token, null removes it, blank clears an id", async () => {
      const badPage = await patchIntegration({ ...CLOUD, pageId: "12ab" });
      expect(badPage.status).toBe(422);
      expect((await badPage.json()).issues.fieldErrors.pageId).toBeTruthy();
      expect((await patchIntegration({ ...CLOUD, instagramAccountId: "abc" })).status).toBe(422);
      const shortToken = await patchIntegration({ ...CLOUD, pageAccessToken: "short" });
      expect(shortToken.status).toBe(422);
      expect((await shortToken.json()).issues.fieldErrors.pageAccessToken).toBeTruthy();
      expect((await patchIntegration({ ...CLOUD, pageAccessToken: "has a space in it and is long enough" })).status).toBe(422);
      expect((await patchIntegration({ ...CLOUD, pageId: PAGE_ID }, receptionCookie)).status).toBe(403);

      // Blank token (the form's usual state) keeps what is stored; the ids stay when absent.
      expect((await (await patchIntegration({ ...CLOUD, pageAccessToken: "" })).json()).integration).toMatchObject({ pageId: PAGE_ID, instagramAccountId: IG_ID, pageAccessTokenSet: true });
      // null removes the token; a blank id clears the id.
      const removed = (await (await patchIntegration({ ...CLOUD, pageAccessToken: null, instagramAccountId: "" })).json()).integration;
      expect(removed).toMatchObject({ pageAccessTokenSet: false, pageAccessTokenHint: null, instagramAccountId: null, pageId: PAGE_ID });
      const config = (await db.channelIntegration.findUniqueOrThrow({ where: { tenantId_channel: { tenantId: a.id, channel: "WHATSAPP" } } })).config as Record<string, unknown>;
      expect(config.pageAccessTokenEncrypted).toBeUndefined();
      expect(config.pageAccessTokenHint).toBeUndefined();
      // Back to a full Meta connection for the rest of the file.
      expect((await (await patchIntegration({ ...CLOUD, pageAccessToken: PAGE_TOKEN, instagramAccountId: IG_ID })).json()).integration).toMatchObject({ pageAccessTokenSet: true, instagramAccountId: IG_ID });
    });
  });

  describe("inbound webhook", () => {
    it("a signed Messenger delivery opens a MESSENGER thread keyed by the PSID, linked to no patient, with a placeholder lead, and tells the desk", async () => {
      const res = await deliver(messengerDelivery(fromPerson(PSID, PAGE_ID, { mid: "m_MSG1", text: "Do you do laser hair removal? How much is it?" })));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.accepted).toBe(1);
      const [result] = body.results;
      expect(result.duplicate).toBe(false);
      messengerConversationId = result.conversationId;

      const conversation = await db.conversation.findUniqueOrThrow({ where: { id: messengerConversationId } });
      expect(conversation).toMatchObject({ tenantId: a.id, channel: "MESSENGER", externalId: PSID, contactPhone: null, patientId: null, leadId: result.leadId, status: "WAITING_ON_CLINIC", objections: ["PRICE"], contactName: "Messenger contact 5790" });
      expect(conversation.lastInboundAt).toBeTruthy();
      const message = await db.message.findUniqueOrThrow({ where: { id: result.messageId } });
      expect(message).toMatchObject({ tenantId: a.id, direction: "INBOUND", author: "PATIENT", delivery: "DELIVERED", externalId: "m_MSG1", body: "Do you do laser hair removal? How much is it?" });
      expect(message.meta).toEqual({ platform: "messenger", accountId: PAGE_ID });
      const lead = await db.lead.findUniqueOrThrow({ where: { id: result.leadId } });
      expect(lead).toMatchObject({ tenantId: a.id, fullName: "Messenger contact 5790", phone: null, source: "OTHER", stage: "NEW" });
      expect(lead.notes).toBe("Opened from an inbound Messenger message.");

      const inbound = await db.notification.findFirstOrThrow({ where: { tenantId: a.id, userId: reception.id, kind: "MESSAGE_INBOUND" } });
      expect(inbound).toMatchObject({ title: "New message from Messenger contact 5790", href: `/dashboard/conversations?c=${messengerConversationId}` });
      // The Meta connection (the WhatsApp row) is stamped; the audit names the thread's external id.
      expect((await db.channelIntegration.findUniqueOrThrow({ where: { tenantId_channel: { tenantId: a.id, channel: "WHATSAPP" } } })).lastInboundAt).toBeTruthy();
      const audit = await db.auditLog.findFirstOrThrow({ where: { tenantId: a.id, action: "conversation.inbound.open", entityId: messengerConversationId } });
      expect(audit.after).toMatchObject({ channel: "MESSENGER", contactPhone: null, externalId: PSID, patientId: null });
    });

    it("a repeated delivery of the same mid is ignored; the next message, an attachment, joins the thread as [photo] with its URL in meta", async () => {
      const again = await (await deliver(messengerDelivery(fromPerson(PSID, PAGE_ID, { mid: "m_MSG1", text: "Do you do laser hair removal? How much is it?" })))).json();
      expect(again.results[0]).toMatchObject({ conversationId: messengerConversationId, duplicate: true });
      expect(await db.message.count({ where: { tenantId: a.id, externalId: "m_MSG1" } })).toBe(1);

      const photo = await (await deliver(messengerDelivery(fromPerson(PSID, PAGE_ID, { mid: "m_MSG2", attachments: [{ type: "image", payload: { url: "https://scontent.example/photo.jpg" } }] })))).json();
      expect(photo.results[0]).toMatchObject({ conversationId: messengerConversationId, duplicate: false });
      const message = await db.message.findUniqueOrThrow({ where: { id: photo.results[0].messageId } });
      expect(message.body).toBe("[photo]");
      expect(message.meta).toEqual({ platform: "messenger", accountId: PAGE_ID, attachments: [{ kind: "photo", type: "image", url: "https://scontent.example/photo.jpg" }] });
      expect(await db.lead.count({ where: { tenantId: a.id, fullName: "Messenger contact 5790" } })).toBe(1);
      expect(await db.conversation.count({ where: { tenantId: a.id, channel: "MESSENGER" } })).toBe(1);
    });

    it("echoes of the Page's own messages, delivery and read receipts and postbacks are ignored", async () => {
      const before = await db.message.count({ where: { tenantId: a.id } });
      const res = await deliver(
        messengerDelivery(
          fromPerson(PAGE_ID, PSID, { mid: "m_ECHO", is_echo: true, app_id: 1, text: "We do, from 1500 EGP" }),
          { sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: Date.now(), delivery: { mids: ["m_ECHO"], watermark: Date.now() } },
          { sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: Date.now(), read: { watermark: Date.now() } },
          { sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: Date.now(), postback: { title: "Get started", payload: "START" } },
        ),
      );
      expect(res.status).toBe(200);
      expect((await res.json()).accepted).toBe(0);
      expect(await db.message.count({ where: { tenantId: a.id } })).toBe(before);
    });

    it("a signed Instagram delivery opens an INSTAGRAM thread keyed by the IGSID, in either payload shape; duplicates by mid are ignored", async () => {
      const res = await deliver(instagramDelivery(fromPerson(IGSID, IG_ID, { mid: "ig_MSG1", text: "Is the session painful?" })));
      expect(res.status).toBe(200);
      const [result] = (await res.json()).results;
      instagramConversationId = result.conversationId;
      const conversation = await db.conversation.findUniqueOrThrow({ where: { id: instagramConversationId } });
      expect(conversation).toMatchObject({ channel: "INSTAGRAM", externalId: IGSID, contactPhone: null, patientId: null, objections: ["PAIN"], contactName: "Instagram contact 4680" });
      expect(await db.lead.findUniqueOrThrow({ where: { id: result.leadId } })).toMatchObject({ fullName: "Instagram contact 4680", phone: null, source: "INSTAGRAM_ORGANIC" });

      const seconds = Math.floor(Date.now() / 1000) - 30;
      const changes = await deliver({
        object: "instagram",
        entry: [{ id: IG_ID, time: Date.now(), changes: [{ field: "messages", value: fromPerson(IGSID, IG_ID, { mid: "ig_MSG2", attachments: [{ type: "story_mention", payload: { url: "https://lookaside.example/story" } }] }, String(seconds)) }] }],
      });
      const mention = (await changes.json()).results[0];
      expect(mention).toMatchObject({ conversationId: instagramConversationId, duplicate: false });
      expect((await db.message.findUniqueOrThrow({ where: { id: mention.messageId } })).body).toBe("[story mention]");
      expect((await (await deliver(instagramDelivery(fromPerson(IGSID, IG_ID, { mid: "ig_MSG1", text: "Is the session painful?" })))).json()).results[0].duplicate).toBe(true);
      expect((await (await deliver(instagramDelivery(fromPerson(IGSID, IG_ID, { mid: "ig_GONE", is_deleted: true })))).json()).accepted).toBe(0);
      expect(await db.message.count({ where: { conversationId: instagramConversationId } })).toBe(2);
      expect(await db.conversation.count({ where: { tenantId: a.id, channel: "INSTAGRAM" } })).toBe(1);
    });

    it("Meta's signature is still required, and the whatsapp_cloud provider too", async () => {
      expect((await deliver(messengerDelivery(fromPerson(PSID, PAGE_ID, { mid: "m_BAD", text: "x" })), "wrong-secret")).status).toBe(401);
      const row = await db.channelIntegration.findUniqueOrThrow({ where: { tenantId_channel: { tenantId: a.id, channel: "WHATSAPP" } } });
      await db.channelIntegration.update({ where: { id: row.id }, data: { provider: "inbox_webhook" } });
      try {
        expect((await deliver(messengerDelivery(fromPerson(PSID, PAGE_ID, { mid: "m_BAD", text: "x" })))).status).toBe(401);
      } finally {
        await db.channelIntegration.update({ where: { id: row.id }, data: { provider: "whatsapp_cloud" } });
      }
      expect(await db.message.count({ where: { tenantId: a.id, externalId: "m_BAD" } })).toBe(0);
    });

    it("the inbox filters by the new channels and the thread shows the channel's delivery mode; reception links the patient by hand", async () => {
      const list = async (query: string) => (await (await listRoute(request(`/api/conversations${query}`, { cookie: receptionCookie }))).json()).conversations.map((c: { id: string }) => c.id);
      expect(await list("?channel=MESSENGER")).toEqual([messengerConversationId]);
      expect(await list("?channel=INSTAGRAM")).toEqual([instagramConversationId]);
      expect((await listRoute(request("/api/conversations?channel=TELEGRAM", { cookie: receptionCookie }))).status).toBe(422);

      const messenger = await thread(messengerConversationId);
      expect(messenger).toMatchObject({ channel: "MESSENGER", displayName: "Messenger contact 5790", contactPhone: null, patient: null, deliveryMode: "messenger" });
      expect((await thread(instagramConversationId)).deliveryMode).toBe("instagram");

      // The "link to patient" dialog's PATCH: the thread is the patient's from now on, and the next message keeps the link.
      const linked = await patchRoute(request(`/api/conversations/${messengerConversationId}`, { method: "PATCH", cookie: receptionCookie, body: { patientId: patientA.id, leadId: null } }), idParams(messengerConversationId));
      expect(linked.status).toBe(200);
      expect((await linked.json()).conversation).toMatchObject({ patient: { id: patientA.id, fullName: "Hala Mansour" }, lead: null, displayName: "Hala Mansour" });
      const next = (await (await deliver(messengerDelivery(fromPerson(PSID, PAGE_ID, { mid: "m_MSG3", text: "Thursday works" })))).json()).results[0];
      expect(next).toMatchObject({ conversationId: messengerConversationId, leadId: null, duplicate: false });
      expect(await db.conversation.findUniqueOrThrow({ where: { id: messengerConversationId } })).toMatchObject({ patientId: patientA.id, leadId: null, externalId: PSID });
      expect(await db.conversation.count({ where: { tenantId: a.id, channel: "MESSENGER" } })).toBe(1);
      expect((await thread(messengerConversationId)).displayName).toBe("Hala Mansour");
    });
  });

  describe("outbound through the Graph API", () => {
    let calls: { url: string; init: RequestInit }[];
    function answerWith(json: unknown, status = 200) {
      calls = [];
      __setMessagingFetchForTests(async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
      });
    }

    it("Messenger: posts to /<pageId>/messages with the Page access token, recipient id and RESPONSE tag, and stores Meta's message id", async () => {
      answerWith({ recipient_id: PSID, message_id: "m_SENT1" });
      const sent = await reply(messengerConversationId, "We do, from 1500 EGP a session.");
      expect(sent).toMatchObject({ delivery: "SENT", failedReason: null });
      expect(sent.message.externalId).toBe("m_SENT1");
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe(`https://graph.facebook.com/v21.0/${PAGE_ID}/messages`);
      expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${PAGE_TOKEN}`);
      expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ recipient: { id: PSID }, messaging_type: "RESPONSE", message: { text: "We do, from 1500 EGP a session." } });
      expect(calls[0]!.url).not.toContain(PAGE_TOKEN);
      const conversation = await db.conversation.findUniqueOrThrow({ where: { id: messengerConversationId } });
      expect(conversation.status).toBe("WAITING_ON_PATIENT");
      expect((await db.channelIntegration.findUniqueOrThrow({ where: { tenantId_channel: { tenantId: a.id, channel: "WHATSAPP" } } })).lastOutboundAt).toBeTruthy();
    });

    it("Instagram: posts to /<instagramAccountId>/messages with the same shape", async () => {
      answerWith({ recipient_id: IGSID, message_id: "ig_SENT1" });
      const sent = await reply(instagramConversationId, "Most patients feel a light sting only.");
      expect(sent).toMatchObject({ delivery: "SENT", failedReason: null });
      expect(sent.message.externalId).toBe("ig_SENT1");
      expect(calls[0]!.url).toBe(`https://graph.facebook.com/v21.0/${IG_ID}/messages`);
      expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${PAGE_TOKEN}`);
      expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ recipient: { id: IGSID }, messaging_type: "RESPONSE", message: { text: "Most patients feel a light sting only." } });
    });

    it("refuses a reply more than 24 hours after the patient's last message in plain words, without calling Meta; maps Meta's own window error too", async () => {
      await db.conversation.update({ where: { id: messengerConversationId }, data: { lastInboundAt: new Date(Date.now() - 25 * 3_600_000) } });
      __setMessagingFetchForTests(async () => {
        throw new Error("no network call expected");
      });
      const late = await reply(messengerConversationId, "Are you still interested?");
      expect(late).toMatchObject({ delivery: "FAILED", failedReason: "Messenger allows replies within 24 hours of the patient's last message" });
      expect((await db.message.findUniqueOrThrow({ where: { id: late.message.id } })).failedReason).toBe("Messenger allows replies within 24 hours of the patient's last message");

      await db.conversation.update({ where: { id: instagramConversationId }, data: { lastInboundAt: null } });
      expect(await reply(instagramConversationId, "Hello?")).toMatchObject({ delivery: "FAILED", failedReason: "Instagram allows replies within 24 hours of the patient's last message" });

      // Inside the window by our clock but refused by Meta: the same plain reason, not an HTTP code.
      await db.conversation.update({ where: { id: messengerConversationId }, data: { lastInboundAt: new Date(Date.now() - 23 * 3_600_000) } });
      answerWith({ error: { message: "(#10) This message is sent outside of allowed window.", type: "OAuthException", code: 10, error_subcode: 2018278 } }, 400);
      expect(await reply(messengerConversationId, "Still there?")).toMatchObject({ delivery: "FAILED", failedReason: "Messenger allows replies within 24 hours of the patient's last message" });
      answerWith({ error: { message: "Invalid OAuth access token.", type: "OAuthException", code: 190 } }, 401);
      expect(await reply(messengerConversationId, "Token?")).toMatchObject({ delivery: "FAILED", failedReason: "HTTP 401: Invalid OAuth access token." });
    });

    it("says what is missing: no Page access token, no Instagram account id; logged when the connection is off", async () => {
      await db.conversation.update({ where: { id: instagramConversationId }, data: { lastInboundAt: new Date() } });
      __setMessagingFetchForTests(async () => {
        throw new Error("no network call expected");
      });
      expect((await patchIntegration({ ...CLOUD, pageAccessToken: null })).status).toBe(200);
      expect(await reply(messengerConversationId, "No token")).toMatchObject({ delivery: "FAILED", failedReason: "Add the Page access token in Settings → Messaging" });
      expect((await patchIntegration({ ...CLOUD, pageAccessToken: PAGE_TOKEN, instagramAccountId: "" })).status).toBe(200);
      expect(await reply(instagramConversationId, "No account")).toMatchObject({ delivery: "FAILED", failedReason: "Add the Instagram account ID in Settings → Messaging" });
      expect((await patchIntegration({ ...CLOUD, instagramAccountId: IG_ID, enabled: false })).status).toBe(200);
      expect(await reply(instagramConversationId, "Logged only")).toMatchObject({ delivery: "LOGGED", failedReason: null });
      expect((await thread(instagramConversationId)).deliveryMode).toBe("logged");
    });
  });
});
