import crypto from "node:crypto";
import {
  ensureRaadkijkerSchema,
  getRawSqliteDb,
  schedulePersist,
} from "./sqliteDatabase.js";
import {
  normalizeMunicipalityKey,
  normalizeRaadkijkerSourceUrl,
  resolveTargetMunicipalityName,
  type RaadkijkerMotionRow,
  type VotesSummary,
} from "./raadkijkerSyncService.js";
import {
  runMotieRadarClusteringInWorker,
  type WorkerClusteringStats,
  type WorkerLocalMatchResult,
  type WorkerLocalRefInput,
  type WorkerMotionInput,
} from "./workers/motieRadarWorker.js";
import {
  matchOtherPartiesForTopic,
  matchStandpuntenForTopic,
  type StandpuntBrandingContext,
} from "../lib/standpuntMatcher.js";
import {
  OTHER_PARTIES_MANIFESTOS,
  type OtherPartyManifesto,
} from "../data/otherPartiesPrograms.js";
import {
  getEffectiveOtherPartiesManifestos,
  getStandpuntBrandingContext,
} from "./partySettingsService.js";
import { getRawMetadata } from "./dossierManager.js";
import { getAllToezeggingenFromDb } from "./toezeggingenService.js";
import type { CouncilAgendaTopic } from "../types/council.js";

// ============================================================================
// MOTIE-RADAR 5-POORTS DETERMINISTISCHE BESLISBOOM (€0-MODEL)
// ============================================================================

export type PartyBlock =
  | "links_progressief"
  | "midden_christelijk"
  | "rechts_liberaal_conservatief"
  | "lokaal";

export type DirectionStatus = "positief" | "veto" | "richting_onduidelijk";

export type ThemeCategory = "brug_thema" | "kernthema" | "overig";

export type SteenwijkerlandStatus = "nieuw" | "mogelijk_behandeld" | "al_ingediend";

export interface MotieRadarConfig {
  periodMonths: number;
  minSupportPct: number;
  broadMultiFactionMinSupportPct: number;
  minMunicipalities: number;
  similarityThreshold: number;
  maxDocFreqRatio: number;
  customKeywords: string[];
  customVetoTerms: string[];
  weights: {
    programMatch: number;
    crossPartyBreadth: number;
    nationalTrend: number;
    ruralRelevance: number;
    localNovelty: number;
  };
}

export const DEFAULT_MOTIE_RADAR_CONFIG: MotieRadarConfig = {
  periodMonths: 12,
  minSupportPct: 80,
  broadMultiFactionMinSupportPct: 85,
  minMunicipalities: 3,
  similarityThreshold: 0.52,
  maxDocFreqRatio: 0.25,
  customKeywords: [],
  customVetoTerms: [],
  weights: {
    programMatch: 1.0,
    crossPartyBreadth: 1.0,
    nationalTrend: 1.0,
    ruralRelevance: 1.0,
    localNovelty: 1.0,
  },
};

export interface Gate2Result {
  passed: boolean;
  isBroad: boolean;
  supportPct: number;
  supportSource: "votes" | "textual_fallback" | "missing";
  fallbackLabel: string | null;
  factionsFor: string[];
  factionsAgainst: string[];
  blocksFor: PartyBlock[];
  hasLeftRightBridge: boolean;
  meetsMultiFactionBroadRule: boolean;
  breadthScore: number;
  reason: string;
}

export interface Gate4MatchedStandpunt {
  hoofdstukNr: number;
  standpuntNr: number;
  hoofdstukTitel: string;
  titel: string;
  stance: string;
  explanation: string;
}

export interface Gate4Result {
  excluded: boolean;
  directionStatus: DirectionStatus;
  themeCategory: ThemeCategory;
  matchedThemeLabels: string[];
  matchedVetoTopics: string[];
  matchedPositiveCues: string[];
  matchedNegativeCues: string[];
  matchedCustomKeywords: string[];
  matchedStandpunten: Gate4MatchedStandpunt[];
  programMatchScore: number;
  reason: string;
}

export interface LocalPartyOverlapItem {
  partyId: string;
  partyName: string;
  stance: string;
  summary: string;
  matchedKeywords: string[];
}

export interface ClusterDecisionTrace {
  targetMunicipality: string;
  gate1: {
    passed: boolean;
    periodMonths: number;
    motionCount: number;
    earliestDate: string | null;
    latestDate: string | null;
  };
  gate2: {
    passed: boolean;
    avgSupportPct: number;
    verifiedVoteMotionCount: number;
    textualFallbackMotionCount: number;
    leftRightBridgeMotionCount: number;
    blocksRepresented: PartyBlock[];
    breadthScore: number;
    fallbackNotes: string[];
  };
  gate3: {
    passed: boolean;
    municipalityCount: number;
    minMunicipalitiesRequired: number;
    avgIntraSimilarity: number;
    topTerms: string[];
    municipalities: Array<{
      code: string;
      name: string;
      province: string | null;
      population: number | null;
      isRuralSweetSpot: boolean;
      isTargetRegion: boolean;
    }>;
    ruralRelevanceScore: number;
    trendScore: number;
  };
  gate4: {
    passed: boolean;
    directionStatus: DirectionStatus;
    themeCategory: ThemeCategory;
    matchedThemeLabels: string[];
    matchedVetoTopics: string[];
    matchedPositiveCues: string[];
    matchedNegativeCues: string[];
    matchedCustomKeywords: string[];
    programMatchScore: number;
    reason: string;
  };
  gate5: {
    targetMunicipality: string;
    status: SteenwijkerlandStatus;
    highestSimilarity: number;
    matchCount: number;
    localNoveltyBonus: number;
  };
  scoreBreakdown: {
    programMatchScore: number;
    crossPartyBreadthScore: number;
    trendScore: number;
    ruralRelevanceScore: number;
    localNoveltyBonus: number;
    weightsApplied: MotieRadarConfig["weights"];
    totalScore: number;
  };
}

export interface RadarClusterRecord {
  id: string;
  canonicalTitle: string;
  themeCategory: ThemeCategory;
  directionStatus: DirectionStatus;
  matchedStandpunten: Gate4MatchedStandpunt[];
  localPartyOverlaps: LocalPartyOverlapItem[];
  municipalityCount: number;
  avgSupportPct: number;
  crossPartyBreadthScore: number;
  ruralRelevanceScore: number;
  programMatchScore: number;
  totalScore: number;
  steenwijkerlandStatus: SteenwijkerlandStatus;
  steenwijkerlandMatches: WorkerLocalMatchResult[];
  decisionTrace: ClusterDecisionTrace;
  representativeMotionId: string;
  motionIds: string[];
  computedAt: string;
}

export interface RecomputeMotieRadarResult {
  computedAt: string;
  targetMunicipality: string;
  config: MotieRadarConfig;
  scannedMotions: number;
  gate1Passed: number;
  gate2Passed: number;
  clustersBeforeGate4: number;
  clustersExcludedByVeto: number;
  clustersSaved: number;
  workerStats: WorkerClusteringStats;
  clusters: RadarClusterRecord[];
}

export interface MotieRadarEngineDeps {
  db?: any;
  persist?: () => void;
  targetMunicipality?: string;
  nowFn?: () => number;
  configOverride?: Partial<MotieRadarConfig>;
  branding?: StandpuntBrandingContext;
  otherPartiesManifestos?: OtherPartyManifesto[];
  localWebsiteRefs?: WorkerLocalRefInput[];
  workerTimeoutMs?: number;
}

// ============================================================================
// PARTY BLOCK CLASSIFICATION (POORT 2)
// ============================================================================

const LINKS_PROGRESSIEF_PATTERNS: RegExp[] = [
  /^gl$/i,
  /\bgroenlinks\b/i,
  /\bpvda\b/i,
  /\bpartij\s+van\s+de\s+arbeid\b/i,
  /\bgroenlinks[\s/-]*pvda\b/i,
  /\bgl[\s/-]*pvda\b/i,
  /\bpvda[\s/-]*gl\b/i,
  /^sp$/i,
  /\bsocialistische\s+partij\b/i,
  /\bpvdd\b/i,
  /\bpartij\s+voor\s+de\s+dieren\b/i,
  /\bbij1\b/i,
];

const MIDDEN_CHRISTELIJK_PATTERNS: RegExp[] = [
  /\bcda\b/i,
  /\bd66\b/i,
  /^cu$/i,
  /\bchristenunie\b/i,
  /\bvolt\b/i,
];

const RECHTS_LIBERAAL_CONSERVATIEF_PATTERNS: RegExp[] = [
  /\bvvd\b/i,
  /\bpvv\b/i,
  /\bbbb\b/i,
  /\bboerburgerbeweging\b/i,
  /\bja21\b/i,
  /\bsgp\b/i,
  /\bfvd\b/i,
  /\bforum\s+voor\s+democratie\b/i,
  /\bbvnl\b/i,
  /\bbelang\s+van\s+nederland\b/i,
];

