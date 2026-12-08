/**
 * Stage 0, finding 6: a clinic that is not active serves no public link.
 *
 * A patient's quote, invoice and check-in open from a link with no sign-in:
 * the token is the only key. When the clinic is suspended (or archived, still
 * being provisioned, or deleted) each of those links answers exactly as a link
 * nobody ever issued does, for reading and for answering, so the link says
 * nothing about the clinic; nothing is written. The links work again when the
 * clinic is active again. Real route handlers and services, the test database.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantStatus } from "@prisma/client";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db, withoutScope } from "@/lib/db";
import { resetRateLimits } from "@/lib/auth/rate-limit";
import { zonedParts, zonedTimeToUtc } from "@/lib/time";
import { ensureDefaultTreatments } from "@/modules/treatments/service";
import { getPublicCheckIn } from "@/modules/concierge/checkins";
import { dispatchDueTasks } from "@/modules/concierge/dispatch";
import { enrolOnSignedProcedure } from "@/modules/concierge/service";
import { newCheckInToken } from "@/modules/concierge/tokens";
import { invoiceByToken } from "@/modules/finance/invoices";
import { quoteByToken } from "@/modules/quotes/service";
import { POST as createInvoice } from "@/app/api/invoices/route";
import { POST as issueInvoice } from "@/app/api/invoices/[id]/issue/route";
import { POST as sendInvoice } from "@/app/api/invoices/[id]/send/route";
import { POST as createQuote } from "@/app/api/quotes/route";
import { POST as giveQuote } from "@/app/api/quotes/[id]/give/route";
import { POST as sendQuote } from "@/app/api/quotes/[id]/send/route";
import { GET as checkInGet, POST as checkInPost } from "@/app/api/public/check-in/[token]/route";
import { GET as quoteGet, POST as quotePost } from "@/app/api/public/quotes/[token]/route";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, openShifts, request, runAsSystem, sessionCookieFor } from "@/test/db";

// Setup calls the services directly; the public calls below leave that scope, as a visitor has none.
runAsSystem();

const TZ = "Africa/Cairo";
const DAY = 86_400_000;
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });
const tokenParams = (token: string) => ({ params: Promise.resolve({ token }) });
/** An instant on the clinic clock, `days` from today. */
function cairoAt(days: number, hour: number, minute = 0): Date {
  const p = zonedParts(new Date(), TZ);
  return zonedTimeToUtc({ year: p.year, month: p.month, day: p.day + days, hour, minute }, TZ);
}

/** Everything a visitor can tell two answers apart by. */
interface Answer {
  status: number;
  body: string;
  cacheControl: string | null;
  contentType: string | null;
}

