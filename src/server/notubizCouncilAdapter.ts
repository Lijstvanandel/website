import fs from "fs";
import path from "path";
import { CouncilAgendaTopic, CouncilDocument } from "../types/council.js";
import { getDbFromSqlite, saveDbToSqlite, persistSqlite } from "./sqliteDatabase.js";
import { hydrateTopicsWithContributions } from "./councilContributionVault.js";
import { enrichTopicWithStandpunten } from "../lib/standpuntMatcher.js";
import { isProceduralTopic, isSectionHeader } from "./councilScraperService.js";
import { safeFetchText, safeFetchBuffer, isAllowedOfficialUrl, DEFAULT_MAX_PDF_BYTES } from "./safeOutboundFetch.js";
import { getEffectivePartySettings, savePublicPartySettings } from "./partySettingsService.js";
import { redistributeCouncilTopicsToWijken } from "./wijkDistributionService.js";

const NOTUBIZ_API_BASE = "https://api.notubiz.nl";
const NOTUBIZ_API_VERSION = "1.10.8";

export interface NotubizOrganisationMatch {
  id: string;
  name: string;
  portalUrl?: string;
}

export interface NotubizSyncSummary {
  provider: "notubiz";
  organisationId: string;
  municipalityName: string;
  meetingsFound: number;
  topicsAdded: number;
  topicsUpdated: number;
  documentsFound: number;
  documentsDownloaded: number;
  wijkTopicsMatched: number;
  syncedAt: string;
  warnings: string[];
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

function sanitizeFilename(input: string): string {
  return String(input || "document")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 90) || "document";
}

function parseJsonSafe(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function fetchNotubizJson(url: string): Promise<any> {
  if (!isAllowedOfficialUrl(url)) {
    throw new Error(`Uitgaande URL niet toegestaan: ${url}`);
  }
  const text = await safeFetchText(url, {
    timeoutMs: 15_000,
    headers: {
      Accept: "application/json, text/plain, */*",
      "User-Agent": "LokalePartijPlatform-NotuBizAdapter/1.0",
    },
  });
  const parsed = parseJsonSafe(text);
  if (parsed) return parsed;
  // Fallback: minimal XML organisation extraction if NotuBiz returns XML
  return { __rawXml: text };
}

/**
 * Looks up a municipality in the public NotuBiz organisations endpoint (https://api.notubiz.nl/organisations).
 */
export async function discoverNotubizOrganisation(
  queryName: string
): Promise<{ found: NotubizOrganisationMatch | null; candidates: NotubizOrganisationMatch[] }> {
  const cleanQuery = String(queryName || "Hoogeveen").trim().toLowerCase();
  const url = `${NOTUBIZ_API_BASE}/organisations?format=json&version=${NOTUBIZ_API_VERSION}`;
  const data = await fetchNotubizJson(url);

  const candidates: NotubizOrganisationMatch[] = [];

  if (data && !data.__rawXml) {
    const rawList =
      Array.isArray(data?.organisations?.organisation)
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
        candidates.push({ id, name, portalUrl: portalUrl || undefined });
      }
    }
  } else if (typeof data?.__rawXml === "string") {
    const regex = /<organisation[^>]*id="(\d+)"[^>]*>[\s\S]*?<name>([^<]+)<\/name>/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(data.__rawXml)) !== null) {
      candidates.push({ id: match[1], name: match[2].trim() });
    }
  }

  const normalizedQuery = cleanQuery.replace(/^gemeente\s+/i, "").trim();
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

  return {
    found: partial,
    candidates: candidates
      .filter((c) => c.name.toLowerCase().includes(normalizedQuery))
      .slice(0, 12),
  };
}

/**
 * Tests the live NotuBiz connection for the configured or supplied municipality/organisation ID.
 */
