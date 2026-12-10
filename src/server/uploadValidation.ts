import fs from "fs";
import path from "path";

export type UploadKind = "image" | "video" | "audio" | "document" | "dataproduct" | "any-safe";

export const BLOCKED_PUBLIC_EXTENSIONS = new Set([
  ".svg",
  ".svgz",
  ".html",
  ".htm",
  ".xhtml",
  ".shtml",
  ".xml",
  ".xsl",
  ".xslt",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".php",
  ".phtml",
  ".phar",
  ".exe",
  ".bat",
  ".cmd",
  ".sh",
  ".bash",
  ".pl",
  ".py",
  ".cgi",
  ".jar",
  ".war",
  ".ear",
  ".jsp",
  ".asp",
  ".aspx",
  ".cer",
  ".csr",
  ".vbs",
  ".vbe",
  ".wsf",
  ".wsh",
  ".hta",
  ".msi",
  ".msp",
  ".scr",
  ".pif",
  ".reg",
  ".ps1",
  ".ps2",
  ".psc1",
  ".psc2",
  ".inf",
  ".scf",
  ".lnk",
  ".com",
  ".swf",
]);

export const ALLOWED_EXTENSIONS_BY_KIND: Record<UploadKind, Set<string>> = {
  image: new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif"]),
  video: new Set([".mp4", ".webm", ".mov", ".m4v", ".ogv"]),
  audio: new Set([".mp3", ".m4a", ".wav", ".aac", ".ogg", ".flac", ".opus"]),
  document: new Set([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".txt", ".csv", ".rtf"]),
  dataproduct: new Set([".html", ".htm"]),
  "any-safe": new Set([
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif",
    ".mp4", ".webm", ".mov", ".m4v", ".ogv",
    ".mp3", ".m4a", ".wav", ".aac", ".ogg", ".flac", ".opus",
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".txt", ".csv", ".rtf",
  ]),
};

export function isExtensionAllowedForKind(filename: string, kind: UploadKind): boolean {
  if (!filename || typeof filename !== "string" || filename.includes("\0")) return false;
  const ext = path.extname(filename).toLowerCase();
  if (!ext) return false;
  if (kind === "dataproduct") {
    return ALLOWED_EXTENSIONS_BY_KIND.dataproduct.has(ext);
  }
  if (BLOCKED_PUBLIC_EXTENSIONS.has(ext)) return false;
  return ALLOWED_EXTENSIONS_BY_KIND[kind].has(ext);
}

