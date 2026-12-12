import fs from "fs";
import path from "path";
import AdmZip from "adm-zip";
import * as cheerio from "cheerio";
import type {
  CouncilAgendaTopic,
  CouncilDocument,
  DocumentMatchedStandpunt,
  MatchedStandpunt,
  OtherPartyStanceItem,
  OtherPartyStanceType,
  StandpuntStance,
  SupportDossier,
} from "../types/council.js";
import {
  buildFactionControlQuestionsForTopic,
  enrichTopicWithStandpunten,
  matchOtherPartiesForDocument,
  matchStandpuntenForDocument,
  matchStandpuntenForTopic,
  formatBrandingPartyLabel,
} from "../lib/standpuntMatcher.js";
import {
  getEffectivePartySettings,
  getStandpuntBrandingContext,
  getEffectiveOtherPartiesManifestos,
} from "./partySettingsService.js";
import { resolveCouncilDocumentUrlByName } from "./supportDossierService.js";
import {
  isAllowedOfficialUrl,
  safeFetchBuffer,
  DEFAULT_MAX_PDF_BYTES,
  DEFAULT_MAX_HTML_BYTES,
} from "./safeOutboundFetch.js";

const BASE_STEENWIJK = "https://steenwijkerland.bestuurlijkeinformatie.nl";
const SAFE_LOCAL_EXPORT_EXTENSIONS = /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|txt|csv)$/i;
const MAX_ZIP_TOTAL_BYTES = 100 * 1024 * 1024; // 100 MB hard cap per ZIP export
const MAX_SINGLE_FILE_BYTES = DEFAULT_MAX_PDF_BYTES; // 25 MB hard cap per document
const MAX_ZIP_DOCS_PER_SECTION = 40;

export function isSafeZipEntryPath(entryPath: string): boolean {
  if (!entryPath || typeof entryPath !== "string") return false;
  if (entryPath.includes("\0") || entryPath.includes("\\")) return false;
  if (path.isAbsolute(entryPath) || entryPath.startsWith("/") || /^[a-zA-Z]:/.test(entryPath)) return false;
  const segments = entryPath.split("/");
  return segments.every((seg) => seg !== ".." && seg !== ".");
}

interface ExportableSupportDoc {
  id: string;
  title: string;
  filename: string;
  url: string;
  dossier: string;
  matchedTags: string[];
  origin: "archief_steundossier" | "bewijslast" | "gekoppeld_dossier";
  fileType?: string;
}

interface ExportResult {
  zipBuffer: Buffer;
  zipFilename: string;
  agendaDocCount: number;
  supportDocCount: number;
  hasSupportDossier: boolean;
}

