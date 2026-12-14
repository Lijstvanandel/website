import dns from "node:dns";
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // ignore
}

import dotenv from "dotenv";
dotenv.config();

import http from "http";
import express from "express";
import compression from "compression";
import path from "path";
import fs from "fs";
import { exec } from "child_process";
import util from "util";
import crypto from "crypto";
import nodemailer from "nodemailer";
import multer from "multer";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import Stripe from "stripe";
import { createServer as createViteServer } from "vite";

import { initAntiSpamSecret, getClientIp } from "./src/server/antiSpamService.js";
import { BLOCKED_PUBLIC_EXTENSIONS, isExtensionAllowedForKind } from "./src/server/uploadValidation.js";
import { prebakeAllVideoThumbnails } from "./src/server/videoThumbnailService.js";
import {
  getPublicSiteSnapshot,
  buildPublicSiteSnapshot,
  invalidatePublicSiteSnapshot,
  getCachedHtmlPage,
  setCachedHtmlPage,
} from "./src/server/siteSnapshotCache.js";
import { getFeatureFlags } from "./src/server/featureFlags.js";
import { getConfiguredPartners, pullAllPartnerEvents } from "./src/server/partnerFederation.js";
import { getPageMetadata, injectMetadataIntoHtml } from "./src/server/metaGenerator.js";
import { initSsoService } from "./src/server/ssoService.js";
import { createAuthMiddleware } from "./src/server/middleware/authMiddleware.js";
import { getPrivateDocumentsDir } from "./src/server/routes/documentRoutes.js";
import { initDatabase, flushAllDatabasesSync } from "./src/server/sqliteDatabase.js";
import { getDb, saveDb } from "./src/server/dbStore.js";
import { startDailyCouncilScraper } from "./src/server/councilScraperService.js";
import {
  countPhysicalFilesOnDisk,
  syncPhysicalFilesystemDocuments,
  getRawMetadata,
} from "./src/server/dossierManager.js";
import { startAvgRetentionScheduler } from "./src/server/avgRetentionService.js";
import { initDefaultOrganizationDocs } from "./src/server/organizationDocService.js";
import {
  isRoleEligibleForTwoFactor,
  isTwoFactorActiveForUser,
} from "./src/server/twoFactorService.js";
import { syncSteenwijkerlandToezeggingen } from "./src/server/toezeggingenService.js";
import type { ServerRouteContext } from "./src/server/serverContext.js";
import { registerAllDomainRoutes } from "./src/server/routes/registerAllRoutes.js";
import {
  getEffectiveSmtpConfig,
  getEffectiveStripeConfig,
} from "./src/server/partySettingsService.js";
import {
  buildDynamicPwaManifest,
  renderDynamicPwaIconPng,
  renderDynamicPwaIconSvg,
  type PwaIconVariant,
} from "./src/server/pwaManifestService.js";
import { attachDeelpuntWebSocketServer } from "./src/server/deelpuntRealtimeServer.js";
import { pullAllPartnerDeelpuntDocuments } from "./src/server/deelpuntService.js";

// Safe dynamic sharp helper (avoids crashing server on systems without native libvips)
let sharpInstance: any = undefined;
async function getSafeSharp() {
  if (sharpInstance !== undefined) return sharpInstance;
  try {
    const mod = await import("sharp");
    sharpInstance = mod.default || mod;
  } catch {
    sharpInstance = null;
  }
  return sharpInstance;
}

const appDir = typeof __dirname !== "undefined" ? __dirname : process.cwd();

// Ensure .env is explicitly loaded (supports external ENV_FILE as well as local .env,
// and falls back to /etc/osl/website.env only for the primary OSL directory to keep multi-instance VPS deployments isolated)
function ensureEnvLoaded() {
  const explicitEnvFile = (process.env.ENV_FILE || "").trim();
  const cwdAndApp = `${process.cwd()} ${appDir}`;
  const isOslProjectDir = /(^|[\\/])(lijst-van-andel|osl|onafhankelijksteenwijkerland)([\\/]|$)/i.test(cwdAndApp);
  const candidates = explicitEnvFile
    ? [path.resolve(explicitEnvFile)]
    : [
        path.join(process.cwd(), ".env"),
        path.join(appDir, ".env"),
        path.join(appDir, "..", ".env"),
        ...(isOslProjectDir ? ["/etc/osl/website.env"] : []),
      ];

  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      try {
        dotenv.config({ path: envPath, override: false });
      } catch (_e) {
        // ignore error loading env
      }

      try {
        const content = fs.readFileSync(envPath, "utf-8");
        for (const line of content.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith("#")) continue;
          const normalized = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
          const eqIdx = normalized.indexOf("=");
          if (eqIdx > 0) {
            const key = normalized.slice(0, eqIdx).trim();
            let val = normalized.slice(eqIdx + 1).trim();
            const isQuoted =
              (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
              (val.startsWith("'") && val.endsWith("'") && val.length >= 2);
            if (isQuoted) {
              val = val.slice(1, -1);
            } else {
              const hashIdx = val.search(/\s+#/);
              if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
            }
            if (key && !process.env[key]) {
              process.env[key] = val;
            }
          }
        }
      } catch (_e) {
        // ignore read error
      }
      break;
    }
  }
}
ensureEnvLoaded();

console.log("[SMTP CONFIG STATUS]", {
  host: process.env.SMTP_HOST || "(niet ingesteld)",
  port: process.env.SMTP_PORT || "465",
  user: process.env.SMTP_USER || "(niet ingesteld)",
  hasPass: !!process.env.SMTP_PASS,
  secure: process.env.SMTP_SECURE || "default (ssl/tls)",
});

// NodeMailer helper logic (resolves Vault-stored party SMTP settings first, then .env fallback)
function getEmailTransporter() {
  const cfg = getEffectiveSmtpConfig();
  if (!cfg.host || !cfg.user || !cfg.pass) return null;

  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    tls: {
      rejectUnauthorized: false,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

async function sendTransactionalEmail(
  to: string,
  subject: string,
  html: string,
  text?: string,
  headers?: Record<string, string>,
  attachments?: any[]
): Promise<{ success: boolean; simulated?: boolean; error?: string; messageId?: string }> {
  const transporter = getEmailTransporter();
  const smtpCfg = getEffectiveSmtpConfig();
  const fromAddress = smtpCfg.from;

  if (!transporter) {
    console.warn(`[EMAIL DISPATCH - SIMULATION MODE]
  Geen SMTP-configuratie gevonden in omgevingsvariabelen (SMTP_HOST, SMTP_USER, SMTP_PASS).
  Naar: ${to}
  Onderwerp: ${subject}
  Preview text: ${text || html.replace(/<[^>]+>/g, "").slice(0, 150)}...`);
    return {
      success: false,
      simulated: true,
      error:
        "Geen SMTP-configuratie gevonden op de server (SMTP_HOST, SMTP_USER of SMTP_PASS ontbreekt in .env).",
    };
  }

  try {
    const mailOptions: any = {
      from: fromAddress,
      to,
      subject,
      html,
      text: text || html.replace(/<[^>]+>/g, ""),
    };
    if (headers) {
      mailOptions.headers = headers;
    }
    if (attachments && attachments.length > 0) {
      mailOptions.attachments = attachments;
    }
    const info = await transporter.sendMail(mailOptions);
    console.log(
      `[EMAIL DISPATCH - VERZONDEN VIA SMTP] E-mail succesvol verstuurd naar ${to}, Message ID: ${info.messageId}`
    );
    return { success: true, messageId: info.messageId };
  } catch (err: any) {
    console.error(`[EMAIL DISPATCH - FOUT BIJ VERZENDEN VIA SMTP]:`, err.message);
    return { success: false, error: err.message };
  }
}

const sendEmailViaSMTP = sendTransactionalEmail;
const execPromise = util.promisify(exec);

let lastCacheClearedTime: string | null = null;
let lastSystemSyncTime: string | null = null;

// Cryptographic secret for signing JSON Web Tokens (JWT)
const FALLBACK_RANDOM_JWT_SECRET = crypto.randomBytes(32).toString("hex");
const JWT_SECRET = process.env.JWT_SECRET || FALLBACK_RANDOM_JWT_SECRET;
if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === "production") {
    console.warn(
      "\x1b[31m[SECURITY WARNING] JWT_SECRET ontbreekt in de productieomgeving! Een willekeurige 256-bit sleutel is gegenereerd voor deze runtime.\x1b[0m"
    );
  } else {
    console.info(
      "[SECURITY INFO] Ontwikkelomgeving gebruikt dynamisch gegenereerde 256-bit JWT_SECRET fallback."
    );
  }
}

