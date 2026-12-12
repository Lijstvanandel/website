import * as cheerio from "cheerio";
import { CouncilAgendaTopic, CouncilDocument, CouncilTopicDiffAlert } from "../types/council.js";
import { getDbFromSqlite, saveDbToSqlite, initDatabase, persistSqlite } from "./sqliteDatabase.js";
import { hydrateTopicsWithContributions } from "./councilContributionVault.js";
import { notifyDocumentDiffDetected } from "./pushService.js";
import { enrichTopicWithStandpunten } from "../lib/standpuntMatcher.js";
import {
  getStandpuntBrandingContext,
  getEffectiveOtherPartiesManifestos,
} from "./partySettingsService.js";
import { invalidateDossierCache, distributeSteenwijkerlandDossiers } from "./dossierManager.js";
import {
  validateIbabsHtmlContract,
  isScraperCircuitOpen,
  sanitizeCleanText,
  isCorruptOrHtmlGarbage,
} from "./scraperContractValidator.js";
import { isAllowedOfficialUrl, safeFetchText, DEFAULT_MAX_HTML_BYTES } from "./safeOutboundFetch.js";
import { getEffectivePartySettings } from "./partySettingsService.js";

const BASE_URL = "https://steenwijkerland.bestuurlijkeinformatie.nl";
const AGENDAS_API_TEMPLATE = `${BASE_URL}/Agenda/RetrieveAgendasForYear?agendatypeId=100000059&year=`;

const MONTH_MAP: Record<string, string> = {
  januari: "01",
  februari: "02",
  maart: "03",
  april: "04",
  mei: "05",
  juni: "06",
  juli: "07",
  augustus: "08",
  september: "09",
  oktober: "10",
  november: "11",
  december: "12",
};

/**
 * Procedural keywords and remark patterns that should be filtered out from topics
 */
export const PROCEDURAL_KEYWORDS = [
  "opening",
  "sluiting",
  "agenda",
  "spreekrecht",
  "vragen",
  "besluitenlijst",
  "notulen",
  "mededelingen",
  "beediging",
  "beëdiging",
  "installatie",
  "afscheid",
  "toezegging",
  "advies van de commissie",
  "besluit",
  "pauze",
  "schorsing",
  "hervatting",
  "rondvraag",
  "insprekers",
  "onderwerp",
  "vragenhalfuur",
  "vragenhalfuurtje",
  "vragenkwartier",
];

export const SECTION_HEADER_PATTERNS = [
  "oordeelvorming - hamerstukken",
  "oordeelvorming - bespreekstukken",
  "beeldvorming - bespreekstukken",
  "beeldvorming - hamerstukken",
  "besluitvorming - hamerstukken",
  "besluitvorming - bespreekstukken",
  "hamerstukken",
  "bespreekstukken",
  "politieke markt",
  "raadsvergadering",
  "gemeenteraad",
  "raadsbijeenkomst",
  "presidium",
  "commissie",
  "informatief",
  "informatieve bijeenkomst",
  "algemeen",
];

export function isSectionHeader(rawTitle: string): boolean {
  if (!rawTitle) return true;
  const clean = rawTitle.toLowerCase().replace(/^\d+[.\s-]+/, "").replace(/\s+/g, " ").trim();
  return SECTION_HEADER_PATTERNS.some((h) => clean === h);
}

export function isProceduralTopic(rawTitle: string): boolean {
  if (!rawTitle) return true;
  const clean = rawTitle.toLowerCase().replace(/^\d+[.\s-]+/, "").replace(/\s+/g, " ").trim();
  
  if (
    clean === "opening" ||
    clean.startsWith("opening en") ||
    clean.startsWith("opening van") ||
    clean === "sluiting" ||
    clean.startsWith("sluiting van") ||
    clean === "vaststelling agenda" ||
    clean === "vaststellen agenda" ||
    clean === "vaststelling van de agenda" ||
    clean === "vaststellen van de agenda" ||
    clean === "spreekrecht" ||
    clean.startsWith("spreekrecht voor") ||
    clean.startsWith("spreekrecht burgers") ||
    clean === "rondvraag" ||
    clean === "vragenhalfuur" ||
    clean === "vragenhalfuurtje" ||
    clean === "vragenkwartier" ||
    clean.startsWith("gelegenheid om vragen") ||
    clean.startsWith("gelegenheid tot het stellen van vragen") ||
    clean.startsWith("vaststelling besluitenlijst") ||
    clean.startsWith("vaststellen besluitenlijst") ||
    clean.startsWith("vaststelling van de besluitenlijst") ||
    clean.startsWith("vaststellen van de besluitenlijst") ||
    clean.startsWith("vaststelling notulen") ||
    clean.startsWith("vaststellen notulen") ||
    clean === "pauze" ||
    clean === "schorsing" ||
    clean === "hervatting" ||
    clean === "mededelingen" ||
    clean === "ingekomen stukken en mededelingen" ||
    clean === "beediging" ||
    clean === "beëdiging" ||
    clean === "installatie" ||
    clean === "afscheid"
  ) {
    return true;
  }
  return false;
}

export function isRawDocumentFileName(rawTitle: string): boolean {
  if (!rawTitle) return true;
  const clean = rawTitle.toLowerCase().trim();
  if (/\d+\s*(kb|mb|gb)$/i.test(clean)) return true;
  if (/\.(pdf|docx|xlsx)$/i.test(clean)) return true;
  if (clean.includes("- raadsvoorstel") || clean.includes("- besluitenlijst") || clean.includes("- adviesnota")) return true;
  if (/^zienswijze\s+\d+/i.test(clean) || /^nieuw\s*-\s*/i.test(clean) || /^bijlage\s+\d+/i.test(clean)) return true;
  return false;
}

