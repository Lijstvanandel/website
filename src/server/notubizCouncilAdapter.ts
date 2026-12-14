import fs from "fs";
import path from "path";
import * as cheerio from "cheerio";
import { CouncilAgendaTopic, CouncilDocument, CouncilTopicDiffAlert } from "../types/council.js";
import { getDbFromSqlite, saveDbToSqlite, persistSqlite } from "./sqliteDatabase.js";
import { hydrateTopicsWithContributions } from "./councilContributionVault.js";
import { enrichTopicWithStandpunten } from "../lib/standpuntMatcher.js";
import {
  getStandpuntBrandingContext,
  getEffectiveOtherPartiesManifestos,
} from "./partySettingsService.js";
import {
  calculateAdaptiveInterval,
  isProceduralTopic,
  isSectionHeader,
} from "./councilScraperService.js";
import {
  safeFetchText,
  safeFetchBuffer,
  isAllowedOfficialUrl,
  DEFAULT_MAX_PDF_BYTES,
  DEFAULT_MAX_HTML_BYTES,
} from "./safeOutboundFetch.js";
import { getEffectivePartySettings, savePublicPartySettings } from "./partySettingsService.js";
import { redistributeCouncilTopicsToWijken } from "./wijkDistributionService.js";
import { invalidatePublicSiteSnapshot } from "./siteSnapshotCache.js";
import { syncNotubizAgendaToDossiers } from "./agendaDossierSyncService.js";

const NOTUBIZ_API_BASE = "https://api.notubiz.nl";
const NOTUBIZ_API_VERSION = "1.17.0";
export const HOOGEVEEN_NOTUBIZ_ORG_ID = "572";
export const HOOGEVEEN_NOTUBIZ_PORTAL_URL = "https://hoogeveen.raadsinformatie.nl";

const DUTCH_WEEKDAYS = [
  "zondag",
  "maandag",
  "dinsdag",
  "woensdag",
  "donderdag",
  "vrijdag",
  "zaterdag",
];

const DUTCH_MONTHS = [
  "januari",
  "februari",
  "maart",
  "april",
  "mei",
  "juni",
  "juli",
  "augustus",
  "september",
  "oktober",
  "november",
  "december",
];

export interface NotubizOrganisationMatch {
  id: string;
  name: string;
  portalUrl?: string;
}

export interface NotubizSyncSummary {
  provider: "notubiz";
  organisationId: string;
  municipalityName: string;
  portalUrl: string;
  meetingsFound: number;
  subMeetingsScraped: number;
  topicsAdded: number;
  topicsUpdated: number;
  totalTopics: number;
  documentsFound: number;
  documentsDownloaded: number;
  wijkTopicsMatched: number;
  wijkLinksCreated?: number;
  dossiersDocsAdded?: number;
  dossiersWijkenUpgraded?: number;
  daysBack?: number;
  syncedAt: string;
  warnings: string[];
}

export interface NormalizedNotubizEvent {
  id: string;
  type: "meeting" | "assembly";
  title: string;
  date: string;
  startDateTime: string;
  location: string;
  gremium: string;
  url: string;
  selfUrl?: string;
}

export interface ExtractedNotubizAgendaItem {
  id: string;
  order: number;
  agendaItemNumber: string;
  title: string;
  description: string;
  sectionTitle: string;
  category: string;
  meetingType: string;
  docs: Array<{ id: string; title: string; url: string; fileType: string }>;
}

function safeMirrorFile(srcPath: string, dstPath: string) {
  try {
    const dir = path.dirname(dstPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(dstPath)) {
      const a = fs.statSync(srcPath);
      const b = fs.statSync(dstPath);
      if (a.dev === b.dev && a.ino === b.ino) return;
    }
    fs.copyFileSync(srcPath, dstPath);
  } catch {
    // ignore mirror errors
  }
}

export function sanitizeFilename(input: string): string {
  return (
    String(input || "document")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 90) || "document"
  );
}

export function formatDutchDateDisplay(dateIso: string): string {
  const m = String(dateIso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateIso;
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, monthIdx, day));
  if (Number.isNaN(d.getTime())) return dateIso;
  const weekday = DUTCH_WEEKDAYS[d.getUTCDay()] || "";
  const monthName = DUTCH_MONTHS[monthIdx] || m[2];
  return `${weekday} ${day} ${monthName} ${year}`.trim();
}

export function stripHtmlToPlainText(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== "string") return "";
  if (!rawHtml.includes("<") && !rawHtml.includes("&")) {
    return rawHtml.replace(/\s+/g, " ").trim();
  }
  try {
    const $ = cheerio.load(`<div>${rawHtml}</div>`);
    $("br").replaceWith("\n");
    $("p, li, div").each((_, el) => {
      $(el).append("\n");
    });
    const text = $.root().text();
    return text
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n+/g, "\n")
      .trim();
  } catch {
    return rawHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }
}

function parseJsonSafe(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function normalizeNotubizSelfUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  if (trimmed.startsWith("api.notubiz.nl/")) {
    return `https://${trimmed}`;
  }
  if (trimmed.startsWith("/")) {
    return `${NOTUBIZ_API_BASE}${trimmed}`;
  }
  return trimmed;
}

function resolvePortalBaseUrl(portalUrl?: string, municipalityName?: string): string {
  const clean = String(portalUrl || "").trim().replace(/\/+$/, "");
  if (clean && clean !== "https://hoogeveen.notubiz.nl" && clean !== "http://hoogeveen.notubiz.nl") {
    return clean;
  }
  if (String(municipalityName || "").toLowerCase().includes("hoogeveen")) {
    return HOOGEVEEN_NOTUBIZ_PORTAL_URL;
  }
  return clean || HOOGEVEEN_NOTUBIZ_PORTAL_URL;
}

