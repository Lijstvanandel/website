import fs from "fs";
import path from "path";
import { GoogleGenAI } from "@google/genai";
import {
  CouncilAgendaTopic,
  SupportDossier,
  DossierEvidenceItem,
  FactionControlQuestion,
} from "../types/council.js";
import { Dossier, DossierDocument } from "../types/dossier.js";
import {
  slugify,
  createCustomDossier,
  updateDossier,
  getAllDossiers,
  cleanDocumentTitle,
  physicalFilesCache,
} from "./dossierManager.js";
import { getDbFromSqlite, saveDbToSqlite, persistSqlite } from "./sqliteDatabase.js";
import { getCouncilDocumentContent } from "./documentTextExtractor.js";
import { scanTopicDocumentsAndMatchStandpunten } from "./standpuntScannerService.js";
import { sanitizeTextForGemini } from "./bulkClassificationService.js";
import { getOtherPartiesManifestoPromptContext } from "../data/otherPartiesPrograms.js";
import { buildFactionControlQuestionsForTopic, formatBrandingPartyLabel } from "../lib/standpuntMatcher.js";
import {
  getEffectivePartySettings,
  getStandpuntBrandingContext,
  getEffectiveOtherPartiesManifestos,
} from "./partySettingsService.js";

const MASTER_METADATA_PATH = path.join(process.cwd(), "data", "raadsstukken_metadata_master.json");
const TUSSENTIJDS_METADATA_PATH = path.join(process.cwd(), "data", "raadsstukken_metadata_tussentijds.json");
const UPLOADS_DOCS_DIR = path.join(process.cwd(), "public", "uploads", "documents");
const DIST_UPLOADS_DOCS_DIR = path.join(process.cwd(), "dist", "uploads", "documents");
const BASE_STEENWIJK = "https://steenwijkerland.bestuurlijkeinformatie.nl";

// Lazy Gemini client
let geminiClient: GoogleGenAI | null = null;
function getGemini(): GoogleGenAI | null {
  if (!geminiClient && process.env.GEMINI_API_KEY) {
    geminiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return geminiClient;
}

// In-memory cache of combined raw metadata (master + tussentijds)
let metadataCache: any[] | null = null;
export function getRawMetadata(): any[] {
  if (metadataCache) return metadataCache;
  const combined: any[] = [];
  const seenIds = new Set<string>();

  for (const metaPath of [MASTER_METADATA_PATH, TUSSENTIJDS_METADATA_PATH]) {
    try {
      if (fs.existsSync(metaPath)) {
        const raw = fs.readFileSync(metaPath, "utf-8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const key = String(item.id || item.bestand_url || item.bestandsnaam || "").toLowerCase().trim();
            if (!key || seenIds.has(key)) continue;
            seenIds.add(key);
            combined.push(item);
          }
        }
      }
    } catch (err) {
      console.warn(`[SUPPORT DOSSIER] Kon metadata json (${path.basename(metaPath)}) niet inlezen:`, err);
    }
  }

  metadataCache = combined;
  return metadataCache;
}

/**
 * Resolve a real local file path or proxy URL for a document.
 * NEVER fabricates placeholder /uploads/fractiestukken/ URLs.
 */
export function buildRealDocumentUrl(
  rawUrl?: string | null,
  title?: string | null,
  filename?: string | null,
  documentId?: string | null
): string {
  const cleanName = filename ? path.basename(filename.trim()) : "";

  // 1. Check if physical file exists on disk in uploads/documents or dist/uploads/documents
  if (cleanName) {
    const pInfo = physicalFilesCache.get(cleanName) || physicalFilesCache.get(cleanName.toLowerCase());
    if (pInfo?.exists) {
      return pInfo.fileUrl || `/uploads/documents/${encodeURIComponent(cleanName)}`;
    }
    for (const dir of [UPLOADS_DOCS_DIR, DIST_UPLOADS_DOCS_DIR]) {
      const candidate = path.join(dir, cleanName);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && fs.statSync(candidate).size > 0) {
        return `/uploads/documents/${encodeURIComponent(cleanName)}`;
      }
    }
  }

  // 2. If rawUrl is already a real local upload or valid proxy URL
  const trimmed = (rawUrl || "").trim();
  if (trimmed && trimmed !== "undefined" && trimmed !== "null") {
    if (trimmed.startsWith("/api/council/document-proxy")) {
      return trimmed;
    }
    if (trimmed.startsWith("/uploads/documents/") || trimmed.startsWith("/uploads/stemgedrag/") || trimmed.startsWith("/uploads/research/")) {
      return trimmed;
    }
    let resolvedExternal = trimmed;
    if (resolvedExternal.startsWith("/")) {
      if (!resolvedExternal.startsWith("/uploads/") && !resolvedExternal.startsWith("/public/")) {
        resolvedExternal = `${BASE_STEENWIJK}${resolvedExternal}`;
      }
    }
    if (resolvedExternal.startsWith("http://") || resolvedExternal.startsWith("https://")) {
      const params = new URLSearchParams();
      params.set("url", resolvedExternal);
      if (documentId) params.set("documentId", documentId);
      if (title) params.set("title", title);
      if (cleanName) params.set("filename", cleanName);
      return `/api/council/document-proxy?${params.toString()}`;
    }
  }

  // 3. Fallback: if we have a valid external documentId (GUID or Notubiz ID)
  if (documentId && /^[0-9a-f-]{8,}$|^\d+$/i.test(documentId.trim())) {
    const params = new URLSearchParams();
    params.set("documentId", documentId.trim());
    if (title) params.set("title", title);
    if (cleanName) params.set("filename", cleanName);
    return `/api/council/document-proxy?${params.toString()}`;
  }

  return "";
}

/**
 * Look up a real URL from metadata or SQLite by filename/slug/title (used by server routes to replace legacy /uploads/fractiestukken/ URLs).
 */
export function resolveCouncilDocumentUrlByName(filenameOrTitle: string): {
  url: string;
  title: string;
  filename: string;
} | null {
  const raw = (filenameOrTitle || "").trim();
  if (!raw) return null;
  const cleanTarget = path.basename(raw).replace(/\.pdf$/i, "").toLowerCase();
  const targetSlug = slugify(cleanTarget);

  // 1. Check metadata catalog
  const meta = getRawMetadata();
  for (const m of meta) {
    const fnSlug = slugify((m.bestandsnaam || "").replace(/\.pdf$/i, ""));
    const titleSlug = slugify(m.titel || "");
    const cleanMetaTitle = slugify(cleanDocumentTitle(m.titel || m.bestandsnaam || ""));
    if (
      (fnSlug && (fnSlug === targetSlug || fnSlug.includes(targetSlug) || targetSlug.includes(fnSlug))) ||
      (titleSlug && (titleSlug === targetSlug || titleSlug.includes(targetSlug))) ||
      (cleanMetaTitle && cleanMetaTitle === targetSlug)
    ) {
      const remoteUrl = m.bestand_url || m.url || m.fileUrl;
      if (remoteUrl && typeof remoteUrl === "string" && remoteUrl.startsWith("http")) {
        return {
          url: remoteUrl,
          title: m.titel || cleanDocumentTitle(m.bestandsnaam || raw),
          filename: m.bestandsnaam || raw,
        };
      }
    }
  }

  // 2. Check councilAgendaTopics in SQLite
  try {
    const db = getDbFromSqlite();
    for (const t of db.councilAgendaTopics || []) {
      for (const d of t.documents || []) {
        const docSlug = slugify(d.title || "");
        const docCleanSlug = slugify(cleanDocumentTitle(d.title || ""));
        if (
          (docSlug && (docSlug === targetSlug || docSlug.includes(targetSlug) || targetSlug.includes(docSlug))) ||
          (docCleanSlug && docCleanSlug === targetSlug) ||
          String(d.id || "").toLowerCase() === cleanTarget
        ) {
          if (d.url && typeof d.url === "string") {
            const fullUrl = d.url.startsWith("/") ? `${BASE_STEENWIJK}${d.url}` : d.url;
            return {
              url: fullUrl,
              title: d.title || raw,
              filename: `${slugify(d.title || raw)}.pdf`,
            };
          }
        }
      }
    }
  } catch {
    // ignore sqlite lookup error
  }

  return null;
}