export async function testNotubizConnection(params?: {
  municipalityName?: string;
  organisationId?: string;
}): Promise<{
  ok: boolean;
  organisationId: string;
  municipalityName: string;
  meetingsPreviewCount: number;
  sampleMeetings: Array<{ id: string; title: string; date: string }>;
  message: string;
}> {
  const settings = getEffectivePartySettings();
  let orgId = String(params?.organisationId || settings.notubizOrganisationId || "").trim();
  let muniName = String(params?.municipalityName || settings.notubizMunicipalityName || "Gemeente Hoogeveen").trim();

  if (!orgId) {
    const lookup = await discoverNotubizOrganisation(muniName);
    if (!lookup.found) {
      return {
        ok: false,
        organisationId: "",
        municipalityName: muniName,
        meetingsPreviewCount: 0,
        sampleMeetings: [],
        message: `Geen NotuBiz-organisatie gevonden voor "${muniName}". Vul eventueel handmatig het organisatie-ID in.`,
      };
    }
    orgId = lookup.found.id;
    muniName = lookup.found.name;
  }

  const events = await fetchNotubizEventsForOrg(orgId, 90, 90);
  const sample = events.slice(0, 5).map((ev) => ({
    id: ev.id,
    title: ev.title,
    date: ev.date,
  }));

  return {
    ok: true,
    organisationId: orgId,
    municipalityName: muniName,
    meetingsPreviewCount: events.length,
    sampleMeetings: sample,
    message: `Verbinding met NotuBiz geslaagd (${muniName}, ID ${orgId}): ${events.length} vergadering(en) gevonden in het actuele tijdvenster.`,
  };
}

interface NormalizedNotubizEvent {
  id: string;
  title: string;
  date: string;
  gremium: string;
  url: string;
}

function extractEventDate(ev: any): string {
  const raw =
    ev?.plannings?.[0]?.start_date ||
    ev?.start_date ||
    ev?.date ||
    ev?.meeting_date ||
    "";
  const m = String(raw).match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : new Date().toISOString().slice(0, 10);
}

async function fetchNotubizEventsForOrg(
  orgId: string,
  daysBack = 120,
  daysForward = 120
): Promise<NormalizedNotubizEvent[]> {
  const now = new Date();
  const fromDate = new Date(now.getTime() - daysBack * 86400 * 1000).toISOString().slice(0, 10);
  const toDate = new Date(now.getTime() + daysForward * 86400 * 1000).toISOString().slice(0, 10);

  const candidateUrls = [
    `${NOTUBIZ_API_BASE}/events?organisation_id=${encodeURIComponent(orgId)}&date_from=${fromDate}%2000:00:00&date_to=${toDate}%2023:59:59&format=json&version=${NOTUBIZ_API_VERSION}`,
    `${NOTUBIZ_API_BASE}/organisations/${encodeURIComponent(orgId)}/events?date_from=${fromDate}&date_to=${toDate}&format=json&version=${NOTUBIZ_API_VERSION}`,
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
          .map((ev: any) => {
            const id = String(ev?.id || ev?.event_id || "").trim();
            const title = String(
              ev?.attributes?.find?.((a: any) => a?.id === 1)?.value ||
                ev?.title ||
                ev?.name ||
                ev?.gremium?.title ||
                "Raadsvergadering"
            ).trim();
            const gremium = String(ev?.gremium?.title || ev?.gremium_name || "Gemeenteraad").trim();
            return {
              id,
              title,
              date: extractEventDate(ev),
              gremium,
              url: String(ev?.url || `https://hoogeveen.notubiz.nl/vergadering/${id}`),
            };
          })
          .filter((ev: NormalizedNotubizEvent) => Boolean(ev.id));
      }
    } catch {
      // Try next candidate endpoint
    }
  }
  return [];
}

function collectAgendaItemsAndDocs(
  node: any,
  out: Array<{ id: string; title: string; docs: Array<{ id: string; title: string; url: string }> }>
) {
  if (!node || typeof node !== "object") return;
  const items = Array.isArray(node.agenda_items)
    ? node.agenda_items
    : Array.isArray(node.agendapunten)
      ? node.agendapunten
      : [];

  for (const item of items) {
    const itemId = String(item?.id || "").trim();
    const title = String(
      item?.type_data?.attributes?.find?.((a: any) => a?.id === 1)?.value ||
        item?.title ||
        item?.name ||
        ""
    ).trim();

    const rawDocs = [
      ...(Array.isArray(item?.documents) ? item.documents : []),
      ...(Array.isArray(item?.attachments) ? item.attachments : []),
    ];
    const docs = rawDocs
      .map((d: any) => {
        const docId = String(d?.id || d?.document_id || "").trim();
        const docTitle = String(d?.title || d?.name || d?.filename || `Document ${docId}`).trim();
        const docUrl = String(
          d?.self ||
            d?.url ||
            (docId ? `${NOTUBIZ_API_BASE}/document/${docId}/1` : "")
        ).trim();
        return { id: docId || sanitizeFilename(docTitle), title: docTitle, url: docUrl };
      })
      .filter((d) => Boolean(d.url));

    if (itemId && title && !isSectionHeader(title) && !isProceduralTopic(title)) {
      out.push({ id: itemId, title, docs });
    }

    // Recurse into sub-agenda items if any
    if (Array.isArray(item?.agenda_items) && item.agenda_items.length > 0) {
      collectAgendaItemsAndDocs(item, out);
    }
  }
}