async function fetchNotubizJson(url: string): Promise<any> {
  if (!isAllowedOfficialUrl(url)) {
    throw new Error(`Uitgaande URL niet toegestaan: ${url}`);
  }
  const resp = await safeFetchText(url, {
    timeoutMs: 15_000,
    maxBytes: DEFAULT_MAX_HTML_BYTES,
    headers: {
      Accept: "application/json, text/plain, */*",
      "User-Agent": "LokalePartijPlatform-NotuBizAdapter/2.0",
    },
  });
  if (!resp || !resp.text) {
    throw new Error(`Geen geldig antwoord ontvangen van NotuBiz (${url}).`);
  }
  const parsed = parseJsonSafe(resp.text);
  if (parsed) return parsed;
  return { __rawXml: resp.text };
}

function getAttributeValue(attrs: any, attrId: number): string {
  if (!Array.isArray(attrs)) return "";
  const found = attrs.find((a: any) => Number(a?.id) === attrId);
  return found?.value !== undefined && found?.value !== null ? String(found.value).trim() : "";
}

/**
 * Checks whether a NotuBiz agenda point acts as a section/round header
 * (such as "Plenaire besluitvormende vergadering", "Informerende ronde Raadzaal",
 * or "Debatronde Commissiekamer 1") rather than a standalone topic.
 */
export function isNotubizSectionHeader(rawTitle: string, docCount: number): boolean {
  if (!rawTitle) return true;
  if (docCount > 0) return false;
  if (isSectionHeader(rawTitle)) return true;
  const clean = rawTitle
    .toLowerCase()
    .replace(/^\d+[.\s-]+/, "")
    .replace(/\s+/g, " ")
    .trim();

  return (
    clean.startsWith("plenaire besluitvormende") ||
    clean.startsWith("besluitvormende vergadering") ||
    clean.startsWith("besluitvormende ronde") ||
    clean.startsWith("informerende ronde") ||
    clean.startsWith("beeldvormende ronde") ||
    clean.startsWith("oordeelsvormende ronde") ||
    clean.startsWith("debatronde") ||
    clean.startsWith("raadzaal") ||
    clean.startsWith("commissiekamer") ||
    clean === "besluitvorming" ||
    clean === "oordeelsvorming" ||
    clean === "beeldvorming"
  );
}

/**
 * Checks whether a NotuBiz agenda point is purely procedural (opening, spreekrecht,
 * pauze, schorsing, sluiting, mondelinge vragen, besluitenlijst without substantive docs).
 */
export function isNotubizProceduralItem(rawTitle: string, docCount: number): boolean {
  if (!rawTitle) return true;
  if (isProceduralTopic(rawTitle)) return true;
  const clean = rawTitle
    .toLowerCase()
    .replace(/^\d+[.\s-]+/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (
    clean.startsWith("opening ") ||
    clean.startsWith("heropening") ||
    clean.startsWith("schorsing") ||
    clean.startsWith("sluiting") ||
    clean === "mondelinge vragen" ||
    clean === "mededelingen verbonden partijen" ||
    clean === "ingekomen stukken" ||
    clean.startsWith("ingekomen stukken ") ||
    clean.startsWith("vaststellen notulen") ||
    clean.startsWith("vaststelling notulen")
  ) {
    return true;
  }

  // Filter out besluitenlijst unless it actually has substantive attachments and isn't purely procedural
  if ((clean.startsWith("vaststellen besluitenlijst") || clean.startsWith("vaststelling besluitenlijst")) && docCount === 0) {
    return true;
  }

  return false;
}

function classifyNotubizTopic(
  title: string,
  sectionTitle: string
): { category: string; meetingType: string } {
  const tLower = title.toLowerCase();
  const sLower = sectionTitle.toLowerCase();

  if (tLower.includes("hamerstuk") || sLower.includes("hamerstuk")) {
    return {
      category: "Oordeelvorming - hamerstukken",
      meetingType: "Hamerstukken",
    };
  }
  if (sLower.includes("informerende") || sLower.includes("beeldvormend")) {
    return {
      category: "Informatief",
      meetingType: sectionTitle || "Informerende ronde",
    };
  }
  if (sLower.includes("debatronde") || sLower.includes("oordeelsvorm")) {
    return {
      category: "Oordeelvorming - bespreekstukken",
      meetingType: sectionTitle || "Debatronde",
    };
  }
  if (sLower.includes("besluitvorm")) {
    return {
      category: "Oordeelvorming - bespreekstukken",
      meetingType: sectionTitle || "Besluitvormende vergadering",
    };
  }
  return {
    category: "Oordeelvorming - bespreekstukken",
    meetingType: sectionTitle || "Raadsvergadering",
  };
}

function detectFileType(title: string, url: string): string {
  const lower = `${title} ${url}`.toLowerCase();
  if (lower.includes(".xlsx") || lower.includes(".xls") || lower.includes("excel")) return "XLS";
  if (lower.includes(".docx") || lower.includes(".doc")) return "DOC";
  if (lower.includes(".pptx") || lower.includes(".ppt")) return "PPT";
  return "PDF";
}

/**
 * Pure parser that extracts substantive agenda items and versioned NotuBiz documents
 * from a NotuBiz v1.17.0 meeting JSON payload (handles Hoogeveen flat round headers
 * as well as nested sub-agenda items).
 */
export function parseNotubizMeetingAgendaItems(
  meetingObj: any
): ExtractedNotubizAgendaItem[] {
  const out: ExtractedNotubizAgendaItem[] = [];
  let currentSectionTitle = "";
  let sectionIndex = 0;
  let itemWithinSection = 0;

  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    const rawItems = Array.isArray(node.agenda_items)
      ? node.agenda_items
      : Array.isArray(node.agendapunten)
        ? node.agendapunten
        : [];

    const sortedItems = [...rawItems].sort((a, b) => Number(a?.order || 0) - Number(b?.order || 0));

    for (const item of sortedItems) {
      const itemId = String(item?.id || "").trim();
      const attrs = item?.type_data?.attributes || item?.attributes || [];
      const title =
        getAttributeValue(attrs, 1) ||
        String(item?.title || item?.name || "").trim();
      const rawDescHtml = getAttributeValue(attrs, 3) || String(item?.description || "").trim();
      const description = stripHtmlToPlainText(rawDescHtml).slice(0, 1200);

      const rawDocs = [
        ...(Array.isArray(item?.documents) ? item.documents : []),
        ...(Array.isArray(item?.attachments) ? item.attachments : []),
      ];

      const docs = rawDocs
        .map((d: any) => {
          const docId = String(d?.id || d?.document_id || "").trim();
          const docTitle = String(d?.title || d?.name || d?.filename || `Document ${docId}`).trim();
          // Prefer d.url (includes full https:// and latest version number e.g. /document/17728019/2)
          const rawUrl = String(
            d?.url ||
              (docId ? `${NOTUBIZ_API_BASE}/document/${docId}/1` : "") ||
              normalizeNotubizSelfUrl(d?.self || "")
          ).trim();
          const docUrl = normalizeNotubizSelfUrl(rawUrl);
          return {
            id: docId || sanitizeFilename(docTitle),
            title: docTitle,
            url: docUrl,
            fileType: detectFileType(docTitle, docUrl),
          };
        })
        .filter((d) => Boolean(d.url));

      if (title && isNotubizSectionHeader(title, docs.length)) {
        currentSectionTitle = title;
        sectionIndex++;
        itemWithinSection = 0;
        if (Array.isArray(item?.agenda_items) && item.agenda_items.length > 0) {
          walk(item);
        }
        continue;
      }

      if (sectionIndex > 0) {
        itemWithinSection++;
      }

      const agendaItemNumber =
        sectionIndex > 0
          ? `${sectionIndex}.${itemWithinSection}`
          : String(item?.order || out.length + 1);

      const isProc = isNotubizProceduralItem(title, docs.length);
      const hasEnoughSubstance = docs.length > 0 || title.length >= 12;

      if (itemId && title && !isProc && hasEnoughSubstance) {
        const { category, meetingType } = classifyNotubizTopic(title, currentSectionTitle);
        out.push({
          id: itemId,
          order: Number(item?.order || out.length + 1),
          agendaItemNumber,
          title,
          description,
          sectionTitle: currentSectionTitle,
          category,
          meetingType,
          docs,
        });
      }

      if (Array.isArray(item?.agenda_items) && item.agenda_items.length > 0) {
        walk(item);
      }
    }
  };

  walk(meetingObj);
  return out;
}