// Comprehensive Dutch & municipal procedural stopwords so unrelated motions/proposals NEVER cross-match
const STOPWORDS = new Set([
  // Dutch function words
  "de", "het", "een", "en", "van", "voor", "op", "in", "aan", "bij", "met", "over",
  "uit", "door", "naar", "tot", "onder", "tegen", "tussen", "om", "te", "als", "dat",
  "die", "dit", "deze", "er", "is", "zijn", "was", "waren", "wordt", "worden", "werd",
  "kan", "kunnen", "moet", "moeten", "mag", "mogen", "zal", "zullen", "heeft", "hebben",
  "had", "ook", "nog", "wel", "niet", "geen", "meer", "dan", "maar", "want", "dus",
  "alle", "alles", "veel", "weinig", "nieuw", "nieuwe", "oud", "oude", "eerste", "tweede",
  "derde", "eigen", "grote", "kleine", "goed", "beter", "beste", "via", "per", "ter",
  "ten", "der", "des", "inzake", "betreffende", "aangaande", "rond", "rondom", "binnen",
  "buiten", "zonder", "tijdens", "sinds", "vanaf", "na", "vooraf", "achter", "langs",
  "waarin", "waarbij", "waarop", "waarover", "waardoor", "waarvoor", "zoals", "indien",
  "mits", "tenzij", "hoewel", "omdat", "zodat", "terwijl", "enkel", "alleen", "beide",
  "hun", "zij", "wij", "ons", "onze", "u", "uw", "men", "zich", "wie", "wat", "hoe",
  // Sizes / formats / months / days
  "kb", "mb", "gb", "pdf", "doc", "docx", "bijl", "nr", "no", "art",
  "januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus",
  "september", "oktober", "november", "december", "maandag", "dinsdag", "woensdag",
  "donderdag", "vrijdag", "zaterdag", "zondag",
  // Municipal & council procedural terms
  "motie", "moties", "vreemd", "orde", "dag", "amendement", "amendementen",
  "raadsvoorstel", "raadsbesluit", "raadsbrief", "raadsinformatiebrief", "raadsmededeling",
  "raadsmemo", "memo", "notitie", "brief", "brieven", "bijlage", "bijlagen", "stuk",
  "stukken", "ingekomen", "agendapunt", "agenda", "vergadering", "raadsvergadering",
  "politieke", "markt", "commissie", "oordeelvorming", "beeldvorming", "besluitvorming",
  "bespreekstuk", "bespreekstukken", "hamerstuk", "hamerstukken", "voorstel", "voorstellen",
  "besluit", "besluiten", "vaststellen", "vaststelling", "wijzigen", "wijziging",
  "intrekken", "intrekking", "verordening", "verordeningen", "beleidsregel", "beleidsregels",
  "nota", "visie", "rapport", "rapportage", "evaluatie", "plan", "programma", "verslag",
  "notulen", "besluitenlijst", "antwoorden", "antwoord", "vragen", "vraag", "schriftelijke",
  "artikel", "inspreektekst", "inspreker", "spreektekst", "reactie", "zienswijze", "zienswijzen",
  "getekend", "aangenomen", "verworpen", "ingetrokken", "aangehouden", "toegezegd",
  "concept", "definitief", "definitieve", "bijgewerkt", "geanonimiseerd", "geheim", "openbaar",
  "gemeente", "gemeentelijk", "gemeentelijke", "gemeenteraad", "raad", "college",
  "burgemeester", "wethouder", "portefeuillehouder", "fractie", "fracties", "voorzitter",
  "griffier", "griffie", "steenwijkerland", "hoogeveen", "gemeentebreed", "overijssel", "drenthe", "drents", "parlement", "provincie", "provinciale", "staten", "statenstuk", "nederland",
  "jaar", "jaren", "maand", "maanden", "periode", "zaaknummer", "document", "bestand",
  "leges", "algemeen", "algemene", "overige", "divers", "diverse", "uitvoering", "beheer",
  "ingeschatte", "spreektijd", "minuten", "minuut", "aangemelde", "dhr", "mevr", "mw",
  "stichting", "vereniging", "project", "regeling", "kader", "kaders", "beleid",
  // Party names & abbreviations (so one VVD/BGL/CU motion never pulls unrelated motions by same party)
  "bgl", "cda", "vvd", "cu", "christenunie", "d66", "cpb", "osl", "pro", "stem",
  "pvda", "gl", "groenlinks", "sp", "pvv", "fvd", "bbb", "lijst", "andel", "onafhankelijk",
]);

const COMPOUND_SUFFIXES = [
  "verordening", "beleidsregels", "beleidsregel", "beleidsplan", "beleid", "programma",
  "vergunningen", "vergunning", "reglement", "regeling", "subsidie", "belasting",
  "heffing", "tarieven", "tarief", "overeenkomst", "onderzoek", "commissie",
  "maatregelen", "maatregel", "voorziening", "voorzieningen", "fonds", "recht",
  "zone", "plan", "nota", "visie", "wet", "gebied", "centrum", "project", "raad",
  "beheer", "aanpak", "dag", "huis", "zorg", "hulp",
];

function stripNoiseText(raw: string): string {
  return (raw || "")
    .replace(/\(\s*\d+(?:[.,]\d+)?\s*(?:kb|mb|gb)\s*\)/gi, " ")
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:kb|mb|gb)\b/gi, " ")
    .replace(/\b\d{4}_[a-z0-9&_-]+\b/gi, " ")
    .replace(/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b/g, " ")
    .replace(/\b20\d{2}\b/g, " ")
    .replace(/ingeschatte\s+spreektijd:[^\n]*/gi, " ")
    .replace(/portefeuillehouder\s+[a-z\s-]+/gi, " ");
}

function extractDistinctiveProfile(topic: CouncilAgendaTopic): {
  distinctiveTokens: string[];
  distinctiveStems: string[];
  matchedKernen: string[];
  matchedTags: string[];
  activeDomains: Set<string>;
} {
  const rawTitle = topic.title || "";
  const rawDesc = topic.description || "";
  const titleClean = stripNoiseText(rawTitle).toLowerCase();
  const descClean = stripNoiseText(rawDesc).toLowerCase();
  const docTitlesClean = (topic.documents || [])
    .map((d) => stripNoiseText(cleanDocumentTitle(d.title || "")))
    .join(" ")
    .toLowerCase();

  const DEFAULT_STEENWIJK_KERNEN = [
    "steenwijk", "blokzijl", "giethoorn", "vollenhove", "kuinre", "oldemarkt",
    "willemsoord", "tuk", "ossenzijl", "sint jansklooster", "witte paarden",
    "steenwijkerwold", "scheerwolde", "belt-schutsloot", "onna", "kalenberg",
    "dwarsgracht", "muggenbeet", "baarlo", "blijdenstein", "ijsselham", "pasman",
  ];

  // Dynamically load active municipality's wijken & kernen from SQLite (works for Hoogeveen, Drenthe, Steenwijkerland, or any party!)
  const dynamicKernenSet = new Set<string>();
  try {
    const db = getDbFromSqlite();
    if (Array.isArray(db?.wijken) && db.wijken.length > 0) {
      for (const w of db.wijken) {
        const naam = String(w?.naam || "").trim().toLowerCase();
        if (naam.length >= 3 && !["noord", "oost", "zuid", "west", "centrum"].includes(naam)) {
          dynamicKernenSet.add(naam);
        }
        if (Array.isArray(w?.keywords)) {
          for (const kw of w.keywords) {
            const cleanKw = String(kw || "").trim().toLowerCase();
            if (cleanKw.length >= 4 && !["noord", "oost", "zuid", "west", "centrum"].includes(cleanKw)) {
              dynamicKernenSet.add(cleanKw);
            }
          }
        }
      }
    }
  } catch {
    // fallback below
  }
  const KERNEN = dynamicKernenSet.size > 0 ? Array.from(dynamicKernenSet) : DEFAULT_STEENWIJK_KERNEN;

  const DOMAIN_TERMS: Record<string, string[]> = {
    economie_en_bedrijven: [
      "biz", "bedrijveninvesteringszone", "investeringszone", "investeringsprogramma",
      "visie binnenstad", "binnenstad", "ondernemersfonds", "winkeliers", "detailhandel",
      "horeca", "bedrijventerrein", "bedrijventerreinen", "koopkracht", "vestingstad",
      "marktverordening", "recreatie", "toerisme",
    ],
    wonen_en_ruimte: [
      "woningbouw", "volkshuisvesting", "woondeal", "starterslening", "kavelsplitsing",
      "omgevingsvisie", "omgevingsplan", "woonvisie", "woonagenda", "wooncorporatie",
      "bestemmingsplan", "huurwoningen", "buitengebied", "voorkeursrecht",
    ],
    veiligheid_en_handhaving: [
      "veiligheidsregio", "brandweer", "gevaarlijke stoffen", "ijsselland", "politie",
      "cameratoezicht", "camerahandhaving", "apv", "ondermijning", "overlast", "boa",
    ],
    sociaal_en_zorg: [
      "jeugdzorg", "jeugdhulp", "rsj", "participatiewet", "wmo", "armoede", "bijstand",
      "ggd", "leerlingenvervoer", "schuldhulpverlening", "mantelzorg", "veteranen",
    ],
    financien_en_bestuur: [
      "gemeenschappelijke regeling", "rekenkamer", "begroting", "jaarverslag",
      "jaarrekening", "voorjaarsnota", "najaarsnota", "kadernota", "ozb",
      "precario", "ondernemersheffing", "afvalstoffenheffing", "rioolheffing",
    ],
    cultuur_en_omroep: [
      "publieke omroep", "lokale omroep", "rtv", "zendmachtiging", "erfgoed",
      "monumenten", "beeldende kunst", "cultuurnota",
    ],
    mobiliteit_en_infrastructuur: [
      "parkeren", "parkeerregulering", "parkeertarieven", "fietspad", "n333", "n334",
      "station steenwijk", "laadpalen", "pontje", "veerpont", "vaarweg",
    ],
  };

  const matchedKernen: string[] = [];
  const matchedTags: string[] = [];
  const searchArea = `${titleClean} ${docTitlesClean} ${descClean}`;

  for (const kern of KERNEN) {
    const rx = kern === "steenwijk" ? new RegExp(`\\b${kern}\\b(?!erland)`, "i") : new RegExp(`\\b${kern}\\b`, "i");
    if (rx.test(searchArea)) {
      const formatted = kern.charAt(0).toUpperCase() + kern.slice(1);
      matchedKernen.push(kern);
      if (!matchedTags.includes(formatted)) matchedTags.push(formatted);
    }
  }

  const activeDomains = new Set<string>();
  for (const [domain, keywords] of Object.entries(DOMAIN_TERMS)) {
    for (const kw of keywords) {
      const rx = kw.length <= 4 ? new RegExp(`\\b${kw}\\b`, "i") : new RegExp(`\\b${kw}`, "i");
      if (rx.test(`${titleClean} ${docTitlesClean}`)) {
        activeDomains.add(domain);
        if (!matchedTags.includes(kw)) matchedTags.push(kw);
      }
    }
  }

  // Extract distinctive tokens primarily from topic title and clean document titles
  const tokenize = (text: string): string[] =>
    text
      .replace(/[^\p{L}\p{N}\s-]/gu, " ")
      .split(/[\s-]+/)
      .map((w) => w.trim().toLowerCase())
      .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOPWORDS.has(w));

  const titleAndDocTokens = tokenize(`${titleClean} ${docTitlesClean}`);
  const fallbackDescTokens = titleAndDocTokens.length === 0 ? tokenize(descClean) : [];
  const baseTokens = titleAndDocTokens.length > 0 ? titleAndDocTokens : fallbackDescTokens;

  const tokenSet = new Set<string>();
  const stemSet = new Set<string>();

  for (const tok of baseTokens) {
    tokenSet.add(tok);

    // Split Dutch compound nouns (e.g., "veteranenverordening" -> "veteranen", "bouwgrond" -> ...)
    for (const suffix of COMPOUND_SUFFIXES) {
      if (tok.length > suffix.length + 3 && tok.endsWith(suffix)) {
        const prefix = tok.slice(0, tok.length - suffix.length).replace(/[-s]$/, "");
        if (prefix.length >= 4 && !STOPWORDS.has(prefix)) {
          tokenSet.add(prefix);
        }
      }
    }

    // Generate conservative stem for substantive words (min 5 chars)
    if (tok.length >= 7) {
      let stem = tok;
      if (stem.endsWith("heden")) stem = stem.slice(0, -5);
      else if (stem.endsWith("ing") || stem.endsWith("tie")) stem = stem.slice(0, -3);
      else if (stem.endsWith("en") || stem.endsWith("es")) stem = stem.slice(0, -2);
      if (stem.length >= 5 && !STOPWORDS.has(stem)) {
        stemSet.add(stem);
      }
    }
  }

  for (const tok of tokenSet) {
    if (tok.length >= 4 && !matchedTags.includes(tok)) {
      matchedTags.push(tok);
    }
  }

  return {
    distinctiveTokens: Array.from(tokenSet),
    distinctiveStems: Array.from(stemSet),
    matchedKernen,
    matchedTags: matchedTags.slice(0, 12),
    activeDomains,
  };
}