export function isInvalidOrJunkTopic(rawTitle: string): boolean {
  if (!rawTitle) return true;
  const tLower = rawTitle.toLowerCase().trim();
  if (tLower.startsWith("http://") || tLower.startsWith("https://")) return true;
  if (tLower.includes("de voorzitter sluit") || tLower.includes("de voorzitter opent") || tLower.includes("de voorzitter vermeld") || tLower.includes("zegt toe") || tLower.includes("toezegging")) {
    return true;
  }
  const JUNK = [
    "welkom",
    "vergaderingen",
    "overzichten",
    "wie is wie",
    "uw invloed",
    "veel gestelde vragen",
    "de griffie",
    "ibabs vergadermanagement",
    "bijlagen",
    "inloggen",
    "cookie",
    "cookies",
    "zoek",
    "zoeken",
    "privacy",
    "contact",
  ];
  if (JUNK.includes(tLower)) return true;
  if (/^(dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|maandag)\s+\d{1,2}\s+[a-z]+\s+\d{4}$/i.test(rawTitle)) return true;
  if (isSectionHeader(rawTitle)) return true;
  if (isProceduralTopic(rawTitle)) return true;
  if (isRawDocumentFileName(rawTitle)) return true;
  return false;
}

/**
 * Helper to parse Dutch date text like "dinsdag 8 december 2026" or "8 december 2026" into "2026-12-08"
 */
export function parseDutchDate(text: string, defaultYear?: number): { dateIso: string; display: string } {
  const clean = text.replace(/\s+/g, " ").trim();
  const yearMatch = clean.match(/\b(202[0-9]|203[0-9])\b/);
  const year = yearMatch ? yearMatch[1] : (defaultYear ? String(defaultYear) : String(new Date().getFullYear()));
  
  let day = "01";
  let month = "01";

  const dayMatch = clean.match(/\b([1-9]|[12][0-9]|3[01])\b/);
  if (dayMatch) {
    day = dayMatch[1].padStart(2, "0");
  }

  const lower = clean.toLowerCase();
  for (const [mName, mNum] of Object.entries(MONTH_MAP)) {
    if (lower.includes(mName)) {
      month = mNum;
      break;
    }
  }

  const dateIso = `${year}-${month}-${day}`;
  return { dateIso, display: clean };
}

/**
 * Scrape upcoming agenda meetings from steenwijkerland.bestuurlijkeinformatie.nl
 */