/**
 * Looks up a municipality in the public NotuBiz organisations endpoint (https://api.notubiz.nl/organisations).
 */
export async function discoverNotubizOrganisation(
  queryName: string
): Promise<{ found: NotubizOrganisationMatch | null; candidates: NotubizOrganisationMatch[] }> {
  const cleanQuery = String(queryName || "Hoogeveen").trim().toLowerCase();
  const normalizedQuery = cleanQuery.replace(/^gemeente\s+/i, "").trim();

  // Direct fast-path hint for Gemeente Hoogeveen (verified ID 572, hoogeveen.raadsinformatie.nl)
  try {
    const url = `${NOTUBIZ_API_BASE}/organisations?format=json&version=${NOTUBIZ_API_VERSION}`;
    const data = await fetchNotubizJson(url);

    const candidates: NotubizOrganisationMatch[] = [];

    if (data && !data.__rawXml) {
      const rawList = Array.isArray(data?.organisations?.organisation)
        ? data.organisations.organisation
        : Array.isArray(data?.organisations)
          ? data.organisations
          : Array.isArray(data)
            ? data
            : [];

      for (const org of rawList) {
        const id = String(org?.["@attributes"]?.id || org?.id || "").trim();
        const name = String(org?.name || org?.["@attributes"]?.name || "").trim();
        const portalUrl = String(org?.url || org?.website || "").trim();
        if (id && name) {
          candidates.push({
            id,
            name,
            portalUrl:
              portalUrl ||
              (id === HOOGEVEEN_NOTUBIZ_ORG_ID ? HOOGEVEEN_NOTUBIZ_PORTAL_URL : undefined),
          });
        }
      }
    } else if (typeof data?.__rawXml === "string") {
      const regex = /<organisation[^>]*id="(\d+)"[^>]*>[\s\S]*?<name>([^<]+)<\/name>/gi;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(data.__rawXml)) !== null) {
        const id = match[1];
        candidates.push({
          id,
          name: match[2].trim(),
          portalUrl: id === HOOGEVEEN_NOTUBIZ_ORG_ID ? HOOGEVEEN_NOTUBIZ_PORTAL_URL : undefined,
        });
      }
    }

    const exact = candidates.find(
      (c) =>
        c.name.toLowerCase() === cleanQuery ||
        c.name.toLowerCase() === `gemeente ${normalizedQuery}` ||
        c.name.toLowerCase() === normalizedQuery
    );
    const partial =
      exact ||
      candidates.find((c) => c.name.toLowerCase().includes(normalizedQuery)) ||
      null;

    if (partial) {
      return {
        found: partial,
        candidates: candidates
          .filter((c) => c.name.toLowerCase().includes(normalizedQuery))
          .slice(0, 12),
      };
    }
  } catch {
    // Fall through to verified Hoogeveen fallback if query is Hoogeveen
  }

  if (normalizedQuery === "hoogeveen") {
    const hoogeveenMatch: NotubizOrganisationMatch = {
      id: HOOGEVEEN_NOTUBIZ_ORG_ID,
      name: "Gemeente Hoogeveen",
      portalUrl: HOOGEVEEN_NOTUBIZ_PORTAL_URL,
    };
    return { found: hoogeveenMatch, candidates: [hoogeveenMatch] };
  }

  return { found: null, candidates: [] };
}