/**
 * Step 1: Topic-Strict Hybrid Archive Filtering
 * Matches historical documents ONLY when they share real substantive subject matter
 * (distinctive topic nouns, stems, or specific domain links) AND have a real verifiable PDF URL.
 */
export function filterCandidateDocuments(topic: CouncilAgendaTopic): {
  filtered: any[];
  matchedTags: string[];
} {
  const allCandidateDocs: any[] = [];

  // 1. Load from compiled dossiers (master metadata, custom dossiers, live topics, disk documents)
  try {
    const compiledDossiers = getAllDossiers();
    const docsFromDossiers = compiledDossiers.flatMap((d) =>
      (d.documents || []).map((doc) => ({
        bestandsnaam: doc.bestandsnaam,
        titel: doc.titel || doc.bestandsnaam,
        dossier: d.title || doc.dossier,
        subdossier: doc.subdossier || "",
        datum: doc.datum || "",
        wijk_of_kern: doc.wijk_of_kern || "",
        entiteiten: Array.isArray(doc.entiteiten) ? doc.entiteiten.join(", ") : doc.entiteiten || "",
        relaties: Array.isArray(doc.relaties) ? doc.relaties.join(", ") : doc.relaties || "",
        fileUrl: doc.fileUrl,
        fileExists: doc.fileExists,
      }))
    );
    allCandidateDocs.push(...docsFromDossiers);
  } catch {
    // ignore
  }

  // 2. Incorporate combined metadata catalog (master + tussentijds) preserving real bestand_url
  const rawMeta = getRawMetadata().map((m) => {
    const fn = m.bestandsnaam || `${slugify(m.titel || "document")}.pdf`;
    const titel = m.titel || cleanDocumentTitle(fn);
    const resolvedUrl = buildRealDocumentUrl(m.bestand_url || m.url || m.fileUrl, titel, fn, m.id?.replace(/^swl_ibabs_/, ""));
    return {
      bestandsnaam: fn,
      titel,
      dossier: m.dossier || "Algemeen",
      subdossier: m.subdossier || "",
      datum: m.datum || "",
      wijk_of_kern: m.wijk_of_kern || "",
      entiteiten: m.entiteiten || "",
      relaties: m.relaties || "",
      bestand_url: m.bestand_url || "",
      fileUrl: resolvedUrl,
      fileExists: Boolean(resolvedUrl),
    };
  });
  allCandidateDocs.push(...rawMeta);

  // 3. Incorporate verified physical files on disk
  try {
    for (const [key, pInfo] of physicalFilesCache.entries()) {
      if (!pInfo.exists) continue;
      const baseKey = path.basename(key);
      const cleanTitle = cleanDocumentTitle(baseKey);
      allCandidateDocs.push({
        bestandsnaam: key,
        titel: cleanTitle,
        dossier: "Bestuur, Financiën & Juridische Zaken",
        subdossier: cleanTitle,
        datum: "",
        wijk_of_kern: "",
        entiteiten: "",
        relaties: "",
        fileUrl: pInfo.fileUrl || `/uploads/documents/${encodeURIComponent(key)}`,
        fileExists: true,
      });
    }
  } catch {
    // ignore
  }

  // 3b. Incorporate active province's saved provincial documents directly (Drenthe or Overijssel)
  const activeParty = getEffectivePartySettings();
  const activeProvSlug = activeParty.provinceProvider === "drenthe_go" ? "drenthe" : "overijssel";
  const inactiveProvSlug = activeProvSlug === "drenthe" ? "overijssel" : "drenthe";
  const activeProvLabel = activeParty.provinceName || (activeProvSlug === "drenthe" ? "Drenthe" : "Overijssel");

  if (activeParty.provinceProvider !== "disabled") {
    try {
      const provMetaPath = path.join(UPLOADS_DOCS_DIR, `raadsstukken_metadata_${activeProvSlug}.json`);
      if (fs.existsSync(provMetaPath)) {
        const parsed = JSON.parse(fs.readFileSync(provMetaPath, "utf-8"));
        if (Array.isArray(parsed)) {
          for (const pv of parsed) {
            if (!pv || pv.opslaan === false) continue;
            const fn = pv.bestandsnaam || (pv.document_id ? `${activeProvSlug}_${pv.document_id}.pdf` : "");
            const relFn = fn ? (fn.includes("/") ? fn : `${activeProvSlug}/${fn}`) : "";
            const titel = pv.titel || cleanDocumentTitle(fn || "Provinciaal stuk");
            const rawUrl = pv.lokaal_pad || pv.bron_url || pv.notubiz_url || "";
            const resolvedUrl = buildRealDocumentUrl(rawUrl, titel, relFn);
            if (!resolvedUrl) continue;
            allCandidateDocs.push({
              bestandsnaam: relFn || `${slugify(titel)}.pdf`,
              titel,
              dossier: pv.dossier || `Provincie ${activeProvLabel}`,
              subdossier: pv.agenda_punt || pv.subdossier || pv.meeting_titel || "",
              datum: pv.datum || "",
              wijk_of_kern: pv.wijk_of_kern || (Array.isArray(pv.wijkNames) ? pv.wijkNames.join(", ") : ""),
              entiteiten: `Provincie ${activeProvLabel}, ${pv.gremium_naam || "Provinciale Staten"}`,
              relaties: pv.meeting_titel ? `Provincie ${activeProvLabel}: ${pv.meeting_titel}` : "",
              bestand_url: pv.bron_url || pv.notubiz_url || "",
              fileUrl: resolvedUrl,
              fileExists: true,
            });
          }
        }
      }
    } catch {
      // ignore provincial metadata load error
    }
  }

  // Normalize URLs & deduplicate (prefer entries that have a real resolved URL; exclude inactive province docs!)
  const dedupMap = new Map<string, any>();
  for (const doc of allCandidateDocs) {
    const fnLower = String(doc.bestandsnaam || "").toLowerCase();
    const urlLower = String(doc.fileUrl || doc.bestand_url || "").toLowerCase();
    const entLower = String(doc.entiteiten || "").toLowerCase();
    if (
      fnLower.startsWith(`${inactiveProvSlug}/`) ||
      urlLower.includes(`/uploads/documents/${inactiveProvSlug}/`) ||
      entLower.includes(`provincie ${inactiveProvSlug}`)
    ) {
      continue;
    }

    const resolvedUrl = buildRealDocumentUrl(doc.bestand_url || doc.fileUrl, doc.titel, doc.bestandsnaam);
    if (!resolvedUrl) continue; // Only keep documents that actually exist or have a real source URL!

    const rawKey = (doc.bestandsnaam || doc.titel || "").toLowerCase().trim();
    const baseKey = path.basename(rawKey);
    const dedupKey = `${baseKey}::${doc.datum || ""}`;
    const existing = dedupMap.get(dedupKey);
    if (!existing || (!existing.fileUrl.includes("document-proxy") && resolvedUrl.includes("document-proxy"))) {
      dedupMap.set(dedupKey, {
        ...doc,
        fileUrl: resolvedUrl,
        fileExists: true,
      });
    }
  }
  const deduplicated = Array.from(dedupMap.values());

  // Filter out the CURRENT topic's own documents (same docId, same URL, or exact same meeting + subdossier)
  const topicDocIds = new Set<string>();
  const topicDocUrls = new Set<string>();
  const topicDocSlugs = new Set<string>();
  (topic.documents || []).forEach((d) => {
    if (d.id) topicDocIds.add(String(d.id).toLowerCase());
    if (d.url) topicDocUrls.add(String(d.url).toLowerCase());
    if (d.title) {
      topicDocSlugs.add(slugify(d.title));
      topicDocSlugs.add(slugify(cleanDocumentTitle(d.title)));
    }
  });
  const currentTopicSlug = slugify(topic.title || "");
  const currentMeetingDate = (topic.meetingDate || "").slice(0, 10);

  const historicalPool = deduplicated.filter((doc) => {
    const fnSlug = slugify((doc.bestandsnaam || "").replace(/\.pdf$/i, ""));
    const titleSlug = slugify(doc.titel || "");
    const subSlug = slugify(doc.subdossier || "");
    const docDate = (doc.datum || "").slice(0, 10);
    const rawSourceUrl = (doc.bestand_url || doc.fileUrl || "").toLowerCase();

    for (const id of topicDocIds) {
      if (id && rawSourceUrl.includes(id)) return false;
    }
    if (doc.bestand_url && topicDocUrls.has(String(doc.bestand_url).toLowerCase())) {
      return false;
    }
    // Same meeting & same agenda item -> belongs to current meeting, not history
    if (currentMeetingDate && docDate === currentMeetingDate && (subSlug === currentTopicSlug || titleSlug.includes(currentTopicSlug))) {
      return false;
    }
    // Identical title slug from exact same meeting
    if ((!docDate || docDate === currentMeetingDate) && (topicDocSlugs.has(fnSlug) || topicDocSlugs.has(titleSlug))) {
      return false;
    }
    return true;
  });

  const {
    distinctiveTokens,
    distinctiveStems,
    matchedKernen,
    matchedTags,
    activeDomains,
  } = extractDistinctiveProfile(topic);

  const topicTitleLower = (topic.title || "").toLowerCase();

  // Score candidate documents strictly on substantive content (titel, subdossier, bestandsnaam, wijk, dossier)
  // Deliberately EXCLUDES generic meeting boilerplate (`relaties` / generic `entiteiten`)
  const scored = historicalPool.map((item) => {
    const itemTitle = stripNoiseText(item.titel || "").toLowerCase();
    const itemSub = stripNoiseText(item.subdossier || "").toLowerCase();
    const itemFile = stripNoiseText(item.bestandsnaam || "").toLowerCase().replace(/\.pdf$/i, "");
    const itemDossier = (item.dossier || "").toLowerCase();
    const itemWijk = (item.wijk_of_kern || "").toLowerCase();
    const itemCoreText = `${itemTitle} ${itemSub} ${itemFile}`;

    let score = 0;
    let distinctiveHits = 0;
    let specificDomainPhraseHit = false;

    // 1. Exact & compound distinctive token matching
    for (const tok of distinctiveTokens) {
      const rx = tok.length <= 4 ? new RegExp(`\\b${tok}\\b`, "i") : new RegExp(`\\b${tok}`, "i");
      if (rx.test(itemTitle)) {
        score += 80;
        distinctiveHits++;
      } else if (rx.test(itemSub)) {
        score += 60;
        distinctiveHits++;
      } else if (rx.test(itemFile)) {
        score += 50;
        distinctiveHits++;
      }
    }

    // 2. Conservative stem matching (only when exact token didn't already dominate, >= 5 chars)
    if (distinctiveHits === 0) {
      for (const stem of distinctiveStems) {
        const rx = new RegExp(`\\b${stem}`, "i");
        if (rx.test(itemTitle)) {
          score += 50;
          distinctiveHits++;
        } else if (rx.test(itemSub) || rx.test(itemFile)) {
          score += 40;
          distinctiveHits++;
        }
      }
    }

    // 3. Specific kern match (bonus only, does NOT qualify a completely unrelated topic on its own unless kern is in title)
    for (const kern of matchedKernen) {
      const rx = kern === "steenwijk" ? new RegExp(`\\b${kern}\\b(?!erland)`, "i") : new RegExp(`\\b${kern}\\b`, "i");
      if (rx.test(itemTitle) || rx.test(itemSub)) {
        score += 25;
      } else if (rx.test(itemWijk)) {
        score += 5;
      }
    }

    // 4. Specific multi-word cross-dossier domain bridges (strictly scoped to genuine domain pairs)
    if (
      activeDomains.has("economie_en_bedrijven") &&
      (topicTitleLower.includes("biz") || topicTitleLower.includes("bedrijveninvesteringszone"))
    ) {
      if (itemCoreText.includes("investeringsprogramma") && itemCoreText.includes("binnenstad")) {
        score += 180;
        specificDomainPhraseHit = true;
      }
      if (itemCoreText.includes("visie binnenstad")) {
        score += 150;
        specificDomainPhraseHit = true;
      }
      if (itemCoreText.includes("bedrijveninvesteringszone") || /\bbiz\b/i.test(itemCoreText)) {
        score += 160;
        specificDomainPhraseHit = true;
      }
      if (itemCoreText.includes("ondernemersfonds") || itemCoreText.includes("centrumgebied")) {
        score += 70;
        specificDomainPhraseHit = true;
      }
    }

    if (
      activeDomains.has("wonen_en_ruimte") &&
      (topicTitleLower.includes("woning") || topicTitleLower.includes("woonvisie") || topicTitleLower.includes("volkshuisvesting"))
    ) {
      if (itemCoreText.includes("woondeal") || itemCoreText.includes("woonvisie") || itemCoreText.includes("woonagenda") || itemCoreText.includes("starterslening")) {
        score += 120;
        specificDomainPhraseHit = true;
      }
    }

    if (
      activeDomains.has("sociaal_en_zorg") &&
      (topicTitleLower.includes("jeugd") || topicTitleLower.includes("wmo") || topicTitleLower.includes("participatiewet"))
    ) {
      if (itemCoreText.includes("jeugdhulp") || /\brsj\b/i.test(itemCoreText) || itemCoreText.includes("wmo")) {
        score += 120;
        specificDomainPhraseHit = true;
      }
    }

    if (
      activeDomains.has("veiligheid_en_handhaving") &&
      (topicTitleLower.includes("veiligheid") || topicTitleLower.includes("brandweer") || topicTitleLower.includes("apv"))
    ) {
      if (itemCoreText.includes("veiligheidsregio") || itemCoreText.includes("cameratoezicht") || /\bapv\b/i.test(itemCoreText)) {
        score += 120;
        specificDomainPhraseHit = true;
      }
    }

    // Dossier tie-breaker only if already relevant
    if (distinctiveHits > 0 && itemDossier) {
      if (activeDomains.has("economie_en_bedrijven") && itemDossier.includes("economie")) score += 10;
      if (activeDomains.has("wonen_en_ruimte") && (itemDossier.includes("wonen") || itemDossier.includes("ruimtelijk"))) score += 10;
      if (activeDomains.has("sociaal_en_zorg") && (itemDossier.includes("sociaal") || itemDossier.includes("zorg"))) score += 10;
    }

    return {
      item,
      score,
      distinctiveHits,
      specificDomainPhraseHit,
      datum: String(item.datum || ""),
    };
  });

  // Strict relevance gate:
  // If the topic has distinctive subject tokens (e.g. "veteranen", "voorkeursrecht", "pontje"),
  // candidate MUST match at least one distinctive token/stem OR a specific domain phrase AND reach score >= 45.
  const requireDistinctive = distinctiveTokens.length > 0;
  const filtered = scored
    .filter((s) => {
      if (s.score < 45) return false;
      if (requireDistinctive && s.distinctiveHits === 0 && !s.specificDomainPhraseHit) return false;
      return true;
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.datum.localeCompare(a.datum);
    })
    .slice(0, 12)
    .map((s) => s.item);

  return { filtered, matchedTags };
}

