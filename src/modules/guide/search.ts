import { isArabic, normalizeText, sameWord, words } from "@/modules/assistant/text";
import type { GuideArticle } from "./types";

/**
 * Deterministic search over the guide library: no database, no AI. It is the
 * whole answer when no AI provider is configured, and it chooses which guides
 * the model may use when one is.
 *
 * Each question word is matched against an article's fields (title, the ways
 * people ask, keywords, then steps and notes), with Arabic spelling variants,
 * English plurals and verb endings, and small typos. A word that appears in
 * many guides ("patient", "clinic") counts for less than one that appears in
 * few ("drawer", "invite").
 */

const STOP = new Set(
  [
    // English
    "how", "do", "does", "did", "i", "can", "could", "to", "a", "an", "the", "in", "on", "of", "for", "my", "is", "it",
    "what", "where", "when", "with", "from", "me", "we", "you", "should", "want", "need", "please", "way", "this", "that",
    "and", "or", "be", "at", "by", "there", "who", "which", "our", "your", "into", "about", "get", "make", "go", "use",
    "using", "someone", "something", "see",
    // Arabic (normalised: أ/إ → ا, ة → ه, ى → ي)
    "كيف", "ازاي", "اعمل", "ممكن", "عايز", "عاوز", "اريد", "في", "من", "علي", "الي", "عن", "هل", "ما", "ماذا", "فين", "اين",
    "يا", "انا", "و", "ده", "دي", "هذا", "هذه", "لو", "بعد", "قبل", "طريقه", "اقدر", "يمكن", "يمكنني",
  ].map(normalizeText),
);

/** English verb and plural endings, so "booking", "booked" and "books" find "book". */
export function stem(word: string): string {
  if (isArabic(word) || !/^[a-z]+$/.test(word) || word.length <= 4) return word;
  if (word.endsWith("ies") && word.length > 5) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("ed") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("es") && /(ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us") && !word.endsWith("is")) return word.slice(0, -1);
  return word;
}

export function queryTerms(text: string): string[] {
  const out: string[] = [];
  for (const w of words(text)) {
    if (STOP.has(w) || w.length < 2) continue;
    const s = stem(w);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

interface Field {
  weight: number;
  terms: string[];
}

interface Indexed {
  article: GuideArticle;
  fields: Field[];
  /** Every distinct term in the article, for document frequency. */
  all: Set<string>;
}

const FIELD_WEIGHTS = { title: 3, asks: 2.5, keywords: 2, steps: 0.6 } as const;

function index(article: GuideArticle): Indexed {
  const fields: Field[] = [
    { weight: FIELD_WEIGHTS.title, terms: queryTerms(article.title) },
    { weight: FIELD_WEIGHTS.asks, terms: queryTerms(article.asks.join(" \n ")) },
    { weight: FIELD_WEIGHTS.keywords, terms: queryTerms((article.keywords ?? []).join(" \n ")) },
    {
      weight: FIELD_WEIGHTS.steps,
      terms: queryTerms([article.start.label, ...article.steps.map((s) => s.text), ...(article.notes ?? [])].join(" \n ")),
    },
  ];
  return { article, fields, all: new Set(fields.flatMap((f) => f.terms)) };
}

const cache = new WeakMap<readonly GuideArticle[], Indexed[]>();

function indexed(library: readonly GuideArticle[]): Indexed[] {
  let out = cache.get(library);
  if (!out) {
    out = library.map(index);
    cache.set(library, out);
  }
  return out;
}

function fieldHas(field: Field, term: string): boolean {
  // Short words must match exactly (variants only): "pay" is not "day".
  const fuzzy = term.length >= 5;
  return field.terms.some((t) => sameWord(t, term, { fuzzy }));
}

export interface GuideMatch {
  article: GuideArticle;
  /** 0–1: how much of the question this guide covers, weighted by how telling each word is. */
  score: number;
  /** Question words the guide matched. */
  matched: string[];
}

/** Guides that answer `question`, best first. Empty when nothing in the question matches. */
export function searchGuides(question: string, library: readonly GuideArticle[], limit = 5): GuideMatch[] {
  const terms = queryTerms(question);
  if (!terms.length) return [];
  const docs = indexed(library);

  // Inverse document frequency: a term found in every guide tells nothing.
  // A word no guide has counts as the most telling word of all, so a question
  // that is mostly about something else ("weather tomorrow") scores low.
  const idf = new Map<string, number>();
  let known = 0;
  for (const term of terms) {
    const df = docs.filter((d) => d.fields.some((f) => fieldHas(f, term))).length;
    idf.set(term, Math.log(1 + docs.length / Math.max(df, 1)));
    if (df) known++;
  }
  if (!known) return [];
  const best = terms.reduce((sum, t) => sum + (idf.get(t) ?? 0) * FIELD_WEIGHTS.title, 0);

  const results: GuideMatch[] = [];
  for (const doc of docs) {
    let total = 0;
    const matched: string[] = [];
    for (const term of terms) {
      const weight = Math.max(0, ...doc.fields.filter((f) => fieldHas(f, term)).map((f) => f.weight));
      if (weight > 0) {
        total += weight * (idf.get(term) ?? 0);
        matched.push(term);
      }
    }
    if (!matched.length) continue;
    results.push({ article: doc.article, score: Math.min(1, total / best), matched });
  }
  return results.sort((a, b) => b.score - a.score || a.article.title.localeCompare(b.article.title)).slice(0, limit);
}

/** A match good enough to show as the answer without AI. */
export const CONFIDENT_SCORE = 0.4;