export function classifyPartyBlock(rawPartyName: string): PartyBlock {
  const clean = String(rawPartyName || "").trim();
  if (!clean) return "lokaal";

  if (LINKS_PROGRESSIEF_PATTERNS.some((rx) => rx.test(clean))) {
    return "links_progressief";
  }
  if (RECHTS_LIBERAAL_CONSERVATIEF_PATTERNS.some((rx) => rx.test(clean))) {
    return "rechts_liberaal_conservatief";
  }
  if (MIDDEN_CHRISTELIJK_PATTERNS.some((rx) => rx.test(clean))) {
    return "midden_christelijk";
  }
  return "lokaal";
}

// ============================================================================
// POORT 1 — ACTUALITEIT & UITSLAG
// ============================================================================

export function isMotionRowType(rawType: string | null | undefined): boolean {
  const clean = String(rawType || "").trim().toLowerCase();
  if (!clean) return true;
  return clean === "motie" || clean === "motion" || clean.includes("motie") || clean.includes("motion");
}

export function isMotionRowAdopted(rawResult: string | null | undefined): boolean {
  const clean = String(rawResult || "").trim().toLowerCase();
  if (!clean) return false;
  if (
    clean.includes("verworpen") ||
    clean.includes("afgewezen") ||
    clean.includes("ingetrokken") ||
    clean.includes("rejected") ||
    clean.includes("withdrawn")
  ) {
    return false;
  }
  return (
    clean === "aangenomen" ||
    clean === "adopted" ||
    clean === "passed" ||
    clean === "accepted" ||
    clean.includes("aangenomen") ||
    clean.includes("adopted") ||
    clean.includes("unaniem") ||
    clean.includes("raadsbreed")
  );
}

export function evaluateGate1Motion(
  motion: Pick<RaadkijkerMotionRow, "type" | "result" | "meeting_date">,
  cutoffIsoDate: string
): boolean {
  if (!isMotionRowType(motion.type)) return false;
  if (!isMotionRowAdopted(motion.result)) return false;
  const date = String(motion.meeting_date || "").trim();
  if (!date || date < cutoffIsoDate) return false;
  return true;
}

// ============================================================================
// POORT 2 — RAADSBREDE STEUN (AANGESCHERPT)
// ============================================================================

function parseVotesSummary(raw: string | null | undefined): VotesSummary | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const votesFor = Number(parsed.votes_for ?? 0);
    const votesAgainst = Number(parsed.votes_against ?? 0);
    const votesAbstain = Number(parsed.votes_abstain ?? 0);
    if (!Number.isFinite(votesFor) || !Number.isFinite(votesAgainst)) return null;
    return {
      votes_for: Math.max(0, votesFor),
      votes_against: Math.max(0, votesAgainst),
      votes_abstain: Math.max(0, Number.isFinite(votesAbstain) ? votesAbstain : 0),
      parties_for:
        parsed.parties_for && typeof parsed.parties_for === "object" ? parsed.parties_for : {},
      parties_against:
        parsed.parties_against && typeof parsed.parties_against === "object"
          ? parsed.parties_against
          : {},
    };
  } catch {
    return null;
  }
}

export function evaluateGate2Support(
  motion: Pick<RaadkijkerMotionRow, "title" | "summary_text" | "result" | "votes_summary_json">,
  config: Pick<MotieRadarConfig, "minSupportPct" | "broadMultiFactionMinSupportPct"> = DEFAULT_MOTIE_RADAR_CONFIG
): Gate2Result {
  const votes = parseVotesSummary(motion.votes_summary_json);

  if (votes && votes.votes_for + votes.votes_against > 0) {
    const totalCast = votes.votes_for + votes.votes_against;
    const supportPct = Number(((votes.votes_for / totalCast) * 100).toFixed(1));

    const factionsFor = Object.entries(votes.parties_for || {})
      .filter(([name, cnt]) => Number(cnt) > 0 && name.trim() && name.trim().toLowerCase() !== "onbekend")
      .map(([name]) => name.trim());
    const factionsAgainst = Object.entries(votes.parties_against || {})
      .filter(([name, cnt]) => Number(cnt) > 0 && name.trim() && name.trim().toLowerCase() !== "onbekend")
      .map(([name]) => name.trim());

    const blocksSet = new Set<PartyBlock>(factionsFor.map((f) => classifyPartyBlock(f)));
    const blocksFor = Array.from(blocksSet);

    const hasLeftRightBridge =
      blocksSet.has("links_progressief") && blocksSet.has("rechts_liberaal_conservatief");
    const meetsMultiFactionBroadRule =
      factionsFor.length >= 3 &&
      blocksSet.size >= 2 &&
      supportPct >= config.broadMultiFactionMinSupportPct;

    const isBroad =
      supportPct >= config.minSupportPct && (hasLeftRightBridge || meetsMultiFactionBroadRule);

    let breadthScore = 0;
    if (isBroad) {
      // Base 14 + up to 5 for support above threshold + up to 4 for left-right bridge + up to 2 for >=3 blocks
      const supportBonus = Math.min(5, Math.max(0, (supportPct - config.minSupportPct) / 4));
      const bridgeBonus = hasLeftRightBridge ? 4 : 1.5;
      const diversityBonus = Math.min(2, Math.max(0, blocksSet.size - 1));
      breadthScore = Number(Math.min(25, 14 + supportBonus + bridgeBonus + diversityBonus).toFixed(1));
    }

    const reason = isBroad
      ? hasLeftRightBridge
        ? `Raadsbreed geverifieerd (${supportPct}% voor; brug tussen links-progressief en rechts-liberaal/conservatief over ${factionsFor.length} fracties).`
        : `Raadsbreed geverifieerd (${supportPct}% voor over ${factionsFor.length} fracties uit ${blocksSet.size} verschillende blokken).`
      : supportPct < config.minSupportPct
        ? `Onvoldoende steun (${supportPct}% voor; minimum is ${config.minSupportPct}%).`
        : `Geen aantoonbare raadsbrede brug (${factionsFor.length} fracties voor in ${blocksSet.size} blok(ken) zonder links-rechts brug of ≥3 fracties met ≥${config.broadMultiFactionMinSupportPct}%).`;

    return {
      passed: isBroad,
      isBroad,
      supportPct,
      supportSource: "votes",
      fallbackLabel: null,
      factionsFor,
      factionsAgainst,
      blocksFor,
      hasLeftRightBridge,
      meetsMultiFactionBroadRule,
      breadthScore,
      reason,
    };
  }

  // Fallback when vote breakdown is missing: allow adopted motion ONLY if title/summary/result mentions 'unaniem' or 'raadsbreed'
  const combinedText = `${motion.result || ""} ${motion.title || ""} ${motion.summary_text || ""}`.toLowerCase();
  const hasTextualBroadCue = /\b(unaniem|unanieme|raadsbreed|raadsbrede)\b/i.test(combinedText);

  if (isMotionRowAdopted(motion.result) && hasTextualBroadCue) {
    const fallbackLabel = "Stemdata ontbreekt — tekstueel raadsbreed";
    return {
      passed: true,
      isBroad: true,
      supportPct: 85,
      supportSource: "textual_fallback",
      fallbackLabel,
      factionsFor: [],
      factionsAgainst: [],
      blocksFor: [],
      hasLeftRightBridge: false,
      meetsMultiFactionBroadRule: false,
      breadthScore: 10, // Lower certainty score than verified roll-call/party votes
      reason: `${fallbackLabel} (aangenomen motie met expliciete vermelding 'unaniem'/'raadsbreed').`,
    };
  }

  return {
    passed: false,
    isBroad: false,
    supportPct: 0,
    supportSource: "missing",
    fallbackLabel: null,
    factionsFor: [],
    factionsAgainst: [],
    blocksFor: [],
    hasLeftRightBridge: false,
    meetsMultiFactionBroadRule: false,
    breadthScore: 0,
    reason: "Stemdata ontbreekt en titel/samenvatting bevat geen vermelding van 'unaniem' of 'raadsbreed'.",
  };
}

// ============================================================================
// POORT 3 — PLATTELANDS- & REGIOBONUS
// ============================================================================

const TARGET_RURAL_PROVINCES = new Set([
  "overijssel",
  "drenthe",
  "friesland",
  "fryslan",
  "flevoland",
  "gelderland",
]);

function normalizeProvince(raw: string | null | undefined): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function isRuralSweetSpotPopulation(population: number | null | undefined): boolean {
  return typeof population === "number" && Number.isFinite(population) && population >= 20_000 && population <= 75_000;
}

export function isTargetRuralProvince(province: string | null | undefined): boolean {
  const norm = normalizeProvince(province);
  return norm.length > 0 && TARGET_RURAL_PROVINCES.has(norm);
}

// ============================================================================
// POORT 4 — STANDPUNTEN-, RICHTING- & LOKALE HAALBAARHEIDSCHECK
// ============================================================================