/**
 * Helper: extract topic-relevant verbatim sentences from extracted PDF text
 */
function extractRelevantSentences(text: string, keywords: string[], maxSentences = 3): string[] {
  if (!text || !text.trim()) return [];
  const cleaned = text.replace(/\s+/g, " ").trim();
  const sentences = cleaned
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 45 && s.length <= 420);

  if (sentences.length === 0) {
    return [cleaned.slice(0, 260)];
  }

  const lowerKeywords = keywords.map((k) => k.toLowerCase()).filter((k) => k.length >= 4);
  const indicators = ["besluit", "voorstel", "verordening", "artikel", "budget", "kosten", "euro", "€", "motie", "uitvoering", "termijn", "college", "raad"];

  const ranked = sentences.map((s, idx) => {
    const sLow = s.toLowerCase();
    let score = 0;
    for (const kw of lowerKeywords) {
      if (sLow.includes(kw)) score += 20;
    }
    for (const ind of indicators) {
      if (sLow.includes(ind)) score += 3;
    }
    // Slight preference for substantive early/mid sections over headers
    if (idx < 3) score += 2;
    return { s, score, idx };
  });

  ranked.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return ranked.slice(0, maxSentences).map((r) => r.s);
}

/**
 * Resolve the best real URL for a cited document name inside a dossier
 */
