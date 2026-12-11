import { HOOGEVEEN_WIJKEN_PRESET } from "../data/hoogeveenMapData.js";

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
 * Automatically distributes council agenda topics (from either iBabs or NotuBiz)
 * across configured wijken & dorpen using each wijk's name and custom keywords.
 * Mutates `db.councilAgendaTopics` (adding `wijkSlugs` / `wijkNames`) and `db.wijken`
 * (adding `linkedCouncilTopics` summary references for fast WijkDetail rendering).
 */
export function redistributeCouncilTopicsToWijken(db: any): WijkDistributionResult {
  const wijken: any[] = Array.isArray(db?.wijken) ? db.wijken : [];
  const topics: any[] = Array.isArray(db?.councilAgendaTopics) ? db.councilAgendaTopics : [];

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
          documentCount: Array.isArray(topic.documents) ? topic.documents.length : 0,
          assignedTo: topic.assignedTo || null,
          documents: (Array.isArray(topic.documents) ? topic.documents : []).slice(0, 6).map((d: any) => ({
            id: d.id,
            title: d.title || d.fileName || "Document",
            url: d.localPath || d.url || "",
          })),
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
    w.linkedCouncilTopics = matched.slice(0, 40);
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
  }));
}
