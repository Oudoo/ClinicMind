/**
 * Stage 0, findings 2 and 3: a Meta number, Page or Instagram account belongs
 * to one clinic.
 *
 * Inbound: a delivery signed with the one global app secret is stored only
 * when the phone number id (WhatsApp), the Page id (Messenger) or the account
 * id (Instagram) it names is the one in that clinic's own configuration; the
 * rest is answered 200 (Meta must not retry) and stored nowhere.
 * Outbound: the access token is global too, so an id already configured at
 * one clinic is refused at every other (`channel_id_taken`, 409).
 * Real route handlers, the test database.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db, withoutScope } from "@/lib/db";
import { POST as inboundRoute } from "@/app/api/integrations/messaging/inbound/[tenantSlug]/route";
import { PATCH as updateRoute } from "@/app/api/messaging/integration/route";
import { configOf, signBody } from "@/modules/messaging/provider";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, sessionCookieFor } from "@/test/db";

const APP_SECRET = "meta-app-secret";
const PAGE_TOKEN = "EAAGtestPageToken-0123456789abcdef";
// Invented ids, unlike those of the other messaging tests.
const A = { phone: "440000000000001", page: "550000000000001", instagram: "660000000000001" };
const B = { phone: "440000000000002", page: "550000000000002", instagram: "660000000000002" };

const seconds = () => String(Math.floor(Date.now() / 1000) - 60);

function whatsappChange(phoneNumberId: string | null, value: Record<string, unknown>) {
  return {
    field: "messages",
    value: { messaging_product: "whatsapp", ...(phoneNumberId ? { metadata: { display_phone_number: "20100000000", phone_number_id: phoneNumberId } } : {}), ...value },
  };
}
const whatsappDelivery = (...changes: unknown[]) => ({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes }] });
const whatsappText = (from: string, id: string, body: string) => ({ messages: [{ from, id, timestamp: seconds(), type: "text", text: { body } }] });
const dmDelivery = (object: "page" | "instagram", accountId: string, senderId: string, mid: string, text: string) => ({
  object,
  entry: [{ id: accountId, time: Date.now(), messaging: [{ sender: { id: senderId }, recipient: { id: accountId }, timestamp: Date.now() - 60_000, message: { mid, text } }] }],
});

describe.skipIf(!dbTestsEnabled)("stage 0: a Meta number, Page or Instagram account belongs to one clinic", () => {
  const created: string[] = [];
  const env = { ...process.env };
  let a: { id: string; slug: string; name: string };
  let b: { id: string; slug: string; name: string };
  let ownerA: string;
  let ownerB: string;

  const patch = (cookie: string, body: unknown) => updateRoute(request("/api/messaging/integration", { method: "PATCH", cookie, body }));
  const configFor = async (tenantId: string) => configOf((await db.channelIntegration.findUnique({ where: { tenantId_channel: { tenantId, channel: "WHATSAPP" } } }))?.config);

  // Meta calls the webhook from outside any database scope, signed with the one app secret.
  function deliver(slug: string, payload: unknown) {
    const raw = JSON.stringify(payload);
    return withoutScope(() =>
      inboundRoute(
        new Request(`http://localhost:3000/api/integrations/messaging/inbound/${slug}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-hub-signature-256": signBody(APP_SECRET, raw) },
          body: raw,
        }),
        { params: Promise.resolve({ tenantSlug: slug }) },
      ),
    );
  }
  const stored = (tenantId: string) => Promise.all([db.message.count({ where: { tenantId } }), db.conversation.count({ where: { tenantId } }), db.lead.count({ where: { tenantId } })]);

  beforeAll(async () => {
    a = await createTenant({ name: "Clinic Alif" });
    b = await createTenant({ name: "Clinic Ba" });
    created.push(a.id, b.id);
    ownerA = await sessionCookieFor((await createUser({ tenantId: a.id, role: "CLINIC_OWNER" })).id);
    ownerB = await sessionCookieFor((await createUser({ tenantId: b.id, role: "CLINIC_OWNER" })).id);
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    // Each clinic connects its own number, Page and Instagram account on the shared Meta app.
    expect((await patch(ownerA, { provider: "whatsapp_cloud", phoneNumberId: A.phone, pageId: A.page, instagramAccountId: A.instagram, pageAccessToken: PAGE_TOKEN })).status).toBe(200);
    expect((await patch(ownerB, { provider: "whatsapp_cloud", phoneNumberId: B.phone })).status).toBe(200);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (env.WHATSAPP_APP_SECRET === undefined) delete process.env.WHATSAPP_APP_SECRET;
    else process.env.WHATSAPP_APP_SECRET = env.WHATSAPP_APP_SECRET;
    await deleteTenants(created);
  });

  describe("inbound", () => {
    it("a WhatsApp delivery for another clinic's number is answered 200, stored nowhere and logged as a warning", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const before = await stored(a.id);
      // Clinic B's number, posted to clinic A's address: what a shared app secret alone lets through.
      const res = await deliver(a.slug, whatsappDelivery(whatsappChange(B.phone, whatsappText("201055550001", "wamid.CROSS1", "For the other clinic"))));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ accepted: 0, results: [], receipts: 0 });
      expect(await stored(a.id)).toEqual(before);
      expect(await db.message.count({ where: { externalId: "wamid.CROSS1" } })).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = warn.mock.calls[0]!.map(String).join(" ");
      expect(logged).toContain("[messaging]");
      expect(logged).toContain(a.slug);
      // The warning names the clinic and the id, never what the person wrote.
      expect(logged).not.toContain("For the other clinic");
    });

    it("a WhatsApp delivery that names no phone number id is stored nowhere", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const before = await stored(a.id);
      const res = await deliver(a.slug, whatsappDelivery(whatsappChange(null, whatsappText("201055550002", "wamid.NOID1", "No number named"))));
      expect(res.status).toBe(200);
      expect((await res.json()).accepted).toBe(0);
      expect(await stored(a.id)).toEqual(before);
    });

    it("a WhatsApp delivery for the clinic's own number is stored, and only that part of a mixed delivery", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const res = await deliver(
        a.slug,
        whatsappDelivery(whatsappChange(A.phone, whatsappText("201055550003", "wamid.OWN1", "For this clinic")), whatsappChange(B.phone, whatsappText("201055550004", "wamid.CROSS2", "Not for this clinic"))),
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.accepted).toBe(1);
      const message = await db.message.findFirstOrThrow({ where: { externalId: "wamid.OWN1" } });
      expect(message).toMatchObject({ tenantId: a.id, body: "For this clinic" });
      expect(await db.message.count({ where: { externalId: "wamid.CROSS2" } })).toBe(0);
      expect(await db.conversation.count({ where: { tenantId: a.id, contactPhone: "+201055550004" } })).toBe(0);
    });

    it("a delivery receipt for another clinic's number changes no message", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const conversation = await db.conversation.create({ data: { tenantId: a.id, channel: "WHATSAPP", contactPhone: "+201055550005", status: "WAITING_ON_PATIENT" } });
      const out = await db.message.create({ data: { tenantId: a.id, conversationId: conversation.id, direction: "OUTBOUND", author: "HUMAN", body: "See you then", delivery: "SENT", externalId: "wamid.OUT-A" } });
      const status = { statuses: [{ id: "wamid.OUT-A", status: "read", timestamp: seconds() }] };

      const foreign = await deliver(a.slug, whatsappDelivery(whatsappChange(B.phone, status)));
      expect((await foreign.json()).receipts).toBe(0);
      expect((await db.message.findUniqueOrThrow({ where: { id: out.id } })).delivery).toBe("SENT");

      const own = await deliver(a.slug, whatsappDelivery(whatsappChange(A.phone, status)));
      expect((await own.json()).receipts).toBe(1);
      expect((await db.message.findUniqueOrThrow({ where: { id: out.id } })).delivery).toBe("READ");
    });

    it("a Messenger delivery is stored only for the clinic's own Page", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const before = await stored(a.id);
      const foreign = await deliver(a.slug, dmDelivery("page", B.page, "70000000001", "m_cross", "For another Page"));
      expect(foreign.status).toBe(200);
      expect((await foreign.json()).accepted).toBe(0);
      expect(await stored(a.id)).toEqual(before);
      expect(warn).toHaveBeenCalledTimes(1);

      const own = await deliver(a.slug, dmDelivery("page", A.page, "70000000001", "m_own", "For this Page"));
      expect((await own.json()).accepted).toBe(1);
      expect(await db.message.findFirstOrThrow({ where: { externalId: "m_own" } })).toMatchObject({ tenantId: a.id });
    });

    it("an Instagram delivery is stored only for the clinic's own account", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const before = await stored(a.id);
      const foreign = await deliver(a.slug, dmDelivery("instagram", B.instagram, "80000000001", "ig_cross", "For another account"));
      expect(foreign.status).toBe(200);
      expect((await foreign.json()).accepted).toBe(0);
      expect(await stored(a.id)).toEqual(before);

      const own = await deliver(a.slug, dmDelivery("instagram", A.instagram, "80000000001", "ig_own", "For this account"));
      expect((await own.json()).accepted).toBe(1);
      expect(await db.message.findFirstOrThrow({ where: { externalId: "ig_own" } })).toMatchObject({ tenantId: a.id });
    });

    it("a clinic that has configured no Page stores no Messenger delivery at all", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const before = await stored(b.id);
      const res = await deliver(b.slug, dmDelivery("page", A.page, "70000000002", "m_nopage", "Clinic B has no Page"));
      expect(res.status).toBe(200);
      expect((await res.json()).accepted).toBe(0);
      expect(await stored(b.id)).toEqual(before);
    });
  });

  describe("saving the connection", () => {
    for (const [field, label] of [
      ["phoneNumberId", "phone number id"],
      ["pageId", "Page id"],
      ["instagramAccountId", "Instagram account id"],
    ] as const) {
      it(`a ${label} configured at one clinic is refused at another with channel_id_taken, without naming the clinic`, async () => {
        const taken = field === "phoneNumberId" ? A.phone : field === "pageId" ? A.page : A.instagram;
        const before = await configFor(b.id);
        const res = await patch(ownerB, { provider: "whatsapp_cloud", phoneNumberId: B.phone, [field]: taken });
        expect(res.status).toBe(409);
        const text = await res.text();
        const body = JSON.parse(text) as { error: string; message: string; field: string };
        expect(body.error).toBe("channel_id_taken");
        expect(body.field).toBe(field);
        expect(body.message).toMatch(/already connected/i);
        for (const secret of [a.name, a.slug, a.id]) expect(text).not.toContain(secret);
        expect(await configFor(b.id)).toEqual(before);
      });
    }

    it("a clinic saves its own ids again, and an id it gives up can be taken by another", async () => {
      expect((await patch(ownerA, { provider: "whatsapp_cloud", phoneNumberId: A.phone, pageId: A.page, instagramAccountId: A.instagram })).status).toBe(200);
      expect((await patch(ownerB, { provider: "whatsapp_cloud", phoneNumberId: B.phone, pageId: A.page })).status).toBe(409);
      // Clinic A disconnects its Page: the id is free.
      expect((await patch(ownerA, { provider: "whatsapp_cloud", phoneNumberId: A.phone, pageId: null })).status).toBe(200);
      expect((await patch(ownerB, { provider: "whatsapp_cloud", phoneNumberId: B.phone, pageId: A.page })).status).toBe(200);
      expect((await configFor(b.id)).pageId).toBe(A.page);
      // And clinic A cannot take it back while B holds it.
      expect((await patch(ownerA, { provider: "whatsapp_cloud", phoneNumberId: A.phone, pageId: A.page })).status).toBe(409);
    });

    it("the refusal is written to neither clinic's audit log as a change", async () => {
      const count = () => db.auditLog.count({ where: { tenantId: { in: [a.id, b.id] }, action: "messaging.integration.update" } });
      const before = await count();
      expect((await patch(ownerB, { provider: "whatsapp_cloud", phoneNumberId: A.phone })).status).toBe(409);
      expect(await count()).toBe(before);
    });
  });
});