function extractEventDateTime(ev: any): { date: string; startDateTime: string } {
  const raw = String(
    ev?.plannings?.[0]?.start_date ||
      ev?.start_date ||
      ev?.date ||
      ev?.meeting_date ||
      ""
  ).trim();
  const m = raw.match(/(\d{4}-\d{2}-\d{2})/);
  const date = m ? m[1] : new Date().toISOString().slice(0, 10);
  return { date, startDateTime: raw };
}

export async function fetchNotubizEventsForOrg(
  orgId: string,
  daysBack = 90,
  daysForward = 120,
  portalBaseUrl?: string
): Promise<NormalizedNotubizEvent[]> {
  const now = new Date();
  const fromDate = new Date(now.getTime() - daysBack * 86400 * 1000).toISOString().slice(0, 10);
  const toDate = new Date(now.getTime() + daysForward * 86400 * 1000).toISOString().slice(0, 10);
  const basePortal = resolvePortalBaseUrl(portalBaseUrl);

  const candidateUrls = [
    `${NOTUBIZ_API_BASE}/events?organisation_id=${encodeURIComponent(orgId)}&date_from=${fromDate}%2000:00:00&date_to=${toDate}%2023:59:59&format=json&version=${NOTUBIZ_API_VERSION}`,
    `${NOTUBIZ_API_BASE}/events?organisation_id=${encodeURIComponent(orgId)}&date_from=${fromDate}%2000:00:00&date_to=${toDate}%2023:59:59&format=json&version=1.10.8`,
  ];

  for (const url of candidateUrls) {
    try {
      const data = await fetchNotubizJson(url);
      const rawEvents = Array.isArray(data?.events)
        ? data.events
        : Array.isArray(data?.meetings)
          ? data.meetings
          : [];
      if (rawEvents.length > 0) {
        return rawEvents
          .filter((ev: any) => !ev?.canceled && !ev?.inactive)
          .map((ev: any) => {
            const id = String(ev?.id || ev?.event_id || "").trim();
            const rawType = String(ev?.type || "").toLowerCase();
            const selfHint = String(ev?.event_type_data?.self || ev?.self || "").toLowerCase();
            const type: "meeting" | "assembly" =
              rawType === "assembly" || selfHint.includes("/assemblies/") ? "assembly" : "meeting";
            const attrs = ev?.attributes || [];
            const title =
              getAttributeValue(attrs, 1) ||
              String(ev?.title || ev?.name || ev?.gremium?.title || "Raadsvergadering").trim();
            const location = getAttributeValue(attrs, 50) || "";
            const gremium = String(ev?.gremium?.title || ev?.gremium_name || "Gemeenteraad").trim();
            const { date, startDateTime } = extractEventDateTime(ev);
            const fallbackPath = type === "assembly" ? `/bijeenkomst/${id}` : `/vergadering/${id}`;
            return {
              id,
              type,
              title,
              date,
              startDateTime,
              location,
              gremium,
              url: String(ev?.url || `${basePortal}${fallbackPath}`),
              selfUrl: normalizeNotubizSelfUrl(ev?.event_type_data?.self || ev?.self || ""),
            };
          })
          .filter((ev: NormalizedNotubizEvent) => Boolean(ev.id))
          // Newest / upcoming first
          .sort((a, b) => b.date.localeCompare(a.date));
      }
    } catch {
      // Try next candidate endpoint
    }
  }
  return [];
}

/**
 * Tests the live NotuBiz connection for the configured or supplied municipality/organisation ID.
 */
export async function testNotubizConnection(params?: {
  municipalityName?: string;
  organisationId?: string;
  portalUrl?: string;
}): Promise<{
  ok: boolean;
  organisationId: string;
  organisationName: string;
  municipalityName: string;
  portalUrl: string;
  eventCount: number;
  meetingsPreviewCount: number;
  sampleMeetings: Array<{ id: string; title: string; date: string; type: string }>;
  message: string;
}> {
  const settings = getEffectivePartySettings();
  let orgId = String(params?.organisationId || settings.notubizOrganisationId || "").trim();
  let muniName = String(
    params?.municipalityName || settings.notubizMunicipalityName || "Gemeente Hoogeveen"
  ).trim();
  let portalUrl = resolvePortalBaseUrl(params?.portalUrl || settings.notubizPortalUrl, muniName);

  if (!orgId) {
    const lookup = await discoverNotubizOrganisation(muniName);
    if (!lookup.found) {
      return {
        ok: false,
        organisationId: "",
        organisationName: muniName,
        municipalityName: muniName,
        portalUrl,
        eventCount: 0,
        meetingsPreviewCount: 0,
        sampleMeetings: [],
        message: `Geen NotuBiz-organisatie gevonden voor "${muniName}". Vul eventueel handmatig het organisatie-ID in (bijv. 572 voor Hoogeveen).`,
      };
    }
    orgId = lookup.found.id;
    muniName = lookup.found.name;
    if (lookup.found.portalUrl) portalUrl = lookup.found.portalUrl;
  }

  const events = await fetchNotubizEventsForOrg(orgId, 90, 120, portalUrl);
  const sample = events.slice(0, 6).map((ev) => ({
    id: ev.id,
    title: ev.title,
    date: ev.date,
    type: ev.type,
  }));

  return {
    ok: true,
    organisationId: orgId,
    organisationName: muniName,
    municipalityName: muniName,
    portalUrl,
    eventCount: events.length,
    meetingsPreviewCount: events.length,
    sampleMeetings: sample,
    message: `Verbinding met NotuBiz geslaagd (${muniName}, ID ${orgId}): ${events.length} vergadering(en) gevonden in het actuele tijdvenster.`,
  };
}

