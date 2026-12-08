import { vi } from "vitest";

/**
 * What PubMed and OpenAlex answer, in their documented shapes, for the
 * research tests (the real services are not called from a test).
 *
 * PubMed: esearch (`retmode=json`) gives the ids; efetch (`retmode=xml`) the
 * records. OpenAlex: `/works?search=` gives the works with the abstract as an
 * inverted index. The first OpenAlex work is the first PubMed article again
 * (same DOI), so the merge has a duplicate to drop.
 */

export const PUBMED_IDS = ["31000001", "31000002", "31000003", "31000004"];

export const PUBMED_ESEARCH = {
  header: { type: "esearch", version: "0.3" },
  esearchresult: { count: "4", retmax: "4", retstart: "0", idlist: PUBMED_IDS, translationset: [], querytranslation: "isotretinoin AND acne" },
};

export const RCT_DOI = "10.1016/j.jaad.2018.11.001";

export const PUBMED_EFETCH_XML = `<?xml version="1.0" ?>
<!DOCTYPE PubmedArticleSet PUBLIC "-//NLM//DTD PubMedArticle, 1st January 2019//EN" "https://dtd.nlm.nih.gov/ncbi/pubmed/out/pubmed_190101.dtd">
<PubmedArticleSet>
<PubmedArticle>
  <MedlineCitation Status="MEDLINE" Owner="NLM">
    <PMID Version="1">31000001</PMID>
    <Article PubModel="Print-Electronic">
      <Journal>
        <ISSN IssnType="Electronic">1097-6787</ISSN>
        <JournalIssue CitedMedium="Internet"><Volume>80</Volume><Issue>3</Issue><PubDate><Year>2019</Year><Month>Mar</Month></PubDate></JournalIssue>
        <Title>Journal of the American Academy of Dermatology</Title>
        <ISOAbbreviation>J Am Acad Dermatol</ISOAbbreviation>
      </Journal>
      <ArticleTitle>Low-dose versus conventional-dose isotretinoin for moderate acne: a randomized controlled trial.</ArticleTitle>
      <ELocationID EIdType="doi" ValidYN="Y">${RCT_DOI}</ELocationID>
      <Abstract>
        <AbstractText Label="BACKGROUND" NlmCategory="BACKGROUND">Isotretinoin is the most effective treatment for severe acne, but relapse after low doses is debated.</AbstractText>
        <AbstractText Label="METHODS" NlmCategory="METHODS">We randomised 240 patients to 0.25 mg/kg or 0.5 mg/kg daily for 24 weeks.</AbstractText>
        <AbstractText Label="RESULTS" NlmCategory="RESULTS">Clearance was similar; relapse at one year was 18% vs 12% (P = 0.21).</AbstractText>
      </Abstract>
      <PublicationTypeList>
        <PublicationType UI="D016428">Journal Article</PublicationType>
        <PublicationType UI="D016449">Randomized Controlled Trial</PublicationType>
      </PublicationTypeList>
    </Article>
  </MedlineCitation>
  <PubmedData>
    <ArticleIdList>
      <ArticleId IdType="pubmed">31000001</ArticleId>
      <ArticleId IdType="doi">${RCT_DOI}</ArticleId>
    </ArticleIdList>
  </PubmedData>
</PubmedArticle>
<PubmedArticle>
  <MedlineCitation Status="MEDLINE" Owner="NLM">
    <PMID Version="1">31000002</PMID>
    <Article PubModel="Print">
      <Journal>
        <JournalIssue CitedMedium="Print"><Volume>183</Volume><PubDate><MedlineDate>2020 Nov-Dec</MedlineDate></PubDate></JournalIssue>
        <Title>British Journal of Dermatology</Title>
        <ISOAbbreviation>Br J Dermatol</ISOAbbreviation>
      </Journal>
      <ArticleTitle>Oral isotretinoin &amp; <i>Cutibacterium acnes</i> resistance: a systematic review and meta-analysis.</ArticleTitle>
      <Abstract>
        <AbstractText>Twelve trials with 2 105 participants were pooled. Resistance fell during treatment. Heterogeneity was high.</AbstractText>
      </Abstract>
      <PublicationTypeList>
        <PublicationType UI="D016428">Journal Article</PublicationType>
        <PublicationType UI="D017418">Meta-Analysis</PublicationType>
        <PublicationType UI="D000078182">Systematic Review</PublicationType>
        <PublicationType UI="D016454">Review</PublicationType>
      </PublicationTypeList>
    </Article>
  </MedlineCitation>
  <PubmedData>
    <ArticleIdList>
      <ArticleId IdType="pubmed">31000002</ArticleId>
      <ArticleId IdType="doi">10.1111/bjd.19001</ArticleId>
    </ArticleIdList>
  </PubmedData>
</PubmedArticle>
<PubmedArticle>
  <MedlineCitation Status="MEDLINE" Owner="NLM">
    <PMID Version="1">31000003</PMID>
    <Article PubModel="Print">
      <Journal>
        <JournalIssue CitedMedium="Print"><PubDate><Year>2024</Year></PubDate></JournalIssue>
        <Title>Journal of the European Academy of Dermatology and Venereology</Title>
      </Journal>
      <ArticleTitle>European evidence-based (S3) guideline for the treatment of acne.</ArticleTitle>
      <PublicationTypeList>
        <PublicationType UI="D016428">Journal Article</PublicationType>
        <PublicationType UI="D017065">Practice Guideline</PublicationType>
      </PublicationTypeList>
    </Article>
  </MedlineCitation>
  <PubmedData>
    <ArticleIdList>
      <ArticleId IdType="pubmed">31000003</ArticleId>
    </ArticleIdList>
  </PubmedData>
</PubmedArticle>
<PubmedArticle>
  <MedlineCitation Status="MEDLINE" Owner="NLM">
    <PMID Version="1">31000004</PMID>
    <Article PubModel="Electronic">
      <Journal>
        <JournalIssue CitedMedium="Internet"><PubDate><Year>2017</Year></PubDate></JournalIssue>
        <Title>JAAD Case Reports</Title>
      </Journal>
      <ArticleTitle>Benign intracranial hypertension after isotretinoin and doxycycline: a case report.</ArticleTitle>
      <Abstract>
        <AbstractText>A 19-year-old developed headache and papilloedema three weeks into combined treatment. Both drugs were stopped.</AbstractText>
      </Abstract>
      <PublicationTypeList>
        <PublicationType UI="D002363">Case Reports</PublicationType>
      </PublicationTypeList>
    </Article>
  </MedlineCitation>
  <PubmedData>
    <ArticleIdList>
      <ArticleId IdType="pubmed">31000004</ArticleId>
      <ArticleId IdType="doi">10.1016/j.jdcr.2017.01.004</ArticleId>
    </ArticleIdList>
  </PubmedData>
</PubmedArticle>
</PubmedArticleSet>`;