export async function scrapeCouncilAgendas(
  yearsOrOptions?: number[] | { years?: number[]; isManual?: boolean },
  options: { isManual?: boolean } = {}
) {
  let yearsToScrape: number[];
  let isManual = options?.isManual ?? false;
  if (Array.isArray(yearsOrOptions)) {
    yearsToScrape = yearsOrOptions;
  } else if (yearsOrOptions && typeof yearsOrOptions === "object") {
    yearsToScrape = Array.isArray(yearsOrOptions.years) ? yearsOrOptions.years : [new Date().getFullYear(), new Date().getFullYear() + 1];
    if (yearsOrOptions.isManual !== undefined) isManual = yearsOrOptions.isManual;
  } else {
    yearsToScrape = [new Date().getFullYear(), new Date().getFullYear() + 1];
  }

  console.log(`[RAADSPANEEL SCRAPER] Start scraping voor gemeenteraad Steenwijkerland (jaren: ${yearsToScrape.join(", ")})...`);
  
  // Circuit Breaker check (manual trigger resets circuit to allow fresh probe)
  if (isScraperCircuitOpen("ibabs_steenwijkerland", isManual)) {
    throw new Error("CIRCUIT_OPEN: iBabs lay-out gewijzigd of geblokkeerd. Schrijfoperaties gepauzeerd ter bescherming van database.");
  }

  // Ensure DB is initialized
  await initDatabase();

  const scrapedMeetingLinks: { url: string; dateDisplay: string; year: number }[] = [];

  const AGENDA_TYPES = [
    { id: "100000059", name: "Politieke Markt" },
    { id: "100000005", name: "Raadsvergadering" },
  ];

  for (const year of yearsToScrape) {
    for (const agType of AGENDA_TYPES) {
      try {
        const url = `${BASE_URL}/Agenda/RetrieveAgendasForYear?agendatypeId=${agType.id}&year=${year}`;
        console.log(`[RAADSPANEEL SCRAPER] Ophalen agenda index voor ${agType.name} (${year}) van ${url}`);
        
        const indexResp = await safeFetchText(url, {
          maxBytes: DEFAULT_MAX_HTML_BYTES,
          timeoutMs: 15000,
        });

        if (!indexResp) {
          console.warn(`[RAADSPANEEL SCRAPER] Kon index voor ${agType.name} ${year} niet veilig ophalen.`);
          continue;
        }

        const html = indexResp.text;
        
        // Contract check on index response
        const contract = validateIbabsHtmlContract(html, url);
        if (!contract.isValid) {
          console.warn(`[RAADSPANEEL SCRAPER] iBabs contract mismatch op index ${url}: ${contract.reason}`);
          continue;
        }

        const $ = cheerio.load(html);

        // Search for links inside .agenda-link or <a href*="/Agenda/Index/">
        $("li.agenda-link a, a[href*='/Agenda/Index/']").each((_, el) => {
          const href = $(el).attr("href");
          if (!href) return;
          
          const fullUrl = href.startsWith("http") ? href : `${BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;
          if (!isAllowedOfficialUrl(fullUrl)) return;
          // Extract meeting date text
          const titleText = $(el).find(".agenda-link-title").text() || $(el).text() || "";
          const cleanTitle = titleText.replace(/\s+/g, " ").trim();
          
          if (!scrapedMeetingLinks.some((m) => m.url === fullUrl)) {
            scrapedMeetingLinks.push({
              url: fullUrl,
              dateDisplay: cleanTitle,
              year,
            });
          }
        });
      } catch (err: unknown) {
        const error = err as Error;
        console.error(`[RAADSPANEEL SCRAPER] Fout bij ophalen index ${agType.name} ${year}:`, error?.message);
      }
    }
  }

  console.log(`[RAADSPANEEL SCRAPER] ${scrapedMeetingLinks.length} vergaderingen gevonden. Nu details & bespreekstukken ophalen...`);

  const db = getDbFromSqlite();
  const existingTopics: CouncilAgendaTopic[] = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];
  const existingTopicsMap = new Map<string, CouncilAgendaTopic>();
  for (const t of existingTopics) {
    // CRITICAL: NEVER filter out topics that have user contributions, notes, assignments, or are parked!
    if (t.isParked || t.bijdragePolitiekeMarkt || t.bijdrageRaadsvergadering || t.assignedTo || (t.notes && t.notes.length > 0) || t.compiledDossier || t.markAsHamerstuk) {
      existingTopicsMap.set(t.id, t);
      continue;
    }
    if (!isInvalidOrJunkTopic(t.title)) {
      existingTopicsMap.set(t.id, t);
    }
  }

  let totalNewOrUpdated = 0;
  let bespreekstukkenFound = 0;
  let totalDiffsDetected = 0;
  let totalLateDumpsDetected = 0;

  // Process meetings with concurrency batching for ultra-fast scraping (2-3s total)
  const batchSize = 4;
  for (let i = 0; i < scrapedMeetingLinks.length; i += batchSize) {
    const batch = scrapedMeetingLinks.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (meeting) => {
        try {
          const meetingIdMatch = meeting.url.match(/Index\/([a-zA-Z0-9-]+)/i);
          const meetingId = meetingIdMatch ? meetingIdMatch[1] : Buffer.from(meeting.url).toString("hex").slice(0, 16);

          if (!isAllowedOfficialUrl(meeting.url)) {
            return;
          }

          const meetingResp = await safeFetchText(meeting.url, {
            maxBytes: DEFAULT_MAX_HTML_BYTES,
            timeoutMs: 15000,
          });

          if (!meetingResp) {
            console.warn(`[RAADSPANEEL SCRAPER] Kon vergadering ${meeting.url} niet veilig openen.`);
            return;
          }

          const meetingHtml = meetingResp.text;
          
          // Contract validation on individual meeting page
          const meetingContract = validateIbabsHtmlContract(meetingHtml, meeting.url);
          if (!meetingContract.isValid) {
            console.warn(`[RAADSPANEEL SCRAPER] iBabs meeting layout mismatch bij ${meeting.url}: ${meetingContract.reason}`);
            return;
          }

          const $ = cheerio.load(meetingHtml);

          // Meeting title
          const rawPageTitle = $("h1, .page-title, .agenda-title").first().text().replace(/\s+/g, " ").trim() || "Raadsbijeenkomst Steenwijkerland";
          const pageTitle = sanitizeCleanText(rawPageTitle) || "Raadsbijeenkomst Steenwijkerland";
          
          // Determine date
          const parsedDate = parseDutchDate(meeting.dateDisplay || pageTitle, meeting.year);

          // Junk / Navigation titles to ignore
          const JUNK_TITLES = new Set([
            "welkom",
            "vergaderingen",
            "overzichten",
            "wie is wie",
            "uw invloed",
            "veel gestelde vragen",
            "de griffie",
            "ibabs vergadermanagement",
            "bijlagen",
            "inloggen",
            "cookie",
            "cookies",
            "zoek",
            "zoeken",
            "privacy",
            "contact",
          ]);

          // Category tracking
          let currentSectionCategory = "Algemeen";

          // Scan actual .agenda-item panels
          $(".panel.agenda-item, .agenda-item").each((index, itemEl) => {
            const itemNumber = $(itemEl).find(".panel-id").first().text().trim() || `${index + 1}`;
            const rawTitle = $(itemEl).find(".panel-title-label, .panel-title, h3, h4").first().text().replace(/\s+/g, " ").trim();
            const cleanTitle = sanitizeCleanText(rawTitle);
            
            if (!cleanTitle || isCorruptOrHtmlGarbage(cleanTitle)) return;

            // Check if this is a section category header (e.g. "4 Oordeelvorming - hamerstukken" or "Bespreekstukken")
            if (isSectionHeader(rawTitle)) {
              const lower = rawTitle.toLowerCase();
              if (lower.includes("hamerstuk")) {
                currentSectionCategory = "Oordeelvorming - hamerstukken";
              } else if (lower.includes("bespreekstuk")) {
                currentSectionCategory = "Oordeelvorming - bespreekstukken";
              } else if (lower.includes("informatief")) {
                currentSectionCategory = "Informatief";
              }
              return; // Category headers are NOT standalone agenda topics!
            }

            // Ignore pure navigation junk, remarks, procedural topics (e.g. Besluitenlijst, Vragen stellen, Sluiting, Opening, Toezeggingen)
            if (isInvalidOrJunkTopic(rawTitle)) {
              return;
            }

            // Extract attached documents within this agenda item only
            const docLinks: CouncilDocument[] = [];
            $(itemEl).find(".list-attachments a[href*='/Agenda/Document/'], a[href*='/Agenda/Document/'], a[href*='/Document/'], a[href*='.pdf']").each((_, docEl) => {
              const docHref = $(docEl).attr("href");
              if (!docHref) return;

              const fullDocUrl = docHref.startsWith("http") ? docHref : `${BASE_URL}${docHref.startsWith("/") ? "" : "/"}${docHref}`;
              
              // Clone and remove badge/icon text for clean title
              const clone = $(docEl).clone();
              const badgeSize = clone.find(".badge").text().trim();
              clone.find(".badge, .icon, .sr-only").remove();
              let docTitle = clone.text().replace(/\s+/g, " ").trim();

              if (!docTitle) {
                docTitle = $(docEl).attr("title") || `Bijlage document`;
              }
              if (badgeSize && !docTitle.includes(badgeSize)) {
                docTitle = `${docTitle} (${badgeSize})`;
              }

              // Sanitize docTitle against HTML tags or garbage
              docTitle = sanitizeCleanText(docTitle) || "Bijlage document";
              if (isCorruptOrHtmlGarbage(docTitle)) {
                docTitle = `Bijlage document`;
              }

              const docIdMatch = fullDocUrl.match(/documentId=([a-zA-Z0-9-]+)/i) || fullDocUrl.match(/Document\/([a-zA-Z0-9-]+)/i);
              const docId = docIdMatch ? docIdMatch[1] : Buffer.from(fullDocUrl).toString("hex").slice(0, 16);

              if (!docLinks.some((d) => d.id === docId)) {
                docLinks.push({
                  id: docId,
                  title: docTitle,
                  url: fullDocUrl,
                  fileType: fullDocUrl.toLowerCase().endsWith(".xlsx") || docTitle.toLowerCase().includes("excel") || docTitle.toLowerCase().includes(".xlsx") ? "XLS" : (fullDocUrl.toLowerCase().endsWith(".docx") || fullDocUrl.toLowerCase().endsWith(".doc")) ? "DOC" : "PDF",
                  viewedBy: [],
                });
              }
            });

            // If an item has 0 documents and title is less than 15 chars or purely generic, skip
            if (docLinks.length === 0 && (rawTitle.length < 15 || rawTitle.split(" ").length < 3)) {
              return;
            }

            // Determine category & relevance
            let topicCategory = currentSectionCategory;
            const lowerTitle = rawTitle.toLowerCase();
            if (lowerTitle.includes("bespreekstuk") || lowerTitle.includes("oordeelvorming")) {
              topicCategory = "Oordeelvorming - bespreekstukken";
            } else if (lowerTitle.includes("hamerstuk")) {
              topicCategory = "Oordeelvorming - hamerstukken";
            } else if (docLinks.length > 0 && topicCategory === "Algemeen") {
              topicCategory = "Oordeelvorming - bespreekstukken";
            }

            if (topicCategory === "Oordeelvorming - bespreekstukken") {
              bespreekstukkenFound++;
            }

            const bodyDescription = $(itemEl).find(".panel-body .text").first().text().replace(/\s+/g, " ").trim() || "";
            const topicId = `topic_${meetingId}_${itemNumber.replace(/[^a-zA-Z0-9]/g, "_")}`;
            const existing = existingTopicsMap.get(topicId);

            const meetingDateObj = new Date(parsedDate.dateIso);
            const nowTime = Date.now();
            const hoursUntilMeeting = (meetingDateObj.getTime() - nowTime) / (1000 * 60 * 60);
            const dayOfWeek = new Date().getDay(); // 0=Sun, 1=Mon, ..., 4=Thu, 5=Fri
            const isWithin48h = hoursUntilMeeting <= 48 && hoursUntilMeeting >= -12;
            const isThursdayOrFriday = dayOfWeek === 4 || dayOfWeek === 5;
            const isLateDumpWindow = isWithin48h || (isThursdayOrFriday && hoursUntilMeeting <= 96 && hoursUntilMeeting > 0);

            const existingDocs = existing?.documents || [];
            const detectedNewDocs: CouncilDocument[] = [];
            let topicHasLateDump = existing?.hasRecentDump || false;

            // Merge viewed status and identify brand new documents
            const mergedDocs: CouncilDocument[] = docLinks.map((newDoc) => {
              const existingDoc = existingDocs.find(
                (d) => d.id === newDoc.id ||
                       (d.url && newDoc.url && d.url.toLowerCase().trim() === newDoc.url.toLowerCase().trim()) ||
                       d.title.toLowerCase().trim() === newDoc.title.toLowerCase().trim()
              );

              if (existingDoc) {
                return {
                  ...newDoc,
                  addedAt: existingDoc.addedAt || existing?.scrapedAt || new Date().toISOString(),
                  isLateDump: existingDoc.isLateDump || false,
                  isNewAfterCompile: existingDoc.isNewAfterCompile || false,
                  viewedBy: existingDoc.viewedBy || [],
                };
              } else {
                // Brand new document on this topic
                const isDump = (existing && existingDocs.length > 0) ? isLateDumpWindow : false;
                if (isDump) {
                  topicHasLateDump = true;
                }
                const isAfterCompile = !!(
                  existing?.compiledDossier &&
                  new Date().getTime() > new Date(existing.compiledDossier.compiledAt).getTime()
                );

                const docWithMeta: CouncilDocument = {
                  ...newDoc,
                  addedAt: new Date().toISOString(),
                  isLateDump: isDump,
                  isNewAfterCompile: isAfterCompile,
                  viewedBy: [],
                };

                if (existing && existingDocs.length > 0) {
                  detectedNewDocs.push(docWithMeta);
                }
                return docWithMeta;
              }
            });

            // Create diff alerts if new docs were added to an already existing topic (the Friday dump detector)
            const newDiffAlerts: CouncilTopicDiffAlert[] = [];
            if (detectedNewDocs.length > 0 && existing && existingDocs.length > 0) {
              totalDiffsDetected += detectedNewDocs.length;
              if (topicHasLateDump) {
                totalLateDumpsDetected += detectedNewDocs.length;
              }

              for (const nd of detectedNewDocs) {
                const isBespreek = topicCategory === "Oordeelvorming - bespreekstukken" || rawTitle.toLowerCase().includes("bespreek");
                const summaryMsg = nd.isLateDump
                  ? `[VRIJDAGMIDDAG-DUMP: Nieuw document toegevoegd aan ${isBespreek ? "Bespreekstuk" : "Agendapunt"} "${rawTitle}"]: "${nd.title}"`
                  : `[UPDATE DETECTEERD: Nieuw document toegevoegd aan ${isBespreek ? "Bespreekstuk" : "Agendapunt"} "${rawTitle}"]: "${nd.title}"`;

                const alertItem: CouncilTopicDiffAlert = {
                  id: `diff_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
                  topicId,
                  detectedAt: new Date().toISOString(),
                  type: "new_document",
                  documentTitle: nd.title,
                  documentUrl: nd.url,
                  documentId: nd.id,
                  summary: summaryMsg,
                  isDumpAlert: !!nd.isLateDump,
                  hoursBeforeMeeting: Math.round(hoursUntilMeeting),
                  dismissed: false,
                };
                newDiffAlerts.push(alertItem);

                console.warn(`[DIFF-CHECKER] 🚨 ${summaryMsg} (${hoursUntilMeeting.toFixed(1)}u voor debat)`);

                // Asynchronously send push notification
                notifyDocumentDiffDetected(
                  db,
                  { id: topicId, title: rawTitle, category: topicCategory, assignedTo: existing?.assignedTo },
                  { documentTitle: nd.title, isLateDump: !!nd.isLateDump, hoursBeforeMeeting: Math.round(hoursUntilMeeting) },
                  saveDbToSqlite
                ).catch((pErr) => console.error("[DIFF NOTIFY FOUT]", pErr));
              }
            }

            const hasNewSinceCompile = existing?.compiledDossier
              ? (existing.hasNewDocumentsSinceCompile || detectedNewDocs.length > 0)
              : false;
            const newCountSinceCompile = (existing?.newDocumentsCountSinceCompile || 0) + (existing?.compiledDossier ? detectedNewDocs.length : 0);

            const updatedTopic: CouncilAgendaTopic = {
              id: topicId,
              municipality: "steenwijkerland",
              meetingId,
              meetingDate: parsedDate.dateIso,
              meetingDateDisplay: parsedDate.display,
              meetingTitle: pageTitle,
              meetingType: pageTitle.includes("Oordeel") ? "Oordeelsvormend" : "Raadsvergadering",
              agendaItemNumber: itemNumber,
              title: rawTitle,
              description: existing?.description || bodyDescription.slice(0, 800),
              assignedTo: existing?.assignedTo || null,
              assignedName: existing?.assignedName || null,
              assignedAt: existing?.assignedAt || null,
              documents: mergedDocs,
              notes: existing?.notes || [],
              isArchived: existing?.isArchived || false,
              archivedAt: existing?.archivedAt || null,
              sourceUrl: meeting.url,
              scrapedAt: new Date().toISOString(),
              // Status & Geparkeerd state
              status: existing?.status || (existing?.isParked ? "geparkeerd" : (topicCategory.includes("bespreekstuk") ? "bespreekstuk" : "in_behandeling")),
              isParked: existing?.isParked || false,
              parkedReason: existing?.parkedReason,
              parkedAt: existing?.parkedAt || null,
              parkedBy: existing?.parkedBy || null,
              previousCategory: existing?.previousCategory || null,
              category: existing?.isParked ? (existing.category || topicCategory) : topicCategory,

              // CRITICAL: Always preserve compiled support dossier and contributions
              compiledDossier: existing?.compiledDossier || null,
              linkedDossierSlug: existing?.linkedDossierSlug || null,
              linkedDossierId: existing?.linkedDossierId || null,
              bijdragePolitiekeMarkt: existing?.bijdragePolitiekeMarkt || "",
              bijdrageRaadsvergadering: existing?.bijdrageRaadsvergadering || "",
              markAsHamerstuk: existing?.markAsHamerstuk || false,
              // Diff Checker & Late Dump state
              hasRecentDump: topicHasLateDump,
              hasDocumentDiff: (existing?.hasDocumentDiff && (existing.diffAlerts || []).some((a) => !a.dismissed)) || detectedNewDocs.length > 0,
              lastDiffDetectedAt: detectedNewDocs.length > 0 ? new Date().toISOString() : (existing?.lastDiffDetectedAt || null),
              diffAlerts: [...newDiffAlerts, ...(existing?.diffAlerts || [])],
              hasNewDocumentsSinceCompile: hasNewSinceCompile,
              newDocumentsCountSinceCompile: newCountSinceCompile,
            };

            existingTopicsMap.set(topicId, updatedTopic);
            totalNewOrUpdated++;
          });
        } catch (meetingErr: unknown) {
          const error = meetingErr as Error;
          console.error(`[RAADSPANEEL SCRAPER] Fout bij verwerken vergadering ${meeting.url}:`, error?.message);
        }
      })
    );
  }

  // Purge any older junk entries, procedural remarks, section headers, or loose file records
  for (const [id, topic] of existingTopicsMap.entries()) {
    // CRITICAL: NEVER purge topics that have been parked, assigned, have notes, or have user contributions!
    if (topic.isParked || topic.bijdragePolitiekeMarkt || topic.bijdrageRaadsvergadering || topic.assignedTo || (topic.notes && topic.notes.length > 0)) {
      continue;
    }

    if (isInvalidOrJunkTopic(topic.title)) {
      existingTopicsMap.delete(id);
      continue;
    }
    // Also purge if topic has 0 documents and is not assigned and has no notes
    if (
      (!topic.documents || topic.documents.length === 0) &&
      !topic.assignedTo &&
      (!topic.notes || topic.notes.length === 0) &&
      (topic.title.length < 15 || topic.title.split(" ").length < 3)
    ) {
      existingTopicsMap.delete(id);
    }
  }

  // Auto-archive topics older than 7 days after the meeting date
  const now = new Date();
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  let archivedCount = 0;

  const finalList: CouncilAgendaTopic[] = [];
  for (const topic of existingTopicsMap.values()) {
    try {
      const mDate = new Date(topic.meetingDate);
      if (!isNaN(mDate.getTime())) {
        const diff = now.getTime() - mDate.getTime();
        // NEVER auto-archive parked topics: parked items are explicitly on hold until unparked!
        if (diff > SEVEN_DAYS_MS && !topic.isArchived && !topic.isParked) {
          topic.isArchived = true;
          topic.archivedAt = new Date().toISOString();
          archivedCount++;
        }
      }
    } catch (_e) {
      // ignore invalid date
    }
    finalList.push(topic);
  }

  // Sort: upcoming first (by meetingDate ascending), then archived
  finalList.sort((a, b) => {
    if (a.isArchived !== b.isArchived) return a.isArchived ? 1 : -1;
    return a.meetingDate.localeCompare(b.meetingDate);
  });

  // Idempotency & Safety guard: If scraper found 0 meetings while existing topics existed,
  // do NOT wipe or overwrite existing topics with empty data!
  if (scrapedMeetingLinks.length === 0 && existingTopics.length > 0) {
    console.warn("[RAADSPANEEL SCRAPER] Geen nieuwe vergaderingen gevonden op iBabs; bestaande agendapunten veilig behouden ter bescherming van data-integriteit.");
    return db.councilScrapeSummary || {
      lastScrapedAt: new Date().toISOString(),
      totalMeetingsScraped: 0,
      totalTopics: existingTopics.length,
      bespreekstukkenCount: existingTopics.filter((t) => t.category === "Oordeelvorming - bespreekstukken" && !t.isArchived).length,
      archivedCount: 0,
      status: "success",
    };
  }

  // Calculate adaptive interval based on upcoming meetings
  const adaptive = calculateAdaptiveInterval(finalList);

  // Enrich each topic with party policy standpunten matching
  const enrichOptions = {
    branding: getStandpuntBrandingContext(),
    otherPartiesManifestos: getEffectiveOtherPartiesManifestos(),
  };
  const enrichedFinalList = finalList.map((t) => enrichTopicWithStandpunten(t, enrichOptions));

  // Save in SQLite - preserving all existing topics by id across all municipalities
  const existingTopicsAll: CouncilAgendaTopic[] = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];
  const topicsMap = new Map<string, CouncilAgendaTopic>();
  existingTopicsAll.forEach((t) => { if (t?.id) topicsMap.set(t.id, t); });
  enrichedFinalList.forEach((t) => { if (t?.id) topicsMap.set(t.id, t); });
  db.councilAgendaTopics = hydrateTopicsWithContributions(Array.from(topicsMap.values()));
  db.councilScrapeSummary = {
    lastScrapedAt: new Date().toISOString(),
    totalMeetingsScraped: scrapedMeetingLinks.length,
    totalTopics: enrichedFinalList.length,
    bespreekstukkenCount: enrichedFinalList.filter((t) => t.category === "Oordeelvorming - bespreekstukken" && !t.isArchived).length,
    archivedCount,
    status: "success",
    // Watchdog diff checker telemetry
    lastDiffCheckAt: new Date().toISOString(),
    diffsDetectedCount: (db.councilScrapeSummary?.diffsDetectedCount || 0) + totalDiffsDetected,
    lateDumpsDetectedCount: (db.councilScrapeSummary?.lateDumpsDetectedCount || 0) + totalLateDumpsDetected,
    activePollingIntervalMinutes: adaptive.intervalMinutes,
    nextExpectedCheckAt: new Date(Date.now() + adaptive.intervalMs).toISOString(),
  };

  saveDbToSqlite(db);
  console.log(`[RAADSPANEEL SCRAPER] Klaar! ${finalList.length} agendapunten opgeslagen (${bespreekstukkenFound} bespreekstukken, ${archivedCount} gearchiveerd). Diff-alerts: ${totalDiffsDetected} nieuw, ${totalLateDumpsDetected} late dumps.`);

  // Directe automatische synchronisatie en verdeling over de dossiers en subdossiers
  try {
    await distributeSteenwijkerlandDossiers();
    console.log("[RAADSPANEEL SCRAPER] Dossierverdeling over sub(dossiers) direct gesynchroniseerd.");
  } catch (distErr: any) {
    console.warn("[RAADSPANEEL SCRAPER] Auto-dossierverdeling fout:", distErr?.message);
  }

  // Schedule next watchdog diff-check run adaptively
  scheduleNextWatchdogScrape(adaptive.intervalMs);
  console.log(`[iBABS WATCHDOG] Volgende automatische diff-check gepland over ${adaptive.intervalMinutes} min. Reden: ${adaptive.reason}`);

  return db.councilScrapeSummary;
}

