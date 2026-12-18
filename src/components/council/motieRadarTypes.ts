export type ThemeCategory = "brug_thema" | "kernthema" | "overig";
export type DirectionStatus = "positief" | "veto" | "richting_onduidelijk";
export type SteenwijkerlandStatus = "nieuw" | "mogelijk_behandeld" | "al_ingediend";
export type PartyBlock =
  | "links_progressief"
  | "midden_christelijk"
  | "rechts_liberaal_conservatief"
  | "lokaal";

export interface MotieRadarConfigDto {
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

export interface Gate4MatchedStandpuntDto {
  hoofdstukNr: number;
  standpuntNr: number;
  hoofdstukTitel: string;
  titel: string;
  stance: string;
  explanation: string;
}

export interface LocalPartyOverlapDto {
  partyId: string;
  partyName: string;
  stance: string;
  summary: string;
  matchedKeywords: string[];
}

export interface WorkerLocalMatchDto {
  id: string;
  title: string;
  date: string | null;
  sourceType: "rk_motion" | "rk_local_doc" | "dossier" | "toezegging" | "agenda_topic";
  sourceUrl: string | null;
  similarity: number;
}

export interface ClusterDecisionTraceDto {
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
    weightsApplied: MotieRadarConfigDto["weights"];
    totalScore: number;
  };
}

export interface RadarClusterItem {
  id: string;
  canonicalTitle: string;
  themeCategory: ThemeCategory;
  directionStatus: DirectionStatus;
  matchedStandpunten: Gate4MatchedStandpuntDto[];
  localPartyOverlaps: LocalPartyOverlapDto[];
  municipalityCount: number;
  avgSupportPct: number;
  crossPartyBreadthScore: number;
  ruralRelevanceScore: number;
  programMatchScore: number;
  totalScore: number;
  steenwijkerlandStatus: SteenwijkerlandStatus;
  steenwijkerlandMatches: WorkerLocalMatchDto[];
  decisionTrace: ClusterDecisionTraceDto;
  representativeMotionId: string;
  motionIds: string[];
  computedAt: string;
}

export interface ClusterMotionDetailDto {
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
  proposers: string[] | null;
  votesSummary: {
    votes_for: number;
    votes_against: number;
    votes_abstain?: number;
    parties_for?: Record<string, number>;
    parties_against?: Record<string, number>;
  } | null;
  sourceUrl: string | null;
  documentUrl?: string | null;
}

export interface RadarStatusResponse {
  targetMunicipality: {
    name: string;
    code: string | null;
    province: string | null;
  };
  bulkSyncEnabled: boolean;
  syncMonths: number;
  apiKeyConfigured: boolean;
  freeLlmConfigured?: boolean;
  quota: {
    minuteUsed: number;
    minuteLimit: number;
    dayUsed: number;
    dayLimit: number;
    dayUtc: string;
  };
  counts: {
    municipalities: number;
    motions: number;
    localDocs: number;
    clusters: number;
    syncRuns: number;
  };
  latestRun: {
    id: string;
    type: "bulk" | "incremental";
    status: string;
    started_at: string;
    finished_at: string | null;
    progress_stage: string | null;
    error_message: string | null;
    stats: Record<string, any> | null;
  } | null;
  activeJob: {
    id: string;
    type: string;
    status: "queued" | "running";
    progressPercent: number;
    currentAction: string;
    startedAt?: string;
    queuedAt: string;
    logs: Array<{ timestamp: string; message: string; level: string }>;
  } | null;
  attribution: {
    label: string;
    url: string;
  };
}

export interface FreeLlmDraftDto {
  titel: string;
  constaterende: string[];
  overwegende: string[];
  verzoekt: string[];
  toelichting: string;
  volledigeTekst: string;
  municipalityName: string;
  partyName: string;
  model: string;
  generatedAt: string;
}

// ============================================================================
// GEDEELDE OMGEVING — PARTNERFRACTIE MOTIE-OVERLEG TYPES
// ============================================================================

export type SharedMotionStatus =
  | "nieuw_uit_radar"
  | "in_overleg"
  | "concept_gereed"
  | "klaar_voor_indiening"
  | "ingediend"
  | "gearchiveerd";

export type SharedMotionPollStance =
  | "mee_indienen"
  | "steunen"
  | "aanpassen_nodig"
  | "geen_steun"
  | "in_beraad";

export type SharedMotionCommentSection =
  | "algemeen"
  | "constaterende"
  | "overwegende"
  | "verzoekt";

export interface SharedMotionOriginExampleDto {
  municipalityName: string;
  province: string | null;
  meetingDate: string | null;
  result: string | null;
  supportPct: number | null;
  votesFor: number | null;
  votesAgainst: number | null;
  title: string;
  sourceUrl: string | null;
}