const DB_FILE = path.join(process.cwd(), "database.sqlite");

// Stripe Lazy Initialization Client (auto-refreshes when Vault secretKey changes)
let stripeClient: Stripe | null = null;
let stripeClientKey = "";
function getStripe(): Stripe | null {
  const secretKey = getEffectiveStripeConfig().secretKey;
  if (!secretKey) {
    stripeClient = null;
    stripeClientKey = "";
    return null;
  }
  if (!stripeClient || stripeClientKey !== secretKey) {
    stripeClient = new Stripe(secretKey);
    stripeClientKey = secretKey;
  }
  return stripeClient;
}

function resolveRequestOrigin(req: any): string {
  // Prefer canonical configured public base URL to prevent Host/Origin header poisoning
  const configuredBase = (process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
  if (configuredBase) {
    try {
      const parsed = new URL(configuredBase);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
      // fall through
    }
  }

  if (process.env.NODE_ENV === "production") {
    const primaryDomain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl")
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
    if (primaryDomain && /^[a-z0-9.-]+$/.test(primaryDomain)) {
      return `https://${primaryDomain}`;
    }
  }

  const forwardedProto = req.headers["x-forwarded-proto"];
  const proto =
    (typeof forwardedProto === "string" ? forwardedProto.split(",")[0].trim() : null) ||
    (req.secure ? "https" : "http");
  const rawHost = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost:3000")
    .split(",")[0]
    .trim();
  const safeHost = /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(rawHost) ? rawHost : "localhost:3000";
  let origin = `${proto === "https" ? "https" : "http"}://${safeHost}`;
  if (origin.includes("run.app") && origin.startsWith("http://")) {
    origin = origin.replace("http://", "https://");
  }
  return origin;
}

// Ensure upload directories exist
const UPLOAD_DIRS = [
  "public/uploads",
  "public/uploads/thumbnails",
  "public/uploads/fractieleden",
  "public/uploads/videos",
  "public/uploads/news",
  "public/uploads/events",
  "public/uploads/wijken",
  "public/uploads/speerpunten",
  "public/uploads/documents",
  "public/uploads/stemgedrag",
  "public/uploads/dataproducts",
  "public/uploads/stellingen",
  "public/uploads/login",
];
UPLOAD_DIRS.forEach((dir) => {
  const fullPath = path.join(process.cwd(), dir);
  if (!fs.existsSync(fullPath)) {
    fs.mkdirSync(fullPath, { recursive: true });
  }
});

const DANGEROUS_FILE_EXTENSIONS =
  /\.(exe|bat|cmd|sh|bash|php|phtml|phar|pl|py|cgi|jar|war|ear|jsp|asp|aspx|cer|csr|vbs|vbe|wsf|wsh|hta|msi|msp|scr|pif|reg|ps1|ps2|psc1|psc2|inf|scf|lnk|com|svg|svgz|html|htm|xhtml|shtml|xml|xsl|xslt|js|mjs|cjs|jsx|ts|tsx|swf)$/i;

const isDataproductUploadRequest = (req: any, file: any): boolean => {
  const url = String(req?.originalUrl || req?.url || "").toLowerCase();
  return url.includes("/upload-dataproduct") || file?.fieldname === "dataproduct";
};

const safeFileFilter = (req: any, file: any, cb: any) => {
  const origName = String(file?.originalname || "");
  if (!origName || origName.includes("\0")) {
    return cb(new Error("Ongeldige bestandsnaam."), false);
  }
  const ext = path.extname(origName).toLowerCase();
  const isDataproduct = isDataproductUploadRequest(req, file);
  if (isDataproduct) {
    if (!isExtensionAllowedForKind(origName, "dataproduct")) {
      return cb(new Error("Alleen .html- of .htm-bestanden zijn toegestaan voor dataproducten."), false);
    }
    return cb(null, true);
  }
  if (BLOCKED_PUBLIC_EXTENSIONS.has(ext) || DANGEROUS_FILE_EXTENSIONS.test(ext)) {
    return cb(new Error("Dit bestandstype (waaronder SVG, HTML en scripts) is om veiligheidsredenen niet toegestaan."), false);
  }
  cb(null, true);
};

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    let subfolder = "public/uploads";
    const url = req.originalUrl || req.url || "";
    if (file.fieldname === "img" || file.fieldname === "cutout" || url.includes("/board-member/")) {
      subfolder = "public/uploads/fractieleden";
    } else if (
      file.fieldname === "video" ||
      url.includes("/upload-video") ||
      file.originalname.match(/\.(mp4|webm|mov)$/i)
    ) {
      subfolder = "public/uploads/videos";
    } else if (
      file.fieldname === "audio" ||
      file.fieldname === "podcastAudio" ||
      url.includes("/podcasts") ||
      url.includes("/upload-audio") ||
      file.originalname.match(/\.(mp3|m4a|wav|aac|ogg)$/i)
    ) {
      subfolder = "public/uploads/podcasts";
    } else if (file.fieldname === "thumbnail" && (url.includes("/videos") || url.includes("/podcasts"))) {
      subfolder = url.includes("/podcasts") ? "public/uploads/podcasts" : "public/uploads/videos";
    } else if (isDataproductUploadRequest(req, file)) {
      subfolder = "public/uploads/dataproducts";
    } else if (file.fieldname === "sourceDocument" || file.fieldname === "sourceDocuments") {
      subfolder = "public/uploads/documents";
    } else if (url.includes("/news") || url.includes("/upload-image") || file.fieldname === "image") {
      subfolder = "public/uploads/news";
    } else if (url.includes("/events")) {
      subfolder = "public/uploads/events";
    } else if (url.includes("/speerpunten") || file.fieldname === "speerpuntImage") {
      subfolder = "public/uploads/speerpunten";
    } else if (url.includes("/wijken") || file.fieldname === "banner" || file.fieldname === "foto") {
      subfolder = "public/uploads/wijken";
    } else if (url.includes("/stemgedrag") || url.includes("/moties")) {
      subfolder = "public/uploads/stemgedrag";
    } else if (
      url.includes("/documents") ||
      url.includes("/organization-docs") ||
      url.includes("/bestuur") ||
      file.fieldname === "document" ||
      file.fieldname === "doc" ||
      file.fieldname === "pdf" ||
      (file.originalname.toLowerCase().endsWith(".pdf") &&
        !url.includes("/stemgedrag") &&
        !url.includes("/moties"))
    ) {
      subfolder = "public/uploads/documents";
    } else if (
      url.includes("/login-benefits") ||
      url.includes("/login-images") ||
      file.fieldname === "loginImage"
    ) {
      subfolder = "public/uploads/login";
    } else if (url.includes("/stellingen") || file.fieldname === "stellingImage") {
      subfolder = "public/uploads/stellingen";
    }
    const fullDir = path.join(process.cwd(), subfolder);
    if (!fs.existsSync(fullDir)) {
      try {
        fs.mkdirSync(fullDir, { recursive: true });
      } catch (err) {
        console.error("Error creating directory", fullDir, err);
      }
    }
    cb(null, fullDir);
  },
  filename: function (req, file, cb) {
    const rawExt = path.extname(file.originalname).toLowerCase();
    const isDataproduct = isDataproductUploadRequest(req, file);
    const safeExt = isDataproduct
      ? rawExt === ".htm"
        ? ".htm"
        : ".html"
      : DANGEROUS_FILE_EXTENSIONS.test(rawExt)
        ? ".bin"
        : rawExt;
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + safeExt);
  },
});
const upload = multer({ storage, fileFilter: safeFileFilter, limits: { fileSize: 600 * 1024 * 1024 } });

