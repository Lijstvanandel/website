import crypto from "node:crypto";
import {
  ensureSharedMotionSchema,
  getRawSqliteDb,
  schedulePersist,
} from "./sqliteDatabase.js";
import {
  callPartnerApi,
  getConfiguredPartners,
  getOwnSiteIdentity,
} from "./partnerFederation.js";
import {
  getRadarClusterDetail,
  type ClusterMotionDetailItem,
} from "./motieRadarDecisionEngine.js";
import {
  fetchMotionFullDetails,
  RAADKIJKER_BASE_URL,
  resolveTargetMunicipalityName,
} from "./raadkijkerSyncService.js";

// ============================================================================
// GEDEELDE OMGEVING — PARTNERFRACTIE MOTIE-OVERLEG (SQLITE + PRIVACY BOUNDARY)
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

export const ALLOWED_MOTION_STATUSES: ReadonlySet<SharedMotionStatus> = new Set([
  "nieuw_uit_radar",
  "in_overleg",
  "concept_gereed",
  "klaar_voor_indiening",
  "ingediend",
  "gearchiveerd",
]);

export const ALLOWED_POLL_STANCES: ReadonlySet<SharedMotionPollStance> = new Set([
  "mee_indienen",
  "steunen",
  "aanpassen_nodig",
  "geen_steun",
  "in_beraad",
]);

export const ALLOWED_COMMENT_SECTIONS: ReadonlySet<SharedMotionCommentSection> = new Set([
  "algemeen",
  "constaterende",
  "overwegende",
  "verzoekt",
]);

/**
 * Strictly public/factual origin context shared with partner factions.
 * NEVER contains internal decision traces, veto rules, matched party standpoints,
 * or internal local-party overlap analyses.
 */