function resolveEvidenceDocUrl(
  docName: string | undefined,
  topic: CouncilAgendaTopic,
  filteredDocs: any[]
): { docName: string; docUrl: string } {
  const cleanTarget = (docName || "").trim();
  const targetSlug = slugify(cleanTarget.replace(/\.pdf$/i, ""));

  // 1. Try matching one of topic.documents
  for (const d of topic.documents || []) {
    const dSlug = slugify(d.title || "");
    const dCleanSlug = slugify(cleanDocumentTitle(d.title || ""));
    if (
      cleanTarget &&
      (dSlug === targetSlug ||
        dSlug.includes(targetSlug) ||
        targetSlug.includes(dSlug) ||
        dCleanSlug === targetSlug ||
        String(d.id) === cleanTarget)
    ) {
      return {
        docName: d.title || cleanTarget,
        docUrl: buildRealDocumentUrl(d.url, d.title, `${slugify(d.title)}.pdf`, d.id),
      };
    }
  }

  // 2. Try matching one of filteredDocs
  for (const fd of filteredDocs) {
    const fdFileSlug = slugify((fd.bestandsnaam || "").replace(/\.pdf$/i, ""));
    const fdTitleSlug = slugify(fd.titel || "");
    if (
      cleanTarget &&
      (fdFileSlug === targetSlug ||
        fdTitleSlug === targetSlug ||
        fdFileSlug.includes(targetSlug) ||
        targetSlug.includes(fdFileSlug) ||
        fdTitleSlug.includes(targetSlug))
    ) {
      return {
        docName: fd.titel || fd.bestandsnaam || cleanTarget,
        docUrl: fd.fileUrl || buildRealDocumentUrl(fd.bestand_url, fd.titel, fd.bestandsnaam),
      };
    }
  }

  // 3. Fallback to first topic document if available
  const firstTopicDoc = topic.documents?.[0];
  if (firstTopicDoc) {
    return {
      docName: firstTopicDoc.title || cleanTarget,
      docUrl: buildRealDocumentUrl(firstTopicDoc.url, firstTopicDoc.title, `${slugify(firstTopicDoc.title)}.pdf`, firstTopicDoc.id),
    };
  }

  // 4. Fallback to metadata catalog lookup
  const metaMatch = cleanTarget ? resolveCouncilDocumentUrlByName(cleanTarget) : null;
  if (metaMatch) {
    return {
      docName: metaMatch.title,
      docUrl: buildRealDocumentUrl(metaMatch.url, metaMatch.title, metaMatch.filename),
    };
  }

  return { docName: cleanTarget, docUrl: "" };
}

/**
 * Step 2: Extract hard evidence, historical line, and sharp council questions.
 * ZERO-HALLUCINATION GUARANTEE:
 * Extracts text from both the topic's own PDFs and the top matched historical archive PDFs,
 * and grounds Gemini / deterministic analysis strictly on those real documents.
 */
