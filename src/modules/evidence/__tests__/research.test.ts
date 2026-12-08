import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiMessage, AiProvider, ChatResult } from "@/lib/ai/types";
import { TenantScopeError } from "@/lib/tenant-scope";
import { jsonResponse, OPENALEX_WORKS, PUBMED_EFETCH_XML, PUBMED_ESEARCH, RCT_DOI, requestedUrls, stubLiteratureFetch } from "./research-fixtures";
import {
  abstractFromInvertedIndex,
  answerClinicalQuestion,
  canResearchEvidence,
  EVIDENCE_LEVELS,
  evidenceLevel,
  literatureTerms,
  mergeSources,
  NOTICE_FAILED,
  NOTICE_NO_AI,
  NOTICE_NOT_ANSWERED,
  NOTICE_UNGROUNDED,
  numberSources,
  parseOpenAlexWorks,
  parsePubmedArticles,
  pubmedTerm,
  searchLiterature,
  SOURCE_TIMEOUT_MS,
  systemPrompt,
  validateAnswer,
  type LiteratureSource,
} from "../research";

/**
 * The literature search and the evidence-based answer, with PubMed, OpenAlex,
 * the database, the AI provider and the patient's record all stood in for:
 * the records parsed into sources with their kind of evidence, the lists
 * merged without duplicates, a failing source skipped, the answer shown only
 * when grounded in the sources it was given, and nothing identifying a
 * patient reaching any request.
 */

const state = vi.hoisted(() => ({
  provider: null as AiProvider | null,
  context: null as { lines: string[]; identity: { fullName: string; phone?: string; nationalId?: string; email?: string } } | null,
  passages: [] as unknown[],
  runs: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/db", () => ({
  db: {
    aiRun: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.runs.push(data);
        return { id: `run-${state.runs.length}` };
      }),
    },
    evidencePassage: { findMany: vi.fn(async () => state.passages) },
  },
  notDeleted: { deletedAt: null },
}));
vi.mock("@/lib/ai/provider", () => ({ chatProvider: vi.fn(() => state.provider) }));
vi.mock("../context", () => ({ evidenceContext: vi.fn(async () => state.context) }));

function fakeProvider(reply: string | Error, name = "fake"): AiProvider & { sent: AiMessage[][] } {
  const sent: AiMessage[][] = [];
  return {
    name,
    sent,
    isConfigured: () => true,
    supportsEmbeddings: () => false,
    supportsTranscription: () => false,
    chatModel: () => "fake-model",
    embeddingModel: () => null,
    transcriptionModel: () => null,
    async chat(messages): Promise<ChatResult> {
      sent.push(messages);
      if (reply instanceof Error) throw reply;
      return { provider: name, model: "fake-model", content: reply, latencyMs: 1, finishReason: "stop" };
    },
    embed: () => Promise.reject(new Error("no")),
    transcribe: () => Promise.reject(new Error("no")),
  };
}

const ISO_PASSAGE = {
  id: "iso-2",
  sourceId: "iso",
  heading: "Do not combine",
  content: "Do not prescribe tetracyclines (doxycycline, minocycline) with isotretinoin: together they raise the risk of benign intracranial hypertension. No vitamin A supplements during the course.",
  source: { title: "Isotretinoin: the clinic's protocol", kind: "PROTOCOL", publisher: "Test clinic", year: 2026, url: null },
};

const MERVAT = { fullName: "Mervat Adel Hassan", phone: "+201001234567", nationalId: "29801011234567", email: "mervat.adel@example.com" };
const IDENTIFIERS = ["Mervat", "mervat", "Adel", "Hassan", "1001234567", "29801011234567", "example.com"];

const actor = { tenantId: "t1", userId: "u1" };
const decoded = (url: string) => decodeURIComponent(url.replace(/\+/g, " "));
const lit = (over: Partial<LiteratureSource>): LiteratureSource => ({ title: "A study", journal: null, year: null, level: "Other", url: "https://example.org/a", from: "pubmed", abstract: "", snippet: "", ...over });