// Private storage outside public/ and dist/ for confidential member documents
const privateDocumentStorage = multer.diskStorage({
  destination: function (_req, _file, cb) {
    const fullDir = getPrivateDocumentsDir();
    if (!fs.existsSync(fullDir)) {
      try {
        fs.mkdirSync(fullDir, { recursive: true });
      } catch (err) {
        console.error("Error creating private document directory", fullDir, err);
      }
    }
    cb(null, fullDir);
  },
  filename: function (_req, file, cb) {
    const rawExt = path.extname(file.originalname).toLowerCase();
    const safeExt = DANGEROUS_FILE_EXTENSIONS.test(rawExt) ? ".bin" : rawExt;
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + safeExt);
  },
});
const privateDocumentUpload = multer({
  storage: privateDocumentStorage,
  fileFilter: safeFileFilter,
  limits: { fileSize: 600 * 1024 * 1024 },
});

const dossierDocStorage = multer.diskStorage({
  destination: function (_req, _file, cb) {
    const fullDir = path.join(process.cwd(), "public/uploads/documents");
    if (!fs.existsSync(fullDir)) {
      fs.mkdirSync(fullDir, { recursive: true });
    }
    cb(null, fullDir);
  },
  filename: function (_req, file, cb) {
    let name = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.\.+/g, ".");
    if (DANGEROUS_FILE_EXTENSIONS.test(name)) {
      name = name + ".blocked";
    }
    try {
      const fixed = Buffer.from(name, "latin1").toString("utf8");
      if (fixed && !fixed.includes("\ufffd")) {
        name = fixed.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.\.+/g, ".");
      }
    } catch (_e) {
      // Fallback to raw basename
    }
    cb(null, name);
  },
});
const uploadDossierDocs = multer({
  storage: dossierDocStorage,
  fileFilter: safeFileFilter,
  limits: { fileSize: 1024 * 1024 * 1024 },
});

const dossierThumbnailStorage = multer.diskStorage({
  destination: function (_req, _file, cb) {
    const fullDir = path.join(process.cwd(), "public/uploads/thumbnails");
    if (!fs.existsSync(fullDir)) {
      fs.mkdirSync(fullDir, { recursive: true });
    }
    cb(null, fullDir);
  },
  filename: function (_req, file, cb) {
    const rawExt = path.extname(file.originalname) || ".jpg";
    const ext = DANGEROUS_FILE_EXTENSIONS.test(rawExt) ? ".jpg" : rawExt;
    const name = `dossier-thumb-${Date.now()}-${Math.random().toString(36).substring(2, 7)}${ext}`;
    cb(null, name);
  },
});
const uploadDossierThumbnail = multer({
  storage: dossierThumbnailStorage,
  fileFilter: safeFileFilter,
  limits: { fileSize: 15 * 1024 * 1024 },
});

const researchStorage = multer.diskStorage({
  destination: function (_req, _file, cb) {
    const fullDir = path.join(process.cwd(), "public/uploads/research");
    if (!fs.existsSync(fullDir)) {
      fs.mkdirSync(fullDir, { recursive: true });
    }
    cb(null, fullDir);
  },
  filename: function (_req, file, cb) {
    let name = path.basename(file.originalname);
    try {
      const fixed = Buffer.from(name, "latin1").toString("utf8");
      if (fixed && !fixed.includes("\ufffd")) {
        name = fixed;
      }
    } catch (_e) {
      // Fallback
    }
    const clean = name.replace(/[^a-zA-Z0-9.-]/g, "_");
    cb(null, `${Date.now()}_${clean}`);
  },
});
const uploadResearchFile = multer({
  storage: researchStorage,
  fileFilter: safeFileFilter,
  limits: { fileSize: 100 * 1024 * 1024 },
});

const chunkStorage = multer.diskStorage({
  destination: function (req, _file, cb) {
    const uploadId = (req.body && req.body.uploadId) || (req.headers["x-upload-id"] as string) || "default";
    const cleanId = String(uploadId).replace(/[^a-zA-Z0-9_-]/g, "_");
    const tempDir = path.join(process.cwd(), "data/temp_chunks", cleanId);
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
    cb(null, tempDir);
  },
  filename: function (req, _file, cb) {
    const chunkIndex = (req.body && req.body.chunkIndex) || (req.headers["x-chunk-index"] as string) || "0";
    const cleanIndex = String(chunkIndex).padStart(6, "0");
    cb(null, `chunk_${cleanIndex}.part`);
  },
});
const uploadChunkMulter = multer({
  storage: chunkStorage,
  limits: { fileSize: 600 * 1024 * 1024 },
});

function syncFileAcrossUploadDirs(relPathOrAbsPath: string) {
  try {
    let relPath = relPathOrAbsPath;
    const pubRoot = path.join(process.cwd(), "public");
    const distRoot = path.join(process.cwd(), "dist");

    if (path.isAbsolute(relPath)) {
      if (relPath.startsWith(pubRoot)) {
        relPath = path.relative(pubRoot, relPath);
      } else if (relPath.startsWith(distRoot)) {
        relPath = path.relative(distRoot, relPath);
      } else {
        relPath = path.relative(process.cwd(), relPath);
        if (relPath.startsWith("public" + path.sep)) {
          relPath = relPath.substring("public".length + 1);
        } else if (relPath.startsWith("dist" + path.sep)) {
          relPath = relPath.substring("dist".length + 1);
        }
      }
    } else {
      if (relPath.startsWith("public" + path.sep)) {
        relPath = relPath.substring("public".length + 1);
      } else if (relPath.startsWith("dist" + path.sep)) {
        relPath = relPath.substring("dist".length + 1);
      }
    }

    if (!relPath.startsWith("uploads")) {
      relPath = path.join("uploads", relPath);
    }

    const pubDest = path.join(pubRoot, relPath);
    const distDest = path.join(distRoot, relPath);

    const isSameUnderlyingFile = (a: string, b: string): boolean => {
      try {
        if (!fs.existsSync(a) || !fs.existsSync(b)) return false;
        const statA = fs.statSync(a);
        const statB = fs.statSync(b);
        return statA.dev === statB.dev && statA.ino === statB.ino;
      } catch {
        return false;
      }
    };

    const safeMirrorFile = (srcFile: string, dstFile: string) => {
      const dstDir = path.dirname(dstFile);
      if (!fs.existsSync(dstDir)) {
        fs.mkdirSync(dstDir, { recursive: true, mode: 0o755 });
      }
      // Never copy a file onto itself (e.g. when public/uploads/videos and dist/uploads/videos are bind-mounted to the same disk path)
      if (isSameUnderlyingFile(srcFile, dstFile)) {
        try {
          fs.chmodSync(srcFile, 0o644);
        } catch (_e) {
          // ignore
        }
        return;
      }
      fs.copyFileSync(srcFile, dstFile);
      try {
        fs.chmodSync(srcFile, 0o644);
        fs.chmodSync(dstFile, 0o644);
      } catch (_e) {
        // Ignore permission errors in restricted filesystem environments
      }
    };

    if (fs.existsSync(pubDest)) {
      safeMirrorFile(pubDest, distDest);
    } else if (fs.existsSync(distDest)) {
      safeMirrorFile(distDest, pubDest);
    }
  } catch (err) {
    console.error("Error in syncFileAcrossUploadDirs:", err);
  }
}