const STOPPEN_AFSCHAFFEN_MULTIWORD_CUES = [
  "niet invoeren",
  "niet verhogen",
  "niet verplichten",
  "niet uitbreiden",
  "niet plaatsen",
  "geen verplichte",
  "geen nieuw",
  "geen nieuwe",
  "geen betaald parkeren",
  "geen windturbines",
  "geen windmolens",
  "geen zonnevelden",
  "geen diftar",
  "geen azc",
  "geen ozb-verhoging",
  "geen ozb verhoging",
  "stoppen met",
  "afzien van",
];

const STOPPEN_AFSCHAFFEN_SINGLE_CUES = [
  "afschaffen",
  "afschaffing",
  "stoppen",
  "stopzetten",
  "geen",
  "weren",
  "intrekken",
  "tegen",
  "beeindigen",
  "verlagen",
  "verlaging",
  "schrappen",
  "voorkomen",
  "behoud",
  "behouden",
  "beschermen",
  "terugdraaien",
  "bevriezen",
  "pauzeren",
  "uitstellen",
  "verbieden",
];

const INVOEREN_VERSTERKEN_MULTIWORD_CUES = [
  "aansluiten bij",
  "handhaven van",
  "ozb verhogen",
  "ozb-verhoging",
  "invoering van",
  "realisatie van",
  "uitbreiding van",
];

const INVOEREN_VERSTERKEN_SINGLE_CUES = [
  "invoeren",
  "invoering",
  "realiseren",
  "realisatie",
  "uitbreiden",
  "uitbreiding",
  "verplichten",
  "verplicht",
  "verplichting",
  "instellen",
  "stimuleren",
  "uitvoeren",
  "verhogen",
  "verhoging",
  "plaatsen",
  "oprichten",
  "aanleggen",
  "versnellen",
  "verruimen",
];

interface VetoTopicRule {
  label: string;
  patterns: RegExp[];
  /** Optional context requirement (e.g. 'betaald parkeren' i.c.m. natuur/recreatie/centrum) */
  contextPattern?: RegExp;
  /** True only when the term itself inherently encodes an 'invoeren/verhogen' direction (e.g. 'ozb verhogen', 'nieuw azc') */
  inherentlyProImplementation?: boolean;
}

const DEFAULT_VETO_TOPIC_RULES: VetoTopicRule[] = [
  { label: "windturbine/windmolen", patterns: [/\bwindturbines?\b/i, /\bwindmolens?\b/i, /\bwindpark(?:en)?\b/i] },
  { label: "zonneveld/zonnepark", patterns: [/\bzonneveld(?:en)?\b/i, /\bzonnepark(?:en)?\b/i, /\bzonneweide[ns]?\b/i] },
  { label: "biomassacentrale", patterns: [/\bbiomassacentrale[ns]?\b/i, /\bbiomassa[\s-]?installatie\b/i] },
  { label: "stookverbod/houtkachelverbod", patterns: [/\bstookverbod\b/i, /\bhoutkachelverbod\b/i, /\bhoutstookverbod\b/i] },
  { label: "verplichte warmtepomp", patterns: [/\bverplichte?\s+warmtepomp(?:en)?\b/i, /\bwarmtepompplicht\b/i] },
  { label: "van het gas af", patterns: [/\bvan\s+het\s+gas\s+af\b/i, /\baardgasvrij\s+verplicht/i, /\bverplicht\s+aardgasvrij\b/i] },
  { label: "zero-emissie/milieuzone", patterns: [/\bzero[\s-]?emissie(?:zone)?s?\b/i, /\bmilieuzone[ns]?\b/i] },
  { label: "diftar", patterns: [/\bdiftar\b/i, /\bgedifferentieerd\s+afvaltarief\b/i] },
  { label: "afvalboete", patterns: [/\bafvalboete[ns]?\b/i, /\bboete\s+afvalscheiding\b/i] },
  {
    label: "betaald parkeren (natuur/recreatie/centrum)",
    patterns: [/\bbetaald\s+parkeren\b/i, /\bparkeertarief\b/i, /\bparkeergeld\b/i],
    contextPattern: /\b(natuur|recreatie|centrum|binnenstad|dorp|bos|park|water|toerism|invoeren|uitbreiden|instellen)\b/i,
  },
  {
    label: "OZB verhogen",
    patterns: [/\bozb[\s-]*(?:verhogen|verhoging)\b/i, /\bverhoging\s+(?:van\s+de\s+)?ozb\b/i],
    inherentlyProImplementation: true,
  },
  { label: "SDG / Sustainable Development Goals", patterns: [/\bsdgs?\b/i, /\bsustainable\s+development\s+goals\b/i, /\bglobal\s+goals\b/i] },
  { label: "regenbooggemeente/regenboogzebrapad", patterns: [/\bregenbooggemeente\b/i, /\bregenboogzebrapad\b/i, /\bregenboogvlag\b/i] },
  { label: "diversiteitsquota/diversiteitsbeleid", patterns: [/\bdiversiteitsquota\b/i, /\bdiversiteitsbeleid\b/i, /\binclusiequota\b/i] },
  { label: "spreidingswet", patterns: [/\bspreidingswet\b/i] },
  { label: "nieuw AZC / noodopvang asiel", patterns: [/\bnieuw\s+azc\b/i, /\bnoodopvang\s+asiel(?:zoekers)?\b/i, /\basielzoekerscentrum\b/i, /\bazc\b/i] },
  { label: "voorrang statushouders", patterns: [/\bvoorrang\s+(?:voor\s+)?statushouders\b/i, /\bhuisvestingsvoorrang\s+statushouders\b/i] },
];

interface ThemeRule {
  id: string;
  label: string;
  category: "brug_thema" | "kernthema";
  keywords: string[];
}

const THEME_RULES: ThemeRule[] = [
  // Categorie 1 — Raadsbrede Brug-thema's (+30 basispunten)
  {
    id: "brug_toegankelijkheid",
    label: "Toegankelijkheid & geen digitaliseringsdwang",
    category: "brug_thema",
    keywords: [
      "fysiek loket",
      "telefonische bereikbaarheid",
      "contant geld",
      "papieren post",
      "begrijpelijke taal",
      "laaggeletterd",
      "digitaliseringsdwang",
      "digitaal niet verplicht",
      "balie",
      "gemeentehuis bereikbaar",
      "ouderen bereikbaar",
      "toegankelijkheid",
      "klare taal",
    ],
  },
  {
    id: "brug_voorzieningen_ov",
    label: "Voorzieningen & plattelands-OV",
    category: "brug_thema",
    keywords: [
      "dorpshuis",
      "dorpshuizen",
      "bibliotheek",
      "zwembad",
      "pinautomaat",
      "geldautomaat",
      "huisarts",
      "tandarts",
      "buurtbus",
      "kleinschalig ov",
      "openbaar vervoer",
      "plattelands-ov",
      "leerlingenvervoer",
      "buslijn",
      "bereikbaarheid dorpen",
      "voorzieningen kernen",
    ],
  },
  {
    id: "brug_wonen_doorstroming",
    label: "Wonen & doorstroming",
    category: "brug_thema",
    keywords: [
      "starters",
      "starterswoning",
      "seniorenwoning",
      "levensloopbestendig",
      "mantelzorgwoning",
      "pre-mantelzorgwoning",
      "woningsplitsing",
      "erfdelen",
      "koopstart",
      "voorrang eigen inwoners",
      "eigen inwoners",
      "lokale binding",
      "doorstroming",
      "jongerenwoning",
      "tiny house",
      "flexwoning",
    ],
  },
  {
    id: "brug_zorg_zonder_bureaucratie",
    label: "Zorg zonder bureaucratie",
    category: "brug_thema",
    keywords: [
      "wmo",
      "hulpmiddelen",
      "scootmobiel",
      "keukentafelgesprek",
      "vereenvoudiging aanvraag",
      "mantelzorg",
      "mantelzorgondersteuning",
      "jeugdzorg",
      "huishoudelijke hulp",
      "eenzaamheid",
      "bureaucratie zorg",
      "regeldruk zorg",
      "indicatiestelling",
    ],
  },
  {
    id: "brug_leefomgeving_veiligheid",
    label: "Praktische leefomgeving & veiligheid",
    category: "brug_thema",
    keywords: [
      "verkeersveiligheid",
      "schoolroutes",
      "veilige schoolroute",
      "30 km",
      "fietspaden",
      "fietspad",
      "openbare verlichting",
      "straatverlichting",
      "onderhoud groen",
      "onderhoud wegen",
      "stoepen",
      "speelplekken",
      "speeltuin",
      "hondenlosloopgebied",
      "afvaldumping",
      "zwerfafval",
      "ouderenbankjes",
      "zitbankjes",
      "openbaar toilet",
    ],
  },
  {
    id: "brug_verenigingen_mkb",
    label: "Verenigingen & lokaal MKB",
    category: "brug_thema",
    keywords: [
      "sportvereniging",
      "sportverenigingen",
      "vrijwilligers",
      "evenementenvergunning",
      "regeldruk",
      "lokale aanbesteding",
      "lokale ondernemers",
      "lokaal mkb",
      "mkb",
      "dorpsfeest",
      "muziekvereniging",
      "cultuurvereniging",
      "verenigingsleven",
      "buurtvereniging",
    ],
  },
  {
    id: "brug_privacy_transparantie",
    label: "Privacy & transparantie",
    category: "brug_thema",
    keywords: [
      "raadsstukken",
      "burgerparticipatie",
      "inwonersparticipatie",
      "dorpsraad",
      "dorpsraden",
      "wijkraad",
      "openbaarheid",
      "woo",
      "dataminimalisatie",
      "cameratoezicht",
      "privacy",
      "transparantie",
      "inspraak",
    ],
  },
  // Categorie 2 — Profilerende Kernthema's (+20 basispunten)
  {
    id: "kern_financien_lasten",
    label: "Financiën & lasten",
    category: "kernthema",
    keywords: [
      "geen ozb",
      "ozb verlagen",
      "ozb niet verhogen",
      "lastenverlichting",
      "lagere lasten",
      "woonlasten",
      "kostendekkendheid leges",
      "leges verlagen",
      "afvalstoffenheffing",
      "zuinig bestuur",
      "kerntaken",
      "begrotingsdiscipline",
      "diftar afschaffen",
      "gratis parkeren",
    ],
  },
  {
    id: "kern_lokale_binding_boeren",
    label: "Lokale binding & boeren",
    category: "kernthema",
    keywords: [
      "boeren",
      "agrariers",
      "agrarisch",
      "platteland",
      "kernenbeleid",
      "buitengebied",
      "voedselproductie",
      "geen onteigening",
      "landbouw",
      "veehouderij",
      "stikstof",
    ],
  },
  {
    id: "kern_erfgoed_democratie",
    label: "Erfgoed & lokale democratie",
    category: "kernthema",
    keywords: [
      "bindend referendum",
      "referendum",
      "volksraadpleging",
      "monumenten",
      "erfgoed",
      "tradities",
      "kernenidentiteit",
      "dorpsidentiteit",
      "streektaal",
      "lokale democratie",
      "gemeentelijke autonomie",
    ],
  },
];