/**
 * Calculates adaptive polling interval:
 * - 60 minutes (1 uur) if an upcoming meeting is within 24 hours.
 * - 120 minutes (2 uur) if within 48 hours.
 * - 1440 minutes (24 uur) otherwise.
 */
export function calculateAdaptiveInterval(topics: CouncilAgendaTopic[]): {
  intervalMs: number;
  intervalMinutes: number;
  reason: string;
} {
  const now = Date.now();
  let minHoursUntil = Infinity;

  for (const topic of topics) {
    if (topic.isArchived) continue;
    try {
      const mDate = new Date(topic.meetingDate);
      if (!isNaN(mDate.getTime())) {
        const hours = (mDate.getTime() - now) / (1000 * 60 * 60);
        // Upcoming meeting within reasonable window or active today
        if (hours >= -6 && hours < minHoursUntil) {
          minHoursUntil = hours;
        }
      }
    } catch (_e) {
      // ignore
    }
  }

  if (minHoursUntil <= 24) {
    return {
      intervalMs: 60 * 60 * 1000, // 1 hour
      intervalMinutes: 60,
      reason: `Aanstaande raadsvergadering binnen ${Math.max(0, Math.round(minHoursUntil))} uur! Watchdog pollt elk uur op 'vrijdagmiddag-dumps'.`,
    };
  }

  if (minHoursUntil <= 48) {
    return {
      intervalMs: 2 * 60 * 60 * 1000, // 2 hours
      intervalMinutes: 120,
      reason: `Vergadering binnen ${Math.round(minHoursUntil)} uur. Watchdog pollt elke 2 uur op tussentijdse toevoegingen.`,
    };
  }

  return {
    intervalMs: 24 * 60 * 60 * 1000, // 24 hours
    intervalMinutes: 1440,
    reason: `Geen directe vergadering binnen 48 uur. Dagelijkse controle actief.`,
  };
}