export interface SharedMotionOriginSummaryDto {
  canonicalTitle: string;
  municipalityCount: number;
  avgSupportPct: number;
  sourceUrl: string | null;
  exampleMotions: SharedMotionOriginExampleDto[];
  attribution: {
    label: string;
    url: string;
  };
}

export interface SharedMotionPartnerEntryDto {
  partnerId: string;
  partnerName: string;
  type?: "federated_partner" | "local_faction";
}

export interface SharedMotionPollItemDto {
  id: string;
  discussionId: string;
  partyId: string;
  partyName: string;
  stance: SharedMotionPollStance;
  note: string;
  updatedByUserId: string;
  updatedAt: string;
}

export interface SharedMotionPollSummaryDto {
  total: number;
  mee_indienen: number;
  steunen: number;
  aanpassen_nodig: number;
  geen_steun: number;
  in_beraad: number;
  supportiveTotal: number;
}

export interface SharedMotionCommentItemDto {
  id: string;
  discussionId: string;
  section: SharedMotionCommentSection;
  authorUserId: string;
  authorName: string;
  authorParty: string;
  body: string;
  resolved: boolean;
  createdAt: string;
}

export interface SharedMotionRevisionItemDto {
  id: string;
  discussionId: string;
  editorUserId: string;
  editorName: string;
  editorParty: string;
  snapshot: {
    title: string;
    status: SharedMotionStatus;
    draftConstaterende: string;
    draftOverwegende: string;
    draftVerzoekt: string;
    draftToelichting: string;
  };
  changeSummary: string;
  createdAt: string;
}

export interface SharedMotionDiscussionDto {
  id: string;
  sourceClusterId: string | null;
  title: string;
  status: SharedMotionStatus;
  originSummary: SharedMotionOriginSummaryDto | null;
  draftConstaterende: string;
  draftOverwegende: string;
  draftVerzoekt: string;
  draftToelichting: string;
  sharedWithPartners: SharedMotionPartnerEntryDto[];
  createdByUserId: string;
  createdByParty: string;
  createdAt: string;
  updatedAt: string;
  polls: SharedMotionPollItemDto[];
  pollSummary: SharedMotionPollSummaryDto;
  comments: SharedMotionCommentItemDto[];
  revisionsCount: number;
}

export interface SharedWorkspacePartnerStatusDto {
  ownSite: { siteId: string; siteName: string; baseUrl: string };
  configuredPartners: Array<{ siteId: string; siteName: string; baseUrl: string }>;
  lastSyncedAt: string | null;
  partnerResults: Array<{
    siteId: string;
    siteName: string;
    ok: boolean;
    syncedCount: number;
    error?: string;
  }>;
}

// ============================================================================
// SAFE FORMATTERS & LABEL MAPS
// ============================================================================

export function toSafeHttpUrl(raw?: string | null): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase();
      if (
        (host === "raadkijker.nl" || host === "www.raadkijker.nl") &&
        /^\/moties\/[^/]+/i.test(parsed.pathname)
      ) {
        parsed.protocol = "https:";
        parsed.hostname = "raadkijker.nl";
        parsed.pathname = parsed.pathname.replace(/^\/moties\//i, "/motie/");
      }
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function formatNlDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString("nl-NL", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function formatNlDateTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("nl-NL", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const PARTY_BLOCK_LABELS: Record<PartyBlock, string> = {
  links_progressief: "Links-progressief",
  midden_christelijk: "Midden / Christelijk",
  rechts_liberaal_conservatief: "Rechts-liberaal / Conservatief",
  lokaal: "Lokale partijen",
};

export const SHARED_MOTION_STATUS_LABELS: Record<SharedMotionStatus, string> = {
  nieuw_uit_radar: "Nieuw uit Radar",
  in_overleg: "In overleg",
  concept_gereed: "Concept gereed",
  klaar_voor_indiening: "Klaar voor indiening",
  ingediend: "Ingediend",
  gearchiveerd: "Gearchiveerd",
};

export const SHARED_MOTION_POLL_STANCE_LABELS: Record<SharedMotionPollStance, string> = {
  mee_indienen: "Mee-indienen",
  steunen: "Steunen bij stemming",
  aanpassen_nodig: "Aanpassen nodig",
  geen_steun: "Geen steun",
  in_beraad: "Nog in beraad",
};

export const SHARED_MOTION_SECTION_LABELS: Record<SharedMotionCommentSection, string> = {
  algemeen: "Algemeen",
  constaterende: "Constaterende",
  overwegende: "Overwegende",
  verzoekt: "Verzoekt",
};

export function isCouncilChairmanOrAdmin(user: any): boolean {
  const role = String(user?.role || "").toLowerCase().trim();
  return ["admin", "voorzitter"].includes(role);
}