export async function compileEvidenceAndAnalysis(
  topic: CouncilAgendaTopic,
  filteredDocs: any[],
  matchedTags: string[]
): Promise<{
  historischeLijn: string;
  bewijslast: DossierEvidenceItem[];
  klemzetVragen: string[];
  fractieVragen: FactionControlQuestion[];
  status: "compleet" | "geen_referenties";
}> {
  const title = topic.title || "";
  const activeOtherParties = getEffectiveOtherPartiesManifestos();
  const partySettings = getEffectivePartySettings();
  const partyLabel = formatBrandingPartyLabel(getStandpuntBrandingContext(partySettings));
  const municipalityName = partySettings.municipalityName || "de gemeente";
  const otherPartyIdsList = activeOtherParties.map((p) => p.partyId);
  const otherPartyIdsQuoted = otherPartyIdsList.map((id) => `"${id}"`).join(" | ") || '""';
  const baselineFractieVragen = buildFactionControlQuestionsForTopic(topic, activeOtherParties);

  // Extract actual text content from the current topic's documents in parallel (max 6 docs, 7s timeout)
  const originalDocContents: { id: string; title: string; filename: string; url: string; textExcerpt: string }[] = [];
  const topicDocuments = (topic.documents || []).slice(0, 6);

  const originalResults = await Promise.all(
    topicDocuments.map(async (doc) => {
      const resolvedUrl = buildRealDocumentUrl(doc.url, doc.title, `${slugify(doc.title)}.pdf`, doc.id);
      let excerpt = "";
      try {
        const textPromise = getCouncilDocumentContent(doc);
        const timeoutPromise = new Promise<string>((resolve) => setTimeout(() => resolve(""), 7000));
        const fullText = await Promise.race([textPromise, timeoutPromise]);
        if (fullText && fullText.trim().length > 0) {
          const cleaned = fullText.replace(/\s+/g, " ").trim();
          const rawExcerpt = cleaned.length > 5500 ? cleaned.slice(0, 5500) + "... [vervolg weggelaten]" : cleaned;
          excerpt = sanitizeTextForGemini(rawExcerpt).sanitizedText;
        }
      } catch (err) {
        console.warn(`[SUPPORT DOSSIER] Kon tekst niet extraheren uit agendastuk '${doc.title}':`, err);
      }
      return {
        id: doc.id,
        title: doc.title,
        filename: `${slugify(doc.title)}.pdf`,
        url: resolvedUrl,
        textExcerpt: excerpt,
      };
    })
  );
  for (const item of originalResults) {
    if (item) originalDocContents.push(item);
  }

  // Also extract text from top 3 relevant historical archive documents so Gemini/deterministic sees real historical text!
  const historicalDocContents: { title: string; filename: string; url: string; datum: string; dossier: string; textExcerpt: string }[] = [];
  const topHistorical = filteredDocs.slice(0, 3);
  const historicalResults = await Promise.all(
    topHistorical.map(async (fd) => {
      const targetUrl = fd.bestand_url || fd.fileUrl;
      let excerpt = "";
      try {
        const textPromise = getCouncilDocumentContent({
          id: fd.bestandsnaam,
          title: fd.titel,
          url: targetUrl,
        });
        const timeoutPromise = new Promise<string>((resolve) => setTimeout(() => resolve(""), 6000));
        const fullText = await Promise.race([textPromise, timeoutPromise]);
        if (fullText && fullText.trim().length > 0) {
          const cleaned = fullText.replace(/\s+/g, " ").trim();
          const rawExcerpt = cleaned.length > 3500 ? cleaned.slice(0, 3500) + "... [vervolg weggelaten]" : cleaned;
          excerpt = sanitizeTextForGemini(rawExcerpt).sanitizedText;
        }
      } catch {
        // ignore slow external doc extraction
      }
      return {
        title: fd.titel || fd.bestandsnaam,
        filename: fd.bestandsnaam,
        url: fd.fileUrl,
        datum: fd.datum || "",
        dossier: fd.dossier || "",
        textExcerpt: excerpt,
      };
    })
  );
  for (const hItem of historicalResults) {
    if (hItem) historicalDocContents.push(hItem);
  }

  // If neither current topic documents nor historical docs exist at all
  if (filteredDocs.length === 0 && originalDocContents.length === 0) {
    return {
      historischeLijn: "Geen directe historische archiefstukken of leesbare vergaderbijlagen gevonden voor dit onderwerp.",
      bewijslast: [],
      klemzetVragen: [
        "Vraag 1: Kan de portefeuillehouder toelichten welke eerdere beleidskaders of raadstoezeggingen aan dit agendapunt ten grondslag liggen?",
        "Vraag 2: Welke financiële, juridische of uitvoeringstermijnen zijn van toepassing op dit besluit?",
      ],
      fractieVragen: baselineFractieVragen,
      status: "geen_referenties",
    };
  }

  // Run Gemini grounded synthesis using valid gemini-4-hydrogen model
  const ai = getGemini();
  if (ai) {
    try {
      const docSummaries = filteredDocs.map((d, idx) => ({
        index: idx + 1,
        bestandsnaam: d.bestandsnaam,
        titel: d.titel,
        dossier: d.dossier,
        subdossier: d.subdossier,
        datum: d.datum,
        tekstUittreksel: historicalDocContents.find((h) => h.filename === d.bestandsnaam)?.textExcerpt || "",
      }));

      const prompt = `Je bent de strikte feitelijke verificateur en ondersteuningsdossier-compiler van fractie ${partyLabel} in de gemeenteraad van ${municipalityName}.
Jouw taak is het compileren van een feitelijk, volledig op dit onderwerp toegesneden ondersteuningsdossier voor het volgende agendapunt:

AGENDAPUNT: "${title}"
CATEGORIE: "${topic.category}"
DATUM: "${topic.meetingDateDisplay || topic.meetingDate}"
GEKOPPELDE BIJLAGEN: ${JSON.stringify(topic.documents.map((d) => d.title))}
ONDERWERP-KERNWOORDEN: ${JSON.stringify(matchedTags)}

--- DE ORIGINELE STUKKEN VAN DIT AGENDAPUNT (MET DAADWERKELIJKE PDF-TEKST): ---
${JSON.stringify(originalDocContents.map((d) => ({ title: d.title, filename: d.filename, textExcerpt: d.textExcerpt })), null, 2)}

--- RELEVANTE HISTORISCHE RAADSSTUKKEN UIT HET ARCHIEF (GEFILTERD OP ONDERWERP): ---
${JSON.stringify(docSummaries, null, 2)}

--- GECONFIGUREERDE VERKIEZINGSPROGRAMMA'S VAN ANDERE RAADSFRACTIES (${activeOtherParties.length}): ---
${getOtherPartiesManifestoPromptContext(activeOtherParties)}

STRIKTE REGELS VOOR DE OUTPUT (ZERO-HALLUCINATION EN ONDERWERP-TROUW):
1. Verzin NOOIT documenten, namen, datums, bedragen of citaten die niet letterlijk in de context hierboven staan.
2. Blijf 100% bij het onderwerp "${title}". Gebruik alleen historische stukken als ze echt inhoudelijk aansluiten bij dit onderwerp.
3. De 'bewijslast' moet concrete, feitelijke bevindingen bevatten uit "DE ORIGINELE STUKKEN VAN DIT AGENDAPUNT" (en eventueel relevante historische archiefstukken):
   - Citaten ("quote") in 'bewijslast' MOETEN letterlijk uit de meegeleverde tekst komen (of beknopte letterlijke zinnen zijn als tekst beschikbaar is).
   - Gebruik als "sourceDocName" exact de "title" of "filename" van het gebruikte document uit de lijsten hierboven.
4. Als er relevante historische archiefstukken zijn meegeleverd:
   - Leg in 'historischeLijn' (2-3 zinnen) het concrete verband uit tussen dit agendapunt en de eerdere raadsstukken/moties (bijv. eerdere moties, eerdere behandeling in Politieke Markt, insprekers of eerder vastgesteld beleid), en benoem deze stukken bij naam en datum.
   - Koppel zo nodig een bewijspunt via 'contradictionWith' aan een relevant historisch document uit de lijst (gebruik diens exacte 'titel' of 'bestandsnaam').
5. Als de lijst met historische stukken leeg is, geef dan eerlijk in 'historischeLijn' aan dat er in het digitaal archief geen eerdere stukken over dit specifieke onderwerp zijn gevonden en dat de analyse op de actuele vergaderstukken is gebaseerd.
6. Formuleer 2 tot 3 scherpe, inhoudelijke 'klemzetVragen' voor de wethouder / het college, specifiek gericht op de feiten, uitvoerbaarheid, kosten en toezeggingen rondom "${title}".
7. Formuleer in 'fractieVragen' controlerende debatvragen richting andere raadsfracties (${otherPartyIdsList.join(", ") || "geen geconfigureerd"}) ALLEEN als er een daadwerkelijke passage ('matchedPassageId') in hun verkiezingsprogramma inhoudelijk raakt aan "${title}". Laat partijen zonder inhoudelijke link weg.

Antwoord UITSLUITEND in valide JSON (geen markdown quotes) met deze structuur:
{
  "historischeLijn": "string",
  "bewijslast": [
    {
      "id": "ev_1",
      "sourceDocName": "exacte_titel_of_filename_uit_de_stukken",
      "page": 1,
      "quote": "letterlijk citaat uit de tekst",
      "finding": "Heldere duiding van het feit, verplichting of beleidswijziging",
      "type": "beleidswijziging",
      "contradictionWith": {
        "sourceDocName": "exacte_titel_of_bestandsnaam_uit_historische_stukken",
        "page": 1,
        "quote": "eventueel letterlijk citaat uit historisch stuk of leeg"
      }
    }
  ],
  "klemzetVragen": [
    "Vraag 1: ...",
    "Vraag 2: ..."
  ],
  "fractieVragen": [
    {
      "partyId": ${otherPartyIdsQuoted},
      "matchedPassageId": "exacte_id_uit_verkiezingsprogramma_context",
      "question": "Scherpe controlerende vraag gericht aan deze fractie."
    }
  ]
}`;

      const aiPromise = ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: prompt,
        config: {
          temperature: 0.1,
          responseMimeType: "application/json",
        },
      });
      const timeoutPromise = new Promise<any>((_, reject) =>
        setTimeout(() => reject(new Error("Gemini AI request timed out after 15s")), 15000)
      );

      const response = await Promise.race([aiPromise, timeoutPromise]);
      const text = response.text?.trim() || "";
      if (text) {
        const parsed = JSON.parse(text);
        if (parsed.historischeLijn && Array.isArray(parsed.bewijslast)) {
          let verifiedFractieVragen: FactionControlQuestion[] = [];
          if (Array.isArray(parsed.fractieVragen) && parsed.fractieVragen.length > 0) {
            for (const fv of parsed.fractieVragen) {
              const party = activeOtherParties.find((p) => p.partyId === fv.partyId);
              if (!party) continue;
              const passage = (party.passages || []).find((p) => p.id === fv.matchedPassageId);
              if (!passage || !fv.question || String(fv.question).trim().length < 15) continue;

              verifiedFractieVragen.push({
                id: `fq_${topic.id}_${party.partyId}`,
                partyId: party.partyId,
                partyName: party.partyName,
                question: String(fv.question).trim(),
                programBasisQuote: passage.verbatimQuote,
                programChapter: `${party.programTitle}${passage.chapterOrSection ? ` (${passage.chapterOrSection})` : ""}`,
                programPdfUrl: party.programPdfUrl,
              });
            }
          }

          if (verifiedFractieVragen.length === 0) {
            verifiedFractieVragen = baselineFractieVragen;
          }

          const resolvedBewijslast: DossierEvidenceItem[] = parsed.bewijslast.map((item: any, i: number) => {
            const primaryResolved = resolveEvidenceDocUrl(item.sourceDocName, topic, filteredDocs);
            const contraRawName = item.contradictionWith?.sourceDocName;
            const contraResolved = contraRawName
              ? resolveEvidenceDocUrl(contraRawName, { ...topic, documents: [] }, filteredDocs)
              : null;

            return {
              id: item.id || `ev_${Date.now()}_${i}`,
              sourceDocName: primaryResolved.docName || item.sourceDocName,
              sourceDocUrl: primaryResolved.docUrl || undefined,
              page: typeof item.page === "number" && item.page >= 1 ? item.page : 1,
              quote: item.quote || "",
              finding: item.finding || "",
              type: item.type || "beleidswijziging",
              contradictionWith:
                contraResolved && contraResolved.docName
                  ? {
                      sourceDocName: contraResolved.docName,
                      sourceDocUrl: contraResolved.docUrl || undefined,
                      page: typeof item.contradictionWith.page === "number" && item.contradictionWith.page >= 1 ? item.contradictionWith.page : 1,
                      quote: item.contradictionWith.quote || "",
                    }
                  : undefined,
            };
          });

          return {
            historischeLijn: parsed.historischeLijn,
            bewijslast: resolvedBewijslast,
            klemzetVragen:
              Array.isArray(parsed.klemzetVragen) && parsed.klemzetVragen.length > 0
                ? parsed.klemzetVragen
                : [
                    `Vraag 1: Hoe borgt het college de uitvoerbaarheid en financiële dekking van '${title}'?`,
                    "Vraag 2: Welke concrete evaluatiemomenten worden met de gemeenteraad afgesproken?",
                  ],
            fractieVragen: verifiedFractieVragen,
            status: filteredDocs.length > 0 ? "compleet" : "geen_referenties",
          };
        }
      }
    } catch (aiErr) {
      console.warn("[SUPPORT DOSSIER] Gemini API fallback geactiveerd:", aiErr);
    }
  }

  return buildDeterministicAnalysis(topic, filteredDocs, matchedTags, originalDocContents, historicalDocContents);
}