/**
 * Adaptive Watchdog Scheduler
 */
let watchdogTimer: NodeJS.Timeout | null = null;

export async function runActiveProviderCouncilSync(options?: { isManual?: boolean }) {
  const settings = getEffectivePartySettings();
  if (!options?.isManual && settings.autoSyncEnabled === false) {
    console.log("[RAADSPANEEL WATCHDOG] Automatische synchronisatie staat uit in partij-instellingen; cyclus overgeslagen.");
    return null;
  }

  if (settings.councilProvider === "notubiz") {
    const { scrapeNotubizCouncilAgendas } = await import("./notubizCouncilAdapter.js");
    const summary = await scrapeNotubizCouncilAgendas();
    const db = getDbFromSqlite();
    const nbTopics = (Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : []).filter(
      (t: any) => t?.source === "notubiz" || String(t?.id || "").startsWith("notubiz-")
    );
    const adaptive = calculateAdaptiveInterval(nbTopics);
    scheduleNextWatchdogScrape(adaptive.intervalMs);
    console.log(`[NotuBiz WATCHDOG] Volgende automatische controle voor ${settings.notubizMunicipalityName} gepland over ${adaptive.intervalMinutes} min.`);
    return summary;
  }

  return scrapeCouncilAgendas(undefined, { isManual: options?.isManual });
}

