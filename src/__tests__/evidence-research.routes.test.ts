/**
 * The literature search over the real route handlers and the test database,
 * with PubMed and OpenAlex stood in for: a clinician's clinical question
 * answered from the clinic's approved library and the published literature
 * (clinicians only, signed in, ten a minute each), the sources alone without an
 * AI provider, each with its kind of evidence; the patient's facts sent without
 * their name, phone, ID or e-mail, and those taken out of the question before
 * anything leaves; every question logged as an AI run for the owner's review.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db } from "@/lib/db";
import { GET as search, POST as research } from "@/app/api/evidence/research/route";
import { POST as createSource } from "@/app/api/evidence/sources/route";
import { PATCH as patchSource } from "@/app/api/evidence/sources/[id]/route";
import { EVIDENCE_LEVELS, NOTICE_NO_AI } from "@/modules/evidence/research";
import { requestedUrls, stubLiteratureFetch } from "@/modules/evidence/__tests__/research-fixtures";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, request, runAsSystem, sessionCookieFor } from "@/test/db";

runAsSystem();

const DAY = 86_400_000;
const json = async (res: Response) => ({ status: res.status, json: await res.json() });
const decoded = (url: string) => decodeURIComponent(url.replace(/\+/g, " "));
const IDENTIFIERS = ["Mervat", "mervat", "Adel", "Hassan", "1001234567", "29801011234567", "example.com"];

const ISO_PROTOCOL = `Demo text for the tests.

# Monitoring during treatment
A pregnancy test every month for women who could become pregnant. Repeat lipids and liver tests after one month, then every three months.

# Do not combine
Do not prescribe tetracyclines (doxycycline, minocycline) with isotretinoin: together they raise the risk of benign intracranial hypertension.`;

describe.skipIf(!dbTestsEnabled)("the literature search", () => {
  const created: string[] = [];
  let fetchMock: ReturnType<typeof stubLiteratureFetch>;
  let a: string;
  let owner: string;
  let aiLead: string;
  let doctor: string;
  let doctorId: string;
  let nurse: string;
  let reception: string;
  let doctorB: string;
  let hurried: string;
  let mervat: string;
  let protocolId: string;

  const ask = async (cookie: string | null, body: unknown, headers?: Record<string, string>) =>
    json(await research(request("/api/evidence/research", { ...(cookie ? { cookie } : {}), body, ...(headers ? { headers } : {}) })));
  const find = async (cookie: string | null, q: string | null) =>
    json(await search(request(`/api/evidence/research${q === null ? "" : `?q=${encodeURIComponent(q)}`}`, cookie ? { cookie } : {})));

  beforeAll(async () => {
    fetchMock = stubLiteratureFetch();
    const tenantA = await createTenant({ slug: `research-${Date.now().toString(36)}` });
    const tenantB = await createTenant({ slug: `research-b-${Date.now().toString(36)}` });
    a = tenantA.id;
    created.push(a, tenantB.id);
    const o = await createUser({ tenantId: a, role: "CLINIC_OWNER", fullName: "Dr. Owner" });
    const lead = await createUser({ tenantId: a, role: "CLINIC_OWNER", fullName: "AI Lead", isClinician: false });
    const d = await createUser({ tenantId: a, role: "DOCTOR", fullName: "Dr. Research" });
    const h = await createUser({ tenantId: a, role: "DOCTOR", fullName: "Dr. Hurried" });
    const n = await createUser({ tenantId: a, role: "NURSE" });
    const r = await createUser({ tenantId: a, role: "RECEPTIONIST" });
    const db2 = await createUser({ tenantId: tenantB.id, role: "DOCTOR" });
    doctorId = d.id;
    owner = await sessionCookieFor(o.id);
    aiLead = await sessionCookieFor(lead.id);
    doctor = await sessionCookieFor(d.id);
    hurried = await sessionCookieFor(h.id);
    nurse = await sessionCookieFor(n.id);
    reception = await sessionCookieFor(r.id);
    doctorB = await sessionCookieFor(db2.id);
    mervat = (
      await db.patient.create({
        data: {
          tenantId: a,
          fullName: "Mervat Adel Hassan",
          gender: "FEMALE",
          dateOfBirth: new Date(Date.now() - 24.5 * 365.25 * DAY),
          phone: "+201001234567",
          whatsapp: "+201001234567",
          nationalId: "29801011234567",
          email: "mervat.adel@example.com",
          medicalHistory: { create: { tenantId: a, allergies: ["Sulfa drugs"], chronicConditions: ["Acne vulgaris"] } },
          medications: { create: { tenantId: a, name: "Isotretinoin", dosage: "20 mg", frequency: "Once daily", active: true } },
        },
      })
    ).id;
    // The clinic's library: a protocol the owner approved, which the answer may quote.
    const added = await json(await createSource(request("/api/evidence/sources", { cookie: doctor, body: { title: "Isotretinoin: the clinic's protocol", kind: "PROTOCOL", publisher: "Test clinic", year: "2026", body: ISO_PROTOCOL } })));
    expect(added.status).toBe(201);
    protocolId = added.json.source.id;
    const approved = await patchSource(request(`/api/evidence/sources/${protocolId}`, { method: "PATCH", cookie: owner, body: { action: "approve" } }), { params: Promise.resolve({ id: protocolId }) });
    expect(approved.status).toBe(200);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await deleteTenants(created);
  });

  it("is for clinicians only, signed in: doctors and the owner with the clinician mark", async () => {
    const body = { question: "Can doxycycline be given with isotretinoin?" };
    expect((await ask(null, body)).status).toBe(401);
    expect((await find(null, "isotretinoin acne")).status).toBe(401);
    for (const cookie of [nurse, reception, aiLead]) {
      expect((await ask(cookie, body)).status).toBe(403);
      expect((await find(cookie, "isotretinoin acne")).status).toBe(403);
    }
    expect((await ask(owner, body)).status).toBe(200);
  });

  it("rejects a request from another origin", async () => {
    const res = await ask(doctor, { question: "Can doxycycline be given with isotretinoin?" }, { origin: "https://evil.example", host: "localhost:3000" });
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ error: "forbidden" });
  });

  it("validates the question: 2 to 600 characters", async () => {
    expect((await ask(owner, { question: "" })).status).toBe(422);
    const long = await ask(owner, { question: "x".repeat(601) });
    expect(long.status).toBe(422);
    expect(long.json.issues.fieldErrors.question).toBeDefined();
    expect((await ask(owner, {})).status).toBe(422);
    expect((await ask(owner, "not an object")).status).toBe(422);
    expect((await find(owner, null)).status).toBe(422);
    expect((await find(owner, "x")).status).toBe(422);
  });

  it("answers from the clinic's library and the literature: without an AI provider, the sources alone with a line saying why, each with its kind of evidence; the question logged", async () => {
    const res = await ask(doctor, { question: "Can doxycycline be given with isotretinoin?" });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ mode: "sources", notice: NOTICE_NO_AI, sentQuestion: "Can doxycycline be given with isotretinoin?", context: [] });
    expect(res.json.answer).toBeUndefined();
    const sources = res.json.sources as { n: number; from: string; level: string; title: string; url: string; sourceId?: string; snippet: string }[];
    expect(sources.map((s) => s.n)).toEqual(sources.map((_, i) => i + 1));
    // The clinic's own passage first, then PubMed's four and OpenAlex's two (the trial both have counted once).
    expect(sources[0]).toMatchObject({ n: 1, from: "library", title: "Isotretinoin: the clinic's protocol", sourceId: protocolId, level: "Other" });
    expect(sources[0]!.snippet).toContain("Do not combine");
    expect(sources.filter((s) => s.from === "pubmed")).toHaveLength(4);
    expect(sources.filter((s) => s.from === "openalex")).toHaveLength(2);
    expect(sources.map((s) => s.level)).toEqual(["Other", "Randomised trial", "Systematic review or meta-analysis", "Guideline", "Case report or series", "Review", "Cohort or case-control study"]);
    for (const s of sources) expect(EVIDENCE_LEVELS).toContain(s.level);
    expect(sources[1]).toMatchObject({ url: "https://pubmed.ncbi.nlm.nih.gov/31000001/", doi: "10.1016/j.jaad.2018.11.001", pmid: "31000001" });

    const run = await db.aiRun.findUniqueOrThrow({ where: { id: res.json.runId } });
    expect(run).toMatchObject({ tenantId: a, authorId: doctorId, kind: "research", provider: "clinicmind", model: "literature-search", status: "SUCCEEDED", generatedOutput: null });
    expect(run.retrievedContext).toMatchObject({ patientId: null, question: "Can doxycycline be given with isotretinoin?" });
    expect(run.citations).toHaveLength(sources.length);
  });

  it("sends the patient's facts without identifiers, takes them out of the question, and nothing identifying reaches PubMed, OpenAlex or the log", async () => {
    fetchMock.mockClear();
    const res = await ask(doctor, { patientId: mervat, question: "Can Mervat Adel Hassan (01001234567, mervat.adel@example.com) take doxycycline with her isotretinoin?" });
    expect(res.status).toBe(200);
    expect(res.json.sentQuestion).toBe("Can the patient ([number], [email]) take doxycycline with her isotretinoin?");
    expect(res.json.context).toEqual(expect.arrayContaining(["Woman, 24 years", "Allergies: Sulfa drugs", "Medications: Isotretinoin 20 mg Once daily", "Conditions: Acne vulgaris"]));
    expect(res.json.mode).toBe("sources");

    const urls = requestedUrls(fetchMock).map(decoded);
    expect(urls.length).toBeGreaterThanOrEqual(3);
    const run = await db.aiRun.findUniqueOrThrow({ where: { id: res.json.runId } });
    expect(run.retrievedContext).toMatchObject({ patientId: mervat });
    const everything = JSON.stringify([urls, run.rawPrompt, run.generatedOutput, run.retrievedContext, run.citations, res.json]);
    for (const identifier of IDENTIFIERS) expect(everything).not.toContain(identifier);
    expect(everything).toContain("Woman, 24 years");
  });

  it("a patient of another clinic is not found", async () => {
    expect((await ask(doctorB, { patientId: mervat, question: "Can she take doxycycline with isotretinoin?" })).status).toBe(404);
  });

  it("searches the literature alone with GET ?q=", async () => {
    const res = await find(doctor, "low-dose isotretinoin acne relapse");
    expect(res.status).toBe(200);
    const sources = res.json.sources as { n: number; from: string; level: string; url: string; title: string }[];
    expect(sources).toHaveLength(6);
    expect(sources.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(sources.map((s) => s.from)).toEqual(["pubmed", "pubmed", "pubmed", "pubmed", "openalex", "openalex"]);
    for (const s of sources) {
      expect(EVIDENCE_LEVELS).toContain(s.level);
      expect(s.url).toMatch(/^https:\/\//);
      expect(s.title.length).toBeGreaterThan(0);
    }
  });

  it("allows ten questions a minute per clinician, then asks them to wait", async () => {
    for (let i = 0; i < 10; i++) expect((await find(hurried, "isotretinoin acne relapse")).status).toBe(200);
    const limited = await search(request("/api/evidence/research?q=isotretinoin", { cookie: hurried }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect((await limited.json()).retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect((await ask(hurried, { question: "Can doxycycline be given with isotretinoin?" })).status).toBe(429);
    // Someone else's minute is their own.
    expect((await find(owner, "isotretinoin acne")).status).toBe(200);
  });
});