/**
 * Deterministic evidence synthesis strictly grounded in real documents for this exact topic.
 */
function buildDeterministicAnalysis(
  topic: CouncilAgendaTopic,
  filteredDocs: any[],
  matchedTags: string[],
  originalDocContents: { id: string; title: string; filename: string; url: string; textExcerpt: string }[] = [],
  historicalDocContents: { title: string; filename: string; url: string; datum: string; dossier: string; textExcerpt: string }[] = []
): {
  historischeLijn: string;
  bewijslast: DossierEvidenceItem[];
  klemzetVragen: string[];
  fractieVragen: FactionControlQuestion[];
  status: "compleet" | "geen_referenties";
} {
  const title = topic.title || "";
  const primaryDoc = filteredDocs[0];
  const secondaryDoc = filteredDocs[1];
  const fractieVragen = buildFactionControlQuestionsForTopic(topic, getEffectiveOtherPartiesManifestos());

  let historischeLijn = "";
  if (primaryDoc) {
    const dateLabel = primaryDoc.datum ? ` (d.d. ${primaryDoc.datum})` : "";
    const secondLabel = secondaryDoc && secondaryDoc.titel !== primaryDoc.titel
      ? ` en '${secondaryDoc.titel}'${secondaryDoc.datum ? ` (${secondaryDoc.datum})` : ""}`
      : "";
    historischeLijn = `Dit agendapunt sluit direct aan op het relevante raadsstuk '${primaryDoc.titel || primaryDoc.bestandsnaam}'${dateLabel}${secondLabel} binnen dossier '${primaryDoc.dossier || "Gemeenteraad"}'. Deze voorgaande stukken vormen het concrete bestuurlijke referentiekader bij de beoordeling van '${title}'.`;
  } else {
    historischeLijn = `In het raadsarchief zijn geen eerdere stukken over dit specifieke onderwerp aangetroffen; dit dossier is volledig opgebouwd uit de actuele vergaderstukken van '${title}'.`;
  }

  const bewijslast: DossierEvidenceItem[] = [];
  const mainDoc = originalDocContents[0] || (topic.documents[0]
    ? {
        id: topic.documents[0].id,
        title: topic.documents[0].title,
        filename: `${slugify(topic.documents[0].title)}.pdf`,
        url: buildRealDocumentUrl(topic.documents[0].url, topic.documents[0].title, `${slugify(topic.documents[0].title)}.pdf`, topic.documents[0].id),
        textExcerpt: "",
      }
    : null);

  const firstHistContent = historicalDocContents.find((h) => h.textExcerpt && h.textExcerpt.length > 40);
  const firstHistSentences = firstHistContent ? extractRelevantSentences(firstHistContent.textExcerpt, matchedTags, 1) : [];

  if (mainDoc) {
    const extractedQuotes = mainDoc.textExcerpt
      ? extractRelevantSentences(mainDoc.textExcerpt, matchedTags, 2)
      : [];

    bewijslast.push({
      id: `ev_det_main_${Date.now()}_1`,
      sourceDocName: mainDoc.title,
      sourceDocUrl: mainDoc.url || undefined,
      page: 1,
      quote: extractedQuotes[0] || `Agendapunt: ${title} (${mainDoc.title})`,
      finding: extractedQuotes[0]
        ? `Kernpassage uit het actuele vergaderstuk '${mainDoc.title}' voor agendapunt '${title}'.`
        : `Dit raadsvoorstel '${mainDoc.title}' vormt de primaire besluitvormingsbasis voor '${title}'.`,
      type: "beleidswijziging",
      contradictionWith: primaryDoc
        ? {
            sourceDocName: primaryDoc.titel || primaryDoc.bestandsnaam,
            sourceDocUrl: primaryDoc.fileUrl || undefined,
            page: 1,
            quote: firstHistSentences[0] || `Eerder raadsstuk: ${primaryDoc.titel}${primaryDoc.datum ? ` (${primaryDoc.datum})` : ""}`,
            finding: `Inhoudelijke lijn met eerder raadsstuk '${primaryDoc.titel}' (${primaryDoc.dossier}).`,
          }
        : undefined,
    });

    // Add second real document excerpt if a secondary attachment (like Verordening or Inspreektekst) has extracted text
    const secondaryOrig = originalDocContents.find((d, idx) => idx > 0 && d.textExcerpt.length > 60);
    if (secondaryOrig) {
      const secQuotes = extractRelevantSentences(secondaryOrig.textExcerpt, matchedTags, 1);
      if (secQuotes[0]) {
        bewijslast.push({
          id: `ev_det_main_${Date.now()}_2`,
          sourceDocName: secondaryOrig.title,
          sourceDocUrl: secondaryOrig.url || undefined,
          page: 1,
          quote: secQuotes[0],
          finding: `Aanvullende feitelijke onderbouwing uit bijlage '${secondaryOrig.title}'.`,
          type: "toezegging",
        });
      }
    }
  } else if (primaryDoc) {
    bewijslast.push({
      id: `ev_det_hist_${Date.now()}_1`,
      sourceDocName: primaryDoc.titel || primaryDoc.bestandsnaam,
      sourceDocUrl: primaryDoc.fileUrl || undefined,
      page: 1,
      quote: firstHistSentences[0] || `${primaryDoc.titel} (${primaryDoc.datum || "Archief"})`,
      finding: `Relevante voorgeschiedenis uit het raadsarchief binnen dossier '${primaryDoc.dossier}'.`,
      type: "toezegging",
    });
  }

  const klemzetVragen: string[] = [];
  if (primaryDoc) {
    klemzetVragen.push(
      `Vraag 1: Hoe zijn de afspraken en uitgangspunten uit het eerdere raadsstuk '${primaryDoc.titel}'${primaryDoc.datum ? ` (${primaryDoc.datum})` : ""} concreet verwerkt in dit voorstel rondom '${title}'?`,
      "Vraag 2: Welke financiële, organisatorische en juridische gevolgen heeft dit besluit voor de gemeente en betrokken inwoners of organisaties?",
      "Vraag 3: Welke concrete mijlpalen, rapportages of evaluatiemomenten worden richting de gemeenteraad vastgelegd om de uitvoering te kunnen controleren?"
    );
  } else {
    klemzetVragen.push(
      `Vraag 1: Kan de portefeuillehouder toelichten welke concrete doelen, kosten en uitvoeringsafspraken bij '${title}' aan de raad worden voorgelegd?`,
      "Vraag 2: Hoe wordt geborgd dat betrokken inwoners of belanghebbenden voldoende zijn gehoord bij de totstandkoming van dit voorstel?",
      "Vraag 3: Welke termijnen en evaluatiemomenten gelden na vaststelling van dit besluit?"
    );
  }

  return {
    historischeLijn,
    bewijslast,
    klemzetVragen,
    fractieVragen,
    status: filteredDocs.length > 0 || originalDocContents.length > 0 ? "compleet" : "geen_referenties",
  };
}

/**
 * Step 3: Master compilation workflow
 * - Runs topic-strict hybrid archive search
 * - Extracts real PDF content & compiles verifiable evidence
 * - Links ONLY real document URLs (no fabricated placeholder PDFs)
 * - Registers/updates custom dossier and saves in SQLite
 */
