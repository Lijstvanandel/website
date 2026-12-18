import fs from "fs";
import path from "path";
import * as cheerio from "cheerio";
import { GoogleGenAI } from "@google/genai";
import {
  getEffectivePartySettings,
  type PublicPartySettings,
  type ProvinceProviderId,
} from "./partySettingsService.js";
import { getDbFromSqlite, saveDbToSqlite } from "./sqliteDatabase.js";
import {
  safeFetchText,
  safeFetchBuffer,
  isAllowedOfficialUrl,
  DEFAULT_MAX_PDF_BYTES,
} from "./safeOutboundFetch.js";
import {
  isScraperCircuitOpen,
  recordScraperSuccess,
  recordScraperFailure,
  sanitizeCleanText,
} from "./scraperContractValidator.js";
import {
  detectActiveWijkenInText,
  getEffectiveWijkKeywords,
  distributeProvincialDocumentsToWijken,
} from "./wijkDistributionService.js";
import {
  registerPhysicalFileInCache,
  syncExternalScraperMetadataToMaster,
} from "./dossierManager.js";
import {
  EXTERN_KEYWORDS as OVERIJSSEL_STEENWIJK_EXTERN,
  LOKAAL_KEYWORDS as OVERIJSSEL_STEENWIJK_LOKAAL,
  startOverijsselNotubizSync,
  cancelOverijsselSync,
  getOverijsselSyncStatus,
  getSavedOverijsselDocuments,
  saveOverijsselMetadata,
  type OverijsselDocumentMetadata,
} from "./overijsselNotubizService.js";

// ============================================================================
// PROVINCIAL GEOGRAPHY MATRIX (Drenthe: all 12 municipalities; Overijssel: all 25)
// Allows ANY party in Drenthe or Overijssel to accurately filter provincial
// documents: keep own municipality + wijken/kernen + provinciebreed, skip others.
// ============================================================================

export const DRENTHE_MUNICIPALITY_KEYWORDS: Record<string, string[]> = {
  hoogeveen: [
    "hoogeveen", "hollandscheveld", "noordscheschut", "elim", "nieuwlande",
    "nieuweroord", "pesse", "fluitenberg", "stuifzand", "tiendeveen", "tiendveen",
    "alteveer", "kerkenveld", "nieuw moscou", "krakeel", "wolfsbos", "erflanden",
    "venesluis", "schutlanden", "trasselt", "kinholt", "kattouw", "steenbergerweiden",
    "de weide", "schoonvelde", "knooppunt hoogeveen", "vliegveld hoogeveen",
    "hoogeveense vaart", "spaarbankbos",
  ],
  assen: [
    "assen", "drents museum", "tt circuit", "tt-circuit", "kloosterveen",
    "peelo", "marsdijk", "baggelhuizen", "pittelo", "loon", "witten", "ubbena",
    "rhee", "de bonte wever", "assen-oost", "assen-west", "assen-noord",
  ],
  emmen: [
    "emmen", "klazienaveen", "emmer-compascuum", "nieuw-amsterdam", "veenoord",
    "schoonebeek", "erica", "barger-compascuum", "nieuw-weerdinge", "zwartemeer",
    "nieuw-dordrecht", "nieuw-schoonebeek", "rosnieuw", "bargerveen", "wildlands",
    "ter apel", "pendelbus ter apel", "emmerhout", "angelslo", "bargeres", "rietlanden",
  ],
  coevorden: [
    "coevorden", "dalen", "sleen", "oosterhesselen", "schoonoord", "aalden",
    "zweeloo", "gees", "geesbrug", "meppen", "benneveld", "wachtum", "dalerveen",
    "stieltjeskanaal", "zwinderen", "wezup", "wezuperbrug", "diphoorn",
  ],
  meppel: [
    "meppel", "nijeveen", "rogat", "broekhuizen", "kolderveen", "kolderveense bovenboer",
    "oosterboer", "berggierslanden", "koedijkslanden", "meppelerdiep",
  ],
  "midden-drenthe": [
    "midden-drenthe", "beilen", "smilde", "bovensmilde", "hoogersmilde",
    "westerbork", "hooghalen", "hijken", "spier", "wijster", "drijber", "orvelte",
    "elp", "zuidveld", "zwegge", "bruntinge", "balinge", "mantinge", "nieuw-balinge",
    "wittelte", "hijkerveld", "kamp westerbork", "de zwarte bulten",
  ],
  westerveld: [
    "westerveld", "havelte", "diever", "dwingeloo", "vledder", "frederiksoord",
    "wilhelminaoord", "uffelte", "wapse", "wapserveen", "zorgvlied", "nijensleek",
    "geeuwenbrug", "lhee", "dwingelderveld", "holtingerveld", "vledderveen",
    "doldersum", "wateren", "zandhuizen", "holtinge",
  ],
  noordenveld: [
    "noordenveld", "roden", "norg", "peize", "veenhuizen", "een", "een-west",
    "langelo", "nieuw-roden", "nietap", "roderwolde", "foxwolde", "norgerbrug",
    "norgervaart", "n373", "fochtelooerveen", "fochtelooërveen",
    "ambachtscluster veenhuizen", "gevangenismuseum", "esdorp norg",
  ],
  tynaarlo: [
    "tynaarlo", "zuidlaren", "eelde", "paterswolde", "vries", "yde", "de punt",
    "zeijen", "bunne", "donderen", "midlaren", "zuidlaardermeer",
    "groningen airport eelde", "eelde-paterswolde", "zeegse", "taarlo", "oude molen",
  ],
  "aa en hunze": [
    "aa en hunze", "gieten", "rolde", "anloo", "annen", "gasselte",
    "gasselternijveen", "gieterveen", "eext", "eexterveen", "ekehaar",
    "grolloo", "schoonloo", "balloo", "amen", "andern", "nieuw-annen",
    "oud-annen", "schipborg", "anderense diep", "drentsche aa",
  ],
  "borger-odoorn": [
    "borger-odoorn", "borger", "odoorn", "nieuw-buinen", "valthermond",
    "tweede exloermond", "tweede exloërmond", "eerste exloermond", "exloo",
    "klijndijk", "valthe", "drouwen", "drouwenermond", "buinen", "buinerveen",
    "westdorp", "odoornerveen", "hunebedcentrum",
  ],
  "de wolden": [
    "de wolden", "zuidwolde", "ruinen", "ruinerwold", "koekange", "de wijk",
    "echten", "ansen", "veeningen", "linde", "berghuizen", "fort", "drogt",
    "alteveer", "kerkenveld", "oosteinde", "de stapel",
  ],
};

export const OVERIJSSEL_MUNICIPALITY_KEYWORDS: Record<string, string[]> = {
  steenwijkerland: OVERIJSSEL_STEENWIJK_LOKAAL,
  zwolle: ["zwolle", "stadshagen", "westenholte", "windesheim"],
  kampen: ["kampen", "ijsselmuiden", "grafhorst", "wilsum", "zalk"],
  deventer: ["deventer", "bathmen", "schalkhaar", "diepenveen", "colmschate"],
  enschede: ["enschede", "glanerbrug", "lonneker", "boekelo", "usselo"],
  almelo: ["almelo", "aadorp", "bornerbroek"],
  hengelo: ["hengelo", "beckum", "oost-twente"],
  oldenzaal: ["oldenzaal"],
  raalte: ["raalte", "heino", "marienheem", "luttenberg"],
  dalfsen: ["dalfsen", "nieuwleusen", "lemelerveld", "oudleusen"],
  hardenberg: ["hardenberg", "dedemsvaart", "balkbrug", "slagharen", "gramsbergen"],
  ommen: ["ommen", "lemele", "vilsteren"],
  staphorst: ["staphorst", "rouveen", "ijhorst"],
  "olst-wijhe": ["olst-wijhe", "olst", "wijhe"],
  wierden: ["wierden", "enter"],
  hellendoorn: ["hellendoorn", "nijverdal", "haarle"],
  borne: ["borne", "hertme", "zenderen"],
  "hof van twente": ["hof van twente", "goor", "delden", "markelo", "diepenheim"],
  twenterand: ["twenterand", "vriezenveen", "vroomshoop", "den ham"],
  dinkelland: ["dinkelland", "denekamp", "ootmarsum", "weerselo"],
  haaksbergen: ["haaksbergen", "buurse"],
  "rijssen-holten": ["rijssen-holten", "rijssen", "holten"],
  losser: ["losser", "overdinkel", "de lutte"],
  tubbergen: ["tubbergen", "geesteren", "albergen"],
  zwartewaterland: ["zwartewaterland", "hasselt", "genemuiden", "zwartsluis"],
};

// Purely internal / procedural / personal Staten housekeeping items that carry no substantive municipal or provincial policy
const PROCEDURAL_NOISE_PATTERNS: RegExp[] = [
  /\bontslagbrief\b/i,
  /\bontheffing\s+(?:van\s+het\s+)?vereiste\s+van\s+ingezetenschap\b/i,
  /\bherbenoeming\s+lid\s+noordelijke\s+rekenkamer\b/i,
  /\blekken\s+vanuit\s+de\s+ambtelijke\s+organisatie\b/i,
  /\b(?:vaststelling\s+)?spreektijden\b/i,
  /\boproep\s+en\s+agenda\b/i,
  /\bopening\s+en\s+mededelingen\b/i,
  /\bpresentielijst\b/i,
  /\bvoorlopige\s+agenda\b/i,
  /\btoelating\s+(?:en\s+beëdiging|nieuw)\s+statenlid\b/i,
  /\bonderzoek\s+geloofsbrieven\b/i,
];