export interface SharedMotionOriginExample {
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

export interface SharedMotionOriginSummary {
  canonicalTitle: string;
  municipalityCount: number;
  avgSupportPct: number;
  sourceUrl: string | null;
  exampleMotions: SharedMotionOriginExample[];
  attribution: {
    label: string;
    url: string;
  };
}

export interface SharedMotionPartnerEntry {
  partnerId: string;
  partnerName: string;
  type?: "federated_partner" | "local_faction";
}

export interface SharedMotionPollItem {
  id: string;
  discussionId: string;
  partyId: string;
  partyName: string;
  stance: SharedMotionPollStance;
  note: string;
  updatedByUserId: string;
  updatedAt: string;
}

export interface SharedMotionPollSummary {
  total: number;
  mee_indienen: number;
  steunen: number;
  aanpassen_nodig: number;
  geen_steun: number;
  in_beraad: number;
  supportiveTotal: number;
}

export interface SharedMotionCommentItem {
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

export interface SharedMotionRevisionItem {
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

export interface SharedMotionDiscussion {
  id: string;
  /** Visible ONLY to own-faction internal users; always null for external/partner factions */
  sourceClusterId: string | null;
  title: string;
  status: SharedMotionStatus;
  originSummary: SharedMotionOriginSummary | null;
  draftConstaterende: string;
  draftOverwegende: string;
  draftVerzoekt: string;
  draftToelichting: string;
  sharedWithPartners: SharedMotionPartnerEntry[];
  createdByUserId: string;
  createdByParty: string;
  createdAt: string;
  updatedAt: string;
  polls: SharedMotionPollItem[];
  pollSummary: SharedMotionPollSummary;
  comments: SharedMotionCommentItem[];
  revisionsCount: number;
}

export interface SharedMotionActor {
  userId: string;
  name: string;
  partyId: string;
  partyName: string;
  isInternal: boolean;
  isAdmin: boolean;
}

export interface SharedMotionRealtimeEvent {
  type:
    | "motion:updated"
    | "motion:poll_updated"
    | "motion:comment_added"
    | "motion:comment_resolved";
  discussionId: string;
  payload: Record<string, any>;
}

export interface SharedMotionServiceDeps {
  db?: any;
  persist?: () => void;
  nowFn?: () => number;
  targetMunicipality?: string;
}

let sharedMotionRealtimeNotifier: ((event: SharedMotionRealtimeEvent) => void) | null = null;

export function registerSharedMotionRealtimeNotifier(
  fn: (event: SharedMotionRealtimeEvent) => void
): void {
  sharedMotionRealtimeNotifier = fn;
}

function notifyMotionRealtime(event: SharedMotionRealtimeEvent): void {
  if (!sharedMotionRealtimeNotifier) return;
  try {
    sharedMotionRealtimeNotifier(event);
  } catch {
    // Never break REST/federation flow if WS broadcast fails
  }
}

// ============================================================================
// NORMALIZATION, AUTHORIZATION & PRIVACY BOUNDARY HELPERS
// ============================================================================

export function normalizePartySlug(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function resolveSharedMotionActorFromUser(user: any): SharedMotionActor {
  const own = getOwnSiteIdentity();
  const ownSlug = normalizePartySlug(own.siteId || own.siteName || "osl");
  const role = String(user?.role || "").toLowerCase().trim();
  const isAdmin =
    role === "admin" ||
    role === "superadmin" ||
    role === "voorzitter" ||
    role === "secretaris" ||
    role === "key-user";

  const explicitPartnerId = String(
    user?.partnerSiteId || user?.partyId || user?.factionId || ""
  ).trim();
  const explicitPartnerName = String(
    user?.partyName || user?.factionName || user?.partnerSiteName || ""
  ).trim();

  if (explicitPartnerId && normalizePartySlug(explicitPartnerId) !== ownSlug) {
    const slug = normalizePartySlug(explicitPartnerId);
    return {
      userId: String(user?.id || "unknown"),
      name: String(user?.name || user?.fullName || user?.username || "Partnerraadslid"),
      partyId: slug,
      partyName: explicitPartnerName || explicitPartnerId,
      isInternal: false,
      isAdmin: false,
    };
  }

  return {
    userId: String(user?.id || "unknown"),
    name: String(user?.name || user?.fullName || user?.username || "Raadslid"),
    partyId: ownSlug,
    partyName: own.siteName,
    isInternal: true,
    isAdmin,
  };
}

function resolveDb(deps?: SharedMotionServiceDeps): { db: any; persist: () => void } {
  const db = deps?.db || getRawSqliteDb();
  if (!db) {
    throw new Error("SQLite database is nog niet geïnitialiseerd.");
  }
  ensureSharedMotionSchema(db);
  const persist = deps?.persist ?? (deps?.db ? () => {} : schedulePersist);
  return { db, persist };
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

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function normalizePartnerList(raw: unknown): SharedMotionPartnerEntry[] {
  if (!Array.isArray(raw)) return [];
  const configured = getConfiguredPartners();
  const configuredBySlug = new Map(configured.map((p) => [normalizePartySlug(p.siteId), p]));
  const seen = new Set<string>();
  const out: SharedMotionPartnerEntry[] = [];

  for (const item of raw) {
    let rawId = "";
    let rawName = "";
    let explicitType: "federated_partner" | "local_faction" | undefined;

    if (typeof item === "string") {
      rawId = item.trim();
    } else if (item && typeof item === "object") {
      rawId = String((item as any).partnerId || (item as any).siteId || (item as any).partyId || (item as any).id || "").trim();
      rawName = String((item as any).partnerName || (item as any).siteName || (item as any).partyName || (item as any).name || "").trim();
      if ((item as any).type === "federated_partner" || (item as any).type === "local_faction") {
        explicitType = (item as any).type;
      }
    }

    const slug = normalizePartySlug(rawId || rawName);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    const matchedPartner = configuredBySlug.get(slug);
    out.push({
      partnerId: slug,
      partnerName: rawName || matchedPartner?.siteName || rawId || slug,
      type: explicitType || (matchedPartner ? "federated_partner" : "local_faction"),
    });
    if (out.length >= 40) break;
  }

  return out;
}

/**
 * Checks whether an actor (own-faction councilor or invited partner faction)
 * is authorized to read/participate in a shared motion discussion.
 */
export function canActorAccessMotionDiscussion(
  discussion: { createdByParty: string; sharedWithPartners: SharedMotionPartnerEntry[] },
  actor: SharedMotionActor
): boolean {
  const actorSlug = normalizePartySlug(actor.partyId);
  const creatorSlug = normalizePartySlug(discussion.createdByParty);

  if (actor.isInternal) {
    // Own-faction members always have access to discussions created by their own site or shared with it
    const ownSlug = normalizePartySlug(getOwnSiteIdentity().siteId || "osl");
    if (creatorSlug === ownSlug || actor.isAdmin) return true;
    return discussion.sharedWithPartners.some(
      (p) => normalizePartySlug(p.partnerId) === ownSlug || normalizePartySlug(p.partnerId) === actorSlug
    );
  }

  // External / partner faction: strictly allowed ONLY if created by them or explicitly invited
  if (actorSlug && actorSlug === creatorSlug) {
    return true;
  }
  return discussion.sharedWithPartners.some(
    (p) => normalizePartySlug(p.partnerId) === actorSlug
  );
}

/**
 * Enforces the strict privacy & strategy boundary:
 * - Strips any internal radar strategy fields (none are persisted in the first place)
 * - Strips `sourceClusterId` for external/partner factions so they cannot see or link to internal radar clusters.
 */
export function sanitizeDiscussionForActor(
  discussion: SharedMotionDiscussion,
  actor: SharedMotionActor
): SharedMotionDiscussion {
  return {
    id: discussion.id,
    sourceClusterId: actor.isInternal ? discussion.sourceClusterId : null,
    title: discussion.title,
    status: discussion.status,
    originSummary: discussion.originSummary
      ? sanitizeOriginSummary(discussion.originSummary)
      : null,
    draftConstaterende: discussion.draftConstaterende,
    draftOverwegende: discussion.draftOverwegende,
    draftVerzoekt: discussion.draftVerzoekt,
    draftToelichting: discussion.draftToelichting,
    sharedWithPartners: discussion.sharedWithPartners,
    createdByUserId: discussion.createdByUserId,
    createdByParty: discussion.createdByParty,
    createdAt: discussion.createdAt,
    updatedAt: discussion.updatedAt,
    polls: discussion.polls,
    pollSummary: discussion.pollSummary,
    comments: discussion.comments,
    revisionsCount: discussion.revisionsCount,
  };
}

function sanitizeOriginSummary(raw: any): SharedMotionOriginSummary {
  const examples: SharedMotionOriginExample[] = Array.isArray(raw?.exampleMotions)
    ? raw.exampleMotions.slice(0, 12).map((m: any) => ({
        municipalityName: String(m?.municipalityName || "").trim().slice(0, 120),
        province: m?.province ? String(m.province).trim().slice(0, 80) : null,
        meetingDate: m?.meetingDate ? String(m.meetingDate).trim().slice(0, 32) : null,
        result: m?.result ? String(m.result).trim().slice(0, 64) : null,
        supportPct:
          typeof m?.supportPct === "number" && Number.isFinite(m.supportPct)
            ? Number(m.supportPct.toFixed(1))
            : null,
        votesFor:
          typeof m?.votesFor === "number" && Number.isFinite(m.votesFor) ? m.votesFor : null,
        votesAgainst:
          typeof m?.votesAgainst === "number" && Number.isFinite(m.votesAgainst)
            ? m.votesAgainst
            : null,
        title: String(m?.title || "").trim().slice(0, 240),
        sourceUrl: sanitizeHttpUrl(m?.sourceUrl),
      }))
    : [];

  return {
    canonicalTitle: String(raw?.canonicalTitle || "").trim().slice(0, 240),
    municipalityCount: Math.max(0, Math.round(Number(raw?.municipalityCount || examples.length) || 0)),
    avgSupportPct: Number((Number(raw?.avgSupportPct || 0) || 0).toFixed(1)),
    sourceUrl: sanitizeHttpUrl(raw?.sourceUrl) || RAADKIJKER_BASE_URL,
    exampleMotions: examples,
    attribution: {
      label: "Bron: RaadKijker",
      url: RAADKIJKER_BASE_URL,
    },
  };
}

function sanitizeHttpUrl(raw: unknown): string | null {
  const str = String(raw || "").trim();
  if (!str) return null;
  try {
    const parsed = new URL(str);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function computePollSummary(polls: SharedMotionPollItem[]): SharedMotionPollSummary {
  const summary: SharedMotionPollSummary = {
    total: polls.length,
    mee_indienen: 0,
    steunen: 0,
    aanpassen_nodig: 0,
    geen_steun: 0,
    in_beraad: 0,
    supportiveTotal: 0,
  };
  for (const p of polls) {
    if (p.stance in summary) {
      summary[p.stance] += 1;
    }
  }
  summary.supportiveTotal = summary.mee_indienen + summary.steunen;
  return summary;
}

// ============================================================================
// AUTOMATIC STARTER DRAFT BUILDER (FROM RADAR CLUSTER / FULL MOTION TEXT)
// ============================================================================

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripOriginMunicipalityNames(
  text: string,
  originMunicipalities: string[],
  targetMunicipality: string
): string {
  let out = String(text || "");
  const targetNorm = targetMunicipality.toLowerCase();
  const names = Array.from(
    new Set(
      originMunicipalities
        .map((n) => String(n || "").trim())
        .filter((n) => n.length >= 3 && n.toLowerCase() !== targetNorm)
    )
  ).sort((a, b) => b.length - a.length);

  for (const name of names) {
    const rxGemeente = new RegExp(`\\bgemeente\\s+${escapeRegExp(name)}\\b`, "gi");
    out = out.replace(rxGemeente, `gemeente ${targetMunicipality}`);
    const rxExact = new RegExp(`\\b${escapeRegExp(name)}\\b`, "gi");
    out = out.replace(rxExact, targetMunicipality);
  }
  return out.trim();
}

function parseDutchMotionSections(rawText: string): {
  constaterende: string;
  overwegende: string;
  verzoekt: string;
} | null {
  const clean = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return null;

  const constIdx = clean.search(/\bconstaterende\s+dat\b/i);
  const overwIdx = clean.search(/\boverwegende\s+dat\b/i);
  const verzIdx = clean.search(/\bverzoekt\s+(?:het\s+college|de\s+burgemeester|de\s+raad|het\s+presidium)\b/i);

  if (constIdx === -1 && overwIdx === -1 && verzIdx === -1) {
    return null;
  }

  const endIdx = clean.search(/\ben\s+gaat\s+over\s+tot\s+de\s+orde\s+van\s+de\s+dag\b/i);
  const tailLimit = endIdx > 0 ? endIdx : clean.length;

  const sliceBetween = (start: number, candidates: number[]): string => {
    if (start < 0) return "";
    const nexts = candidates.filter((c) => c > start);
    const end = nexts.length > 0 ? Math.min(...nexts) : tailLimit;
    return clean
      .slice(start, end)
      .replace(/^(?:constaterende\s+dat|overwegende\s+dat|verzoekt\s+het\s+college(?:\s+van\s+burgemeester\s+en\s+wethouders)?)\s*:?\s*/i, "")
      .trim();
  };

  return {
    constaterende: sliceBetween(constIdx, [overwIdx, verzIdx, tailLimit]),
    overwegende: sliceBetween(overwIdx, [verzIdx, tailLimit]),
    verzoekt: sliceBetween(verzIdx, [tailLimit]),
  };
}

function buildStarterDraftFromCluster(params: {
  title: string;
  targetMunicipality: string;
  originSummary: SharedMotionOriginSummary;
  fullText?: string | null;
  summaryText?: string | null;
}): {
  draftConstaterende: string;
  draftOverwegende: string;
  draftVerzoekt: string;
  draftToelichting: string;
} {
  const originNames = params.originSummary.exampleMotions.map((m) => m.municipalityName);
  const cleanedTitle = stripOriginMunicipalityNames(
    params.title,
    originNames,
    params.targetMunicipality
  );

  if (params.fullText && params.fullText.trim().length > 40) {
    const cleanedFull = stripOriginMunicipalityNames(
      params.fullText,
      originNames,
      params.targetMunicipality
    );
    const parsed = parseDutchMotionSections(cleanedFull);
    if (parsed && (parsed.constaterende || parsed.overwegende || parsed.verzoekt)) {
      return {
        draftConstaterende:
          parsed.constaterende ||
          `- In ${params.originSummary.municipalityCount} vergelijkbare gemeenten dit onderwerp recent raadsbreed is aangenomen.`,
        draftOverwegende:
          parsed.overwegende ||
          `- Dit voorstel ook voor inwoners van ${params.targetMunicipality} direct waardevol en uitvoerbaar is.`,
        draftVerzoekt:
          parsed.verzoekt ||
          `- Uitwerking voor ${params.targetMunicipality} voor te bereiden en de raad hierover te informeren.`,
        draftToelichting: `Concept automatisch voorbereid voor ${params.targetMunicipality} op basis van raadsbreed aangenomen voorbeelden (${params.originSummary.municipalityCount} gemeenten, gem. ${params.originSummary.avgSupportPct}% voor).`,
      };
    }
  }

  const cleanedSummary = params.summaryText
    ? stripOriginMunicipalityNames(params.summaryText, originNames, params.targetMunicipality)
    : "";

  const exampleNames = originNames.slice(0, 4).join(", ");
  return {
    draftConstaterende: [
      `- In ${params.originSummary.municipalityCount} Nederlandse gemeenten (waaronder ${exampleNames || "vergelijkbare gemeenten"}) recent een vergelijkbare motie over "${cleanedTitle}" met gemiddeld ${params.originSummary.avgSupportPct}% steun is aangenomen;`,
      cleanedSummary ? `- ${cleanedSummary};` : `- Dit onderwerp ook in ${params.targetMunicipality} actueel is voor inwoners en ondernemers.`,
    ].join("\n"),
    draftOverwegende: [
      `- Een praktische, breed gedragen lokale aanpak in ${params.targetMunicipality} aansluit bij de behoeften van inwoners;`,
      `- Samenwerking tussen raadsfracties de uitvoerbaarheid en het draagvlak in de gemeenteraad versterkt.`,
    ].join("\n"),
    draftVerzoekt: [
      `1. In kaart te brengen hoe "${cleanedTitle}" concreet en zonder onnodige regeldruk kan worden uitgevoerd in ${params.targetMunicipality};`,
      `2. De gemeenteraad binnen drie maanden te informeren over de uitkomsten en eventuele vervolgstappen.`,
    ].join("\n"),
    draftToelichting: `Startconcept voor gezamenlijk fractie-overleg in ${params.targetMunicipality}. Pas de formulering gezamenlijk aan met deelnemende fracties voordat de motie wordt ingediend.`,
  };
}

// ============================================================================
// HYDRATION & DATABASE CRUD
// ============================================================================

function hydrateDiscussionById(db: any, discussionId: string): SharedMotionDiscussion | null {
  const rows = queryRows<Record<string, any>>(
    db,
    "SELECT * FROM shared_motion_discussions WHERE id = ? LIMIT 1",
    [discussionId]
  );
  if (rows.length === 0) return null;
  const row = rows[0];

  const pollRows = queryRows<Record<string, any>>(
    db,
    "SELECT * FROM shared_motion_polls WHERE discussion_id = ? ORDER BY updated_at DESC",
    [discussionId]
  );
  const polls: SharedMotionPollItem[] = pollRows.map((p) => ({
    id: String(p.id),
    discussionId: String(p.discussion_id),
    partyId: String(p.party_id),
    partyName: String(p.party_name),
    stance: (ALLOWED_POLL_STANCES.has(p.stance) ? p.stance : "in_beraad") as SharedMotionPollStance,
    note: String(p.note || ""),
    updatedByUserId: String(p.updated_by_user_id || ""),
    updatedAt: String(p.updated_at || ""),
  }));

  const commentRows = queryRows<Record<string, any>>(
    db,
    "SELECT * FROM shared_motion_comments WHERE discussion_id = ? ORDER BY created_at ASC",
    [discussionId]
  );
  const comments: SharedMotionCommentItem[] = commentRows.map((c) => ({
    id: String(c.id),
    discussionId: String(c.discussion_id),
    section: (ALLOWED_COMMENT_SECTIONS.has(c.section)
      ? c.section
      : "algemeen") as SharedMotionCommentSection,
    authorUserId: String(c.author_user_id || ""),
    authorName: String(c.author_name || "Onbekend"),
    authorParty: String(c.author_party || ""),
    body: String(c.body || ""),
    resolved: Boolean(Number(c.resolved) === 1),
    createdAt: String(c.created_at || ""),
  }));

  const revCountRows = queryRows<{ cnt: number }>(
    db,
    "SELECT COUNT(*) AS cnt FROM shared_motion_revisions WHERE discussion_id = ?",
    [discussionId]
  );
  const revisionsCount = Number(revCountRows[0]?.cnt || 0);

  const rawOrigin = safeJsonParse<any>(row.origin_summary_json, null);

  return {
    id: String(row.id),
    sourceClusterId: row.source_cluster_id ? String(row.source_cluster_id) : null,
    title: String(row.title || ""),
    status: (ALLOWED_MOTION_STATUSES.has(row.status)
      ? row.status
      : "in_overleg") as SharedMotionStatus,
    originSummary: rawOrigin ? sanitizeOriginSummary(rawOrigin) : null,
    draftConstaterende: String(row.draft_constaterende || ""),
    draftOverwegende: String(row.draft_overwegende || ""),
    draftVerzoekt: String(row.draft_verzoekt || ""),
    draftToelichting: String(row.draft_toelichting || ""),
    sharedWithPartners: normalizePartnerList(safeJsonParse(row.shared_with_partners_json, [])),
    createdByUserId: String(row.created_by_user_id || ""),
    createdByParty: String(row.created_by_party || ""),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
    polls,
    pollSummary: computePollSummary(polls),
    comments,
    revisionsCount,
  };
}

export function getRawSharedMotionDiscussion(
  discussionId: string,
  deps?: SharedMotionServiceDeps
): SharedMotionDiscussion | null {
  const cleanId = String(discussionId || "").trim();
  if (!cleanId) return null;
  const { db } = resolveDb(deps);
  return hydrateDiscussionById(db, cleanId);
}

export function listSharedMotionDiscussionsForActor(
  actor: SharedMotionActor,
  filters?: { status?: string; q?: string },
  deps?: SharedMotionServiceDeps
): SharedMotionDiscussion[] {
  const { db } = resolveDb(deps);
  const rows = queryRows<{ id: string }>(
    db,
    "SELECT id FROM shared_motion_discussions ORDER BY updated_at DESC"
  );

  const results: SharedMotionDiscussion[] = [];
  const statusFilter = filters?.status ? String(filters.status).trim() : "";
  const queryNeedle = filters?.q ? String(filters.q).trim().toLowerCase() : "";

  for (const r of rows) {
    const disc = hydrateDiscussionById(db, r.id);
    if (!disc) continue;
    if (!canActorAccessMotionDiscussion(disc, actor)) continue;
    if (statusFilter && disc.status !== statusFilter) continue;
    if (queryNeedle) {
      const hay = `${disc.title} ${disc.draftConstaterende} ${disc.draftOverwegende} ${disc.draftVerzoekt}`.toLowerCase();
      if (!hay.includes(queryNeedle)) continue;
    }
    results.push(sanitizeDiscussionForActor(disc, actor));
  }
  return results;
}

export function getSharedMotionDiscussionForActor(
  discussionId: string,
  actor: SharedMotionActor,
  deps?: SharedMotionServiceDeps
):
  | { ok: true; discussion: SharedMotionDiscussion }
  | { ok: false; status: 403 | 404; error: string } {
  const disc = getRawSharedMotionDiscussion(discussionId, deps);
  if (!disc) {
    return { ok: false, status: 404, error: "Motie-overleg niet gevonden." };
  }
  if (!canActorAccessMotionDiscussion(disc, actor)) {
    return {
      ok: false,
      status: 403,
      error: "Uw fractie heeft geen toegang tot dit gedeelde motie-overleg.",
    };
  }
  return { ok: true, discussion: sanitizeDiscussionForActor(disc, actor) };
}

function buildOriginSummaryFromClusterDetail(
  canonicalTitle: string,
  municipalityCount: number,
  avgSupportPct: number,
  motions: ClusterMotionDetailItem[],
  repMotionId: string
): SharedMotionOriginSummary {
  const rep = motions.find((m) => m.id === repMotionId) || motions[0];
  const exampleMotions: SharedMotionOriginExample[] = motions.slice(0, 10).map((m) => {
    const votesFor = m.votesSummary ? m.votesSummary.votes_for : null;
    const votesAgainst = m.votesSummary ? m.votesSummary.votes_against : null;
    const cast =
      votesFor !== null && votesAgainst !== null ? votesFor + votesAgainst : 0;
    const supportPct = cast > 0 ? Number(((votesFor! / cast) * 100).toFixed(1)) : null;

    return {
      municipalityName: m.municipalityName,
      province: m.province,
      meetingDate: m.meetingDate,
      result: m.result,
      supportPct,
      votesFor,
      votesAgainst,
      title: m.title,
      sourceUrl: sanitizeHttpUrl(m.sourceUrl),
    };
  });

  return sanitizeOriginSummary({
    canonicalTitle,
    municipalityCount,
    avgSupportPct,
    sourceUrl: sanitizeHttpUrl(rep?.sourceUrl) || RAADKIJKER_BASE_URL,
    exampleMotions,
  });
}

function recordRevisionRow(
  db: any,
  params: {
    discussionId: string;
    editorUserId: string;
    editorName: string;
    editorParty: string;
    snapshot: SharedMotionRevisionItem["snapshot"];
    changeSummary: string;
    createdAt: string;
  }
): SharedMotionRevisionItem {
  const id = `smrev_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  db.run(
    `INSERT INTO shared_motion_revisions (
      id, discussion_id, editor_user_id, editor_name, editor_party,
      snapshot_json, change_summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      params.discussionId,
      params.editorUserId,
      params.editorName,
      params.editorParty,
      JSON.stringify(params.snapshot),
      params.changeSummary.slice(0, 300),
      params.createdAt,
    ]
  );
  return {
    id,
    discussionId: params.discussionId,
    editorUserId: params.editorUserId,
    editorName: params.editorName,
    editorParty: params.editorParty,
    snapshot: params.snapshot,
    changeSummary: params.changeSummary.slice(0, 300),
    createdAt: params.createdAt,
  };
}

export async function createSharedMotionDiscussion(
  input: {
    sourceClusterId?: string | null;
    title?: string;
    status?: SharedMotionStatus;
    partnerIds?: unknown[];
    draftConstaterende?: string;
    draftOverwegende?: string;
    draftVerzoekt?: string;
    draftToelichting?: string;
  },
  actor: SharedMotionActor,
  deps?: SharedMotionServiceDeps
): Promise<SharedMotionDiscussion> {
  const { db, persist } = resolveDb(deps);
  const nowIso = new Date((deps?.nowFn ?? Date.now)()).toISOString();
  const targetMunicipality = resolveTargetMunicipalityName(deps?.targetMunicipality);

  const sourceClusterId = input.sourceClusterId
    ? String(input.sourceClusterId).trim().slice(0, 64)
    : null;

  let title = String(input.title || "").trim().slice(0, 240);
  let originSummary: SharedMotionOriginSummary | null = null;
  let draftConstaterende = String(input.draftConstaterende ?? "").trim().slice(0, 12_000);
  let draftOverwegende = String(input.draftOverwegende ?? "").trim().slice(0, 12_000);
  let draftVerzoekt = String(input.draftVerzoekt ?? "").trim().slice(0, 12_000);
  let draftToelichting = String(input.draftToelichting ?? "").trim().slice(0, 8_000);
  let initialStatus: SharedMotionStatus =
    input.status && ALLOWED_MOTION_STATUSES.has(input.status)
      ? input.status
      : sourceClusterId
        ? "nieuw_uit_radar"
        : "in_overleg";

  if (sourceClusterId) {
    if (!actor.isInternal) {
      throw new Error("Alleen interne fractieleden kunnen een Motie-Radar cluster doorzetten.");
    }
    const detail = getRadarClusterDetail(sourceClusterId, { db });
    if (!detail) {
      throw new Error("Opgegeven Motie-Radar cluster is niet gevonden.");
    }

    // Build STRICTLY public/factual origin summary (ZERO internal strategy fields!)
    originSummary = buildOriginSummaryFromClusterDetail(
      detail.cluster.canonicalTitle,
      detail.cluster.municipalityCount,
      detail.cluster.avgSupportPct,
      detail.motions,
      detail.cluster.representativeMotionId
    );

    if (!title) {
      const originNames = originSummary.exampleMotions.map((m) => m.municipalityName);
      title = stripOriginMunicipalityNames(
        detail.cluster.canonicalTitle,
        originNames,
        targetMunicipality
      ).slice(0, 240);
    }

    // Try cached/on-demand full text of representative motion (gracefully falls back if no API key)
    const repMotion =
      detail.motions.find((m) => m.id === detail.cluster.representativeMotionId) ||
      detail.motions[0];
    let repFullText = repMotion?.fullText || null;
    if (!repFullText && repMotion?.id && String(process.env.RAADKIJKER_API_KEY || "").trim()) {
      try {
        const fetched = await fetchMotionFullDetails(repMotion.id, { db, persist });
        repFullText = fetched.motion?.full_text || null;
      } catch {
        // Non-fatal: continue with cached summary/title
      }
    }

    const autoDraft = buildStarterDraftFromCluster({
      title: title || detail.cluster.canonicalTitle,
      targetMunicipality,
      originSummary,
      fullText: repFullText,
      summaryText: repMotion?.summaryText || null,
    });

    if (!draftConstaterende) draftConstaterende = autoDraft.draftConstaterende;
    if (!draftOverwegende) draftOverwegende = autoDraft.draftOverwegende;
    if (!draftVerzoekt) draftVerzoekt = autoDraft.draftVerzoekt;
    if (!draftToelichting) draftToelichting = autoDraft.draftToelichting;
    initialStatus =
      input.status && ALLOWED_MOTION_STATUSES.has(input.status)
        ? input.status
        : "nieuw_uit_radar";
  }

  if (!title) {
    throw new Error("Titel is verplicht om een motie-overleg te starten.");
  }

  const sharedWithPartners = normalizePartnerList(input.partnerIds || []);
  const id = `smd_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

  db.run("BEGIN TRANSACTION;");
  try {
    db.run(
      `INSERT INTO shared_motion_discussions (
        id, source_cluster_id, title, status, origin_summary_json,
        draft_constaterende, draft_overwegende, draft_verzoekt, draft_toelichting,
        shared_with_partners_json, created_by_user_id, created_by_party,
        updated_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        sourceClusterId,
        title,
        initialStatus,
        originSummary ? JSON.stringify(originSummary) : null,
        draftConstaterende,
        draftOverwegende,
        draftVerzoekt,
        draftToelichting,
        JSON.stringify(sharedWithPartners),
        actor.userId,
        actor.partyId,
        nowIso,
        nowIso,
      ]
    );

    // Seed initial revision snapshot
    recordRevisionRow(db, {
      discussionId: id,
      editorUserId: actor.userId,
      editorName: actor.name,
      editorParty: actor.partyName,
      snapshot: {
        title,
        status: initialStatus,
        draftConstaterende,
        draftOverwegende,
        draftVerzoekt,
        draftToelichting,
      },
      changeSummary: sourceClusterId
        ? "Startconcept aangemaakt vanuit Motie-Radar"
        : "Motie-overleg aangemaakt",
      createdAt: nowIso,
    });

    // Seed creator faction initial poll as 'mee_indienen'
    const pollId = `smp_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    db.run(
      `INSERT INTO shared_motion_polls (
        id, discussion_id, party_id, party_name, stance, note, updated_by_user_id, updated_at
      ) VALUES (?, ?, ?, ?, 'mee_indienen', ?, ?, ?)`,
      [
        pollId,
        id,
        actor.partyId,
        actor.partyName,
        "Initiatiefnemer van dit motie-overleg",
        actor.userId,
        nowIso,
      ]
    );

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

  const created = hydrateDiscussionById(db, id)!;
  notifyMotionRealtime({
    type: "motion:updated",
    discussionId: created.id,
    payload: { discussion: created },
  });
  void pushSharedMotionToFederatedPartners(created);

  return sanitizeDiscussionForActor(created, actor);
}

export function updateSharedMotionDiscussion(
  discussionId: string,
  patch: {
    title?: string;
    status?: SharedMotionStatus;
    draftConstaterende?: string;
    draftOverwegende?: string;
    draftVerzoekt?: string;
    draftToelichting?: string;
    partnerIds?: unknown[];
    changeSummary?: string;
  },
  actor: SharedMotionActor,
  deps?: SharedMotionServiceDeps
):
  | {
      ok: true;
      discussion: SharedMotionDiscussion;
      revision: SharedMotionRevisionItem;
      previousStatus: SharedMotionStatus;
      partnersChanged: boolean;
    }
  | { ok: false; status: 400 | 403 | 404; error: string } {
  const { db, persist } = resolveDb(deps);
  const existing = hydrateDiscussionById(db, String(discussionId || "").trim());
  if (!existing) {
    return { ok: false, status: 404, error: "Motie-overleg niet gevonden." };
  }
  if (!canActorAccessMotionDiscussion(existing, actor)) {
    return {
      ok: false,
      status: 403,
      error: "Uw fractie heeft geen toegang om dit motie-overleg te bewerken.",
    };
  }

  if (patch.status !== undefined && !ALLOWED_MOTION_STATUSES.has(patch.status)) {
    return { ok: false, status: 400, error: "Ongeldige status voor motie-overleg." };
  }

  // Only internal/creating faction may change partner sharing list
  if (patch.partnerIds !== undefined && !actor.isInternal) {
    return {
      ok: false,
      status: 403,
      error: "Alleen de initiërende fractie kan deelnemende partnerfracties wijzigen.",
    };
  }

  const nextTitle =
    patch.title !== undefined
      ? String(patch.title || "").trim().slice(0, 240)
      : existing.title;
  if (!nextTitle) {
    return { ok: false, status: 400, error: "Titel mag niet leeg zijn." };
  }

  const nextStatus: SharedMotionStatus = patch.status ?? existing.status;
  const nextConst =
    patch.draftConstaterende !== undefined
      ? String(patch.draftConstaterende ?? "").slice(0, 12_000)
      : existing.draftConstaterende;
  const nextOverw =
    patch.draftOverwegende !== undefined
      ? String(patch.draftOverwegende ?? "").slice(0, 12_000)
      : existing.draftOverwegende;
  const nextVerz =
    patch.draftVerzoekt !== undefined
      ? String(patch.draftVerzoekt ?? "").slice(0, 12_000)
      : existing.draftVerzoekt;
  const nextToel =
    patch.draftToelichting !== undefined
      ? String(patch.draftToelichting ?? "").slice(0, 8_000)
      : existing.draftToelichting;
  const nextPartners =
    patch.partnerIds !== undefined
      ? normalizePartnerList(patch.partnerIds)
      : existing.sharedWithPartners;

  const partnersChanged =
    JSON.stringify(nextPartners) !== JSON.stringify(existing.sharedWithPartners);
  const nowIso = new Date((deps?.nowFn ?? Date.now)()).toISOString();
  const changeSummary =
    String(patch.changeSummary || "").trim().slice(0, 300) ||
    (nextStatus !== existing.status
      ? `Status gewijzigd van '${existing.status}' naar '${nextStatus}'`
      : "Concepttekst bijgewerkt");

  let revision!: SharedMotionRevisionItem;

  db.run("BEGIN TRANSACTION;");
  try {
    db.run(
      `UPDATE shared_motion_discussions
       SET title = ?, status = ?, draft_constaterende = ?, draft_overwegende = ?,
           draft_verzoekt = ?, draft_toelichting = ?, shared_with_partners_json = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        nextTitle,
        nextStatus,
        nextConst,
        nextOverw,
        nextVerz,
        nextToel,
        JSON.stringify(nextPartners),
        nowIso,
        existing.id,
      ]
    );

    revision = recordRevisionRow(db, {
      discussionId: existing.id,
      editorUserId: actor.userId,
      editorName: actor.name,
      editorParty: actor.partyName,
      snapshot: {
        title: nextTitle,
        status: nextStatus,
        draftConstaterende: nextConst,
        draftOverwegende: nextOverw,
        draftVerzoekt: nextVerz,
        draftToelichting: nextToel,
      },
      changeSummary,
      createdAt: nowIso,
    });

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

  const updated = hydrateDiscussionById(db, existing.id)!;
  notifyMotionRealtime({
    type: "motion:updated",
    discussionId: updated.id,
    payload: {
      discussion: updated,
      revision,
      editorName: actor.name,
      editorParty: actor.partyName,
    },
  });
  void pushSharedMotionToFederatedPartners(updated);

  return {
    ok: true,
    discussion: sanitizeDiscussionForActor(updated, actor),
    revision,
    previousStatus: existing.status,
    partnersChanged,
  };
}

export function listSharedMotionRevisions(
  discussionId: string,
  actor: SharedMotionActor,
  deps?: SharedMotionServiceDeps
):
  | { ok: true; revisions: SharedMotionRevisionItem[] }
  | { ok: false; status: 403 | 404; error: string } {
  const { db } = resolveDb(deps);
  const existing = hydrateDiscussionById(db, String(discussionId || "").trim());
  if (!existing) {
    return { ok: false, status: 404, error: "Motie-overleg niet gevonden." };
  }
  if (!canActorAccessMotionDiscussion(existing, actor)) {
    return {
      ok: false,
      status: 403,
      error: "Uw fractie heeft geen toegang tot de revisiehistorie van dit motie-overleg.",
    };
  }

  const rows = queryRows<Record<string, any>>(
    db,
    "SELECT * FROM shared_motion_revisions WHERE discussion_id = ? ORDER BY created_at DESC",
    [existing.id]
  );

  const revisions: SharedMotionRevisionItem[] = rows.map((r) => ({
    id: String(r.id),
    discussionId: String(r.discussion_id),
    editorUserId: String(r.editor_user_id || ""),
    editorName: String(r.editor_name || "Onbekend"),
    editorParty: String(r.editor_party || ""),
    snapshot: safeJsonParse(r.snapshot_json, {
      title: existing.title,
      status: existing.status,
      draftConstaterende: "",
      draftOverwegende: "",
      draftVerzoekt: "",
      draftToelichting: "",
    }),
    changeSummary: String(r.change_summary || ""),
    createdAt: String(r.created_at || ""),
  }));

  return { ok: true, revisions };
}

export function upsertSharedMotionPoll(
  discussionId: string,
  input: {
    partyId?: string;
    partyName?: string;
    stance: SharedMotionPollStance;
    note?: string;
  },
  actor: SharedMotionActor,
  deps?: SharedMotionServiceDeps
):
  | {
      ok: true;
      poll: SharedMotionPollItem;
      polls: SharedMotionPollItem[];
      pollSummary: SharedMotionPollSummary;
    }
  | { ok: false; status: 400 | 403 | 404; error: string } {
  const { db, persist } = resolveDb(deps);
  const existing = hydrateDiscussionById(db, String(discussionId || "").trim());
  if (!existing) {
    return { ok: false, status: 404, error: "Motie-overleg niet gevonden." };
  }
  if (!canActorAccessMotionDiscussion(existing, actor)) {
    return {
      ok: false,
      status: 403,
      error: "Uw fractie heeft geen toegang tot de steunpeiling van dit motie-overleg.",
    };
  }

  if (!ALLOWED_POLL_STANCES.has(input.stance)) {
    return {
      ok: false,
      status: 400,
      error:
        "Ongeldig standpunt. Kies uit: mee_indienen, steunen, aanpassen_nodig, geen_steun of in_beraad.",
    };
  }

  // External/partner users may ONLY vote on behalf of their own partyId
  let effectivePartyId: string;
  let effectivePartyName: string;

  if (actor.isInternal) {
    const requestedId = normalizePartySlug(input.partyId || input.partyName || actor.partyId);
    effectivePartyId = requestedId || actor.partyId;
    effectivePartyName =
      String(input.partyName || "").trim().slice(0, 120) ||
      existing.sharedWithPartners.find((p) => p.partnerId === effectivePartyId)?.partnerName ||
      (effectivePartyId === actor.partyId ? actor.partyName : String(input.partyId || effectivePartyId));
  } else {
    const requestedId = input.partyId ? normalizePartySlug(input.partyId) : actor.partyId;
    if (requestedId && requestedId !== actor.partyId) {
      return {
        ok: false,
        status: 403,
        error: "Een partnerfractie kan uitsluitend het eigen fractiestandpunt invullen.",
      };
    }
    effectivePartyId = actor.partyId;
    effectivePartyName = actor.partyName;
  }

  const note = String(input.note ?? "").trim().slice(0, 1000);
  const nowIso = new Date((deps?.nowFn ?? Date.now)()).toISOString();
  const pollId = `smp_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

  db.run(
    `INSERT INTO shared_motion_polls (
      id, discussion_id, party_id, party_name, stance, note, updated_by_user_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(discussion_id, party_id) DO UPDATE SET
      party_name = excluded.party_name,
      stance = excluded.stance,
      note = excluded.note,
      updated_by_user_id = excluded.updated_by_user_id,
      updated_at = excluded.updated_at`,
    [
      pollId,
      existing.id,
      effectivePartyId,
      effectivePartyName,
      input.stance,
      note,
      actor.userId,
      nowIso,
    ]
  );
  db.run("UPDATE shared_motion_discussions SET updated_at = ? WHERE id = ?", [
    nowIso,
    existing.id,
  ]);
  persist();

  const updated = hydrateDiscussionById(db, existing.id)!;
  const savedPoll = updated.polls.find((p) => p.partyId === effectivePartyId)!;

  notifyMotionRealtime({
    type: "motion:poll_updated",
    discussionId: updated.id,
    payload: {
      poll: savedPoll,
      polls: updated.polls,
      pollSummary: updated.pollSummary,
    },
  });
  void pushSharedMotionToFederatedPartners(updated);

  return {
    ok: true,
    poll: savedPoll,
    polls: updated.polls,
    pollSummary: updated.pollSummary,
  };
}

export function addSharedMotionComment(
  discussionId: string,
  input: { section?: SharedMotionCommentSection; body: string },
  actor: SharedMotionActor,
  deps?: SharedMotionServiceDeps
):
  | { ok: true; comment: SharedMotionCommentItem }
  | { ok: false; status: 400 | 403 | 404; error: string } {
  const { db, persist } = resolveDb(deps);
  const existing = hydrateDiscussionById(db, String(discussionId || "").trim());
  if (!existing) {
    return { ok: false, status: 404, error: "Motie-overleg niet gevonden." };
  }
  if (!canActorAccessMotionDiscussion(existing, actor)) {
    return {
      ok: false,
      status: 403,
      error: "Uw fractie heeft geen toegang om opmerkingen bij dit motie-overleg te plaatsen.",
    };
  }

  const body = String(input.body || "").trim().slice(0, 4000);
  if (!body) {
    return { ok: false, status: 400, error: "Opmerking mag niet leeg zijn." };
  }
  const section: SharedMotionCommentSection =
    input.section && ALLOWED_COMMENT_SECTIONS.has(input.section) ? input.section : "algemeen";
  const nowIso = new Date((deps?.nowFn ?? Date.now)()).toISOString();
  const id = `smcmt_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

  db.run(
    `INSERT INTO shared_motion_comments (
      id, discussion_id, section, author_user_id, author_name, author_party, body, resolved, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [id, existing.id, section, actor.userId, actor.name, actor.partyName, body, nowIso]
  );
  db.run("UPDATE shared_motion_discussions SET updated_at = ? WHERE id = ?", [
    nowIso,
    existing.id,
  ]);
  persist();

  const comment: SharedMotionCommentItem = {
    id,
    discussionId: existing.id,
    section,
    authorUserId: actor.userId,
    authorName: actor.name,
    authorParty: actor.partyName,
    body,
    resolved: false,
    createdAt: nowIso,
  };

  notifyMotionRealtime({
    type: "motion:comment_added",
    discussionId: existing.id,
    payload: { comment },
  });
  const updated = hydrateDiscussionById(db, existing.id);
  if (updated) {
    void pushSharedMotionToFederatedPartners(updated);
  }

  return { ok: true, comment };
}

export function setSharedMotionCommentResolved(
  discussionId: string,
  commentId: string,
  resolved: boolean,
  actor: SharedMotionActor,
  deps?: SharedMotionServiceDeps
):
  | { ok: true; comment: SharedMotionCommentItem }
  | { ok: false; status: 403 | 404; error: string } {
  const { db, persist } = resolveDb(deps);
  const existing = hydrateDiscussionById(db, String(discussionId || "").trim());
  if (!existing) {
    return { ok: false, status: 404, error: "Motie-overleg niet gevonden." };
  }
  if (!canActorAccessMotionDiscussion(existing, actor)) {
    return {
      ok: false,
      status: 403,
      error: "Uw fractie heeft geen toegang tot opmerkingen in dit motie-overleg.",
    };
  }

  const target = existing.comments.find((c) => c.id === String(commentId || "").trim());
  if (!target) {
    return { ok: false, status: 404, error: "Opmerking niet gevonden." };
  }

  const resolvedInt = resolved ? 1 : 0;
  db.run(
    "UPDATE shared_motion_comments SET resolved = ? WHERE id = ? AND discussion_id = ?",
    [resolvedInt, target.id, existing.id]
  );
  persist();

  const updatedComment: SharedMotionCommentItem = {
    ...target,
    resolved: Boolean(resolved),
  };

  notifyMotionRealtime({
    type: "motion:comment_resolved",
    discussionId: existing.id,
    payload: {
      commentId: target.id,
      resolved: Boolean(resolved),
      comment: updatedComment,
    },
  });

  const updated = hydrateDiscussionById(db, existing.id);
  if (updated) {
    void pushSharedMotionToFederatedPartners(updated);
  }

  return { ok: true, comment: updatedComment };
}

// ============================================================================
// EXPORT AS READY-TO-SUBMIT DUTCH COUNCIL MOTION (MARKDOWN / TXT)
// ============================================================================

export function exportSharedMotionText(
  discussion: SharedMotionDiscussion,
  format: "markdown" | "txt",
  options?: { municipalityName?: string }
): { content: string; contentType: string; filename: string } {
  const municipalityName =
    String(options?.municipalityName || "").trim() || resolveTargetMunicipalityName();
  const coSubmitters = discussion.polls
    .filter((p) => p.stance === "mee_indienen")
    .map((p) => p.partyName);
  const supporters = discussion.polls
    .filter((p) => p.stance === "steunen")
    .map((p) => p.partyName);

  const safeSlug =
    discussion.title
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "motie";

  const sourceBlockLines: string[] = [];
  if (discussion.originSummary) {
    sourceBlockLines.push(
      `Inspiratiebron (intern overzicht): Bron: RaadKijker (${discussion.originSummary.sourceUrl || RAADKIJKER_BASE_URL}) — vergelijkbare motie aangenomen in ${discussion.originSummary.municipalityCount} gemeenten (gem. ${discussion.originSummary.avgSupportPct}% voor).`
    );
  }

  if (format === "markdown") {
    const lines = [
      `# MOTIE: ${discussion.title}`,
      "",
      `**Gemeenteraad:** ${municipalityName}`,
      coSubmitters.length > 0 ? `**Indienende fractie(s):** ${coSubmitters.join(", ")}` : "",
      supporters.length > 0 ? `**Steunende fractie(s):** ${supporters.join(", ")}` : "",
      "",
      `De gemeenteraad van ${municipalityName}, in vergadering bijeen,`,
      "",
      "## Constaterende dat:",
      discussion.draftConstaterende || "- ...",
      "",
      "## Overwegende dat:",
      discussion.draftOverwegende || "- ...",
      "",
      "## Verzoekt het college van burgemeester en wethouders:",
      discussion.draftVerzoekt || "- ...",
      "",
      "En gaat over tot de orde van de dag.",
      "",
      ...(discussion.draftToelichting
        ? ["---", "", "## Toelichting", discussion.draftToelichting, ""]
        : []),
      ...(sourceBlockLines.length > 0 ? ["---", "", ...sourceBlockLines] : []),
    ].filter((l, idx, arr) => !(l === "" && arr[idx - 1] === ""));

    return {
      content: lines.join("\n") + "\n",
      contentType: "text/markdown; charset=utf-8",
      filename: `motie-${safeSlug}.md`,
    };
  }

  const txtLines = [
    `MOTIE: ${discussion.title}`,
    `Gemeenteraad: ${municipalityName}`,
    coSubmitters.length > 0 ? `Indienende fractie(s): ${coSubmitters.join(", ")}` : "",
    supporters.length > 0 ? `Steunende fractie(s): ${supporters.join(", ")}` : "",
    "",
    `De gemeenteraad van ${municipalityName}, in vergadering bijeen,`,
    "",
    "Constaterende dat:",
    discussion.draftConstaterende || "- ...",
    "",
    "Overwegende dat:",
    discussion.draftOverwegende || "- ...",
    "",
    "Verzoekt het college van burgemeester en wethouders:",
    discussion.draftVerzoekt || "- ...",
    "",
    "En gaat over tot de orde van de dag.",
    "",
    ...(discussion.draftToelichting ? ["Toelichting:", discussion.draftToelichting, ""] : []),
    ...(sourceBlockLines.length > 0 ? ["---", ...sourceBlockLines] : []),
  ].filter((l, idx, arr) => !(l === "" && arr[idx - 1] === ""));

  return {
    content: txtLines.join("\n") + "\n",
    contentType: "text/plain; charset=utf-8",
    filename: `motie-${safeSlug}.txt`,
  };
}

// ============================================================================
// SERVER-TO-SERVER PARTNER FEDERATION SYNC FOR SHARED MOTIONS
// Strictly enforces privacy boundary (never pushes sourceClusterId or internal data)
// ============================================================================

export async function pushSharedMotionToFederatedPartners(
  discussion: SharedMotionDiscussion
): Promise<void> {
  const configured = getConfiguredPartners();
  if (configured.length === 0) return;

  const invitedSlugs = new Set(
    discussion.sharedWithPartners.map((p) => normalizePartySlug(p.partnerId))
  );
  const targets = configured.filter((p) => invitedSlugs.has(normalizePartySlug(p.siteId)));
  if (targets.length === 0) return;

  // Strictly privacy-clean partner payload (sourceClusterId always null, zero internal radar traces)
  const partnerSafePayload = {
    discussion: {
      id: discussion.id,
      sourceClusterId: null,
      title: discussion.title,
      status: discussion.status,
      originSummary: discussion.originSummary
        ? sanitizeOriginSummary(discussion.originSummary)
        : null,
      draftConstaterende: discussion.draftConstaterende,
      draftOverwegende: discussion.draftOverwegende,
      draftVerzoekt: discussion.draftVerzoekt,
      draftToelichting: discussion.draftToelichting,
      sharedWithPartners: discussion.sharedWithPartners,
      createdByUserId: discussion.createdByUserId,
      createdByParty: discussion.createdByParty,
      createdAt: discussion.createdAt,
      updatedAt: discussion.updatedAt,
    },
    polls: discussion.polls,
    comments: discussion.comments,
  };

  await Promise.allSettled(
    targets.map((partner) =>
      callPartnerApi(
        partner,
        "POST",
        "/api/federation/gedeelde-omgeving/motions/sync",
        partnerSafePayload,
        10_000
      )
    )
  );
}

export function applyIncomingFederatedMotionSync(
  payload: any,
  senderSiteId: string,
  deps?: SharedMotionServiceDeps
): { ok: boolean; discussionId?: string; error?: string } {
  const incoming = payload?.discussion;
  if (!incoming || typeof incoming !== "object" || !incoming.id) {
    return { ok: false, error: "Ongeldige motie-overleg synchronisatiepayload." };
  }

  const { db, persist } = resolveDb(deps);
  const discId = String(incoming.id).trim().slice(0, 100);
  const senderSlug = normalizePartySlug(senderSiteId);
  const existing = hydrateDiscussionById(db, discId);

  // If discussion already exists locally, verify sender is creator or explicitly invited
  if (existing) {
    const senderActor: SharedMotionActor = {
      userId: `federation:${senderSlug}`,
      name: senderSiteId,
      partyId: senderSlug,
      partyName: senderSiteId,
      isInternal: false,
      isAdmin: false,
    };
    if (!canActorAccessMotionDiscussion(existing, senderActor)) {
      return { ok: false, error: "Partnerfractie is niet geautoriseerd voor dit motie-overleg." };
    }
  }

  const nowIso = new Date((deps?.nowFn ?? Date.now)()).toISOString();
  const title = String(incoming.title || existing?.title || "Gedeeld motie-overleg").trim().slice(0, 240);
  const status: SharedMotionStatus = ALLOWED_MOTION_STATUSES.has(incoming.status)
    ? incoming.status
    : existing?.status || "in_overleg";
  const originSummary = incoming.originSummary
    ? sanitizeOriginSummary(incoming.originSummary)
    : existing?.originSummary || null;
  const partners = normalizePartnerList(incoming.sharedWithPartners || existing?.sharedWithPartners || []);

  db.run("BEGIN TRANSACTION;");
  try {
    db.run(
      `INSERT INTO shared_motion_discussions (
        id, source_cluster_id, title, status, origin_summary_json,
        draft_constaterende, draft_overwegende, draft_verzoekt, draft_toelichting,
        shared_with_partners_json, created_by_user_id, created_by_party,
        updated_at, created_at
      ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        status = excluded.status,
        origin_summary_json = COALESCE(excluded.origin_summary_json, shared_motion_discussions.origin_summary_json),
        draft_constaterende = excluded.draft_constaterende,
        draft_overwegende = excluded.draft_overwegende,
        draft_verzoekt = excluded.draft_verzoekt,
        draft_toelichting = excluded.draft_toelichting,
        shared_with_partners_json = excluded.shared_with_partners_json,
        updated_at = excluded.updated_at`,
      [
        discId,
        title,
        status,
        originSummary ? JSON.stringify(originSummary) : null,
        String(incoming.draftConstaterende ?? "").slice(0, 12_000),
        String(incoming.draftOverwegende ?? "").slice(0, 12_000),
        String(incoming.draftVerzoekt ?? "").slice(0, 12_000),
        String(incoming.draftToelichting ?? "").slice(0, 8_000),
        JSON.stringify(partners),
        String(incoming.createdByUserId || `federation:${senderSlug}`),
        normalizePartySlug(incoming.createdByParty || senderSlug) || senderSlug,
        String(incoming.updatedAt || nowIso),
        String(incoming.createdAt || nowIso),
      ]
    );

    // Upsert polls
    if (Array.isArray(payload.polls)) {
      for (const p of payload.polls) {
        if (!p || !p.partyId || !ALLOWED_POLL_STANCES.has(p.stance)) continue;
        const pSlug = normalizePartySlug(p.partyId);
        if (!pSlug) continue;
        db.run(
          `INSERT INTO shared_motion_polls (
            id, discussion_id, party_id, party_name, stance, note, updated_by_user_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(discussion_id, party_id) DO UPDATE SET
            party_name = excluded.party_name,
            stance = excluded.stance,
            note = excluded.note,
            updated_by_user_id = excluded.updated_by_user_id,
            updated_at = excluded.updated_at`,
          [
            String(p.id || `smp_${crypto.randomBytes(4).toString("hex")}`).slice(0, 100),
            discId,
            pSlug,
            String(p.partyName || pSlug).slice(0, 120),
            p.stance,
            String(p.note || "").slice(0, 1000),
            String(p.updatedByUserId || `federation:${senderSlug}`).slice(0, 100),
            String(p.updatedAt || nowIso),
          ]
        );
      }
    }

    // Upsert comments
    if (Array.isArray(payload.comments)) {
      for (const c of payload.comments) {
        if (!c || !c.id || !c.body) continue;
        const sec = ALLOWED_COMMENT_SECTIONS.has(c.section) ? c.section : "algemeen";
        db.run(
          `INSERT INTO shared_motion_comments (
            id, discussion_id, section, author_user_id, author_name, author_party, body, resolved, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            resolved = excluded.resolved`,
          [
            String(c.id).slice(0, 100),
            discId,
            sec,
            String(c.authorUserId || `federation:${senderSlug}`).slice(0, 100),
            String(c.authorName || "Partnerraadslid").slice(0, 120),
            String(c.authorParty || senderSiteId).slice(0, 120),
            String(c.body).slice(0, 4000),
            c.resolved ? 1 : 0,
            String(c.createdAt || nowIso),
          ]
        );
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

  const updated = hydrateDiscussionById(db, discId);
  if (updated) {
    notifyMotionRealtime({
      type: "motion:updated",
      discussionId: updated.id,
      payload: { discussion: updated },
    });
  }

  return { ok: true, discussionId: discId };
}