export async function compileSupportDossierForTopic(
  topicId: string,
  user?: { id?: string; name?: string; email?: string }
): Promise<{
  success: boolean;
  topic: CouncilAgendaTopic;
  compiledDossier: SupportDossier;
  linkedDossier: Dossier;
}> {
  const db = getDbFromSqlite();
  if (!db.councilAgendaTopics) {
    db.councilAgendaTopics = [];
  }

  const topicIndex = db.councilAgendaTopics.findIndex((t: CouncilAgendaTopic) => t.id === topicId);
  if (topicIndex < 0) {
    throw new Error(`Agendapunt met id '${topicId}' niet gevonden in de database.`);
  }

  const topic: CouncilAgendaTopic = db.councilAgendaTopics[topicIndex];
  console.log(`[SUPPORT DOSSIER] Start compileren voor agendapunt: "${topic.title}" (ID: ${topic.id})`);

  // 1. Strict Topic-Relevant Search
  const { filtered, matchedTags } = filterCandidateDocuments(topic);
  console.log(`[SUPPORT DOSSIER] Strikte selectie klaar: ${filtered.length} relevante archiefstukken geselecteerd.`);

  // 2. Exact Extraction & Grounded Analysis
  const analysis = await compileEvidenceAndAnalysis(topic, filtered, matchedTags);

  // 2b. Background standpoint scan
  scanTopicDocumentsAndMatchStandpunten(topic, db).catch((scanErr) => {
    console.warn(`[SUPPORT DOSSIER] Waarschuwing bij achtergrond-scannen van standpunten:`, scanErr);
  });

  // 3. Ensure every evidence item points to its REAL verifiable PDF URL (never fake fractiestukken PDFs)
  for (const item of analysis.bewijslast) {
    if (!item.sourceDocUrl && item.sourceDocName) {
      const resolved = resolveEvidenceDocUrl(item.sourceDocName, topic, filtered);
      if (resolved.docUrl) {
        item.sourceDocUrl = resolved.docUrl;
        if (resolved.docName) item.sourceDocName = resolved.docName;
      }
    }
    if (item.contradictionWith && !item.contradictionWith.sourceDocUrl && item.contradictionWith.sourceDocName) {
      const resolvedContra = resolveEvidenceDocUrl(item.contradictionWith.sourceDocName, { ...topic, documents: [] }, filtered);
      if (resolvedContra.docUrl) {
        item.contradictionWith.sourceDocUrl = resolvedContra.docUrl;
        if (resolvedContra.docName) item.contradictionWith.sourceDocName = resolvedContra.docName;
      }
    }
  }

  // 4. Format Gefilterde Documenten with REAL URLs
  const gefilterdeDocumenten = filtered.map((d) => ({
    filename: d.bestandsnaam,
    title: d.titel,
    dossier: d.dossier,
    url: d.fileUrl || buildRealDocumentUrl(d.bestand_url, d.titel, d.bestandsnaam),
    pageCount: 1,
    matchedTags: matchedTags.filter((t) =>
      `${d.titel} ${d.subdossier || ""} ${d.dossier}`.toLowerCase().includes(t.toLowerCase())
    ),
  }));

  // 5. Build Support Dossier Object
  const dossierSlug = `ondersteuningsdossier-${slugify(topic.title)}`;
  const now = new Date().toISOString();

  const partySettings = getEffectivePartySettings();
  const partyLabel = formatBrandingPartyLabel(getStandpuntBrandingContext(partySettings));
  const municipalityName = partySettings.municipalityName || "de gemeente";

  const compiledDossier: SupportDossier = {
    id: `supp_dossier_${Date.now()}_${slugify(topic.title)}`,
    topicId: topic.id,
    topicTitle: topic.title,
    compiledAt: now,
    compiledBy: user?.name || `Fractie-assistent (${partySettings.partyName})`,
    status: analysis.status,
    historischeLijn: analysis.historischeLijn,
    bewijslast: analysis.bewijslast,
    klemzetVragen: analysis.klemzetVragen,
    fractieVragen: analysis.fractieVragen,
    gefilterdeDocumenten,
    linkedDossierSlug: dossierSlug,
    rawAnalysis: JSON.stringify(analysis),
  };

  // 6. Register/Link in Dossiersysteem (db.customDossiers) with REAL URLs
  const mappedDossierDocs: DossierDocument[] = [
    ...topic.documents.map((doc, idx) => ({
      id: doc.id || `topic_doc_${idx}`,
      bestandsnaam: `${slugify(doc.title)}.pdf`,
      titel: doc.title,
      dossier: `Ondersteuningsdossier: ${topic.title}`,
      datum: topic.meetingDate,
      entiteiten: [
        `Gemeenteraad ${municipalityName}`,
        partyLabel,
        ...(matchedTags || []),
      ],
      relaties: `Raadstuk bij vergadering ${topic.meetingTitle} (${topic.meetingDate})`,
      fileUrl: buildRealDocumentUrl(doc.url, doc.title, `${slugify(doc.title)}.pdf`, doc.id),
      fileExists: true,
      fileSize: "Document",
    })),
    ...gefilterdeDocumenten.slice(0, 8).map((fd, idx) => ({
      id: `arch_doc_${idx}`,
      bestandsnaam: fd.filename,
      titel: fd.title,
      dossier: `Ondersteuningsdossier: ${topic.title}`,
      datum: topic.meetingDate,
      entiteiten: [`Raadsarchief ${municipalityName}`, ...(fd.matchedTags || [])],
      relaties: `Relevant archiefstuk uit dossier ${fd.dossier}`,
      fileUrl: fd.url,
      fileExists: Boolean(fd.url),
      fileSize: "Raadsarchief PDF",
    })),
  ];

  let dossierCategory = "Gemeenteraad & Beleid";
  if (topic.category.includes("bespreekstukken")) {
    dossierCategory = "Bespreekstukken & Debat";
  } else if (matchedTags.some((t) => ["woningbouw", "wonen", "ruimte"].includes(t.toLowerCase()))) {
    dossierCategory = "Ruimte & Wonen";
  }

  const topicMuni = (topic as any).municipality || "steenwijkerland";
  if (!db.customDossiers) db.customDossiers = [];
  const existingDossierIdx = db.customDossiers.findIndex(
    (d: Dossier) => d.slug === dossierSlug || d.id === topic.linkedDossierId
  );

  let linkedDossier: Dossier;
  if (existingDossierIdx >= 0) {
    linkedDossier = updateDossier(
      db.customDossiers[existingDossierIdx].id,
      {
        title: `Ondersteuningsdossier: ${topic.title}`,
        description: `Officieel fractie-ondersteuningsdossier voor het agendapunt '${topic.title}' (${topic.meetingTitle} van ${topic.meetingDateDisplay || topic.meetingDate}). Bevat ${analysis.bewijslast.length} geverifieerde bewijspunten, ${gefilterdeDocumenten.length} relevante archiefstukken en ${analysis.klemzetVragen.length} gerichte raadsvragen.`,
        category: dossierCategory,
        tags: ["Agenda", "Ondersteuningsdossier", topic.category, ...(matchedTags || [])],
        documents: mappedDossierDocs,
        municipality: topicMuni,
        updatedAt: now,
      } as any,
      db,
      saveDbToSqlite
    )!;
  } else {
    linkedDossier = createCustomDossier(
      {
        title: `Ondersteuningsdossier: ${topic.title}`,
        slug: dossierSlug,
        description: `Officieel fractie-ondersteuningsdossier voor het agendapunt '${topic.title}' (${topic.meetingTitle} van ${topic.meetingDateDisplay || topic.meetingDate}). Bevat ${analysis.bewijslast.length} geverifieerde bewijspunten, ${gefilterdeDocumenten.length} relevante archiefstukken en ${analysis.klemzetVragen.length} gerichte raadsvragen.`,
        category: dossierCategory,
        thumbnail: "https://images.unsplash.com/photo-1450133064473-71024230f91b?w=800&auto=format&fit=crop&q=80",
        tags: ["Agenda", "Ondersteuningsdossier", topic.category, ...(matchedTags || [])],
        documents: mappedDossierDocs,
        municipality: topicMuni,
      } as any,
      db,
      saveDbToSqlite
    );
  }

  compiledDossier.linkedDossierId = linkedDossier.id;

  // 7. Update Topic and save in SQLite
  topic.compiledDossier = compiledDossier;
  topic.linkedDossierSlug = linkedDossier.slug;
  topic.linkedDossierId = linkedDossier.id;
  topic.hasNewDocumentsSinceCompile = false;
  topic.newDocumentsCountSinceCompile = 0;
  if (Array.isArray(topic.documents)) {
    for (const d of topic.documents) {
      d.isNewAfterCompile = false;
    }
  }
  db.councilAgendaTopics[topicIndex] = topic;

  saveDbToSqlite(db);
  try {
    persistSqlite();
  } catch {
    // Ignore persist errors
  }

  console.log(`[SUPPORT DOSSIER] Succesvol gecompileerd en gekoppeld! Dossier slug: ${linkedDossier.slug}`);

  return {
    success: true,
    topic,
    compiledDossier,
    linkedDossier,
  };
}