export const OPENALEX_WORKS = {
  meta: { count: 3, db_response_time_ms: 12, page: 1, per_page: 10 },
  results: [
    {
      id: "https://openalex.org/W2001",
      doi: `https://doi.org/${RCT_DOI}`,
      title: "Low-dose versus conventional-dose isotretinoin for moderate acne: a randomized controlled trial",
      display_name: "Low-dose versus conventional-dose isotretinoin for moderate acne: a randomized controlled trial",
      publication_year: 2019,
      type: "article",
      cited_by_count: 40,
      primary_location: { source: { display_name: "Journal of the American Academy of Dermatology" }, landing_page_url: `https://doi.org/${RCT_DOI}` },
      abstract_inverted_index: null,
    },
    {
      id: "https://openalex.org/W2002",
      doi: "https://doi.org/10.1111/bjd.20002",
      title: "Isotretinoin and depression: an update",
      display_name: "Isotretinoin and depression: an update",
      publication_year: 2021,
      type: "article",
      cited_by_count: 12,
      primary_location: { source: { display_name: "British Journal of Dermatology" }, landing_page_url: "https://doi.org/10.1111/bjd.20002" },
      abstract_inverted_index: { Isotretinoin: [0], has: [1], been: [2], linked: [3], to: [4, 9], "depression.": [5], Recent: [6], cohorts: [7], point: [8], no: [10], excess: [11], "risk.": [12] },
    },
    {
      id: "https://openalex.org/W2003",
      doi: null,
      title: "Depression risk in adolescents on isotretinoin: a population-based cohort study",
      display_name: "Depression risk in adolescents on isotretinoin: a population-based cohort study",
      publication_year: 2022,
      type: "article",
      cited_by_count: 3,
      primary_location: { source: { display_name: "JAMA Dermatology" }, landing_page_url: "https://example.org/works/w2003" },
      abstract_inverted_index: { We: [0], followed: [1], "12,000": [2], "adolescents.": [3] },
    },
  ],
};

export const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
export const xmlResponse = (xml: string, status = 200) => new Response(xml, { status, headers: { "Content-Type": "text/xml" } });

export interface LiteratureStubs {
  esearch?: () => Response | Promise<Response>;
  efetch?: () => Response | Promise<Response>;
  openalex?: () => Response | Promise<Response>;
}

/**
 * `fetch` answering as PubMed and OpenAlex would, by URL; a handler may be
 * replaced to make a source fail. Returns the mock, for looking at what was
 * requested. Call `vi.unstubAllGlobals()` afterwards.
 */
export function stubLiteratureFetch(stubs: LiteratureStubs = {}) {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/esearch.fcgi")) return stubs.esearch ? stubs.esearch() : jsonResponse(PUBMED_ESEARCH);
    if (url.includes("/efetch.fcgi")) return stubs.efetch ? stubs.efetch() : xmlResponse(PUBMED_EFETCH_XML);
    if (url.includes("api.openalex.org")) return stubs.openalex ? stubs.openalex() : jsonResponse(OPENALEX_WORKS);
    throw new Error(`unexpected request to ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The URLs `fetch` was asked for. */
export function requestedUrls(fetchMock: ReturnType<typeof stubLiteratureFetch>): string[] {
  return fetchMock.mock.calls.map(([input]) => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url));
}