// Strong indicators that a provincial policy document applies province-wide
const PROVINCIEBREED_INDICATORS: RegExp[] = [
  /\bprovinciebreed\b/i,
  /\balle\s+(?:drentse|overijsselse)?\s*gemeenten\b/i,
  /\bin\s+(?:heel\s+)?(?:drenthe|overijssel)\b/i,
  /\bprovincie\s+(?:drenthe|overijssel)\b/i,
  /\bbelastingverordening\b/i,
  /\bparticipatieverordening\b/i,
  /\bomgevingsverordening\b/i,
  /\bomgevingsvisie\b/i,
  /\bbegroting(?:swijziging)?\b/i,
  /\bjaarrekening\b/i,
  /\bvoorjaarsnota\b/i,
  /\bnajaarsnota\b/i,
  /\bperspectiefnota\b/i,
  /\bkadernota\b/i,
  /\bfaunabeheerplan\b/i,
  /\bpas-melders\b/i,
  /\bspreidingswet\b/i,
  /\bgeluidproductieplafonds\b/i,
  /\bmeedoenpas\b/i,
  /\bburgerberaad\b/i,
  /\bprovinciale\s+wegen\b/i,
  /\bbeleidsnota\b/i,
  /\bwoondeal\b/i,
  /\bnatuurvisie\b/i,
  /\bzorgfonds\b/i,
  /\bplattelandsinitiatieven\b/i,
];

const AMBIGUOUS_LOCAL_WORDS = new Set([
  "noord", "oost", "zuid", "west", "centrum", "nederland", "dorp", "wijk", "kern", "stichting",
  "een", "fort", "linde", "loon", "amen", "spier", "elp", "yde", "de pol", "de bult",
]);

const DUTCH_MONTHS: Record<string, string> = {
  januari: "01",
  jan: "01",
  februari: "02",
  feb: "02",
  maart: "03",
  mrt: "03",
  april: "04",
  apr: "04",
  mei: "05",
  juni: "06",
  jun: "06",
  juli: "07",
  jul: "07",
  augustus: "08",
  aug: "08",
  september: "09",
  sep: "09",
  sept: "09",
  oktober: "10",
  okt: "10",
  november: "11",
  nov: "11",
  december: "12",
  dec: "12",
};

export interface ProvincialDocumentMetadata {
  id: string;
  document_id: string;
  version: number | string;
  meeting_id: string;
  datum: string;
  titel: string;
  meeting_titel: string;
  gremium_naam: string;
  document_type: string;
  filetype: string;
  scope: string; // "Lokaal - <Gemeente>" | "Provinciebreed" | "Lokaal - Externe Gemeente" | "Ongeclassificeerd"
  filter_methode: string;
  reden: string;
  opslaan: boolean;
  bestandsnaam: string;
  lokaal_pad: string;
  notubiz_url: string;
  bron_url?: string;
  grootte_bytes: number;
  gesynchroniseerd_op: string;
  provincie: string;
  provider: ProvinceProviderId;
  wijkSlugs?: string[];
  wijkNames?: string[];
  wijk_of_kern?: string;
  agenda_punt?: string;
}

export interface ProvincialSyncProgress {
  isRunning: boolean;
  isPaused: boolean;
  provider: ProvinceProviderId;
  provinceName: string;
  municipalityName: string;
  portalUrl: string;
  currentYear: number | null;
  totalYears: number[];
  totalMeetingsFound: number;
  processedMeetings: number;
  totalDocumentsFound: number;
  scannedDocuments: number;
  savedDocuments: number;
  excludedDocuments: number;
  localCount: number;
  /** Backward-compatible alias for existing UI consumers */
  steenwijkerlandCount: number;
  provinciebreedCount: number;
  externCount: number;
  wijkLinksCreated: number;
  currentAction: string;
  logs: Array<{ timestamp: string; message: string; level: "info" | "success" | "warn" | "error" }>;
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
}

export interface DrentheArchiveMeeting {
  url: string;
  dateIso: string;
  dateDisplay: string;
  time: string;
  location: string;
  organ: string;
  title: string;
}

export interface DrentheMeetingDocument {
  documentId: string;
  metadataId: string;
  title: string;
  documentType: string;
  fileInfo: string;
  downloadUrl: string;
  publicationDate: string;
  agendaItemId: string;
  agendaNumber: string;
  agendaTitle: string;
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  gremiumName: string;
}

export interface ProvincialFilterProfile {
  provinceName: string;
  provinceSlug: "drenthe" | "overijssel";
  municipalityName: string;
  municipalityKey: string;
  partyName: string;
  includeGeneric: boolean;
  localKeywords: string[];
  externalKeywords: string[];
  wijken: any[];
}

export interface ProvincialClassificationResult {
  scope: string;
  opslaan: boolean;
  filter_methode: string;
  reden: string;
  matchedWijkSlugs: string[];
  matchedWijkNames: string[];
}

// ============================================================================
// NORMALIZATION & TEXT MATCHING HELPERS
// ============================================================================