export function scheduleNextWatchdogScrape(delayMs: number) {
  if (watchdogTimer) {
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }

  watchdogTimer = setTimeout(async () => {
    console.log("[RAADSPANEEL WATCHDOG] Starten van geplande automatische scrape en diff-check cyclus...");
    try {
      await runActiveProviderCouncilSync({ isManual: false });
    } catch (err: any) {
      console.error("[RAADSPANEEL WATCHDOG FOUT]:", err?.message);
      // Retry in 30 minutes on error
      scheduleNextWatchdogScrape(30 * 60 * 1000);
    }
  }, delayMs);
}

export function startCouncilWatchdogScheduler() {
  // Initial run after 5 seconds on startup (strictly follows active councilProvider: iBabs or NotuBiz)
  setTimeout(() => {
    runActiveProviderCouncilSync({ isManual: false }).catch((err) =>
      console.error("[RAADSPANEEL SCRAPER INIT FOUT]:", err)
    );
  }, 5000);
}

// Alias for backwards compatibility
export const startDailyCouncilScraper = startCouncilWatchdogScheduler;

/**
 * Dismiss diff alerts on a specific topic (user acknowledges the update)
 */
export function dismissTopicDiffAlert(topicId: string, username?: string): CouncilAgendaTopic | null {
  const db = getDbFromSqlite();
  const topics: CouncilAgendaTopic[] = db.councilAgendaTopics || [];
  const topic = topics.find((t) => t.id === topicId);
  if (!topic) return null;

  topic.hasDocumentDiff = false;
  topic.hasRecentDump = false;
  topic.hasNewDocumentsSinceCompile = false;
  topic.newDocumentsCountSinceCompile = 0;

  if (Array.isArray(topic.diffAlerts)) {
    for (const alert of topic.diffAlerts) {
      alert.dismissed = true;
      alert.dismissedAt = new Date().toISOString();
      if (username) alert.dismissedBy = username;
    }
  }

  if (Array.isArray(topic.documents)) {
    for (const doc of topic.documents) {
      doc.isLateDump = false;
      doc.isNewAfterCompile = false;
    }
  }

  saveDbToSqlite(db);
  try {
    persistSqlite();
  } catch (_pErr) {
    // Ignore persist errors
  }
  return topic;
}

