import { HOOGEVEEN_WIJKEN_PRESET } from "../data/hoogeveenMapData.js";
import { getEffectivePartySettings } from "./partySettingsService.js";

export interface WijkDistributionResult {
  topicsProcessed: number;
  topicsMatched: number;
  totalLinksCreated: number;
  perWijkCounts: Record<string, number>;
  updatedAt: string;
}

function normalizeSearchText(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesKeyword(haystackNormalized: string, keywordRaw: string): boolean {
  const kw = normalizeSearchText(keywordRaw);
  if (!kw || kw.length < 3) return false;
  const regex = new RegExp(`(?:^|\\s|-)${escapeRegExp(kw)}(?:$|\\s|-)`, "i");
  return regex.test(haystackNormalized);
}

const AMBIGUOUS_SINGLE_NAMES = new Set(["noord", "oost", "zuid", "west", "centrum"]);

/**
 * Builds the default search keyword list for a wijk/kern record, combining
 * explicit admin-configured keywords with its name and slug parts.
 */
export function getEffectiveWijkKeywords(wijk: any): string[] {
  const set = new Set<string>();
  const addClean = (s: unknown) => {
    if (typeof s !== "string") return;
    const t = s.trim();
    if (t.length >= 3) set.add(t);
  };

  const explicitKeywords: string[] = [];
  if (Array.isArray(wijk?.keywords)) {
    wijk.keywords.forEach((kw: unknown) => {
      if (typeof kw === "string" && kw.trim().length >= 3) {
        explicitKeywords.push(kw.trim());
      }
    });
  } else if (typeof wijk?.keywords === "string") {
    wijk.keywords.split(/[,;\n]+/).forEach((kw: string) => {
      if (kw.trim().length >= 3) {
        explicitKeywords.push(kw.trim());
      }
    });
  }

  const normalizedName = typeof wijk?.naam === "string" ? normalizeSearchText(wijk.naam) : "";
  if (normalizedName && !(AMBIGUOUS_SINGLE_NAMES.has(normalizedName) && explicitKeywords.length > 0)) {
    addClean(wijk?.naam);
  }
  if (typeof wijk?.naam === "string" && wijk.naam.includes("&")) {
    wijk.naam.split("&").forEach((part: string) => {
      if (!AMBIGUOUS_SINGLE_NAMES.has(normalizeSearchText(part))) addClean(part);
    });
  }
  if (typeof wijk?.naam === "string" && wijk.naam.includes(",")) {
    wijk.naam.split(",").forEach((part: string) => {
      if (!AMBIGUOUS_SINGLE_NAMES.has(normalizeSearchText(part))) addClean(part);
    });
  }
  explicitKeywords.forEach((kw) => addClean(kw));
  return Array.from(set);
}

/**
 * Matches free text (title, description, document titles or extracted PDF text)
 * against the active list of configured wijken & dorpen and returns matched wijk names + slugs.
 */
export function detectActiveWijkenInText(
  rawText: string,
  wijken: any[]
): Array<{ slug: string; naam: string }> {
  const haystack = normalizeSearchText(rawText);
  if (!haystack || !Array.isArray(wijken) || wijken.length === 0) return [];
  const matches: Array<{ slug: string; naam: string }> = [];
  for (const w of wijken) {
    const slug = String(w?.slug || w?.id || "").trim();
    const naam = String(w?.naam || slug).trim();
    if (!slug) continue;
    const keywords = getEffectiveWijkKeywords(w);
    if (keywords.some((kw) => matchesKeyword(haystack, kw))) {
      matches.push({ slug, naam });
    }
  }
  return matches;
}

function isExplicitNotubizTopic(topic: any): boolean {
  return (
    String(topic?.source || "").toLowerCase() === "notubiz" ||
    String(topic?.id || "").toLowerCase().startsWith("notubiz-")
  );
}

function isExplicitIbabsTopic(topic: any): boolean {
  return (
    String(topic?.source || "").toLowerCase() === "ibabs" ||
    String(topic?.municipality || "").toLowerCase() === "steenwijkerland"
  );
}

/**
 * Automatically distributes council agenda topics (from either iBabs or NotuBiz)
 * across configured wijken & dorpen using each wijk's name and custom keywords.
 * Mutates `db.councilAgendaTopics` (adding `wijkSlugs` / `wijkNames`) and `db.wijken`
 * (adding `linkedCouncilTopics` summary references for fast WijkDetail rendering).
 */
export function redistributeCouncilTopicsToWijken(
  db: any,
  options?: { activeProvider?: "ibabs" | "notubiz" | "all" }
): WijkDistributionResult {
  const wijken: any[] = Array.isArray(db?.wijken) ? db.wijken : [];
  const allTopics: any[] = Array.isArray(db?.councilAgendaTopics) ? db.councilAgendaTopics : [];

  let providerScope: "ibabs" | "notubiz" | "all" = options?.activeProvider || "all";
  if (!options?.activeProvider) {
    try {
      const settings = getEffectivePartySettings();
      providerScope = settings.councilProvider === "notubiz" ? "notubiz" : "ibabs";
    } catch {
      providerScope = "all";
    }
  }

  // Scope cleanly so Steenwijkerland iBabs topics never pollute Hoogeveen wijken and vice versa,
  // while still matching neutral topics (without an explicit conflicting source).
  const topics = allTopics.filter((t) => {
    if (!t) return false;
    if (providerScope === "notubiz") {
      return isExplicitNotubizTopic(t) || !isExplicitIbabsTopic(t);
    }
    if (providerScope === "ibabs") {
      return !isExplicitNotubizTopic(t);
    }
    return true;
  });

  const perWijkCounts: Record<string, number> = {};
  const wijkMatchedTopics: Record<string, any[]> = {};

  const compiledWijken = wijken.map((w) => {
    const slug = String(w.slug || w.id || "").trim();
    perWijkCounts[slug] = 0;
    wijkMatchedTopics[slug] = [];
    return {
      slug,
      naam: String(w.naam || slug),
      keywords: getEffectiveWijkKeywords(w),
    };
  });

  let topicsMatched = 0;
  let totalLinksCreated = 0;

  for (const topic of topics) {
    const parts: string[] = [
      topic.title || "",
      topic.description || "",
      topic.meetingTitle || "",
      topic.summary || "",
      topic.category || "",
      topic.dossierTitle || "",
    ];
    if (Array.isArray(topic.documents)) {
      for (const doc of topic.documents) {
        parts.push(doc?.title || "", doc?.fileName || "", doc?.extractedText || "");
      }
    }
    const haystack = normalizeSearchText(parts.join(" "));
    if (!haystack) {
      topic.wijkSlugs = Array.isArray(topic.manualWijkSlugs) ? [...topic.manualWijkSlugs] : [];
      continue;
    }

    const matchedSlugs = new Set<string>(
      Array.isArray(topic.manualWijkSlugs) ? topic.manualWijkSlugs : []
    );
    const matchedNames = new Set<string>();

    for (const cw of compiledWijken) {
      const hit =
        matchedSlugs.has(cw.slug) ||
        cw.keywords.some((kw) => matchesKeyword(haystack, kw));
      if (hit) {
        matchedSlugs.add(cw.slug);
        matchedNames.add(cw.naam);
        perWijkCounts[cw.slug] = (perWijkCounts[cw.slug] || 0) + 1;
        wijkMatchedTopics[cw.slug].push({
          id: topic.id,
          title: topic.title,
          meetingTitle: topic.meetingTitle || "",
          meetingDate: topic.meetingDate || "",
          source: topic.source || "council",
          sourceUrl: topic.sourceUrl || topic.meetingUrl || "",
          documentCount: Array.isArray(topic.documents) ? topic.documents.length : 0,
          assignedTo: topic.assignedTo || null,
          assignedToName: topic.assignedName || topic.assignedToName || null,
          documents: (Array.isArray(topic.documents) ? topic.documents : []).slice(0, 8).map((d: any) => {
            const rawUrl = String(d?.url || "");
            const localUrl = d?.localPath || (rawUrl.startsWith("/uploads/") ? rawUrl : "");
            return {
              id: d.id,
              title: d.title || d.fileName || "Document",
              localUrl,
              url: localUrl || rawUrl,
            };
          }),
        });
        totalLinksCreated++;
      }
    }

    topic.wijkSlugs = Array.from(matchedSlugs);
    topic.wijkNames = Array.from(matchedNames);
    if (topic.wijkSlugs.length > 0) {
      topicsMatched++;
    }
  }

  for (const w of wijken) {
    const slug = String(w.slug || w.id || "").trim();
    const matched = (wijkMatchedTopics[slug] || []).sort((a, b) =>
      String(b.meetingDate || "").localeCompare(String(a.meetingDate || ""))
    );
    w.linkedCouncilTopics = matched.slice(0, 80);
    w.councilTopicCount = matched.length;
  }

  return {
    topicsProcessed: topics.length,
    topicsMatched,
    totalLinksCreated,
    perWijkCounts,
    updatedAt: new Date().toISOString(),
  };
}

export interface ProvincialWijkDistributionResult {
  documentsProcessed: number;
  documentsMatched: number;
  totalLinksCreated: number;
  perWijkCounts: Record<string, number>;
  updatedAt: string;
}

/**
 * Distributes relevant saved provincial documents (e.g., Provincie Drenthe / Drents Parlement
 * or Provincie Overijssel) across configured db.wijken using each wijk's name and keywords.
 * Attaches clean summary links to `wijk.linkedProvincialDocuments` for WijkDetail rendering.
 */
export function distributeProvincialDocumentsToWijken(
  db: any,
  provincialDocs: any[],
  meta?: { provinceName?: string; provinceProvider?: string }
): ProvincialWijkDistributionResult {
  const wijken: any[] = Array.isArray(db?.wijken) ? db.wijken : [];
  const docs = Array.isArray(provincialDocs)
    ? provincialDocs.filter((d) => d && d.opslaan !== false)
    : [];

  const provinceName = String(meta?.provinceName || "Provincie").trim();
  const perWijkCounts: Record<string, number> = {};
  const wijkMatchedDocs: Record<string, any[]> = {};

  const compiledWijken = wijken.map((w) => {
    const slug = String(w.slug || w.id || "").trim();
    perWijkCounts[slug] = 0;
    wijkMatchedDocs[slug] = [];
    return {
      slug,
      naam: String(w.naam || slug),
      keywords: getEffectiveWijkKeywords(w),
    };
  });

  let documentsMatched = 0;
  let totalLinksCreated = 0;

  for (const doc of docs) {
    const parts: string[] = [
      doc.titel || doc.title || "",
      doc.agenda_punt || "",
      doc.meeting_titel || "",
      doc.reden || "",
      doc.wijk_of_kern || "",
    ];
    const haystack = normalizeSearchText(parts.join(" "));
    const preMatchedSlugs = new Set<string>(
      Array.isArray(doc.wijkSlugs) ? doc.wijkSlugs.map((s: any) => String(s || "").trim()) : []
    );

    const matchedSlugs = new Set<string>();
    const matchedNames = new Set<string>();

    for (const cw of compiledWijken) {
      const hit =
        preMatchedSlugs.has(cw.slug) ||
        (haystack ? cw.keywords.some((kw) => matchesKeyword(haystack, kw)) : false);
      if (hit) {
        matchedSlugs.add(cw.slug);
        matchedNames.add(cw.naam);
        perWijkCounts[cw.slug] = (perWijkCounts[cw.slug] || 0) + 1;
        wijkMatchedDocs[cw.slug].push({
          id: String(doc.id || doc.document_id || `${cw.slug}-${totalLinksCreated}`),
          title: String(doc.titel || doc.title || "Provinciaal document"),
          meetingTitle: String(doc.meeting_titel || ""),
          date: String(doc.datum || ""),
          gremium: String(doc.gremium_naam || `Provinciale Staten ${provinceName}`),
          documentType: String(doc.document_type || "Statenstuk"),
          provinceName,
          scope: String(doc.scope || `Lokaal`),
          localUrl: String(doc.lokaal_pad || ""),
          url: String(doc.lokaal_pad || doc.bron_url || doc.notubiz_url || ""),
        });
        totalLinksCreated++;
      }
    }

    if (matchedSlugs.size > 0) {
      doc.wijkSlugs = Array.from(matchedSlugs);
      doc.wijkNames = Array.from(matchedNames);
      doc.wijk_of_kern = Array.from(matchedNames).join(", ");
      documentsMatched++;
    }
  }

  for (const w of wijken) {
    const slug = String(w.slug || w.id || "").trim();
    const matched = (wijkMatchedDocs[slug] || []).sort((a, b) =>
      String(b.date || "").localeCompare(String(a.date || ""))
    );
    w.linkedProvincialDocuments = matched.slice(0, 60);
    w.provincialDocumentCount = matched.length;
  }

  return {
    documentsProcessed: docs.length,
    documentsMatched,
    totalLinksCreated,
    perWijkCounts,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Generates clean Wijk database entries from the official Hoogeveen CBS wijken & dorpen preset.
 */
export function buildHoogeveenWijkenRecords(): any[] {
  const now = new Date().toISOString();
  return HOOGEVEEN_WIJKEN_PRESET.map((preset, index) => ({
    id: preset.id,
    slug: preset.slug,
    naam: preset.naam,
    type: preset.type,
    gemeente: "Hoogeveen",
    bannerUrl: "",
    vertegenwoordiger: null,
    cbsWijkCode: preset.cbsWijkCode,
    beschrijving: preset.korteOmschrijving,
    speerpunten: [],
    keywords: preset.keywords,
    svgPath: preset.svgPath.d,
    order: index + 1,
    createdAt: now,
    updatedAt: now,
    linkedCouncilTopics: [],
    councilTopicCount: 0,
    linkedProvincialDocuments: [],
    provincialDocumentCount: 0,
  }));
}