export function normalizeProvinceText(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’'`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findKeywordMatch(normalizedText: string, keywords: string[], allowStrictShort = false): string | null {
  if (!normalizedText) return null;
  for (const rawKw of keywords) {
    const kw = normalizeProvinceText(rawKw);
    if (!kw || kw.length < 3) continue;
    if (!allowStrictShort && AMBIGUOUS_LOCAL_WORDS.has(kw)) {
      if (kw === "nederland") {
        if (/\b(buurtschap|dorp|kernen)\s+nederland\b/i.test(normalizedText)) {
          return "buurtschap nederland";
        }
      }
      continue;
    }
    const rx = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(kw)}(?:$|[^a-z0-9])`, "i");
    if (rx.test(normalizedText)) {
      return rawKw;
    }
  }
  return null;
}

function sanitizeFilename(str: string): string {
  return String(str || "document")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 110) || "document";
}

function resolveSafeUploadPath(dir: string, filename: string): string | null {
  const safeBase = path.basename(filename);
  const resolvedDir = path.resolve(dir);
  const resolvedTarget = path.resolve(resolvedDir, safeBase);
  if (!resolvedTarget.startsWith(resolvedDir + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ============================================================================
// DYNAMIC FILTER PROFILE BUILDER (Works for ANY municipality in Drenthe or Overijssel)
// ============================================================================

export function buildProvincialFilterProfile(
  settingsInput?: Partial<PublicPartySettings>,
  wijkenInput?: any[]
): ProvincialFilterProfile {
  const settings = { ...getEffectivePartySettings(), ...(settingsInput || {}) };
  let wijken = Array.isArray(wijkenInput) ? wijkenInput : [];
  if (!wijkenInput) {
    try {
      const db = getDbFromSqlite();
      if (Array.isArray(db?.wijken)) wijken = db.wijken;
    } catch {
      wijken = [];
    }
  }

  const isDrenthe = settings.provinceProvider === "drenthe_go";
  const provinceSlug: "drenthe" | "overijssel" = isDrenthe ? "drenthe" : "overijssel";
  const provinceName = (settings.provinceName || (isDrenthe ? "Drenthe" : "Overijssel")).trim();
  const municipalityName = (settings.municipalityName || (isDrenthe ? "Hoogeveen" : "Steenwijkerland")).trim();
  const municipalityKey = normalizeProvinceText(municipalityName).replace(/^gemeente\s+/, "");

  const matrix = isDrenthe ? DRENTHE_MUNICIPALITY_KEYWORDS : OVERIJSSEL_MUNICIPALITY_KEYWORDS;

  // 1. Build Local Target Keywords (municipality + preset region + configured db.wijken + custom include)
  const localSet = new Set<string>();
  const addLocal = (raw: string) => {
    const norm = normalizeProvinceText(raw);
    if (!norm || norm.length < 3) return;
    if (AMBIGUOUS_LOCAL_WORDS.has(norm)) return;
    localSet.add(norm);
  };

  addLocal(municipalityKey);
  if (municipalityKey) {
    // Also match regional preset terms for the active municipality
    for (const [muniKey, terms] of Object.entries(matrix)) {
      if (municipalityKey === muniKey || municipalityKey.includes(muniKey) || muniKey.includes(municipalityKey)) {
        terms.forEach(addLocal);
      }
    }
  }

  // Add all configured wijken & dorpen names + keywords
  for (const w of wijken) {
    const kws = getEffectiveWijkKeywords(w);
    kws.forEach(addLocal);
  }

  // Add explicit admin include keywords
  if (Array.isArray(settings.provinceIncludeKeywords)) {
    settings.provinceIncludeKeywords.forEach(addLocal);
  }

  // 2. Build External Exclusion Keywords (all OTHER municipalities in the same province minus anything in localSet!)
  const externalSet = new Set<string>();
  const addExternal = (raw: string) => {
    const norm = normalizeProvinceText(raw);
    if (!norm || norm.length < 3) return;
    if (AMBIGUOUS_LOCAL_WORDS.has(norm)) return;
    if (localSet.has(norm)) return; // Local municipality/wijk ALWAYS takes precedence!
    externalSet.add(norm);
  };

  for (const [muniKey, terms] of Object.entries(matrix)) {
    const isOwnMuni =
      municipalityKey === muniKey ||
      municipalityKey.includes(muniKey) ||
      muniKey.includes(municipalityKey);
    if (isOwnMuni) continue;
    addExternal(muniKey);
    terms.forEach(addExternal);
  }

  if (!isDrenthe && municipalityKey.includes("steenwijkerland")) {
    OVERIJSSEL_STEENWIJK_EXTERN.forEach(addExternal);
  }

  // Add explicit admin exclude keywords
  if (Array.isArray(settings.provinceExcludeKeywords)) {
    settings.provinceExcludeKeywords.forEach((raw) => {
      const norm = normalizeProvinceText(raw);
      if (norm && norm.length >= 3 && !localSet.has(norm)) {
        externalSet.add(norm);
      }
    });
  }

  return {
    provinceName,
    provinceSlug,
    municipalityName,
    municipalityKey,
    partyName: settings.partyName || "Lokale Partij",
    includeGeneric: settings.provinceIncludeGeneric !== false,
    localKeywords: Array.from(localSet),
    externalKeywords: Array.from(externalSet),
    wijken,
  };
}

// ============================================================================
// PURE HTML PARSERS FOR DRENTS PARLEMENT (GO. vergaderen 9.0)
// ============================================================================

function parseDutchDateToIso(rawText: string, fallbackYear?: number): string {
  const clean = normalizeProvinceText(rawText);
  // Pattern: "16 december 2026" or "16 dec. 2026" or "11 november 2026"
  const m = clean.match(/\b(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})\b/);
  if (m) {
    const day = m[1].padStart(2, "0");
    const monthNum = DUTCH_MONTHS[m[2]];
    const year = m[3];
    if (monthNum) return `${year}-${monthNum}-${day}`;
  }
  // Pattern: URL /2026/16-december/
  const urlMatch = clean.match(/\b(20\d{2})\/(\d{1,2})-([a-z]+)\b/);
  if (urlMatch) {
    const year = urlMatch[1];
    const day = urlMatch[2].padStart(2, "0");
    const monthNum = DUTCH_MONTHS[urlMatch[3]];
    if (monthNum) return `${year}-${monthNum}-${day}`;
  }
  // Pattern: YYYY-MM-DD
  const isoMatch = clean.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) return isoMatch[1];

  return fallbackYear ? `${fallbackYear}-01-01` : new Date().toISOString().slice(0, 10);
}

/**
 * Pure parser for Drents Parlement archive / year listing pages (GO. vergaderen 9.0).
 * Example URL: https://www.drentsparlement.nl/Vergaderingen/Provinciale-Staten-PS/2026
 */
export function parseDrentheArchiveMeetings(
  html: string,
  baseUrl = "https://www.drentsparlement.nl",
  defaultOrgan = "Provinciale Staten (PS)"
): DrentheArchiveMeeting[] {
  if (!html || typeof html !== "string") return [];
  const $ = cheerio.load(html);
  const meetings: DrentheArchiveMeeting[] = [];
  const seenUrls = new Set<string>();

  const pageHeading = sanitizeCleanText($("h1.page-title, .content_header h1, title").first().text());
  const yearMatch = pageHeading.match(/\b(20\d{2})\b/);
  const fallbackYear = yearMatch ? Number(yearMatch[1]) : undefined;

  const anchorSelector =
    "ul#vergaderingen li.dmu-meeting-row a.dmu-meeting-item, ul.meeting-list a.dmu-meeting-item, a.dmu-meeting-item[href*='/Vergaderingen/']";

  $(anchorSelector).each((_idx, el) => {
    const $a = $(el);
    const rawHref = ($a.attr("href") || "").trim();
    if (!rawHref) return;

    let absUrl = "";
    try {
      absUrl = new URL(rawHref, baseUrl).toString();
    } catch {
      return;
    }

    if (seenUrls.has(absUrl)) return;
    seenUrls.add(absUrl);

    const nonvisualDate = sanitizeCleanText($a.find(".nonvisual").first().text());
    const dateSpan = sanitizeCleanText($a.find(".date").first().text());
    const time = sanitizeCleanText($a.find(".time").first().text());
    const location = sanitizeCleanText($a.find(".location").first().text());
    const itemOrgan = sanitizeCleanText($a.find(".group, .meeting-group, .title").first().text());

    // Extract organ slug from URL path if present: /Vergaderingen/<Organ>/YYYY/DD-month/...
    let organLabel = itemOrgan || defaultOrgan;
    try {
      const parsed = new URL(absUrl);
      const segments = parsed.pathname.split("/").filter(Boolean);
      const vIdx = segments.findIndex((s) => s.toLowerCase() === "vergaderingen");
      if (vIdx >= 0 && segments[vIdx + 1] && !/^\d{4}$/.test(segments[vIdx + 1])) {
        const slugOrgan = segments[vIdx + 1].replace(/-/g, " ");
        if (!itemOrgan) {
          organLabel = slugOrgan === "Provinciale Staten PS" ? "Provinciale Staten (PS)" : slugOrgan;
        }
      }
    } catch {
      // ignore
    }

    const dateIso = parseDutchDateToIso(`${nonvisualDate} ${absUrl} ${dateSpan}`, fallbackYear);
    const dateDisplay = nonvisualDate || dateSpan || dateIso;

    meetings.push({
      url: absUrl,
      dateIso,
      dateDisplay,
      time,
      location,
      organ: organLabel,
      title: `${organLabel} — ${dateDisplay}${time ? ` (${time})` : ""}`,
    });
  });

  return meetings.sort((a, b) => b.dateIso.localeCompare(a.dateIso));
}

/**
 * Pure parser for a single Drents Parlement meeting page (GO. vergaderen 9.0).
 * Extracts every agenda item and every attached PDF document with metadata & publication date.
 */
export function parseDrentheMeetingDocuments(
  html: string,
  meetingUrl: string,
  fallbackMeta?: { dateIso?: string; organ?: string; meetingTitle?: string }
): DrentheMeetingDocument[] {
  if (!html || typeof html !== "string") return [];
  const $ = cheerio.load(html);

  const meetingId =
    ($("#meeting-container").attr("data-meeting-id") || "").trim() ||
    ($("#meeting-container").attr("data-meeting-object-id") || "").trim() ||
    sanitizeFilename(meetingUrl).slice(-32);

  const gremiumName =
    sanitizeCleanText($(".meeting-title .group").first().text()) ||
    fallbackMeta?.organ ||
    "Provinciale Staten (PS)";

  const metaDateRaw = sanitizeCleanText($(".meta-lint dd").first().text());
  const meetingDate =
    fallbackMeta?.dateIso ||
    parseDutchDateToIso(`${metaDateRaw} ${meetingUrl}`);

  const meetingTitle =
    fallbackMeta?.meetingTitle ||
    `${gremiumName}${metaDateRaw ? ` — ${metaDateRaw}` : ` — ${meetingDate}`}`;

  // Build publication date lookup map from info modals: div[data-modal="documentInfo<metadataId>"]
  const pubDateByMetadataId = new Map<string, string>();
  $("div.document-info-overlay[data-modal]").each((_idx, el) => {
    const $modal = $(el);
    const modalKey = ($modal.attr("data-modal") || "").trim();
    const idMatch = modalKey.match(/documentInfo(\d+)/i);
    if (!idMatch) return;
    const datetime = ($modal.find(".publication-date time").attr("datetime") || "").trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(datetime)) {
      pubDateByMetadataId.set(idMatch[1], datetime.slice(0, 10));
    }
  });

  const documents: DrentheMeetingDocument[] = [];
  const seenKeys = new Set<string>();

  const extractDocFromRow = (
    $docRow: cheerio.Cheerio<any>,
    agendaItemId: string,
    agendaNumber: string,
    agendaTitle: string
  ) => {
    const $link = $docRow.find("a.default-link[href]").first();
    const rawHref = ($link.attr("href") || "").trim();
    if (!rawHref) return;

    let downloadUrl = "";
    try {
      downloadUrl = new URL(rawHref, meetingUrl).toString();
    } catch {
      return;
    }

    const documentId =
      ($docRow.attr("data-document-id") || "").trim() ||
      sanitizeFilename(downloadUrl.split("/").pop() || "").replace(/\.pdf$/i, "");
    const metadataId = ($docRow.attr("data-metadata-id") || "").trim();

    const dedupKey = `${documentId}::${downloadUrl.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);

    const rowTitle = sanitizeCleanText($link.find(".row-title").first().text());
    const fallbackLinkText = sanitizeCleanText($link.clone().find(".nonvisual").remove().end().text());
    const title = rowTitle || fallbackLinkText || agendaTitle || `Document ${documentId}`;

    const documentType =
      sanitizeCleanText($docRow.find(".document-type-name").first().text()) || "Statenstuk";
    const fileInfo = sanitizeCleanText($docRow.find(".file-info").first().text());
    const publicationDate =
      (metadataId && pubDateByMetadataId.get(metadataId)) || meetingDate;

    documents.push({
      documentId,
      metadataId,
      title,
      documentType,
      fileInfo,
      downloadUrl,
      publicationDate,
      agendaItemId,
      agendaNumber,
      agendaTitle,
      meetingId,
      meetingTitle,
      meetingDate,
      gremiumName,
    });
  };

  // 1. Agenda items and their attached documents
  $("section.agenda-holder .agenda-row").each((_idx, rowEl) => {
    const $row = $(rowEl);
    const agendaItemId = ($row.attr("data-item-id") || "").trim();
    const agendaNumber = sanitizeCleanText($row.find(".agenda-row-head .nr").first().text());
    const $headingAnchor = $row.find(".agenda-row-head h4 a, .agenda-row-head h4").first().clone();
    $headingAnchor.find(".nonvisual").remove();
    const agendaTitle = sanitizeCleanText($headingAnchor.text());

    $row.find(".agenda-row-content .document-row").each((_dIdx, docEl) => {
      extractDocFromRow($(docEl), agendaItemId, agendaNumber, agendaTitle);
    });
  });

  // 2. Any top-level meeting documents outside .agenda-row (if present on other GO layouts)
  $(".document-row").each((_idx, docEl) => {
    const $doc = $(docEl);
    if ($doc.closest(".agenda-row").length > 0) return;
    extractDocFromRow($doc, "meeting-root", "", meetingTitle);
  });

  return documents;
}