async function downloadNotubizPdf(
  docUrl: string,
  targetSlug: string,
  filePrefix: string
): Promise<string | null> {
  if (!docUrl || !isAllowedOfficialUrl(docUrl)) return null;
  try {
    const safeSlug = sanitizeFilename(targetSlug).toLowerCase() || "notubiz";
    const uploadsRoot = path.resolve(process.cwd(), "public", "uploads", "documents");
    const pubDir = path.resolve(uploadsRoot, safeSlug);
    if (!pubDir.startsWith(uploadsRoot + path.sep)) {
      return null;
    }
    const distDir = path.resolve(process.cwd(), "dist", "uploads", "documents", safeSlug);
    if (!fs.existsSync(pubDir)) fs.mkdirSync(pubDir, { recursive: true });

    const fileName = `${sanitizeFilename(filePrefix)}.pdf`;
    const pubFile = path.resolve(pubDir, fileName);
    if (!pubFile.startsWith(pubDir + path.sep)) {
      return null;
    }
    const distFile = path.resolve(distDir, fileName);
    const publicRelUrl = `/uploads/documents/${safeSlug}/${fileName}`;

    if (fs.existsSync(pubFile) && fs.statSync(pubFile).size > 200) {
      return publicRelUrl;
    }

    const res = await safeFetchBuffer(docUrl, {
      timeoutMs: 15_000,
      maxBytes: DEFAULT_MAX_PDF_BYTES,
      headers: { "User-Agent": "LokalePartijPlatform-NotuBizAdapter/2.0" },
    });

    if (
      res &&
      res.buffer &&
      res.buffer.length > 100 &&
      res.buffer.subarray(0, 4).toString("ascii") === "%PDF"
    ) {
      fs.writeFileSync(pubFile, res.buffer);
      safeMirrorFile(pubFile, distFile);
      return publicRelUrl;
    }
  } catch {
    // Non-fatal: keep external official NotuBiz URL
  }
  return null;
}

interface ResolvedMeetingDetail {
  meetingId: string;
  parentAssemblyId?: string;
  title: string;
  date: string;
  dateDisplay: string;
  sourceUrl: string;
  meetingObj: any;
}

/**
 * Fetches full meeting details for a NotuBiz event.
 * For Hoogeveen parallel assemblies (`type === "assembly"`, e.g. Raadsavond parallel),
 * fetches `/events/assemblies/{id}` first and then expands every parallel sub-meeting
 * (e.g. Raadsavond raadzaal + Raadsavond commissiekamer).
 */
async function resolveMeetingsForEvent(
  ev: NormalizedNotubizEvent,
  portalBaseUrl: string,
  warnings: string[]
): Promise<ResolvedMeetingDetail[]> {
  const resolved: ResolvedMeetingDetail[] = [];

  if (ev.type === "assembly") {
    const assemblyUrl = `${NOTUBIZ_API_BASE}/events/assemblies/${encodeURIComponent(ev.id)}?format=json&version=${NOTUBIZ_API_VERSION}`;
    const assemblyData = await fetchNotubizJson(assemblyUrl);
    const assemblyObj = assemblyData?.assembly || assemblyData?.event || assemblyData || {};
    const subMeetings: any[] = Array.isArray(assemblyObj?.meetings) ? assemblyObj.meetings : [];

    for (const sub of subMeetings) {
      const subId = String(sub?.id || "").trim();
      if (!subId) continue;
      try {
        const subUrl = `${NOTUBIZ_API_BASE}/events/meetings/${encodeURIComponent(subId)}?format=json&version=${NOTUBIZ_API_VERSION}`;
        const subData = await fetchNotubizJson(subUrl);
        const meetingObj = subData?.meeting || subData?.event || subData || {};
        const subTitle =
          getAttributeValue(meetingObj?.attributes, 1) ||
          String(meetingObj?.title || ev.title).trim();
        const { date } = extractEventDateTime(meetingObj?.plannings?.length ? meetingObj : ev);
        const sourceUrl = String(
          meetingObj?.url || `${portalBaseUrl}/vergadering/${subId}`
        ).trim();

        resolved.push({
          meetingId: subId,
          parentAssemblyId: ev.id,
          title: subTitle,
          date: date || ev.date,
          dateDisplay: formatDutchDateDisplay(date || ev.date),
          sourceUrl,
          meetingObj,
        });
      } catch (subErr: any) {
        warnings.push(`Subvergadering ${subId} (bijeenkomst ${ev.id}): ${subErr?.message || "kon niet laden"}`);
      }
    }

    // Also inspect top-level assembly documents if assembly had no sub-meetings
    if (resolved.length === 0) {
      resolved.push({
        meetingId: ev.id,
        title: ev.title,
        date: ev.date,
        dateDisplay: formatDutchDateDisplay(ev.date),
        sourceUrl: `${portalBaseUrl}/bijeenkomst/${ev.id}`,
        meetingObj: assemblyObj,
      });
    }
    return resolved;
  }

  // Regular standalone meeting
  const detailUrl = `${NOTUBIZ_API_BASE}/events/meetings/${encodeURIComponent(ev.id)}?format=json&version=${NOTUBIZ_API_VERSION}`;
  const detail = await fetchNotubizJson(detailUrl);
  const meetingObj = detail?.meeting || detail?.event || detail || {};
  const title = getAttributeValue(meetingObj?.attributes, 1) || ev.title;
  const { date } = extractEventDateTime(meetingObj?.plannings?.length ? meetingObj : ev);
  const sourceUrl = String(meetingObj?.url || ev.url || `${portalBaseUrl}/vergadering/${ev.id}`).trim();

  resolved.push({
    meetingId: ev.id,
    title,
    date: date || ev.date,
    dateDisplay: formatDutchDateDisplay(date || ev.date),
    sourceUrl,
    meetingObj,
  });

  return resolved;
}