function normalizeForRuleMatching(text: string): string {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findMatchingCues(normalizedText: string): {
  stopCues: string[];
  implementCues: string[];
} {
  const stopCues: string[] = [];
  const implementCues: string[] = [];

  // 1. Check multi-word stop/negation phrases FIRST and mask them so single-word
  //    implement cues inside 'niet invoeren' or 'geen verplichte' never fire falsely!
  let maskedText = normalizedText;
  for (const phrase of STOPPEN_AFSCHAFFEN_MULTIWORD_CUES) {
    const rx = new RegExp(`\\b${escapeRegExp(phrase)}\\b`, "gi");
    if (rx.test(maskedText)) {
      stopCues.push(phrase);
      maskedText = maskedText.replace(rx, " ");
    }
  }

  for (const word of STOPPEN_AFSCHAFFEN_SINGLE_CUES) {
    const rx = new RegExp(`\\b${escapeRegExp(word)}\\b`, "i");
    if (rx.test(maskedText)) {
      stopCues.push(word);
    }
  }

  for (const phrase of INVOEREN_VERSTERKEN_MULTIWORD_CUES) {
    const rx = new RegExp(`\\b${escapeRegExp(phrase)}\\b`, "i");
    if (rx.test(maskedText)) {
      implementCues.push(phrase);
    }
  }

  for (const word of INVOEREN_VERSTERKEN_SINGLE_CUES) {
    const rx = new RegExp(`\\b${escapeRegExp(word)}\\b`, "i");
    if (rx.test(maskedText)) {
      implementCues.push(word);
    }
  }

  return { stopCues, implementCues };
}

export function evaluateGate4DirectionAndThemes(params: {
  title: string;
  combinedText: string;
  config?: Pick<MotieRadarConfig, "customKeywords" | "customVetoTerms">;
  branding?: StandpuntBrandingContext;
}): Gate4Result {
  const config = params.config ?? DEFAULT_MOTIE_RADAR_CONFIG;
  const normTitle = normalizeForRuleMatching(params.title);
  const normCombined = normalizeForRuleMatching(params.combinedText);

  // 1. Check veto topics (built-in + customVetoTerms)
  const matchedVetoTopics: string[] = [];
  let hasInherentImplementationVeto = false;

  for (const rule of DEFAULT_VETO_TOPIC_RULES) {
    const hit = rule.patterns.some((rx) => rx.test(normCombined));
    if (!hit) continue;
    if (rule.contextPattern && !rule.contextPattern.test(normCombined)) continue;
    matchedVetoTopics.push(rule.label);
    if (rule.inherentlyProImplementation) {
      hasInherentImplementationVeto = true;
    }
  }

  for (const rawCustomVeto of config.customVetoTerms || []) {
    const clean = normalizeForRuleMatching(rawCustomVeto);
    if (clean.length < 2) continue;
    const rx = new RegExp(`\\b${escapeRegExp(clean)}`, "i");
    if (rx.test(normCombined)) {
      matchedVetoTopics.push(`Aangepast veto: ${rawCustomVeto.trim()}`);
    }
  }

  // 2. Direction detection (prefer title cues first, then combined text cues)
  const titleCues = findMatchingCues(normTitle);
  const fullCues = findMatchingCues(normCombined);

  const stopCues = Array.from(new Set([...titleCues.stopCues, ...fullCues.stopCues]));
  const implementCues = Array.from(
    new Set([...titleCues.implementCues, ...fullCues.implementCues])
  );

  let directionStatus: DirectionStatus = "positief";
  let excluded = false;
  let directionReason = "Geen veto-onderwerp aangetroffen; richting verenigbaar met fractielijn.";
  let directionScoreDelta = 0;

  if (matchedVetoTopics.length > 0) {
    const titleHasStop = titleCues.stopCues.length > 0;
    const titleHasImplement = titleCues.implementCues.length > 0;
    const anyStop = stopCues.length > 0;
    const anyImplement = implementCues.length > 0 || hasInherentImplementationVeto;

    if (titleHasStop && !titleHasImplement) {
      // Explicitly stopping/abolishing a veto topic -> POSITIVE alignment!
      directionStatus = "positief";
      directionScoreDelta = 12;
      directionReason = `Veto-onderwerp (${matchedVetoTopics.join(", ")}) met duidelijke stoppen/afschaffen-richting (${stopCues.slice(0, 3).join(", ")}) -> sluit positief aan bij fractielijn.`;
    } else if (titleHasImplement && !titleHasStop) {
      directionStatus = "veto";
      excluded = true;
      directionReason = `Uitgesloten door veto: invoeren/versterken (${implementCues.slice(0, 3).join(", ")}) van veto-onderwerp (${matchedVetoTopics.join(", ")}).`;
    } else if (anyStop && !anyImplement) {
      directionStatus = "positief";
      directionScoreDelta = 10;
      directionReason = `Veto-onderwerp (${matchedVetoTopics.join(", ")}) met stoppen/afschaffen-richting (${stopCues.slice(0, 3).join(", ")}) -> positief beoordeeld.`;
    } else if (anyImplement && !anyStop) {
      directionStatus = "veto";
      excluded = true;
      directionReason = `Uitgesloten door veto: invoeren/versterken (${implementCues.slice(0, 3).join(", ") || "impliciet"}) van veto-onderwerp (${matchedVetoTopics.join(", ")}).`;
    } else {
      // Bare veto topic without clear direction (e.g. 'Motie diftar') or conflicting cues -> flag for review
      directionStatus = "richting_onduidelijk";
      excluded = false;
      directionScoreDelta = -15;
      directionReason = `Richting onduidelijk bij gevoelig onderwerp (${matchedVetoTopics.join(", ")}) — controleer eerst de volledige motietekst voordat fractiestandpunt wordt ingenomen.`;
    }
  }

  // 3. Theme category matching (Bridge +30 vs Core +20)
  const matchedBridgeLabels: string[] = [];
  const matchedCoreLabels: string[] = [];

  for (const rule of THEME_RULES) {
    const matched = rule.keywords.some((kw) => {
      const normKw = normalizeForRuleMatching(kw);
      return normCombined.includes(normKw);
    });
    if (matched) {
      if (rule.category === "brug_thema") matchedBridgeLabels.push(rule.label);
      else matchedCoreLabels.push(rule.label);
    }
  }

  let themeCategory: ThemeCategory = "overig";
  let baseThemeScore = 5;
  if (matchedBridgeLabels.length > 0) {
    themeCategory = "brug_thema";
    baseThemeScore = 30;
  } else if (matchedCoreLabels.length > 0) {
    themeCategory = "kernthema";
    baseThemeScore = 20;
  }

  const matchedThemeLabels = [...matchedBridgeLabels, ...matchedCoreLabels];

  // 4. Custom keywords bonus
  const matchedCustomKeywords: string[] = [];
  for (const rawKw of config.customKeywords || []) {
    const clean = normalizeForRuleMatching(rawKw);
    if (clean.length < 2) continue;
    if (normCombined.includes(clean)) {
      matchedCustomKeywords.push(rawKw.trim());
    }
  }
  const customKeywordBonus = Math.min(10, matchedCustomKeywords.length * 5);

  // 5. Match against official party program via standpuntMatcher.ts
  const syntheticTopic: CouncilAgendaTopic = {
    id: "motie-radar-synthetic",
    title: params.title,
    summary: params.combinedText.slice(0, 1200),
    category: matchedThemeLabels[0] || "Algemeen",
    meetingDate: "",
    meetingType: "Raadsvergadering",
    status: "Geagendeerd",
    documents: [],
  };

  let matchedStandpunten: Gate4MatchedStandpunt[] = [];
  try {
    const spResult = matchStandpuntenForTopic(syntheticTopic, params.branding);
    matchedStandpunten = (spResult.matched || []).slice(0, 6).map((m) => ({
      hoofdstukNr: m.hoofdstukNr,
      standpuntNr: m.standpuntNr,
      hoofdstukTitel: m.hoofdstukTitel,
      titel: m.standpuntTitel,
      stance: m.stance,
      explanation: m.explanation,
    }));
  } catch {
    matchedStandpunten = [];
  }

  const standpuntBonus = Math.min(10, matchedStandpunten.length * 3.5);
  const rawProgramScore = baseThemeScore + standpuntBonus + customKeywordBonus + directionScoreDelta;
  const programMatchScore = excluded ? 0 : Number(Math.max(0, Math.min(45, rawProgramScore)).toFixed(1));

  return {
    excluded,
    directionStatus,
    themeCategory,
    matchedThemeLabels,
    matchedVetoTopics,
    matchedPositiveCues: stopCues,
    matchedNegativeCues: implementCues,
    matchedCustomKeywords,
    matchedStandpunten,
    programMatchScore,
    reason: directionReason,
  };
}

export function matchLocalPartyOverlaps(params: {
  title: string;
  combinedText: string;
  manifestos?: OtherPartyManifesto[];
}): LocalPartyOverlapItem[] {
  let activeManifestos = params.manifestos;
  if (!activeManifestos) {
    try {
      activeManifestos = getEffectiveOtherPartiesManifestos();
    } catch {
      activeManifestos = OTHER_PARTIES_MANIFESTOS;
    }
  }
  if (!Array.isArray(activeManifestos) || activeManifestos.length === 0) {
    return [];
  }

  const syntheticTopic: CouncilAgendaTopic = {
    id: "motie-radar-overlap",
    title: params.title,
    summary: params.combinedText.slice(0, 1200),
    category: "Motie-Radar",
    meetingDate: "",
    meetingType: "Raadsvergadering",
    status: "Geagendeerd",
    documents: [],
  };

  try {
    const rawStances = matchOtherPartiesForTopic(syntheticTopic, activeManifestos);
    return rawStances
      .filter((item) => item.stance && item.stance !== "geen" && item.stance !== "neutraal")
      .map((item) => ({
        partyId: item.partyId,
        partyName: item.partyName,
        stance: item.stance,
        summary: item.summary || item.relevantPassage || "",
        matchedKeywords: Array.isArray(item.matchedKeywords) ? item.matchedKeywords.slice(0, 6) : [],
      }));
  } catch {
    return [];
  }
}

// ============================================================================
// CONFIG PERSISTENCE (rk_radar_config)
// ============================================================================

function sanitizeStringArray(raw: unknown, maxItems = 50, maxLen = 80): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = String(item ?? "").trim().slice(0, maxLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function clampNum(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizeMotieRadarConfig(
  raw: Partial<MotieRadarConfig> | null | undefined,
  base: MotieRadarConfig = DEFAULT_MOTIE_RADAR_CONFIG
): MotieRadarConfig {
  const input = raw || {};
  const w = (input.weights || {}) as Partial<MotieRadarConfig["weights"]>;
  return {
    periodMonths: Math.round(clampNum(input.periodMonths, base.periodMonths, 1, 36)),
    minSupportPct: Number(clampNum(input.minSupportPct, base.minSupportPct, 50, 100).toFixed(1)),
    broadMultiFactionMinSupportPct: Number(
      clampNum(
        input.broadMultiFactionMinSupportPct,
        base.broadMultiFactionMinSupportPct,
        55,
        100
      ).toFixed(1)
    ),
    minMunicipalities: Math.round(clampNum(input.minMunicipalities, base.minMunicipalities, 2, 25)),
    similarityThreshold: Number(
      clampNum(input.similarityThreshold, base.similarityThreshold, 0.25, 0.92).toFixed(2)
    ),
    maxDocFreqRatio: Number(
      clampNum(input.maxDocFreqRatio, base.maxDocFreqRatio, 0.1, 0.6).toFixed(2)
    ),
    customKeywords:
      input.customKeywords !== undefined
        ? sanitizeStringArray(input.customKeywords)
        : [...base.customKeywords],
    customVetoTerms:
      input.customVetoTerms !== undefined
        ? sanitizeStringArray(input.customVetoTerms)
        : [...base.customVetoTerms],
    weights: {
      programMatch: Number(clampNum(w.programMatch, base.weights.programMatch, 0, 3).toFixed(2)),
      crossPartyBreadth: Number(
        clampNum(w.crossPartyBreadth, base.weights.crossPartyBreadth, 0, 3).toFixed(2)
      ),
      nationalTrend: Number(clampNum(w.nationalTrend, base.weights.nationalTrend, 0, 3).toFixed(2)),
      ruralRelevance: Number(
        clampNum(w.ruralRelevance, base.weights.ruralRelevance, 0, 3).toFixed(2)
      ),
      localNovelty: Number(clampNum(w.localNovelty, base.weights.localNovelty, 0, 3).toFixed(2)),
    },
  };
}

function queryRows<T = Record<string, any>>(db: any, sql: string, params: any[] = []): T[] {
  const res = db.exec(sql, params);
  if (!res || res.length === 0) return [];
  const { columns, values } = res[0];
  return values.map((vals: any[]) => {
    const obj: Record<string, any> = {};
    for (let i = 0; i < columns.length; i++) {
      obj[columns[i]] = vals[i];
    }
    return obj as T;
  });
}

function resolveDb(deps?: MotieRadarEngineDeps): { db: any; persist: () => void } {
  const db = deps?.db || getRawSqliteDb();
  if (!db) {
    throw new Error("SQLite database is nog niet geïnitialiseerd.");
  }
  ensureRaadkijkerSchema(db);
  const persist = deps?.persist ?? (deps?.db ? () => {} : schedulePersist);
  return { db, persist };
}

export function getMotieRadarConfig(deps?: MotieRadarEngineDeps): {
  config: MotieRadarConfig;
  updatedAt: string | null;
} {
  const { db } = resolveDb(deps);
  const rows = queryRows<{ config_json: string; updated_at: string }>(
    db,
    "SELECT config_json, updated_at FROM rk_radar_config WHERE id = 1 LIMIT 1"
  );
  if (rows.length === 0) {
    return { config: { ...DEFAULT_MOTIE_RADAR_CONFIG, weights: { ...DEFAULT_MOTIE_RADAR_CONFIG.weights } }, updatedAt: null };
  }
  try {
    const parsed = JSON.parse(rows[0].config_json);
    return {
      config: normalizeMotieRadarConfig(parsed, DEFAULT_MOTIE_RADAR_CONFIG),
      updatedAt: rows[0].updated_at || null,
    };
  } catch {
    return {
      config: { ...DEFAULT_MOTIE_RADAR_CONFIG, weights: { ...DEFAULT_MOTIE_RADAR_CONFIG.weights } },
      updatedAt: rows[0].updated_at || null,
    };
  }
}

export function saveMotieRadarConfig(
  patch: Partial<MotieRadarConfig>,
  deps?: MotieRadarEngineDeps
): { config: MotieRadarConfig; updatedAt: string } {
  const { db, persist } = resolveDb(deps);
  const current = getMotieRadarConfig(deps).config;
  const merged = normalizeMotieRadarConfig(patch, current);
  const updatedAt = new Date((deps?.nowFn ?? Date.now)()).toISOString();

  db.run(
    `INSERT INTO rk_radar_config (id, config_json, updated_at)
     VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       config_json = excluded.config_json,
       updated_at = excluded.updated_at`,
    [JSON.stringify(merged), updatedAt]
  );
  persist();
  return { config: merged, updatedAt };
}

// ============================================================================
// POORT 5 — LOCAL REFERENCES COLLECTION & STATUS CLASSIFICATION
// ============================================================================

function subtractMonthsIsoDate(nowMs: number, months: number): string {
  const d = new Date(nowMs);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

function collectLocalWebsiteRefs(
  targetMunicipalityName: string,
  cutoffIsoDate: string
): WorkerLocalRefInput[] {
  const refs: WorkerLocalRefInput[] = [];

  // 1. Website dossiers metadata (dossierManager.ts)
  try {
    const metadata = getRawMetadata();
    if (Array.isArray(metadata)) {
      let added = 0;
      for (const item of metadata) {
        const title = String(item?.titel || item?.bestandsnaam || "").trim();
        if (!title) continue;
        const rawDate = String(item?.datum || "").trim();
        const isoDate = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : null;
        if (isoDate && isoDate < cutoffIsoDate) continue;
        refs.push({
          id: `dossier_${item?.bestandsnaam || added}`,
          title,
          text: `${item?.dossier || ""} ${item?.subdossier || ""}`.trim(),
          date: isoDate,
          sourceType: "dossier",
          sourceUrl: item?.bestand_url || null,
        });
        added += 1;
        if (added >= 1200) break;
      }
    }
  } catch {
    // Non-fatal in isolated environments
  }

  // 2. Website toezeggingen (toezeggingenService.ts)
  try {
    const toezeggingen = getAllToezeggingenFromDb(targetMunicipalityName);
    if (Array.isArray(toezeggingen)) {
      for (const tz of toezeggingen) {
        const title = String(tz?.title || "").trim();
        if (!title) continue;
        const isoDate = tz?.datumIso ? String(tz.datumIso).slice(0, 10) : null;
        if (isoDate && isoDate < cutoffIsoDate) continue;
        refs.push({
          id: `toezegging_${tz.id}`,
          title,
          text: String(tz.toezeggingText || "").slice(0, 400),
          date: isoDate,
          sourceType: "toezegging",
          sourceUrl: tz.agendapuntUrl || null,
        });
      }
    }
  } catch {
    // Non-fatal in isolated environments
  }

  return refs;
}

export function classifyLocalStatusFromMatches(
  matches: WorkerLocalMatchResult[]
): { status: SteenwijkerlandStatus; highestSimilarity: number; localNoveltyBonus: number } {
  if (!Array.isArray(matches) || matches.length === 0) {
    return { status: "nieuw", highestSimilarity: 0, localNoveltyBonus: 10 };
  }

  const highest = matches[0].similarity;
  const hasDirectLocalMotionMatch = matches.some(
    (m) => m.sourceType === "rk_motion" && m.similarity >= 0.52
  );
  if (hasDirectLocalMotionMatch || highest >= 0.58) {
    return { status: "al_ingediend", highestSimilarity: highest, localNoveltyBonus: -10 };
  }
  if (highest >= 0.34) {
    return { status: "mogelijk_behandeld", highestSimilarity: highest, localNoveltyBonus: 0 };
  }
  return { status: "nieuw", highestSimilarity: highest, localNoveltyBonus: 10 };
}

// ============================================================================
// FULL 5-GATE RECOMPUTATION PIPELINE
// ============================================================================

interface MunicipalityRow {
  code: string;
  name: string;
  slug: string | null;
  province: string | null;
  population: number | null;
}

function buildDeterministicClusterId(canonicalTitle: string, representativeMotionId: string): string {
  const hash = crypto
    .createHash("sha1")
    .update(`${canonicalTitle.toLowerCase()}::${representativeMotionId}`)
    .digest("hex")
    .slice(0, 12);
  return `rkc_${hash}`;
}

export async function recomputeMotieRadarClusters(
  deps?: MotieRadarEngineDeps
): Promise<RecomputeMotieRadarResult> {
  const { db, persist } = resolveDb(deps);
  const nowFn = deps?.nowFn ?? (() => Date.now());
  const nowMs = nowFn();
  const computedAt = new Date(nowMs).toISOString();

  const storedConfig = getMotieRadarConfig(deps).config;
  const config = deps?.configOverride
    ? normalizeMotieRadarConfig(deps.configOverride, storedConfig)
    : storedConfig;

  const targetMunicipalityName = resolveTargetMunicipalityName(deps?.targetMunicipality);
  const targetMuniKey = normalizeMunicipalityKey(targetMunicipalityName);

  const gate1CutoffDate = subtractMonthsIsoDate(nowMs, config.periodMonths);
  const localCheckCutoffDate = subtractMonthsIsoDate(nowMs, 24);

  // Load municipalities map
  const muniRows = queryRows<MunicipalityRow>(
    db,
    "SELECT code, name, slug, province, population FROM rk_municipalities"
  );
  const muniByCode = new Map<string, MunicipalityRow>();
  let targetMunicipalityCode: string | null = null;
  const allMunicipalityNames: string[] = [];

  for (const m of muniRows) {
    muniByCode.set(m.code, m);
    if (m.name) allMunicipalityNames.push(m.name);
    if (
      !targetMunicipalityCode &&
      (normalizeMunicipalityKey(m.name) === targetMuniKey ||
        normalizeMunicipalityKey(m.slug || "") === targetMuniKey ||
        m.code.toLowerCase() === targetMuniKey)
    ) {
      targetMunicipalityCode = m.code;
    }
  }

  const isTargetMunicipalityCode = (code: string): boolean => {
    if (targetMunicipalityCode && code === targetMunicipalityCode) return true;
    const m = muniByCode.get(code);
    if (m && normalizeMunicipalityKey(m.name) === targetMuniKey) return true;
    return normalizeMunicipalityKey(code) === targetMuniKey;
  };

  // Load all cached motions
  const allMotions = queryRows<RaadkijkerMotionRow>(
    db,
    "SELECT * FROM rk_motions ORDER BY meeting_date DESC"
  );

  // Separate target-municipality motions (for Poort 5) & evaluate Poort 1 + Poort 2 for national pool
  const localRefs: WorkerLocalRefInput[] = [];
  const gate1PassedMotions: RaadkijkerMotionRow[] = [];
  const gate2ById = new Map<string, Gate2Result>();
  const motionById = new Map<string, RaadkijkerMotionRow>();
  const workerMotions: WorkerMotionInput[] = [];
  const observedPartyNames = new Set<string>();

  for (const motion of allMotions) {
    motionById.set(motion.id, motion);
    if (motion.party) observedPartyNames.add(motion.party);

    // Local motions from target municipality feed Poort 5 double-check
    if (isTargetMunicipalityCode(motion.municipality_code)) {
      if (!motion.meeting_date || motion.meeting_date >= localCheckCutoffDate) {
        localRefs.push({
          id: motion.id,
          title: motion.title,
          text: motion.summary_text || motion.full_text || null,
          date: motion.meeting_date || null,
          sourceType: "rk_motion",
          sourceUrl: motion.source_url || null,
        });
      }
      // Exclude target municipality's own motions from national inspiration clustering
      // so we detect trends coming from OTHER municipalities
      continue;
    }

    // Poort 1: Actualiteit & Uitslag
    if (!evaluateGate1Motion(motion, gate1CutoffDate)) {
      continue;
    }
    gate1PassedMotions.push(motion);

    // Poort 2: Raadsbrede steun (aangescherpt)
    const gate2 = evaluateGate2Support(motion, config);
    if (!gate2.passed) {
      continue;
    }
    gate2ById.set(motion.id, gate2);
    for (const f of gate2.factionsFor) observedPartyNames.add(f);

    const muni = muniByCode.get(motion.municipality_code);
    workerMotions.push({
      id: motion.id,
      municipalityCode: motion.municipality_code,
      municipalityName: muni?.name || motion.municipality_code,
      title: motion.title,
      summaryText: motion.summary_text || null,
      meetingDate: motion.meeting_date || null,
      supportPct: gate2.supportPct,
      breadthScore: gate2.breadthScore,
      party: motion.party || null,
    });
  }

  // Add rk_local_docs for target municipality to Poort 5
  const localDocs = queryRows<{
    id: string;
    municipality_code: string;
    title: string;
    type: string | null;
    meeting_date: string | null;
    source_url: string | null;
  }>(db, "SELECT * FROM rk_local_docs");

  for (const doc of localDocs) {
    if (!isTargetMunicipalityCode(doc.municipality_code)) continue;
    if (doc.meeting_date && doc.meeting_date < localCheckCutoffDate) continue;
    localRefs.push({
      id: doc.id,
      title: doc.title,
      text: doc.type || null,
      date: doc.meeting_date || null,
      sourceType: "rk_local_doc",
      sourceUrl: doc.source_url || null,
    });
  }

  // Add website dossiers & toezeggingen (or injected test refs) to Poort 5
  const extraLocalRefs =
    deps?.localWebsiteRefs !== undefined
      ? deps.localWebsiteRefs
      : deps?.db
        ? [] // Avoid leaking live filesystem dossiers into isolated test DBs unless explicitly provided
        : collectLocalWebsiteRefs(targetMunicipalityName, localCheckCutoffDate);
  for (const ref of extraLocalRefs) {
    localRefs.push(ref);
  }

  // Poort 3 + Poort 5 vector matching executed in isolated Worker Thread (Inverted Index, no O(N²))
  const workerRes = await runMotieRadarClusteringInWorker(
    {
      motions: workerMotions,
      localRefs,
      municipalityNames: allMunicipalityNames,
      partyNames: Array.from(observedPartyNames),
      similarityThreshold: config.similarityThreshold,
      maxDocFreqRatio: config.maxDocFreqRatio,
      localMatchMinSimilarity: 0.24,
    },
    { timeoutMs: deps?.workerTimeoutMs }
  );

  // Branding & other party manifestos for Poort 4
  let branding = deps?.branding;
  if (!branding) {
    try {
      branding = getStandpuntBrandingContext();
    } catch {
      branding = undefined;
    }
  }
  const activeManifestos = deps?.otherPartiesManifestos;

  // Evaluate Poort 3 threshold, Poort 4 (standpoints + direction + local coalition), and Poort 5 status
  let clustersBeforeGate4 = 0;
  let clustersExcludedByVeto = 0;
  const savedClusters: RadarClusterRecord[] = [];

  for (const rawCluster of workerRes.clusters) {
    const memberMotions = rawCluster.motionIds
      .map((id) => motionById.get(id))
      .filter((m): m is RaadkijkerMotionRow => Boolean(m));

    // Count unique municipalities in cluster
    const uniqueMuniCodes = new Set<string>();
    for (const m of memberMotions) {
      uniqueMuniCodes.add(m.municipality_code);
    }

    if (uniqueMuniCodes.size < config.minMunicipalities) {
      continue;
    }

    clustersBeforeGate4 += 1;

    // Combine cluster text for Gate 4 evaluation
    const combinedClusterText = memberMotions
      .map((m) => `${m.title}${m.summary_text ? ` ${m.summary_text}` : ""}`)
      .join(" | ");

    const gate4 = evaluateGate4DirectionAndThemes({
      title: rawCluster.canonicalTitle,
      combinedText: combinedClusterText,
      config,
      branding,
    });

    if (gate4.excluded) {
      clustersExcludedByVeto += 1;
      continue;
    }

    // Local coalition overlap from otherPartiesPrograms.ts
    const localPartyOverlaps = matchLocalPartyOverlaps({
      title: rawCluster.canonicalTitle,
      combinedText: combinedClusterText,
      manifestos: activeManifestos,
    });

    // Aggregate Gate 1 & Gate 2 stats across cluster motions
    let supportSum = 0;
    let breadthSum = 0;
    let verifiedVoteMotionCount = 0;
    let textualFallbackMotionCount = 0;
    let leftRightBridgeMotionCount = 0;
    const blocksRepresented = new Set<PartyBlock>();
    const fallbackNotes = new Set<string>();
    let earliestDate: string | null = null;
    let latestDate: string | null = null;

    for (const m of memberMotions) {
      const g2 = gate2ById.get(m.id);
      if (g2) {
        supportSum += g2.supportPct;
        breadthSum += g2.breadthScore;
        if (g2.supportSource === "votes") verifiedVoteMotionCount += 1;
        else if (g2.supportSource === "textual_fallback") {
          textualFallbackMotionCount += 1;
          if (g2.fallbackLabel) fallbackNotes.add(g2.fallbackLabel);
        }
        if (g2.hasLeftRightBridge) leftRightBridgeMotionCount += 1;
        for (const b of g2.blocksFor) blocksRepresented.add(b);
      }
      if (m.meeting_date) {
        if (!earliestDate || m.meeting_date < earliestDate) earliestDate = m.meeting_date;
        if (!latestDate || m.meeting_date > latestDate) latestDate = m.meeting_date;
      }
    }

    const avgSupportPct = Number((supportSum / Math.max(1, memberMotions.length)).toFixed(1));
    const crossPartyBreadthScore = Number(
      (breadthSum / Math.max(1, memberMotions.length)).toFixed(1)
    );

    // Rural & regional relevance bonus (Poort 3)
    const muniDetails = Array.from(uniqueMuniCodes).map((code) => {
      const m = muniByCode.get(code);
      const pop = m?.population ?? null;
      const prov = m?.province ?? null;
      return {
        code,
        name: m?.name || code,
        province: prov,
        population: pop,
        isRuralSweetSpot: isRuralSweetSpotPopulation(pop),
        isTargetRegion: isTargetRuralProvince(prov),
      };
    });

    const ruralSweetCount = muniDetails.filter((m) => m.isRuralSweetSpot).length;
    const targetRegionCount = muniDetails.filter((m) => m.isTargetRegion).length;
    const ruralShare = ruralSweetCount / Math.max(1, muniDetails.length);
    const regionShare = targetRegionCount / Math.max(1, muniDetails.length);
    const ruralRelevanceScore = Number(
      Math.min(15, ruralShare * 7 + regionShare * 8).toFixed(1)
    );

    // National trend score (0..20)
    const trendScore = Number(Math.min(20, uniqueMuniCodes.size * 4).toFixed(1));

    // Poort 5 classification
    const localCheck = classifyLocalStatusFromMatches(rawCluster.localMatches);

    // Total score with configurable weights (clamped 0..100)
    const weightedTotal =
      gate4.programMatchScore * config.weights.programMatch +
      crossPartyBreadthScore * config.weights.crossPartyBreadth +
      trendScore * config.weights.nationalTrend +
      ruralRelevanceScore * config.weights.ruralRelevance +
      localCheck.localNoveltyBonus * config.weights.localNovelty;

    const totalScore = Number(Math.max(0, Math.min(100, weightedTotal)).toFixed(1));

    const decisionTrace: ClusterDecisionTrace = {
      targetMunicipality: targetMunicipalityName,
      gate1: {
        passed: true,
        periodMonths: config.periodMonths,
        motionCount: memberMotions.length,
        earliestDate,
        latestDate,
      },
      gate2: {
        passed: true,
        avgSupportPct,
        verifiedVoteMotionCount,
        textualFallbackMotionCount,
        leftRightBridgeMotionCount,
        blocksRepresented: Array.from(blocksRepresented),
        breadthScore: crossPartyBreadthScore,
        fallbackNotes: Array.from(fallbackNotes),
      },
      gate3: {
        passed: true,
        municipalityCount: uniqueMuniCodes.size,
        minMunicipalitiesRequired: config.minMunicipalities,
        avgIntraSimilarity: rawCluster.avgIntraSimilarity,
        topTerms: rawCluster.topTerms,
        municipalities: muniDetails,
        ruralRelevanceScore,
        trendScore,
      },
      gate4: {
        passed: true,
        directionStatus: gate4.directionStatus,
        themeCategory: gate4.themeCategory,
        matchedThemeLabels: gate4.matchedThemeLabels,
        matchedVetoTopics: gate4.matchedVetoTopics,
        matchedPositiveCues: gate4.matchedPositiveCues,
        matchedNegativeCues: gate4.matchedNegativeCues,
        matchedCustomKeywords: gate4.matchedCustomKeywords,
        programMatchScore: gate4.programMatchScore,
        reason: gate4.reason,
      },
      gate5: {
        targetMunicipality: targetMunicipalityName,
        status: localCheck.status,
        highestSimilarity: localCheck.highestSimilarity,
        matchCount: rawCluster.localMatches.length,
        localNoveltyBonus: localCheck.localNoveltyBonus,
      },
      scoreBreakdown: {
        programMatchScore: gate4.programMatchScore,
        crossPartyBreadthScore,
        trendScore,
        ruralRelevanceScore,
        localNoveltyBonus: localCheck.localNoveltyBonus,
        weightsApplied: { ...config.weights },
        totalScore,
      },
    };

    const clusterId = buildDeterministicClusterId(
      rawCluster.canonicalTitle,
      rawCluster.representativeMotionId
    );

    savedClusters.push({
      id: clusterId,
      canonicalTitle: rawCluster.canonicalTitle,
      themeCategory: gate4.themeCategory,
      directionStatus: gate4.directionStatus,
      matchedStandpunten: gate4.matchedStandpunten,
      localPartyOverlaps,
      municipalityCount: uniqueMuniCodes.size,
      avgSupportPct,
      crossPartyBreadthScore,
      ruralRelevanceScore,
      programMatchScore: gate4.programMatchScore,
      totalScore,
      steenwijkerlandStatus: localCheck.status,
      steenwijkerlandMatches: rawCluster.localMatches,
      decisionTrace,
      representativeMotionId: rawCluster.representativeMotionId,
      motionIds: rawCluster.motionIds,
      computedAt,
    });
  }

  // Sort winning clusters descending by totalScore, then municipalityCount, then avgSupportPct
  savedClusters.sort((a, b) => {
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    if (b.municipalityCount !== a.municipalityCount) return b.municipalityCount - a.municipalityCount;
    return b.avgSupportPct - a.avgSupportPct;
  });

  // Persist atomically to rk_radar_clusters
  db.run("BEGIN TRANSACTION;");
  try {
    db.run("DELETE FROM rk_radar_clusters");
    if (savedClusters.length > 0) {
      const stmt = db.prepare(`
        INSERT INTO rk_radar_clusters (
          id, canonical_title, theme_category, direction_status,
          matched_standpunten_json, local_party_overlaps_json,
          municipality_count, avg_support_pct, cross_party_breadth_score,
          rural_relevance_score, program_match_score, total_score,
          steenwijkerland_status, steenwijkerland_matches_json,
          decision_trace_json, representative_motion_id, motion_ids_json, computed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      try {
        for (const c of savedClusters) {
          stmt.run([
            c.id,
            c.canonicalTitle,
            c.themeCategory,
            c.directionStatus,
            JSON.stringify(c.matchedStandpunten),
            JSON.stringify(c.localPartyOverlaps),
            c.municipalityCount,
            c.avgSupportPct,
            c.crossPartyBreadthScore,
            c.ruralRelevanceScore,
            c.programMatchScore,
            c.totalScore,
            c.steenwijkerlandStatus,
            JSON.stringify(c.steenwijkerlandMatches),
            JSON.stringify(c.decisionTrace),
            c.representativeMotionId,
            JSON.stringify(c.motionIds),
            c.computedAt,
          ]);
        }
      } finally {
        stmt.free();
      }
    }
    db.run("COMMIT;");
  } catch (err) {
    try {
      db.run("ROLLBACK;");
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
  persist();

  return {
    computedAt,
    targetMunicipality: targetMunicipalityName,
    config,
    scannedMotions: allMotions.length,
    gate1Passed: gate1PassedMotions.length,
    gate2Passed: workerMotions.length,
    clustersBeforeGate4,
    clustersExcludedByVeto,
    clustersSaved: savedClusters.length,
    workerStats: workerRes.stats,
    clusters: savedClusters,
  };
}

// ============================================================================
// QUERYING PERSISTED CLUSTERS (FOR API ROUTES)
// ============================================================================

export interface RadarClusterQueryFilters {
  periodMonths?: number;
  minMunicipalities?: number;
  broadOnly?: boolean;
  themeCategory?: string;
  steenwijkerlandStatus?: string;
  directionStatus?: string;
  q?: string;
  limit?: number;
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function hydrateClusterRow(row: Record<string, any>): RadarClusterRecord {
  return {
    id: String(row.id),
    canonicalTitle: String(row.canonical_title || ""),
    themeCategory: (row.theme_category || "overig") as ThemeCategory,
    directionStatus: (row.direction_status || "positief") as DirectionStatus,
    matchedStandpunten: safeJson<Gate4MatchedStandpunt[]>(row.matched_standpunten_json, []),
    localPartyOverlaps: safeJson<LocalPartyOverlapItem[]>(row.local_party_overlaps_json, []),
    municipalityCount: Number(row.municipality_count || 0),
    avgSupportPct: Number(row.avg_support_pct || 0),
    crossPartyBreadthScore: Number(row.cross_party_breadth_score || 0),
    ruralRelevanceScore: Number(row.rural_relevance_score || 0),
    programMatchScore: Number(row.program_match_score || 0),
    totalScore: Number(row.total_score || 0),
    steenwijkerlandStatus: (row.steenwijkerland_status || "nieuw") as SteenwijkerlandStatus,
    steenwijkerlandMatches: safeJson<WorkerLocalMatchResult[]>(
      row.steenwijkerland_matches_json,
      []
    ).map((item) =>
      item.sourceType === "rk_motion"
        ? {
            ...item,
            sourceUrl: normalizeRaadkijkerSourceUrl(item.sourceUrl, item.id),
          }
        : item
    ),
    decisionTrace: safeJson<ClusterDecisionTrace>(row.decision_trace_json, {} as ClusterDecisionTrace),
    representativeMotionId: String(row.representative_motion_id || ""),
    motionIds: safeJson<string[]>(row.motion_ids_json, []),
    computedAt: String(row.computed_at || ""),
  };
}

export function queryRadarClusters(
  filters?: RadarClusterQueryFilters,
  deps?: MotieRadarEngineDeps
): { clusters: RadarClusterRecord[]; total: number } {
  const { db } = resolveDb(deps);
  const whereClauses: string[] = [];
  const params: any[] = [];

  if (typeof filters?.minMunicipalities === "number" && Number.isFinite(filters.minMunicipalities)) {
    whereClauses.push("municipality_count >= ?");
    params.push(Math.max(1, Math.round(filters.minMunicipalities)));
  }

  if (filters?.themeCategory && ["brug_thema", "kernthema", "overig"].includes(filters.themeCategory)) {
    whereClauses.push("theme_category = ?");
    params.push(filters.themeCategory);
  }

  if (
    filters?.steenwijkerlandStatus &&
    ["nieuw", "mogelijk_behandeld", "al_ingediend"].includes(filters.steenwijkerlandStatus)
  ) {
    whereClauses.push("steenwijkerland_status = ?");
    params.push(filters.steenwijkerlandStatus);
  }

  if (
    filters?.directionStatus &&
    ["positief", "veto", "richting_onduidelijk"].includes(filters.directionStatus)
  ) {
    whereClauses.push("direction_status = ?");
    params.push(filters.directionStatus);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
  const rows = queryRows<Record<string, any>>(
    db,
    `SELECT * FROM rk_radar_clusters ${whereSql} ORDER BY total_score DESC, municipality_count DESC, avg_support_pct DESC`,
    params
  );

  let hydrated = rows.map(hydrateClusterRow);

  // Apply post-hydration filters (periodMonths, broadOnly, free-text search q)
  if (typeof filters?.periodMonths === "number" && Number.isFinite(filters.periodMonths) && filters.periodMonths > 0) {
    const cutoffIso = subtractMonthsIsoDate((deps?.nowFn ?? Date.now)(), Math.round(filters.periodMonths));
    hydrated = hydrated.filter((c) => {
      const latest = c.decisionTrace?.gate1?.latestDate;
      return !latest || latest >= cutoffIso;
    });
  }

  if (filters?.broadOnly) {
    hydrated = hydrated.filter(
      (c) => (c.decisionTrace?.gate2?.verifiedVoteMotionCount ?? 0) > 0 && c.avgSupportPct >= 80
    );
  }

  if (filters?.q && filters.q.trim().length > 0) {
    const needle = normalizeForRuleMatching(filters.q);
    hydrated = hydrated.filter((c) => {
      const hay = normalizeForRuleMatching(
        [
          c.canonicalTitle,
          ...(c.decisionTrace?.gate3?.topTerms || []),
          ...(c.decisionTrace?.gate3?.municipalities || []).map((m) => m.name),
          ...(c.decisionTrace?.gate4?.matchedThemeLabels || []),
          ...c.matchedStandpunten.map((s) => s.titel),
          ...c.localPartyOverlaps.map((o) => o.partyName),
        ].join(" ")
      );
      return hay.includes(needle);
    });
  }

  const total = hydrated.length;
  const limit =
    typeof filters?.limit === "number" && Number.isFinite(filters.limit)
      ? Math.max(1, Math.min(250, Math.round(filters.limit)))
      : 100;

  return {
    clusters: hydrated.slice(0, limit),
    total,
  };
}

export interface ClusterMotionDetailItem {
  id: string;
  municipalityCode: string;
  municipalityName: string;
  province: string | null;
  population: number | null;
  title: string;
  summaryText: string | null;
  type: string | null;
  result: string | null;
  meetingDate: string | null;
  party: string | null;
  fullTextAvailable: boolean;
  fullText: string | null;
  proposers: any;
  votesSummary: VotesSummary | null;
  sourceUrl: string | null;
  documentUrl: string | null;
}

export function getRadarClusterDetail(
  clusterId: string,
  deps?: MotieRadarEngineDeps
): { cluster: RadarClusterRecord; motions: ClusterMotionDetailItem[] } | null {
  const cleanId = String(clusterId || "").trim();
  if (!cleanId) return null;

  const { db } = resolveDb(deps);
  const rows = queryRows<Record<string, any>>(
    db,
    "SELECT * FROM rk_radar_clusters WHERE id = ? LIMIT 1",
    [cleanId]
  );
  if (rows.length === 0) return null;

  const cluster = hydrateClusterRow(rows[0]);
  const motionIds = cluster.motionIds || [];
  if (motionIds.length === 0) {
    return { cluster, motions: [] };
  }

  const placeholders = motionIds.map(() => "?").join(", ");
  const motionRows = queryRows<Record<string, any>>(
    db,
    `SELECT m.*, mu.name AS municipality_name, mu.province AS municipality_province, mu.population AS municipality_population
     FROM rk_motions m
     LEFT JOIN rk_municipalities mu ON mu.code = m.municipality_code
     WHERE m.id IN (${placeholders})
     ORDER BY m.meeting_date DESC`,
    motionIds
  );

  const motions: ClusterMotionDetailItem[] = motionRows.map((m) => ({
    id: String(m.id),
    municipalityCode: String(m.municipality_code || ""),
    municipalityName: String(m.municipality_name || m.municipality_code || ""),
    province: m.municipality_province || null,
    population: typeof m.municipality_population === "number" ? m.municipality_population : null,
    title: String(m.title || ""),
    summaryText: m.summary_text || null,
    type: m.type || null,
    result: m.result || null,
    meetingDate: m.meeting_date || null,
    party: m.party || null,
    fullTextAvailable: Boolean(m.full_text && String(m.full_text).trim().length > 0),
    fullText: m.full_text || null,
    proposers: safeJson(m.proposers_json, null),
    votesSummary: parseVotesSummary(m.votes_summary_json),
    sourceUrl: normalizeRaadkijkerSourceUrl(m.source_url, String(m.id)),
    documentUrl: m.document_url || null,
  }));

  return { cluster, motions };
}