async function downloadNotubizPdf(
  docUrl: string,
  targetSlug: string,
  filePrefix: string
): Promise<string | null> {
  if (!docUrl || !isAllowedOfficialUrl(docUrl)) return null;
  try {
    const pubDir = path.join(process.cwd(), "public", "uploads", "documents", targetSlug);
    const distDir = path.join(process.cwd(), "dist", "uploads", "documents", targetSlug);
    if (!fs.existsSync(pubDir)) fs.mkdirSync(pubDir, { recursive: true });

    const fileName = `${sanitizeFilename(filePrefix)}.pdf`;
    const pubFile = path.join(pubDir, fileName);
    const distFile = path.join(distDir, fileName);
    const publicRelUrl = `/uploads/documents/${targetSlug}/${fileName}`;

    if (fs.existsSync(pubFile) && fs.statSync(pubFile).size > 200) {
      return publicRelUrl;
    }

    const res = await safeFetchBuffer(docUrl, {
      timeoutMs: 15_000,
      maxBytes: DEFAULT_MAX_PDF_BYTES,
      headers: { "User-Agent": "LokalePartijPlatform-NotuBizAdapter/1.0" },
    });

    if (res.buffer && res.buffer.length > 100 && res.buffer.subarray(0, 4).toString("ascii") === "%PDF") {
      fs.writeFileSync(pubFile, res.buffer);
      safeMirrorFile(pubFile, distFile);
      return publicRelUrl;
    }
  } catch {
    // Non-fatal: keep external official NotuBiz URL
  }
  return null;
}

/**
 * Fetches meetings, agenda topics and attached documents from NotuBiz (e.g. Gemeente Hoogeveen)
 * and merges them into the unified `councilAgendaTopics` store so fractielid assignment,
 * diff alerts, dossiers and automatic wijk/kern distribution work identically to iBabs.
 */
