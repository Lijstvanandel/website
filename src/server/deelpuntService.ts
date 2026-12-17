import fs from "fs";
import path from "path";
import crypto from "crypto";
import { pathToFileURL } from "url";
import * as cheerio from "cheerio";
import mammoth from "mammoth";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { getKvValue, setKvValue } from "./sqliteDatabase.js";
import {
  callPartnerApi,
  callPartnerBinaryApi,
  getConfiguredPartners,
  getOwnSiteIdentity,
  type PartnerSiteConfig,
} from "./partnerFederation.js";
import {
  isPathStrictlyInsideDir,
  validateUploadedFileBuffer,
  validateUploadedFileOnDisk,
} from "./uploadValidation.js";

export type DeelpuntCategory = "motie" | "amendement" | "onderzoek" | "document";
export type DeelpuntFileType = "docx" | "pdf";

export interface DeelpuntVersion {
  versionNumber: number;
  createdAt: string;
  authorName: string;
  authorId: string;
  originSiteId: string;
  originSiteName: string;
  changeSummary: string;
  fileType: DeelpuntFileType;
  filename: string;
  fileRelPath: string;
  fileSize: number;
  contentHtml: string;
  plainText: string;
}

export interface DeelpuntComment {
  id: string;
  authorName: string;
  authorId: string;
  originSiteId: string;
  originSiteName: string;
  text: string;
  sectionQuote?: string;
  versionNumber: number;
  createdAt: string;
}

export interface DeelpuntDocument {
  docUid: string;
  title: string;
  description: string;
  category: DeelpuntCategory;
  fileType: DeelpuntFileType;
  originalFilename: string;
  uploadedByName: string;
  uploadedById: string;
  originSiteId: string;
  originSiteName: string;
  originSiteUrl: string;
  createdAt: string;
  updatedAt: string;
  lastEditedByName: string;
  lastEditedBySite: string;
  currentVersion: number;
  revision: number;
  contentHtml: string;
  plainText: string;
  currentFileRelPath: string;
  currentFileSize: number;
  shareWithPartners: boolean;
  versions: DeelpuntVersion[];
  comments: DeelpuntComment[];
}

export interface DeelpuntAuthor {
  id: string;
  name: string;
  siteId?: string;
  siteName?: string;
  siteUrl?: string;
}

export interface DeelpuntSyncEvent {
  type: "doc:updated" | "doc:version" | "doc:comment" | "doc:comment_deleted" | "doc:deleted";
  docUid: string;
  payload?: any;
}

const DEELPUNT_KV_KEY = "deelpunt_documents_v1";
const DEELPUNT_STORAGE_DIR = path.resolve(path.join(process.cwd(), "data", "private-uploads", "deelpunt"));
const MAX_INLINE_SYNC_FILE_BYTES = 10 * 1024 * 1024; // 10 MB base64 inline push; larger files pulled via binary endpoint
const MAX_HTML_CHARS = 500_000;
const ALLOWED_CATEGORIES: Set<DeelpuntCategory> = new Set(["motie", "amendement", "onderzoek", "document"]);

const ALLOWED_HTML_TAGS = new Set([
  "p",
  "br",
  "h1",
  "h2",
  "h3",
  "h4",
  "ul",
  "ol",
  "li",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "blockquote",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "hr",
  "span",
  "div",
  "a",
]);

let realtimeNotifier: ((event: DeelpuntSyncEvent) => void) | null = null;
let partnerSyncStatusCache: {
  lastSyncedAt: string | null;
  partners: Array<{ siteId: string; siteName: string; ok: boolean; syncedCount: number; error?: string }>;
} = {
  lastSyncedAt: null,
  partners: [],
};

export function registerDeelpuntRealtimeNotifier(fn: (event: DeelpuntSyncEvent) => void): void {
  realtimeNotifier = fn;
}

function notifyRealtime(event: DeelpuntSyncEvent): void {
  if (realtimeNotifier) {
    try {
      realtimeNotifier(event);
    } catch {
      // Never break REST/federation flow if WS broadcast fails
    }
  }
}

export function ensureDeelpuntStorageDir(): string {
  if (!fs.existsSync(DEELPUNT_STORAGE_DIR)) {
    fs.mkdirSync(DEELPUNT_STORAGE_DIR, { recursive: true });
  }
  return DEELPUNT_STORAGE_DIR;
}

export function resolveDeelpuntFilePath(fileRelPath: string): string | null {
  if (!fileRelPath || typeof fileRelPath !== "string" || fileRelPath.includes("\0") || fileRelPath.includes("..")) {
    return null;
  }
  const cleanName = path.basename(fileRelPath.trim());
  if (!cleanName || cleanName === "." || cleanName === "..") return null;
  ensureDeelpuntStorageDir();
  const candidate = path.resolve(DEELPUNT_STORAGE_DIR, cleanName);
  if (!isPathStrictlyInsideDir(candidate, DEELPUNT_STORAGE_DIR)) {
    return null;
  }
  return candidate;
}

function normalizeCategory(raw: unknown): DeelpuntCategory {
  const val = String(raw || "document").toLowerCase().trim() as DeelpuntCategory;
  return ALLOWED_CATEGORIES.has(val) ? val : "document";
}

function sanitizeFilenameBase(name: string): string {
  const base = path
    .basename(String(name || "document"))
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_{2,}/g, "_")
    .slice(0, 120);
  return base || "document";
}