// ============================================================================
// PDF INTRO TEXT EXTRACTION
// ============================================================================

async function extractIntroTextFromPdfBuffer(pdfBuffer: Buffer, maxPages = 2): Promise<string> {
  try {
    const pdfParseModule = await import("pdf-parse");
    const PDFParseClass =
      (pdfParseModule as any).PDFParse ||
      (pdfParseModule as any).default?.PDFParse ||
      (pdfParseModule as any).default;

    if (typeof PDFParseClass === "function") {
      try {
        const urlMod = await import("url");
        const stdDir = path.join(process.cwd(), "node_modules", "pdfjs-dist", "standard_fonts");
        const cmapDir = path.join(process.cwd(), "node_modules", "pdfjs-dist", "cmaps");
        const standardFontDataUrl = fs.existsSync(stdDir)
          ? urlMod.pathToFileURL(stdDir).href.replace(/\/?$/, "/")
          : undefined;
        const cMapUrl = fs.existsSync(cmapDir)
          ? urlMod.pathToFileURL(cmapDir).href.replace(/\/?$/, "/")
          : undefined;
        const parser = new PDFParseClass({
          data: pdfBuffer,
          ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
          ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {}),
        });
        try {
          const res = await parser.getText({ first: maxPages });
          if (res && res.text) return String(res.text).trim();
        } finally {
          if (typeof parser.destroy === "function") {
            await parser.destroy().catch(() => {});
          }
        }
      } catch {
        const res = await (PDFParseClass as any)(pdfBuffer, { max: maxPages });
        if (res && res.text) return String(res.text).trim();
      }
    } else if (typeof (pdfParseModule as any) === "function") {
      const res = await (pdfParseModule as any)(pdfBuffer, { max: maxPages });
      if (res && res.text) return String(res.text).trim();
    }
  } catch (err: any) {
    console.warn("[PROVINCE SCRAPER] PDF text extraction warning:", err?.message || err);
  }
  return "";
}

// ============================================================================
// 2-STAGE GENERIC PROVINCIAL RELEVANCE CLASSIFIER
// Stage 1 (Fast, zero-download pre-check on title + agenda item):
//   - Local match -> KEEP (Lokaal - <Gemeente>)
//   - Procedural housekeeping -> SKIP (Extern / Procedureel)
//   - External municipality match -> SKIP (Lokaal - Externe Gemeente)
// Stage 2 (PDF intro text + optional Gemini Flash for generic/ambiguous titles):
//   - Confirms Lokaal vs Provinciebreed vs Extern, and matches exact wijken/kernen
// ============================================================================

export function preFilterProvincialDocumentTitle(
  item: { title: string; agendaTitle?: string; meetingTitle?: string; documentType?: string },
  profile: ProvincialFilterProfile
): {
  decided: boolean;
  result?: ProvincialClassificationResult;
} {
  const titleText = `${item.title || ""} ${item.agendaTitle || ""}`.trim();
  const normalizedTitle = normalizeProvinceText(titleText);

  const matchedWijken = detectActiveWijkenInText(titleText, profile.wijken);
  const matchedWijkSlugs = matchedWijken.map((w) => w.slug);
  const matchedWijkNames = matchedWijken.map((w) => w.naam);

  // 1a. White list FIRST: if our own municipality or one of its wijken/kernen is mentioned, ALWAYS KEEP!
  const localHit = findKeywordMatch(normalizedTitle, profile.localKeywords);
  if (localHit || matchedWijkSlugs.length > 0) {
    const label = matchedWijkNames.length > 0 ? matchedWijkNames.join(", ") : localHit || profile.municipalityName;
    return {
      decided: true,
      result: {
        scope: `Lokaal - ${profile.municipalityName}`,
        opslaan: true,
        filter_methode: "Witte lijst (Titel)",
        reden: `Lokaal relevant voor ${profile.municipalityName} (${label})`,
        matchedWijkSlugs,
        matchedWijkNames,
      },
    };
  }

  // 1b. Purely procedural / personal Staten housekeeping (e.g., ontslagbrief, spreektijden, ontheffing ingezetenschap)
  for (const rx of PROCEDURAL_NOISE_PATTERNS) {
    if (rx.test(titleText)) {
      return {
        decided: true,
        result: {
          scope: "Lokaal - Externe Gemeente",
          opslaan: false,
          filter_methode: "Procedureel filter (Titel)",
          reden: `Procedureel of intern Statenstuk zonder inhoudelijk belang voor ${profile.municipalityName}`,
          matchedWijkSlugs: [],
          matchedWijkNames: [],
        },
      };
    }
  }

  // 1c. Black list: exclusively mentions another municipality/town/landmark in the province -> SKIP before downloading!
  const externalHit = findKeywordMatch(normalizedTitle, profile.externalKeywords);
  if (externalHit) {
    return {
      decided: true,
      result: {
        scope: "Lokaal - Externe Gemeente",
        opslaan: false,
        filter_methode: "Zwarte lijst (Titel)",
        reden: `Gaat over andere gemeente/locatie in ${profile.provinceName} ('${externalHit}')`,
        matchedWijkSlugs: [],
        matchedWijkNames: [],
      },
    };
  }

  return { decided: false };
}

