import type { Prisma, UserRole } from "@prisma/client";
import { db } from "@/lib/db";
import { canAskEvidence } from "@/lib/auth/rbac";
import { deidentify, type Identity } from "@/lib/ai/deidentify";
import { chatProvider, type TenantAiOverrides } from "@/lib/ai/provider";
import type { AiMessage } from "@/lib/ai/types";
import { TenantScopeError } from "@/lib/tenant-scope";
import { normalizeText } from "@/modules/assistant/text";
import { CONCEPTS } from "@/modules/assistant/vocabulary";
import { answerablePassages, type CandidatePassage } from "./answer";
import { EVIDENCE_KIND_LABEL } from "./constants";
import { evidenceContext } from "./context";
import { sentences } from "./passages";

/**
 * An evidence-based answer to a clinical question, in the spirit of
 * OpenEvidence but built on open literature APIs: the clinic's approved
 * library (the passages the evidence panel quotes) and the published
 * literature from PubMed (E-utilities: esearch, then efetch for the
 * abstracts) and OpenAlex, merged, de-duplicated by DOI and title, and each
 * tagged with the kind of evidence it is (a guideline, a systematic review, a
 * randomised trial…) from its publication type.
 *
 * With an AI provider configured, the model writes the answer from those
 * numbered sources only, citing them as [n]; an answer that cites a source it
 * was not given, or none at all, is not shown and the sources are. Without a
 * provider (the offline `echo`), the sources are shown with the first
 * sentences of their abstracts.
 *
 * Nothing that identifies a patient leaves the clinic: the question goes
 * through the same de-identification as the evidence panel (the patient's
 * name, phone, ID, e-mail and date of birth out; any long number out) before
 * it reaches PubMed, OpenAlex or the model, and the patient's facts, when
 * asked for, go as the panel sends them (age, sex, allergies, medicines,
 * conditions). Every question is logged as an AI run of kind "research" for
 * the owner's monthly review.
 */

const PUBMED = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
const PUBMED_SITE = "https://pubmed.ncbi.nlm.nih.gov";
const OPENALEX = "https://api.openalex.org/works";
/** Each request to a literature source gets this long; a source that fails is skipped, never fatal. */
export const SOURCE_TIMEOUT_MS = 8_000;
const PUBMED_RETMAX = 8;
const OPENALEX_PER_PAGE = 10;
const OPENALEX_FIELDS = "id,doi,title,display_name,publication_year,type,primary_location,cited_by_count,abstract_inverted_index";
/** The literature search sends at most this many terms (the drugs and conditions named first). */
const MAX_TERMS = 8;
const MAX_LIBRARY = 4;
/** An abstract longer than this is cut (at a sentence) before it goes to the model. */
const ABSTRACT_IN_PROMPT = 1_500;
const SNIPPET_MAX = 280;
const DEFAULT_LIMIT = 10;

export const EVIDENCE_LEVELS = [
  "Guideline",
  "Systematic review or meta-analysis",
  "Randomised trial",
  "Cohort or case-control study",
  "Case report or series",
  "Review",
  "Other",
] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

export type SourceOrigin = "library" | "pubmed" | "openalex";

/** A published source as the literature search returns it. */
export interface LiteratureSource {
  title: string;
  journal: string | null;
  year: number | null;
  level: EvidenceLevel;
  url: string;
  doi?: string;
  pmid?: string;
  from: "pubmed" | "openalex";
  /** The abstract (empty when the record has none). */
  abstract: string;
  /** The abstract's first sentences, for a list. */
  snippet: string;
  citedBy?: number;
}

/** A numbered source as the answer cites it and the panel lists it. */
export interface ResearchSource {
  n: number;
  title: string;
  journal: string | null;
  year: number | null;
  level: EvidenceLevel;
  /** Where to read it: the article's page, or the source in the clinic's library. */
  url: string;
  doi?: string;
  pmid?: string;
  from: SourceOrigin;
  snippet: string;
  /** Library passages: the source in the clinic's library. */
  sourceId?: string;
  citedBy?: number;
}