describe.skipIf(!dbTestsEnabled)("stage 0: a clinic that is not active serves no public link", () => {
  const created: string[] = [];
  let tenantId: string;
  let quoteId: string;
  let invoiceId: string;
  let taskId: string;
  let quoteToken: string;
  let invoiceToken: string;
  let checkInToken: string;

  async function answerOf(res: Response): Promise<Answer> {
    return { status: res.status, body: await res.text(), cacheControl: res.headers.get("cache-control"), contentType: res.headers.get("content-type") };
  }
  const readQuote = (token: string) => withoutScope(() => quoteGet(request(`/api/public/quotes/${token}`), tokenParams(token))).then(answerOf);
  const declineQuote = (token: string) =>
    withoutScope(() => quotePost(request(`/api/public/quotes/${token}`, { method: "POST", body: { action: "decline", reason: "Not now" } }), tokenParams(token))).then(answerOf);
  const readCheckIn = (token: string) => withoutScope(() => checkInGet(request(`/api/public/check-in/${token}`), tokenParams(token))).then(answerOf);
  const answerCheckIn = (token: string) =>
    withoutScope(() =>
      checkInPost(request(`/api/public/check-in/${token}`, { method: "POST", body: { answers: { pain: 2, swelling: false, bleeding: false, fever: false } } }), tokenParams(token)),
    ).then(answerOf);
  /** A link nobody issued: the right shape, no row behind it. */
  const unknown = () => newCheckInToken();

  async function setClinic(data: { status?: TenantStatus; deletedAt?: Date | null }) {
    await db.tenant.update({ where: { id: tenantId }, data });
    // Each test reads as a fresh visitor: the per-address limits are not what is tested here.
    resetRateLimits();
  }

  beforeAll(async () => {
    resetRateLimits();
    const tenant = await createTenant({ name: "Lotus Test Clinic" });
    created.push(tenant.id);
    tenantId = tenant.id;
    const branch = (await db.clinic.findFirstOrThrow({ where: { tenantId } })).id;
    await db.clinic.update({ where: { id: branch }, data: { timezone: TZ } });
    const doctor = await createUser({ tenantId, role: "DOCTOR", fullName: "Dr. Hala Mansour" });
    const desk = await createUser({ tenantId, role: "RECEPTIONIST", fullName: "Desk Tarek" });
    const cookie = await sessionCookieFor(desk.id);
    await openShifts(tenantId, [desk.id], branch);
    await ensureDefaultTreatments(tenantId);
    const treatment = Object.fromEntries((await db.treatment.findMany({ where: { tenantId } })).map((t) => [t.key, t.id]));
    const patient = await db.patient.create({ data: { tenantId, fullName: "Farida Samir", phone: "+201000000222", language: "en" } });
    const post = async (handler: (req: Request, p: { params: Promise<{ id: string }> }) => Promise<Response>, path: string, id: string) => {
      const res = await handler(request(path, { method: "POST", cookie }), idParams(id));
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(200);
      return json;
    };

    // A quote, given and sent.
    const priceItem = await db.priceItem.create({
      data: {
        tenantId,
        code: "LHR-S",
        name: "Laser hair removal, one session",
        category: "laser",
        unit: "SESSION",
        treatmentId: treatment["laser-hair-removal"]!,
        prices: { create: { tenantId, amount: 1_500, effectiveFrom: new Date(Date.now() - 400 * DAY) } },
      },
    });
    const drafted = await createQuote(
      request("/api/quotes", { method: "POST", cookie, body: { patientId: patient.id, doctorId: doctor.id, phases: [{ title: "Sessions", items: [{ priceItemId: priceItem.id, quantity: 6 }] }] } }),
    );
    const draftedJson = await drafted.json();
    expect(drafted.status, JSON.stringify(draftedJson)).toBe(201);
    quoteId = draftedJson.quote.id;
    await post(giveQuote, `/api/quotes/${quoteId}/give`, quoteId);
    quoteToken = ((await post(sendQuote, `/api/quotes/${quoteId}/send`, quoteId)).link as string).split("/q/")[1]!;

    // An invoice, issued and sent.
    await db.charge.create({ data: { tenantId, patientId: patient.id, amount: 2_500, description: "Consultation", chargedAt: new Date(Date.now() - DAY), clinicId: branch } });
    const invoiced = await createInvoice(request("/api/invoices", { method: "POST", cookie, body: { patientId: patient.id } }));
    const invoicedJson = await invoiced.json();
    expect(invoiced.status, JSON.stringify(invoicedJson)).toBe(201);
    invoiceId = invoicedJson.invoice.id;
    await post(issueInvoice, `/api/invoices/${invoiceId}/issue`, invoiceId);
    invoiceToken = ((await post(sendInvoice, `/api/invoices/${invoiceId}/send`, invoiceId)).link as string).split("/i/")[1]!;

    // A check-in, sent the day after a procedure signed two days ago.
    const procedure = await db.procedure.create({
      data: { tenantId, patientId: patient.id, treatmentId: treatment["hair-transplant"]!, performedAt: cairoAt(-2, 11), price: 50_000, status: "SIGNED", signedAt: cairoAt(-2, 11), doctorId: doctor.id },
    });
    const enrolment = (await enrolOnSignedProcedure(tenantId, procedure.id))!;
    await dispatchDueTasks(tenantId, cairoAt(-1, 11, 5));
    const [, day1] = await db.conciergeTask.findMany({ where: { enrolmentId: enrolment.enrolmentId }, orderBy: { stepIndex: "asc" } });
    taskId = day1!.id;
    const message = await db.message.findFirstOrThrow({ where: { meta: { path: ["conciergeTaskId"], equals: taskId } }, orderBy: { createdAt: "desc" } });
    checkInToken = /\/check-in\/([A-Za-z0-9_-]{20,})/.exec(message.body)![1]!;
  });

  afterAll(async () => {
    resetRateLimits();
    await deleteTenants(created);
  });

  it("while the clinic is active, the quote, the invoice and the check-in open from their links", async () => {
    expect((await readQuote(quoteToken)).status).toBe(200);
    expect((await withoutScope(() => quoteByToken(quoteToken)))?.id).toBe(quoteId);
    expect((await withoutScope(() => invoiceByToken(invoiceToken)))?.id).toBe(invoiceId);
    expect((await readCheckIn(checkInToken)).status).toBe(200);
    expect((await withoutScope(() => getPublicCheckIn(checkInToken)))?.clinicName).toBe("Lotus Test Clinic");
  });

  for (const status of ["SUSPENDED", "ARCHIVED", "PROVISIONING"] as const) {
    describe(`a clinic that is ${status.toLowerCase()}`, () => {
      beforeAll(() => setClinic({ status }));
      afterAll(() => setClinic({ status: "ACTIVE" }));

      it("its quote link reads exactly as a link nobody issued", async () => {
        const dead = await readQuote(quoteToken);
        expect(dead).toEqual(await readQuote(unknown()));
        expect(dead.status).toBe(404);
        expect(dead.body).not.toContain("Farida");
        // The page behind /q/[token] shows its "this link does not work" card for null.
        expect(await withoutScope(() => quoteByToken(quoteToken))).toBeNull();
      });

      it("its invoice link reads exactly as a link nobody issued", async () => {
        // The invoice has no public API: /i/[token] renders from this, and shows the same card for null.
        expect(await withoutScope(() => invoiceByToken(invoiceToken))).toBeNull();
        expect(await withoutScope(() => invoiceByToken(unknown()))).toBeNull();
      });

      it("its check-in link reads exactly as a link nobody issued", async () => {
        const dead = await readCheckIn(checkInToken);
        expect(dead).toEqual(await readCheckIn(unknown()));
        expect(dead.status).toBe(404);
        expect(dead.body).not.toContain("Lotus");
        expect(await withoutScope(() => getPublicCheckIn(checkInToken))).toBeNull();
      });
    });
  }

  describe("a suspended clinic takes no answer", () => {
    beforeAll(() => setClinic({ status: "SUSPENDED" }));
    afterAll(() => setClinic({ status: "ACTIVE" }));

    it("a quote is not declined or accepted through its link: the refusal is the unknown link's and the quote stays open", async () => {
      const dead = await declineQuote(quoteToken);
      expect(dead).toEqual(await declineQuote(unknown()));
      expect(dead.status).toBe(404);
      expect((await db.quote.findUniqueOrThrow({ where: { id: quoteId } })).status).toBe("SENT");
    });

    it("a check-in is not answered through its link: the refusal is the unknown link's and the check-in stays unanswered", async () => {
      const dead = await answerCheckIn(checkInToken);
      expect(dead).toEqual(await answerCheckIn(unknown()));
      expect(dead.status).toBe(404);
      expect((await db.conciergeTask.findUniqueOrThrow({ where: { id: taskId } })).status).toBe("SENT");
      expect(await db.checkIn.count({ where: { tenantId } })).toBe(0);
    });
  });

  describe("a deleted clinic", () => {
    beforeAll(() => setClinic({ deletedAt: new Date() }));
    afterAll(() => setClinic({ deletedAt: null }));

    it("its quote, invoice and check-in links read exactly as links nobody issued", async () => {
      expect(await readQuote(quoteToken)).toEqual(await readQuote(unknown()));
      expect(await withoutScope(() => invoiceByToken(invoiceToken))).toBeNull();
      expect(await readCheckIn(checkInToken)).toEqual(await readCheckIn(unknown()));
      expect(await declineQuote(quoteToken)).toEqual(await declineQuote(unknown()));
      expect(await answerCheckIn(checkInToken)).toEqual(await answerCheckIn(unknown()));
    });
  });

  it("the same links open again once the clinic is active again", async () => {
    await setClinic({ status: "ACTIVE", deletedAt: null });
    expect((await readQuote(quoteToken)).status).toBe(200);
    expect((await withoutScope(() => invoiceByToken(invoiceToken)))?.id).toBe(invoiceId);
    expect((await readCheckIn(checkInToken)).status).toBe(200);
  });
});