export async function classifyProvincialDocumentGeneric(
  item: { title: string; agendaTitle?: string; meetingTitle?: string; documentType?: string },
  profile: ProvincialFilterProfile,
  options?: {
    pdfBuffer?: Buffer | null;
    introTextOverride?: string;
    skipAi?: boolean;
  }
): Promise<ProvincialClassificationResult> {
  // Stage 1: fast title + agenda check
  const stage1 = preFilterProvincialDocumentTitle(item, profile);
  if (stage1.decided && stage1.result) {
    // If kept as local AND we have PDF text, enrich matchedWijkSlugs with body mentions too
    if (stage1.result.opslaan && (options?.introTextOverride || options?.pdfBuffer)) {
      const intro =
        options?.introTextOverride ??
        (options?.pdfBuffer ? await extractIntroTextFromPdfBuffer(options.pdfBuffer, 2) : "");
      if (intro) {
        const bodyWijken = detectActiveWijkenInText(`${item.title} ${item.agendaTitle || ""} ${intro}`, profile.wijken);
        stage1.result.matchedWijkSlugs = Array.from(new Set([...stage1.result.matchedWijkSlugs, ...bodyWijken.map((w) => w.slug)]));
        stage1.result.matchedWijkNames = Array.from(new Set([...stage1.result.matchedWijkNames, ...bodyWijken.map((w) => w.naam)]));
      }
    }
    return stage1.result;
  }

  // Stage 2: Extract intro text from PDF (or use provided intro text)
  const introText =
    options?.introTextOverride !== undefined
      ? options.introTextOverride
      : options?.pdfBuffer
        ? await extractIntroTextFromPdfBuffer(options.pdfBuffer, 2)
        : "";

  const combinedText = `${item.title || ""} ${item.agendaTitle || ""} ${introText || ""}`;
  const normalizedBody = normalizeProvinceText(introText);
  const bodyWijken = detectActiveWijkenInText(combinedText, profile.wijken);
  const matchedWijkSlugs = bodyWijken.map((w) => w.slug);
  const matchedWijkNames = bodyWijken.map((w) => w.naam);

  // 2a. Local keyword found in PDF body
  const localBodyHit = findKeywordMatch(normalizedBody, profile.localKeywords);
  if (localBodyHit || matchedWijkSlugs.length > 0) {
    const label = matchedWijkNames.length > 0 ? matchedWijkNames.join(", ") : localBodyHit || profile.municipalityName;
    return {
      scope: `Lokaal - ${profile.municipalityName}`,
      opslaan: true,
      filter_methode: "Witte lijst (Documenttekst)",
      reden: `Tekstuele match voor ${profile.municipalityName} (${label}) in documentintro`,
      matchedWijkSlugs,
      matchedWijkNames,
    };
  }

  // If admin explicitly disabled generic/provinciebrede documents, only keep local matches
  if (!profile.includeGeneric) {
    return {
      scope: "Lokaal - Externe Gemeente",
      opslaan: false,
      filter_methode: "Alleen lokaal beleid (Instelling)",
      reden: `Geen lokale match voor ${profile.municipalityName} en provinciebrede stukken staan uit`,
      matchedWijkSlugs: [],
      matchedWijkNames: [],
    };
  }

  const hasProvinciebreedSignal = PROVINCIEBREED_INDICATORS.some((rx) => rx.test(combinedText));
  const externalBodyHit = findKeywordMatch(normalizedBody, profile.externalKeywords);

  // If body mentions an external municipality and has NO provinciebreed signal, reject immediately
  if (externalBodyHit && !hasProvinciebreedSignal) {
    return {
      scope: "Lokaal - Externe Gemeente",
      opslaan: false,
      filter_methode: "Zwarte lijst (Documenttekst)",
      reden: `Documenttekst richt zich op externe locatie '${externalBodyHit}' zonder provinciebreed kader`,
      matchedWijkSlugs: [],
      matchedWijkNames: [],
    };
  }

  // 2b. Optional Gemini Flash classification for ambiguous titles when API key is configured
  const apiKey = process.env.GEMINI_API_KEY;
  if (!options?.skipAi && apiKey && introText && introText.length >= 40) {
    const sampleExternal = profile.externalKeywords.slice(0, 12).join(", ");
    const prompt = `Je bent een strenge data-classificeerder voor de lokale politieke partij '${profile.partyName}' in gemeente ${profile.municipalityName} (provincie ${profile.provinceName}).
Analyseer dit provinciale document uit ${profile.provinceName}:
Titel: "${item.title}"
Agendapunt: "${item.agendaTitle || ""}"

Kies EXACT één van deze drie categorieën:
1. "Provinciebreed" (Algemeen provinciaal beleid, verordeningen, begroting, regelingen, mobiliteit/natuur/wonen/landbouw/zorg die óók relevant zijn voor inwoners of bestuur van ${profile.municipalityName})
2. "Lokaal" (Gaat specifiek over gemeente ${profile.municipalityName} of haar wijken/dorpen)
3. "Extern" (Gaat uitsluitend over andere gemeenten/locaties zoals ${sampleExternal}, of is een puur intern/persoonlijk Statenstuk zonder beleidseffect op ${profile.municipalityName})

Retourneer uitsluitend JSON in dit exacte format: {"scope": "Provinciebreed" | "Lokaal" | "Extern", "reden": "Korte Nederlandse toelichting"}

Documenttekst (eerste 2 pagina's):
${introText.slice(0, 3000)}`;

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });
      const interaction = await ai.interactions.create({
        model: "gemini-3.5-flash-lite",
        input: prompt,
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
        },
      });
      const raw = interaction.output_text?.trim() || "";
      const cleanJson = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
      const verdict = JSON.parse(cleanJson);
      await sleep(1500);

      if (verdict.scope === "Extern") {
        return {
          scope: "Lokaal - Externe Gemeente",
          opslaan: false,
          filter_methode: "Gemini Flash AI",
          reden: verdict.reden || `AI classificatie: niet relevant voor ${profile.municipalityName}`,
          matchedWijkSlugs: [],
          matchedWijkNames: [],
        };
      }
      if (verdict.scope === "Lokaal") {
        return {
          scope: `Lokaal - ${profile.municipalityName}`,
          opslaan: true,
          filter_methode: "Gemini Flash AI",
          reden: verdict.reden || `AI classificatie: lokaal relevant voor ${profile.municipalityName}`,
          matchedWijkSlugs,
          matchedWijkNames,
        };
      }
      return {
        scope: "Provinciebreed",
        opslaan: true,
        filter_methode: "Gemini Flash AI",
        reden: verdict.reden || `AI classificatie: provinciebreed beleid (${profile.provinceName})`,
        matchedWijkSlugs,
        matchedWijkNames,
      };
    } catch (err: any) {
      console.warn("[PROVINCE AI WARN]", err?.message || err);
    }
  }

  // Deterministic fallback for generic provincial documents without external exclusion
  return {
    scope: "Provinciebreed",
    opslaan: true,
    filter_methode: hasProvinciebreedSignal ? "Provinciebreed beleid (Patroon)" : "Provinciebreed (Standaard)",
    reden: `Generiek provinciaal beleid (${profile.provinceName}) relevant voor ${profile.municipalityName}`,
    matchedWijkSlugs,
    matchedWijkNames,
  };
}

// ============================================================================
// STORAGE PATHS & METADATA PERSISTENCE (Per Province — Zero Cross-Pollution!)
// ============================================================================

export function getProvincialStoragePaths(provinceSlug: "drenthe" | "overijssel") {
  const uploadsDir = path.join(process.cwd(), "public", "uploads", "documents", provinceSlug);
  const distUploadsDir = path.join(process.cwd(), "dist", "uploads", "documents", provinceSlug);
  const jsonFilePublic = path.join(
    process.cwd(),
    "public",
    "uploads",
    "documents",
    `raadsstukken_metadata_${provinceSlug}.json`
  );
  const csvFilePublic = path.join(
    process.cwd(),
    "public",
    "uploads",
    "documents",
    `raadsstukken_metadata_${provinceSlug}.csv`
  );
  const csvFileRoot = path.join(process.cwd(), `raadsstukken_metadata_${provinceSlug}.csv`);
  return { uploadsDir, distUploadsDir, jsonFilePublic, csvFilePublic, csvFileRoot };
}

function ensureProvincialDirs(provinceSlug: "drenthe" | "overijssel") {
  const paths = getProvincialStoragePaths(provinceSlug);
  if (!fs.existsSync(paths.uploadsDir)) {
    fs.mkdirSync(paths.uploadsDir, { recursive: true });
  }
  try {
    if (!fs.existsSync(paths.distUploadsDir)) {
      fs.mkdirSync(paths.distUploadsDir, { recursive: true });
    }
  } catch {
    // ignore optional dist mirror
  }
}