export async function scrapeNotubizCouncilAgendas(options?: {
  organisationId?: string;
  municipalityName?: string;
  downloadPdfs?: boolean;
  maxMeetings?: number;
}): Promise<NotubizSyncSummary> {
  const settings = getEffectivePartySettings();
  let orgId = String(options?.organisationId || settings.notubizOrganisationId || "").trim();
  let muniName = String(options?.municipalityName || settings.notubizMunicipalityName || "Gemeente Hoogeveen").trim();
  const warnings: string[] = [];

  if (!orgId) {
    const discovery = await discoverNotubizOrganisation(muniName);
    if (discovery.found) {
      orgId = discovery.found.id;
      muniName = discovery.found.name;
      try {
        savePublicPartySettings({ notubizOrganisationId: orgId, notubizMunicipalityName: muniName }, "notubiz-auto");
      } catch {
        // ignore persistence error
      }
    } else {
      throw new Error(
        `Kon geen NotuBiz organisatie-ID vinden voor "${muniName}". Vul het organisatie-ID in onder Partij-instellingen -> Raadsinformatiesysteem.`
      );
    }
  }

  const events = await fetchNotubizEventsForOrg(orgId, 120, 120);
  const limitedEvents = events.slice(0, options?.maxMeetings ?? 20);
  const folderSlug = sanitizeFilename(muniName.replace(/^gemeente\s+/i, "")).toLowerCase() || "hoogeveen";

  const db = getDbFromSqlite();
  if (!Array.isArray(db.councilAgendaTopics)) db.councilAgendaTopics = [];
  const existingMap = new Map<string, any>();
  for (const t of db.councilAgendaTopics) {
    if (t?.id) existingMap.set(String(t.id), t);
  }

  let topicsAdded = 0;
  let topicsUpdated = 0;
  let documentsFound = 0;
  let documentsDownloaded = 0;

  for (const ev of limitedEvents) {
    try {
      const detailUrl = `${NOTUBIZ_API_BASE}/events/meetings/${encodeURIComponent(ev.id)}?format=json&version=${NOTUBIZ_API_VERSION}`;
      const detail = await fetchNotubizJson(detailUrl);
      const meetingObj = detail?.meeting || detail?.event || detail || {};

      const extractedItems: Array<{ id: string; title: string; docs: Array<{ id: string; title: string; url: string }> }> = [];
      collectAgendaItemsAndDocs(meetingObj, extractedItems);

      // Also include top-level meeting documents if agenda_items had none
      if (extractedItems.length === 0 && Array.isArray(meetingObj?.documents) && meetingObj.documents.length > 0) {
        extractedItems.push({
          id: `meeting-${ev.id}`,
          title: ev.title,
          docs: meetingObj.documents.map((d: any) => ({
            id: String(d?.id || ""),
            title: String(d?.title || d?.name || "Vergaderstuk"),
            url: String(d?.self || d?.url || (d?.id ? `${NOTUBIZ_API_BASE}/document/${d.id}/1` : "")),
          })),
        });
      }

      for (const item of extractedItems) {
        const topicId = `notubiz-${orgId}-${item.id}`;
        const docs: CouncilDocument[] = [];

        for (const rawDoc of item.docs) {
          documentsFound++;
          let localPath: string | undefined;
          if (options?.downloadPdfs !== false && documentsDownloaded < 25) {
            const downloaded = await downloadNotubizPdf(
              rawDoc.url,
              folderSlug,
              `${ev.date}_${rawDoc.id}_${rawDoc.title}`
            );
            if (downloaded) {
              localPath = downloaded;
              documentsDownloaded++;
            }
          }
          docs.push({
            id: `nbdoc-${rawDoc.id}`,
            title: rawDoc.title,
            url: localPath || rawDoc.url,
            type: "pdf",
          } as CouncilDocument);
        }

        const existing = existingMap.get(topicId);
        const prevDocCount = Array.isArray(existing?.documents) ? existing.documents.length : 0;
        const hasDocumentDiff = Boolean(existing && docs.length > prevDocCount);

        const baseTopic: any = {
          ...(existing || {}),
          id: topicId,
          title: item.title,
          meetingId: `notubiz-ev-${ev.id}`,
          meetingTitle: `${ev.gremium} — ${ev.title}`,
          meetingDate: ev.date,
          meetingUrl: ev.url,
          source: "notubiz",
          municipality: muniName,
          documents: docs.length > 0 ? docs : existing?.documents || [],
          hasDocumentDiff: existing?.hasDocumentDiff || hasDocumentDiff,
          scrapedAt: new Date().toISOString(),
        };

        const enriched = enrichTopicWithStandpunten(baseTopic, db.speerpunten || []);
        if (existing) {
          existingMap.set(topicId, enriched);
          topicsUpdated++;
        } else {
          existingMap.set(topicId, enriched);
          topicsAdded++;
        }
      }
    } catch (evErr: any) {
      warnings.push(`Vergadering ${ev.id}: ${evErr?.message || "kon details niet laden"}`);
    }
  }

  db.councilAgendaTopics = hydrateTopicsWithContributions(Array.from(existingMap.values()));

  // Automatically match and link topics to configured wijken & dorpen (e.g. Hoogeveen map)
  const distRes = redistributeCouncilTopicsToWijken(db);
  saveDbToSqlite(db);
  persistSqlite();

  return {
    provider: "notubiz",
    organisationId: orgId,
    municipalityName: muniName,
    meetingsFound: limitedEvents.length,
    topicsAdded,
    topicsUpdated,
    documentsFound,
    documentsDownloaded,
    wijkTopicsMatched: distRes.topicsMatched,
    syncedAt: new Date().toISOString(),
    warnings: warnings.slice(0, 10),
  };
}