export interface ResearchAnswer {
  /** "answer": written by the model from the sources; "sources": the sources alone; "none": nothing was found. */
  mode: "answer" | "sources" | "none";
  answer?: string;
  /** Said above the sources when there is no answer: no AI configured, the model's answer not grounded, the sources not answering… */
  notice: string | null;
  sources: ResearchSource[];
  /** The question as it left the clinic: the patient's name and numbers taken out. */
  sentQuestion: string;
  /** The patient's facts sent with the question (no name, phone or ID), when a patient was given. */
  context: string[];
  provider?: string;
  model?: string;
  /** The AI run recording this question, for the rating and the owner's review. */
  runId: string | null;
  latencyMs: number;
}

export interface ResearchActor {
  tenantId: string;
  userId: string | null;
}

export interface ResearchOptions {
  tenantAi?: TenantAiOverrides;
  /** The patient the question is about: their de-identified facts go with it; their name and numbers are taken out of it. */
  patientId?: string | null;
  now?: Date;
  /** How many published sources to gather at most. */
  limit?: number;
}

export const NOTICE_NO_AI = "No AI provider is configured for this clinic, so the sources are listed without an answer.";
export const NOTICE_UNGROUNDED = "The model's answer was not grounded in the sources it was given, so it is not shown; the sources are.";
export const NOTICE_NOT_ANSWERED = "The sources found do not answer the question; they are listed for reading.";
export const NOTICE_FAILED = "The AI did not answer, so only the sources are shown.";

/** Asking the literature is a clinician's clinical question, gated as the evidence panel's are: the role's evidence:ask and the person's clinician mark. */
export function canResearchEvidence(actor: { role: UserRole; isClinician: boolean }): boolean {
  return canAskEvidence(actor);
}

// ── Evidence levels ──────────────────────────────────────────────────────────

/** PubMed publication types, in order of precedence: a systematic review that is also a "Review" is a systematic review. */
const PUBLICATION_TYPE_LEVEL: { level: EvidenceLevel; re: RegExp }[] = [
  { level: "Guideline", re: /^(practice guideline|guideline|consensus development conference(, nih)?)$/ },
  { level: "Systematic review or meta-analysis", re: /^(systematic review|meta-analysis)$/ },
  { level: "Randomised trial", re: /^(randomized controlled trial(, veterinary)?|equivalence trial|pragmatic clinical trial)$/ },
  { level: "Cohort or case-control study", re: /^(observational study(, veterinary)?|cohort studies|case-control studies)$/ },
  { level: "Case report or series", re: /^case reports$/ },
  { level: "Review", re: /^(review|scoping review)$/ },
];

/** When the record carries no telling publication type, the title usually says what the study is. */
const TITLE_LEVEL: { level: EvidenceLevel; re: RegExp }[] = [
  { level: "Systematic review or meta-analysis", re: /\b(systematic review|meta-?analys[ie]s|umbrella review|network meta|pooled analysis)\b/i },
  { level: "Randomised trial", re: /\b(randomi[sz]ed|randomi[sz]ation|rct)\b/i },
  { level: "Guideline", re: /\b(guidelines?|consensus|recommendations?|position (statement|paper)|expert panel)\b/i },
  { level: "Case report or series", re: /\b(case report|case series|a case of|two cases|three cases|\d+ cases)\b/i },
  { level: "Cohort or case-control study", re: /\b(cohort|case-control|retrospective|prospective|observational|registry|population-based|cross-sectional|nested)\b/i },
  { level: "Review", re: /\b(review|overview|update|narrative|state of the art)\b/i },
];

/** The kind of evidence a record is, from its publication types (PubMed) and, failing those, its title. */
export function evidenceLevel(publicationTypes: readonly string[], title = ""): EvidenceLevel {
  const types = publicationTypes.map((t) => t.trim().toLowerCase());
  for (const { level, re } of PUBLICATION_TYPE_LEVEL) if (types.some((t) => re.test(t))) return level;
  return levelFromTitle(title);
}

export function levelFromTitle(title: string): EvidenceLevel {
  for (const { level, re } of TITLE_LEVEL) if (re.test(title)) return level;
  return "Other";
}

// ── Small XML and text helpers (PubMed answers in XML; Node has no DOM) ──────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const n = code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