/**
 * Dismiss all diff alerts across all topics
 */
export function dismissAllDiffAlerts(username?: string): number {
  const db = getDbFromSqlite();
  const topics: CouncilAgendaTopic[] = db.councilAgendaTopics || [];
  let updatedCount = 0;

  for (const topic of topics) {
    const hasAnyAlertOrDump =
      topic.hasDocumentDiff ||
      topic.hasRecentDump ||
      topic.hasNewDocumentsSinceCompile ||
      (Array.isArray(topic.diffAlerts) && topic.diffAlerts.some((a) => !a.dismissed)) ||
      (Array.isArray(topic.documents) && topic.documents.some((d) => d.isLateDump || d.isNewAfterCompile));

    if (hasAnyAlertOrDump) {
      topic.hasDocumentDiff = false;
      topic.hasRecentDump = false;
      topic.hasNewDocumentsSinceCompile = false;
      topic.newDocumentsCountSinceCompile = 0;

      if (Array.isArray(topic.diffAlerts)) {
        for (const alert of topic.diffAlerts) {
          alert.dismissed = true;
          alert.dismissedAt = new Date().toISOString();
          if (username) alert.dismissedBy = username;
        }
      }

      if (Array.isArray(topic.documents)) {
        for (const doc of topic.documents) {
          doc.isLateDump = false;
          doc.isNewAfterCompile = false;
        }
      }

      updatedCount++;
    }
  }

  // Safety pass: ensure all topics and documents are completely reset
  for (const topic of topics) {
    topic.hasDocumentDiff = false;
    topic.hasRecentDump = false;
    topic.hasNewDocumentsSinceCompile = false;
    topic.newDocumentsCountSinceCompile = 0;
    if (Array.isArray(topic.diffAlerts)) {
      for (const alert of topic.diffAlerts) {
        alert.dismissed = true;
      }
    }
    if (Array.isArray(topic.documents)) {
      for (const doc of topic.documents) {
        doc.isLateDump = false;
        doc.isNewAfterCompile = false;
      }
    }
  }

  db.councilAgendaTopics = topics;
  saveDbToSqlite(db);
  try {
    persistSqlite();
  } catch (_pErr) {
    // Ignore persist errors
  }
  return updatedCount;
}