export function getSavedDrentheDocuments(): ProvincialDocumentMetadata[] {
  const { jsonFilePublic } = getProvincialStoragePaths("drenthe");
  try {
    if (fs.existsSync(jsonFilePublic)) {
      const raw = fs.readFileSync(jsonFilePublic, "utf-8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (err) {
    console.warn("[DRENTHE] Kon metadata JSON niet lezen:", err);
  }
  return [];
}

export function saveDrentheMetadata(items: ProvincialDocumentMetadata[]): void {
  ensureProvincialDirs("drenthe");
  const { jsonFilePublic, csvFilePublic, csvFileRoot } = getProvincialStoragePaths("drenthe");
  try {
    fs.writeFileSync(jsonFilePublic, JSON.stringify(items, null, 2), "utf-8");

    const csvHeaders = [
      "ID",
      "DocumentID",
      "MeetingID",
      "Datum",
      "Titel",
      "Agendapunt",
      "MeetingTitel",
      "Gremium",
      "DocumentType",
      "Scope",
      "WijkenOfKernen",
      "FilterMethode",
      "Reden",
      "Status",
      "Bestandsnaam",
      "LokaalPad",
      "BronURL",
      "GrootteBytes",
      "GesynchroniseerdOp",
    ];

    const escapeCsv = (val: unknown) => {
      if (val === null || val === undefined) return '""';
      return `"${String(val).replace(/"/g, '""')}"`;
    };

    const csvRows = [
      csvHeaders.join(";"),
      ...items.map((item) =>
        [
          escapeCsv(item.id),
          escapeCsv(item.document_id),
          escapeCsv(item.meeting_id),
          escapeCsv(item.datum),
          escapeCsv(item.titel),
          escapeCsv(item.agenda_punt || ""),
          escapeCsv(item.meeting_titel),
          escapeCsv(item.gremium_naam),
          escapeCsv(item.document_type),
          escapeCsv(item.scope),
          escapeCsv(item.wijk_of_kern || (item.wijkNames || []).join(", ")),
          escapeCsv(item.filter_methode),
          escapeCsv(item.reden),
          escapeCsv(item.opslaan ? "Opgeslagen" : "Genegeerd"),
          escapeCsv(item.bestandsnaam),
          escapeCsv(item.lokaal_pad),
          escapeCsv(item.bron_url || item.notubiz_url),
          escapeCsv(item.grootte_bytes),
          escapeCsv(item.gesynchroniseerd_op),
        ].join(";")
      ),
    ];

    const csvContent = "\uFEFF" + csvRows.join("\r\n");
    fs.writeFileSync(csvFilePublic, csvContent, "utf-8");
    fs.writeFileSync(csvFileRoot, csvContent, "utf-8");
  } catch (err) {
    console.error("[DRENTHE] Fout bij opslaan metadata:", err);
  }
}

// ============================================================================
// DRENTS PARLEMENT LIVE CONNECTION TEST & SYNC ENGINE
// ============================================================================

let drentheSyncState: ProvincialSyncProgress = {
  isRunning: false,
  isPaused: false,
  provider: "drenthe_go",
  provinceName: "Drenthe",
  municipalityName: "Hoogeveen",
  portalUrl: "https://www.drentsparlement.nl",
  currentYear: null,
  totalYears: [2024, 2025, 2026],
  totalMeetingsFound: 0,
  processedMeetings: 0,
  totalDocumentsFound: 0,
  scannedDocuments: 0,
  savedDocuments: 0,
  excludedDocuments: 0,
  localCount: 0,
  steenwijkerlandCount: 0,
  provinciebreedCount: 0,
  externCount: 0,
  wijkLinksCreated: 0,
  currentAction: "Inactief",
  logs: [],
  startedAt: null,
  completedAt: null,
  error: null,
};

let drentheAbortController: AbortController | null = null;

function addDrentheLog(message: string, level: "info" | "success" | "warn" | "error" = "info") {
  const timestamp = new Date().toLocaleTimeString("nl-NL", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  drentheSyncState.logs.unshift({ timestamp, message, level });
  if (drentheSyncState.logs.length > 300) drentheSyncState.logs.pop();
  console.log(`[DRENTHE SYNC] [${level.toUpperCase()}] ${message}`);
}

/**
 * Live connection test for configured provincial portal (Drents Parlement or Overijssel OpenRaadsinformatie).
 */
export async function testProvincialConnection(params?: {
  provinceProvider?: ProvinceProviderId;
  provincePortalUrl?: string;
  provinceOrgans?: string[];
}): Promise<{
  ok: boolean;
  provider: ProvinceProviderId;
  portalUrl: string;
  message: string;
  sampleMeetings: Array<{ title: string; date: string; url: string }>;
}> {
  const settings = getEffectivePartySettings();
  const provider = params?.provinceProvider || settings.provinceProvider;
  const portalUrl = (params?.provincePortalUrl || settings.provincePortalUrl || "").trim().replace(/\/+$/, "");

  if (provider === "disabled") {
    return {
      ok: false,
      provider,
      portalUrl,
      message: "Provinciale koppeling staat uitgeschakeld.",
      sampleMeetings: [],
    };
  }

  if (provider === "overijssel_notubiz") {
    const testUrl = "https://zoek.openraadsinformatie.nl/api/search?organization=overijssel&sort=date_desc&offset=0&limit=5";
    const res = await safeFetchText(testUrl, {
      timeoutMs: 12000,
      headers: { Accept: "application/json" },
    });
    if (!res) {
      return {
        ok: false,
        provider,
        portalUrl: portalUrl || "https://overijssel.notubiz.nl",
        message: "Kon geen verbinding maken met OpenRaadsinformatie (Provincie Overijssel).",
        sampleMeetings: [],
      };
    }
    try {
      const data = JSON.parse(res.text);
      const results = Array.isArray(data?.results) ? data.results : [];
      return {
        ok: true,
        provider,
        portalUrl: portalUrl || "https://overijssel.notubiz.nl",
        message: `Verbinding met Provincie Overijssel (OpenRaadsinformatie) geslaagd (${data?.totalCount || results.length} stukken beschikbaar).`,
        sampleMeetings: results.slice(0, 5).map((r: any) => ({
          title: String(r?.title || r?.summary || "Statenstuk").slice(0, 100),
          date: String(r?.sortDate || r?.date || "").slice(0, 10),
          url: String(r?.downloadUrl || portalUrl || "https://overijssel.notubiz.nl"),
        })),
      };
    } catch {
      return {
        ok: false,
        provider,
        portalUrl,
        message: "Ongeldig antwoord ontvangen van OpenRaadsinformatie Overijssel.",
        sampleMeetings: [],
      };
    }
  }

  // Drenthe GO. vergaderen 9.0 (www.drentsparlement.nl)
  const base = portalUrl || "https://www.drentsparlement.nl";
  if (!isAllowedOfficialUrl(base)) {
    return {
      ok: false,
      provider,
      portalUrl: base,
      message: `URL '${base}' valt niet onder de toegestane officiële overheidsdomeinen (zoals https://www.drentsparlement.nl).`,
      sampleMeetings: [],
    };
  }

  const organs =
    Array.isArray(params?.provinceOrgans) && params.provinceOrgans.length > 0
      ? params.provinceOrgans
      : settings.provinceOrgans.length > 0
        ? settings.provinceOrgans
        : ["Provinciale-Staten-PS"];

  const currentYear = new Date().getFullYear();
  const primaryOrgan = organs[0].replace(/^\/+|\/+$/g, "");
  const candidateUrls = [
    `${base}/Vergaderingen/${encodeURIComponent(primaryOrgan)}/${currentYear}`,
    `${base}/Vergaderingen/${encodeURIComponent(primaryOrgan)}/${currentYear - 1}`,
    `${base}/vergaderingen/`,
  ];

  for (const testUrl of candidateUrls) {
    const res = await safeFetchText(testUrl, { timeoutMs: 12000 });
    if (!res || !res.text) continue;
    const meetings = parseDrentheArchiveMeetings(res.text, base, primaryOrgan.replace(/-/g, " "));
    if (meetings.length > 0) {
      return {
        ok: true,
        provider,
        portalUrl: base,
        message: `Verbinding met Drents Parlement (${base}) geslaagd! ${meetings.length} vergaderingen gevonden in ${primaryOrgan.replace(/-/g, " ")}.`,
        sampleMeetings: meetings.slice(0, 6).map((m) => ({
          title: m.title,
          date: m.dateIso,
          url: m.url,
        })),
      };
    }
  }

  return {
    ok: false,
    provider,
    portalUrl: base,
    message: `Geen vergaderingen gevonden op ${base}. Controleer het portaaladres en orgaanpad (bijv. Provinciale-Staten-PS).`,
    sampleMeetings: [],
  };
}

/**
 * Retroactively re-distribute saved provincial documents to the active db.wijken
 * and synchronize them into the master dossier catalog for /raadspaneel support dossiers.
 */
export async function redistributeActiveProvincialDocumentsToWijken(): Promise<{
  provider: ProvinceProviderId;
  provinceName: string;
  documentsProcessed: number;
  documentsMatched: number;
  totalLinksCreated: number;
  perWijkCounts: Record<string, number>;
}> {
  const settings = getEffectivePartySettings();
  const db = getDbFromSqlite();
  const wijken = Array.isArray(db?.wijken) ? db.wijken : [];

  if (settings.provinceProvider === "disabled") {
    return {
      provider: "disabled",
      provinceName: settings.provinceName,
      documentsProcessed: 0,
      documentsMatched: 0,
      totalLinksCreated: 0,
      perWijkCounts: {},
    };
  }

  const isDrenthe = settings.provinceProvider === "drenthe_go";
  const rawDocs = isDrenthe
    ? getSavedDrentheDocuments()
    : getSavedOverijsselDocuments().map((d) => ({
        ...d,
        provincie: "Overijssel",
        provider: "overijssel_notubiz" as ProvinceProviderId,
      }));

  const savedOnly = rawDocs.filter((d) => d && d.opslaan !== false);

  // Update wijk tags on each saved provincial doc
  for (const doc of savedOnly) {
    const searchStr = `${doc.titel || ""} ${doc.agenda_punt || ""} ${doc.meeting_titel || ""} ${doc.reden || ""} ${doc.wijk_of_kern || ""}`;
    const hits = detectActiveWijkenInText(searchStr, wijken);
    if (hits.length > 0) {
      doc.wijkSlugs = Array.from(new Set([...(doc.wijkSlugs || []), ...hits.map((h) => h.slug)]));
      doc.wijkNames = Array.from(new Set([...(doc.wijkNames || []), ...hits.map((h) => h.naam)]));
      doc.wijk_of_kern = doc.wijkNames.join(", ");
    }
  }

  if (isDrenthe && rawDocs.length > 0) {
    saveDrentheMetadata(rawDocs as ProvincialDocumentMetadata[]);
  }

  const distRes = distributeProvincialDocumentsToWijken(db, savedOnly, {
    provinceName: settings.provinceName || (isDrenthe ? "Drenthe" : "Overijssel"),
    provinceProvider: settings.provinceProvider,
  });
  saveDbToSqlite(db);

  try {
    await syncExternalScraperMetadataToMaster();
  } catch {
    // non-fatal
  }

  return {
    provider: settings.provinceProvider,
    provinceName: settings.provinceName || (isDrenthe ? "Drenthe" : "Overijssel"),
    documentsProcessed: distRes.documentsProcessed,
    documentsMatched: distRes.documentsMatched,
    totalLinksCreated: distRes.totalLinksCreated,
    perWijkCounts: distRes.perWijkCounts,
  };
}

/**
 * Start Drents Parlement (GO. vergaderen 9.0) sync for the configured years & organs.
 * Strictly skips external-municipality documents BEFORE downloading their PDFs.
 */
export async function startDrentheParlementSync(options?: {
  years?: number[];
  forceRescan?: boolean;
}): Promise<ProvincialSyncProgress> {
  if (drentheSyncState.isRunning) {
    return drentheSyncState;
  }

  if (isScraperCircuitOpen("drenthe_parlement")) {
    const msg = "CIRCUIT_OPEN: Drents Parlement scraper is tijdelijk gepauzeerd na herhaalde fouten.";
    addDrentheLog(msg, "error");
    drentheSyncState.error = msg;
    return drentheSyncState;
  }

  const settings = getEffectivePartySettings();
  const basePortalUrl = (settings.provincePortalUrl || "https://www.drentsparlement.nl").trim().replace(/\/+$/, "");
  if (!isAllowedOfficialUrl(basePortalUrl)) {
    throw new Error(`Ongeldig of niet-toegestaan provinciaal portaaladres: ${basePortalUrl}`);
  }

  const db = getDbFromSqlite();
  const wijken = Array.isArray(db?.wijken) ? db.wijken : [];
  const profile = buildProvincialFilterProfile(settings, wijken);

  const currentYear = new Date().getFullYear();
  const targetYears =
    options?.years && options.years.length > 0
      ? options.years.filter((y) => Number.isInteger(y) && y >= 2018 && y <= currentYear + 1).sort((a, b) => b - a)
      : [currentYear, currentYear - 1, currentYear - 2];

  const organs =
    Array.isArray(settings.provinceOrgans) && settings.provinceOrgans.length > 0
      ? settings.provinceOrgans
      : ["Provinciale-Staten-PS", "Statencommissie"];

  ensureProvincialDirs("drenthe");
  const { uploadsDir, distUploadsDir } = getProvincialStoragePaths("drenthe");

  const existingDocs = getSavedDrentheDocuments();
  const existingDocMap = new Map<string, ProvincialDocumentMetadata>();
  for (const doc of existingDocs) {
    existingDocMap.set(doc.document_id || doc.id, doc);
  }

  drentheAbortController = new AbortController();
  const signal = drentheAbortController.signal;

  const existingSaved = existingDocs.filter((d) => d.opslaan);
  const existingLocal = existingSaved.filter((d) => d.scope.startsWith("Lokaal -") && !d.scope.includes("Externe"));

  drentheSyncState = {
    isRunning: true,
    isPaused: false,
    provider: "drenthe_go",
    provinceName: profile.provinceName,
    municipalityName: profile.municipalityName,
    portalUrl: basePortalUrl,
    currentYear: targetYears[0] || currentYear,
    totalYears: targetYears,
    totalMeetingsFound: 0,
    processedMeetings: 0,
    totalDocumentsFound: 0,
    scannedDocuments: 0,
    savedDocuments: existingSaved.length,
    excludedDocuments: existingDocs.filter((d) => !d.opslaan).length,
    localCount: existingLocal.length,
    steenwijkerlandCount: existingLocal.length,
    provinciebreedCount: existingSaved.filter((d) => d.scope === "Provinciebreed").length,
    externCount: existingDocs.filter((d) => !d.opslaan).length,
    wijkLinksCreated: 0,
    currentAction: `Initialiseren Drents Parlement scraper voor ${profile.municipalityName}...`,
    logs: [],
    startedAt: new Date().toISOString(),
    completedAt: null,
    error: null,
  };

  addDrentheLog(
    `Start Drents Parlement synchronisatie (${basePortalUrl}) voor ${profile.municipalityName} (${profile.localKeywords.length} lokale trefwoorden, ${profile.externalKeywords.length} externe uitsluitingen)...`,
    "info"
  );

  (async () => {
    try {
      const allMeetings: DrentheArchiveMeeting[] = [];
      const seenMeetingUrls = new Set<string>();

      // 1. Discover meetings across configured organs and years
      for (const year of targetYears) {
        if (signal.aborted) break;
        drentheSyncState.currentYear = year;

        for (const rawOrgan of organs) {
          if (signal.aborted) break;
          const organSlug = rawOrgan.trim().replace(/^\/+|\/+$/g, "");
          if (!organSlug) continue;

          const archiveUrl = `${basePortalUrl}/Vergaderingen/${encodeURIComponent(organSlug)}/${year}`;
          drentheSyncState.currentAction = `Ophalen archief ${organSlug} (${year})...`;
          addDrentheLog(`Ophalen vergaderoverzicht: ${archiveUrl}`, "info");

          const pageRes = await safeFetchText(archiveUrl, { timeoutMs: 20000 });
          if (!pageRes || !pageRes.text) {
            addDrentheLog(`Geen archiefpagina gevonden voor ${organSlug} in ${year}.`, "warn");
            continue;
          }

          const found = parseDrentheArchiveMeetings(pageRes.text, basePortalUrl, organSlug.replace(/-/g, " "));
          let addedForOrgan = 0;
          for (const m of found) {
            if (!seenMeetingUrls.has(m.url) && isAllowedOfficialUrl(m.url)) {
              seenMeetingUrls.add(m.url);
              allMeetings.push(m);
              addedForOrgan++;
            }
          }
          addDrentheLog(`${addedForOrgan} vergaderingen gevonden voor ${organSlug} (${year}).`, "info");
          await sleep(400);
        }
      }

      drentheSyncState.totalMeetingsFound = allMeetings.length;
      if (allMeetings.length === 0) {
        recordScraperFailure(
          "drenthe_parlement",
          "EMPTY_PAYLOAD",
          `Geen vergaderingen gevonden op ${basePortalUrl} voor jaren ${targetYears.join(", ")}`,
          basePortalUrl
        );
        addDrentheLog("Geen vergaderingen gevonden in de geselecteerde jaren/organen.", "warn");
      } else {
        recordScraperSuccess("drenthe_parlement");
      }

      // 2. Fetch each meeting page and evaluate documents with 2-stage relevance filter
      for (const meeting of allMeetings) {
        if (signal.aborted) break;
        drentheSyncState.currentAction = `Vergadering scannen: ${meeting.title}`;
        drentheSyncState.currentYear = Number(meeting.dateIso.slice(0, 4)) || drentheSyncState.currentYear;

        const meetingRes = await safeFetchText(meeting.url, { timeoutMs: 20000 });
        if (!meetingRes || !meetingRes.text) {
          addDrentheLog(`Kon vergadering niet ophalen: ${meeting.url}`, "warn");
          drentheSyncState.processedMeetings++;
          continue;
        }

        const docs = parseDrentheMeetingDocuments(meetingRes.text, meeting.url, {
          dateIso: meeting.dateIso,
          organ: meeting.organ,
          meetingTitle: meeting.title,
        });

        addDrentheLog(`${meeting.title}: ${docs.length} documenten gevonden.`, "info");

        for (const doc of docs) {
          if (signal.aborted) break;
          drentheSyncState.totalDocumentsFound++;

          const docKey = doc.documentId || sanitizeFilename(doc.downloadUrl);
          if (!options?.forceRescan && existingDocMap.has(docKey)) {
            drentheSyncState.scannedDocuments++;
            continue;
          }

          if (!isAllowedOfficialUrl(doc.downloadUrl)) {
            addDrentheLog(`[GEBLOKKEERD] Onbekend domein overgeslagen: ${doc.title}`, "warn");
            drentheSyncState.scannedDocuments++;
            continue;
          }

          // STAGE 1: Pre-download filter! Never download PDFs that clearly belong to other municipalities!
          const preCheck = preFilterProvincialDocumentTitle(
            {
              title: doc.title,
              agendaTitle: doc.agendaTitle,
              meetingTitle: doc.meetingTitle,
              documentType: doc.documentType,
            },
            profile
          );

          if (preCheck.decided && preCheck.result && !preCheck.result.opslaan) {
            // Strictly skipped BEFORE downloading PDF!
            const skippedRecord: ProvincialDocumentMetadata = {
              id: `dr-${docKey}`,
              document_id: docKey,
              version: 1,
              meeting_id: doc.meetingId,
              datum: doc.publicationDate || doc.meetingDate,
              titel: doc.title,
              meeting_titel: doc.meetingTitle,
              gremium_naam: doc.gremiumName,
              document_type: doc.documentType,
              filetype: "pdf",
              scope: preCheck.result.scope,
              filter_methode: preCheck.result.filter_methode,
              reden: preCheck.result.reden,
              opslaan: false,
              bestandsnaam: "",
              lokaal_pad: "",
              notubiz_url: doc.downloadUrl,
              bron_url: doc.downloadUrl,
              grootte_bytes: 0,
              gesynchroniseerd_op: new Date().toISOString(),
              provincie: profile.provinceName,
              provider: "drenthe_go",
              wijkSlugs: [],
              wijkNames: [],
              wijk_of_kern: "",
              agenda_punt: doc.agendaTitle,
            };
            existingDocMap.set(docKey, skippedRecord);
            drentheSyncState.scannedDocuments++;
            drentheSyncState.excludedDocuments++;
            drentheSyncState.externCount++;
            addDrentheLog(`[NIET OPGEHAALD — EXTERN] ${doc.title} -> ${preCheck.result.reden}`, "warn");
            continue;
          }

          // Download PDF for Stage 1 local hits (so we store PDF + match wijken inside PDF) or Stage 2 ambiguous/generic docs
          drentheSyncState.currentAction = `Beoordelen stuk: ${doc.title.slice(0, 48)}...`;
          const pdfRes = await safeFetchBuffer(doc.downloadUrl, {
            timeoutMs: 25000,
            maxBytes: DEFAULT_MAX_PDF_BYTES,
          });

          if (!pdfRes || !pdfRes.buffer || pdfRes.buffer.length === 0) {
            addDrentheLog(`PDF kon niet worden opgehaald: ${doc.title}`, "warn");
            drentheSyncState.scannedDocuments++;
            continue;
          }

          const classification = await classifyProvincialDocumentGeneric(
            {
              title: doc.title,
              agendaTitle: doc.agendaTitle,
              meetingTitle: doc.meetingTitle,
              documentType: doc.documentType,
            },
            profile,
            { pdfBuffer: pdfRes.buffer }
          );

          const safeTitle = sanitizeFilename(doc.title);
          const itemDate = doc.publicationDate || doc.meetingDate;
          const filename = `${itemDate}_${sanitizeFilename(docKey).slice(0, 24)}_${safeTitle}.pdf`;
          const localRelPath = `/uploads/documents/drenthe/${filename}`;

          if (classification.opslaan) {
            const safeAbs = resolveSafeUploadPath(uploadsDir, filename);
            if (safeAbs) {
              fs.writeFileSync(safeAbs, pdfRes.buffer);
              registerPhysicalFileInCache(`drenthe/${filename}`, safeAbs, pdfRes.buffer.length);
              const safeDist = resolveSafeUploadPath(distUploadsDir, filename);
              if (safeDist) {
                try {
                  fs.writeFileSync(safeDist, pdfRes.buffer);
                } catch {
                  // ignore dist mirror error
                }
              }
            }
          }

          const record: ProvincialDocumentMetadata = {
            id: `dr-${docKey}`,
            document_id: docKey,
            version: 1,
            meeting_id: doc.meetingId,
            datum: itemDate,
            titel: doc.title,
            meeting_titel: doc.meetingTitle,
            gremium_naam: doc.gremiumName,
            document_type: doc.documentType,
            filetype: "pdf",
            scope: classification.scope,
            filter_methode: classification.filter_methode,
            reden: classification.reden,
            opslaan: classification.opslaan,
            bestandsnaam: classification.opslaan ? filename : "",
            lokaal_pad: classification.opslaan ? localRelPath : "",
            notubiz_url: doc.downloadUrl,
            bron_url: doc.downloadUrl,
            grootte_bytes: classification.opslaan ? pdfRes.buffer.length : 0,
            gesynchroniseerd_op: new Date().toISOString(),
            provincie: profile.provinceName,
            provider: "drenthe_go",
            wijkSlugs: classification.matchedWijkSlugs,
            wijkNames: classification.matchedWijkNames,
            wijk_of_kern: classification.matchedWijkNames.join(", "),
            agenda_punt: doc.agendaTitle,
          };

          existingDocMap.set(docKey, record);
          drentheSyncState.scannedDocuments++;

          if (classification.opslaan) {
            drentheSyncState.savedDocuments++;
            if (classification.scope.startsWith("Lokaal -") && !classification.scope.includes("Externe")) {
              drentheSyncState.localCount++;
              drentheSyncState.steenwijkerlandCount = drentheSyncState.localCount;
              addDrentheLog(
                `[LOKAAL ${profile.municipalityName.toUpperCase()}] ${doc.title}${classification.matchedWijkNames.length > 0 ? ` [${classification.matchedWijkNames.join(", ")}]` : ""}`,
                "success"
              );
            } else {
              drentheSyncState.provinciebreedCount++;
              addDrentheLog(`[PROVINCIEBREED BEHOUDEN] ${doc.title}`, "info");
            }
          } else {
            drentheSyncState.excludedDocuments++;
            drentheSyncState.externCount++;
            addDrentheLog(`[NIET OPGESLAGEN — EXTERN] ${doc.title} -> ${classification.reden}`, "warn");
          }

          if (drentheSyncState.scannedDocuments % 5 === 0) {
            saveDrentheMetadata(Array.from(existingDocMap.values()));
          }
        }

        drentheSyncState.processedMeetings++;
        await sleep(300);
      }

      // 3. Final save + automatic wijk distribution + master dossier catalog merge
      const allRecords = Array.from(existingDocMap.values());
      saveDrentheMetadata(allRecords);

      if (settings.provinceAutoDistributeWijken !== false) {
        const freshDb = getDbFromSqlite();
        const dist = distributeProvincialDocumentsToWijken(
          freshDb,
          allRecords.filter((r) => r.opslaan),
          { provinceName: profile.provinceName, provinceProvider: "drenthe_go" }
        );
        saveDbToSqlite(freshDb);
        drentheSyncState.wijkLinksCreated = dist.totalLinksCreated;
        addDrentheLog(
          `Wijkverdeling voltooid: ${dist.documentsMatched} provinciale stukken gekoppeld (${dist.totalLinksCreated} wijk-/kernkoppelingen).`,
          "success"
        );
      }

      try {
        await syncExternalScraperMetadataToMaster();
      } catch {
        // non-fatal
      }

      drentheSyncState.currentAction = "Voltooid!";
      drentheSyncState.completedAt = new Date().toISOString();
      addDrentheLog(
        `Drents Parlement synchronisatie voltooid! ${drentheSyncState.savedDocuments} relevante stukken opgeslagen (${drentheSyncState.localCount} ${profile.municipalityName}, ${drentheSyncState.provinciebreedCount} provinciebreed; ${drentheSyncState.excludedDocuments} externe stukken overgeslagen).`,
        "success"
      );
    } catch (err: any) {
      if (signal.aborted) {
        drentheSyncState.currentAction = "Geannuleerd door gebruiker";
        addDrentheLog("Synchronisatie handmatig geannuleerd.", "warn");
      } else {
        drentheSyncState.error = err?.message || String(err);
        drentheSyncState.currentAction = "Fout opgetreden";
        addDrentheLog(`Fout tijdens synchronisatie: ${drentheSyncState.error}`, "error");
      }
    } finally {
      drentheSyncState.isRunning = false;
      drentheAbortController = null;
    }
  })();

  return drentheSyncState;
}

export function cancelDrentheSync(): boolean {
  if (drentheAbortController && drentheSyncState.isRunning) {
    drentheAbortController.abort();
    drentheSyncState.isRunning = false;
    drentheSyncState.currentAction = "Annuleren...";
    addDrentheLog("Annulering aangevraagd...", "warn");
    return true;
  }
  return false;
}

export function getDrentheSyncStatus(): ProvincialSyncProgress {
  const settings = getEffectivePartySettings();
  return {
    ...drentheSyncState,
    provinceName: settings.provinceName || "Drenthe",
    municipalityName: settings.municipalityName || "Hoogeveen",
    portalUrl: settings.provincePortalUrl || "https://www.drentsparlement.nl",
  };
}

// ============================================================================
// UNIFIED FACADE (Automatically routes to Drenthe GO or Overijssel NotuBiz)
// ============================================================================

export async function startActiveProvinceSync(options?: {
  years?: number[];
  forceRescan?: boolean;
}): Promise<ProvincialSyncProgress> {
  const settings = getEffectivePartySettings();
  if (settings.provinceProvider === "disabled") {
    throw new Error("Provinciale synchronisatie staat uitgeschakeld in Partij-instellingen.");
  }
  if (settings.provinceProvider === "drenthe_go") {
    return startDrentheParlementSync(options);
  }
  const ovStatus = await startOverijsselNotubizSync(options);
  return {
    ...ovStatus,
    provider: "overijssel_notubiz",
    provinceName: settings.provinceName || "Overijssel",
    municipalityName: settings.municipalityName || "Steenwijkerland",
    portalUrl: settings.provincePortalUrl || "https://overijssel.notubiz.nl",
    localCount: ovStatus.steenwijkerlandCount,
    wijkLinksCreated: 0,
  };
}

export function cancelActiveProvinceSync(): boolean {
  const settings = getEffectivePartySettings();
  if (settings.provinceProvider === "drenthe_go") {
    return cancelDrentheSync();
  }
  return cancelOverijsselSync();
}

export function getActiveProvinceSyncStatus(): ProvincialSyncProgress {
  const settings = getEffectivePartySettings();
  if (settings.provinceProvider === "drenthe_go") {
    return getDrentheSyncStatus();
  }
  const ovStatus = getOverijsselSyncStatus();
  return {
    ...ovStatus,
    provider: settings.provinceProvider,
    provinceName: settings.provinceName || "Overijssel",
    municipalityName: settings.municipalityName || "Steenwijkerland",
    portalUrl: settings.provincePortalUrl || "https://overijssel.notubiz.nl",
    localCount: ovStatus.steenwijkerlandCount,
    wijkLinksCreated: 0,
  };
}

export function getSavedActiveProvinceDocuments(): ProvincialDocumentMetadata[] {
  const settings = getEffectivePartySettings();
  if (settings.provinceProvider === "disabled") return [];
  if (settings.provinceProvider === "drenthe_go") {
    return getSavedDrentheDocuments();
  }
  return getSavedOverijsselDocuments().map((d: OverijsselDocumentMetadata) => ({
    ...d,
    bron_url: d.notubiz_url,
    provincie: settings.provinceName || "Overijssel",
    provider: "overijssel_notubiz" as ProvinceProviderId,
  }));
}

export function getActiveProvinceCsvPath(): { path: string | null; filename: string } {
  const settings = getEffectivePartySettings();
  const slug: "drenthe" | "overijssel" =
    settings.provinceProvider === "drenthe_go" ? "drenthe" : "overijssel";
  const paths = getProvincialStoragePaths(slug);
  let targetPath = fs.existsSync(paths.csvFilePublic)
    ? paths.csvFilePublic
    : fs.existsSync(paths.csvFileRoot)
      ? paths.csvFileRoot
      : null;

  if (!targetPath) {
    if (slug === "drenthe") {
      const items = getSavedDrentheDocuments();
      if (items.length > 0) {
        saveDrentheMetadata(items);
        targetPath = paths.csvFilePublic;
      }
    } else {
      const items = getSavedOverijsselDocuments();
      if (items.length > 0) {
        saveOverijsselMetadata(items);
        targetPath = paths.csvFilePublic;
      }
    }
  }

  return {
    path: targetPath,
    filename: `raadsstukken_metadata_${slug}.csv`,
  };
}