/** The text of an XML fragment: inline tags (<i>, <sup>…) dropped, entities decoded, whitespace collapsed. */
function textOf(fragment: string): string {
  return decodeEntities(fragment.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

interface Element {
  attrs: string;
  inner: string;
}

/** Every `<tag …>…</tag>` of an XML fragment (the elements this parser reads never nest in themselves). */
function elements(xml: string, tag: string): Element[] {
  const re = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  const out: Element[] = [];
  for (const m of xml.matchAll(re)) out.push({ attrs: m[1] ?? "", inner: m[2] ?? "" });
  return out;
}

function firstInner(xml: string, tag: string): string | null {
  return elements(xml, tag)[0]?.inner ?? null;
}

function attribute(attrs: string, name: string): string | null {
  return new RegExp(`\\b${name}="([^"]*)"`, "i").exec(attrs)?.[1] ?? null;
}

function yearOf(block: string | null): number | null {
  if (!block) return null;
  const year = firstInner(block, "Year");
  if (year && /^\s*\d{4}\s*$/.test(year)) return Number(year);
  // "2018 Nov-Dec", "Winter 2019"
  const medline = firstInner(block, "MedlineDate");
  const m = medline && /(\d{4})/.exec(medline);
  return m ? Number(m[1]) : null;
}

const sentenceCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/** A DOI as a bare identifier: "https://doi.org/10.1/x" and "doi:10.1/x" are "10.1/x". */
export function normalizeDoi(doi: string): string {
  return doi
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .toLowerCase();
}

const titleKey = (title: string) => normalizeText(title).replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 160);

/** The first sentence of a text, and the next ones while they fit. */
export function snippetOf(text: string, max = SNIPPET_MAX): string {
  let out = "";
  for (const s of sentences(text)) {
    if (!out) {
      out = s;
      continue;
    }
    if (out.length + 1 + s.length > max) break;
    out = `${out} ${s}`;
  }
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

/** A text cut at a sentence boundary once it passes `max` characters. */
function cutAtSentence(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const s of sentences(text)) {
    if (out && out.length + 1 + s.length > max) break;
    out = out ? `${out} ${s}` : s;
    if (out.length > max) break;
  }
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : `${out} …`;
}

// ── PubMed ───────────────────────────────────────────────────────────────────

/** The articles of an efetch answer (`retmode=xml`): title, journal, year, publication types, abstract, PMID, DOI. */
export function parsePubmedArticles(xml: string): LiteratureSource[] {
  const out: LiteratureSource[] = [];
  for (const { inner: article } of elements(xml, "PubmedArticle")) {
    const pmid = textOf(firstInner(article, "PMID") ?? "");
    const title = textOf(firstInner(article, "ArticleTitle") ?? "").replace(/\.$/, "");
    if (!/^\d+$/.test(pmid) || !title) continue;
    const journalBlock = firstInner(article, "Journal");
    const journal = textOf((journalBlock && (firstInner(journalBlock, "Title") ?? firstInner(journalBlock, "ISOAbbreviation"))) ?? "") || null;
    const year = yearOf(journalBlock) ?? yearOf(firstInner(article, "ArticleDate"));
    const types = elements(article, "PublicationType").map((e) => textOf(e.inner));
    const abstract = elements(article, "AbstractText")
      .map(({ attrs, inner }) => {
        const label = attribute(attrs, "Label");
        const text = textOf(inner);
        return text && label && label.toUpperCase() !== "UNLABELLED" ? `${sentenceCase(label)}: ${text}` : text;
      })
      .filter(Boolean)
      .join(" ");
    const doi =
      elements(article, "ELocationID").find((e) => attribute(e.attrs, "EIdType")?.toLowerCase() === "doi")?.inner ??
      elements(article, "ArticleId").find((e) => attribute(e.attrs, "IdType")?.toLowerCase() === "doi")?.inner;
    out.push({
      title,
      journal,
      year,
      level: evidenceLevel(types, title),
      url: `${PUBMED_SITE}/${pmid}/`,
      ...(doi && textOf(doi) ? { doi: normalizeDoi(textOf(doi)) } : {}),
      pmid,
      from: "pubmed",
      abstract,
      snippet: snippetOf(abstract),
    });
  }
  return out;
}

// ── OpenAlex ─────────────────────────────────────────────────────────────────

interface OpenAlexWork {
  id?: string | null;
  doi?: string | null;
  title?: string | null;
  display_name?: string | null;
  publication_year?: number | null;
  type?: string | null;
  cited_by_count?: number | null;
  primary_location?: { source?: { display_name?: string | null } | null; landing_page_url?: string | null } | null;
  abstract_inverted_index?: Record<string, number[]> | null;
}

/** OpenAlex gives abstracts as word → positions; this puts the words back in order. */
export function abstractFromInvertedIndex(index: Record<string, number[]> | null | undefined): string {
  if (!index || typeof index !== "object") return "";
  const words: string[] = [];
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue;
    for (const p of positions) if (Number.isInteger(p) && p >= 0 && p < 5_000) words[p] = word;
  }
  return words.filter((w) => typeof w === "string").join(" ").replace(/\s+/g, " ").trim();
}