describe("the kind of evidence", () => {
  it("reads PubMed's publication types in order of precedence: a systematic review that is also a review is a systematic review", () => {
    expect(evidenceLevel(["Journal Article", "Review", "Systematic Review"])).toBe("Systematic review or meta-analysis");
    expect(evidenceLevel(["Practice Guideline", "Review"])).toBe("Guideline");
    expect(evidenceLevel(["Randomized Controlled Trial", "Journal Article"])).toBe("Randomised trial");
    expect(evidenceLevel(["Observational Study"])).toBe("Cohort or case-control study");
    expect(evidenceLevel(["Case Reports"])).toBe("Case report or series");
    expect(evidenceLevel(["Review"])).toBe("Review");
  });

  it("falls back to the title when the types say nothing, and says Other when nothing does", () => {
    expect(evidenceLevel(["Journal Article"], "A prospective cohort of 2 000 women on isotretinoin")).toBe("Cohort or case-control study");
    expect(evidenceLevel(["Journal Article"], "Acne: a randomised comparison of two doses")).toBe("Randomised trial");
    expect(evidenceLevel([], "Isotretinoin and depression: an update")).toBe("Review");
    expect(evidenceLevel(["Journal Article"], "Serum lipids on isotretinoin")).toBe("Other");
    expect(EVIDENCE_LEVELS).toHaveLength(7);
  });
});

describe("PubMed records", () => {
  it("parses an efetch answer into sources: title, journal, year, abstract, PMID, DOI and the kind of evidence", () => {
    const sources = parsePubmedArticles(PUBMED_EFETCH_XML);
    expect(sources.map((s) => s.level)).toEqual(["Randomised trial", "Systematic review or meta-analysis", "Guideline", "Case report or series"]);
    const [rct, review, guideline, caseReport] = sources;
    expect(rct).toMatchObject({
      title: "Low-dose versus conventional-dose isotretinoin for moderate acne: a randomized controlled trial",
      journal: "Journal of the American Academy of Dermatology",
      year: 2019,
      pmid: "31000001",
      doi: RCT_DOI,
      url: "https://pubmed.ncbi.nlm.nih.gov/31000001/",
      from: "pubmed",
    });
    expect(rct!.abstract).toMatch(/^Background: Isotretinoin is the most effective treatment/);
    expect(rct!.abstract).toContain("Results: Clearance was similar");
    expect(rct!.snippet).toMatch(/^Background: Isotretinoin is the most effective treatment for severe acne, but relapse after low doses is debated\./);
    expect(rct!.snippet.length).toBeLessThanOrEqual(280);
    // Entities decoded, inline tags dropped, the year read from a MedlineDate, the DOI from the ArticleIdList.
    expect(review).toMatchObject({ title: "Oral isotretinoin & Cutibacterium acnes resistance: a systematic review and meta-analysis", journal: "British Journal of Dermatology", year: 2020, doi: "10.1111/bjd.19001" });
    expect(guideline).toMatchObject({ title: "European evidence-based (S3) guideline for the treatment of acne", year: 2024, abstract: "", snippet: "" });
    expect(guideline!.doi).toBeUndefined();
    expect(caseReport).toMatchObject({ journal: "JAAD Case Reports", year: 2017, pmid: "31000004" });
  });

  it("numbers the sources for a list", () => {
    const numbered = numberSources(parsePubmedArticles(PUBMED_EFETCH_XML));
    expect(numbered.map((s) => s.n)).toEqual([1, 2, 3, 4]);
    expect(numbered[0]).toMatchObject({ from: "pubmed", level: "Randomised trial", pmid: "31000001" });
    expect(parsePubmedArticles("<PubmedArticleSet></PubmedArticleSet>")).toEqual([]);
  });
});