function escapeHtmlText(text: string): string {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Strict server-side HTML allowlist sanitizer using cheerio.
 * Strips scripts, iframes, styles, event handlers, and javascript:/data: URLs.
 */
export function sanitizeDeelpuntHtml(rawHtml: string): string {
  const clipped = String(rawHtml || "").slice(0, MAX_HTML_CHARS);
  if (!clipped.trim()) return "<p></p>";

  const $ = cheerio.load(`<div id="__deelpunt_root">${clipped}</div>`, null, false);
  const root = $("#__deelpunt_root");

  // Remove dangerous elements and their entire subtrees first
  root.find("script, style, iframe, object, embed, form, input, button, textarea, select, svg, math, meta, link, base").remove();

  // Walk all descendants bottom-up so unwrapping disallowed tags preserves readable text
  const elements = root.find("*").toArray().reverse();
  for (const el of elements) {
    const tag = (el.tagName || "").toLowerCase();
    const $el = $(el);

    if (!ALLOWED_HTML_TAGS.has(tag)) {
      $el.replaceWith($el.contents());
      continue;
    }

    // Strip all attributes except safe href on <a>
    const attribs = (el as any).attribs || {};
    for (const attrName of Object.keys(attribs)) {
      const lower = attrName.toLowerCase();
      if (tag === "a" && lower === "href") {
        const href = String(attribs[attrName] || "").trim();
        const safeHref = /^(https?:|mailto:)/i.test(href);
        if (!safeHref) {
          $el.removeAttr(attrName);
        } else {
          $el.attr("rel", "noopener noreferrer");
          $el.attr("target", "_blank");
        }
      } else if ((tag === "td" || tag === "th") && (lower === "colspan" || lower === "rowspan")) {
        const n = parseInt(String(attribs[attrName] || "1"), 10);
        if (Number.isFinite(n) && n >= 1 && n <= 12) {
          $el.attr(lower, String(n));
        } else {
          $el.removeAttr(attrName);
        }
      } else {
        $el.removeAttr(attrName);
      }
    }
  }

  const out = root.html()?.trim() || "<p></p>";
  return out;
}

export function extractPlainTextFromHtml(safeHtml: string): string {
  const $ = cheerio.load(`<div id="__txt">${safeHtml || ""}</div>`, null, false);
  $("#__txt").find("br").replaceWith("\n");
  $("#__txt").find("p, h1, h2, h3, h4, li, tr, blockquote").each((_i, el) => {
    $(el).append("\n");
  });
  return $("#__txt")
    .text()
    .replace(/\r/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function plainTextToSafeHtml(text: string): string {
  const clean = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return "<p></p>";
  const paragraphs = clean
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtmlText(block).replace(/\n/g, "<br />")}</p>`);
  return paragraphs.length > 0 ? paragraphs.join("\n") : "<p></p>";
}

export async function extractDocxToSafeHtml(filePath: string): Promise<{ contentHtml: string; plainText: string }> {
  try {
    const result = await mammoth.convertToHtml({ path: filePath });
    const contentHtml = sanitizeDeelpuntHtml(result.value || "<p></p>");
    const plainText = extractPlainTextFromHtml(contentHtml);
    return { contentHtml, plainText };
  } catch (err) {
    console.warn("[DEELPUNT] Kon .docx niet volledig parseren via mammoth:", (err as any)?.message);
    return {
      contentHtml: "<p>Dit Word-document kon niet automatisch als rijke tekst worden ingelezen. U kunt het originele bestand downloaden of hieronder direct een nieuwe werktekst opstellen.</p>",
      plainText: "",
    };
  }
}

export async function extractPdfToSafeHtml(filePath: string): Promise<{ contentHtml: string; plainText: string }> {
  try {
    const buf = fs.readFileSync(filePath);
    const pdfParseModule = await import("pdf-parse");
    const PDFParseClass = (pdfParseModule as any).PDFParse || (pdfParseModule as any).default?.PDFParse;
    const pdfDefault = (pdfParseModule as any).default || pdfParseModule;

    let extractedText = "";
    if (PDFParseClass && typeof PDFParseClass === "function") {
      try {
        const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        const stdDir = path.join(process.cwd(), "node_modules", "pdfjs-dist", "standard_fonts");
        const cmapDir = path.join(process.cwd(), "node_modules", "pdfjs-dist", "cmaps");
        const standardFontDataUrl = fs.existsSync(stdDir) ? pathToFileURL(stdDir).href.replace(/\/?$/, "/") : undefined;
        const cMapUrl = fs.existsSync(cmapDir) ? pathToFileURL(cmapDir).href.replace(/\/?$/, "/") : undefined;
        const parser = new PDFParseClass({
          data: u8,
          ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
          ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {}),
        });
        if (typeof parser.getText === "function") {
          const res = await parser.getText();
          if (res?.text) extractedText = String(res.text);
          else if (typeof res === "string") extractedText = res;
        } else if (typeof parser.parse === "function") {
          const res = await parser.parse();
          if (res?.text) extractedText = String(res.text);
        }
        if (typeof parser.destroy === "function") {
          try {
            await parser.destroy();
          } catch {
            // ignore
          }
        }
      } catch {
        // fallback below
      }
    }

    if (!extractedText && typeof pdfDefault === "function") {
      try {
        const res = await pdfDefault(buf);
        if (res?.text) extractedText = String(res.text);
      } catch {
        // ignore
      }
    }

    const trimmed = extractedText.replace(/\f/g, "\n\n").trim();
    if (!trimmed) {
      return {
        contentHtml: "<p>Dit PDF-document bevat geen selecteerbare tekstlaag (mogelijk een scan). Bekijk de originele PDF in de viewer of voeg hieronder samen een werktekst / samenvatting toe.</p>",
        plainText: "",
      };
    }

    const contentHtml = sanitizeDeelpuntHtml(plainTextToSafeHtml(trimmed));
    return { contentHtml, plainText: trimmed };
  } catch (err) {
    console.warn("[DEELPUNT] Kon PDF-tekst niet extraheren:", (err as any)?.message);
    return {
      contentHtml: "<p>PDF geüpload. Gebruik de PDF-viewer om het origineel te bekijken of bewerk hier de gedeelde werkversie.</p>",
      plainText: "",
    };
  }
}

/**
 * Converts sanitized HTML into a genuine, valid .docx binary Buffer using the `docx` library.
 */
export async function generateDocxBufferFromHtml(
  title: string,
  safeHtml: string,
  meta?: { authorName?: string; originSiteName?: string; versionNumber?: number }
): Promise<Buffer> {
  const cleanHtml = sanitizeDeelpuntHtml(safeHtml);
  const $ = cheerio.load(`<div id="__docx_root">${cleanHtml}</div>`, null, false);
  const paragraphs: Paragraph[] = [];

  const subtitleParts: string[] = [];
  if (meta?.originSiteName) subtitleParts.push(meta.originSiteName);
  if (meta?.authorName) subtitleParts.push(`Bijgewerkt door ${meta.authorName}`);
  if (meta?.versionNumber) subtitleParts.push(`Versie v${meta.versionNumber}`);
  subtitleParts.push(new Date().toLocaleDateString("nl-NL"));

  paragraphs.push(
    new Paragraph({
      text: title || "Document",
      heading: HeadingLevel.TITLE,
      spacing: { after: 120 },
    })
  );
  if (subtitleParts.length > 0) {
    paragraphs.push(
      new Paragraph({
        children: [
          new TextRun({
            text: subtitleParts.join(" · "),
            italics: true,
            size: 18,
            color: "64748B",
          }),
        ],
        spacing: { after: 280 },
      })
    );
  }

  const buildRuns = (
    node: any,
    style: { bold?: boolean; italics?: boolean; underline?: boolean; strike?: boolean } = {}
  ): TextRun[] => {
    const runs: TextRun[] = [];
    const contents = $(node).contents().toArray();
    for (const child of contents) {
      if (child.type === "text") {
        const text = (child as any).data || "";
        if (text) {
          runs.push(
            new TextRun({
              text,
              bold: style.bold,
              italics: style.italics,
              underline: style.underline ? {} : undefined,
              strike: style.strike,
            })
          );
        }
      } else if (child.type === "tag") {
        const tag = (child.tagName || "").toLowerCase();
        if (tag === "br") {
          runs.push(new TextRun({ break: 1 }));
        } else {
          const nextStyle = {
            bold: style.bold || tag === "strong" || tag === "b",
            italics: style.italics || tag === "em" || tag === "i",
            underline: style.underline || tag === "u",
            strike: style.strike || tag === "s",
          };
          runs.push(...buildRuns(child, nextStyle));
        }
      }
    }
    return runs;
  };

  const processBlockChildren = (container: any) => {
    const children = $(container).children().toArray();
    if (children.length === 0) {
      const text = $(container).text().trim();
      if (text) {
        paragraphs.push(new Paragraph({ text, spacing: { after: 140 } }));
      }
      return;
    }

    for (const el of children) {
      const tag = (el.tagName || "").toLowerCase();
      if (tag === "h1") {
        paragraphs.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: buildRuns(el, { bold: true }),
            spacing: { before: 240, after: 120 },
          })
        );
      } else if (tag === "h2") {
        paragraphs.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: buildRuns(el, { bold: true }),
            spacing: { before: 200, after: 100 },
          })
        );
      } else if (tag === "h3" || tag === "h4") {
        paragraphs.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_3,
            children: buildRuns(el, { bold: true }),
            spacing: { before: 160, after: 80 },
          })
        );
      } else if (tag === "ul") {
        $(el)
          .children("li")
          .each((_i, li) => {
            const runs = buildRuns(li);
            paragraphs.push(
              new Paragraph({
                children: runs.length > 0 ? runs : [new TextRun($(li).text().trim())],
                bullet: { level: 0 },
                spacing: { after: 80 },
              })
            );
          });
      } else if (tag === "ol") {
        $(el)
          .children("li")
          .each((idx, li) => {
            const runs = buildRuns(li);
            paragraphs.push(
              new Paragraph({
                children: [new TextRun({ text: `${idx + 1}. `, bold: true }), ...(runs.length > 0 ? runs : [new TextRun($(li).text().trim())])],
                spacing: { after: 80 },
              })
            );
          });
      } else if (tag === "blockquote") {
        const runs = buildRuns(el, { italics: true });
        paragraphs.push(
          new Paragraph({
            children: runs.length > 0 ? runs : [new TextRun({ text: $(el).text().trim(), italics: true })],
            indent: { left: 480 },
            spacing: { before: 100, after: 140 },
          })
        );
      } else if (tag === "div") {
        processBlockChildren(el);
      } else {
        const runs = buildRuns(el);
        if (runs.length > 0) {
          paragraphs.push(new Paragraph({ children: runs, spacing: { after: 140 } }));
        } else {
          const t = $(el).text().trim();
          if (t) paragraphs.push(new Paragraph({ text: t, spacing: { after: 140 } }));
        }
      }
    }
  };

  processBlockChildren($("#__docx_root"));

  const doc = new Document({
    creator: meta?.authorName || "Deelpunt",
    title: title || "Document",
    sections: [{ properties: {}, children: paragraphs }],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}

function toWinAnsiSafe(input: string): string {
  const normalized = String(input || "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u2022/g, "*")
    .replace(/\u00A0/g, " ");
  let out = "";
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    const ok =
      code === 9 ||
      code === 10 ||
      code === 13 ||
      (code >= 32 && code <= 126) ||
      (code >= 160 && code <= 255);
    out += ok ? normalized[i] : "?";
  }
  return out;
}

/**
 * Exports sanitized HTML/text to a clean, multi-page A4 PDF using `pdf-lib`.
 */
export async function generatePdfBufferFromHtml(
  title: string,
  safeHtml: string,
  meta?: { authorName?: string; originSiteName?: string; versionNumber?: number }
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4
  const pageHeight = 841.89;
  const marginX = 54;
  const marginTop = 60;
  const marginBottom = 56;
  const maxWidth = pageWidth - marginX * 2;

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight - marginTop;

  const ensureSpace = (needed: number) => {
    if (cursorY - needed < marginBottom) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      cursorY = pageHeight - marginTop;
    }
  };

  const drawWrapped = (text: string, font: any, size: number, colorRgb: [number, number, number], lineHeight: number) => {
    const safe = toWinAnsiSafe(text);
    const words = safe.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      cursorY -= lineHeight * 0.5;
      return;
    }
    let line = "";
    for (const word of words) {
      const testLine = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(testLine, size) > maxWidth && line) {
        ensureSpace(lineHeight);
        page.drawText(line, { x: marginX, y: cursorY, size, font, color: rgb(...colorRgb) });
        cursorY -= lineHeight;
        line = word;
      } else {
        line = testLine;
      }
    }
    if (line) {
      ensureSpace(lineHeight);
      page.drawText(line, { x: marginX, y: cursorY, size, font, color: rgb(...colorRgb) });
      cursorY -= lineHeight;
    }
  };

  // Header
  drawWrapped(title || "Deelpunt document", fontBold, 17, [0.06, 0.09, 0.16], 23);
  const metaParts: string[] = [];
  if (meta?.originSiteName) metaParts.push(meta.originSiteName);
  if (meta?.authorName) metaParts.push(`Auteur: ${meta.authorName}`);
  if (meta?.versionNumber) metaParts.push(`Versie v${meta.versionNumber}`);
  metaParts.push(new Date().toLocaleDateString("nl-NL"));
  drawWrapped(metaParts.join("  |  "), fontRegular, 9.5, [0.39, 0.45, 0.55], 15);
  cursorY -= 8;
  page.drawLine({
    start: { x: marginX, y: cursorY },
    end: { x: pageWidth - marginX, y: cursorY },
    thickness: 0.75,
    color: rgb(0.85, 0.88, 0.92),
  });
  cursorY -= 18;

  // Body
  const plain = extractPlainTextFromHtml(sanitizeDeelpuntHtml(safeHtml));
  const blocks = plain.split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    for (const l of lines) {
      drawWrapped(l, fontRegular, 10.5, [0.12, 0.16, 0.23], 15.5);
    }
    cursorY -= 8;
  }

  // Page numbers
  const pages = pdfDoc.getPages();
  pages.forEach((p, idx) => {
    const label = `Pagina ${idx + 1} van ${pages.length}`;
    p.drawText(label, {
      x: pageWidth - marginX - fontRegular.widthOfTextAtSize(label, 8.5),
      y: 28,
      size: 8.5,
      font: fontRegular,
      color: rgb(0.5, 0.55, 0.62),
    });
  });

  return Buffer.from(await pdfDoc.save());
}

// ============================================================================
// PERSISTENCE (SQLite KV `deelpunt_documents_v1`)
// ============================================================================

function loadDeelpuntStore(): DeelpuntDocument[] {
  try {
    const raw = getKvValue<DeelpuntDocument[]>(DEELPUNT_KV_KEY);
    if (Array.isArray(raw)) return raw;
  } catch {
    // ignore
  }
  return [];
}

function saveDeelpuntStore(docs: DeelpuntDocument[]): void {
  setKvValue(DEELPUNT_KV_KEY, docs);
}

export function listDeelpuntDocuments(): DeelpuntDocument[] {
  return loadDeelpuntStore().sort(
    (a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime()
  );
}

export function getDeelpuntDocument(docUid: string): DeelpuntDocument | null {
  const target = String(docUid || "").trim();
  if (!target) return null;
  return loadDeelpuntStore().find((d) => d.docUid === target) || null;
}

function writePrivateBinary(docUid: string, versionNumber: number, ext: ".docx" | ".pdf", buffer: Buffer): string {
  ensureDeelpuntStorageDir();
  const safeId = docUid.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  const fileRelPath = `${safeId}_v${versionNumber}_${crypto.randomBytes(4).toString("hex")}${ext}`;
  const fullPath = resolveDeelpuntFilePath(fileRelPath);
  if (!fullPath) {
    throw new Error("Ongeldig bestandsopslagpad");
  }
  fs.writeFileSync(fullPath, buffer);
  return fileRelPath;
}

// ============================================================================
// CRUD, COLLABORATIVE EDITS, VERSIONING & COMMENTS
// ============================================================================

export async function createDeelpuntDocumentFromUpload(params: {
  tempFilePath: string;
  originalFilename: string;
  title?: string;
  description?: string;
  category?: DeelpuntCategory;
  shareWithPartners?: boolean;
  author: DeelpuntAuthor;
}): Promise<DeelpuntDocument> {
  const ext = path.extname(params.originalFilename || "").toLowerCase();
  if (ext !== ".docx" && ext !== ".pdf") {
    try {
      if (fs.existsSync(params.tempFilePath)) fs.unlinkSync(params.tempFilePath);
    } catch {
      // ignore
    }
    throw new Error("Alleen .docx- en .pdf-bestanden zijn toegestaan in het Deelpunt.");
  }

  const check = validateUploadedFileOnDisk(params.tempFilePath, params.originalFilename, "document", true);
  if (!check.valid) {
    throw new Error(check.reason || "Bestand voldoet niet aan de beveiligingscontrole.");
  }

  const fileType: DeelpuntFileType = ext === ".pdf" ? "pdf" : "docx";
  const own = getOwnSiteIdentity();
  const docUid = `${own.siteId}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const fileBuffer = fs.readFileSync(params.tempFilePath);
  const storedRelPath = writePrivateBinary(docUid, 1, ext as ".docx" | ".pdf", fileBuffer);
  const storedFullPath = resolveDeelpuntFilePath(storedRelPath)!;

  // Clean up temporary multer path if different
  if (path.resolve(params.tempFilePath) !== path.resolve(storedFullPath)) {
    try {
      if (fs.existsSync(params.tempFilePath)) fs.unlinkSync(params.tempFilePath);
    } catch {
      // ignore
    }
  }

  const extracted =
    fileType === "docx"
      ? await extractDocxToSafeHtml(storedFullPath)
      : await extractPdfToSafeHtml(storedFullPath);

  const nowIso = new Date().toISOString();
  const defaultTitle = path
    .basename(params.originalFilename, ext)
    .replace(/[_-]+/g, " ")
    .trim();
  const title = String(params.title || defaultTitle || "Nieuw document").trim().slice(0, 200);
  const description = String(params.description || "").trim().slice(0, 1000);
  const cleanOriginal = sanitizeFilenameBase(params.originalFilename);

  const v1: DeelpuntVersion = {
    versionNumber: 1,
    createdAt: nowIso,
    authorName: params.author.name,
    authorId: params.author.id,
    originSiteId: params.author.siteId || own.siteId,
    originSiteName: params.author.siteName || own.siteName,
    changeSummary: "Eerste upload",
    fileType,
    filename: cleanOriginal,
    fileRelPath: storedRelPath,
    fileSize: fileBuffer.length,
    contentHtml: extracted.contentHtml,
    plainText: extracted.plainText,
  };

  const doc: DeelpuntDocument = {
    docUid,
    title,
    description,
    category: normalizeCategory(params.category),
    fileType,
    originalFilename: cleanOriginal,
    uploadedByName: params.author.name,
    uploadedById: params.author.id,
    originSiteId: params.author.siteId || own.siteId,
    originSiteName: params.author.siteName || own.siteName,
    originSiteUrl: params.author.siteUrl || own.baseUrl,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastEditedByName: params.author.name,
    lastEditedBySite: params.author.siteName || own.siteName,
    currentVersion: 1,
    revision: 1,
    contentHtml: extracted.contentHtml,
    plainText: extracted.plainText,
    currentFileRelPath: storedRelPath,
    currentFileSize: fileBuffer.length,
    shareWithPartners: params.shareWithPartners !== false,
    versions: [v1],
    comments: [],
  };

  const store = loadDeelpuntStore();
  store.unshift(doc);
  saveDeelpuntStore(store);

  notifyRealtime({ type: "doc:updated", docUid: doc.docUid, payload: { doc } });
  if (doc.shareWithPartners) {
    void pushDeelpuntChangeToPartners("upsert", doc, { includeCurrentBinary: true });
  }
  return doc;
}

export async function createBlankDeelpuntDocx(params: {
  title: string;
  description?: string;
  category?: DeelpuntCategory;
  initialHtml?: string;
  shareWithPartners?: boolean;
  author: DeelpuntAuthor;
}): Promise<DeelpuntDocument> {
  const own = getOwnSiteIdentity();
  const title = String(params.title || "").trim().slice(0, 200);
  if (!title) throw new Error("Titel is verplicht.");

  const docUid = `${own.siteId}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const defaultTemplateHtml =
    params.initialHtml && params.initialHtml.trim()
      ? sanitizeDeelpuntHtml(params.initialHtml)
      : sanitizeDeelpuntHtml(
          `<h1>${escapeHtmlText(title)}</h1><p>Begin hier gezamenlijk met het opstellen van dit document.</p>`
        );
  const plainText = extractPlainTextFromHtml(defaultTemplateHtml);
  const docxBuffer = await generateDocxBufferFromHtml(title, defaultTemplateHtml, {
    authorName: params.author.name,
    originSiteName: params.author.siteName || own.siteName,
    versionNumber: 1,
  });

  const cleanFileName = `${sanitizeFilenameBase(title).replace(/\.docx$/i, "")}.docx`;
  const storedRelPath = writePrivateBinary(docUid, 1, ".docx", docxBuffer);
  const nowIso = new Date().toISOString();

  const v1: DeelpuntVersion = {
    versionNumber: 1,
    createdAt: nowIso,
    authorName: params.author.name,
    authorId: params.author.id,
    originSiteId: params.author.siteId || own.siteId,
    originSiteName: params.author.siteName || own.siteName,
    changeSummary: "Document aangemaakt in Deelpunt",
    fileType: "docx",
    filename: cleanFileName,
    fileRelPath: storedRelPath,
    fileSize: docxBuffer.length,
    contentHtml: defaultTemplateHtml,
    plainText,
  };

  const doc: DeelpuntDocument = {
    docUid,
    title,
    description: String(params.description || "").trim().slice(0, 1000),
    category: normalizeCategory(params.category),
    fileType: "docx",
    originalFilename: cleanFileName,
    uploadedByName: params.author.name,
    uploadedById: params.author.id,
    originSiteId: params.author.siteId || own.siteId,
    originSiteName: params.author.siteName || own.siteName,
    originSiteUrl: params.author.siteUrl || own.baseUrl,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastEditedByName: params.author.name,
    lastEditedBySite: params.author.siteName || own.siteName,
    currentVersion: 1,
    revision: 1,
    contentHtml: defaultTemplateHtml,
    plainText,
    currentFileRelPath: storedRelPath,
    currentFileSize: docxBuffer.length,
    shareWithPartners: params.shareWithPartners !== false,
    versions: [v1],
    comments: [],
  };

  const store = loadDeelpuntStore();
  store.unshift(doc);
  saveDeelpuntStore(store);

  notifyRealtime({ type: "doc:updated", docUid: doc.docUid, payload: { doc } });
  if (doc.shareWithPartners) {
    void pushDeelpuntChangeToPartners("upsert", doc, { includeCurrentBinary: true });
  }
  return doc;
}

export function applyLiveDeelpuntContentPatch(
  docUid: string,
  rawHtml: string,
  author: DeelpuntAuthor
): DeelpuntDocument | null {
  const store = loadDeelpuntStore();
  const idx = store.findIndex((d) => d.docUid === docUid);
  if (idx < 0) return null;

  const own = getOwnSiteIdentity();
  const safeHtml = sanitizeDeelpuntHtml(rawHtml);
  const plainText = extractPlainTextFromHtml(safeHtml);
  const nowIso = new Date().toISOString();

  const updated: DeelpuntDocument = {
    ...store[idx],
    contentHtml: safeHtml,
    plainText,
    updatedAt: nowIso,
    lastEditedByName: author.name,
    lastEditedBySite: author.siteName || own.siteName,
    revision: (Number(store[idx].revision) || 1) + 1,
  };
  store[idx] = updated;
  saveDeelpuntStore(store);
  return updated;
}

export async function commitDeelpuntVersion(params: {
  docUid: string;
  contentHtml: string;
  changeSummary?: string;
  title?: string;
  description?: string;
  category?: DeelpuntCategory;
  shareWithPartners?: boolean;
  author: DeelpuntAuthor;
}): Promise<DeelpuntDocument | null> {
  const store = loadDeelpuntStore();
  const idx = store.findIndex((d) => d.docUid === params.docUid);
  if (idx < 0) return null;

  const existing = store[idx];
  const own = getOwnSiteIdentity();
  const safeHtml = sanitizeDeelpuntHtml(params.contentHtml);
  const plainText = extractPlainTextFromHtml(safeHtml);
  const nextVersionNum = (existing.currentVersion || existing.versions.length || 1) + 1;
  const nextTitle = params.title ? String(params.title).trim().slice(0, 200) : existing.title;
  const nextDesc = params.description !== undefined ? String(params.description).trim().slice(0, 1000) : existing.description;
  const nextCat = params.category ? normalizeCategory(params.category) : existing.category;
  const nowIso = new Date().toISOString();

  // Generate updated binary matching document type (.pdf or .docx)
  let newFileRelPath: string;
  let newFileSize: number;
  let newFilename: string;
  let newFileType: DeelpuntFileType = existing.fileType;

  if (existing.fileType === "pdf") {
    const pdfBuf = await generatePdfBufferFromHtml(nextTitle, safeHtml, {
      authorName: params.author.name,
      originSiteName: params.author.siteName || own.siteName,
      versionNumber: nextVersionNum,
    });
    newFileRelPath = writePrivateBinary(existing.docUid, nextVersionNum, ".pdf", pdfBuf);
    newFileSize = pdfBuf.length;
    newFilename = `${sanitizeFilenameBase(nextTitle).replace(/\.pdf$/i, "")}_v${nextVersionNum}.pdf`;
  } else {
    const docxBuf = await generateDocxBufferFromHtml(nextTitle, safeHtml, {
      authorName: params.author.name,
      originSiteName: params.author.siteName || own.siteName,
      versionNumber: nextVersionNum,
    });
    newFileRelPath = writePrivateBinary(existing.docUid, nextVersionNum, ".docx", docxBuf);
    newFileSize = docxBuf.length;
    newFilename = `${sanitizeFilenameBase(nextTitle).replace(/\.docx$/i, "")}_v${nextVersionNum}.docx`;
    newFileType = "docx";
  }

  const versionEntry: DeelpuntVersion = {
    versionNumber: nextVersionNum,
    createdAt: nowIso,
    authorName: params.author.name,
    authorId: params.author.id,
    originSiteId: params.author.siteId || own.siteId,
    originSiteName: params.author.siteName || own.siteName,
    changeSummary: String(params.changeSummary || `Versie ${nextVersionNum} opgeslagen`).trim().slice(0, 300),
    fileType: newFileType,
    filename: newFilename,
    fileRelPath: newFileRelPath,
    fileSize: newFileSize,
    contentHtml: safeHtml,
    plainText,
  };

  const updated: DeelpuntDocument = {
    ...existing,
    title: nextTitle,
    description: nextDesc,
    category: nextCat,
    shareWithPartners:
      params.shareWithPartners !== undefined ? Boolean(params.shareWithPartners) : existing.shareWithPartners,
    updatedAt: nowIso,
    lastEditedByName: params.author.name,
    lastEditedBySite: params.author.siteName || own.siteName,
    currentVersion: nextVersionNum,
    revision: (Number(existing.revision) || 1) + 1,
    contentHtml: safeHtml,
    plainText,
    currentFileRelPath: newFileRelPath,
    currentFileSize: newFileSize,
    versions: [versionEntry, ...(existing.versions || [])],
  };

  store[idx] = updated;
  saveDeelpuntStore(store);

  notifyRealtime({ type: "doc:version", docUid: updated.docUid, payload: { doc: updated, version: versionEntry } });
  if (updated.shareWithPartners) {
    void pushDeelpuntChangeToPartners("upsert", updated, { includeCurrentBinary: true });
  }
  return updated;
}

export async function uploadNewDeelpuntVersion(params: {
  docUid: string;
  tempFilePath: string;
  originalFilename: string;
  changeSummary?: string;
  author: DeelpuntAuthor;
}): Promise<DeelpuntDocument | null> {
  const ext = path.extname(params.originalFilename || "").toLowerCase();
  if (ext !== ".docx" && ext !== ".pdf") {
    try {
      if (fs.existsSync(params.tempFilePath)) fs.unlinkSync(params.tempFilePath);
    } catch {
      // ignore
    }
    throw new Error("Alleen .docx- en .pdf-bestanden zijn toegestaan.");
  }

  const check = validateUploadedFileOnDisk(params.tempFilePath, params.originalFilename, "document", true);
  if (!check.valid) {
    throw new Error(check.reason || "Bestand voldoet niet aan de beveiligingscontrole.");
  }

  const store = loadDeelpuntStore();
  const idx = store.findIndex((d) => d.docUid === params.docUid);
  if (idx < 0) {
    try {
      if (fs.existsSync(params.tempFilePath)) fs.unlinkSync(params.tempFilePath);
    } catch {
      // ignore
    }
    return null;
  }

  const existing = store[idx];
  const own = getOwnSiteIdentity();
  const nextVersionNum = (existing.currentVersion || existing.versions.length || 1) + 1;
  const fileType: DeelpuntFileType = ext === ".pdf" ? "pdf" : "docx";
  const fileBuf = fs.readFileSync(params.tempFilePath);
  const storedRelPath = writePrivateBinary(existing.docUid, nextVersionNum, ext as ".docx" | ".pdf", fileBuf);
  const storedFullPath = resolveDeelpuntFilePath(storedRelPath)!;

  if (path.resolve(params.tempFilePath) !== path.resolve(storedFullPath)) {
    try {
      if (fs.existsSync(params.tempFilePath)) fs.unlinkSync(params.tempFilePath);
    } catch {
      // ignore
    }
  }

  const extracted =
    fileType === "docx"
      ? await extractDocxToSafeHtml(storedFullPath)
      : await extractPdfToSafeHtml(storedFullPath);

  const nowIso = new Date().toISOString();
  const cleanOriginal = sanitizeFilenameBase(params.originalFilename);

  const versionEntry: DeelpuntVersion = {
    versionNumber: nextVersionNum,
    createdAt: nowIso,
    authorName: params.author.name,
    authorId: params.author.id,
    originSiteId: params.author.siteId || own.siteId,
    originSiteName: params.author.siteName || own.siteName,
    changeSummary: String(params.changeSummary || `Nieuwe ${ext}-versie geüpload`).trim().slice(0, 300),
    fileType,
    filename: cleanOriginal,
    fileRelPath: storedRelPath,
    fileSize: fileBuf.length,
    contentHtml: extracted.contentHtml,
    plainText: extracted.plainText,
  };

  const updated: DeelpuntDocument = {
    ...existing,
    fileType,
    originalFilename: cleanOriginal,
    updatedAt: nowIso,
    lastEditedByName: params.author.name,
    lastEditedBySite: params.author.siteName || own.siteName,
    currentVersion: nextVersionNum,
    revision: (Number(existing.revision) || 1) + 1,
    contentHtml: extracted.contentHtml,
    plainText: extracted.plainText,
    currentFileRelPath: storedRelPath,
    currentFileSize: fileBuf.length,
    versions: [versionEntry, ...(existing.versions || [])],
  };

  store[idx] = updated;
  saveDeelpuntStore(store);

  notifyRealtime({ type: "doc:version", docUid: updated.docUid, payload: { doc: updated, version: versionEntry } });
  if (updated.shareWithPartners) {
    void pushDeelpuntChangeToPartners("upsert", updated, { includeCurrentBinary: true });
  }
  return updated;
}

export async function restoreDeelpuntVersion(params: {
  docUid: string;
  versionNumber: number;
  author: DeelpuntAuthor;
}): Promise<DeelpuntDocument | null> {
  const store = loadDeelpuntStore();
  const idx = store.findIndex((d) => d.docUid === params.docUid);
  if (idx < 0) return null;

  const existing = store[idx];
  const targetVersion = (existing.versions || []).find((v) => v.versionNumber === params.versionNumber);
  if (!targetVersion) return null;

  const own = getOwnSiteIdentity();
  const nextVersionNum = (existing.currentVersion || existing.versions.length || 1) + 1;
  const nowIso = new Date().toISOString();

  // Reuse or regenerate the binary safely
  let restoredRelPath = targetVersion.fileRelPath;
  let restoredSize = targetVersion.fileSize;
  const existingTargetFile = resolveDeelpuntFilePath(targetVersion.fileRelPath);
  if (existingTargetFile && fs.existsSync(existingTargetFile)) {
    const buf = fs.readFileSync(existingTargetFile);
    restoredRelPath = writePrivateBinary(
      existing.docUid,
      nextVersionNum,
      targetVersion.fileType === "pdf" ? ".pdf" : ".docx",
      buf
    );
    restoredSize = buf.length;
  } else {
    const buf =
      targetVersion.fileType === "pdf"
        ? await generatePdfBufferFromHtml(existing.title, targetVersion.contentHtml, {
            authorName: params.author.name,
            originSiteName: params.author.siteName || own.siteName,
            versionNumber: nextVersionNum,
          })
        : await generateDocxBufferFromHtml(existing.title, targetVersion.contentHtml, {
            authorName: params.author.name,
            originSiteName: params.author.siteName || own.siteName,
            versionNumber: nextVersionNum,
          });
    restoredRelPath = writePrivateBinary(
      existing.docUid,
      nextVersionNum,
      targetVersion.fileType === "pdf" ? ".pdf" : ".docx",
      buf
    );
    restoredSize = buf.length;
  }

  const versionEntry: DeelpuntVersion = {
    versionNumber: nextVersionNum,
    createdAt: nowIso,
    authorName: params.author.name,
    authorId: params.author.id,
    originSiteId: params.author.siteId || own.siteId,
    originSiteName: params.author.siteName || own.siteName,
    changeSummary: `Hersteld vanuit versie v${targetVersion.versionNumber}`,
    fileType: targetVersion.fileType,
    filename: targetVersion.filename,
    fileRelPath: restoredRelPath,
    fileSize: restoredSize,
    contentHtml: targetVersion.contentHtml,
    plainText: targetVersion.plainText,
  };

  const updated: DeelpuntDocument = {
    ...existing,
    fileType: targetVersion.fileType,
    updatedAt: nowIso,
    lastEditedByName: params.author.name,
    lastEditedBySite: params.author.siteName || own.siteName,
    currentVersion: nextVersionNum,
    revision: (Number(existing.revision) || 1) + 1,
    contentHtml: targetVersion.contentHtml,
    plainText: targetVersion.plainText,
    currentFileRelPath: restoredRelPath,
    currentFileSize: restoredSize,
    versions: [versionEntry, ...(existing.versions || [])],
  };

  store[idx] = updated;
  saveDeelpuntStore(store);

  notifyRealtime({ type: "doc:version", docUid: updated.docUid, payload: { doc: updated, version: versionEntry } });
  if (updated.shareWithPartners) {
    void pushDeelpuntChangeToPartners("upsert", updated, { includeCurrentBinary: true });
  }
  return updated;
}

export function addDeelpuntComment(params: {
  docUid: string;
  text: string;
  sectionQuote?: string;
  author: DeelpuntAuthor;
}): { doc: DeelpuntDocument; comment: DeelpuntComment } | null {
  const cleanText = String(params.text || "").trim().slice(0, 4000);
  if (!cleanText) throw new Error("Reactietekst mag niet leeg zijn.");

  const store = loadDeelpuntStore();
  const idx = store.findIndex((d) => d.docUid === params.docUid);
  if (idx < 0) return null;

  const own = getOwnSiteIdentity();
  const comment: DeelpuntComment = {
    id: `cmt_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
    authorName: params.author.name,
    authorId: params.author.id,
    originSiteId: params.author.siteId || own.siteId,
    originSiteName: params.author.siteName || own.siteName,
    text: cleanText,
    sectionQuote: params.sectionQuote ? String(params.sectionQuote).trim().slice(0, 300) : undefined,
    versionNumber: store[idx].currentVersion || 1,
    createdAt: new Date().toISOString(),
  };

  const updated: DeelpuntDocument = {
    ...store[idx],
    comments: [...(store[idx].comments || []), comment],
  };
  store[idx] = updated;
  saveDeelpuntStore(store);

  notifyRealtime({ type: "doc:comment", docUid: updated.docUid, payload: { comment } });
  if (updated.shareWithPartners) {
    void pushDeelpuntChangeToPartners("comment", updated, { comment });
  }
  return { doc: updated, comment };
}

export function deleteDeelpuntComment(
  docUid: string,
  commentId: string,
  requester: { id: string; isAdmin: boolean }
): { ok: boolean; error?: string; status?: number } {
  const store = loadDeelpuntStore();
  const idx = store.findIndex((d) => d.docUid === docUid);
  if (idx < 0) return { ok: false, status: 404, error: "Document niet gevonden." };

  const target = (store[idx].comments || []).find((c) => c.id === commentId);
  if (!target) return { ok: false, status: 404, error: "Reactie niet gevonden." };
  if (!requester.isAdmin && String(target.authorId) !== String(requester.id)) {
    return { ok: false, status: 403, error: "U kunt alleen uw eigen reacties verwijderen." };
  }

  const updated: DeelpuntDocument = {
    ...store[idx],
    comments: (store[idx].comments || []).filter((c) => c.id !== commentId),
  };
  store[idx] = updated;
  saveDeelpuntStore(store);

  notifyRealtime({ type: "doc:comment_deleted", docUid, payload: { commentId } });
  if (updated.shareWithPartners) {
    void pushDeelpuntChangeToPartners("comment_delete", updated, { commentId });
  }
  return { ok: true };
}

export function deleteDeelpuntDocument(
  docUid: string,
  requester: { id: string; isAdmin: boolean }
): { ok: boolean; error?: string; status?: number } {
  const store = loadDeelpuntStore();
  const idx = store.findIndex((d) => d.docUid === docUid);
  if (idx < 0) return { ok: false, status: 404, error: "Document niet gevonden." };

  const doc = store[idx];
  if (!requester.isAdmin && String(doc.uploadedById) !== String(requester.id)) {
    return { ok: false, status: 403, error: "Alleen de uploader of een beheerder mag dit document verwijderen." };
  }

  // Clean up local private binary files
  const filesToDelete = new Set<string>();
  if (doc.currentFileRelPath) filesToDelete.add(doc.currentFileRelPath);
  for (const v of doc.versions || []) {
    if (v.fileRelPath) filesToDelete.add(v.fileRelPath);
  }
  for (const rel of filesToDelete) {
    const full = resolveDeelpuntFilePath(rel);
    if (full && fs.existsSync(full)) {
      try {
        fs.unlinkSync(full);
      } catch {
        // ignore
      }
    }
  }

  store.splice(idx, 1);
  saveDeelpuntStore(store);

  notifyRealtime({ type: "doc:deleted", docUid });
  if (doc.shareWithPartners) {
    void pushDeelpuntChangeToPartners("delete", doc);
  }
  return { ok: true };
}

// ============================================================================
// PARTNER FEDERATION SYNC (OSL <-> Echt Hoogeveen & any paired sites)
// ============================================================================

export function getDeelpuntPartnerStatus() {
  const partners = getConfiguredPartners();
  const own = getOwnSiteIdentity();
  return {
    ownSite: own,
    configuredPartners: partners.map((p) => ({
      siteId: p.siteId,
      siteName: p.siteName,
      baseUrl: p.baseUrl,
    })),
    lastSyncedAt: partnerSyncStatusCache.lastSyncedAt,
    partnerResults: partnerSyncStatusCache.partners,
  };
}

export async function pushDeelpuntChangeToPartners(
  action: "upsert" | "live_patch" | "comment" | "comment_delete" | "delete",
  doc: DeelpuntDocument,
  extra?: { includeCurrentBinary?: boolean; comment?: DeelpuntComment; commentId?: string }
): Promise<void> {
  if (!doc.shareWithPartners) return;
  const partners = getConfiguredPartners();
  if (partners.length === 0) return;

  let currentFileBase64: string | undefined;
  if (extra?.includeCurrentBinary && doc.currentFileRelPath) {
    const fullPath = resolveDeelpuntFilePath(doc.currentFileRelPath);
    if (fullPath && fs.existsSync(fullPath)) {
      const stat = fs.statSync(fullPath);
      if (stat.size <= MAX_INLINE_SYNC_FILE_BYTES) {
        currentFileBase64 = fs.readFileSync(fullPath).toString("base64");
      }
    }
  }

  const payload = {
    action,
    docUid: doc.docUid,
    document: action === "delete" ? undefined : doc,
    currentFileBase64,
    comment: extra?.comment,
    commentId: extra?.commentId,
  };

  await Promise.allSettled(
    partners.map((partner) =>
      callPartnerApi(partner, "POST", "/api/federation/deelpunt/sync", payload, 12000)
    )
  );
}

/**
 * Ensures the binary file for a partner-synced document is available locally
 * (pulls over HMAC-signed `/api/federation/deelpunt/documents/:docUid/file` if missing).
 */
export async function ensureLocalBinaryForDocument(
  doc: DeelpuntDocument,
  versionNumber?: number
): Promise<string | null> {
  const targetVer =
    versionNumber !== undefined
      ? (doc.versions || []).find((v) => v.versionNumber === versionNumber)
      : null;
  const relPath = targetVer ? targetVer.fileRelPath : doc.currentFileRelPath;
  const fileType = targetVer ? targetVer.fileType : doc.fileType;

  const existingLocal = resolveDeelpuntFilePath(relPath);
  if (existingLocal && fs.existsSync(existingLocal)) {
    return existingLocal;
  }

  // Try fetching binary from the configured partner that owns or shares this document
  const partners = getConfiguredPartners();
  const orderedPartners: PartnerSiteConfig[] = [
    ...partners.filter((p) => p.siteId === doc.originSiteId || p.baseUrl === doc.originSiteUrl),
    ...partners.filter((p) => p.siteId !== doc.originSiteId && p.baseUrl !== doc.originSiteUrl),
  ];

  const vQuery = versionNumber !== undefined ? `?version=${encodeURIComponent(String(versionNumber))}` : "";
  const apiPath = `/api/federation/deelpunt/documents/${encodeURIComponent(doc.docUid)}/file${vQuery}`;

  for (const partner of orderedPartners) {
    const res = await callPartnerBinaryApi(partner, apiPath, 15000);
    if (res.ok && res.buffer && res.buffer.length > 0) {
      const ext: ".docx" | ".pdf" = fileType === "pdf" ? ".pdf" : ".docx";
      const validation = validateUploadedFileBuffer(res.buffer, `remote${ext}`, "document");
      if (!validation.valid) {
        console.warn("[DEELPUNT] Partner-bestand afgekeurd door magic-byte controle:", validation.reason);
        continue;
      }
      const savedRel = writePrivateBinary(doc.docUid, targetVer?.versionNumber || doc.currentVersion || 1, ext, res.buffer);
      const savedFull = resolveDeelpuntFilePath(savedRel);
      if (savedFull) {
        // Persist updated local relPath so future reads hit disk directly
        const store = loadDeelpuntStore();
        const idx = store.findIndex((d) => d.docUid === doc.docUid);
        if (idx >= 0) {
          if (targetVer) {
            store[idx].versions = store[idx].versions.map((v) =>
              v.versionNumber === targetVer.versionNumber ? { ...v, fileRelPath: savedRel, fileSize: res.buffer!.length } : v
            );
          } else {
            store[idx].currentFileRelPath = savedRel;
            store[idx].currentFileSize = res.buffer.length;
          }
          saveDeelpuntStore(store);
        }
        return savedFull;
      }
    }
  }

  return null;
}

function mergeVersions(localVersions: DeelpuntVersion[], incomingVersions: DeelpuntVersion[]): DeelpuntVersion[] {
  const byNum = new Map<number, DeelpuntVersion>();
  for (const v of localVersions || []) {
    byNum.set(v.versionNumber, v);
  }
  for (const v of incomingVersions || []) {
    const existing = byNum.get(v.versionNumber);
    if (!existing) {
      byNum.set(v.versionNumber, {
        ...v,
        contentHtml: sanitizeDeelpuntHtml(v.contentHtml || ""),
      });
    } else if (!existing.fileRelPath && v.fileRelPath) {
      byNum.set(v.versionNumber, { ...existing, fileRelPath: v.fileRelPath });
    }
  }
  return Array.from(byNum.values()).sort((a, b) => b.versionNumber - a.versionNumber);
}

function mergeComments(localComments: DeelpuntComment[], incomingComments: DeelpuntComment[]): DeelpuntComment[] {
  const byId = new Map<string, DeelpuntComment>();
  for (const c of localComments || []) byId.set(c.id, c);
  for (const c of incomingComments || []) {
    if (c && c.id && c.text) {
      byId.set(c.id, {
        id: String(c.id).slice(0, 100),
        authorName: String(c.authorName || "Onbekend").slice(0, 120),
        authorId: String(c.authorId || ""),
        originSiteId: String(c.originSiteId || ""),
        originSiteName: String(c.originSiteName || ""),
        text: String(c.text).slice(0, 4000),
        sectionQuote: c.sectionQuote ? String(c.sectionQuote).slice(0, 300) : undefined,
        versionNumber: Number(c.versionNumber) || 1,
        createdAt: c.createdAt || new Date().toISOString(),
      });
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
}

export function applyIncomingPartnerDeelpuntSync(
  payload: any,
  senderMeta?: { siteId?: string; siteName?: string; baseUrl?: string }
): { ok: boolean; docUid?: string } {
  const action = String(payload?.action || "upsert");
  const docUid = String(payload?.docUid || payload?.document?.docUid || "").trim();
  if (!docUid) return { ok: false };

  const store = loadDeelpuntStore();
  const idx = store.findIndex((d) => d.docUid === docUid);

  if (action === "delete") {
    if (idx >= 0) {
      store.splice(idx, 1);
      saveDeelpuntStore(store);
      notifyRealtime({ type: "doc:deleted", docUid });
    }
    return { ok: true, docUid };
  }

  if (action === "comment_delete" && payload?.commentId) {
    if (idx >= 0) {
      store[idx] = {
        ...store[idx],
        comments: (store[idx].comments || []).filter((c) => c.id !== payload.commentId),
      };
      saveDeelpuntStore(store);
      notifyRealtime({ type: "doc:comment_deleted", docUid, payload: { commentId: payload.commentId } });
    }
    return { ok: true, docUid };
  }

  const incoming = payload?.document as Partial<DeelpuntDocument> | undefined;
  if (!incoming) return { ok: false };

  const safeHtml = sanitizeDeelpuntHtml(incoming.contentHtml || "");
  const plainText = extractPlainTextFromHtml(safeHtml);
  const fileType: DeelpuntFileType = incoming.fileType === "pdf" ? "pdf" : "docx";

  // Optionally save inline base64 binary after strict magic-byte validation
  let savedBinaryRelPath: string | undefined;
  let savedBinarySize: number | undefined;
  if (typeof payload.currentFileBase64 === "string" && payload.currentFileBase64.length > 0) {
    try {
      const buf = Buffer.from(payload.currentFileBase64, "base64");
      if (buf.length > 0 && buf.length <= MAX_INLINE_SYNC_FILE_BYTES + 1024) {
        const ext: ".docx" | ".pdf" = fileType === "pdf" ? ".pdf" : ".docx";
        const check = validateUploadedFileBuffer(buf, `partner${ext}`, "document");
        if (check.valid) {
          savedBinaryRelPath = writePrivateBinary(docUid, Number(incoming.currentVersion) || 1, ext, buf);
          savedBinarySize = buf.length;
        }
      }
    } catch {
      // ignore invalid binary; can be pulled on demand
    }
  }

  if (idx >= 0) {
    const local = store[idx];
    const incomingUpdatedMs = new Date(incoming.updatedAt || 0).getTime();
    const localUpdatedMs = new Date(local.updatedAt || 0).getTime();
    const incomingVersion = Number(incoming.currentVersion) || 1;
    const incomingRevision = Number(incoming.revision) || 1;

    const incomingIsNewer =
      incomingVersion > local.currentVersion ||
      (incomingVersion === local.currentVersion && incomingRevision > local.revision) ||
      incomingUpdatedMs > localUpdatedMs;

    const mergedVersions = mergeVersions(local.versions || [], incoming.versions || []);
    const mergedComments = mergeComments(
      local.comments || [],
      payload.comment ? [...(incoming.comments || []), payload.comment] : incoming.comments || []
    );

    const updated: DeelpuntDocument = {
      ...local,
      title: incomingIsNewer && incoming.title ? String(incoming.title).slice(0, 200) : local.title,
      description:
        incomingIsNewer && incoming.description !== undefined
          ? String(incoming.description).slice(0, 1000)
          : local.description,
      category: incomingIsNewer && incoming.category ? normalizeCategory(incoming.category) : local.category,
      fileType: incomingIsNewer ? fileType : local.fileType,
      updatedAt: incomingIsNewer && incoming.updatedAt ? incoming.updatedAt : local.updatedAt,
      lastEditedByName:
        incomingIsNewer && incoming.lastEditedByName ? incoming.lastEditedByName : local.lastEditedByName,
      lastEditedBySite:
        incomingIsNewer && incoming.lastEditedBySite
          ? incoming.lastEditedBySite
          : senderMeta?.siteName || local.lastEditedBySite,
      currentVersion: Math.max(local.currentVersion, incomingVersion),
      revision: Math.max(local.revision, incomingRevision),
      contentHtml: incomingIsNewer ? safeHtml : local.contentHtml,
      plainText: incomingIsNewer ? plainText : local.plainText,
      currentFileRelPath: savedBinaryRelPath || local.currentFileRelPath,
      currentFileSize: savedBinarySize || (incomingIsNewer ? Number(incoming.currentFileSize) || local.currentFileSize : local.currentFileSize),
      versions: mergedVersions,
      comments: mergedComments,
    };

    store[idx] = updated;
    saveDeelpuntStore(store);

    if (action === "comment" && payload.comment) {
      notifyRealtime({ type: "doc:comment", docUid, payload: { comment: payload.comment } });
    } else {
      notifyRealtime({ type: "doc:updated", docUid, payload: { doc: updated } });
    }
    return { ok: true, docUid };
  }

  // New document from partner
  const newDoc: DeelpuntDocument = {
    docUid,
    title: String(incoming.title || "Gedeeld document").slice(0, 200),
    description: String(incoming.description || "").slice(0, 1000),
    category: normalizeCategory(incoming.category),
    fileType,
    originalFilename: sanitizeFilenameBase(incoming.originalFilename || `document.${fileType}`),
    uploadedByName: String(incoming.uploadedByName || "Partnerfractie").slice(0, 120),
    uploadedById: String(incoming.uploadedById || ""),
    originSiteId: String(incoming.originSiteId || senderMeta?.siteId || "partner"),
    originSiteName: String(incoming.originSiteName || senderMeta?.siteName || "Partnerpartij"),
    originSiteUrl: String(incoming.originSiteUrl || senderMeta?.baseUrl || ""),
    createdAt: incoming.createdAt || new Date().toISOString(),
    updatedAt: incoming.updatedAt || incoming.createdAt || new Date().toISOString(),
    lastEditedByName: String(incoming.lastEditedByName || incoming.uploadedByName || "Partnerfractie"),
    lastEditedBySite: String(incoming.lastEditedBySite || incoming.originSiteName || senderMeta?.siteName || "Partnerpartij"),
    currentVersion: Number(incoming.currentVersion) || 1,
    revision: Number(incoming.revision) || 1,
    contentHtml: safeHtml,
    plainText,
    currentFileRelPath: savedBinaryRelPath || "",
    currentFileSize: savedBinarySize || Number(incoming.currentFileSize) || 0,
    shareWithPartners: true,
    versions: mergeVersions([], incoming.versions || []),
    comments: mergeComments([], incoming.comments || []),
  };

  store.unshift(newDoc);
  saveDeelpuntStore(store);
  notifyRealtime({ type: "doc:updated", docUid, payload: { doc: newDoc } });
  return { ok: true, docUid };
}

export async function pullAllPartnerDeelpuntDocuments(): Promise<{
  totalSynced: number;
  partnerResults: Array<{ siteId: string; siteName: string; ok: boolean; syncedCount: number; error?: string }>;
}> {
  const partners = getConfiguredPartners();
  const partnerResults: Array<{ siteId: string; siteName: string; ok: boolean; syncedCount: number; error?: string }> = [];
  let totalSynced = 0;

  for (const partner of partners) {
    const res = await callPartnerApi<{
      site?: { id: string; name: string; baseUrl: string };
      documents?: DeelpuntDocument[];
    }>(partner, "GET", "/api/federation/deelpunt/documents", undefined, 8000);

    if (res.ok && res.data && Array.isArray(res.data.documents)) {
      let count = 0;
      for (const remoteDoc of res.data.documents) {
        const merged = applyIncomingPartnerDeelpuntSync(
          { action: "upsert", docUid: remoteDoc.docUid, document: remoteDoc },
          {
            siteId: res.data.site?.id || partner.siteId,
            siteName: res.data.site?.name || partner.siteName,
            baseUrl: res.data.site?.baseUrl || partner.baseUrl,
          }
        );
        if (merged.ok) count++;
      }
      totalSynced += count;
      partnerResults.push({
        siteId: res.data.site?.id || partner.siteId,
        siteName: res.data.site?.name || partner.siteName,
        ok: true,
        syncedCount: count,
      });
    } else {
      partnerResults.push({
        siteId: partner.siteId,
        siteName: partner.siteName,
        ok: false,
        syncedCount: 0,
        error: res.error || "Kon partner-Deelpunt niet bereiken",
      });
    }
  }

  partnerSyncStatusCache = {
    lastSyncedAt: new Date().toISOString(),
    partners: partnerResults,
  };

  return { totalSynced, partnerResults };
}

export * from "./sharedMotionService.js";