function readHeaderBytes(filePath: string, length = 4096): Buffer {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

export function looksLikeSvgOrHtml(buf: Buffer): boolean {
  const rawHead = buf
    .toString("utf8", 0, Math.min(buf.length, 4096))
    .replace(/^\uFEFF/, "")
    .trimStart()
    .toLowerCase();
  // Strip leading XML declarations and HTML/XML comments so long comment preambles cannot bypass detection
  const strippedHead = rawHead
    .replace(/^(?:\s*(?:<!--[\s\S]*?-->|<\?xml[\s\S]*?\?>))*\s*/i, "")
    .trimStart();

  const checkHead = (h: string) =>
    h.startsWith("<svg") ||
    h.startsWith("<!doctype html") ||
    h.startsWith("<!doctype svg") ||
    h.startsWith("<html") ||
    h.startsWith("<script") ||
    h.startsWith("<iframe");

  if (checkHead(rawHead) || checkHead(strippedHead)) {
    return true;
  }

  return (
    (rawHead.startsWith("<?xml") || rawHead.startsWith("<!--")) &&
    (rawHead.includes("<svg") ||
      rawHead.includes("<!doctype html") ||
      rawHead.includes("<html") ||
      rawHead.includes("<script") ||
      rawHead.includes("<iframe"))
  );
}

export function detectMagicKind(buf: Buffer, ext: string): { valid: boolean; detected: string; reason?: string } {
  if (!buf || buf.length === 0) {
    return { valid: false, detected: "empty", reason: "Leeg bestand is niet toegestaan." };
  }

  const lowerExt = ext.toLowerCase();

  // Check raster images
  const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng =
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
  const isGif =
    buf.length >= 6 &&
    (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a");
  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP";
  const isIsoBmff = buf.length >= 12 && buf.subarray(4, 8).toString("ascii") === "ftyp";
  const isoBrand = isIsoBmff ? buf.subarray(8, 12).toString("ascii").toLowerCase() : "";
  const isAvif = isIsoBmff && (isoBrand.startsWith("avif") || isoBrand.startsWith("avis") || isoBrand === "mif1");

  // Video / Audio
  const isMp4Mov =
    isIsoBmff &&
    !isAvif &&
    ["isom", "iso2", "mp41", "mp42", "avc1", "qt  ", "m4v ", "m4a ", "3gp4", "3gp5", "dash", "msnv"].some(
      (b) => isoBrand === b || buf.subarray(8, Math.min(buf.length, 32)).toString("ascii").toLowerCase().includes(b.trim())
    );
  const isWebmMkv = buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  const isOgg = buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "OggS";
  const isWav =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WAVE";
  const isMp3 =
    (buf.length >= 3 && buf.subarray(0, 3).toString("ascii") === "ID3") ||
    (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
  const isFlac = buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "fLaC";
  const isAac = buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0;

  // Documents
  const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-";
  const isZipOffice =
    buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
  const isOleOffice =
    buf.length >= 8 &&
    buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0 &&
    buf[4] === 0xa1 && buf[5] === 0xb1 && buf[6] === 0x1a && buf[7] === 0xe1;
  const isRtf = buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "{\\rtf";

  if ([".jpg", ".jpeg"].includes(lowerExt)) {
    return isJpeg ? { valid: true, detected: "image/jpeg" } : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met JPEG." };
  }
  if (lowerExt === ".png") {
    return isPng ? { valid: true, detected: "image/png" } : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met PNG." };
  }
  if (lowerExt === ".gif") {
    return isGif ? { valid: true, detected: "image/gif" } : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met GIF." };
  }
  if (lowerExt === ".webp") {
    return isWebp ? { valid: true, detected: "image/webp" } : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met WebP." };
  }
  if (lowerExt === ".avif") {
    return isAvif ? { valid: true, detected: "image/avif" } : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met AVIF." };
  }

  if ([".mp4", ".mov", ".m4v"].includes(lowerExt)) {
    return isMp4Mov || isIsoBmff
      ? { valid: true, detected: "video/mp4" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met MP4/MOV video." };
  }
  if (lowerExt === ".webm") {
    return isWebmMkv
      ? { valid: true, detected: "video/webm" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met WebM video." };
  }
  if (lowerExt === ".ogv") {
    return isOgg
      ? { valid: true, detected: "video/ogg" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met Ogg video." };
  }

  if (lowerExt === ".mp3") {
    return isMp3
      ? { valid: true, detected: "audio/mpeg" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met MP3 audio." };
  }
  if (lowerExt === ".m4a") {
    return isMp4Mov || isIsoBmff
      ? { valid: true, detected: "audio/mp4" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met M4A audio." };
  }
  if (lowerExt === ".wav") {
    return isWav
      ? { valid: true, detected: "audio/wav" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met WAV audio." };
  }
  if (lowerExt === ".aac") {
    return isAac || isIsoBmff || isMp3
      ? { valid: true, detected: "audio/aac" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met AAC audio." };
  }
  if (lowerExt === ".ogg" || lowerExt === ".opus") {
    return isOgg
      ? { valid: true, detected: "audio/ogg" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met Ogg/Opus audio." };
  }
  if (lowerExt === ".flac") {
    return isFlac
      ? { valid: true, detected: "audio/flac" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met FLAC audio." };
  }

  if (lowerExt === ".pdf") {
    return isPdf
      ? { valid: true, detected: "application/pdf" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud is geen geldig PDF-bestand." };
  }
  if ([".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp"].includes(lowerExt)) {
    return isZipOffice
      ? { valid: true, detected: "application/office-zip" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met Office/OpenDocument-indeling." };
  }
  if ([".doc", ".xls", ".ppt"].includes(lowerExt)) {
    return isOleOffice || isZipOffice
      ? { valid: true, detected: "application/office-ole" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud komt niet overeen met een Office-document." };
  }
  if (lowerExt === ".rtf") {
    return isRtf
      ? { valid: true, detected: "application/rtf" }
      : { valid: false, detected: "mismatch", reason: "Bestandsinhoud is geen geldig RTF-document." };
  }
  if (lowerExt === ".txt" || lowerExt === ".csv") {
    if (looksLikeSvgOrHtml(buf)) {
      return { valid: false, detected: "html/svg", reason: "HTML- of SVG-inhoud is niet toegestaan in tekstbestanden." };
    }
    // Reject binary files with null bytes
    if (buf.includes(0x00)) {
      return { valid: false, detected: "binary", reason: "Binaire inhoud niet toegestaan in tekst/CSV." };
    }
    return { valid: true, detected: "text/plain" };
  }
  if (lowerExt === ".html" || lowerExt === ".htm") {
    if (buf.includes(0x00)) {
      return { valid: false, detected: "binary", reason: "Binaire inhoud niet toegestaan in HTML-dataproduct." };
    }
    return { valid: true, detected: "text/html" };
  }

  return { valid: false, detected: "unknown", reason: "Onbekend of niet-ondersteund bestandstype." };
}

export function validateUploadedFileBuffer(
  buf: Buffer,
  originalName: string,
  expectedKind: UploadKind
): { valid: boolean; reason?: string; detected?: string } {
  if (!isExtensionAllowedForKind(originalName, expectedKind)) {
    return {
      valid: false,
      reason:
        expectedKind === "dataproduct"
          ? "Alleen .html- of .htm-bestanden zijn toegestaan voor dataproducten."
          : "Dit bestandstype (waaronder SVG, HTML en uitvoerbare scripts) is om veiligheidsredenen niet toegestaan.",
    };
  }

  if (expectedKind !== "dataproduct" && looksLikeSvgOrHtml(buf)) {
    return {
      valid: false,
      reason: "SVG- of HTML-inhoud is om veiligheidsredenen geblokkeerd in publieke mediamappen.",
    };
  }

  const ext = path.extname(originalName).toLowerCase();
  const magic = detectMagicKind(buf, ext);
  if (!magic.valid) {
    return { valid: false, reason: magic.reason || "Bestandsinhoud komt niet overeen met de extensie." };
  }

  return { valid: true, detected: magic.detected };
}

export function validateUploadedFileOnDisk(
  filePath: string,
  originalName: string,
  expectedKind: UploadKind,
  deleteOnFailure = true
): { valid: boolean; reason?: string; detected?: string } {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return { valid: false, reason: "Geüpload bestand niet gevonden." };
    }
    const header = readHeaderBytes(filePath, 4096);
    const result = validateUploadedFileBuffer(header, originalName || path.basename(filePath), expectedKind);
    if (!result.valid && deleteOnFailure) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // ignore cleanup error
      }
    }
    return result;
  } catch {
    if (deleteOnFailure && filePath && fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // ignore
      }
    }
    return { valid: false, reason: "Kan bestandsinhoud niet valideren." };
  }
}

export function isPathStrictlyInsideDir(candidatePath: string, allowedDir: string): boolean {
  const resolvedRoot = path.resolve(allowedDir);
  const resolvedTarget = path.resolve(candidatePath);
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

const DISALLOWED_PUBLIC_SUBDIRS = new Set(["fractiestukken", "private-uploads"]);

export function resolveSafePublicUploadPath(rawSubpath: string, allowedSubdirs?: string[]): string | null {
  if (!rawSubpath || typeof rawSubpath !== "string" || rawSubpath.includes("\0")) return null;
  const clean = rawSubpath.split("?")[0].split("#")[0].replace(/^\/+/, "");
  const normalized = clean.replace(/^(public\/)?(uploads\/)?/i, "");
  if (!normalized || normalized.includes("..")) return null;

  // Confidential/private subdirs must never be resolved inside public/uploads
  const firstSegment = normalized.split(/[\\/]/)[0]?.toLowerCase() || "";
  if (DISALLOWED_PUBLIC_SUBDIRS.has(firstSegment)) return null;

  const uploadsRoot = path.resolve(path.join(process.cwd(), "public", "uploads"));
  const candidate = path.resolve(uploadsRoot, normalized);
  if (!candidate.startsWith(uploadsRoot + path.sep)) return null;

  if (allowedSubdirs && allowedSubdirs.length > 0) {
    const allowed = allowedSubdirs.some((sub) => {
      const subRoot = path.resolve(uploadsRoot, sub);
      return candidate.startsWith(subRoot + path.sep);
    });
    if (!allowed) return null;
  }

  return candidate;
}

/**
 * Resolves a safe storage path for confidential/private documents strictly OUTSIDE public/uploads
 * (stored under data/private-uploads/<subdir>/...).
 */
export function resolveSafePrivateUploadPath(rawSubpath: string, allowedSubdirs?: string[]): string | null {
  if (!rawSubpath || typeof rawSubpath !== "string" || rawSubpath.includes("\0")) return null;
  const clean = rawSubpath.split("?")[0].split("#")[0].replace(/^\/+/, "");
  const normalized = clean.replace(/^(data\/)?(private-uploads\/)?/i, "");
  if (!normalized || normalized.includes("..")) return null;

  const privateRoot = path.resolve(path.join(process.cwd(), "data", "private-uploads"));
  const candidate = path.resolve(privateRoot, normalized);
  if (!candidate.startsWith(privateRoot + path.sep)) return null;

  if (allowedSubdirs && allowedSubdirs.length > 0) {
    const allowed = allowedSubdirs.some((sub) => {
      const subRoot = path.resolve(privateRoot, sub);
      return candidate.startsWith(subRoot + path.sep);
    });
    if (!allowed) return null;
  }

  return candidate;
}