describe("OpenAlex works", () => {
  it("parses a /works answer: the abstract from the inverted index, the DOI as a link, the kind of evidence from the title", () => {
    const works = parseOpenAlexWorks(OPENALEX_WORKS);
    expect(works).toHaveLength(3);
    expect(works[0]).toMatchObject({ doi: RCT_DOI, url: `https://doi.org/${RCT_DOI}`, level: "Randomised trial", year: 2019, journal: "Journal of the American Academy of Dermatology", citedBy: 40, from: "openalex", abstract: "" });
    expect(works[1]).toMatchObject({ title: "Isotretinoin and depression: an update", level: "Review", abstract: "Isotretinoin has been linked to depression. Recent cohorts point to no excess risk." });
    expect(works[1]!.snippet).toBe("Isotretinoin has been linked to depression. Recent cohorts point to no excess risk.");
    expect(works[2]).toMatchObject({ level: "Cohort or case-control study", url: "https://example.org/works/w2003", journal: "JAMA Dermatology", year: 2022 });
    expect(works[2]!.doi).toBeUndefined();
  });

  it("puts an inverted index back into words and ignores what is not one", () => {
    expect(abstractFromInvertedIndex({ world: [1], Hello: [0] })).toBe("Hello world");
    expect(abstractFromInvertedIndex(null)).toBe("");
    expect(parseOpenAlexWorks({ results: "nope" })).toEqual([]);
    expect(parseOpenAlexWorks(null)).toEqual([]);
  });
});

describe("merging the lists", () => {
  it("counts a source once by DOI, PMID or title, however it is spelt, and stops at the limit", () => {
    const merged = mergeSources(
      [
        [lit({ title: "Same study.", doi: "https://doi.org/10.1/ABC" }), lit({ title: "Other", pmid: "1" })],
        [lit({ title: "Same Study", doi: "10.1/abc", from: "openalex" }), lit({ title: "OTHER", from: "openalex" }), lit({ title: "Third", from: "openalex" }), lit({ title: "Fourth", from: "openalex" })],
      ],
      3,
    );
    expect(merged.map((s) => s.title)).toEqual(["Same study.", "Other", "Third"]);
  });
});