function sanitizeZipSegment(raw: string, fallback: string, maxLen = 90): string {
  const cleaned = String(raw || "")
    .replace(/\.\./g, "")
    .replace(/[/\\?%*:|"<>]/g, "-")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen)
    .replace(/^[.\-\s]+|[.\-\s]+$/g, "");
  return cleaned || fallback;
}

function inferExtension(titleOrName: string, fileType?: string, url?: string): string {
  const ft = String(fileType || "").toUpperCase().trim();
  if (ft === "XLS" || ft === "XLSX") return ".xlsx";
  if (ft === "DOCX") return ".docx";
  if (ft === "DOC") return ".doc";
  if (ft === "CSV") return ".csv";

  const candidate = `${titleOrName || ""} ${(url || "").split("?")[0]}`.toLowerCase();
  if (candidate.endsWith(".xlsx") || candidate.includes(".xlsx ")) return ".xlsx";
  if (candidate.endsWith(".xls")) return ".xls";
  if (candidate.endsWith(".docx")) return ".docx";
  if (candidate.endsWith(".doc")) return ".doc";
  if (candidate.endsWith(".csv")) return ".csv";
  return ".pdf";
}

function makeUniqueEntryName(
  folderPrefix: string,
  rawName: string,
  ext: string,
  usedPaths: Set<string>
): string {
  const withoutExt = sanitizeZipSegment(
    rawName.replace(/\.(pdf|docx|doc|xlsx|xls|csv)$/i, ""),
    "Document",
    85
  );
  const basePath = `${folderPrefix}${withoutExt}${ext}`;
  if (!usedPaths.has(basePath.toLowerCase())) {
    usedPaths.add(basePath.toLowerCase());
    return basePath;
  }

  let counter = 1;
  while (true) {
    const candidate = `${folderPrefix}${withoutExt} (${counter})${ext}`;
    if (!usedPaths.has(candidate.toLowerCase())) {
      usedPaths.add(candidate.toLowerCase());
      return candidate;
    }
    counter++;
  }
}

// (isAllowedOfficialUrl imported from ./safeOutboundFetch.js)

function tryReadConfinedLocalFile(relativeUploadPath: string): Buffer | null {
  const cleanRaw = relativeUploadPath.split("?")[0].split("#")[0].trim();
  if (!cleanRaw || cleanRaw.includes("\0")) return null;

  let decoded = cleanRaw;
  try {
    decoded = decodeURIComponent(cleanRaw);
  } catch {
    decoded = cleanRaw;
  }

  if (decoded.includes("\0") || decoded.includes("..") || decoded.includes("\\")) {
    return null;
  }

  const normalized = decoded.replace(/^\/+(public\/|dist\/)?/i, "");
  if (!normalized.startsWith("uploads/") || normalized.startsWith("uploads/fractiestukken/")) {
    return null;
  }

  const allowedUploadsRoots = [
    path.resolve(process.cwd(), "public", "uploads"),
    path.resolve(process.cwd(), "dist", "uploads"),
  ];

  const subPathInsideUploads = normalized.replace(/^uploads\//, "");
  if (!subPathInsideUploads || subPathInsideUploads.includes("..")) {
    return null;
  }

  for (const uploadsRoot of allowedUploadsRoots) {
    if (!fs.existsSync(uploadsRoot)) continue;
    let realUploadsRoot: string;
    try {
      realUploadsRoot = fs.realpathSync(uploadsRoot);
    } catch {
      continue;
    }

    const resolved = path.resolve(uploadsRoot, subPathInsideUploads);
    if (!resolved.startsWith(uploadsRoot + path.sep)) {
      continue;
    }
    if (!SAFE_LOCAL_EXPORT_EXTENSIONS.test(resolved)) {
      continue;
    }

    try {
      if (!fs.existsSync(resolved)) continue;
      // Resolve symlinks to prevent symlink escapes out of public/uploads
      const realTarget = fs.realpathSync(resolved);
      if (!realTarget.startsWith(realUploadsRoot + path.sep)) {
        console.warn(`[ZIP EXPORT] Symlink-ontsnapping geblokkeerd: ${resolved} -> ${realTarget}`);
        continue;
      }
      const stats = fs.statSync(realTarget);
      if (stats.isFile() && stats.size > 0 && stats.size <= MAX_SINGLE_FILE_BYTES) {
        return fs.readFileSync(realTarget);
      }
    } catch {
      // Try next root
    }
  }

  return null;
}

async function fetchOfficialRemoteBuffer(rawRemoteUrl: string): Promise<{ buffer: Buffer; resolvedUrl: string } | null> {
  let targetUrl = rawRemoteUrl.trim();
  if (targetUrl.startsWith("/") && !targetUrl.startsWith("/uploads/") && !targetUrl.startsWith("/public/")) {
    targetUrl = `${BASE_STEENWIJK}${targetUrl}`;
  }

  if (!isAllowedOfficialUrl(targetUrl)) {
    return null;
  }

  // Transform iBabs Agenda/Document URLs into direct LoadAgendaItemDocument PDF endpoints
  try {
    const parsed = new URL(targetUrl);
    const docId = parsed.searchParams.get("documentId");
    const agendaItemId = parsed.searchParams.get("agendaItemId");
    if (
      docId &&
      agendaItemId &&
      (parsed.pathname.includes("/Agenda/Document") || parsed.pathname.includes("/Document"))
    ) {
      targetUrl = `${BASE_STEENWIJK}/Document/LoadAgendaItemDocument/${docId}?agendaItemId=${agendaItemId}`;
    }
  } catch {
    // Keep targetUrl as-is
  }

  try {
    const firstResp = await safeFetchBuffer(targetUrl, {
      maxBytes: MAX_SINGLE_FILE_BYTES,
      timeoutMs: 20_000,
      maxRedirects: 3,
      headers: {
        Accept: "application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/html,*/*",
      },
    });
    if (!firstResp) return null;

    if (firstResp.contentType.includes("text/html")) {
      if (firstResp.buffer.length > DEFAULT_MAX_HTML_BYTES) return null;
      const htmlText = firstResp.buffer.toString("utf-8");
      const $ = cheerio.load(htmlText);
      const directDocUrl =
        $("[data-document-url]").first().attr("data-document-url") ||
        $("a[href*='/Document/LoadAgendaItemDocument/']").first().attr("href");

      if (!directDocUrl) return null;
      const resolvedPdfUrl = directDocUrl.startsWith("http")
        ? directDocUrl
        : `${BASE_STEENWIJK}${directDocUrl.startsWith("/") ? "" : "/"}${directDocUrl}`;

      if (!isAllowedOfficialUrl(resolvedPdfUrl)) {
        return null;
      }

      const pdfResp = await safeFetchBuffer(resolvedPdfUrl, {
        maxBytes: MAX_SINGLE_FILE_BYTES,
        timeoutMs: 20_000,
        maxRedirects: 3,
        headers: { Accept: "application/pdf,*/*" },
      });
      if (!pdfResp) return null;
      const isPdfMagic = pdfResp.buffer.length >= 5 && pdfResp.buffer.subarray(0, 5).toString("ascii") === "%PDF-";
      if (!isPdfMagic && pdfResp.contentType.includes("text/html")) {
        return null;
      }
      return pdfResp.buffer.length > 0 ? { buffer: pdfResp.buffer, resolvedUrl: pdfResp.finalUrl } : null;
    }

    return firstResp.buffer.length > 0 ? { buffer: firstResp.buffer, resolvedUrl: firstResp.finalUrl } : null;
  } catch (err: any) {
    console.warn(`[ZIP EXPORT] Kon extern document niet downloaden van ${targetUrl}:`, err?.message || err);
    return null;
  }
}

/**
 * Resolves a document buffer from local uploads, /api/council/document-proxy URLs,
 * official municipal portals, or catalog metadata fallback.
 */
async function resolveDocumentBuffer(params: {
  url?: string;
  title?: string;
  filename?: string;
  documentId?: string;
}): Promise<{ buffer: Buffer | null; resolvedUrl: string }> {
  let rawUrl = String(params.url || "").trim();
  if (rawUrl === "undefined" || rawUrl === "null") rawUrl = "";

  let queryDocId = params.documentId ? String(params.documentId).trim() : "";
  let queryFilename = params.filename ? String(params.filename).trim() : "";
  let queryTitle = params.title ? String(params.title).trim() : "";

  // 1. Unwrap internal /api/council/document-proxy?... URLs
  if (rawUrl.startsWith("/api/council/document-proxy")) {
    try {
      const parsed = new URL(rawUrl, "http://local.internal");
      rawUrl = (parsed.searchParams.get("url") || "").trim();
      if (!queryDocId) queryDocId = (parsed.searchParams.get("documentId") || "").trim();
      if (!queryFilename) queryFilename = (parsed.searchParams.get("filename") || "").trim();
      if (!queryTitle) queryTitle = (parsed.searchParams.get("title") || "").trim();
    } catch {
      rawUrl = "";
    }
  }

  // 2. Try local confined file by filename inside uploads/documents/
  if (queryFilename) {
    const base = path.basename(queryFilename);
    const localByName = tryReadConfinedLocalFile(`/uploads/documents/${base}`);
    if (localByName) {
      return { buffer: localByName, resolvedUrl: `/uploads/documents/${encodeURIComponent(base)}` };
    }
  }

  // 3. Try local confined file directly from rawUrl if it points to /uploads/
  if (rawUrl.startsWith("/uploads/") || rawUrl.startsWith("/public/uploads/")) {
    const localBuf = tryReadConfinedLocalFile(rawUrl);
    if (localBuf) {
      return { buffer: localBuf, resolvedUrl: rawUrl };
    }
    // If local upload wasn't on disk (e.g. legacy /uploads/fractiestukken/ or uncached archive),
    // try resolving the real remote URL from the metadata catalog
    const fallbackMeta = resolveCouncilDocumentUrlByName(path.basename(rawUrl) || queryFilename || queryTitle);
    if (fallbackMeta?.url) {
      rawUrl = fallbackMeta.url;
    }
  }

  // 4. If still empty, attempt catalog resolution by filename/title or direct ID endpoint
  if (!rawUrl && (queryFilename || queryTitle)) {
    const fallbackMeta = resolveCouncilDocumentUrlByName(queryFilename || queryTitle);
    if (fallbackMeta?.url) {
      rawUrl = fallbackMeta.url;
    }
  }
  if (!rawUrl && queryDocId && queryDocId !== "undefined" && queryDocId !== "null") {
    if (/^\d+$/.test(queryDocId)) {
      rawUrl = `https://api.notubiz.nl/document/${queryDocId}/1`;
    } else if (/^[0-9a-f-]{8,}$/i.test(queryDocId)) {
      rawUrl = `${BASE_STEENWIJK}/Document/LoadAgendaItemDocument/${queryDocId}`;
    }
  }

  // 5. Fetch from approved official external portal
  if (rawUrl && (rawUrl.startsWith("http://") || rawUrl.startsWith("https://") || rawUrl.startsWith("/"))) {
    const remote = await fetchOfficialRemoteBuffer(rawUrl);
    if (remote) {
      return { buffer: remote.buffer, resolvedUrl: remote.resolvedUrl };
    }
  }

  return { buffer: null, resolvedUrl: rawUrl || params.url || "" };
}

function normalizeDocKey(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/\.(pdf|docx|doc|xlsx|xls|csv)$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function collectSupportDossierDocuments(
  topic: CouncilAgendaTopic,
  db: any
): ExportableSupportDoc[] {
  const dossier: SupportDossier | null | undefined = topic.compiledDossier;
  const collected: ExportableSupportDoc[] = [];
  const seenKeys = new Set<string>();

  // Mark agenda docs so linkedDossier doesn't duplicate the exact same agenda PDFs inside Steundossier/
  const agendaKeys = new Set<string>();
  for (const d of topic.documents || []) {
    const tk = normalizeDocKey(d.title || "");
    if (tk) agendaKeys.add(tk);
    if (d.url) agendaKeys.add(d.url.trim().toLowerCase());
  }

  const pushUnique = (item: ExportableSupportDoc, skipIfInAgenda = false) => {
    const titleKey = normalizeDocKey(item.title || item.filename);
    const fileKey = normalizeDocKey(item.filename || item.title);
    const urlKey = (item.url || "").trim().toLowerCase();

    if (skipIfInAgenda && ((titleKey && agendaKeys.has(titleKey)) || (urlKey && agendaKeys.has(urlKey)))) {
      return;
    }
    if ((titleKey && seenKeys.has(titleKey)) || (fileKey && seenKeys.has(fileKey))) {
      return;
    }
    if (titleKey) seenKeys.add(titleKey);
    if (fileKey) seenKeys.add(fileKey);
    collected.push(item);
  };

  // 1. All filtered archive documents from compiledDossier
  if (dossier && Array.isArray(dossier.gefilterdeDocumenten)) {
    for (let i = 0; i < dossier.gefilterdeDocumenten.length; i++) {
      const fd = dossier.gefilterdeDocumenten[i];
      pushUnique(
        {
          id: `supp_arch_${i + 1}`,
          title: fd.title || fd.filename || `Archiefstuk_${i + 1}`,
          filename: fd.filename || `${sanitizeZipSegment(fd.title || `Archiefstuk_${i + 1}`, "Archiefstuk")}.pdf`,
          url: fd.url || "",
          dossier: fd.dossier || "Raadsarchief",
          matchedTags: Array.isArray(fd.matchedTags) ? fd.matchedTags : [],
          origin: "archief_steundossier",
          fileType: "PDF",
        },
        false
      );
    }
  }

  // 2. Any additional source documents referenced in bewijslast (or contradictionWith)
  if (dossier && Array.isArray(dossier.bewijslast)) {
    for (let i = 0; i < dossier.bewijslast.length; i++) {
      const ev = dossier.bewijslast[i];
      if (ev.sourceDocName) {
        pushUnique(
          {
            id: `supp_ev_${i + 1}`,
            title: ev.sourceDocName,
            filename: ev.sourceDocName.endsWith(".pdf") ? ev.sourceDocName : `${ev.sourceDocName}.pdf`,
            url: ev.sourceDocUrl || "",
            dossier: "Bewijslast steundossier",
            matchedTags: [ev.type || "bewijslast"],
            origin: "bewijslast",
            fileType: "PDF",
          },
          true
        );
      }
      if (ev.contradictionWith?.sourceDocName) {
        pushUnique(
          {
            id: `supp_contra_${i + 1}`,
            title: ev.contradictionWith.sourceDocName,
            filename: ev.contradictionWith.sourceDocName.endsWith(".pdf")
              ? ev.contradictionWith.sourceDocName
              : `${ev.contradictionWith.sourceDocName}.pdf`,
            url: ev.contradictionWith.sourceDocUrl || "",
            dossier: "Tegenstrijdigheid steundossier",
            matchedTags: ["contradictie"],
            origin: "bewijslast",
            fileType: "PDF",
          },
          true
        );
      }
    }
  }

  // 3. Any additional documents attached to the linked custom dossier in db.customDossiers
  const linkedSlug = topic.linkedDossierSlug || dossier?.linkedDossierSlug;
  const linkedId = topic.linkedDossierId || dossier?.linkedDossierId;
  if ((linkedSlug || linkedId) && Array.isArray(db?.customDossiers)) {
    const linked = db.customDossiers.find(
      (d: any) => (linkedId && d.id === linkedId) || (linkedSlug && d.slug === linkedSlug)
    );
    if (linked && Array.isArray(linked.documents)) {
      for (let i = 0; i < linked.documents.length; i++) {
        const ld = linked.documents[i];
        pushUnique(
          {
            id: ld.id || `supp_linked_${i + 1}`,
            title: ld.titel || ld.title || ld.bestandsnaam || `Dossierstuk_${i + 1}`,
            filename: ld.bestandsnaam || ld.filename || `${ld.titel || `Dossierstuk_${i + 1}`}.pdf`,
            url: ld.fileUrl || ld.url || "",
            dossier: ld.dossier || linked.title || "Gekoppeld steundossier",
            matchedTags: Array.isArray(ld.entiteiten) ? ld.entiteiten.slice(0, 4) : [],
            origin: "gekoppeld_dossier",
            fileType: "PDF",
          },
          true
        );
      }
    }
  }

  return collected;
}

function formatOslStanceLabel(stance: StandpuntStance | string): string {
  if (stance === "positief") return "VOOR (positief)";
  if (stance === "negatief") return "TEGEN (negatief / kritisch)";
  if (stance === "genuanceerd") return "GENUANCEERD (voorwaardelijk)";
  if (stance === "gemengd") return "GEMENGD (zowel voor als tegen)";
  return "NEUTRAAL";
}

function formatOtherPartyStanceShort(stance: OtherPartyStanceType): string {
  if (stance === "positief") return "VOOR";
  if (stance === "negatief") return "TEGEN";
  if (stance === "genuanceerd") return "GENUANCEERD";
  return "GEEN STANDPUNT";
}

function computeStandpuntenForSupportDoc(
  supportDoc: ExportableSupportDoc,
  topic: CouncilAgendaTopic
): DocumentMatchedStandpunt[] {
  const pseudoDoc: CouncilDocument = {
    id: supportDoc.id,
    title: `${supportDoc.title} ${supportDoc.dossier} ${(supportDoc.matchedTags || []).join(" ")}`.trim(),
    url: supportDoc.url,
    fileType: supportDoc.fileType || "PDF",
  };

  // 1. Match against topic-level matched standpoints first
  const fromTopic = matchStandpuntenForDocument(
    { ...pseudoDoc, title: supportDoc.title },
    topic.matchedStandpunten || []
  );

  // 2. Also run rule-based standpoints matching specifically on this support document's title/dossier/tags
  const standaloneTopic: CouncilAgendaTopic = {
    ...topic,
    id: supportDoc.id,
    title: supportDoc.title,
    description: `${supportDoc.dossier} ${(supportDoc.matchedTags || []).join(" ")}`,
    documents: [{ id: supportDoc.id, title: supportDoc.title, url: supportDoc.url }],
    matchedStandpunten: undefined,
  };
  const branding = getStandpuntBrandingContext();
  const standalone = matchStandpuntenForTopic(standaloneTopic, branding).matched;

  const combined: DocumentMatchedStandpunt[] = [...fromTopic];
  for (const st of standalone) {
    if (!combined.some((c) => c.hoofdstukNr === st.hoofdstukNr && c.standpuntNr === st.standpuntNr)) {
      combined.push({
        hoofdstukNr: st.hoofdstukNr,
        standpuntNr: st.standpuntNr,
        standpuntTitel: st.standpuntTitel,
        stance: st.stance,
        matchedReason: st.explanation,
      });
    }
  }
  return combined;
}

function formatGroupedDocStandpuntenLines(
  standpunten: DocumentMatchedStandpunt[],
  partyShortLabel = "Fractie"
): string[] {
  const voor = standpunten.filter((s) => s.stance === "positief");
  const tegen = standpunten.filter((s) => s.stance === "negatief");
  const genuanceerd = standpunten.filter((s) => s.stance === "genuanceerd");

  const lines: string[] = [
    `   ${partyShortLabel} Standpunten telling: VOOR: ${voor.length} | TEGEN: ${tegen.length} | GENUANCEERD: ${genuanceerd.length} (Totaal: ${standpunten.length})`,
  ];

  if (standpunten.length === 0) {
    lines.push(`   -> Geen specifieke ${partyShortLabel}-partijstandpunten aan dit losse document gekoppeld.`);
    return lines;
  }

  const pushGroup = (label: string, items: DocumentMatchedStandpunt[]) => {
    if (items.length === 0) return;
    lines.push(`   [${label}] (${items.length}):`);
    for (const item of items) {
      lines.push(`     - H${item.hoofdstukNr}.${item.standpuntNr} ${item.standpuntTitel}`);
      const reason = item.matchedReason || (item as any).explanation;
      if (reason) {
        lines.push(`       Toelichting: ${reason}`);
      }
      if (item.citedPassage) {
        lines.push(`       Citaat uit stuk: "${item.citedPassage}"`);
      }
    }
  };

  pushGroup("VOOR / POSITIEF", voor);
  pushGroup("TEGEN / NEGATIEF", tegen);
  pushGroup("GENUANCEERD", genuanceerd);

  return lines;
}

function formatOtherPartiesLines(parties: OtherPartyStanceItem[], indent = "   "): string[] {
  if (!parties || parties.length === 0) {
    return [
      `${indent}Overige raadsfracties: Nog niet geconfigureerd in Partij-instellingen.`,
    ];
  }
  const voor = parties.filter((p) => p.stance === "positief");
  const tegen = parties.filter((p) => p.stance === "negatief");
  const genuanceerd = parties.filter((p) => p.stance === "genuanceerd");
  const geen = parties.filter((p) => p.stance === "geen_standpunt");

  const lines: string[] = [
    `${indent}Overige ${parties.length} raadsfracties (verkiezingsprogramma's): VOOR: ${voor.length} | TEGEN: ${tegen.length} | GENUANCEERD: ${genuanceerd.length} | GEEN STANDPUNT: ${geen.length}`,
  ];

  const withStance = [...voor, ...tegen, ...genuanceerd];
  for (const p of withStance) {
    lines.push(`${indent}  - ${p.partyName}: [${formatOtherPartyStanceShort(p.stance)}] ${p.explanation}`);
    if (p.verbatimQuote) {
      lines.push(`${indent}    Programmacitaat (${p.chapterOrSection || "verkiezingsprogramma"}): "${p.verbatimQuote}"`);
    }
  }
  if (geen.length > 0) {
    lines.push(
      `${indent}  - Geen specifiek programmapunt: ${geen.map((p) => p.partyName).join(", ")}`
    );
  }
  return lines;
}

function buildStandpuntenOverviewReport(
  topic: CouncilAgendaTopic,
  agendaEntries: { doc: CouncilDocument; zipPath: string; downloaded: boolean }[],
  supportEntries: {
    doc: ExportableSupportDoc;
    zipPath: string;
    downloaded: boolean;
    standpunten: DocumentMatchedStandpunt[];
  }[]
): string {
  const partySettings = getEffectivePartySettings();
  const branding = getStandpuntBrandingContext();
  const activeOtherParties = getEffectiveOtherPartiesManifestos();
  const partyLabel = formatBrandingPartyLabel(branding);
  const partyShort = partySettings.partyShortName || partySettings.partyName || "Fractie";

  const topicStandpunten: MatchedStandpunt[] = topic.matchedStandpunten || [];
  const topicVoor = topicStandpunten.filter((s) => s.stance === "positief");
  const topicTegen = topicStandpunten.filter((s) => s.stance === "negatief");
  const topicGenuanceerd = topicStandpunten.filter((s) => s.stance === "genuanceerd");

  const lines: string[] = [];
  lines.push("=========================================================================");
  lines.push(`${partyLabel.toUpperCase()} — STANDPUNTENOVERZICHT PER DOCUMENT`);
  lines.push("=========================================================================");
  lines.push(`Agendapunt:     ${topic.title}`);
  lines.push(`Vergadering:    ${topic.meetingTitle} (${topic.meetingDateDisplay || topic.meetingDate})`);
  lines.push(`Categorie:      ${topic.category || "Algemeen"}`);
  lines.push(`Agendapunt ID:  ${topic.id}`);
  lines.push(`Gegenereerd op: ${new Date().toLocaleString("nl-NL")}`);
  lines.push("");

  // DEEL 1: Totaaloverzicht agendapunt
  lines.push("-------------------------------------------------------------------------");
  lines.push(`DEEL 1: TOTAALOVERZICHT AGENDAPUNT (${partyShort.toUpperCase()} PARTIJPROGRAMMA & FRACTIES)`);
  lines.push("-------------------------------------------------------------------------");
  lines.push(
    `Primaire stellingname: ${formatOslStanceLabel(topic.standpuntSummary?.primaryStance || "neutraal")}`
  );
  lines.push(
    `Samenvatting:          ${topic.standpuntSummary?.summaryText || "Geen samenvatting beschikbaar."}`
  );
  lines.push(
    `Telling ${partyShort}:`.padEnd(23) + `VOOR: ${topicVoor.length} | TEGEN: ${topicTegen.length} | GENUANCEERD: ${topicGenuanceerd.length} | Totaal: ${topicStandpunten.length}`
  );
  lines.push("");

  const pushTopicGroup = (label: string, items: MatchedStandpunt[]) => {
    lines.push(`[${label}] (${items.length}):`);
    if (items.length === 0) {
      lines.push("  (geen)");
      lines.push("");
      return;
    }
    for (const sp of items) {
      const originLabel = sp.manuallyAdjusted
        ? `Handmatig aangepast door ${sp.adjustedBy || "raadslid"}`
        : sp.adjustedBy
        ? sp.adjustedBy
        : "Automatische regelmatching";
      lines.push(`  * H${sp.hoofdstukNr}.${sp.standpuntNr} ${sp.standpuntTitel} (Score: ${sp.relevanceScore}/100 | Bron: ${originLabel})`);
      if (sp.standpuntText) {
        lines.push(`    Programmatekst: ${sp.standpuntText}`);
      }
      if (sp.explanation) {
        lines.push(`    Beoordeling:    ${sp.explanation}`);
      }
      if (sp.citedPassage) {
        lines.push(`    Geciteerd feit: "${sp.citedPassage}"`);
      }
      if (sp.sourceDocumentTitles && sp.sourceDocumentTitles.length > 0) {
        lines.push(`    Brondocumenten: ${sp.sourceDocumentTitles.join(" ; ")}`);
      }
      if (sp.matchedKeywords && sp.matchedKeywords.length > 0) {
        lines.push(`    Trefwoorden:    ${sp.matchedKeywords.join(", ")}`);
      }
      lines.push("");
    }
  };

  pushTopicGroup("VOOR / POSITIEF", topicVoor);
  pushTopicGroup("TEGEN / NEGATIEF", topicTegen);
  pushTopicGroup("GENUANCEERD", topicGenuanceerd);

  if (Array.isArray(topic.otherPartiesStances) && topic.otherPartiesStances.length > 0) {
    lines.push(`VERWACHTE POSITIES OVERIGE ${topic.otherPartiesStances.length} RAADSFRACTIES (AGENDAPUNTBREED):`);
    lines.push(...formatOtherPartiesLines(topic.otherPartiesStances, "  "));
    lines.push("");
  }

  // DEEL 2: Per agendastuk
  lines.push("-------------------------------------------------------------------------");
  lines.push(`DEEL 2: OVERZICHT PER AGENDASTUK (${agendaEntries.length} documenten)`);
  lines.push("-------------------------------------------------------------------------");
  if (agendaEntries.length === 0) {
    lines.push("Geen losse agendastukken bij dit agendapunt.");
    lines.push("");
  } else {
    agendaEntries.forEach(({ doc, zipPath, downloaded }, idx) => {
      const docStandpunten: DocumentMatchedStandpunt[] =
        Array.isArray(doc.matchedStandpunten) && doc.matchedStandpunten.length > 0
          ? doc.matchedStandpunten
          : matchStandpuntenForDocument(doc, topicStandpunten);
      const docOtherParties: OtherPartyStanceItem[] =
        Array.isArray(doc.otherPartiesStances) && doc.otherPartiesStances.length === activeOtherParties.length
          ? doc.otherPartiesStances
          : matchOtherPartiesForDocument(doc, topic, activeOtherParties);

      lines.push(`${idx + 1}. ${doc.title}`);
      lines.push(`   Bestand in ZIP: ${zipPath}${downloaded ? "" : " (downloadlink-fallback)"}`);
      lines.push(...formatGroupedDocStandpuntenLines(docStandpunten, partyShort));
      lines.push(...formatOtherPartiesLines(docOtherParties, "   "));
      lines.push("");
    });
  }

  // DEEL 3: Per steundossier-document
  lines.push("-------------------------------------------------------------------------");
  lines.push(`DEEL 3: OVERZICHT PER STEUNDOSSIER-DOCUMENT (${supportEntries.length} documenten)`);
  lines.push("-------------------------------------------------------------------------");
  if (!topic.compiledDossier && supportEntries.length === 0) {
    lines.push("Voor dit agendapunt is nog geen steundossier gecompileerd.");
    lines.push("");
  } else if (supportEntries.length === 0) {
    lines.push("Het steundossier is gecompileerd, maar bevat geen aanvullende archiefbestanden naast de agendastukken.");
    lines.push("");
  } else {
    const bewijslast = topic.compiledDossier?.bewijslast || [];
    supportEntries.forEach(({ doc, zipPath, downloaded, standpunten }, idx) => {
      lines.push(`${idx + 1}. ${doc.title}`);
      lines.push(`   Bestand in ZIP: ${zipPath}${downloaded ? "" : " (downloadlink-fallback)"}`);
      lines.push(`   Archiefdossier: ${doc.dossier}${doc.matchedTags.length > 0 ? ` | Tags: ${doc.matchedTags.join(", ")}` : ""}`);
      lines.push(...formatGroupedDocStandpuntenLines(standpunten, partyShort));

      // Include any evidence findings citing this support document
      const normTitle = normalizeDocKey(doc.title);
      const normFile = normalizeDocKey(doc.filename);
      const matchingEv = bewijslast.filter((ev) => {
        const evKey = normalizeDocKey(ev.sourceDocName || "");
        const contraKey = normalizeDocKey(ev.contradictionWith?.sourceDocName || "");
        return (
          (evKey && (evKey === normTitle || evKey === normFile || evKey.includes(normTitle) || normTitle.includes(evKey))) ||
          (contraKey && (contraKey === normTitle || contraKey === normFile))
        );
      });
      if (matchingEv.length > 0) {
        lines.push(`   Bewijslast uit dit steundossier-stuk (${matchingEv.length}):`);
        for (const ev of matchingEv) {
          lines.push(`     - [${ev.type.toUpperCase()} | p.${ev.page}] ${ev.finding}`);
          if (ev.quote) lines.push(`       Citaat: "${ev.quote}"`);
        }
      }
      lines.push("");
    });
  }

  // DEEL 4: Snelle toetsmatrix (compact overzicht per document)
  lines.push("-------------------------------------------------------------------------");
  lines.push("DEEL 4: SNELOVERZICHT / TOETSMATRIX PER DOCUMENT (VOOR / TEGEN / GENUANCEERD)");
  lines.push("-------------------------------------------------------------------------");
  const formatCompactCodes = (items: DocumentMatchedStandpunt[], target: StandpuntStance) => {
    const filtered = items.filter((s) => s.stance === target);
    if (filtered.length === 0) return "-";
    return filtered.map((s) => `H${s.hoofdstukNr}.${s.standpuntNr} (${s.standpuntTitel})`).join(", ");
  };

  for (const { doc, zipPath } of agendaEntries) {
    const sp =
      Array.isArray(doc.matchedStandpunten) && doc.matchedStandpunten.length > 0
        ? doc.matchedStandpunten
        : matchStandpuntenForDocument(doc, topicStandpunten);
    lines.push(`[AGENDASTUK] ${doc.title} (${zipPath})`);
    lines.push(`  VOOR:        ${formatCompactCodes(sp, "positief")}`);
    lines.push(`  TEGEN:       ${formatCompactCodes(sp, "negatief")}`);
    lines.push(`  GENUANCEERD: ${formatCompactCodes(sp, "genuanceerd")}`);
    lines.push("");
  }

  for (const { doc, zipPath, standpunten } of supportEntries) {
    lines.push(`[STEUNDOSSIER] ${doc.title} (${zipPath})`);
    lines.push(`  VOOR:        ${formatCompactCodes(standpunten, "positief")}`);
    lines.push(`  TEGEN:       ${formatCompactCodes(standpunten, "negatief")}`);
    lines.push(`  GENUANCEERD: ${formatCompactCodes(standpunten, "genuanceerd")}`);
    lines.push("");
  }

  return lines.join("\n");
}

function buildSupportDossierSummaryText(
  topic: CouncilAgendaTopic,
  supportEntries: { doc: ExportableSupportDoc; zipPath: string; downloaded: boolean }[]
): string {
  const dossier = topic.compiledDossier;
  if (!dossier) return "";

  const partySettings = getEffectivePartySettings();
  const partyLabel = formatBrandingPartyLabel(getStandpuntBrandingContext(partySettings));
  const fractieVragen =
    Array.isArray(dossier.fractieVragen) && dossier.fractieVragen.length > 0
      ? dossier.fractieVragen
      : buildFactionControlQuestionsForTopic(topic, getEffectiveOtherPartiesManifestos());

  const lines: string[] = [];
  lines.push("=========================================================================");
  lines.push(`${partyLabel.toUpperCase()} — STEUNDOSSIER ANALYSE & BEWIJSLAST`);
  lines.push("=========================================================================");
  lines.push(`Agendapunt:       ${topic.title}`);
  lines.push(`Gecompileerd op:  ${dossier.compiledAt ? new Date(dossier.compiledAt).toLocaleString("nl-NL") : "Onbekend"}`);
  lines.push(`Samengesteld door:${dossier.compiledBy || "Fractie-assistent"}`);
  lines.push(`Status:           ${dossier.status}`);
  if (dossier.linkedDossierSlug) {
    lines.push(`Gekoppeld dossier:${dossier.linkedDossierSlug}`);
  }
  lines.push("");

  lines.push("--- A. HISTORISCHE LIJN & CONTEXT ---");
  lines.push(dossier.historischeLijn || "(Geen historische lijn opgenomen)");
  lines.push("");

  lines.push(`--- B. BEWIJSLAST & VERIFICATIEPUNTEN (${(dossier.bewijslast || []).length}) ---`);
  if (!dossier.bewijslast || dossier.bewijslast.length === 0) {
    lines.push("(Geen losse bewijslastpunten geregistreerd)");
  } else {
    dossier.bewijslast.forEach((ev, i) => {
      lines.push(`${i + 1}. [${ev.type.toUpperCase()}] ${ev.sourceDocName} (pagina ${ev.page})`);
      lines.push(`   Bevinding: ${ev.finding}`);
      if (ev.quote) lines.push(`   Citaat:    "${ev.quote}"`);
      if (ev.contradictionWith) {
        lines.push(
          `   Tegenstrijdig met: ${ev.contradictionWith.sourceDocName} (pagina ${ev.contradictionWith.page}) -> "${ev.contradictionWith.quote}"`
        );
      }
      lines.push("");
    });
  }

  lines.push(`--- C. KLEMZEZVRAGEN / RAADSVRAGEN (${(dossier.klemzetVragen || []).length}) ---`);
  (dossier.klemzetVragen || []).forEach((q, i) => {
    lines.push(`${i + 1}. ${q}`);
  });
  lines.push("");

  lines.push(`--- D. CONTROLERENDE VRAGEN AAN ANDERE FRACTIES (${fractieVragen.length}) ---`);
  if (fractieVragen.length === 0) {
    lines.push("(Geen concrete verkiezingsprogrammapassages bij andere fracties voor dit onderwerp)");
  } else {
    fractieVragen.forEach((fq, i) => {
      lines.push(`${i + 1}. Aan ${fq.partyName} (${fq.programChapter || "Verkiezingsprogramma 2026-2030"}):`);
      lines.push(`   Vraag:  ${fq.question}`);
      lines.push(`   Citaat: "${fq.programBasisQuote}"`);
      lines.push("");
    });
  }

  lines.push(`--- E. MEEGELEVERDE BESTANDEN STEUNDOSSIER (${supportEntries.length}) ---`);
  if (supportEntries.length === 0) {
    lines.push("(Geen aanvullende steundossier-bestanden gevonden)");
  } else {
    supportEntries.forEach(({ doc, zipPath, downloaded }, i) => {
      lines.push(
        `${i + 1}. ${doc.title} -> ${zipPath} [${doc.dossier}]${downloaded ? "" : " (alleen downloadlink beschikbaar)"}`
      );
    });
  }

  return lines.join("\n");
}

export async function buildCouncilTopicExportZip(
  rawTopic: CouncilAgendaTopic,
  db: any
): Promise<ExportResult> {
  const partySettings = getEffectivePartySettings();
  const partyBranding = getStandpuntBrandingContext(partySettings);
  const partyLabel = formatBrandingPartyLabel(partyBranding);
  const partyShort = partySettings.partyShortName || partySettings.partyName;
  const topic = enrichTopicWithStandpunten(rawTopic, {
    branding: partyBranding,
    otherPartiesManifestos: getEffectiveOtherPartiesManifestos(),
  });
  const agendaDocs = (Array.isArray(topic.documents) ? topic.documents : []).slice(0, MAX_ZIP_DOCS_PER_SECTION);
  const supportDocs = collectSupportDossierDocuments(topic, db).slice(0, MAX_ZIP_DOCS_PER_SECTION);

  const safeTopicTitle = sanitizeZipSegment(topic.title || "Agendapunt", "Agendapunt", 60).replace(/\s+/g, "_");
  const meetingDate = sanitizeZipSegment(topic.meetingDate || "datum", "datum", 20);
  const zipFilename = `Raadsstukken_${meetingDate}_${safeTopicTitle}.zip`;

  const zip = new AdmZip();
  const usedPaths = new Set<string>();
  let cumulativeZipBytes = 0;

  const tryAddZipBuffer = (entryPath: string, buffer: Buffer): boolean => {
    if (!isSafeZipEntryPath(entryPath)) return false;
    if (buffer.length > MAX_SINGLE_FILE_BYTES) return false;
    if (cumulativeZipBytes + buffer.length > MAX_ZIP_TOTAL_BYTES) return false;
    zip.addFile(entryPath, buffer);
    cumulativeZipBytes += buffer.length;
    return true;
  };

  // 1. Add all agenda documents into Agendastukken/
  const agendaEntries = await Promise.all(
    agendaDocs.map(async (doc: CouncilDocument, index: number) => {
      const ext = inferExtension(doc.title || `Document_${index + 1}`, doc.fileType, doc.url);
      const entryPath = makeUniqueEntryName(
        "Agendastukken/",
        doc.title || `Document_${index + 1}`,
        ext,
        usedPaths
      );

      const { buffer, resolvedUrl } = await resolveDocumentBuffer({
        url: doc.url,
        title: doc.title,
        documentId: doc.id,
      });

      if (buffer && tryAddZipBuffer(entryPath, buffer)) {
        return { doc, zipPath: entryPath, downloaded: true };
      }

      const fallbackPath = `${entryPath.replace(/\.[^/.]+$/, "")}_downloadlink.txt`;
      const fallbackInfo = [
        `Document: ${doc.title}`,
        `Agendapunt: ${topic.title}`,
        `Vergadering: ${topic.meetingTitle} (${topic.meetingDateDisplay || topic.meetingDate})`,
        `Originele downloadlink: ${resolvedUrl || doc.url || "Niet beschikbaar"}`,
        ``,
        buffer
          ? `Dit document overschreed de maximale exportlimiet (${Math.round(MAX_ZIP_TOTAL_BYTES / 1024 / 1024)} MB per ZIP). Open het bestand rechtstreeks via bovenstaande link.`
          : `Kon het bronbestand niet rechtstreeks downloaden tijdens de export. U kunt het document openen via bovenstaande link.`,
      ].join("\n");
      zip.addFile(fallbackPath, Buffer.from(fallbackInfo, "utf-8"));
      return { doc, zipPath: fallbackPath, downloaded: false };
    })
  );

  // 2. Add all support dossier files into Steundossier/
  const supportEntries = await Promise.all(
    supportDocs.map(async (sDoc: ExportableSupportDoc, index: number) => {
      const ext = inferExtension(sDoc.filename || sDoc.title || `Steundossier_${index + 1}`, sDoc.fileType, sDoc.url);
      const entryPath = makeUniqueEntryName(
        "Steundossier/",
        sDoc.title || sDoc.filename || `Steundossier_${index + 1}`,
        ext,
        usedPaths
      );

      const { buffer, resolvedUrl } = await resolveDocumentBuffer({
        url: sDoc.url,
        title: sDoc.title,
        filename: sDoc.filename,
        documentId: sDoc.id,
      });

      const standpunten = computeStandpuntenForSupportDoc(sDoc, topic);

      if (buffer && tryAddZipBuffer(entryPath, buffer)) {
        return { doc: sDoc, zipPath: entryPath, downloaded: true, standpunten };
      }

      const fallbackPath = `${entryPath.replace(/\.[^/.]+$/, "")}_downloadlink.txt`;
      const fallbackInfo = [
        `Steundossier-document: ${sDoc.title}`,
        `Bestandsnaam: ${sDoc.filename}`,
        `Archiefdossier: ${sDoc.dossier}`,
        `Agendapunt: ${topic.title}`,
        `Originele downloadlink: ${resolvedUrl || sDoc.url || "Niet beschikbaar"}`,
        ``,
        buffer
          ? `Dit archiefbestand overschreed de maximale exportlimiet (${Math.round(MAX_ZIP_TOTAL_BYTES / 1024 / 1024)} MB per ZIP). Open het bestand via bovenstaande link.`
          : `Kon het archiefbestand niet rechtstreeks downloaden tijdens de export. U kunt het document openen via bovenstaande link.`,
      ].join("\n");
      zip.addFile(fallbackPath, Buffer.from(fallbackInfo, "utf-8"));
      return { doc: sDoc, zipPath: fallbackPath, downloaded: false, standpunten };
    })
  );

  // 3. Add Standpunten overview per document (VOOR / TEGEN / GENUANCEERD)
  const standpuntenOverviewText = buildStandpuntenOverviewReport(topic, agendaEntries, supportEntries);
  zip.addFile("01_Standpunten_Overzicht_Per_Document.txt", Buffer.from(standpuntenOverviewText, "utf-8"));

  // 4. Add Support Dossier analysis summary if a support dossier is compiled
  if (topic.compiledDossier) {
    const supportSummaryText = buildSupportDossierSummaryText(topic, supportEntries);
    zip.addFile("02_Steundossier_Samenvatting.txt", Buffer.from(supportSummaryText, "utf-8"));
  }

  // 5. Add Master Index / Inhoudsopgave
  const posCount = (topic.matchedStandpunten || []).filter((s) => s.stance === "positief").length;
  const negCount = (topic.matchedStandpunten || []).filter((s) => s.stance === "negatief").length;
  const genCount = (topic.matchedStandpunten || []).filter((s) => s.stance === "genuanceerd").length;

  const summaryContent = [
    `=============================================================`,
    `${partyLabel.toUpperCase()} - RAADSSTUKKEN DOSSIER EXPORT`,
    `=============================================================`,
    ``,
    `Agendapunt:   ${topic.title}`,
    `Vergadering:  ${topic.meetingTitle}`,
    `Datum:        ${topic.meetingDateDisplay || topic.meetingDate}`,
    `Categorie:    ${topic.category || "Algemeen"}`,
    `Fractielid:   ${topic.assignedName || "Nog niet toegewezen"}`,
    `Bronpagina:   ${topic.sourceUrl || "Niet beschikbaar"}`,
    ``,
    `STANDPUNTEN SAMENVATTING (${partyShort.toUpperCase()}):`,
    `  Stellingname: ${formatOslStanceLabel(topic.standpuntSummary?.primaryStance || "neutraal")}`,
    `  Verdeling:    VOOR: ${posCount} | TEGEN: ${negCount} | GENUANCEERD: ${genCount}`,
    `  Zie bestand:  01_Standpunten_Overzicht_Per_Document.txt`,
    ``,
    `AGENDASTUKKEN (${agendaEntries.length}):`,
    ...(agendaEntries.length > 0
      ? agendaEntries.map(
          (e, idx) =>
            `  ${idx + 1}. ${e.doc.title} -> ${e.zipPath}${e.downloaded ? "" : " (downloadlink-fallback)"}`
        )
      : ["  (Geen agendastukken)"]),
    ``,
    `STEUNDOSSIER (${topic.compiledDossier ? "GECOMPILEERD" : "NOG NIET GECOMPILEERD"} — ${supportEntries.length} bestanden):`,
    ...(topic.compiledDossier ? ["  Analyse & bewijslast: 02_Steundossier_Samenvatting.txt"] : []),
    ...(supportEntries.length > 0
      ? supportEntries.map(
          (e, idx) =>
            `  ${idx + 1}. ${e.doc.title} [${e.doc.dossier}] -> ${e.zipPath}${e.downloaded ? "" : " (downloadlink-fallback)"}`
        )
      : ["  (Geen aanvullende steundossier-bestanden)"]),
    ``,
    topic.bijdragePolitiekeMarkt ? `\n--- BIJDRAGE POLITIEKE MARKT ---\n${topic.bijdragePolitiekeMarkt}\n` : ``,
    topic.bijdrageRaadsvergadering ? `\n--- BIJDRAGE RAADSVERGADERING ---\n${topic.bijdrageRaadsvergadering}\n` : ``,
    `Gegenereerd op: ${new Date().toLocaleString("nl-NL")}`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  zip.addFile(`00_Inhoudsopgave_${safeTopicTitle}.txt`, Buffer.from(summaryContent, "utf-8"));

  return {
    zipBuffer: zip.toBuffer(),
    zipFilename,
    agendaDocCount: agendaEntries.length,
    supportDocCount: supportEntries.length,
    hasSupportDossier: Boolean(topic.compiledDossier),
  };
}