/**
 * Clear all unassigned topics, leaving topics that are assigned or have notes/activity intact.
 */
export function clearUnassignedCouncilTopics(
  targetProvider: "ibabs" | "notubiz" | "steenwijkerland" = "ibabs"
): { removedCount: number; remainingCount: number } {
  const db = getDbFromSqlite();
  const allTopics: CouncilAgendaTopic[] = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];
  const isNotubizTarget = targetProvider === "notubiz";
  const matchesProvider = (t: any) => {
    const isNb = t?.source === "notubiz" || String(t?.id || "").startsWith("notubiz-");
    return isNotubizTarget ? isNb : !isNb;
  };

  const existingTopics = allTopics.filter(matchesProvider);
  const otherTopics = allTopics.filter((t) => !matchesProvider(t));

  // Keep topics that are assigned to someone OR have notes OR have been marked viewed OR parked OR have contributions
  const keptTopics = existingTopics.filter((t) => {
    const isAssigned = !!t.assignedTo;
    const hasNotes = Array.isArray(t.notes) && t.notes.length > 0;
    const hasViewedDocs = Array.isArray(t.documents) && t.documents.some((d) => Array.isArray(d.viewedBy) && d.viewedBy.length > 0);
    const hasWork = Boolean(t.isParked || t.bijdragePolitiekeMarkt || t.bijdrageRaadsvergadering);
    return isAssigned || hasNotes || hasViewedDocs || hasWork;
  });

  const removedCount = existingTopics.length - keptTopics.length;
  db.councilAgendaTopics = [...otherTopics, ...keptTopics];

  if (db.councilScrapeSummary) {
    db.councilScrapeSummary.totalTopics = keptTopics.length;
    db.councilScrapeSummary.bespreekstukkenCount = keptTopics.filter((t: any) => t.category === "Oordeelvorming - bespreekstukken" && !t.isArchived).length;
    db.councilScrapeSummary.archivedCount = keptTopics.filter((t: any) => t.isArchived).length;
  }

  saveDbToSqlite(db);
  console.log(`[RAADSPANEEL SCRAPER] (${targetProvider}) ${removedCount} onverdeelde onderwerpen gewist. ${keptTopics.length} behouden.`);
  return { removedCount, remainingCount: keptTopics.length };
}