function mirrorUploadToDist(subpath: string) {
  syncFileAcrossUploadDirs(subpath);
}

function extractCity(address?: string): string {
  if (!address || !address.trim()) return "Steenwijk";
  const trimmed = address.trim();
  if (trimmed.includes(",")) {
    const parts = trimmed.split(",").map((p) => p.trim()).filter(Boolean);
    const lastPart = parts[parts.length - 1];
    const cleanCity = lastPart.replace(/^\s*\d{4}\s?[A-Za-z]{2}\s+/, "").trim();
    if (cleanCity) return cleanCity;
  }
  const postalMatch = trimmed.match(/\b\d{4}\s?[A-Za-z]{2}\s+(.+)$/);
  if (postalMatch && postalMatch[1]) {
    return postalMatch[1].trim();
  }
  if (!/\d/.test(trimmed)) {
    return trimmed;
  }
  const lastWord = trimmed.split(/\s+/).pop();
  if (lastWord && isNaN(Number(lastWord))) {
    return lastWord;
  }
  return trimmed;
}

async function startServer() {
  // Initialize robust SQLite storage and run migrations from db.json if first time
  await initDatabase();
  console.log("[STORAGE] SQLite database geïnitialiseerd (WAL & atomic persistence geactiveerd).");

  try {
    initSsoService();
  } catch (ssoErr) {
    console.warn("[SSO] Kon RS256 sleutelpaar niet vooraf initialiseren:", ssoErr);
  }

  try {
    await initDefaultOrganizationDocs();
    console.log("[DOCUMENTS] Bestuurs- en organisatiedocumenten geverifieerd op schijf.");
  } catch (initDocErr) {
    console.warn("[DOCUMENTS] Kon standaard bestuursdocumenten niet voor-initialiseren:", initDocErr);
  }

  // Global Process Error Resilience
  process.on("uncaughtException", (err: any) => {
    console.error("[SERVER UNCAUGHT EXCEPTION PREVENTED CRASH]", err?.message || err);
  });
  process.on("unhandledRejection", (reason: any) => {
    console.error("[SERVER UNHANDLED REJECTION PREVENTED CRASH]", reason?.message || reason);
  });

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  app.disable("x-powered-by");
  // Trust first proxy hop (Nginx reverse proxy / Cloud Run) without permissive spoofing
  app.set("trust proxy", 1);
  initAntiSpamSecret(JWT_SECRET);

  const realIpKeyGenerator = (req: any) => ipKeyGenerator(getClientIp(req));

  // Globale API Overbelasting- & DDoS-bescherming
  const apiFloodLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) =>
      req.originalUrl === "/api/stripe/webhook" || req.originalUrl.startsWith("/api/partner/"),
    message: {
      error: "Te veel verzoeken in een kort tijdsbestek. Wacht een moment en probeer het opnieuw.",
      code: "GLOBAL_RATE_LIMIT_EXCEEDED",
    },
  });
  app.use("/api", apiFloodLimiter);

  // Essential Defense-in-Depth HTTP Security Headers
  app.use((req: any, res: any, next: any) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-XSS-Protection", "1; mode=block");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=*");
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
    if (
      process.env.NODE_ENV === "production" ||
      req.secure ||
      forwardedProto.split(",")[0]?.trim() === "https"
    ) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    if (!res.getHeader("X-Frame-Options")) {
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
    }
    next();
  });

  // Gzip/Brotli compression middleware
  app.use(
    compression({
      threshold: 1024,
      filter: (req, res) => {
        if (req.headers["x-no-compression"]) return false;
        return compression.filter(req, res);
      },
    })
  );

  // Support raw body for Stripe webhook and partner federation HMAC signature verification
  app.use((req: any, res, next) => {
    if (req.originalUrl === "/api/stripe/webhook") {
      next();
    } else {
      express.json({
        limit: "50mb",
        verify: (verifyReq: any, _res, buf) => {
          verifyReq.rawBody = buf;
        },
      })(req, res, next);
    }
  });

  // Global upload sync middleware
  app.use((req: any, res: any, next: any) => {
    res.on("finish", () => {
      try {
        if (req.file && req.file.path) {
          syncFileAcrossUploadDirs(req.file.path);
        }
        if (req.files) {
          if (Array.isArray(req.files)) {
            for (const f of req.files) {
              if (f.path) syncFileAcrossUploadDirs(f.path);
            }
          } else if (typeof req.files === "object") {
            for (const key of Object.keys(req.files)) {
              const fileList = req.files[key];
              if (Array.isArray(fileList)) {
                for (const f of fileList) {
                  if (f.path) syncFileAcrossUploadDirs(f.path);
                }
              }
            }
          }
        }
      } catch (err) {
        console.error("Auto upload sync error:", err);
      }
    });
    next();
  });

  // Explicitly serve uploaded assets from BOTH public/uploads AND dist/uploads
  const uploadsPath = path.join(process.cwd(), "public", "uploads");
  const distUploadsPath = path.join(process.cwd(), "dist", "uploads");

  // Recursive sync of all upload folders on server startup
  try {
    const syncRecursive = (srcDir: string, destDir: string) => {
      if (!fs.existsSync(srcDir)) return;
      if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true, mode: 0o755 });
      }
      try {
        fs.chmodSync(destDir, 0o755);
      } catch (_e) {
        // Ignore permission errors
      }

      const items = fs.readdirSync(srcDir, { withFileTypes: true });
      for (const item of items) {
        const srcItem = path.join(srcDir, item.name);
        const destItem = path.join(destDir, item.name);

        if (item.isDirectory()) {
          syncRecursive(srcItem, destItem);
        } else if (item.isFile()) {
          if (!fs.existsSync(destItem)) {
            try {
              fs.copyFileSync(srcItem, destItem);
            } catch (_e) {
              // Ignore file copy errors
            }
          }
          try {
            fs.chmodSync(srcItem, 0o644);
            if (fs.existsSync(destItem)) {
              fs.chmodSync(destItem, 0o644);
            }
          } catch (_e) {
            // Ignore permission errors
          }
        }
      }
    };

    if (fs.existsSync(uploadsPath)) {
      let sameUploadDir = false;
      if (fs.existsSync(distUploadsPath)) {
        try {
          const statPub = fs.statSync(uploadsPath);
          const statDist = fs.statSync(distUploadsPath);
          sameUploadDir = statPub.dev === statDist.dev && statPub.ino === statDist.ino;
        } catch {
          sameUploadDir = false;
        }
      }
      if (!sameUploadDir) {
        syncRecursive(uploadsPath, distUploadsPath);
        if (fs.existsSync(distUploadsPath)) {
          syncRecursive(distUploadsPath, uploadsPath);
        }
      }
    }
  } catch (e) {
    console.error("Startup upload sync error:", e);
  }

  const DATAPRODUCT_SANDBOX_CSP =
    "sandbox allow-scripts allow-forms allow-popups; default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'";

  const staticUploadsOptions = {
    maxAge: 31536000 * 1000,
    dotfiles: "deny" as const,
    setHeaders: (res: any, filePath: string) => {
      const lower = filePath.toLowerCase();
      if (lower.endsWith(".html") || lower.endsWith(".htm")) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Frame-Options", "SAMEORIGIN");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy", DATAPRODUCT_SANDBOX_CSP);
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (lower.endsWith(".pdf")) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", "inline");
      } else if (lower.endsWith(".vtt")) {
        res.setHeader("Content-Type", "text/vtt; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=3600");
      } else if (/\.(jpg|jpeg|png|webp|avif|svg|gif|ico|woff2?|mp4|webm|mp3|m4a)$/i.test(lower)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
      }
    },
  };

  // Centralized Auth & RBAC middleware
  const {
    requireAuth,
    requireAdmin,
    requireTreasurerOrAdmin,
    requireSecretaryOrAdmin,
    requireChairmanOrAdmin,
    requireBoardOrAdmin,
    requireVolunteerOrAdmin,
    requireKeyUserOrAdmin,
    requireCouncilOrAdmin,
    optionalAuth,
  } = createAuthMiddleware({ getDb, jwtSecret: JWT_SECRET });

  // Feature-flag middlewares
  const requirePodcastsEnabled = (_req: any, res: any, next: any) => {
    if (!getFeatureFlags().podcasts) {
      return res.status(403).json({
        error: "Podcastmodule is uitgeschakeld via .env (ENABLE_PODCASTS=0).",
        code: "MODULE_DISABLED",
      });
    }
    next();
  };

  const requireNewsletterEnabled = (_req: any, res: any, next: any) => {
    if (!getFeatureFlags().newsletter) {
      return res.status(403).json({
        error: "Nieuwsbrief- & mailingmodule is uitgeschakeld via .env (ENABLE_NEWSLETTER=0).",
        code: "MODULE_DISABLED",
      });
    }
    next();
  };

  const requireSsoEnabled = (_req: any, res: any, next: any) => {
    if (!getFeatureFlags().ssoDataproducts) {
      return res.status(403).json({
        error: "SSO & Dataproducten module is uitgeschakeld via .env (ENABLE_SSO_DATAPRODUCTS=0).",
        code: "MODULE_DISABLED",
      });
    }
    next();
  };

  const requireCouncilAuditEnabled = (_req: any, res: any, next: any) => {
    if (!getFeatureFlags().councilAuditLogs) {
      return res.status(403).json({
        error: "Raadsarchief Auditlogs module is uitgeschakeld via .env (ENABLE_COUNCIL_AUDIT_LOGS=0).",
        code: "MODULE_DISABLED",
      });
    }
    next();
  };

  // Shared rate limiters (bound to verified real client IP)
  const captchaChallengeLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel beveiligingscontroles opgevraagd vanaf dit IP-adres. Wacht enkele minuten.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const belafspraakLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 3,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error:
        "U heeft te veel belafspraken aangevraagd vanaf dit IP-adres in een kort tijdsbestek. Probeer het over een uur opnieuw.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const contactLimiter = rateLimit({
    windowMs: 30 * 60 * 1000,
    max: 5,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "U heeft te veel berichten verstuurd. Probeer het later opnieuw.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const articleErrorLimiter = rateLimit({
    windowMs: 30 * 60 * 1000,
    max: 3,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "U heeft te veel foutmeldingen ingediend vanaf dit IP-adres. Probeer het over 30 minuten opnieuw.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    skipSuccessfulRequests: true,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error:
        "Te veel mislukte inlogpogingen vanaf dit IP-adres. Wacht 15 minuten voordat u het opnieuw probeert.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const forgotPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error:
        "Te veel verzoeken voor wachtwoordherstel vanaf dit IP-adres. Probeer het over 15 minuten opnieuw.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error:
        "U heeft te veel registraties uitgevoerd vanaf dit IP-adres in een kort tijdsbestek. Probeer het over een uur opnieuw.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const newsletterLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 10,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel aanmeldingen vanaf dit IP-adres. Probeer het later opnieuw.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  // Shared domain helpers injected into routers
  function computeMembershipDetails(user: any) {
    if (!user) {
      return {
        isFullMember: false,
        isLid: false,
        membershipState: "unpaid" as const,
        hoursRemaining24h: 24,
        activatedAt: null,
        membershipNotice: "Geen gebruiker gevonden",
      };
    }

    const isAdmin = user.role === "admin";
    const isTreasurer = user.role === "penningmeester";
    const isExempt = user.billingStatus === "exempt" || isAdmin || isTreasurer;
    const isPaid = user.billingStatus === "paid" || isExempt;

    if (isAdmin || isTreasurer) {
      return {
        isFullMember: true,
        isLid: true,
        membershipState: "active" as const,
        hoursRemaining24h: 0,
        activatedAt: user.createdAt || new Date().toISOString(),
        membershipNotice: isTreasurer
          ? "Penningmeester / bestuursaccount met volledige toegang"
          : "Beheerdersaccount met volledige toegang",
      };
    }

    if (!isPaid) {
      return {
        isFullMember: false,
        isLid: false,
        membershipState: "unpaid" as const,
        hoursRemaining24h: 24,
        activatedAt: null,
        membershipNotice: "Contributie nog niet voldaan",
      };
    }

    const regTime = new Date(user.paidAt || user.createdAt || Date.now()).getTime();
    const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
    const elapsedMs = Date.now() - regTime;
    const is24hPassed = elapsedMs >= TWENTY_FOUR_HOURS_MS;
    const remainingMs = Math.max(0, TWENTY_FOUR_HOURS_MS - elapsedMs);
    const hoursRemaining = Math.ceil(remainingMs / (60 * 60 * 1000));
    const activatedAt = new Date(regTime + TWENTY_FOUR_HOURS_MS).toISOString();

    if (is24hPassed) {
      return {
        isFullMember: true,
        isLid: true,
        membershipState: "active" as const,
        hoursRemaining24h: 0,
        activatedAt,
        membershipNotice: "Volwaardig lid met volledige toegang",
      };
    }

    return {
      isFullMember: false,
      isLid: false,
      membershipState: "pending_24h" as const,
      hoursRemaining24h: hoursRemaining,
      activatedAt,
      membershipNotice: `Lidmaatschap in verwerking. Volledige toegang als lid (inclusief stemrecht) is actief over ${hoursRemaining} uur (24 uur na registratie/afrekenen).`,
    };
  }

  function getSafeUserWithMembership(user: any) {
    const {
      password: _password,
      failedLoginAttempts: _failedLoginAttempts,
      lockoutUntil: _lockoutUntil,
      resetToken: _resetToken,
      resetPasswordToken: _resetPasswordToken,
      twoFactorSecret: _twoFactorSecret,
      twoFactorPendingSecret: _twoFactorPendingSecret,
      twoFactorRecoveryCodes,
      twoFactorLastUsedStep: _twoFactorLastUsedStep,
      ...safeUser
    } = user;
    const memDetails = computeMembershipDetails(user);
    const resolvedEmail = safeUser.email || (safeUser.username?.includes("@") ? safeUser.username : "");
    const newsletterSubscribed =
      safeUser.newsletterSubscribed !== undefined ? Boolean(safeUser.newsletterSubscribed) : true;
    const twoFactorEligible = isRoleEligibleForTwoFactor(user.role);
    const twoFactorEnabled = isTwoFactorActiveForUser(user);
    const twoFactorRecoveryCodesRemaining = Array.isArray(twoFactorRecoveryCodes)
      ? twoFactorRecoveryCodes.length
      : 0;

    return {
      ...safeUser,
      email: resolvedEmail,
      newsletterSubscribed,
      municipality: "steenwijkerland",
      billingStatus: safeUser.billingStatus || (safeUser.role === "admin" ? "exempt" : "paid"),
      isFullMember: memDetails.isFullMember,
      isLid: memDetails.isLid,
      membershipState: memDetails.membershipState,
      hoursRemaining24h: memDetails.hoursRemaining24h,
      activatedAt: memDetails.activatedAt,
      membershipNotice: memDetails.membershipNotice,
      twoFactorEligible,
      twoFactorEnabled,
      twoFactorEnabledAt: twoFactorEnabled ? user.twoFactorEnabledAt || null : null,
      twoFactorRecoveryCodesRemaining: twoFactorEnabled ? twoFactorRecoveryCodesRemaining : 0,
    };
  }

  function getUnsubscribeToken(email: string): string {
    return crypto
      .createHmac("sha256", JWT_SECRET)
      .update(`osl-unsub-v2|${email.trim().toLowerCase()}`)
      .digest("hex")
      .substring(0, 32);
  }

  function getActiveNewsletterRecipients(
    db: any
  ): Array<{ email: string; name: string; type: "member" | "external"; id: string }> {
    const map = new Map<string, { email: string; name: string; type: "member" | "external"; id: string }>();

    if (Array.isArray(db.users)) {
      db.users.forEach((u: any) => {
        const isSubscribed =
          u.newsletterSubscribed !== false &&
          u.newsletterSubscribed !== "false" &&
          u.newsletterSubscribed !== 0;
        if (isSubscribed && u.isActive !== false && !u.processingRestricted) {
          const rawEmail =
            (u.email && typeof u.email === "string" && u.email.trim()) ||
            (u.username?.includes("@") ? u.username.trim() : "");
          if (rawEmail && rawEmail.includes("@")) {
            const lower = rawEmail.toLowerCase();
            map.set(lower, {
              email: rawEmail,
              name: u.fullName || u.username,
              type: "member",
              id: String(u.id || lower),
            });
          }
        }
      });
    }

    if (Array.isArray(db.newsletterSubscribers)) {
      db.newsletterSubscribers.forEach((s: any) => {
        if (!s.unsubscribedAt && s.email && s.email.includes("@")) {
          const lower = s.email.trim().toLowerCase();
          if (!map.has(lower)) {
            map.set(lower, {
              email: s.email.trim(),
              name: s.name || "",
              type: "external",
              id: String(s.id || lower),
            });
          }
        }
      });
    }

    return Array.from(map.values());
  }

  function checkAndUpdateExpiredBelafspraken(db: any): boolean {
    if (!db.belafspraken || !Array.isArray(db.belafspraken)) {
      db.belafspraken = [];
      return false;
    }
    const now = Date.now();
    let changed = false;

    for (const item of db.belafspraken) {
      if (item.status === "ingepland") {
        let endMs = 0;
        if (item.endDateTime) {
          endMs = new Date(item.endDateTime).getTime();
        } else if (item.datum && item.eindTijd) {
          endMs = new Date(`${item.datum}T${item.eindTijd}:00`).getTime();
        }

        if (endMs > 0 && !isNaN(endMs) && now > endMs + 30 * 60 * 1000) {
          item.status = "niet afgehandeld";
          item.handledAt = new Date().toISOString();
          item.handledBy = "Systeem (automatisch >30 min na eindtijd)";
          changed = true;
        }
      }
    }

    if (changed) {
      saveDb(db);
    }
    return changed;
  }

  // Assemble typed dependency context and register all 18 modular domain routers
  const routeContext: ServerRouteContext = {
    getDb,
    saveDb,
    jwtSecret: JWT_SECRET,
    dbFile: DB_FILE,
    appDir,
    getSafeSharp,
    getStripe,
    getEmailTransporter,
    resolveRequestOrigin,
    sendTransactionalEmail,
    sendEmailViaSMTP,
    execPromise,
    upload,
    privateDocumentUpload,
    uploadDossierDocs,
    uploadDossierThumbnail,
    uploadResearchFile,
    uploadChunkMulter,
    syncFileAcrossUploadDirs,
    mirrorUploadToDist,
    uploadsPath,
    distUploadsPath,
    staticUploadsOptions,
    dataproductSandboxCsp: DATAPRODUCT_SANDBOX_CSP,
    requireAuth,
    requireAdmin,
    requireTreasurerOrAdmin,
    requireSecretaryOrAdmin,
    requireChairmanOrAdmin,
    requireBoardOrAdmin,
    requireVolunteerOrAdmin,
    requireKeyUserOrAdmin,
    requireCouncilOrAdmin,
    optionalAuth,
    requirePodcastsEnabled,
    requireNewsletterEnabled,
    requireSsoEnabled,
    requireCouncilAuditEnabled,
    realIpKeyGenerator,
    captchaChallengeLimiter,
    belafspraakLimiter,
    contactLimiter,
    articleErrorLimiter,
    loginLimiter,
    forgotPasswordLimiter,
    registerLimiter,
    newsletterLimiter,
    computeMembershipDetails,
    getSafeUserWithMembership,
    getUnsubscribeToken,
    getActiveNewsletterRecipients,
    extractCity,
    checkAndUpdateExpiredBelafspraken,
    getLastCacheClearedTime: () => lastCacheClearedTime,
    setLastCacheClearedTime: (ts) => {
      lastCacheClearedTime = ts;
    },
    getLastSystemSyncTime: () => lastSystemSyncTime,
    setLastSystemSyncTime: (ts) => {
      lastSystemSyncTime = ts;
    },
  };

  registerAllDomainRoutes(app, routeContext);

  // Explicit 404 handler for unhandled /api requests so they NEVER fall through to Vite / SPA index.html
  app.use("/api", (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });

  // Global error handler for API requests
  app.use((err: any, req: any, res: any, next: any) => {
    console.error("Server error on", req.method, req.originalUrl, err);
    if (req.originalUrl && req.originalUrl.startsWith("/api")) {
      return res.status(500).json({ error: err?.message || "Interne serverfout" });
    }
    next(err);
  });

  // Helper function to serve HTML with server-side injected OpenGraph, SEO tags & In-Memory Public Snapshot
  const renderHtmlWithSeo = (req: express.Request, res: express.Response, rawHtml: string) => {
    try {
      const forwardedHost = req.get("x-forwarded-host");
      const reqHost = req.get("host");
      const host = forwardedHost || reqHost || "onafhankelijksteenwijkerland.nl";
      const snap = getPublicSiteSnapshot(getDb);
      const urlKey = `${host}::${req.originalUrl || req.url}::${snap.version}`;

      const cachedPage = getCachedHtmlPage(urlKey);
      if (cachedPage) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("ETag", cachedPage.etag);
        res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=600");
        if (req.headers["if-none-match"] === cachedPage.etag) {
          return res.status(304).end();
        }
        return res.send(cachedPage.html);
      }

      const db = getDb();
      const meta = getPageMetadata(req.originalUrl || req.url, host, db);
      let enhancedHtml = injectMetadataIntoHtml(rawHtml, meta);

      if (snap.inlineBootstrapScript && !enhancedHtml.includes("__INITIAL_PUBLIC_SNAPSHOT__")) {
        enhancedHtml = enhancedHtml.replace("</head>", `${snap.inlineBootstrapScript}\n  </head>`);
      }

      const pageEtag = `"html-${snap.version}-${Buffer.from(req.originalUrl || "/").toString("base64").slice(0, 12)}"`;
      setCachedHtmlPage(urlKey, enhancedHtml, pageEtag);

      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("ETag", pageEtag);
      res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=600");
      return res.send(enhancedHtml);
    } catch (err) {
      console.error("Fout bij renderen van SEO metadata:", err);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.send(rawHtml);
    }
  };

  // Explicitly block direct HTTP access to private server-side data, backups, scripts, databases, and secrets
  app.use((req, res, next) => {
    const rawPath = (req.path || "").toLowerCase();
    const isBlockedPrivatePath =
      rawPath === "/data" ||
      rawPath.startsWith("/data/") ||
      rawPath === "/backups" ||
      rawPath.startsWith("/backups/") ||
      rawPath === "/scripts" ||
      rawPath.startsWith("/scripts/") ||
      rawPath.startsWith("/.council_vault") ||
      rawPath.startsWith("/.env") ||
      rawPath.startsWith("/.git") ||
      rawPath.startsWith("/.vault_master") ||
      rawPath === "/cookies.txt" ||
      rawPath === "/db.json" ||
      rawPath.includes("metadata_master") ||
      /\.(sqlite|sqlite-wal|sqlite-shm|sqlite-journal|db|env|key)$/i.test(rawPath);
    if (isBlockedPrivatePath) {
      return res.status(404).json({ error: "Niet gevonden" });
    }
    return next();
  });

  // Dynamic white-label PWA Web App Manifest & PNG/SVG icons (active in both dev & production)
  const serveDynamicManifest = (_req: express.Request, res: express.Response) => {
    try {
      const manifest = buildDynamicPwaManifest();
      res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      return res.status(200).send(JSON.stringify(manifest, null, 2));
    } catch (err) {
      console.error("[PWA] Fout bij genereren dynamisch manifest:", err);
      return res.status(500).json({ error: "Kon PWA manifest niet genereren" });
    }
  };
  app.get("/manifest.webmanifest", serveDynamicManifest);
  app.get("/manifest.json", serveDynamicManifest);

  const registerDynamicPwaIconRoute = (routePath: string, variant: PwaIconVariant) => {
    app.get(routePath, async (_req, res, next) => {
      try {
        const rendered = await renderDynamicPwaIconPng(variant);
        if (!rendered) return next();
        res.setHeader("Content-Type", rendered.contentType);
        res.setHeader("Cache-Control", "public, max-age=300, must-revalidate");
        return res.status(200).send(rendered.buffer);
      } catch (err) {
        console.error(`[PWA] Fout bij genereren icoon (${variant}):`, err);
        return next();
      }
    });
  };

  registerDynamicPwaIconRoute("/pwa-192x192.png", "192");
  registerDynamicPwaIconRoute("/pwa-512x512.png", "512");
  registerDynamicPwaIconRoute("/pwa-maskable-512x512.png", "maskable-512");
  registerDynamicPwaIconRoute("/apple-touch-icon.png", "apple-180");
  registerDynamicPwaIconRoute("/favicon-32x32.png", "favicon-32");

  app.get("/icon.svg", async (_req, res, next) => {
    try {
      const rendered = await renderDynamicPwaIconSvg();
      res.setHeader("Content-Type", rendered.contentType);
      res.setHeader("Cache-Control", "public, max-age=300, must-revalidate");
      return res.status(200).send(rendered.buffer);
    } catch (err) {
      console.error("[PWA] Fout bij genereren SVG icoon:", err);
      return next();
    }
  });

  // Vite middleware for development vs static production serving with SSR meta tags
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        fs: {
          deny: [
            ".env",
            ".env.*",
            "*.sqlite*",
            "*.db",
            "data/**",
            "backups/**",
            "scripts/**",
            ".council_vault/**",
          ],
        },
        watch: {
          followSymlinks: false,
          ignored: [
            "**/uploads/**",
            "**/public/uploads/**",
            "**/dist/uploads/**",
            "**/data/**",
            "**/*.sqlite*",
            "**/node_modules/**",
            "**/.git/**",
          ],
        },
      },
      appType: "custom",
    });
    app.use(vite.middlewares);

    app.get("*all", async (req, res, next) => {
      try {
        const url = req.originalUrl;
        const pathname = (req.path || url.split("?")[0] || "").toLowerCase();
        const isStaticAsset =
          /\.(js|mjs|cjs|css|png|jpg|jpeg|gif|svg|ico|webp|woff2?|map|json|txt|pdf|mp4)$/i.test(pathname);
        if (
          pathname.startsWith("/api") ||
          pathname.startsWith("/uploads") ||
          pathname.startsWith("/assets") ||
          isStaticAsset
        ) {
          return next();
        }
        const templatePath = path.join(process.cwd(), "index.html");
        let template = fs.readFileSync(templatePath, "utf-8");
        template = await vite.transformIndexHtml(url, template);
        return renderHtmlWithSeo(req, res, template);
      } catch (e) {
        return next(e);
      }
    });
  } else {
    const possibleDistDirs = [
      path.join(process.cwd(), "dist"),
      path.resolve(appDir),
      path.resolve(appDir, "dist"),
      path.resolve(appDir, "..", "dist"),
    ];
    const distPath =
      possibleDistDirs.find((dir) => fs.existsSync(path.join(dir, "index.html"))) ||
      path.join(process.cwd(), "dist");
    const indexHtmlPath = path.join(distPath, "index.html");
    let cachedIndexHtml = "";
    let cachedIndexMtime = 0;
    if (fs.existsSync(indexHtmlPath)) {
      cachedIndexHtml = fs.readFileSync(indexHtmlPath, "utf-8");
      cachedIndexMtime = fs.statSync(indexHtmlPath).mtimeMs;
      console.log(`[PRODUCTION STATIC] Statische bestanden worden geserveerd vanuit: ${distPath}`);
    } else {
      console.warn(
        `[PRODUCTION STATIC WAARSCHUWING] Geen index.html gevonden in ${distPath}! Voer 'npm run build' uit.`
      );
    }

    app.use(
      express.static(distPath, {
        index: false,
        maxAge: "365d",
        setHeaders: (res, filePath) => {
          const lower = filePath.toLowerCase();
          if (
            lower.endsWith("sw.js") ||
            lower.endsWith("registersw.js") ||
            lower.endsWith("manifest.webmanifest") ||
            lower.endsWith("manifest.json")
          ) {
            res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
            res.setHeader("Pragma", "no-cache");
            res.setHeader("Expires", "0");
          } else if (filePath.includes("/assets/") || filePath.includes("/thumbnails/")) {
            res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
          } else if (/\.(jpg|jpeg|png|webp|svg|ico|woff2?)$/i.test(filePath)) {
            res.setHeader(
              "Cache-Control",
              "public, max-age=2592000, s-maxage=31536000, stale-while-revalidate=86400"
            );
          }
        },
      })
    );

    app.get("*all", (req, res) => {
      const pathname = (req.path || req.originalUrl.split("?")[0] || "").toLowerCase();
      const isStaticAsset =
        /\.(js|mjs|cjs|css|png|jpg|jpeg|gif|svg|ico|webp|woff2?|map|json|txt|pdf|mp4)$/i.test(pathname);
      if (
        pathname.startsWith("/api") ||
        pathname.startsWith("/uploads") ||
        pathname.startsWith("/assets") ||
        isStaticAsset
      ) {
        return res.status(404).send("Bestand niet gevonden");
      }

      if (!cachedIndexHtml && fs.existsSync(indexHtmlPath)) {
        cachedIndexHtml = fs.readFileSync(indexHtmlPath, "utf-8");
        cachedIndexMtime = fs.statSync(indexHtmlPath).mtimeMs;
      } else if (cachedIndexHtml && fs.existsSync(indexHtmlPath)) {
        try {
          const stat = fs.statSync(indexHtmlPath);
          if (stat.mtimeMs !== cachedIndexMtime) {
            cachedIndexHtml = fs.readFileSync(indexHtmlPath, "utf-8");
            cachedIndexMtime = stat.mtimeMs;
          }
        } catch (_e) {
          // keep cachedIndexHtml
        }
      }

      const html = cachedIndexHtml;
      if (!html) {
        console.error(
          `[SERVER FOUT] dist/index.html niet gevonden op ${indexHtmlPath}. Heb je 'npm run build' uitgevoerd?`
        );
        return res.status(500).send(`
          <!DOCTYPE html>
          <html lang="nl">
          <head>
            <meta charset="utf-8">
            <title>Onafhankelijk Steenwijkerland (OSL) - Build vereist</title>
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <style>
              body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #f8fafc; padding: 40px 20px; display: flex; align-items: center; justify-content: center; min-height: 80vh; }
              .box { max-width: 580px; width: 100%; background: #1e293b; border: 1px solid rgba(251, 191, 36, 0.3); border-radius: 12px; padding: 32px; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.5); text-align: left; }
              h1 { color: #f59e0b; margin-top: 0; font-size: 22px; }
              p { color: #94a3b8; line-height: 1.6; font-size: 14px; }
              code { background: #0f172a; color: #38bdf8; padding: 3px 8px; border-radius: 4px; font-size: 13px; }
              pre { background: #0f172a; color: #4ade80; padding: 14px; border-radius: 6px; overflow-x: auto; font-size: 13px; line-height: 1.5; border: 1px solid #334155; }
            </style>
          </head>
          <body>
            <div class="box">
              <h1>Frontend nog niet gebouwd (Geen dist/index.html)</h1>
              <p>De Node backend server draait, maar de frontend productiebestanden ontbreken in de map <code>${distPath}</code>.</p>
              <p><strong>Oplossing:</strong> Voer op de Ubuntu server het volgende uit in de hoofdmap van het project:</p>
              <pre>npm run build\npm start</pre>
            </div>
          </body>
          </html>
        `);
      }
      return renderHtmlWithSeo(req, res, html);
    });
  }

  const httpServer = http.createServer(app);
  attachDeelpuntWebSocketServer(httpServer, { getDb, jwtSecret: JWT_SECRET });

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);

    // Warm up In-Memory Public Site Snapshot & pre-bake static video thumbnails on disk
    (async () => {
      try {
        const bootDb = getDb();
        const snap = buildPublicSiteSnapshot(bootDb, false);
        console.log(
          `[SNAPSHOT CACHE] In-memory PublicSiteSnapshot (${snap.version}) gereed met ${snap.fractieleden.length} fractieleden, ${snap.videos.length} video's en ${snap.newsSummaries.length} nieuwsberichten.`
        );
        const bakeRes = await prebakeAllVideoThumbnails(bootDb, false);
        console.log(
          `[THUMBNAIL PREBAKE] ${bakeRes.count} statische videothumbnails (.webp + .jpg) gecontroleerd/vooraf gegenereerd op schijf in ${bakeRes.durationMs}ms.`
        );
      } catch (warmErr) {
        console.warn("[SNAPSHOT WARMUP WARNING]:", warmErr);
      }
    })();

    // Automated 24-hour council agenda scraper for Steenwijkerland
    startDailyCouncilScraper();

    // Partner Federation initial sync + periodic 5-minute background sync (Events + Deelpunt)
    if (getConfiguredPartners().length > 0) {
      setTimeout(() => {
        pullAllPartnerEvents()
          .then((resSync) => {
            if (resSync.totalSynced > 0) invalidatePublicSiteSnapshot();
            console.log(
              `[FEDERATION] Initiële sync voltooid: ${resSync.totalSynced} partner-evenementen gesynchroniseerd.`
            );
          })
          .catch((err) => console.warn("[FEDERATION] Initiële sync waarschuwing:", err));

        pullAllPartnerDeelpuntDocuments()
          .then((dpSync) => {
            console.log(
              `[FEDERATION] Deelpunt initiële sync voltooid: ${dpSync.totalSynced} partner-documenten gesynchroniseerd.`
            );
          })
          .catch((err) => console.warn("[FEDERATION] Deelpunt sync waarschuwing:", err));
      }, 4000);

      setInterval(() => {
        pullAllPartnerEvents()
          .then((resSync) => {
            if (resSync.totalSynced > 0) invalidatePublicSiteSnapshot();
          })
          .catch(() => {});
        pullAllPartnerDeelpuntDocuments().catch(() => {});
      }, 5 * 60 * 1000);
    }

    // Auto-verify and sync server documents if disk contains unindexed files asynchronously
    (async () => {
      try {
        const diskStats = countPhysicalFilesOnDisk();
        const currentMeta = getRawMetadata();
        const knownBaseNames = new Set(
          currentMeta.map((m) => path.basename(m.bestandsnaam).toLowerCase().trim())
        );

        let hasUnindexed = false;
        const scanDirs = [
          path.join(process.cwd(), "public", "uploads", "documents"),
          path.join(process.cwd(), "dist", "uploads", "documents"),
        ].filter((d) => fs.existsSync(d));

        for (const sDir of scanDirs) {
          try {
            const entries = fs.readdirSync(sDir);
            for (const e of entries) {
              const lower = e.toLowerCase().trim();
              if (
                !lower.endsWith(".json") &&
                !lower.endsWith(".sqlite") &&
                !lower.endsWith(".csv") &&
                !lower.endsWith(".log") &&
                !lower.startsWith(".") &&
                !knownBaseNames.has(lower)
              ) {
                hasUnindexed = true;
                break;
              }
            }
            if (hasUnindexed) break;
          } catch (_e) {
            // ignore unindexed probe error
          }
        }

        if (hasUnindexed || diskStats.totalFiles > currentMeta.length) {
          console.log(
            `[DOCUMENTS AUTO-SYNC] Server heeft ongeïndexeerde fysieke documenten op schijf (${diskStats.totalFiles} bestanden). Automatische synchronisatie wordt gestart...`
          );
          const syncRes = await syncPhysicalFilesystemDocuments();
          console.log(`[DOCUMENTS AUTO-SYNC VOLTOOID]: ${syncRes.message}`);
        } else {
          console.log(
            `[DOCUMENTS STATUS] ${diskStats.totalFiles} bestanden op schijf, ${currentMeta.length} documenten in actieve metadata catalogus.`
          );
        }
      } catch (syncBootErr) {
        console.warn("[DOCUMENTS AUTO-SYNC WARNING]:", syncBootErr);
      }
    })();

    // Non-blocking background sync for Steenwijkerland LTA Toezeggingen after server boot
    setTimeout(async () => {
      try {
        console.log("[LTA AUTO-SYNC] Initialiseren van Steenwijkerland toezeggingen in achtergrond...");
        await syncSteenwijkerlandToezeggingen({ fetchFullDetails: false });
      } catch (ltaBootErr: any) {
        console.warn("[LTA AUTO-SYNC WARNING]:", ltaBootErr?.message || ltaBootErr);
      }
    }, 5000);

    // Schedule 6-hour recurring sync for LTA toezeggingen
    setInterval(async () => {
      try {
        console.log("[LTA INTERVAL SYNC] Periodieke synchronisatie van Steenwijkerland toezeggingen gestart...");
        await syncSteenwijkerlandToezeggingen({ fetchFullDetails: false });
      } catch (err: any) {
        console.warn("[LTA INTERVAL SYNC WARNING]:", err?.message || err);
      }
    }, 6 * 60 * 60 * 1000);

    // Daily non-destructive AVG Art. 9 data retention & log cleanup scheduler
    startAvgRetentionScheduler();
  });

  // Graceful shutdown: flush debounced SQLite & Vault writes before process exit
  let shutdownHandled = false;
  const handleGracefulShutdown = (signal: string) => {
    if (shutdownHandled) return;
    shutdownHandled = true;
    console.log(`[SERVER] ${signal} ontvangen — databases veilig wegschrijven naar schijf...`);
    flushAllDatabasesSync();
    process.exit(0);
  };
  process.once("SIGTERM", () => handleGracefulShutdown("SIGTERM"));
  process.once("SIGINT", () => handleGracefulShutdown("SIGINT"));
}

startServer();