/** The works of an OpenAlex `/works` answer. */
export function parseOpenAlexWorks(json: unknown): LiteratureSource[] {
  const results = (json as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: LiteratureSource[] = [];
  for (const work of results as OpenAlexWork[]) {
    if (!work || typeof work !== "object") continue;
    const title = (work.title ?? work.display_name ?? "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    const doi = typeof work.doi === "string" && work.doi.trim() ? normalizeDoi(work.doi) : undefined;
    const url = doi ? `https://doi.org/${doi}` : work.primary_location?.landing_page_url || work.id || "";
    if (!url) continue;
    const abstract = abstractFromInvertedIndex(work.abstract_inverted_index);
    const level = work.type?.toLowerCase() === "review" && levelFromTitle(title) === "Other" ? "Review" : levelFromTitle(title);
    out.push({
      title,
      journal: work.primary_location?.source?.display_name?.trim() || null,
      year: typeof work.publication_year === "number" ? work.publication_year : null,
      level,
      url,
      ...(doi ? { doi } : {}),
      from: "openalex",
      abstract,
      snippet: snippetOf(abstract),
      ...(typeof work.cited_by_count === "number" ? { citedBy: work.cited_by_count } : {}),
    });
  }
  return out;
}

// ── The search ───────────────────────────────────────────────────────────────

/** Words that carry nothing to a literature search (the question's grammar, the clinic's framing, doses' units). */
const STOP = new Set(
  (
    "a an the and or of to in on for with without is are was were be been being can could should would may might must do does did done " +
    "i we you he she it they this that these those what which who whom whose how when where why if than then there their his her its our my your " +
    "at by from as about into over under between among any all some not no yes have has had having need needs needed ok okay please versus vs " +
    "patient patients person people someone anyone case " +
    "give given giving gave take taken taking took use used using start started starting stop stopped stopping continue continued keep add added " +
    "switch switched combine combined together along also still already just only even ever yet again now today " +
    "safe safely safety unsafe fine good better best worse worst recommended recommend recommendation recommendations prefer preferred okay possible " +
    "dr doctor doctors clinic clinical thing things something anything " +
    "mg mcg microgram micrograms gram grams kg ml iu unit units tablet tablets capsule capsules times daily twice once per each every " +
    "year years old age aged month months week weeks day days hour hours long"
  ).split(" "),
);

let namePatterns: { label: string; re: RegExp }[] | null = null;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Every name the clinic's vocabulary knows for a drug, condition, allergen
 * or procedure, longest first, each pointing at its English label: so
 * "روكيوتان" and "Roaccutane" both search for isotretinoin.
 */
function conceptNames(): { label: string; re: RegExp }[] {
  if (!namePatterns) {
    const entries: { label: string; name: string }[] = [];
    for (const c of CONCEPTS) {
      // "hair loss (any alopecia)": the label without its note.
      const label = c.label.replace(/\s*\([^)]*\)/g, "").trim();
      if (!label) continue;
      for (const name of c.names) {
        const n = normalizeText(name).trim();
        if (n.length >= 3) entries.push({ label, name: n });
      }
    }
    namePatterns = entries
      .sort((a, b) => b.name.length - a.name.length)
      .map(({ label, name }) => ({ label, re: new RegExp(`(?<![\\p{L}\\p{N}])(?:ال|وال|بال|و|ب)?${escapeRegex(name).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, "giu") }));
  }
  return namePatterns;
}

/**
 * What to search the literature for: the generic English name of every drug,
 * condition or procedure the question names (however it names it), then the
 * question's other Latin-script words, without grammar and units. Nothing
 * when the question has none (an Arabic question naming nothing the
 * vocabulary knows): the literature is then not searched.
 */
export function literatureTerms(question: string): string[] {
  let text = normalizeText(question).replace(/\[(number|email|name|date of birth)\]/g, " ");
  const concepts: string[] = [];
  for (const { label, re } of conceptNames()) {
    re.lastIndex = 0;
    if (!re.test(text)) continue;
    text = text.replace(re, " ");
    if (!concepts.includes(label)) concepts.push(label);
  }
  const words = text
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, ""))
    .filter((w) => /^[a-z][a-z-]{2,}$/.test(w) && !STOP.has(w));
  return [...concepts, ...new Set(words)].slice(0, MAX_TERMS);
}

/** The PubMed query: every term must appear (a phrase in quotes). */
export function pubmedTerm(terms: readonly string[]): string {
  return terms.map((t) => (t.includes(" ") ? `"${t}"` : t)).join(" AND ");
}

async function getFrom(url: string, accept: string): Promise<Response> {
  const res = await fetch(url, { headers: { Accept: accept, "User-Agent": "clinicmind" }, signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`responded ${res.status}`);
  return res;
}

async function pubmedIds(term: string): Promise<string[]> {
  const params = new URLSearchParams({ db: "pubmed", term, retmax: String(PUBMED_RETMAX), sort: "relevance", retmode: "json", tool: "clinicmind", email: "" });
  const json = (await (await getFrom(`${PUBMED}/esearch.fcgi?${params}`, "application/json")).json()) as { esearchresult?: { idlist?: unknown } } | null;
  const list = json?.esearchresult?.idlist;
  return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string" && /^\d+$/.test(id)) : [];
}

async function searchPubmed(terms: string[]): Promise<LiteratureSource[]> {
  let ids = await pubmedIds(pubmedTerm(terms));
  // A long question narrows PubMed to nothing: ask again with what it names first.
  if (!ids.length && terms.length > 3) ids = await pubmedIds(pubmedTerm(terms.slice(0, 3)));
  if (!ids.length) return [];
  const params = new URLSearchParams({ db: "pubmed", id: ids.join(","), retmode: "xml", rettype: "abstract", tool: "clinicmind", email: "" });
  const xml = await (await getFrom(`${PUBMED}/efetch.fcgi?${params}`, "application/xml, text/xml")).text();
  return parsePubmedArticles(xml);
}

async function searchOpenAlex(terms: string[]): Promise<LiteratureSource[]> {
  const params = new URLSearchParams({ search: terms.join(" "), filter: "type:article", "per-page": String(OPENALEX_PER_PAGE), select: OPENALEX_FIELDS });
  const json: unknown = await (await getFrom(`${OPENALEX}?${params}`, "application/json")).json();
  return parseOpenAlexWorks(json);
}

/** A literature source that fails is skipped, said in the server log without the question. */
function skipped(source: string): (err: unknown) => LiteratureSource[] {
  return (err) => {
    const reason = err instanceof Error ? (err.name === "TimeoutError" || err.name === "AbortError" ? `timed out after ${SOURCE_TIMEOUT_MS}ms` : err.message) : String(err);
    console.warn(`[research] ${source} skipped: ${reason}`);
    return [];
  };
}

/** The lists merged in order, a source counted once by DOI or title, at most `limit`. */
export function mergeSources(lists: readonly LiteratureSource[][], limit: number): LiteratureSource[] {
  const out: LiteratureSource[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const s of list) {
      const keys = [s.doi ? `doi:${normalizeDoi(s.doi)}` : null, s.pmid ? `pmid:${s.pmid}` : null, `title:${titleKey(s.title)}`].filter((k): k is string => Boolean(k));
      if (keys.some((k) => seen.has(k))) continue;
      for (const k of keys) seen.add(k);
      out.push(s);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export interface SearchOptions {
  limit?: number;
  /** The patient the question may name: their name, numbers and e-mail are taken out before anything is sent. */
  identity?: Identity | null;
}

/**
 * The published literature on a question: PubMed (relevance order, with the
 * abstracts) and OpenAlex, merged and de-duplicated, each source tagged with
 * its kind of evidence. The question is de-identified first; a source that
 * fails or times out is skipped.
 */
export async function searchLiterature(question: string, opts: SearchOptions = {}): Promise<LiteratureSource[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_LIMIT, 20));
  const sent = deidentify(question.trim(), opts.identity ?? null);
  const terms = literatureTerms(sent);
  if (!terms.length) return [];
  const [pubmed, openalex] = await Promise.all([searchPubmed(terms).catch(skipped("pubmed")), searchOpenAlex(terms).catch(skipped("openalex"))]);
  return mergeSources([pubmed, openalex], limit);
}

// ── The answer ───────────────────────────────────────────────────────────────

/** A source as it goes to the model: the passage or abstract in full. */
interface Candidate extends Omit<ResearchSource, "n"> {
  text: string;
}

const LIBRARY_LEVEL: Record<string, EvidenceLevel> = { GUIDELINE: "Guideline" };

async function librarySources(tenantId: string, question: string): Promise<Candidate[]> {
  const rows = await db.evidencePassage.findMany({
    where: { tenantId, source: { status: "APPROVED" } },
    take: 5_000,
    select: { id: true, sourceId: true, heading: true, content: true, source: { select: { title: true, kind: true, publisher: true, year: true, url: true } } },
  });
  const passages: CandidatePassage[] = rows.map((r) => ({ id: r.id, sourceId: r.sourceId, title: r.source.title, heading: r.heading, content: r.content }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return answerablePassages(question, passages)
    .slice(0, MAX_LIBRARY)
    .map((c) => {
      const row = byId.get(c.item.id)!;
      const heading = c.item.heading;
      return {
        title: row.source.title,
        journal: [EVIDENCE_KIND_LABEL[row.source.kind], row.source.publisher].filter(Boolean).join(" · "),
        year: row.source.year,
        level: LIBRARY_LEVEL[row.source.kind] ?? "Other",
        url: row.source.url ?? `/dashboard/evidence?source=${row.sourceId}`,
        from: "library" as const,
        snippet: heading ? `${heading}: ${snippetOf(c.item.content)}` : snippetOf(c.item.content),
        sourceId: row.sourceId,
        text: heading ? `${heading}\n${c.item.content}` : c.item.content,
      };
    });
}

const RULES = `You answer a clinician's clinical question using ONLY the numbered sources below: passages from the clinic's approved evidence library and records from the published literature (PubMed, OpenAlex), each with its kind of evidence.

Rules:
- Use only what the sources say. Never add knowledge from outside them, and never invent a source, a number, a dose or a finding.
- Cite sources as [n] after each claim, using the numbers below. Every sentence that states a finding carries at least one citation.
- Weigh the evidence: a guideline, a systematic review or a randomised trial counts for more than a cohort study, a case report or a narrative review. Say which kind of evidence supports a point when it matters.
- If the sources answer only part of the question, say which part is not answered. If nothing in them answers it, reply with exactly: NO_SOURCE_ANSWERS
- Write in English, for a clinician, in at most 250 words, under these headings: Summary (one or two sentences), What the evidence says, Strength of the evidence, Practical points. Short paragraphs or bullets; no preamble, no disclaimer, no greeting.
- The patient facts below (when given) carry no name or identifier. Use them to make the answer relevant, never to speculate beyond the sources.`;

const ORIGIN_LABEL: Record<SourceOrigin, string> = { library: "Clinic library", pubmed: "PubMed", openalex: "OpenAlex" };

/** The system prompt: the rules, the patient's facts (without identifiers), the numbered sources. */
export function systemPrompt(sources: readonly Candidate[], context: readonly string[]): string {
  const block = sources
    .map((s, i) => {
      const where = [s.journal, s.year].filter(Boolean).join(", ");
      const ids = [s.pmid ? `PMID ${s.pmid}` : null, s.doi ? `DOI ${s.doi}` : null].filter(Boolean).join("; ");
      const head = `[${i + 1}] (${ORIGIN_LABEL[s.from]} · ${s.level}) ${s.title}${where ? ` — ${where}` : ""}${ids ? `. ${ids}` : ""}`;
      const body = s.text.trim() ? cutAtSentence(s.text.trim(), ABSTRACT_IN_PROMPT) : "(No abstract is available: the title only.)";
      return `${head}\n${body}`;
    })
    .join("\n\n");
  return [RULES, "", context.length ? `Patient (no name or identifier is given): ${context.join("; ")}.` : "No patient is attached to the question.", "", "Sources:", block].join("\n");
}

export type AnswerCheck = { ok: true; answer: string; cited: number[] } | { ok: false; reason: "empty" | "not_answered" | "ungrounded" };

const MARKER = /\[(\d{1,3}(?:\s*[,–—-]\s*\d{1,3})*)\]/g;

/** "[1, 3]" and "[2-4]" as the numbers they name; a wide range is read as its two ends. */
function markerNumbers(inner: string): number[] {
  const out: number[] = [];
  for (const part of inner.split(",")) {
    const range = /^\s*(\d+)\s*[–—-]\s*(\d+)\s*$/.exec(part);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (b >= a && b - a <= 10) for (let n = a; n <= b; n++) out.push(n);
      else out.push(a, b);
    } else {
      const n = Number(part.trim());
      if (Number.isInteger(n)) out.push(n);
    }
  }
  return out;
}

/**
 * The model's answer is shown only when it is grounded: every [n] it cites is
 * a source it was given, and it cites at least one. Markers are normalised to
 * one number each ("[1, 3]" → "[1][3]") so a reader can link them.
 */
export function validateAnswer(content: string, sourceCount: number): AnswerCheck {
  const text = content
    .trim()
    .replace(/^```[a-z]*\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
  if (!text) return { ok: false, reason: "empty" };
  if (/NO_SOURCE_ANSWERS/.test(text)) return { ok: false, reason: "not_answered" };
  const cited = new Set<number>();
  let outside = false;
  const answer = text.replace(MARKER, (_, inner: string) => {
    const numbers = markerNumbers(inner);
    for (const n of numbers) {
      if (n < 1 || n > sourceCount) outside = true;
      else cited.add(n);
    }
    return numbers.map((n) => `[${n}]`).join("");
  });
  if (outside || !cited.size) return { ok: false, reason: "ungrounded" };
  return { ok: true, answer, cited: [...cited].sort((a, b) => a - b) };
}

function toSources(candidates: readonly Candidate[]): ResearchSource[] {
  return candidates.map((c, i) => ({
    n: i + 1,
    title: c.title,
    journal: c.journal,
    year: c.year,
    level: c.level,
    url: c.url,
    ...(c.doi ? { doi: c.doi } : {}),
    ...(c.pmid ? { pmid: c.pmid } : {}),
    from: c.from,
    snippet: c.snippet,
    ...(c.sourceId ? { sourceId: c.sourceId } : {}),
    ...(c.citedBy !== undefined ? { citedBy: c.citedBy } : {}),
  }));
}

/** Published sources numbered for a list (the literature search alone). */
export function numberSources(literature: readonly LiteratureSource[]): ResearchSource[] {
  return toSources(literature.map((s) => ({ ...s, text: s.abstract })));
}

/**
 * Answer a clinical question from the clinic's approved library and the
 * published literature, with numbered citations; the sources alone without
 * an AI provider or when the model's answer is not grounded; "none" when
 * nothing was found. Every question is recorded as an AI run of kind
 * "research" (what left the clinic, the sources, the answer, the model, the
 * latency, any error).
 */
export async function answerClinicalQuestion(actor: ResearchActor, rawQuestion: string, opts: ResearchOptions = {}): Promise<ResearchAnswer> {
  const started = Date.now();
  const now = opts.now ?? new Date();
  const patient = opts.patientId ? await evidenceContext(actor.tenantId, opts.patientId, now) : null;
  if (opts.patientId && !patient) throw new TenantScopeError("patient", opts.patientId);
  const sent = deidentify(rawQuestion.trim(), patient?.identity);
  const context = patient?.lines ?? [];

  const [library, literature] = await Promise.all([librarySources(actor.tenantId, sent), searchLiterature(sent, { limit: opts.limit ?? DEFAULT_LIMIT - 2 })]);
  const candidates: Candidate[] = [...library, ...literature.map((s) => ({ ...s, text: s.abstract }))];
  const sources = toSources(candidates);
  const base = { notice: null, sources, sentQuestion: sent, context, runId: null, latencyMs: 0 };
  const log = { actor, patientId: opts.patientId ?? null, question: sent, context, sources, now };

  if (!sources.length) {
    const latencyMs = Date.now() - started;
    const runId = await record({ ...log, provider: "clinicmind", model: "literature-search", prompt: `Question: ${sent}`, output: null, cited: [], error: null, latencyMs });
    return { ...base, mode: "none", notice: null, runId, latencyMs };
  }

  const provider = chatProvider(undefined, opts.tenantAi);
  if (provider.name === "echo") {
    const latencyMs = Date.now() - started;
    const runId = await record({ ...log, provider: "clinicmind", model: "literature-search", prompt: `Question: ${sent}`, output: null, cited: null, error: null, latencyMs });
    return { ...base, mode: "sources", notice: NOTICE_NO_AI, runId, latencyMs };
  }

  const system = systemPrompt(candidates, context);
  const messages: AiMessage[] = [
    { role: "system", content: system },
    { role: "user", content: sent },
  ];
  const prompt = `${system}\n\nQuestion: ${sent}`;

  let content: string;
  let model: string;
  try {
    const result = await provider.chat(messages, { temperature: 0.1, maxTokens: 1_200 });
    content = result.content;
    model = result.model;
  } catch (err) {
    console.error("[research] the AI provider did not answer", err instanceof Error ? err.message : err);
    const latencyMs = Date.now() - started;
    const runId = await record({ ...log, provider: provider.name, model: provider.chatModel(), prompt, output: null, cited: null, error: err instanceof Error ? err.message : String(err), latencyMs });
    return { ...base, mode: "sources", notice: NOTICE_FAILED, provider: provider.name, model: provider.chatModel(), runId, latencyMs };
  }

  const checked = validateAnswer(content, sources.length);
  if (!checked.ok) {
    const latencyMs = Date.now() - started;
    const runId = await record({ ...log, provider: provider.name, model, prompt, output: content, cited: null, error: null, latencyMs });
    return { ...base, mode: "sources", notice: checked.reason === "not_answered" ? NOTICE_NOT_ANSWERED : NOTICE_UNGROUNDED, provider: provider.name, model, runId, latencyMs };
  }

  const latencyMs = Date.now() - started;
  const runId = await record({ ...log, provider: provider.name, model, prompt, output: checked.answer, cited: checked.cited, error: null, latencyMs });
  return { ...base, mode: "answer", answer: checked.answer, notice: null, provider: provider.name, model, runId, latencyMs };
}

interface RunRecord {
  actor: ResearchActor;
  patientId: string | null;
  question: string;
  context: readonly string[];
  sources: readonly ResearchSource[];
  now: Date;
  provider: string;
  model: string;
  /** What left the clinic: the prompt with the de-identified question (never a name or an ID). */
  prompt: string;
  output: string | null;
  /** The sources the answer cites; null when the sources were shown without an answer (all of them count). */
  cited: number[] | null;
  error: string | null;
  latencyMs: number;
}

/** The question in the AI log, the way the guide and evidence modules record theirs; a failure to log never fails the answer. */
async function record(r: RunRecord): Promise<string | null> {
  const shown = r.cited === null ? r.sources : r.sources.filter((s) => r.cited!.includes(s.n));
  const run = await db.aiRun
    .create({
      data: {
        tenantId: r.actor.tenantId,
        authorId: r.actor.userId,
        kind: "research",
        provider: r.provider,
        model: r.model,
        rawPrompt: r.prompt,
        retrievedContext: {
          patientId: r.patientId,
          question: r.question,
          context: [...r.context],
          promptChars: r.prompt.length,
          sources: r.sources.map((s) => ({ n: s.n, from: s.from, title: s.title, year: s.year, level: s.level, url: s.url, pmid: s.pmid ?? null, doi: s.doi ?? null })),
        } as Prisma.InputJsonObject,
        generatedOutput: r.output,
        citations: shown.map((s) => ({ n: s.n, title: s.title, from: s.from, level: s.level, journal: s.journal, year: s.year, url: s.url })),
        status: r.error ? "FAILED" : "SUCCEEDED",
        error: r.error?.slice(0, 500) ?? null,
        latencyMs: r.latencyMs,
        createdAt: r.now,
      },
      select: { id: true },
    })
    .catch((err: unknown) => {
      console.error("[research] failed to record the AI run", err);
      return null;
    });
  return run?.id ?? null;
}