describe("the literature search", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("searches for the drugs and conditions named, in English, then the question's other words; nothing for a question naming nothing it knows", () => {
    expect(literatureTerms("Can the patient ([number], [email]) take isotretinoin for her acne?")).toEqual(["isotretinoin", "acne"]);
    expect(literatureTerms("Roaccutane 20 mg daily and relapse")).toEqual(["isotretinoin", "relapse"]);
    expect(literatureTerms("ينفع روكيوتان مع دوكسيسيكلين؟")).toEqual(expect.arrayContaining(["isotretinoin", "doxycycline"]));
    expect(literatureTerms("ينفع روكيوتان مع دوكسيسيكلين؟")).toHaveLength(2);
    expect(literatureTerms("هل هذا جيد؟")).toEqual([]);
    expect(pubmedTerm(["acne vulgaris", "isotretinoin"])).toBe('"acne vulgaris" AND isotretinoin');
  });

  it("asks PubMed (esearch, then efetch for the abstracts) and OpenAlex, and merges the two without duplicates", async () => {
    const fetchMock = stubLiteratureFetch();
    const sources = await searchLiterature("Does low-dose isotretinoin lead to more acne relapse?", { limit: 10 });

    const urls = requestedUrls(fetchMock);
    expect(urls).toHaveLength(3);
    const esearch = new URL(urls.find((u) => u.includes("/esearch.fcgi"))!);
    expect(esearch.origin + esearch.pathname).toBe("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi");
    expect(Object.fromEntries(esearch.searchParams)).toMatchObject({ db: "pubmed", retmax: "8", sort: "relevance", retmode: "json", tool: "clinicmind", email: "" });
    expect(esearch.searchParams.get("term")).toMatch(/^isotretinoin AND acne/);
    const efetch = new URL(urls.find((u) => u.includes("/efetch.fcgi"))!);
    expect(Object.fromEntries(efetch.searchParams)).toMatchObject({ db: "pubmed", id: "31000001,31000002,31000003,31000004", retmode: "xml", rettype: "abstract", tool: "clinicmind", email: "" });
    const openalex = new URL(urls.find((u) => u.includes("api.openalex.org"))!);
    expect(openalex.origin + openalex.pathname).toBe("https://api.openalex.org/works");
    expect(Object.fromEntries(openalex.searchParams)).toMatchObject({ filter: "type:article", "per-page": "10" });
    expect(openalex.searchParams.get("search")).toContain("isotretinoin");
    expect(openalex.searchParams.has("mailto")).toBe(false);
    for (const [, init] of fetchMock.mock.calls) expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    expect(SOURCE_TIMEOUT_MS).toBe(8_000);

    // PubMed's four, then OpenAlex's two: the trial OpenAlex also has (same DOI) is counted once.
    expect(sources.map((s) => s.from)).toEqual(["pubmed", "pubmed", "pubmed", "pubmed", "openalex", "openalex"]);
    expect(sources.filter((s) => s.doi === RCT_DOI)).toHaveLength(1);
    expect(sources.map((s) => s.level)).toEqual(["Randomised trial", "Systematic review or meta-analysis", "Guideline", "Case report or series", "Review", "Cohort or case-control study"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("asks PubMed again with what the question names first when a long question finds nothing", async () => {
    let calls = 0;
    const fetchMock = stubLiteratureFetch({ esearch: () => jsonResponse(++calls === 1 ? { esearchresult: { idlist: [] } } : PUBMED_ESEARCH) });
    const sources = await searchLiterature("Does low-dose isotretinoin lead to more acne relapse?");
    const terms = requestedUrls(fetchMock)
      .filter((u) => u.includes("/esearch.fcgi"))
      .map((u) => new URL(u).searchParams.get("term")!);
    expect(terms).toHaveLength(2);
    expect(terms[0]!.split(" AND ").length).toBeGreaterThan(3);
    expect(terms[1]!.split(" AND ")).toHaveLength(3);
    expect(terms[1]).toMatch(/^isotretinoin AND acne AND /);
    expect(sources.filter((s) => s.from === "pubmed")).toHaveLength(4);
  });

  it("skips a source that fails or answers an error; never fatal, and said in the log without the question", async () => {
    stubLiteratureFetch({ openalex: () => jsonResponse({ error: "down" }, 503) });
    const withoutOpenAlex = await searchLiterature("isotretinoin acne relapse");
    expect(withoutOpenAlex.map((s) => s.from)).toEqual(["pubmed", "pubmed", "pubmed", "pubmed"]);
    expect(warn).toHaveBeenCalledWith("[research] openalex skipped: responded 503");
    vi.unstubAllGlobals();

    stubLiteratureFetch({
      esearch: () => {
        throw new TypeError("fetch failed");
      },
    });
    const withoutPubmed = await searchLiterature("isotretinoin acne relapse");
    expect(withoutPubmed.map((s) => s.from)).toEqual(["openalex", "openalex", "openalex"]);
    expect(warn).toHaveBeenCalledWith("[research] pubmed skipped: fetch failed");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("isotretinoin");
    vi.unstubAllGlobals();

    stubLiteratureFetch({
      efetch: () => {
        throw new TypeError("fetch failed");
      },
      openalex: () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
    });
    expect(await searchLiterature("isotretinoin acne relapse")).toEqual([]);
    expect(warn).toHaveBeenCalledWith(`[research] openalex skipped: timed out after ${SOURCE_TIMEOUT_MS}ms`);
  });

  it("asks nothing for a question that names nothing it can search for", async () => {
    const fetchMock = stubLiteratureFetch();
    expect(await searchLiterature("هل هذا جيد؟")).toEqual([]);
    expect(await searchLiterature("   ")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never sends the patient's name, phone, ID or e-mail: they come out of the question before any request", async () => {
    const fetchMock = stubLiteratureFetch();
    await searchLiterature("Can Mervat Adel Hassan (01001234567, ID 29801011234567, mervat.adel@example.com) take isotretinoin for her acne?", { identity: MERVAT });
    const urls = requestedUrls(fetchMock).map(decoded);
    expect(urls).toHaveLength(3);
    for (const url of urls) for (const identifier of [...IDENTIFIERS, "[number]", "[email]"]) expect(url).not.toContain(identifier);
    expect(new URL(urls.find((u) => u.includes("/esearch.fcgi"))!).searchParams.get("term")).toBe("isotretinoin AND acne");
    expect(new URL(urls.find((u) => u.includes("api.openalex.org"))!).searchParams.get("search")).toBe("isotretinoin acne");

    // Without the patient's identity, a phone number and an e-mail address still never leave.
    fetchMock.mockClear();
    await searchLiterature("Patient 01001234567 (mervat.adel@example.com) on isotretinoin: acne relapse?");
    for (const url of requestedUrls(fetchMock).map(decoded)) {
      expect(url).not.toContain("01001234567");
      expect(url).not.toContain("example.com");
    }
  });
});

describe("the answer's grounding", () => {
  it("rejects an answer citing a source it was not given: [9] when there are three", () => {
    expect(validateAnswer("Low dose works as well [1]. Relapse is higher [9].", 3)).toEqual({ ok: false, reason: "ungrounded" });
    expect(validateAnswer("Nothing is cited here.", 3)).toEqual({ ok: false, reason: "ungrounded" });
    expect(validateAnswer("Zero is not a source [0].", 3)).toEqual({ ok: false, reason: "ungrounded" });
  });

  it("accepts an answer citing only its sources, one number per marker", () => {
    expect(validateAnswer("Works [1, 3]. Also [2-3].", 3)).toEqual({ ok: true, answer: "Works [1][3]. Also [2][3].", cited: [1, 2, 3] });
    expect(validateAnswer("```markdown\nSummary [1]\n```", 2)).toEqual({ ok: true, answer: "Summary [1]", cited: [1] });
  });

  it("tells an empty answer from one that says the sources do not answer", () => {
    expect(validateAnswer("", 3)).toEqual({ ok: false, reason: "empty" });
    expect(validateAnswer("```\n```", 3)).toEqual({ ok: false, reason: "empty" });
    expect(validateAnswer("NO_SOURCE_ANSWERS", 3)).toEqual({ ok: false, reason: "not_answered" });
  });
});

describe("the system prompt", () => {
  it("numbers the sources with their origin and kind of evidence, gives the patient's facts without identifiers, and says when an abstract is missing", () => {
    const sources = parsePubmedArticles(PUBMED_EFETCH_XML).map((s) => ({ ...s, text: s.abstract }));
    const prompt = systemPrompt(sources, ["Woman, 24 years", "Conditions: Acne vulgaris"]);
    expect(prompt).toContain("ONLY the numbered sources");
    expect(prompt).toContain("NO_SOURCE_ANSWERS");
    expect(prompt).toContain("Patient (no name or identifier is given): Woman, 24 years; Conditions: Acne vulgaris.");
    expect(prompt).toContain(`[1] (PubMed · Randomised trial) Low-dose versus conventional-dose isotretinoin for moderate acne: a randomized controlled trial — Journal of the American Academy of Dermatology, 2019. PMID 31000001; DOI ${RCT_DOI}`);
    expect(prompt).toContain("[3] (PubMed · Guideline) European evidence-based (S3) guideline for the treatment of acne — Journal of the European Academy of Dermatology and Venereology, 2024. PMID 31000003\n(No abstract is available: the title only.)");
    expect(systemPrompt(sources, [])).toContain("No patient is attached to the question.");
  });
});

describe("answering a clinical question", () => {
  let fetchMock: ReturnType<typeof stubLiteratureFetch>;

  beforeEach(() => {
    state.runs = [];
    state.passages = [ISO_PASSAGE];
    state.context = null;
    state.provider = fakeProvider("", "echo");
    fetchMock = stubLiteratureFetch();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is a clinician's question, gated as the evidence panel's: the role asks evidence and the person carries the clinician mark", () => {
    expect(canResearchEvidence({ role: "DOCTOR", isClinician: true })).toBe(true);
    expect(canResearchEvidence({ role: "CLINIC_OWNER", isClinician: true })).toBe(true);
    expect(canResearchEvidence({ role: "CLINIC_OWNER", isClinician: false })).toBe(false);
    expect(canResearchEvidence({ role: "NURSE", isClinician: true })).toBe(false);
  });

  it("without an AI provider: the sources alone, the clinic's library first, with a line saying why; the question logged for the owner's review", async () => {
    const res = await answerClinicalQuestion(actor, "Can doxycycline be given with isotretinoin?");
    expect(res.mode).toBe("sources");
    expect(res.notice).toBe(NOTICE_NO_AI);
    expect(res.answer).toBeUndefined();
    expect(res.sources.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(res.sources[0]).toMatchObject({ from: "library", title: "Isotretinoin: the clinic's protocol", level: "Other", journal: "Clinic protocol · Test clinic", year: 2026, url: "/dashboard/evidence?source=iso", sourceId: "iso" });
    expect(res.sources[0]!.snippet).toMatch(/^Do not combine: Do not prescribe tetracyclines/);
    expect(res.sources.slice(1).map((s) => s.from)).toEqual(["pubmed", "pubmed", "pubmed", "pubmed", "openalex", "openalex"]);
    expect(res.sources[1]).toMatchObject({ from: "pubmed", level: "Randomised trial", url: "https://pubmed.ncbi.nlm.nih.gov/31000001/", doi: RCT_DOI });
    expect(res).toMatchObject({ sentQuestion: "Can doxycycline be given with isotretinoin?", context: [], runId: "run-1" });
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);

    expect(state.runs).toHaveLength(1);
    expect(state.runs[0]).toMatchObject({ tenantId: "t1", authorId: "u1", kind: "research", provider: "clinicmind", model: "literature-search", status: "SUCCEEDED", generatedOutput: null, error: null, rawPrompt: "Question: Can doxycycline be given with isotretinoin?" });
    expect(state.runs[0]!.retrievedContext).toMatchObject({ patientId: null, question: "Can doxycycline be given with isotretinoin?", context: [] });
    expect((state.runs[0]!.citations as { n: number }[]).map((c) => c.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("with a model: the answer written from the numbered sources only, each claim cited; the run keeps the prompt, the answer and the sources cited", async () => {
    const model = fakeProvider("**Summary**\nDo not combine them [1]. Low-dose and conventional-dose isotretinoin cleared acne alike [2].\n\n**Strength of the evidence**\nOne randomised trial [2] and the clinic's protocol [1, 2].");
    state.provider = model;
    const res = await answerClinicalQuestion(actor, "Can doxycycline be given with isotretinoin?");
    expect(res.mode).toBe("answer");
    expect(res.notice).toBeNull();
    expect(res.answer).toBe("**Summary**\nDo not combine them [1]. Low-dose and conventional-dose isotretinoin cleared acne alike [2].\n\n**Strength of the evidence**\nOne randomised trial [2] and the clinic's protocol [1][2].");
    expect(res).toMatchObject({ provider: "fake", model: "fake-model", runId: "run-1" });

    const [system, user] = model.sent[0]!;
    expect(system!.role).toBe("system");
    expect(system!.content).toContain("ONLY the numbered sources");
    expect(system!.content).toContain("No patient is attached to the question.");
    expect(system!.content).toContain("[1] (Clinic library · Other) Isotretinoin: the clinic's protocol — Clinic protocol · Test clinic, 2026\nDo not combine\nDo not prescribe tetracyclines");
    expect(system!.content).toContain("[2] (PubMed · Randomised trial) Low-dose versus conventional-dose isotretinoin");
    expect(system!.content).toContain("[7] (OpenAlex · Cohort or case-control study)");
    expect(user).toEqual({ role: "user", content: "Can doxycycline be given with isotretinoin?" });

    expect(state.runs[0]).toMatchObject({ kind: "research", provider: "fake", model: "fake-model", status: "SUCCEEDED", generatedOutput: res.answer, error: null });
    expect(state.runs[0]!.rawPrompt).toContain("Sources:\n[1] (Clinic library · Other)");
    expect(state.runs[0]!.rawPrompt).toContain("\n\nQuestion: Can doxycycline be given with isotretinoin?");
    expect((state.runs[0]!.citations as { n: number; from: string }[]).map((c) => [c.n, c.from])).toEqual([
      [1, "library"],
      [2, "pubmed"],
    ]);
  });

  it("does not show an answer that cites a source it was not given, nor one that cites nothing; the sources are shown instead", async () => {
    state.passages = [];
    state.provider = fakeProvider("Low dose is as good [1]. Relapse is higher [9].");
    const res = await answerClinicalQuestion(actor, "Does low-dose isotretinoin lead to more acne relapse?", { limit: 3 });
    expect(res.sources).toHaveLength(3);
    expect(res).toMatchObject({ mode: "sources", notice: NOTICE_UNGROUNDED, provider: "fake", model: "fake-model" });
    expect(res.answer).toBeUndefined();
    expect(state.runs[0]).toMatchObject({ status: "SUCCEEDED", generatedOutput: "Low dose is as good [1]. Relapse is higher [9]." });
    expect(state.runs[0]!.citations).toHaveLength(3);

    state.provider = fakeProvider("They can be combined safely.");
    expect((await answerClinicalQuestion(actor, "Does low-dose isotretinoin lead to more acne relapse?")).notice).toBe(NOTICE_UNGROUNDED);
  });

  it("says plainly when the model finds no answer in the sources", async () => {
    state.provider = fakeProvider("NO_SOURCE_ANSWERS");
    const res = await answerClinicalQuestion(actor, "Does isotretinoin cure acne scars?");
    expect(res).toMatchObject({ mode: "sources", notice: NOTICE_NOT_ANSWERED });
    expect(res.sources.length).toBeGreaterThan(0);
  });

  it("shows the sources when the model fails, and records the failure", async () => {
    state.provider = fakeProvider(new Error("boom"));
    const res = await answerClinicalQuestion(actor, "Can doxycycline be given with isotretinoin?");
    expect(res).toMatchObject({ mode: "sources", notice: NOTICE_FAILED, provider: "fake", model: "fake-model", runId: "run-1" });
    expect(res.sources).toHaveLength(7);
    expect(state.runs[0]).toMatchObject({ status: "FAILED", error: "boom", generatedOutput: null });
  });

  it("says when nothing was found, without asking the model", async () => {
    state.passages = [];
    const model = fakeProvider("should not be asked");
    state.provider = model;
    const nothingNamed = await answerClinicalQuestion(actor, "هل هذا جيد؟");
    expect(nothingNamed).toMatchObject({ mode: "none", sources: [], notice: null, runId: "run-1" });
    expect(fetchMock).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    stubLiteratureFetch({
      esearch: () => {
        throw new Error("down");
      },
      openalex: () => jsonResponse({ results: [] }),
    });
    const nothingFound = await answerClinicalQuestion(actor, "Is finasteride safe for women?");
    expect(nothingFound).toMatchObject({ mode: "none", sources: [], runId: "run-2" });
    expect(model.sent).toEqual([]);
    expect(state.runs[1]).toMatchObject({ provider: "clinicmind", model: "literature-search", status: "SUCCEEDED", citations: [] });
  });

  it("with a patient: their facts go without identifiers, their name and numbers come out of the question, and nothing identifying reaches a request, the model or the log", async () => {
    state.context = { lines: ["Woman, 24 years", "Medications: Isotretinoin 20 mg Once daily", "Conditions: Acne vulgaris"], identity: MERVAT };
    const model = fakeProvider("Do not combine them [1].");
    state.provider = model;
    const res = await answerClinicalQuestion(actor, "Can Mervat Adel Hassan (01001234567, mervat.adel@example.com) take doxycycline with her isotretinoin?", { patientId: "pat-1" });
    expect(res.mode).toBe("answer");
    expect(res.sentQuestion).toBe("Can the patient ([number], [email]) take doxycycline with her isotretinoin?");
    expect(res.context).toEqual(state.context.lines);

    const everything = JSON.stringify([requestedUrls(fetchMock).map(decoded), model.sent, state.runs]);
    for (const identifier of IDENTIFIERS) expect(everything).not.toContain(identifier);
    expect(model.sent[0]![0]!.content).toContain("Patient (no name or identifier is given): Woman, 24 years; Medications: Isotretinoin 20 mg Once daily; Conditions: Acne vulgaris.");
    expect(model.sent[0]![1]!.content).toBe(res.sentQuestion);
    expect(state.runs[0]!.retrievedContext).toMatchObject({ patientId: "pat-1", question: res.sentQuestion, context: state.context.lines });
  });

  it("a patient that is not the clinic's is not found", async () => {
    state.context = null;
    await expect(answerClinicalQuestion(actor, "Can she take doxycycline?", { patientId: "someone-else" })).rejects.toBeInstanceOf(TenantScopeError);
    expect(state.runs).toEqual([]);
  });
});