/**
 * Fetches meetings, parallel assemblies, agenda topics and attached documents from NotuBiz
 * (e.g. Gemeente Hoogeveen, ID 572, hoogeveen.raadsinformatie.nl) and merges them into
 * `councilAgendaTopics` so /raadspaneel?tab=agenda, fractielid assignment, diff alerts,
 * dossiers and automatic wijk/kern distribution work seamlessly.
 */
export async function scrapeNotubizCouncilAgendas(options?: {
  organisationId?: string;
  municipalityName?: string;
  portalUrl?: string;
  downloadPdfs?: boolean;
  maxMeetings?: number;
  daysBack?: number;
  daysForward?: number;
}): Promise<NotubizSyncSummary> {
  const settings = getEffectivePartySettings();
  let orgId = String(options?.organisationId || settings.notubizOrganisationId || "").trim();
  let muniName = String(
    options?.municipalityName || settings.notubizMunicipalityName || `Gemeente ${settings.municipalityName || "Hoogeveen"}`
  ).trim();
  let portalUrl = resolvePortalBaseUrl(options?.portalUrl || settings.notubizPortalUrl, muniName);
  const warnings: string[] = [];

  if (!orgId) {
    if (muniName.toLowerCase().includes("hoogeveen")) {
      orgId = HOOGEVEEN_NOTUBIZ_ORG_ID;
      muniName = "Gemeente Hoogeveen";
      portalUrl = HOOGEVEEN_NOTUBIZ_PORTAL_URL;
    } else {
      const discovery = await discoverNotubizOrganisation(muniName);
      if (discovery.found) {
        orgId = discovery.found.id;
        muniName = discovery.found.name;
        if (discovery.found.portalUrl) portalUrl = discovery.found.portalUrl;
      } else {
        throw new Error(
          `Kon geen NotuBiz organisatie-ID vinden voor "${muniName}". Vul het organisatie-ID in onder Partij-instellingen -> Raadsinformatie.`
        );
      }
    }
    try {
      savePublicPartySettings(
        {
          notubizOrganisationId: orgId,
          notubizMunicipalityName: muniName,
          notubizPortalUrl: portalUrl,
        },
        "notubiz-auto"
      );
    } catch {
      // ignore persistence error
    }
  }

  const effectiveDaysBack = Math.max(7, Math.min(1460, Number(options?.daysBack ?? 90) || 90));
  const effectiveDaysForward = Math.max(7, Math.min(365, Number(options?.daysForward ?? 120) || 120));
  const isRetroactiveBackfill = effectiveDaysBack > 180;
  const effectiveMaxMeetings = Math.max(
    1,
    Math.min(160, Number(options?.maxMeetings ?? (isRetroactiveBackfill ? 150 : 20)) || 20)
  );
  // During multi-year retroactive backfill, keep PDF download off by default so hundreds of
  // historical agendas sync in seconds (every NotuBiz doc carries a live official HTTPS URL).
  const shouldDownloadPdfs =
    options?.downloadPdfs !== undefined ? options.downloadPdfs : !isRetroactiveBackfill;

  const events = await fetchNotubizEventsForOrg(
    orgId,
    effectiveDaysBack,
    effectiveDaysForward,
    portalUrl
  );
  const limitedEvents = events.slice(0, effectiveMaxMeetings);
  const folderSlug = sanitizeFilename(muniName.replace(/^gemeente\s+/i, "")).toLowerCase() || "hoogeveen";

  const db = getDbFromSqlite();
  if (!Array.isArray(db.councilAgendaTopics)) db.councilAgendaTopics = [];
  const existingMap = new Map<string, CouncilAgendaTopic>();
  for (const t of db.councilAgendaTopics) {
    if (t?.id) existingMap.set(String(t.id), t);
  }

  let subMeetingsScraped = 0;
  let topicsAdded = 0;
  let topicsUpdated = 0;
  let documentsFound = 0;
  let documentsDownloaded = 0;
  let totalDiffsDetected = 0;
  let totalLateDumpsDetected = 0;

  const nowMs = Date.now();
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

  // Fetch meeting / parallel assembly details with bounded concurrency (4 at a time)
  const resolvedEventBatches: Array<{ ev: NormalizedNotubizEvent; meetings: ResolvedNotubizMeeting[] }> = [];
  const CONCURRENCY = 4;
  for (let i = 0; i < limitedEvents.length; i += CONCURRENCY) {
    const chunk = limitedEvents.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      chunk.map(async (ev) => {
        try {
          const meetings = await resolveMeetingsForEvent(ev, portalUrl, warnings);
          return { ev, meetings };
        } catch (evErr: any) {
          warnings.push(`Vergadering ${ev.id}: ${evErr?.message || "kon details niet laden"}`);
          return { ev, meetings: [] as ResolvedNotubizMeeting[] };
        }
      })
    );
    resolvedEventBatches.push(...results);
  }

  for (const { ev, meetings } of resolvedEventBatches) {
    try {
      for (const meeting of meetings) {
        subMeetingsScraped++;
        const extractedItems = parseNotubizMeetingAgendaItems(meeting.meetingObj);

        // Include top-level meeting documents if no agenda_items were extracted
        if (
          extractedItems.length === 0 &&
          Array.isArray(meeting.meetingObj?.documents) &&
          meeting.meetingObj.documents.length > 0
        ) {
          extractedItems.push({
            id: `meeting-${meeting.meetingId}`,
            order: 1,
            agendaItemNumber: "1",
            title: meeting.title,
            description: "",
            sectionTitle: "",
            category: "Oordeelvorming - bespreekstukken",
            meetingType: "Raadsvergadering",
            docs: meeting.meetingObj.documents
              .map((d: any) => {
                const docId = String(d?.id || "").trim();
                const docTitle = String(d?.title || d?.name || "Vergaderstuk").trim();
                const docUrl = normalizeNotubizSelfUrl(
                  d?.url || (docId ? `${NOTUBIZ_API_BASE}/document/${docId}/1` : d?.self || "")
                );
                return {
                  id: docId || sanitizeFilename(docTitle),
                  title: docTitle,
                  url: docUrl,
                  fileType: detectFileType(docTitle, docUrl),
                };
              })
              .filter((d: any) => Boolean(d.url)),
          });
        }

        const meetingDateObj = new Date(meeting.date);
        const hoursUntilMeeting = Number.isNaN(meetingDateObj.getTime())
          ? 999
          : (meetingDateObj.getTime() - nowMs) / (1000 * 60 * 60);
        const dayOfWeek = new Date().getDay();
        const isLateDumpWindow =
          (hoursUntilMeeting <= 48 && hoursUntilMeeting >= -12) ||
          ((dayOfWeek === 4 || dayOfWeek === 5) && hoursUntilMeeting <= 96 && hoursUntilMeeting > 0);

        for (const item of extractedItems) {
          const topicId = `notubiz-${orgId}-${item.id}`;
          const existing = existingMap.get(topicId);
          const existingDocs = Array.isArray(existing?.documents) ? existing.documents : [];
          const detectedNewDocs: CouncilDocument[] = [];
          let topicHasLateDump = Boolean(existing?.hasRecentDump);

          const mergedDocs: CouncilDocument[] = [];
          for (const rawDoc of item.docs) {
            documentsFound++;
            const docId = `nbdoc-${rawDoc.id}`;
            let localPath: string | undefined;

            if (shouldDownloadPdfs && documentsDownloaded < 25) {
              const downloaded = await downloadNotubizPdf(
                rawDoc.url,
                folderSlug,
                `${meeting.date}_${rawDoc.id}_${rawDoc.title}`
              );
              if (downloaded) {
                localPath = downloaded;
                documentsDownloaded++;
              }
            }

            const existingDoc = existingDocs.find(
              (d) =>
                String(d.id) === docId ||
                String(d.id) === rawDoc.id ||
                d.title.toLowerCase().trim() === rawDoc.title.toLowerCase().trim()
            );

            if (existingDoc) {
              mergedDocs.push({
                ...existingDoc,
                id: docId,
                title: rawDoc.title,
                url: localPath || rawDoc.url || existingDoc.url,
                fileType: rawDoc.fileType || existingDoc.fileType || "PDF",
                viewedBy: existingDoc.viewedBy || [],
              });
            } else {
              const isDump = Boolean(existing && existingDocs.length > 0 && isLateDumpWindow);
              if (isDump) topicHasLateDump = true;
              const isAfterCompile = Boolean(
                existing?.compiledDossier &&
                  Date.now() > new Date(existing.compiledDossier.compiledAt).getTime()
              );
              const newDoc: CouncilDocument = {
                id: docId,
                title: rawDoc.title,
                url: localPath || rawDoc.url,
                fileType: rawDoc.fileType || "PDF",
                addedAt: new Date().toISOString(),
                isLateDump: isDump,
                isNewAfterCompile: isAfterCompile,
                viewedBy: [],
              };
              if (existing && existingDocs.length > 0) {
                detectedNewDocs.push(newDoc);
              }
              mergedDocs.push(newDoc);
            }
          }

          const newDiffAlerts: CouncilTopicDiffAlert[] = [];
          if (detectedNewDocs.length > 0 && existing) {
            totalDiffsDetected += detectedNewDocs.length;
            if (topicHasLateDump) totalLateDumpsDetected += detectedNewDocs.length;
            for (const nd of detectedNewDocs) {
              newDiffAlerts.push({
                id: `diff_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
                topicId,
                detectedAt: new Date().toISOString(),
                type: "new_document",
                documentTitle: nd.title,
                documentUrl: nd.url,
                documentId: nd.id,
                summary: nd.isLateDump
                  ? `[LAAT TOEGEVOEGD: Nieuw stuk op NotuBiz bij "${item.title}"]: "${nd.title}"`
                  : `[UPDATE: Nieuw stuk op NotuBiz bij "${item.title}"]: "${nd.title}"`,
                isDumpAlert: Boolean(nd.isLateDump),
                hoursBeforeMeeting: Math.round(hoursUntilMeeting),
                dismissed: false,
              });
            }
          }

          const meetingTitleFormatted =
            item.sectionTitle && !meeting.title.toLowerCase().includes(item.sectionTitle.toLowerCase())
              ? `${meeting.title} — ${item.sectionTitle}`
              : meeting.title;

          const isOldMeeting =
            !Number.isNaN(meetingDateObj.getTime()) && nowMs - meetingDateObj.getTime() > SEVEN_DAYS_MS;
          const isArchived = existing?.isParked
            ? false
            : existing?.isArchived !== undefined
              ? existing.isArchived
              : isOldMeeting;

          const baseTopic: CouncilAgendaTopic = {
            ...(existing || {}),
            id: topicId,
            source: "notubiz",
            municipality: muniName,
            meetingId: `notubiz-m-${meeting.meetingId}`,
            meetingDate: meeting.date,
            meetingDateDisplay: meeting.dateDisplay,
            meetingTitle: meetingTitleFormatted,
            meetingType: item.meetingType,
            agendaItemNumber: item.agendaItemNumber,
            category: existing?.isParked ? existing.category || item.category : item.category,
            title: item.title,
            description: existing?.description || item.description,
            assignedTo: existing?.assignedTo || null,
            assignedName: existing?.assignedName || null,
            assignedAt: existing?.assignedAt || null,
            documents: mergedDocs.length > 0 ? mergedDocs : existing?.documents || [],
            notes: existing?.notes || [],
            isArchived,
            archivedAt: isArchived ? existing?.archivedAt || new Date().toISOString() : null,
            sourceUrl: meeting.sourceUrl,
            meetingUrl: meeting.sourceUrl,
            scrapedAt: new Date().toISOString(),
            status:
              existing?.status ||
              (existing?.isParked
                ? "geparkeerd"
                : item.category.includes("bespreekstuk")
                  ? "bespreekstuk"
                  : "in_behandeling"),
            isParked: Boolean(existing?.isParked),
            parkedReason: existing?.parkedReason,
            parkedAt: existing?.parkedAt || null,
            parkedBy: existing?.parkedBy || null,
            previousCategory: existing?.previousCategory || null,
            compiledDossier: existing?.compiledDossier || null,
            linkedDossierSlug: existing?.linkedDossierSlug || null,
            linkedDossierId: existing?.linkedDossierId || null,
            bijdragePolitiekeMarkt: existing?.bijdragePolitiekeMarkt || "",
            bijdrageRaadsvergadering: existing?.bijdrageRaadsvergadering || "",
            markAsHamerstuk: Boolean(existing?.markAsHamerstuk),
            hasRecentDump: topicHasLateDump,
            hasDocumentDiff:
              Boolean(
                existing?.hasDocumentDiff &&
                  (existing.diffAlerts || []).some((a) => !a.dismissed)
              ) || detectedNewDocs.length > 0,
            lastDiffDetectedAt:
              detectedNewDocs.length > 0
                ? new Date().toISOString()
                : existing?.lastDiffDetectedAt || null,
            diffAlerts: [...newDiffAlerts, ...(existing?.diffAlerts || [])],
            hasNewDocumentsSinceCompile: existing?.compiledDossier
              ? Boolean(existing.hasNewDocumentsSinceCompile || detectedNewDocs.length > 0)
              : false,
            newDocumentsCountSinceCompile:
              (existing?.newDocumentsCountSinceCompile || 0) +
              (existing?.compiledDossier ? detectedNewDocs.length : 0),
          };

          const enriched = enrichTopicWithStandpunten(baseTopic, {
            branding: getStandpuntBrandingContext(),
            otherPartiesManifestos: getEffectiveOtherPartiesManifestos(),
          });
          if (existing) {
            existingMap.set(topicId, enriched);
            topicsUpdated++;
          } else {
            existingMap.set(topicId, enriched);
            topicsAdded++;
          }
        }
      }
    } catch (evErr: any) {
      warnings.push(`Vergadering ${ev.id}: ${evErr?.message || "kon details niet laden"}`);
    }
  }

  const allTopics = hydrateTopicsWithContributions(Array.from(existingMap.values()));
  db.councilAgendaTopics = allTopics;

  const notubizTopics = allTopics.filter(
    (t: any) => t?.source === "notubiz" || String(t?.id || "").startsWith("notubiz-")
  );
  const adaptive = calculateAdaptiveInterval(notubizTopics);

  db.councilScrapeSummary = {
    lastScrapedAt: new Date().toISOString(),
    totalMeetingsScraped: subMeetingsScraped || limitedEvents.length,
    totalTopics: notubizTopics.length,
    bespreekstukkenCount: notubizTopics.filter(
      (t: any) => t.category === "Oordeelvorming - bespreekstukken" && !t.isArchived
    ).length,
    archivedCount: notubizTopics.filter((t: any) => t.isArchived).length,
    status: "success",
    lastDiffCheckAt: new Date().toISOString(),
    diffsDetectedCount: (db.councilScrapeSummary?.diffsDetectedCount || 0) + totalDiffsDetected,
    lateDumpsDetectedCount:
      (db.councilScrapeSummary?.lateDumpsDetectedCount || 0) + totalLateDumpsDetected,
    activePollingIntervalMinutes: adaptive.intervalMinutes,
    nextExpectedCheckAt: new Date(Date.now() + adaptive.intervalMs).toISOString(),
  };

  // Automatically match and link topics to configured wijken & dorpen (e.g. Hoogeveen 32-area map)
  const distRes = redistributeCouncilTopicsToWijken(db, { activeProvider: "notubiz" });
  saveDbToSqlite(db);
  persistSqlite();
  invalidatePublicSiteSnapshot(db);

  // Also distribute all scraped NotuBiz documents into canonical dossiers & subdossiers per wijk/dorp
  let dossiersDocsAdded = 0;
  let dossiersWijkenUpgraded = 0;
  try {
    const dossierSyncRes = await syncNotubizAgendaToDossiers({
      pdfExtractBudget: isRetroactiveBackfill ? 8 : 12,
    });
    dossiersDocsAdded = dossierSyncRes.newDocsAdded;
    dossiersWijkenUpgraded = dossierSyncRes.upgradedWijkenCount;
  } catch (dErr: any) {
    warnings.push(`Dossierverdeling: ${dErr?.message || "overgeslagen"}`);
  }

  // Optionally trigger non-blocking clip extraction for newly recorded meetings when configured
  try {
    const effectiveSettings = getEffectivePartySettings();
    const hasTrackedSpeakers = (effectiveSettings.notubizTrackedSpeakers || []).some(
      (s) => s && s.enabled !== false
    );
    if (effectiveSettings.notubizClipAutoScan && hasTrackedSpeakers) {
      const { startNotubizClipSync } = await import("./notubizVideoClipperService.js");
      startNotubizClipSync({
        includeHistorical: false,
        maxMeetings: 6,
        maxClipsPerRun: 8,
      });
    }
  } catch {
    // Non-fatal: council document sync succeeded
  }

  return {
    provider: "notubiz",
    organisationId: orgId,
    municipalityName: muniName,
    portalUrl,
    meetingsFound: limitedEvents.length,
    subMeetingsScraped,
    topicsAdded,
    topicsUpdated,
    totalTopics: notubizTopics.length,
    documentsFound,
    documentsDownloaded,
    wijkTopicsMatched: distRes.topicsMatched,
    wijkLinksCreated: distRes.totalLinksCreated,
    dossiersDocsAdded,
    dossiersWijkenUpgraded,
    daysBack: effectiveDaysBack,
    syncedAt: new Date().toISOString(),
    warnings: warnings.slice(0, 10),
  };
}
