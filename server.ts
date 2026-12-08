import dns from "node:dns";
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // ignore
}

import dotenv from "dotenv";
dotenv.config();

import express from "express";
import compression from "compression";
import path from "path";
import fs from "fs";
import os from "os";
import { exec } from "child_process";
import util from "util";
import crypto from "crypto";
import nodemailer from "nodemailer";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import multer from "multer";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import AdmZip from "adm-zip";
import {
  initAntiSpamSecret,
  getClientIp,
  getPublicCaptchaConfig,
  issueBuiltinChallenge,
  verifyAntiSpamSubmission,
  countUrlsInText,
  isValidEmailStrict,
  isValidPhoneStrict,
  checkDuplicateSubmissionFlood,
} from "./src/server/antiSpamService.js";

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
import Stripe from "stripe";
import { createServer as createViteServer } from "vite";
import { BUURTKAART_43_WIJKEN, syncWijkenWithBuurtkaart, LEGACY_SLUG_MAP } from "./src/data/defaultWijken.js";
import { DEFAULT_FRACTIELEDEN } from "./src/data/fractieleden.js";
import { DEFAULT_SPEERPUNTEN } from "./src/data/defaultSpeerpunten.js";
import { hoofdstukken } from "./src/data/partijprogramma.js";
import {
  DEFAULT_LOGIN_BENEFITS,
  DEFAULT_LOGIN_SETTINGS,
  PRESET_LOGIN_IMAGES,
} from "./src/data/loginBenefits.js";
import {
  generateVideoThumbnailBuffer,
  invalidateVideoThumbnailCache,
  prebakeVideoThumbnailToDisk,
  prebakeAllVideoThumbnails,
  getPrebakedThumbnailStats,
} from "./src/server/videoThumbnailService.js";
import {
  getPublicSiteSnapshot,
  buildPublicSiteSnapshot,
  invalidatePublicSiteSnapshot,
  getCachedNewsArticleById,
  getCachedHtmlPage,
  setCachedHtmlPage,
  getServerCacheDiagnostics,
  forcePurgeAllCaches,
} from "./src/server/siteSnapshotCache.js";
import { getFeatureFlags } from "./src/server/featureFlags.js";
import {
  getOwnSiteIdentity,
  getConfiguredPartners,
  verifyFederationSignature,
  getMergedEvents,
  findMergedEventById,
  toPartnerEventExportPayload,
  upsertSyncedPartnerEvent,
  removeSyncedPartnerEvent,
  pullAllPartnerEvents,
  pushEventToAllPartners,
  upsertFederatedRemoteTicket,
  getFederatedRemoteTicketsForEvent,
  findFederatedRemoteTicketByCode,
  updateFederatedRemoteTicketCancellation,
  updateFederatedRemoteTicketScan,
  lookupTicketOnPartners,
  forwardScanDecisionToPartners,
  syncTicketUpsertToPartners,
  syncTicketCancelToPartners,
  getFederationStatusSummary,
  validatePartnerUrl,
} from "./src/server/partnerFederation.js";
import { LEGAL_DOCUMENTS } from "./src/data/legalDocuments.js";
import { getPageMetadata, injectMetadataIntoHtml } from "./src/server/metaGenerator.js";
import { generateNewsletterHtml, generateNewsletterText, prepareNewsletterForDispatch } from "./src/server/newsletterTemplate.js";
import {
  evaluateLocationRelease,
  extractCityFromAddress,
  generateTicketQRCodeBuffer,
  generateTicketQRCodeDataUrl,
  buildTicketEmailHtml,
} from "./src/server/ticketService.js";
import {
  ensureVapidKeys,
  savePushSubscription,
  removePushSubscription,
  sendPushNotificationToUser,
  notifyRaadslidForBelafspraak,
  notifyTopicAssigned,
  notifyAllDocumentsViewed,
  notifyMemberFeedbackSubmitted,
} from "./src/server/pushService.js";
import {
  initSsoService,
  getIssuerBaseUrl,
  getJwksResponse,
  isAllowedSsoOrigin,
  isAllowedRedirectUri,
  isKnownSsoClient,
  resolveSsoClientInfo,
  createAuthorizationCode,
  consumeAuthorizationCode,
  issueTokensForUser,
  verifyRefreshToken,
  revokeRefreshToken,
  verifySsoOrPortalAccessToken,
  recordSsoTelemetryEvent,
  getSsoAnalyticsSummary,
  resetSsoAnalytics,
  type SsoActorStatus,
  type SsoTelemetryEventType,
} from "./src/server/ssoService.js";
import {
  initDatabase,
  getDbFromSqlite,
  saveDbToSqlite,
  invalidateSqliteMemoryCache,
  persistSqlite,
  getSqliteFilePath,
  getUserDocumentFavorites,
  toggleUserDocumentFavorite,
  recordCouncilSearchLog,
  recordNavbarSearchLog,
  recordCouncilDocumentView,
  getCouncilSearchLogs,
  getNavbarSearchLogs,
  getCouncilDocumentViews,
  clearCouncilSearchLogs,
  clearNavbarSearchLogs,
  clearCouncilDocumentViews,
  anonymizeBelafspraakInVault,
  bulkAnonymizeOldBelafsprakenInVault,
  getVaultFilePath,
  saveVaultItem,
  recordPerformanceLog,
  getPerformanceLogs,
  getPerformanceStats,
  clearPerformanceLogs,
  exportPerformanceLogs,
} from "./src/server/sqliteDatabase.js";
import { executeCouncilSearch } from "./src/server/councilSearchService.js";
import {
  recordCouncilContribution,
  exportCouncilContributions,
  importCouncilContributions,
  hydrateTopicsWithContributions,
} from "./src/server/councilContributionVault.js";
import { normalizeSubdossier, WIJKEN_KERNEN_LIST } from "./src/server/taxonomyClassifier.js";
import { indexUploadedFile } from "./src/server/documentTextExtractor.js";
import {
  scrapeCouncilAgendas,
  clearUnassignedCouncilTopics,
  startDailyCouncilScraper,
  dismissTopicDiffAlert,
  dismissAllDiffAlerts,
} from "./src/server/councilScraperService.js";
import {
  getEventLoopLagMetrics,
  globalPdfWorkerPool,
} from "./src/server/workers/pdfWorkerPool.js";
import {
  getAllScraperHealth,
  resetScraperCircuitBreaker,
  isScraperCircuitOpen,
} from "./src/server/scraperContractValidator.js";
import {
  globalBackgroundJobQueue,
} from "./src/server/backgroundJobQueue.js";
import {
  getAllDossiers,
  slugify,
  getDossierGraph,
  createCustomDossier,
  updateDossier,
  deleteDossier,
  addDocumentToDossier,
  updateDocumentInDossier,
  removeDocumentFromDossier,
  linkDocumentsToDossier,
  createSubdossier,
  distributeDocumentsToSubdossier,
  deleteSubdossier,
  getAllCatalogDocuments,
  processUploadedCouncilDocuments,
  getRawNetworkGraph,
  processMetadataOrGraphUpload,
  getMissingCouncilDocuments,
  generateMissingDocumentsCsv,
  getSubdossierThumbnail,
  countPhysicalFilesOnDisk,
  syncPhysicalFilesystemDocuments,
  generateMasterMetadataCsv,
  getRawMetadata,
  distributeSteenwijkerlandDossiers,
  invalidateDossierCache,
  getScraperSourceBreakdown,
  getMetadataVersion,
} from "./src/server/dossierManager.js";
import {
  compileSupportDossierForTopic,
  resolveCouncilDocumentUrlByName,
} from "./src/server/supportDossierService.js";
import { buildCouncilTopicExportZip } from "./src/server/topicZipExportService.js";
import {
  recordPrivacySafeEngagement,
  getAdminContentAnalyticsReport,
  exportAdminContentAnalyticsCsv,
  clearAllContentAnalytics,
} from "./src/server/contentAnalyticsService.js";
import {
  ensureBestuurDocumentPdf,
  initDefaultOrganizationDocs,
} from "./src/server/organizationDocService.js";
import {
  runBulkClassification,
  startBulkClassificationInBackground,
  getBulkClassificationStatus,
  cancelBulkClassification,
  getDeadLetterQueue,
  getTotalDeadLetterCount,
  clearDeadLetterQueue,
  importExecutionLogText
} from "./src/server/bulkClassificationService.js";
import { enrichTopicWithStandpunten } from "./src/lib/standpuntMatcher.js";
import { scanTopicDocumentsAndMatchStandpunten } from "./src/server/standpuntScannerService.js";
import {
  isRoleEligibleForTwoFactor,
  isTwoFactorActiveForUser,
  generateTotpSecret,
  formatBase32SecretForDisplay,
  verifyTotpCode,
  buildOtpAuthUri,
  generateTwoFactorQrDataUrl,
  generateRecoveryCodes,
  consumeRecoveryCode,
  createLoginTwoFactorChallenge,
  getLoginTwoFactorChallenge,
  recordFailedChallengeAttempt,
  consumeLoginTwoFactorChallenge,
} from "./src/server/twoFactorService.js";
import {
  startOverijsselNotubizSync,
  cancelOverijsselSync,
  getOverijsselSyncStatus,
  getSavedOverijsselDocuments,
  saveOverijsselMetadata
} from "./src/server/overijsselNotubizService.js";
import {
  startWaterschapSync,
  cancelWaterschapSync,
  getWaterschapSyncStatus,
  getSavedWaterschapDocuments,
  saveWaterschapMetadata
} from "./src/server/waterschapService.js";
import {
  startMissingFilesRepair,
  cancelMissingFilesRepair,
  getMissingFilesRepairStatus,
  repairSingleMissingFile,
} from "./src/server/missingFilesRepairService.js";
import {
  syncSteenwijkerlandToezeggingen,
  queryToezeggingen,
  getSingleToezegging,
  getToezeggingenStats,
} from "./src/server/toezeggingenService.js";

// Ensure .env is explicitly loaded from working directory in case of PM2 or systemd execution
function ensureEnvLoaded() {
  const candidates = [
    path.join(process.cwd(), ".env"),
    path.join(appDir, ".env"),
    path.join(appDir, "..", ".env"),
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
        for (const line of content.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith("#")) continue;
          const eqIdx = trimmed.indexOf("=");
          if (eqIdx > 0) {
            const key = trimmed.slice(0, eqIdx).trim();
            let val = trimmed.slice(eqIdx + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
              val = val.slice(1, -1);
            }
            if (!process.env[key]) {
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

// NodeMailer helper logic
function getEmailTransporter() {
  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || "465", 10);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const secure = process.env.SMTP_SECURE === "true" || process.env.SMTP_SECURE === "ssl" || port === 465;

  if (!host || !user || !pass) return null;

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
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
  const fromAddress = process.env.SMTP_FROM || process.env.SMTP_USER || '"Onafhankelijk Steenwijkerland" <info@onafhankelijksteenwijkerland.nl>';

  if (!transporter) {
    console.warn(`[EMAIL DISPATCH - SIMULATION MODE]
  Geen SMTP-configuratie gevonden in omgevingsvariabelen (SMTP_HOST, SMTP_USER, SMTP_PASS).
  Naar: ${to}
  Onderwerp: ${subject}
  Preview text: ${text || html.replace(/<[^>]+>/g, "").slice(0, 150)}...`);
    return {
      success: false,
      simulated: true,
      error: "Geen SMTP-configuratie gevonden op de server (SMTP_HOST, SMTP_USER of SMTP_PASS ontbreekt in .env)."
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
    console.log(`[EMAIL DISPATCH - VERZONDEN VIA SMTP] E-mail succesvol verstuurd naar ${to}, Message ID: ${info.messageId}`);
    return { success: true, messageId: info.messageId };
  } catch (err: any) {
    console.error(`[EMAIL DISPATCH - FOUT BIJ VERZENDEN VIA SMTP]:`, err.message);
    return { success: false, error: err.message };
  }
}

// Alias for ticket/event transaction emails
const sendEmailViaSMTP = sendTransactionalEmail;

const execPromise = util.promisify(exec);
let lastCacheClearedTime: string | null = null;
let lastSystemSyncTime: string | null = null;

// Cryptographic secret for signing JSON Web Tokens (JWT)
// Generates a cryptographically strong 256-bit random secret if not set via environment
const FALLBACK_RANDOM_JWT_SECRET = crypto.randomBytes(32).toString("hex");
const JWT_SECRET = process.env.JWT_SECRET || FALLBACK_RANDOM_JWT_SECRET;
if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === "production") {
    console.warn("\x1b[31m[SECURITY WARNING] JWT_SECRET ontbreekt in de productieomgeving! Een willekeurige 256-bit sleutel is gegenereerd voor deze runtime.\x1b[0m");
  } else {
    console.info("[SECURITY INFO] Ontwikkelomgeving gebruikt dynamisch gegenereerde 256-bit JWT_SECRET fallback.");
  }
}
// SQLite Database is initialized in startServer() with database.sqlite
const DB_FILE = path.join(process.cwd(), "database.sqlite");

// Stripe Lazy Initialization Client
let stripeClient: Stripe | null = null;
function getStripe(): Stripe | null {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    return null;
  }
  if (!stripeClient) {
    stripeClient = new Stripe(secretKey);
  }
  return stripeClient;
}

function resolveRequestOrigin(req: any): string {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const proto = (typeof forwardedProto === "string" ? forwardedProto.split(",")[0].trim() : null) || (req.secure ? "https" : "http");
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost:3000";
  let origin = req.headers.origin || `${proto}://${host}`;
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

let isInitialDbSeeded = false;

function getDb() {
  const db = getDbFromSqlite();
  if (isInitialDbSeeded && db && Array.isArray(db.fractieleden) && db.fractieleden.length > 0 && Array.isArray(db.wijken) && db.wijken.length > 0) {
    return db;
  }

  if (!db.users) db.users = [];
  if (!db.fractieleden || db.fractieleden.length === 0) {
    db.fractieleden = JSON.parse(JSON.stringify(DEFAULT_FRACTIELEDEN));
  } else {
    for (const def of DEFAULT_FRACTIELEDEN) {
      if (!db.fractieleden.some((f: any) => String(f.id) === String(def.id) || f.name?.toLowerCase() === def.name.toLowerCase())) {
        db.fractieleden.push({ ...def });
      }
    }
  }
  if (!db.videos) db.videos = [];
  if (!db.podcasts) db.podcasts = [];
  if (!db.belafspraken) db.belafspraken = [];
  if (!db.newsletterSubscribers) db.newsletterSubscribers = [];
  if (!db.newsletters) db.newsletters = [];
  if (!db.eventTickets) db.eventTickets = [];
  if (!db.eventCancellations) db.eventCancellations = [];
  if (!db.councilAgendaTopics) db.councilAgendaTopics = [];
  if (!db.customDossiers) db.customDossiers = [];
  if (!db.councilResearchItems) db.councilResearchItems = [];
  if (!db.councilResearchSeeded && db.councilResearchItems.length === 0) {
    db.councilResearchItems = [
      {
        id: "res-001",
        title: "Rekenkameronderzoek Woningbouw en Vergunningverlening 2025/2026",
        description: "Onderzoek door de Rekenkamer naar de doorlooptijden, efficiency en transparantie van woningbouwvergunningen in de gemeente Steenwijkerland.",
        category: "Ruimtelijke Ordening",
        tags: ["Woningbouw", "Vergunningen", "Rekenkamer"],
        date: "2026-02-15",
        authorName: "Rekenkamer Steenwijkerland",
        createdByName: "Sammy van Andel",
        createdByUsername: "sammy",
        fileUrl: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
        fileName: "Rekenkamer_Woningbouw_Steenwijkerland_2026.pdf",
        fileSize: 1420000,
        comments: [
          {
            id: "cm-001",
            authorUsername: "sammy",
            authorName: "Sammy van Andel",
            note: "Belangrijk rapport om aan te halen bij de komende commissievergadering Ruimte over verkorting van vergunningstermijnen voor starters.",
            createdAt: "2026-02-16T10:30:00.000Z"
          }
        ],
        createdAt: "2026-02-15T09:00:00.000Z"
      },
      {
        id: "res-002",
        title: "Onderzoek Effectiviteit Subsidiebeleid Culturele & Sociale Voorzieningen",
        description: "Evaluatierapport over de maatschappelijke impact van lokale subsidies aan verenigingen, dorpshuizen en cultuurpodia in de kernen.",
        category: "Sociaal Domein",
        tags: ["Subsidies", "Dorpshuizen", "Leefbaarheid"],
        date: "2026-01-20",
        authorName: "Onderzoeksbureau Sociaal Domein",
        createdByName: "Raadslid Fractie OSL",
        createdByUsername: "raadslid",
        fileUrl: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
        fileName: "Evaluatie_Subsidies_Sociaal_Domein_2026.pdf",
        fileSize: 2150000,
        comments: [],
        createdAt: "2026-01-20T14:15:00.000Z"
      },
      {
        id: "res-003",
        title: "Evaluatie Verkeersveiligheid en Fietsinfrastructuur Kernen Steenwijkerland",
        description: "Nulmeting en knelpuntenanalyse van schoolroutes, fietsstraten en rotondes in Steenwijk, Vollenhove en Oldemarkt.",
        category: "Verkeer & Mobiliteit",
        tags: ["Verkeer", "Fietsveiligheid", "Infrastructuur"],
        date: "2025-11-10",
        authorName: "Raadscommissie Ruimte & Mobiliteit",
        createdByName: "Sammy van Andel",
        createdByUsername: "sammy",
        fileUrl: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
        fileName: "Rapport_Verkeersveiligheid_Kernen_2025.pdf",
        fileSize: 3400000,
        comments: [],
        createdAt: "2025-11-10T11:00:00.000Z"
      },
      {
        id: "res-004",
        title: "Gids Competenties & Raadskwaliteit: Debatteren, Amenderen en Instrumenten 2026",
        description: "Praktische handreiking en naslagwerk voor raadsleden om effectiever te agenderen, amenderen en debatteren tijdens raads- en commissievergaderingen.",
        category: "Competenties",
        tags: ["Raadskwaliteit", "Debatteren", "Vaardigheden", "Instrumenten"],
        date: "2026-03-01",
        authorName: "Nederlandse Vereniging voor Raadsleden",
        createdByName: "Sammy van Andel",
        createdByUsername: "sammy",
        fileUrl: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
        fileName: "Gids_Competenties_Raadslidmaatschap_2026.pdf",
        fileSize: 1850000,
        comments: [
          {
            id: "cm-002",
            authorUsername: "sammy",
            authorName: "Sammy van Andel",
            note: "Aanrader voor alle fractieleden om door te nemen met name het hoofdstuk over doeltreffende moties en schriftelijke vragen.",
            createdAt: "2026-03-02T14:20:00.000Z"
          }
        ],
        createdAt: "2026-03-01T08:30:00.000Z"
      }
    ];
    db.councilResearchSeeded = true;
    saveDb(db);
  } else if (!db.councilResearchSeeded) {
    db.councilResearchSeeded = true;
    saveDb(db);
  }
  if (!db.news || !Array.isArray(db.news) || db.news.length === 0) {
    db.news = [
      {
        id: "kopwijzer-rtv-slos",
        title: "Sammy van Andel te gast bij Kopwijzer (RTV SLOS)",
        excerpt: "In de uitzending van Kopwijzer sprak Sammy met de presentator over de speerpunten van Onafhankelijk Steenwijkerland (OSL) en de lokale agenda.",
        description: "In de uitzending van Kopwijzer sprak Sammy met de presentator over de speerpunten van Onafhankelijk Steenwijkerland (OSL) en de lokale agenda.",
        content: "<p>Tijdens de uitzending van Kopwijzer op RTV SLOS ging Sammy van Andel uitgebreid in op de lokale prioriteiten van Onafhankelijk Steenwijkerland (OSL).</p><p>Onderwerpen die voorbijkwamen waren onder meer voorrang voor eigen inwoners op de woningmarkt, het behoud van de Weerribben-Wieden en een bestuurscultuur die dichter bij de inwoner staat. Sammy benadrukte het belang van een lokale, onafhankelijke stem in de raad — vrij van Haagse invloeden.</p>",
        date: "2026-04-18",
        createdAt: "2026-04-18T10:00:00.000Z",
        author: "Redactie",
        thumbnailUrl: "/assets/news-kopwijzer.jpg",
        headerUrl: "/assets/news-kopwijzer.jpg",
        category: "Media"
      },
      {
        id: "nieuwe-impulsen-binnenstad",
        title: "Onafhankelijk Steenwijkerland pleit voor nieuwe impulsen in de binnenstad",
        excerpt: "De fractie dient een motie in om leegstand op de Markt actief aan te pakken en lokale ondernemers ruimte te geven.",
        description: "De fractie dient een motie in om leegstand op de Markt actief aan te pakken en lokale ondernemers ruimte te geven.",
        content: "<p>In de komende raadsvergadering dient Onafhankelijk Steenwijkerland (OSL) een motie in die het college oproept met een concreet plan te komen om leegstand in het centrum van Steenwijk te bestrijden.</p><p>Volgens de fractie verdient de binnenstad een impuls die past bij de identiteit van de gemeente: ruimte voor lokale ondernemers, sfeer op de Markt en een aantrekkelijk verblijfsklimaat voor inwoners én bezoekers.</p>",
        date: "2026-05-02",
        createdAt: "2026-05-02T14:30:00.000Z",
        author: "Onafhankelijk Steenwijkerland",
        thumbnailUrl: "/assets/markt-steenwijk.jpg",
        headerUrl: "/assets/markt-steenwijk.jpg",
        category: "Politiek",
        wijkSlug: "steenwijk-centrum",
        wijkNaam: "Steenwijk Centrum / Binnenstad"
      }
    ];
    saveDb(db);
  }
  if (!db.podcasts || !Array.isArray(db.podcasts) || db.podcasts.length === 0) {
    db.podcasts = [
      {
        id: "pod-1",
        title: "Stem van Steenwijkerland: Wonen, Buitengebied en Voorrang voor Lokale Starters",
        description: "In deze aflevering spreekt fractievoorzitter Sammy van Andel over de wooncrisis in Steenwijkerland, het behoud van dorpsvoorzieningen en waarom lokale starters voorrang verdienen op nieuwbouwwoningen.",
        thumbnailUrl: "/assets/news-kopwijzer.jpg",
        audioUrl: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3",
        category: "Woningbouw & Samenleving",
        wijkSlug: "steenwijk-centrum",
        wijkNaam: "Steenwijk Centrum / Binnenstad",
        duration: "24 min",
        date: "2026-05-01",
        author: "Sammy van Andel",
        authorId: "1",
        spotifyUrl: "https://open.spotify.com",
        appleUrl: "https://podcasts.apple.com",
        views: 184,
        mediaStats: { starts: 184, p25: 142, p50: 118, p75: 95, p100: 76 },
        createdAt: "2026-05-01T10:00:00.000Z"
      },
      {
        id: "pod-2",
        title: "Ondernemen & Dorpskernen: Minder Regels, Meer Ruimte voor de Lokale Markt",
        description: "Een inspirerend gesprek over het versterken van ondernemerschap in Oldemarkt, Vollenhove en Steenwijk. Waarom dorpshuizen en lokale familiebedrijven de ruggengraat van onze gemeente vormen.",
        thumbnailUrl: "/assets/markt-steenwijk.jpg",
        audioUrl: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3",
        category: "Lokale Economie",
        wijkSlug: "oldemarkt",
        wijkNaam: "Oldemarkt & Omgeving",
        duration: "19 min",
        date: "2026-04-20",
        author: "Onafhankelijk Steenwijkerland",
        authorId: "",
        spotifyUrl: "https://open.spotify.com",
        appleUrl: "https://podcasts.apple.com",
        views: 129,
        mediaStats: { starts: 129, p25: 98, p50: 82, p75: 64, p100: 49 },
        createdAt: "2026-04-20T14:30:00.000Z"
      }
    ];
    saveDb(db);
  }
  if (!db.events || !Array.isArray(db.events) || db.events.length === 0) {
    db.events = [
      {
        id: "1788383596955",
        title: "Inloopavond en Ideeëncafé Steenwijkerland",
        date: "2026-09-15",
        address: "Markt 1, Steenwijk",
        startTime: "19:30",
        endTime: "21:30",
        shortDescription: "Praat mee over de toekomst van onze gemeente. Iedereen is welkom voor een open gesprek met fractieleden onder het genot van koffie.",
        description: "<p>Onafhankelijk Steenwijkerland (OSL) organiseert een openbare inloopavond in het hart van Steenwijk. Tijdens dit ideeëncafé gaan fractieleden en inwoners met elkaar in gesprek over actuele thema's die spelen in onze wijken en kernen.</p><h3>Wat staat er op de agenda?</h3><ul class=\"list-disc pl-6 my-4 space-y-1\"><li>Woningbouw en voorrang voor lokale inwoners</li><li>Leefbaarheid in de dorpen en bereikbaarheid van voorzieningen</li><li>Ruimte voor vragen, ideeën en directe input voor de gemeenteraad</li></ul><p>Aanmelden is gratis. We zien u graag op dinsdag 15 september op de Markt in Steenwijk!</p>",
        isPublic: true,
        isPublished: true,
        isCancelled: false,
        lat: 52.7901,
        lng: 6.1186,
        thumbnailUrl: "/assets/markt-steenwijk.jpg",
        attendees: [],
        createdAt: "2026-09-02T21:13:16.955Z"
      }
    ];
    saveDb(db);
  } else {
    // Ensure all existing events have shortDescription
    let changed = false;
    db.events.forEach((e: any) => {
      if (!e.shortDescription) {
        e.shortDescription = e.description ? e.description.replace(/<[^>]*>/g, '').substring(0, 160) : "";
        changed = true;
      }
    });
    if (changed) saveDb(db);
  }
  if (!db.categories || !Array.isArray(db.categories) || db.categories.length === 0) {
    db.categories = [
      { id: "cat-1", name: "Politiek", slug: "politiek", description: "Standpunten, moties en raadsdebatten van de fractie", color: "#EAB308" },
      { id: "cat-2", name: "Media", slug: "media", description: "Interviews, artikelen en optredens in de media", color: "#143627" },
      { id: "cat-3", name: "Wijken & Kernen", slug: "wijken-en-kernen", description: "Lokaal nieuws uit de wijken en dorpen in Steenwijkerland", color: "#3d5a80" },
      { id: "cat-4", name: "Woningbouw", slug: "woningbouw", description: "Huisvesting, woningmarkt en nieuwbouw voor inwoners", color: "#d4a373" },
      { id: "cat-5", name: "Evenementen", slug: "evenementen", description: "Inloopavonden, bijeenkomsten en acties", color: "#e76f51" },
      { id: "cat-6", name: "Algemeen", slug: "algemeen", description: "Algemene mededelingen van Onafhankelijk Steenwijkerland", color: "#6c757d" }
    ];
    saveDb(db);
  }
  if (!db.contactMessages || !Array.isArray(db.contactMessages)) {
    db.contactMessages = [
      {
        id: "msg-1",
        name: "Jan Mulder",
        email: "jan.mulder@outlook.com",
        phone: "06-12345678",
        subject: "Vraag over starterslening en nieuwbouw Steenwijkerland",
        message: "Beste fractie van Onafhankelijk Steenwijkerland,\n\nIk las jullie speerpunt over voorrang voor eigen inwoners bij woningbouw. Ik woon al mijn hele leven in Steenwijk en zoek al geruime tijd een betaalbare starterswoning. Hebben jullie plannen om de starterslening in onze gemeente te verruimen of nieuwe projecten te versnellen?\n\nMet vriendelijke groet,\nJan Mulder",
        status: "moet nog beantwoord worden",
        createdAt: "2026-09-01T14:20:00.000Z",
        handledAt: null,
        handledBy: null,
        notes: ""
      },
      {
        id: "msg-2",
        name: "Astrid de Boer",
        email: "astrid.deboer@gmail.com",
        phone: "06-98765432",
        subject: "Snelheid en verkeersveiligheid Oostermeenthe",
        message: "Goedemiddag,\n\nGraag wil ik aandacht vragen voor de verkeerssituatie rondom de basisschool in Oostermeenthe. Er wordt regelmatig te hard gereden tijdens het halen en brengen van de kinderen. Kan de fractie hier aandacht voor vragen in de raad of een verzoek indienen bij het college?\n\nAlvast hartelijk dank,\nAstrid de Boer",
        status: "afgehandeld",
        createdAt: "2026-08-28T09:15:00.000Z",
        handledAt: "2026-08-29T11:00:00.000Z",
        handledBy: "Sammy van Andel",
        notes: "Telefonisch besproken met mw. De Boer. Schriftelijke vragen voorbereid voor wethouder mobiliteit."
      }
    ];
    saveDb(db);
  }
  if (!db.faqs || !Array.isArray(db.faqs) || db.faqs.length === 0) {
    db.faqs = [
      {
        id: "faq-1",
        question: "Wat is de werkwijze van Onafhankelijk Steenwijkerland in Steenwijkerland?",
        answer: "Onafhankelijk Steenwijkerland (OSL) staat voor een nuchtere, transparante en direct benaderbare lokale politiek. Wij geloven in duidelijke taal, gezond verstand en besluitvorming mét de inwoners in plaats van over hen. Wij zijn actief in alle wijken van Steenwijk en de omliggende kernen van Steenwijkerland.",
        category: "Algemeen",
        order: 1,
        published: true,
        createdAt: "2026-08-15T10:00:00.000Z"
      },
      {
        id: "faq-2",
        question: "Hoe kan ik als inwoner een probleem of idee doorgeven aan de fractie?",
        answer: "U kunt ons direct een bericht sturen via het contactformulier op deze pagina, een persoonlijke belafspraak van maximaal 30 minuten inplannen met een van onze raadsleden, of ons mailen via info@onafhankelijksteenwijkerland.nl. Wij reageren doorgaans binnen 1 tot 2 werkdagen en brengen relevante signalen in bij de gemeenteraad of commissievergaderingen.",
        category: "Contact & Inwoners",
        order: 2,
        published: true,
        createdAt: "2026-08-15T10:05:00.000Z"
      },
      {
        id: "faq-3",
        question: "Wat houdt een belafspraak met een fractielid precies in?",
        answer: "Iedere woensdag-, donderdag- en vrijdagavond tussen 19:00 en 21:00 reserveren onze raadsleden tijd voor een-op-een telefonische gesprekken met inwoners. U kiest zelf het gewenste tijdslot via de knop 'Belafspraak inplannen'. Het gesprek duurt maximaal 30 minuten, is vertrouwelijk en vrijblijvend.",
        category: "Contact & Inwoners",
        order: 3,
        published: true,
        createdAt: "2026-08-15T10:10:00.000Z"
      },
      {
        id: "faq-4",
        question: "Wat zijn de belangrijkste speerpunten van Onafhankelijk Steenwijkerland?",
        answer: "Onze kernprioriteiten zijn: voorrang voor eigen inwoners bij woningbouw en toewijzing, behoud en versterking van onze natuur en het veengebied, behoud van voorzieningen en basisscholen in de dorpen en kernen, lagere lokale lasten en een moderne, digitale en efficiënte overheid.",
        category: "Politiek & Standpunten",
        order: 4,
        published: true,
        createdAt: "2026-08-15T10:15:00.000Z"
      },
      {
        id: "faq-5",
        question: "Hoe kan ik lid worden of mij inzetten voor de fractie?",
        answer: "Iedere inwoner van Steenwijkerland die zich herkent in onze visie kan zich aansluiten via de pagina 'Lid worden' of de steunfractie versterken. Als lid ontvangt u uitnodigingen voor onze inloopbijeenkomsten, fractievergaderingen en kunt u meedenken over moties en plannen.",
        category: "Lidmaatschap",
        order: 5,
        published: true,
        createdAt: "2026-08-15T10:20:00.000Z"
      },
      {
        id: "faq-6",
        question: "Hoe kan ik een raadsvergadering bijwonen of inspreken?",
        answer: "De vergaderingen van de gemeenteraad van Steenwijkerland in het gemeentehuis te Steenwijk zijn openbaar. U kunt inspreken tijdens het vragenuur voor inwoners aan het begin van raads- en commissievergaderingen. Neem gerust vooraf contact met ons op als u advies wilt over het inspreekrecht of om uw onderwerp samen voor te bereiden.",
        category: "Politiek & Standpunten",
        order: 6,
        published: true,
        createdAt: "2026-08-15T10:25:00.000Z"
      }
    ];
    saveDb(db);
  }

  const DEFAULT_WIJKEN = BUURTKAART_43_WIJKEN;

  // Ensure database is populated and synchronized with the official 42 Buurtkaart units (excluding Groot binnenwater)
  db.wijken = syncWijkenWithBuurtkaart(db.wijken || []);
  saveDb(db);

  if (!db.documents || !Array.isArray(db.documents) || db.documents.length === 0) {
    db.documents = [
      {
        id: "doc-concept-programma-2026",
        title: "Concept Partijprogramma 2026-2030",
        description: "Meest recente vertrouwelijke versie ter inzage voor de ALV en fractieberaad met amendementsruimte.",
        category: "Partijprogramma",
        confidentiality: "Vertrouwelijk - Alleen Leden",
        date: "2026-05-10",
        fileUrl: "/uploads/documents/concept_partijprogramma_2026.pdf",
        fileName: "concept_partijprogramma_2026.pdf",
        fileSize: "1.8 MB",
        pageCount: 3,
        author: "Sammy van Andel & Programmacommissie",
        createdAt: "2026-05-10T09:00:00.000Z",
        content: "HOOFDSTUK 1: WONINGBOUW & LEEFBAARHEID IN STEENWIJKERLAND\\n\\n1.1 Voorrang voor lokale woningzoekenden\\nOnafhankelijk Steenwijkerland (OSL) stelt vast dat starters en senioren uit onze eigen kernen en wijken te vaak buiten de boot vallen. In het nieuwe programma eisen wij bindende voorrangsregels voor lokale inwoners bij nieuwbouwprojecten in Steenwijk en omliggende kernen.\\n\\n1.2 Behoud van het unieke landschap\\nBouwen doen we met respect voor het Weerribben-Wieden gebied en ons waardevolle cultuurlandschap. Geen massale hoogbouw in authentieke dorpsgezichten.\\n\\nHOOFDSTUK 2: VOORZIENINGEN & BEREIKBAARHEID\\n\\n2.1 Basisscholen en dorpshuizen\\nIedere kern moet kunnen rekenen op het behoud van ontmoetingsplekken. Het buurthuis is het kloppend hart van de dorpsgemeenschap.\\n\\n2.2 Openbaar vervoer en buurtbussen\\nVerbetering van de aansluiting tussen de buitengebieden en het NS-station in Steenwijk.\\n\\nHOOFDSTUK 3: TRANSPARANTE BESTUURSSTIJL\\n\\nFractieleden zijn direct aanspreekbaar. Besluiten worden genomen in open dialoog met wijkvertegenwoordigers."
      },
      {
        id: "doc-financieel-jaarverslag-2025",
        title: "Financieel Jaarverslag & Begroting 2026",
        description: "Volledige financiële verantwoording van de penningmeester inclusief kascommissieverslag en reserveopbouw.",
        category: "Financiën",
        confidentiality: "Strikt Vertrouwelijk",
        date: "2026-03-28",
        fileUrl: "/uploads/documents/financieel_jaarverslag_2025.pdf",
        fileName: "financieel_jaarverslag_2025.pdf",
        fileSize: "840 KB",
        pageCount: 2,
        author: "Penningmeester Onafhankelijk Steenwijkerland",
        createdAt: "2026-03-28T14:30:00.000Z",
        content: "FINANCIEEL OVERZICHT BOEKJAAR 2025\\n\\n1. BATEN & INKOMSTEN\\n- Contributies geregistreerde leden: € 14.850,-\\n- Vrijwillige donaties & giften: € 6.420,-\\n- Totaal baten: € 21.270,-\\n\\n2. LASTEN & UITGAVEN\\n- Communicatie, website & ledenportaal: € 4.150,-\\n- Zaalhuur ALV & wijkbijeenkomsten: € 2.800,-\\n- Drukwerk & flyers kernenbezoek: € 3.200,-\\n- Reserve campagnekas gemeenteraad 2026: € 9.500,-\\n- Algemene administratie & bankkosten: € 820,-\\n- Totaal lasten: € 20.470,-\\n\\n3. RESULTAAT & BALANS\\nPositief exploitatiesaldo van € 800,- toegevoegd aan de algemene reserve.\\n\\n4. KASCOMMISSIEVERKLARING\\nDe kascommissie heeft de boeken en bankafschriften gecontroleerd en adviseert de ALV om het bestuur decharge te verlenen."
      },
      {
        id: "doc-fractiestatuut-reglement",
        title: "Fractiestatuut & Huishoudelijk Reglement",
        description: "Interne gedragsregels, stemprocedures en vertrouwelijkheidsrichtlijnen van Onafhankelijk Steenwijkerland (OSL).",
        category: "Statuten & Reglementen",
        confidentiality: "Vertrouwelijk - Alleen Leden",
        date: "2026-01-15",
        fileUrl: "/uploads/documents/fractiestatuut_en_reglement.pdf",
        fileName: "fractiestatuut_en_reglement.pdf",
        fileSize: "620 KB",
        pageCount: 2,
        author: "Fractiebestuur",
        createdAt: "2026-01-15T11:00:00.000Z",
        content: "FRACTIESTATUUT ONAFHANKELIJK STEENWIJKERLAND (OSL)\\n\\nARTIKEL 1: GEMEENSCHAPPELIJKE VERANTWOORDELIJKHEID\\n1. De fractie van Onafhankelijk Steenwijkerland vertegenwoordigt de inwoners van Steenwijkerland op basis van het verkiezingsprogramma en lokale speerpunten.\\n2. Leden en fractieleden handelen te allen tijde integer, transparant en met respect voor elkaar.\\n\\nARTIKEL 2: VERTROUWELIJKHEID & DIGITALE STUKKEN\\n1. Documenten aangemerkt als vertrouwelijk zijn uitsluitend bestemd voor geregistreerde leden en fractieleden.\\n2. Het delen, exporteren of kopiëren van interne beraadstukken zonder schriftelijke instemming van de fractievoorzitter is uitdrukkelijk verboden.\\n\\nARTIKEL 3: BESLUITVORMING & STEMPROCEDURE\\n1. Besluiten binnen de fractie worden bij voorkeur genomen op basis van consensus.\\n2. Bij stemming beslist de gewone meerderheid der uitgebrachte geldige stemmen."
      }
    ];
    saveDb(db);
  }

  // Ensure legal documents under "Juridisch & Privacy" exist in db.documents
  if (!db.documents) db.documents = [];
  let legalDocsAdded = false;
  Object.values(LEGAL_DOCUMENTS).forEach((legalDoc) => {
    const exists = (db.documents || []).some(
      (d: any) =>
        d.id === legalDoc.id ||
        (d.title || "").toLowerCase().trim() === legalDoc.title.toLowerCase().trim()
    );
    if (!exists) {
      db.documents.push({
        id: legalDoc.id,
        title: legalDoc.title,
        description: legalDoc.description,
        category: legalDoc.category,
        confidentiality: legalDoc.confidentiality,
        date: legalDoc.date,
        fileUrl: legalDoc.fileUrl,
        fileName: legalDoc.fileName,
        fileSize: legalDoc.fileSize,
        pageCount: legalDoc.pageCount,
        author: legalDoc.author,
        createdAt: new Date().toISOString(),
        content: legalDoc.content,
      });
      legalDocsAdded = true;
    }
  });
  if (legalDocsAdded) {
    saveDb(db);
  }

  if (!db.stemgedrag || !Array.isArray(db.stemgedrag) || db.stemgedrag.length === 0) {
    db.stemgedrag = [
      {
        id: "motie-voorrang-lokale-inwoners",
        title: "Motie: Minimaal 50% voorrang voor lokale woningzoekenden bij nieuwbouw",
        category: "motie",
        motionType: "eigen",
        vote: "voor",
        date: "2026-05-20",
        raadsvergadering: "Raadsvergadering 20 mei 2026",
        resultaat: "Aangenomen",
        description: "Onafhankelijk Steenwijkerland (OSL) heeft deze motie zelf opgesteld en ingediend om bindende afspraken te maken dat minimaal 50% van de nieuwe koop- en huurwoningen in Steenwijkerland met voorrang wordt toegewezen aan inwoners met een aantoonbare economische of maatschappelijke binding met onze gemeente of dorpen. Onze eigen jeugd en gezinnen mogen niet langer verdrongen worden op de woningmarkt.",
        imageUrl: "/assets/markt-steenwijk.jpg",
        pdfUrl: "",
        pdfFileName: "",
        createdAt: "2026-05-20T19:30:00.000Z"
      },
      {
        id: "motie-behoud-dorpshuizen",
        title: "Motie: Structurele subsidiebescherming dorpshuizen en buurthuizen",
        category: "motie",
        motionType: "mede-indiener",
        vote: "voor",
        date: "2026-04-14",
        raadsvergadering: "Raadsvergadering 14 april 2026",
        resultaat: "Aangenomen",
        description: "Als trotse mede-indiener van deze motie staan wij pal voor het behoud van de ontmoetingsplekken in al onze kernen. Het dorpshuis is het kloppend hart van het verenigingsleven. We hebben vóór gestemd omdat bezuinigingen op onze dorpshuizen onacceptabel zijn voor de leefbaarheid en sociale samenhang in het buitengebied.",
        imageUrl: "/assets/t-wiede.jpg",
        pdfUrl: "",
        pdfFileName: "",
        createdAt: "2026-04-14T20:00:00.000Z"
      },
      {
        id: "motie-verhoging-ozb-tarief",
        title: "Raadsvoorstel: Extra verhoging van de Onroerendezaakbelasting (OZB)",
        category: "voorstel",
        motionType: "regulier",
        vote: "tegen",
        date: "2026-03-10",
        raadsvergadering: "Raadsvergadering 10 maart 2026",
        resultaat: "Verworpen",
        description: "Wij hebben resoluut TEGEN dit voorstel gestemd. De woon- en leeflasten voor gezinnen en ondernemers in Steenwijkerland zijn de afgelopen jaren al onevenredig gestegen. De gemeente moet eerst kritisch naar de eigen ambtelijke uitgaven kijken en efficiënter werken voordat de rekening opnieuw bij de hardwerkende inwoner wordt neergelegd.",
        imageUrl: "/assets/stemmen.jpg",
        pdfUrl: "",
        pdfFileName: "",
        createdAt: "2026-03-10T21:15:00.000Z"
      }
    ];
    saveDb(db);
  }

  if (!db.membershipSettings) {
    db.membershipSettings = {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      interval: "year",
      productName: "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
      description: "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)",
      requirePaymentAtRegistration: true,
      bankIban: "NL91 RBRB 0823 4192 11",
      bankAccountName: "Onafhankelijk Steenwijkerland",
      manualPaymentAmount: 25.00,
      popupEnabled: true,
      popupDelaySeconds: 90,
      popupTitle: "Lukt het lid worden niet?",
      popupText: "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op.",
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
  } else {
    // Ensure fallback fields exist and migrate legacy brand defaults on existing db.membershipSettings
    let modified = false;
    if (db.membershipSettings.productName === "Lidmaatschap Lijst van Andel (1 jaar)") { db.membershipSettings.productName = "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)"; modified = true; }
    if (db.membershipSettings.description === "Jaarlijkse partijcontributie voor leden van Lijst van Andel") { db.membershipSettings.description = "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)"; modified = true; }
    if (db.membershipSettings.bankIban === undefined) { db.membershipSettings.bankIban = "NL91 RBRB 0823 4192 11"; modified = true; }
    if (db.membershipSettings.bankAccountName === undefined || db.membershipSettings.bankAccountName === "Lijst van Andel") { db.membershipSettings.bankAccountName = "Onafhankelijk Steenwijkerland"; modified = true; }
    if (db.membershipSettings.manualPaymentAmount === undefined) { db.membershipSettings.manualPaymentAmount = 25.00; modified = true; }
    if (db.membershipSettings.popupEnabled === undefined) { db.membershipSettings.popupEnabled = true; modified = true; }
    if (db.membershipSettings.popupDelaySeconds === undefined) { db.membershipSettings.popupDelaySeconds = 90; modified = true; }
    if (db.membershipSettings.popupTitle === undefined) { db.membershipSettings.popupTitle = "Lukt het lid worden niet?"; modified = true; }
    if (db.membershipSettings.popupText === undefined) { db.membershipSettings.popupText = "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."; modified = true; }
    if (modified) saveDb(db);
  }

  // Initialize Penningmeester / Treasurer domain data
  if (!db.treasurerAccounts || !Array.isArray(db.treasurerAccounts) || db.treasurerAccounts.length === 0) {
    db.treasurerAccounts = [
      {
        id: "acc_lopend",
        name: "Lopende Rekening (RegioBank)",
        iban: "NL91 RBRB 0823 4192 11",
        type: "lopend",
        balance: 6420.50,
        currency: "EUR",
        description: "Operationele partijrekening: ontvangst contributies, giften en betaling van dagelijkse facturen",
        institution: "RegioBank Steenwijkerland"
      },
      {
        id: "acc_spaar",
        name: "Spaarrekening & Campagnekas 2026",
        iban: "NL14 RBRB 0823 4192 88",
        type: "spaar",
        balance: 14850.00,
        currency: "EUR",
        description: "Bestuursreserve voor onvoorziene uitgaven & opbouw verkiezingskas gemeenteraadsverkiezingen 2026",
        institution: "RegioBank Steenwijkerland"
      },
      {
        id: "acc_fractie",
        name: "Fractierekening (Art. 33 Gemeentewet)",
        iban: "NL72 RBRB 0823 4192 33",
        type: "fractie",
        balance: 4150.00,
        currency: "EUR",
        description: "Gemeentelijke subsidie fractieondersteuning Steenwijkerland (wettelijk gescheiden verantwoording aan gemeenteraad)",
        institution: "RegioBank Steenwijkerland"
      },
      {
        id: "acc_kas",
        name: "Kasgeld / Contant Beheer",
        iban: "-",
        type: "kas",
        balance: 120.00,
        currency: "EUR",
        description: "Beperkte kas voor kleine uitgaven (conform PDF advies Kennispunt: zo min mogelijk contant)",
        institution: "Kluis Partijkantoor Steenwijk"
      }
    ];
    saveDb(db);
  }

  if (!db.treasurerInvoices || !Array.isArray(db.treasurerInvoices) || db.treasurerInvoices.length === 0) {
    db.treasurerInvoices = [
      {
        id: "inv-2026-001",
        invoiceNumber: "FACT-2026-041",
        description: "Zaalhuur ALV & bewonersavond Steenwijk",
        creditor: "Dorpshuis De Burght Steenwijk",
        amount: 350.00,
        date: "2026-09-02",
        category: "Zaalhuur & Bijeenkomsten",
        accountId: "acc_lopend",
        receiptName: "factuur_zaalhuur_burght_sep2026.pdf",
        receiptUrl: "",
        requiresFourEyes: true,
        status: "pending_approval",
        submittedBy: "Hendrik van Dijk (Penningmeester)",
        submittedAt: "2026-09-02T14:30:00.000Z",
        notes: "Spoedige goedkeuring gewenst voor vervaldatum 25 september"
      },
      {
        id: "inv-2026-002",
        invoiceNumber: "DECL-2026-018",
        description: "Drukwerk flyers & campagneposters kernenbezoek",
        creditor: "Drukkerij Steenwijkerland",
        amount: 580.00,
        date: "2026-08-28",
        category: "Campagne & Communicatie",
        accountId: "acc_lopend",
        receiptName: "bon_drukwerk_kernen_2026.pdf",
        receiptUrl: "",
        requiresFourEyes: true,
        status: "approved",
        submittedBy: "Hendrik van Dijk (Penningmeester)",
        approvedBy: "Sammy van Andel (Voorzitter)",
        approvedAt: "2026-08-29T10:15:00.000Z",
        paidAt: "2026-08-30T11:00:00.000Z",
        notes: "Vierogenprincipe akkoord verleend door voorzitter"
      },
      {
        id: "inv-2026-003",
        invoiceNumber: "FACT-2026-039",
        description: "Webhosting, domeinen & Ledenportaal Q3 2026",
        creditor: "Antagonist Hosting BV",
        amount: 145.20,
        date: "2026-08-15",
        category: "ICT & Website",
        accountId: "acc_lopend",
        receiptName: "antagonist_factuur_q3.pdf",
        receiptUrl: "",
        requiresFourEyes: false,
        status: "paid",
        submittedBy: "Hendrik van Dijk (Penningmeester)",
        paidAt: "2026-08-16T09:00:00.000Z",
        notes: "Reguliere kwartaalfactuur ICT"
      },
      {
        id: "inv-2026-004",
        invoiceNumber: "DECL-2026-019",
        description: "Reiskostenvergoeding fractiebezoek Giethoorn & Blokzijl",
        creditor: "Fractieondersteuning Steenwijkerland",
        amount: 78.50,
        date: "2026-09-08",
        category: "Fractieondersteuning",
        accountId: "acc_fractie",
        receiptName: "declaratie_reiskosten_fractie_sep.pdf",
        receiptUrl: "",
        requiresFourEyes: false,
        status: "pending_approval",
        submittedBy: "Lisa Mars (Raadslid)",
        submittedAt: "2026-09-08T16:00:00.000Z",
        notes: "Bezoek aan lokale ondernemers en dorpsbelangen"
      }
    ];
    saveDb(db);
  }

  if (!db.treasurerAfdrachten || !Array.isArray(db.treasurerAfdrachten) || db.treasurerAfdrachten.length === 0) {
    db.treasurerAfdrachten = [
      {
        id: "afd-001",
        politicianName: "Sammy van Andel",
        roleTitle: "Fractievoorzitter / Raadslid",
        mandateTerm: "2022 - 2026",
        percentageOrAmount: "€ 150,- per kwartaal",
        quarterDues: {
          "2026-Q1": { status: "paid", amount: 150, paidAt: "2026-03-12" },
          "2026-Q2": { status: "paid", amount: 150, paidAt: "2026-06-18" },
          "2026-Q3": { status: "paid", amount: 150, paidAt: "2026-09-05" },
          "2026-Q4": { status: "pending", amount: 150, paidAt: null }
        },
        remarks: "Afdracht conform partijreglement Onafhankelijk Steenwijkerland (OSL)"
      },
      {
        id: "afd-002",
        politicianName: "Lisa Mars",
        roleTitle: "Raadslid",
        mandateTerm: "2022 - 2026",
        percentageOrAmount: "€ 100,- per kwartaal",
        quarterDues: {
          "2026-Q1": { status: "paid", amount: 100, paidAt: "2026-03-15" },
          "2026-Q2": { status: "paid", amount: 100, paidAt: "2026-06-20" },
          "2026-Q3": { status: "pending", amount: 100, paidAt: null },
          "2026-Q4": { status: "pending", amount: 100, paidAt: null }
        },
        remarks: "Vergoeding raadslidmaatschap Steenwijkerland"
      }
    ];
    saveDb(db);
  }

  if (!db.treasurerBudget || !Array.isArray(db.treasurerBudget) || db.treasurerBudget.length === 0) {
    db.treasurerBudget = [
      { id: "b-01", type: "income", category: "Ledencontributies", budgeted: 15000, realized: 14850, notes: "Jaarlijkse contributie ledenbestand" },
      { id: "b-02", type: "income", category: "Vrijwillige Giften & Donaties", budgeted: 6500, realized: 6420, notes: "Donaties via website en acties" },
      { id: "b-03", type: "income", category: "Fractievergoeding Art. 33 Gemeentewet", budgeted: 8500, realized: 8500, notes: "Gemeentelijke bijdrage fractieondersteuning" },
      { id: "b-04", type: "income", category: "Afdrachten Politieke Ambtsdragers", budgeted: 1800, realized: 1250, notes: "Kwartaalafdrachten fractieleden" },
      { id: "b-05", type: "expense", category: "Campagne & Communicatie (GR 2026)", budgeted: 12000, realized: 9800, notes: "Drukwerk, posters, advertenties en video's" },
      { id: "b-06", type: "expense", category: "ICT, Website & Ledenportaal", budgeted: 4500, realized: 4150, notes: "Hosting, Meilisearch, softwarelicenties" },
      { id: "b-07", type: "expense", category: "Zaalhuur & Algemene Ledenvergaderingen", budgeted: 3200, realized: 2800, notes: "Locatiekosten ALV en openbare debatten" },
      { id: "b-08", type: "expense", category: "Fractieondersteuning & Onderzoek", budgeted: 5500, realized: 4800, notes: "Vakliteratuur, scholing, advies (art. 33)" },
      { id: "b-09", type: "expense", category: "Algemene Administratie & Bankkosten", budgeted: 1200, realized: 940, notes: "RegioBank kosten, Kamer van Koophandel, WBTR" },
      { id: "b-10", type: "expense", category: "Reservering Verkiezingskas 2026", budgeted: 5400, realized: 5400, notes: "Dotatie aan bestemmingsreserve verkiezingen" }
    ];
    saveDb(db);
  }

  if (!db.treasurerKascommissie) {
    db.treasurerKascommissie = {
      commissieLeden: [
        { name: "Hendrik van Dijk", role: "Voorzitter Kascommissie / Onafhankelijk partijlid", appointedUntil: "ALV 2027" },
        { name: "Marga Jansen-Bakker", role: "Lid Kascommissie / Financieel deskundige", appointedUntil: "ALV 2027" }
      ],
      lastAuditDate: "2026-03-24",
      nextAuditDate: "2027-03-20",
      dechargeStatus: "Goedgekeurd door Kascommissie",
      dechargeAdvice: "De kascommissie heeft de boeken, rekeningafschriften, het kasboek en de onderliggende bewijsstukken (facturen en kwitanties) gecontroleerd. Alle uitgaven boven de drempel voldeden aan het vierogenprincipe. De commissie adviseert de Algemene Ledenvergadering om het bestuur decharge te verlenen voor het gevoerde financiële beheer.",
      reportFileName: "kascommissie_verslag_osl_boekjaar2025.pdf"
    };
    saveDb(db);
  } else if (db.treasurerKascommissie.reportFileName === "kascommissie_verslag_lijstvanandel_boekjaar2025.pdf") {
    db.treasurerKascommissie.reportFileName = "kascommissie_verslag_osl_boekjaar2025.pdf";
    saveDb(db);
  }

  if (!db.treasurerSettings) {
    db.treasurerSettings = {
      fourEyesThreshold: 250,
      wbtrCompliant: true,
      anbiStatusActive: true,
      anbiRsin: "854912034",
      kvkNumber: "08194821",
      bankName: "RegioBank Steenwijkerland",
      lastReviewedAt: new Date().toISOString()
    };
    saveDb(db);
  }

  // Ensure primary admin user account exists for seamless administrator access
  if (Array.isArray(db.users) && !db.users.some((u: any) => u.role === "admin" || u.username === "admin")) {
    const isDefaultAdminPass = !process.env.ADMIN_PASSWORD;
    const adminPass = process.env.ADMIN_PASSWORD || "admin123";
    const defaultAdminPass = bcrypt.hashSync(adminPass, 10);
    db.users.push({
      id: "user_admin",
      username: "admin",
      fullName: "Systeembeheerder Onafhankelijk Steenwijkerland",
      email: "info@onafhankelijksteenwijkerland.nl",
      role: "admin",
      isActive: true,
      billingStatus: "exempt",
      paidAmount: 0,
      createdAt: new Date().toISOString(),
      password: defaultAdminPass,
      mustChangePassword: isDefaultAdminPass,
      newsletterSubscribed: true
    });
    saveDb(db);
    if (isDefaultAdminPass) {
      console.warn("\x1b[33m[SECURITY NOTICE] Hoofdbeheerdersaccount 'admin' aangemaakt met standaardwachtwoord. Wijzig dit direct in het beheerderspaneel!\x1b[0m");
    } else {
      console.log("[SECURITY] ✅ Hoofdbeheerdersaccount 'admin' gegarandeerd actief met custom wachtwoord.");
    }
  }

  // Ensure penningmeester user account exists for seamless role access
  if (Array.isArray(db.users) && !db.users.some((u: any) => u.role === "penningmeester")) {
    const defaultTreasurerPass = bcrypt.hashSync("penningmeester123", 10);
    db.users.push({
      id: "user_penningmeester",
      username: "penningmeester",
      fullName: "Hendrik van Dijk (Penningmeester)",
      email: "penningmeester@onafhankelijksteenwijkerland.nl",
      role: "penningmeester",
      isActive: true,
      billingStatus: "exempt",
      paidAmount: 0,
      createdAt: new Date().toISOString(),
      password: defaultTreasurerPass,
      mustChangePassword: true,
      newsletterSubscribed: true
    });
    saveDb(db);
  }

  // Ensure secretaris user account exists for seamless role access
  if (Array.isArray(db.users) && !db.users.some((u: any) => u.role === "secretaris")) {
    const defaultSecretaryPass = bcrypt.hashSync("secretaris123", 10);
    db.users.push({
      id: "user_secretaris",
      username: "secretaris",
      fullName: "Anja ter Horst (Secretaris)",
      email: "secretaris@onafhankelijksteenwijkerland.nl",
      role: "secretaris",
      isActive: true,
      billingStatus: "exempt",
      paidAmount: 0,
      createdAt: new Date().toISOString(),
      password: defaultSecretaryPass,
      mustChangePassword: true,
      newsletterSubscribed: true
    });
    saveDb(db);
  }

  // Ensure voorzitter user account exists for seamless role access
  if (Array.isArray(db.users) && !db.users.some((u: any) => u.role === "voorzitter")) {
    const defaultChairmanPass = bcrypt.hashSync("voorzitter123", 10);
    db.users.push({
      id: "user_voorzitter",
      username: "voorzitter",
      fullName: "Sammy van Andel (Partijvoorzitter)",
      email: "voorzitter@onafhankelijksteenwijkerland.nl",
      role: "voorzitter",
      isActive: true,
      billingStatus: "exempt",
      paidAmount: 0,
      createdAt: new Date().toISOString(),
      password: defaultChairmanPass,
      mustChangePassword: true,
      newsletterSubscribed: true
    });
    saveDb(db);
  }

  // Initialize Secretaris / Secretariaat domain data (conform Kennispunt Lokale Politieke Partijen)
  if (!db.secretaryMeetings || !Array.isArray(db.secretaryMeetings) || db.secretaryMeetings.length === 0) {
    db.secretaryMeetings = [
      {
        id: "meet-alv-2026-voorjaar",
        title: "Algemene Ledenvergadering (ALV) Voorjaar 2026",
        type: "ALV",
        date: "2026-03-28",
        time: "19:30 - 22:00",
        location: "Dorpshuis De Burght, Steenwijk",
        status: "afgerond",
        agenda: [
          "1. Opening door de voorzitter",
          "2. Vaststelling agenda",
          "3. Notulen vorige ALV najaar 2025",
          "4. Jaarverslag secretaris verenigingsjaar 2025",
          "5. Financieel jaarverslag penningmeester & verslag kascommissie",
          "6. Dechargeverlening bestuur",
          "7. Tussentijdse terugblik fractie & actuele raadsthema's Steenwijkerland",
          "8. Rondvraag en sluiting"
        ],
        minutes: "De vergadering werd om 19:35 geopend door voorzitter Sammy van Andel. Aanwezig: 34 leden. Notulen van de vorige ALV zijn ongewijzigd vastgesteld. Het jaarverslag van secretaris Anja ter Horst werd met applaus ontvangen, waarbij extra waardering werd uitgesproken voor de versterkte communicatie met de dorpskernen. De kascommissie heeft de boeken gecontroleerd en geadviseerd het bestuur decharge te verlenen. De ALV verleent unaniem decharge. Fractieleden lichten actuele dossiers toe. Sluiting om 21:55 uur.",
        decisions: [
          "Notulen ALV najaar 2025 bekrachtigd en vastgesteld",
          "Jaarverslag secretaris 2025 unaniem goedgekeurd",
          "Financieel jaarverslag 2025 goedgekeurd en decharge verleend aan het bestuur",
          "Benoeming mw. E. de Ruiter als nieuw lid van de kascommissie"
        ],
        attachments: ["alv_uitnodiging_voorjaar2026.pdf", "jaarverslag_secretariaat_2025.pdf", "alv_notulen_voorjaar_2026_definitief.pdf"],
        attendeesCount: 34
      },
      {
        id: "meet-bestuur-2026-09",
        title: "Maandelijkse Bestuursvergadering September 2026",
        type: "Bestuursvergadering",
        date: "2026-09-18",
        time: "20:00 - 22:00",
        location: "Fractiekamer / Partijkantoor Steenwijk",
        status: "geagendeerd",
        agenda: [
          "1. Opening & mededelingen dagelijks bestuur (voorzitter, secretaris, penningmeester)",
          "2. Ingekomen post, websiteberichten & belafspraken (overdracht aan fractie)",
          "3. Stand van zaken ledenadministratie en AVG-borging",
          "4. Voortgang actielijst en evaluatie actiepunten",
          "5. Voorbereiding Najaars-ALV & 1-Jaarcyclus (vaststelling jaarplan & begroting 2027)",
          "6. Instellen commissies verkiezingen: programmacommissie & kandidaatstelling",
          "7. Rondvraag en datum volgende vergadering"
        ],
        minutes: "",
        decisions: [],
        attachments: ["agenda_bestuursvergadering_sep2026.pdf", "overzicht_ingekomen_stukken_sep.pdf"],
        attendeesCount: 5
      },
      {
        id: "meet-alv-2026-najaar",
        title: "Algemene Ledenvergadering (ALV) Najaar 2026",
        type: "ALV",
        date: "2026-11-20",
        time: "19:30 - 22:00",
        location: "Zaal De Schans, Giethoorn / Blokzijl",
        status: "voorbereiding",
        agenda: [
          "1. Opening en welkom",
          "2. Vaststelling agenda & notulen ALV voorjaar 2026",
          "3. Presentatie en vaststelling Jaarplan 2027",
          "4. Presentatie en vaststelling Partijbegroting 2027 (penningmeester)",
          "5. Voortgang verkiezingsprogramma & kandidaatstellingsprocedure GR2026/2027",
          "6. Rondvraag en borrel"
        ],
        minutes: "",
        decisions: [],
        attachments: ["concept_agenda_najaarsalv_2026.pdf"],
        attendeesCount: 0
      }
    ];
    saveDb(db);
  }

  if (!db.secretaryActions || !Array.isArray(db.secretaryActions) || db.secretaryActions.length === 0) {
    db.secretaryActions = [
      {
        id: "act-001",
        title: "Notulen ALV voorjaar definitief uitwerken en rondsturen aan alle partijleden",
        meetingTitle: "ALV Voorjaar 2026",
        assignedTo: "Anja ter Horst (Secretaris)",
        dueDate: "2026-09-20",
        priority: "hoog",
        status: "voltooid",
        completedAt: "2026-09-04",
        notes: "Notulen digitaal beschikbaar gesteld in het ledenportaal en verzonden per nieuwsbrief."
      },
      {
        id: "act-002",
        title: "Kamer van Koophandel inschrijving actualiseren na bestuursmutaties",
        meetingTitle: "Bestuursvergadering September 2026",
        assignedTo: "Anja ter Horst (Secretaris)",
        dueDate: "2026-09-25",
        priority: "hoog",
        status: "in_behandeling",
        notes: "Formulier 17 ingediend via KvK digitaal portaal; wachten op definitief gewaarmerkt uittreksel."
      },
      {
        id: "act-003",
        title: "Jaarlijkse UBO-register herverificatie controleren en bevestigen",
        meetingTitle: "Bestuursvergadering September 2026",
        assignedTo: "Anja ter Horst (Secretaris)",
        dueDate: "2026-10-01",
        priority: "normaal",
        status: "open",
        notes: "Wettelijke UBO-verificatie voor alle bevoegde bestuurders (voorzitter, secretaris, penningmeester)."
      },
      {
        id: "act-004",
        title: "Instellen programmacommissie agenderen en vacaturetekst publiceren",
        meetingTitle: "Bestuursvergadering September 2026",
        assignedTo: "Sammy van Andel & Anja ter Horst",
        dueDate: "2026-10-15",
        priority: "hoog",
        status: "open",
        notes: "Oproep voor kandidaten en programmaschrijvers in de komende partijnieuwsbrief en website."
      },
      {
        id: "act-005",
        title: "Privacyverklaring en verwerkersovereenkomsten AVG periodiek auditen",
        meetingTitle: "Regulier Secretariaat",
        assignedTo: "Anja ter Horst (Secretaris)",
        dueDate: "2026-10-30",
        priority: "normaal",
        status: "in_behandeling",
        notes: "Ledenadministratie en webformulieren nalopen op strikte bewaartermijnen en toestemmingsregistratie."
      }
    ];
    saveDb(db);
  }

  if (!db.secretaryCompliance) {
    db.secretaryCompliance = {
      kvk: {
        kvkNumber: "08194821",
        associationName: "Politieke Vereniging Onafhankelijk Steenwijkerland",
        statutorySeat: "Steenwijkerland",
        lastMutationDate: "2026-04-10",
        status: "Actueel en geregistreerd",
        boardMembersRegistered: [
          "Sammy van Andel (Voorzitter)",
          "Anja ter Horst (Secretaris)",
          "Hendrik van Dijk (Penningmeester)"
        ],
        extractAvailable: true
      },
      wbtr: {
        compliant: true,
        tegenstrijdigBelangRegeling: true,
        beletEnOntstentenisRegeling: true,
        meervoudigStemrechtBeperkt: true,
        aansprakelijkheidsverzekeringBestuur: true,
        lastReviewedDate: "2026-08-15",
        notes: "Statuten en bestuursreglement voldoen integraal aan de Wet bestuur en toezicht rechtspersonen (WBTR 2021). Protocol tegenstrijdig belang is formeel vastgelegd."
      },
      ubo: {
        registered: true,
        registrationDate: "2022-03-24",
        lastVerificationDate: "2026-03-10",
        status: "Gevalideerd bij Kamer van Koophandel",
        confirmedUbos: [
          "Sammy van Andel (Voorzitter)",
          "Anja ter Horst (Secretaris)",
          "Hendrik van Dijk (Penningmeester)"
        ]
      },
      avg: {
        compliant: true,
        privacyStatementPublished: true,
        processingRegisterActive: true,
        memberConsentLogged: true,
        dataRetentionPolicyEnforced: true,
        lastAuditDate: "2026-07-01",
        notes: "Ledenadministratie streng beveiligd. Geen onbevoegde doorgifte van persoonsgegevens. Nieuwe leden geven expliciet akkoord conform AVG-richtlijnen."
      },
      giftenreglement: {
        publishedOnWebsite: true,
        adoptedByAlv: true,
        publicationUrl: "/statuten-en-reglementen",
        notes: "Verplicht openbaar giftenreglement voor lokale partijen met gemeenteraadszetel is vastgesteld door de ALV en openbaar gepubliceerd."
      }
    };
    saveDb(db);
  }

  if (!db.secretaryYearcycle || !Array.isArray(db.secretaryYearcycle) || db.secretaryYearcycle.length === 0) {
    db.secretaryYearcycle = [
      {
        quarter: "Q1",
        title: "Voorjaars-ALV, Jaarrekening & Decharge",
        period: "Januari - Maart",
        status: "afgerond",
        items: [
          "Voorbereiden agenda en stukken Voorjaars-ALV",
          "Presentatie Jaarverslag secretaris over verenigingsjaar",
          "Financieel verslag penningmeester & controle door kascommissie",
          "Dechargeverlening aan het bestuur door de ALV",
          "Notulen en besluitenlijst uitwerken en distribueren"
        ]
      },
      {
        quarter: "Q2",
        title: "Themabijeenkomst, Kernenbezoek & Tussentijdse Evaluatie",
        period: "April - Juni",
        status: "afgerond",
        items: [
          "Organiseren themabijeenkomst met leden en inwoners",
          "Tussentijdse evaluatie raadsprogramma met fractieleden",
          "Bijwerken en auditen ledenadministratie (AVG & verhuisberichten)",
          "Bestuursvergaderingen: bewaken voortgang actielijst"
        ]
      },
      {
        quarter: "Q3",
        title: "Start Begrotingscyclus & Verkiezingscommissies",
        period: "Juli - September",
        status: "actief",
        items: [
          "Samen met penningmeester opstellen concept-begroting volgend jaar",
          "Instellen programmacommissie voor verkiezingsprogramma",
          "Scouting en kandidaatstellingscommissie opstarten",
          "Inspectie archiefbeheer en wettelijke compliance (WBTR/KvK/UBO)"
        ]
      },
      {
        quarter: "Q4",
        title: "Najaars-ALV, Jaarplan & Begroting Vaststellen",
        period: "Oktober - December",
        status: "gepland",
        items: [
          "Uitschrijven en organiseren Najaars-ALV",
          "Vaststellen van het partij-jaarplan door de ALV",
          "Vaststellen van de partijbegroting en contributiebedrag",
          "Voortgang verkiezingsprogramma en kandidaatstelling presenteren",
          "Jaarlijkse formaliteiten Kamer van Koophandel afronden"
        ]
      }
    ];
    saveDb(db);
  }

  if (!db.secretaryElections) {
    db.secretaryElections = {
      campaignEvaluation: {
        previousResult: "3 zetels in de gemeenteraad van Steenwijkerland",
        keyLearnings: [
          "Actieve aanwezigheid in de dorpskernen (Blokzijl, Vollenhove, Oldemarkt) leverde een forse stijging in stemmenaantal op.",
          "Digitale peilingen en directe inwonersberichten zorgden voor hoge interactie en betrokkenheid bij jonge gezinnen.",
          "Huis-aan-huis verspreiding van het kernenprogramma versterkte de herkenbaarheid van kandidaten."
        ],
        focusAreasNextElection: "Intensievere zichtbaarheid in het buitengebied, snellere opvolging van bewonerssignalen en vroegtijdige werving van kandidaat-raadsleden."
      },
      programCommittee: {
        status: "In voorbereiding",
        lead: "Dhr. P. de Vries",
        members: ["P. de Vries (voorzitter)", "L. Mars", "A. ter Horst"],
        deadlineDraft: "2026-12-01",
        alvAdoptionDate: "2027-01-20",
        notes: "Schrijfcommissie start in oktober met thematische werksessies."
      },
      candidateCommittee: {
        status: "Scouting & Profielschets",
        lead: "Mw. M. Huisman",
        members: ["M. Huisman", "S. van Andel", "E. van der Berg"],
        interviewPeriod: "November 2026 - Januari 2027",
        kiesraadDeadlinesChecked: true,
        notes: "Profielschets raadsleden en commissieleden vastgesteld door het bestuur."
      }
    };
    saveDb(db);
  }

  // Initialize Voorzitter domain data (conform Kennispunt Lokale Politieke Partijen: 'Voorzitter politieke partij')
  if (!db.chairmanFractieStart) {
    db.chairmanFractieStart = {
      completed: true,
      conductedAt: "2022-04-14",
      lastReviewedAt: "2026-03-20",
      ambitions: "Uitvoering verkiezingsprogramma Steenwijkerland 2022-2026: focus op betaalbare dorpswoningen, leefbaarheid in kernen en Weerribben-Wieden, en een transparant gemeentebestuur.",
      memberInvolvementAgreements: "Periodieke ledenraadplegingen voorafgaand aan zwaarwegende besluitvorming in de raad. Open werkgroepen rond raadsvoorstellen.",
      communicationRules: "Wekelijks informeel overleg tussen fractievoorzitter en partijvoorzitter; fractie opereert als politiek leider in de gemeenteraad, partijbestuur bewaakt partijkaders en statuten.",
      status: "Actueel en periodiek geëvalueerd"
    };
    saveDb(db);
  }

  if (!db.chairmanFractieInterviews || !Array.isArray(db.chairmanFractieInterviews) || db.chairmanFractieInterviews.length === 0) {
    db.chairmanFractieInterviews = [
      {
        id: "int-001",
        politicianName: "Sammy van Andel",
        roleTitle: "Fractievoorzitter / Raadslid",
        interviewDate: "2026-02-18",
        status: "afgerond",
        competencies: "Debatvaardigheden, dossierkennis ruimtelijke ordening, financieel inzicht en coalitieonderhandelingen.",
        supportNeeded: "Intensievere ondersteuning door communicatieteam voor snellere persberichten en fractiestandpunten op sociale media.",
        expectations: "Heldere afstemming over coalitiedynamiek en kaders verkiezingsprogramma; partijbestuur faciliteert zaalruimte en dorpendialogen.",
        notes: "Zeer constructief voortgangsgesprek. Fractievoorzitter ervaart een sterke wisselwerking met het partijbestuur. Permanente scoutingscommissie betrekken bij werving burgerraadsleden.",
        nextReviewDate: "2027-02-15"
      },
      {
        id: "int-002",
        politicianName: "Lisa Mars",
        roleTitle: "Raadslid",
        interviewDate: "2026-03-05",
        status: "afgerond",
        competencies: "Sociaal domein, jeugdzorg, dorpenbeleid (Oldemarkt & Noordelijke kernen) en burgerparticipatie.",
        supportNeeded: "Training onderhandelingsvaardigheden en verdieping in gemeentelijke herindeling en Wmo-regelgeving.",
        expectations: "Duidelijke terugkoppeling vanuit leden over zorgsignalen in de kernen.",
        notes: "Functioneert uitstekend als raadslid. Actieve rol in raadscommissies. Verbinding met inwoners van Oldemarkt en omstreken is een groot pluspunt.",
        nextReviewDate: "2027-03-01"
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanTussenbalans) {
    db.chairmanTussenbalans = {
      completedDate: "2024-05-20",
      term: "Halverwege raadsperiode (2-jaars tussenbalans)",
      programRealizationScore: 82,
      summary: "Evaluatie na twee jaar raadsperiode: 82% van de speerpunten uit het verkiezingsprogramma is ingebracht via moties of amendementen in de gemeenteraad van Steenwijkerland.",
      cooperationAssessment: "De fractie opereert hecht en zichtbaar. Samenwerking met het partijbestuur verloopt soepel met duidelijke rolscheiding tussen politiek leider en partijorganisatie.",
      inhabitantCommunication: "De belafspraken en spreekuren in dorpshuizen worden goed bezocht. Aandachtspunt blijft snellere reactietijd op ingekomen websitevragen.",
      actionPoints: [
        "Organiseren van twee thematische dorpendialogen in Giethoorn en Vollenhove",
        "Permanente scoutingscommissie activeren voor kandidaatstelling volgende verkiezingen",
        "Opleidingsbudget fractie verhogen voor mediatraining"
      ],
      status: "Vastgesteld en gedeeld met partijbestuur"
    };
    saveDb(db);
  }

  if (!db.chairmanCoffeeChats || !Array.isArray(db.chairmanCoffeeChats) || db.chairmanCoffeeChats.length === 0) {
    db.chairmanCoffeeChats = [
      {
        id: "cof-001",
        date: "2026-09-10",
        location: "Café De Rechter / Fractiekamer Steenwijk",
        topics: "Rolbewaking: onderscheid partijvereniging vs. fractieleiding in de raad. Vooruitblik campagne 4-jaarcyclus.",
        conclusions: "Uitstekende verstandhouding. Fractievoorzitter schuift aan bij de Najaars-ALV om politieke highlights toe te lichten.",
        actionAgreed: "Secretariaat levert ledenlijst aan voor uitnodigingen dorpenbezoek."
      },
      {
        id: "cof-002",
        date: "2026-08-20",
        location: "Dorpshuis Oldemarkt",
        topics: "Afstemming over kandidatenlijst en permanente scoutingscommissie.",
        conclusions: "Scoutingscommissie krijgt mandaat van het bestuur om gesprekken te starten met potentiële kandidaten.",
        actionAgreed: "Voorzitter bespreekt profielschets in bestuursvergadering september."
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanFractieAttendances || !Array.isArray(db.chairmanFractieAttendances) || db.chairmanFractieAttendances.length === 0) {
    db.chairmanFractieAttendances = [
      {
        id: "att-001",
        date: "2026-09-08",
        attendee: "Sammy van Andel (Partijvoorzitter)",
        keyTopics: "Voorbereiding raadsvergadering Steenwijkerland over woningbouwlocaties en dorpsvisie Blokzijl.",
        alignmentNotes: "Bestuur heeft aandacht gevraagd voor de afgesproken partijbeginselen omtrent groenbehoud en inspraak omwonenden.",
        nextDate: "2026-09-22"
      },
      {
        id: "att-002",
        date: "2026-06-16",
        attendee: "Sammy van Andel (Partijvoorzitter)",
        keyTopics: "Kadernota 2027 en gemeentelijke begrotingsscenario's.",
        alignmentNotes: "Afgestemd met penningmeester over financiële impact en fractievergoeding art. 33 Gemeentewet.",
        nextDate: "2026-09-08"
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanCommittees || !Array.isArray(db.chairmanCommittees) || db.chairmanCommittees.length === 0) {
    db.chairmanCommittees = [
      {
        id: "com-scouting",
        name: "Permanente Scoutingscommissie",
        purpose: "Continu zoeken naar nieuw politiek talent, kandidaat-raadsleden, commissieleden en bestuursopvolging in Steenwijkerland.",
        lead: "Hendrik van Dijk",
        members: ["Hendrik van Dijk", "Lisa Mars", "Onafhankelijk partijlid"],
        status: "actief",
        mandate: "Jaarlijkse talentgesprekken en voorbereiding voordracht kandidatenlijst aan de ALV",
        progressNotes: "3 potentiële kandidaat-raadsleden in kaart gebracht voor komende gemeenteraadsverkiezingen."
      },
      {
        id: "com-comm",
        name: "Communicatieteam & Woordvoering",
        purpose: "Website op orde houden, regelmatige sociale media publicaties, persberichten verzorgen en perswoordvoering.",
        lead: "Anja ter Horst (Secretariaat)",
        members: ["Anja ter Horst", "Stef Mars", "Webmaster"],
        status: "actief",
        mandate: "Perscontact en wekelijkse social media uitingen",
        progressNotes: "Ledenportaal gelanceerd; bereik op sociale media in Steenwijkerland met 35% gestegen."
      },
      {
        id: "com-ledenwerving",
        name: "Ledenwerving & Betrokkenheid",
        purpose: "Ledenwervingscampagnes organiseren in de kernen van Steenwijkerland en binding met actieve leden versterken.",
        lead: "Peter van Leeuwen",
        members: ["Peter van Leeuwen", "Vrijwilligerscoördinator"],
        status: "actief",
        mandate: "Actieve stands op jaarmarkten, welkomstpakket nieuwe leden",
        progressNotes: "14 nieuwe leden ingeschreven in 2026; welkomstgesprekken worden binnen 2 weken gevoerd."
      },
      {
        id: "com-programma",
        name: "Verkiezingsprogrammacommissie",
        purpose: "Het opstellen en actualiseren van het verkiezingsprogramma ter vaststelling door de Algemene Ledenvergadering.",
        lead: "Sammy van Andel (Voorzitter)",
        members: ["Sammy van Andel", "Lisa Mars", "Thema-experts"],
        status: "voorbereiding",
        mandate: "Conceptprogramma tijdig gereed voor amendering op de ALV",
        progressNotes: "Thematische enquêtes onder leden uitgezet ter voorbereiding op de actualisatie."
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanFourYearCycle || !Array.isArray(db.chairmanFourYearCycle) || db.chairmanFourYearCycle.length === 0) {
    db.chairmanFourYearCycle = [
      {
        year: 1,
        label: "Jaar 1 (Post-Verkiezingen)",
        focus: "Startgesprek met fractie, inwerken fractieleden, evaluatie verkiezingscampagne en borgen verkiezingsprogramma in coalitieakkoord.",
        status: "afgerond",
        milestones: [
          { text: "Startgesprek met de fractie gevoerd over ambities en communicatie", done: true },
          { text: "Campagne-evaluatie besproken in het partijbestuur en op de ALV", done: true },
          { text: "Statuten en huishoudelijk reglement gecontroleerd op naleving", done: true }
        ]
      },
      {
        year: 2,
        label: "Jaar 2 (Beleid & Ontwikkeling)",
        focus: "Scholing en competentieontwikkeling fractieleden, thematische bijeenkomsten met inwoners, jaarlijkse functioneringsgesprekken.",
        status: "afgerond",
        milestones: [
          { text: "Jaarlijkse voortgangsgesprekken met alle raadsleden afgerond", done: true },
          { text: "Communicatieteam en website vernieuwd", done: true },
          { text: "Dorpsbezoeken en netwerkbijeenkomsten georganiseerd", done: true }
        ]
      },
      {
        year: 3,
        label: "Jaar 3 (Tussenbalans & Talent)",
        focus: "Tussenbalans opmaken na 2 jaar, permanente scoutingscommissie activeren, start voorbereiding verkiezingsprogramma.",
        status: "actief",
        milestones: [
          { text: "Tussenbalans opgemaakt met de fractie (ambities & inwonerscontact)", done: true },
          { text: "Scoutingscommissie gestart met inventarisatie nieuw talent", done: true },
          { text: "Instelling programmacommissie voorbereid voor de ALV", done: true }
        ]
      },
      {
        year: 4,
        label: "Jaar 4 (Verkiezingsjaar & Campagne)",
        focus: "Campagneorganisatie inrichten, kandidatenlijst opstellen, verkiezingsprogramma vaststellen op ALV, piek in bestuursinzet.",
        status: "gepland",
        milestones: [
          { text: "Campagneteam en campagneleider aangesteld", done: false },
          { text: "Kandidatenlijst samengesteld en goedgekeurd door ALV", done: false },
          { text: "Verkiezingsprogramma vastgesteld en campagne uitgerold", done: false }
        ]
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanIntegrity) {
    db.chairmanIntegrity = {
      codeOfConductAdopted: true,
      codeOfConductAdoptedDate: "2023-11-15",
      whistleblowerContact: "Vertrouwenspersoon & Partijvoorzitter",
      integrityPrinciples: [
        "Transparantie over nevenfuncties en financiële belangen van bestuurs- en fractieleden",
        "Geen aanvaarding van giften of uitnodigingen boven € 50,- zonder melding in het giftenregister",
        "Voorbeeldfunctie: eerlijk, oprecht, aanspreekbaar en integer handelen conform statuten",
        "Strikte geheimhouding van vertrouwelijke fractie- en bestuursberaadslagingen",
        "Gelijke kansen, respectvolle omgangsvormen en nul tolerantie voor grensoverschrijdend gedrag"
      ],
      reports: [
        {
          id: "int-rep-001",
          date: "2026-05-12",
          subject: "Nevenfunctie raadslid gemeld conform gedragscode",
          status: "afgehandeld",
          resolution: "Bestuur heeft geoordeeld dat er geen sprake is van belangenverstrengeling; nevenfunctie geregistreerd in openbaar register gemeente Steenwijkerland."
        }
      ]
    };
    saveDb(db);
  }

  if (!db.chairmanNetwork) {
    db.chairmanNetwork = {
      colleagueChairs: [
        { party: "PvdA Steenwijkerland", contactPerson: "Voorzitter PvdA", lastContact: "2026-06-12", notes: "Overleg over integer bestuur en respectvolle debatten in de gemeenteraad." },
        { party: "VVD Steenwijkerland", contactPerson: "Voorzitter VVD", lastContact: "2026-05-18", notes: "Informeel voorzittersgesprek over gemeentelijke herindeling en raadsakkoord." },
        { party: "ChristenUnie Steenwijkerland", contactPerson: "Voorzitter CU", lastContact: "2026-04-20", notes: "Koffieoverleg over maatschappelijke opvang en vrijwilligerswaardering." }
      ],
      communitySignals: [
        {
          id: "sig-001",
          location: "Oldemarkt",
          topic: "Zorgen over verkeersveiligheid en vrachtverkeer door dorpskern",
          receivedDate: "2026-09-02",
          source: "Inwonergesprek tijdens dorpsfeest Oldemarkt",
          status: "doorgespeeld naar fractielid Lisa Mars",
          followUp: "Lisa Mars heeft schriftelijke raadsvragen voorbereid voor de gemeenteraad."
        },
        {
          id: "sig-002",
          location: "Giethoorn / Wanneperveen",
          topic: "Parkeerdruk en toerismedruk in het hoogseizoen",
          receivedDate: "2026-08-15",
          source: "Gesprek met lokale ondernemersvereniging",
          status: "doorgespeeld naar fractievoorzitter Sammy van Andel",
          followUp: "Geagendeerd voor commissievergadering Ruimte & Economie."
        }
      ]
    };
    saveDb(db);
  }

  if (!db.chairmanDailyBoard) {
    db.chairmanDailyBoard = {
      partyName: "Onafhankelijk Steenwijkerland",
      boardTitle: "Bestuur",
      boardSubtitle: "Het bestuur bewaakt de koers van Onafhankelijk Steenwijkerland (OSL), zorgt voor een gezonde organisatie en vormt de schakel tussen leden, fractie en samenleving.",
      pageIntro: "Het bestuur bewaakt de koers van Onafhankelijk Steenwijkerland (OSL), zorgt voor een gezonde organisatie en vormt de schakel tussen leden, fractie en samenleving.",
      status: "Bestuur Compleet & Operationeel",
      chairman: {
        roleTitle: "Partijvoorzitter",
        name: "Sammy van Andel",
        description: "Leidt ALV en bestuursvergaderingen, bewaakt fractierelatie via 5 instrumenten, stuurt commissies aan en is het gezicht naar buiten.",
        bio: "Voorzitter van het bestuur van Onafhankelijk Steenwijkerland. Bewaakt koers, samenhang en verbinding tussen bestuur en fractie.",
        email: "voorzitter@onafhankelijksteenwijkerland.nl",
        phone: "",
        img: "",
        socials: { instagram: "", facebook: "", linkedin: "" },
        panelNote: "U bevindt zich in het Voorzitterpaneel"
      },
      secretary: {
        roleTitle: "Secretaris",
        name: "Anja ter Horst",
        description: "Verantwoordelijk voor correspondentie, notulering ALV, ledenadministratie, KvK/WBTR-formaliteiten en het partijarchief.",
        bio: "Bestuurslid van Onafhankelijk Steenwijkerland. Betrokken bij organisatie, leden en lokale verankering van de partij.",
        email: "secretariaat@onafhankelijksteenwijkerland.nl",
        phone: "",
        img: "",
        socials: { instagram: "", facebook: "", linkedin: "" },
        panelNote: "Eigen beveiligd Secretarispaneel"
      },
      treasurer: {
        roleTitle: "Penningmeester",
        name: "Stef Mars",
        description: "Beheert begroting, kasboek, contributie-inning via Stripe/SEPA, giftenregister en verantwoording naar de kascommissie.",
        bio: "Bestuurslid van Onafhankelijk Steenwijkerland. Met een nuchtere blik en oog voor detail draagt hij bij aan een gezonde partijorganisatie.",
        email: "penningmeester@onafhankelijksteenwijkerland.nl",
        phone: "",
        img: "",
        socials: { instagram: "", facebook: "", linkedin: "" },
        panelNote: "Eigen beveiligd Penningmeesterpaneel"
      },
      additionalMembers: [
        {
          id: "bestuur-algemeen-1",
          roleTitle: "Algemeen Bestuurslid",
          name: "Lid Organisatie & Wijkcontacten",
          description: "Ondersteunt bij wijkcontacten, evenementen en de verbinding met inwoners in Steenwijkerland.",
          bio: "Betrokken bij lokale initiatieven en versterking van de dorpskernen in Steenwijkerland.",
          email: "bestuur@onafhankelijksteenwijkerland.nl",
          phone: "",
          img: "",
          socials: { instagram: "", facebook: "", linkedin: "" }
        }
      ],
      organisatieDocs: [
        {
          id: "doc-statuten",
          titel: "Statuten",
          beschrijving: "Officiële verenigingsstatuten conform de Wet bestuur en toezicht rechtspersonen (WBTR).",
          category: "Statutair",
          fileUrl: "",
          fileName: "statuten_osl.pdf",
          fileSize: "1.2 MB",
          datum: "2026-01-15",
          href: ""
        },
        {
          id: "doc-huishoudelijk",
          titel: "Huishoudelijk Reglement",
          beschrijving: "Interne werkwijzen, rechten van leden, contributiebepalingen en vergaderordes.",
          category: "Reglement",
          fileUrl: "",
          fileName: "huishoudelijk_reglement.pdf",
          fileSize: "850 KB",
          datum: "2026-02-01",
          href: ""
        },
        {
          id: "doc-integriteit",
          titel: "Integriteitscode",
          beschrijving: "Gedragscode en integriteitsprotocol voor bestuursleden, fractieleden en kandidaten.",
          category: "Integriteit",
          fileUrl: "",
          fileName: "integriteitscode_osl.pdf",
          fileSize: "420 KB",
          datum: "2026-02-20",
          href: ""
        },
        {
          id: "doc-bestuursreglement",
          titel: "Bestuursreglement",
          beschrijving: "Bevoegdhedenverdeling, besluitvorming, volmachten en protocol tegenstrijdig belang.",
          category: "Bestuurlijk",
          fileUrl: "",
          fileName: "bestuursreglement.pdf",
          fileSize: "620 KB",
          datum: "2026-03-05",
          href: ""
        },
        {
          id: "doc-kandidaatstelling",
          titel: "Kandidaatstellingsreglement",
          beschrijving: "Procedure, selectiecriteria en profielschetsen voor de kieslijst gemeenteraadsverkiezingen.",
          category: "Verkiezingen",
          fileUrl: "",
          fileName: "kandidaatstellingsreglement.pdf",
          fileSize: "510 KB",
          datum: "2026-04-10",
          href: ""
        }
      ]
    };
    saveDb(db);
  } else {
    // Ensure organisatieDocs, pageIntro and boardTitle are always present and migrate legacy LvA defaults
    let updated = false;
    if (db.chairmanDailyBoard.partyName === "Lijst van Andel") {
      db.chairmanDailyBoard.partyName = "Onafhankelijk Steenwijkerland";
      updated = true;
    }
    if (db.chairmanDailyBoard.boardSubtitle && db.chairmanDailyBoard.boardSubtitle.includes("Lijst van Andel")) {
      db.chairmanDailyBoard.boardSubtitle = db.chairmanDailyBoard.boardSubtitle.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland");
      updated = true;
    }
    if (!db.chairmanDailyBoard.boardTitle || db.chairmanDailyBoard.boardTitle === "Dagelijks Bestuur Lijst van Andel" || db.chairmanDailyBoard.boardTitle === "Dagelijks Bestuur Onafhankelijk Steenwijkerland") {
      db.chairmanDailyBoard.boardTitle = "Bestuur";
      updated = true;
    }
    if (!db.chairmanDailyBoard.pageIntro) {
      db.chairmanDailyBoard.pageIntro = db.chairmanDailyBoard.boardSubtitle || "Het bestuur bewaakt de koers van Onafhankelijk Steenwijkerland (OSL), zorgt voor een gezonde organisatie en vormt de schakel tussen leden, fractie en samenleving.";
      updated = true;
    } else if (db.chairmanDailyBoard.pageIntro.includes("Lijst van Andel")) {
      db.chairmanDailyBoard.pageIntro = db.chairmanDailyBoard.pageIntro.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland");
      updated = true;
    }
    for (const memberKey of ["chairman", "secretary", "treasurer"] as const) {
      const m = db.chairmanDailyBoard[memberKey];
      if (m) {
        if (m.bio && m.bio.includes("Lijst van Andel")) { m.bio = m.bio.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland"); updated = true; }
        if (m.email && m.email.includes("@lijstvanandel.nl")) { m.email = m.email.replace(/@lijstvanandel\.nl/g, "@onafhankelijksteenwijkerland.nl"); updated = true; }
      }
    }
    if (Array.isArray(db.chairmanDailyBoard.additionalMembers)) {
      for (const am of db.chairmanDailyBoard.additionalMembers) {
        if (am.email && am.email.includes("@lijstvanandel.nl")) { am.email = am.email.replace(/@lijstvanandel\.nl/g, "@onafhankelijksteenwijkerland.nl"); updated = true; }
        if (am.bio && am.bio.includes("Lijst van Andel")) { am.bio = am.bio.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland"); updated = true; }
      }
    }
    if (!db.chairmanDailyBoard.organisatieDocs || !Array.isArray(db.chairmanDailyBoard.organisatieDocs) || db.chairmanDailyBoard.organisatieDocs.length === 0) {
      db.chairmanDailyBoard.organisatieDocs = [
        {
          id: "doc-statuten",
          titel: "Statuten",
          beschrijving: "Officiële verenigingsstatuten conform de Wet bestuur en toezicht rechtspersonen (WBTR).",
          category: "Statutair",
          fileUrl: "/api/document/view?file=statuten_osl.pdf",
          fileName: "statuten_osl.pdf",
          fileSize: "1.2 MB",
          datum: "2026-01-15",
          href: ""
        },
        {
          id: "doc-huishoudelijk",
          titel: "Huishoudelijk Reglement",
          beschrijving: "Interne werkwijzen, rechten van leden, contributiebepalingen en vergaderordes.",
          category: "Reglement",
          fileUrl: "/api/document/view?file=huishoudelijk_reglement.pdf",
          fileName: "huishoudelijk_reglement.pdf",
          fileSize: "850 KB",
          datum: "2026-02-01",
          href: ""
        },
        {
          id: "doc-integriteit",
          titel: "Integriteitscode",
          beschrijving: "Gedragscode en integriteitsprotocol voor bestuursleden, fractieleden en kandidaten.",
          category: "Integriteit",
          fileUrl: "/api/document/view?file=integriteitscode_osl.pdf",
          fileName: "integriteitscode_osl.pdf",
          fileSize: "420 KB",
          datum: "2026-02-20",
          href: ""
        },
        {
          id: "doc-bestuursreglement",
          titel: "Bestuursreglement",
          beschrijving: "Bevoegdhedenverdeling, besluitvorming, volmachten en protocol tegenstrijdig belang.",
          category: "Bestuurlijk",
          fileUrl: "/api/document/view?file=bestuursreglement.pdf",
          fileName: "bestuursreglement.pdf",
          fileSize: "620 KB",
          datum: "2026-03-05",
          href: ""
        },
        {
          id: "doc-kandidaatstelling",
          titel: "Kandidaatstellingsreglement",
          beschrijving: "Procedure, selectiecriteria en profielschetsen voor de kieslijst gemeenteraadsverkiezingen.",
          category: "Verkiezingen",
          fileUrl: "/api/document/view?file=kandidaatstellingsreglement.pdf",
          fileName: "kandidaatstellingsreglement.pdf",
          fileSize: "510 KB",
          datum: "2026-04-10",
          href: ""
        }
      ];
      updated = true;
    } else {
      // Normalize existing documents to ensure safe streaming URLs and updated OSL filenames
      for (const d of db.chairmanDailyBoard.organisatieDocs) {
        if (d.fileName === "statuten_lijstvanandel.pdf") {
          d.fileName = "statuten_osl.pdf";
          d.fileUrl = "/api/document/view?file=statuten_osl.pdf";
          updated = true;
        } else if (d.fileName === "integriteitscode_lijstvanandel.pdf") {
          d.fileName = "integriteitscode_osl.pdf";
          d.fileUrl = "/api/document/view?file=integriteitscode_osl.pdf";
          updated = true;
        }
        if (d.fileUrl && typeof d.fileUrl === "string" && d.fileUrl.startsWith("/uploads/")) {
          const bname = path.basename(d.fileUrl);
          d.fileUrl = `/api/document/view?file=${encodeURIComponent(bname)}`;
          updated = true;
        }
        if ((!d.fileUrl || d.fileUrl === "#") && d.fileName) {
          d.fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
          updated = true;
        }
        if (d.fileName && d.fileName.toLowerCase().endsWith(".pdf")) {
          ensureBestuurDocumentPdf(d.fileName).catch(() => {});
        }
      }
    }

    // Pre-generate all 5 official verifiable documents on disk
    [
      "statuten_osl.pdf",
      "huishoudelijk_reglement.pdf",
      "integriteitscode_osl.pdf",
      "bestuursreglement.pdf",
      "kandidaatstellingsreglement.pdf"
    ].forEach((fn) => {
      ensureBestuurDocumentPdf(fn).catch((e) => console.warn(`[STARTUP] Kon ${fn} niet genereren:`, e));
    });

    if (updated) {
      saveDb(db);
    }
  }

  if (!db.stellingSubmissions) {
    db.stellingSubmissions = [];
  }

  if (!db.qrLocations || !Array.isArray(db.qrLocations) || db.qrLocations.length === 0) {
    db.qrLocations = [
      {
        id: "qr_skatebaan",
        name: "Skatebaan Steenwijk",
        slug: "skatebaan-steenwijk",
        stickerText: "Geef je mening tijdens het skaten",
        description: "Stickerlocatie op het bord bij de skatebaan / jongerenontmoetingsplek in Steenwijk.",
        address: "Eesveenseweg, Steenwijk",
        createdAt: "2026-09-01T10:00:00.000Z"
      },
      {
        id: "qr_kroeg_wc",
        name: "WC Café De Markt",
        slug: "wc-cafe-de-markt",
        stickerText: "Geef je mening tijdens de natuurlijke behoefte",
        description: "Sticker op de spiegel of toiletdeur in Café De Markt.",
        address: "Markt 14, Steenwijk",
        createdAt: "2026-09-01T10:00:00.000Z"
      },
      {
        id: "qr_sportpark",
        name: "Kantine Sportpark De Eendracht",
        slug: "sportpark-de-eendracht",
        stickerText: "Geef je mening tijdens de 3e helft",
        description: "Sticker op de bartafel in de sportkantine.",
        address: "Sportpark Eendracht, Steenwijk",
        createdAt: "2026-09-02T10:00:00.000Z"
      },
      {
        id: "qr_bushalte",
        name: "Bushalte NS Station Steenwijk",
        slug: "station-steenwijk",
        stickerText: "Geef je mening tijdens het wachten op de bus",
        description: "Sticker bij het overstapstation Steenwijk.",
        address: "Stationsplein, Steenwijk",
        createdAt: "2026-09-03T10:00:00.000Z"
      }
    ];
    saveDb(db);
  }

  if (!db.stellingen || !Array.isArray(db.stellingen) || db.stellingen.length === 0) {
    db.stellingen = [
      {
        id: "stelling_1",
        title: "Voorrang voor eigen inwoners bij nieuwbouw in Steenwijkerland",
        category: "Wonen",
        description: "Inwoners die al minimaal 3 jaar in onze gemeente wonen moeten voorrang krijgen bij toewijzing van nieuwe betaalbare koop- en huurwoningen in Steenwijkerland.",
        imageUrl: "/assets/woningbouw-prioriteit.jpg",
        type: "swipe",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 500,
        targetLocations: [],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-01T10:00:00.000Z"
      },
      {
        id: "stelling_2",
        title: "Behoud en versterking van lokale zorg- en dorpsvoorzieningen",
        category: "Leefbaarheid",
        description: "Op een schaal van 1 tot 10: Hoe belangrijk vindt u het dat de gemeente extra investeert in dorpshuizen, lokale sportaccommodaties en mobiele zorgpunten in de kleinere kernen?",
        imageUrl: "/assets/dorpen-leefbaarheid.jpg",
        type: "scale",
        scaleMinLabel: "1 - Geen prioriteit",
        scaleMaxLabel: "10 - Zeer hoge prioriteit",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 500,
        targetLocations: [],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-02T10:00:00.000Z"
      },
      {
        id: "stelling_3",
        title: "Geen verhoging van de OZB en lokale lasten voor gezinnen en MKB",
        category: "Financiën & Belastingen",
        description: "De gemeente Steenwijkerland moet de Onroerendezaakbelasting (OZB) en rioolheffing voor inwoners en lokale ondernemers de komende 4 jaar bevriezen.",
        imageUrl: "/assets/stemmen.jpg",
        type: "swipe",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 500,
        targetLocations: [],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-03T10:00:00.000Z"
      },
      {
        id: "stelling_skate",
        title: "Meer verlichting en onderhoud voor jongerenontmoetingsplekken (JOP) & Skatebanen",
        category: "Jeugd & Sport",
        description: "Vind je dat de gemeente Steenwijkerland direct extra budget moet vrijmaken voor schone, veilige en goed verlichte skate- en sportplekken in de avonduren?",
        imageUrl: "/assets/woningbouw-prioriteit.jpg",
        type: "swipe",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 300,
        targetLocations: ["qr_skatebaan"],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-04T10:00:00.000Z"
      },
      {
        id: "stelling_horeca",
        title: "Verruiming van terrastijden en evenementen in het uitgaansleven",
        category: "Horeca & Evenementen",
        description: "Op een schaal van 1 tot 10: Hoe belangrijk vind je het dat cafés en horeca in het weekend meer vrijheid krijgen voor livemuziek en langere terrastijden?",
        imageUrl: "/assets/markt-steenwijk.jpg",
        type: "scale",
        scaleMinLabel: "1 - Onbelangrijk",
        scaleMaxLabel: "10 - Zeer belangrijk",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 250,
        targetLocations: ["qr_kroeg_wc"],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-04T10:00:00.000Z"
      }
    ];
    saveDb(db);
  }

  if (!db.loginBenefits || !Array.isArray(db.loginBenefits) || db.loginBenefits.length === 0) {
    db.loginBenefits = JSON.parse(JSON.stringify(DEFAULT_LOGIN_BENEFITS));
    saveDb(db);
  }
  if (!db.loginSettings || typeof db.loginSettings !== "object") {
    db.loginSettings = JSON.parse(JSON.stringify(DEFAULT_LOGIN_SETTINGS));
    saveDb(db);
  }
  if (!db.loginImages || !Array.isArray(db.loginImages)) {
    db.loginImages = [];
    saveDb(db);
  }
  if (!db.speerpunten || !Array.isArray(db.speerpunten) || db.speerpunten.length === 0) {
    db.speerpunten = JSON.parse(JSON.stringify(DEFAULT_SPEERPUNTEN));
    saveDb(db);
  }

  isInitialDbSeeded = true;
  return db;
}

function saveDb(data: any) {
  saveDbToSqlite(data);
  if (isInitialDbSeeded) {
    invalidatePublicSiteSnapshot(data);
  }
}

const DANGEROUS_FILE_EXTENSIONS = /\.(exe|bat|cmd|sh|bash|php|phtml|phar|pl|py|cgi|jar|war|ear|jsp|asp|aspx|cer|csr|vbs|vbe|wsf|wsh|hta|msi|msp|scr|pif|reg|ps1|ps2|psc1|psc2|inf|scf|lnk|com)$/i;

const safeFileFilter = (req: any, file: any, cb: any) => {
  const ext = path.extname(file.originalname || "").toLowerCase();
  if (DANGEROUS_FILE_EXTENSIONS.test(ext) || (file.originalname && file.originalname.includes("\0"))) {
    return cb(new Error("Dit bestandstype is om veiligheidsredenen niet toegestaan."), false);
  }
  cb(null, true);
};

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    let subfolder = 'public/uploads';
    const url = req.originalUrl || req.url || '';
    if (file.fieldname === 'img' || file.fieldname === 'cutout') {
      subfolder = 'public/uploads/fractieleden';
    } else if (file.fieldname === 'video' || url.includes('/upload-video') || file.originalname.match(/\.(mp4|webm|mov)$/i)) {
      subfolder = 'public/uploads/videos';
    } else if (file.fieldname === 'audio' || file.fieldname === 'podcastAudio' || url.includes('/podcasts') || url.includes('/upload-audio') || file.originalname.match(/\.(mp3|m4a|wav|aac|ogg)$/i)) {
      subfolder = 'public/uploads/podcasts';
    } else if (file.fieldname === 'thumbnail' && (url.includes('/videos') || url.includes('/podcasts'))) {
      subfolder = url.includes('/podcasts') ? 'public/uploads/podcasts' : 'public/uploads/videos';
    } else if (url.includes('/dataproduct') || file.fieldname === 'dataproduct' || file.originalname.toLowerCase().endsWith('.html') || file.originalname.toLowerCase().endsWith('.htm')) {
      subfolder = 'public/uploads/dataproducts';
    } else if (file.fieldname === 'sourceDocument' || file.fieldname === 'sourceDocuments') {
      subfolder = 'public/uploads/documents';
    } else if (url.includes('/news') || url.includes('/upload-image') || file.fieldname === 'image') {
      subfolder = 'public/uploads/news';
    } else if (url.includes('/events')) {
      subfolder = 'public/uploads/events';
    } else if (url.includes('/speerpunten') || file.fieldname === 'speerpuntImage') {
      subfolder = 'public/uploads/speerpunten';
    } else if (url.includes('/wijken') || file.fieldname === 'banner' || file.fieldname === 'foto') {
      subfolder = 'public/uploads/wijken';
    } else if (url.includes('/stemgedrag') || url.includes('/moties')) {
      subfolder = 'public/uploads/stemgedrag';
    } else if (
      url.includes('/documents') ||
      url.includes('/organization-docs') ||
      url.includes('/bestuur') ||
      file.fieldname === 'document' ||
      file.fieldname === 'doc' ||
      file.fieldname === 'pdf' ||
      (file.originalname.toLowerCase().endsWith('.pdf') && !url.includes('/stemgedrag') && !url.includes('/moties'))
    ) {
      subfolder = 'public/uploads/documents';
    } else if (url.includes('/login-benefits') || url.includes('/login-images') || file.fieldname === 'loginImage') {
      subfolder = 'public/uploads/login';
    } else if (url.includes('/stellingen') || file.fieldname === 'stellingImage' || file.fieldname === 'image') {
      subfolder = 'public/uploads/stellingen';
    }
    const fullDir = path.join(process.cwd(), subfolder);
    if (!fs.existsSync(fullDir)) {
      try {
        fs.mkdirSync(fullDir, { recursive: true });
      } catch (err) {
        console.error('Error creating directory', fullDir, err);
      }
    }
    cb(null, fullDir);
  },
  filename: function (req, file, cb) {
    const rawExt = path.extname(file.originalname).toLowerCase();
    const safeExt = DANGEROUS_FILE_EXTENSIONS.test(rawExt) ? ".bin" : rawExt;
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + safeExt);
  }
});
const upload = multer({ storage: storage, fileFilter: safeFileFilter, limits: { fileSize: 600 * 1024 * 1024 } });

const dossierDocStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const fullDir = path.join(process.cwd(), "public/uploads/documents");
    if (!fs.existsSync(fullDir)) {
      fs.mkdirSync(fullDir, { recursive: true });
    }
    cb(null, fullDir);
  },
  filename: function (req, file, cb) {
    // Preserve exact original filename to match raadsstukken metadata, sanitized against path traversal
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
  }
});
const uploadDossierDocs = multer({ storage: dossierDocStorage, fileFilter: safeFileFilter, limits: { fileSize: 1024 * 1024 * 1024 } }); // 1GB limit for large ZIP archives

const dossierThumbnailStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const fullDir = path.join(process.cwd(), "public/uploads/thumbnails");
    if (!fs.existsSync(fullDir)) {
      fs.mkdirSync(fullDir, { recursive: true });
    }
    cb(null, fullDir);
  },
  filename: function (req, file, cb) {
    const rawExt = path.extname(file.originalname) || ".jpg";
    const ext = DANGEROUS_FILE_EXTENSIONS.test(rawExt) ? ".jpg" : rawExt;
    const name = `dossier-thumb-${Date.now()}-${Math.random().toString(36).substring(2, 7)}${ext}`;
    cb(null, name);
  },
});
const uploadDossierThumbnail = multer({ storage: dossierThumbnailStorage, fileFilter: safeFileFilter, limits: { fileSize: 15 * 1024 * 1024 } });

const researchStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const fullDir = path.join(process.cwd(), "public/uploads/research");
    if (!fs.existsSync(fullDir)) {
      fs.mkdirSync(fullDir, { recursive: true });
    }
    cb(null, fullDir);
  },
  filename: function (req, file, cb) {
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
const uploadResearchFile = multer({ storage: researchStorage, limits: { fileSize: 100 * 1024 * 1024 } });

const chunkStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadId = (req.body && req.body.uploadId) || (req.headers["x-upload-id"] as string) || "default";
    const cleanId = String(uploadId).replace(/[^a-zA-Z0-9_-]/g, "_");
    const tempDir = path.join(process.cwd(), "data/temp_chunks", cleanId);
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
    cb(null, tempDir);
  },
  filename: function (req, file, cb) {
    const chunkIndex = (req.body && req.body.chunkIndex) || (req.headers["x-chunk-index"] as string) || "0";
    const cleanIndex = String(chunkIndex).padStart(6, "0");
    cb(null, `chunk_${cleanIndex}.part`);
  }
});
const uploadChunkMulter = multer({ storage: chunkStorage, limits: { fileSize: 600 * 1024 * 1024 } });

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

    if (fs.existsSync(pubDest)) {
      const distDir = path.dirname(distDest);
      if (!fs.existsSync(distDir)) {
        fs.mkdirSync(distDir, { recursive: true, mode: 0o755 });
      }
      fs.copyFileSync(pubDest, distDest);
      try {
        fs.chmodSync(pubDest, 0o644);
        fs.chmodSync(distDest, 0o644);
      } catch (_e) {
        // Ignore permission errors in restricted filesystem environments
      }
    } else if (fs.existsSync(distDest)) {
      const pubDir = path.dirname(pubDest);
      if (!fs.existsSync(pubDir)) {
        fs.mkdirSync(pubDir, { recursive: true, mode: 0o755 });
      }
      fs.copyFileSync(distDest, pubDest);
      try {
        fs.chmodSync(distDest, 0o644);
        fs.chmodSync(pubDest, 0o644);
      } catch (_e) {
        // Ignore permission errors in restricted filesystem environments
      }
    }
  } catch (err) {
    console.error("Error in syncFileAcrossUploadDirs:", err);
  }
}

function mirrorUploadToDist(subpath: string) {
  syncFileAcrossUploadDirs(subpath);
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

  // Global Process Error Resilience: prevent unhandled exceptions or rejected promises from crashing the Node.js server
  process.on("uncaughtException", (err: any) => {
    console.error("[SERVER UNCAUGHT EXCEPTION PREVENTED CRASH]", err?.message || err);
  });
  process.on("unhandledRejection", (reason: any) => {
    console.error("[SERVER UNHANDLED REJECTION PREVENTED CRASH]", reason?.message || reason);
  });

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  app.disable('x-powered-by');
  // Trust first proxy hop (e.g. Cloud Run, reverse proxy) securely without allowing permissive spoofing
  app.set('trust proxy', 1);
  initAntiSpamSecret(JWT_SECRET);

  // Globale API Overbelasting- & DDoS-bescherming (voorkomt dat burst-verzoeken de server platleggen)
  const apiFloodLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minuut
    max: 300, // Max 300 API-verzoeken per minuut per IP
    keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.originalUrl === "/api/stripe/webhook" || req.originalUrl.startsWith("/api/partner/"),
    message: {
      error: "Te veel verzoeken in een kort tijdsbestek. Wacht een moment en probeer het opnieuw.",
      code: "GLOBAL_RATE_LIMIT_EXCEEDED"
    }
  });
  app.use("/api", apiFloodLimiter);

  // Essential Defense-in-Depth HTTP Security Headers
  app.use((req: any, res: any, next: any) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-XSS-Protection", "1; mode=block");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    // Respect existing X-Frame-Options if already set by dedicated endpoint
    if (!res.getHeader("X-Frame-Options")) {
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
    }
    next();
  });

  // Gzip/Brotli compression middleware for Core Web Vitals & fast LCP
  app.use(compression({
    threshold: 1024,
    filter: (req, res) => {
      if (req.headers['x-no-compression']) return false;
      return compression.filter(req, res);
    }
  }));

  // Support raw body for Stripe webhook and partner federation HMAC signature verification
  app.use((req: any, res, next) => {
    if (req.originalUrl === '/api/stripe/webhook') {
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

  // Global upload sync middleware: whenever an upload response finishes, mirror files to dist and enforce 644/755 permissions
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

  // Comprehensive recursive sync of all upload folders on server startup
  try {
    const syncRecursive = (srcDir: string, destDir: string) => {
      if (!fs.existsSync(srcDir)) return;
      if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true, mode: 0o755 });
      }
      try {
        fs.chmodSync(destDir, 0o755);
      } catch (_e) {
        // Ignore permission errors in restricted filesystem environments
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
            // Ignore permission errors in restricted filesystem environments
          }
        }
      }
    };

    if (fs.existsSync(uploadsPath)) {
      syncRecursive(uploadsPath, distUploadsPath);
      if (fs.existsSync(distUploadsPath)) {
        syncRecursive(distUploadsPath, uploadsPath);
      }
    }
  } catch (e) {
    console.error("Startup upload sync error:", e);
  }

  const staticUploadsOptions = {
    maxAge: 31536000 * 1000, // 365 days browser cache for immutable timestamped uploads
    dotfiles: 'deny' as const,
    setHeaders: (res: any, filePath: string) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (filePath.endsWith('.pdf')) {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'inline');
      } else if (filePath.endsWith('.html') || filePath.endsWith('.htm')) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      } else if (/\.(jpg|jpeg|png|webp|avif|svg|gif|ico|woff2?|mp4|webm|mp3|m4a)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
      }
    }
  };

  // Dedicated route for interactive .html dataproducts (Folium maps, Plotly graphs, etc.)
  app.get("/uploads/dataproducts/:filename", (req, res, next) => {
    const safeFilename = path.basename(req.params.filename);
    const candidatePaths = [
      path.join(uploadsPath, "dataproducts", safeFilename),
      path.join(process.cwd(), "dist", "uploads", "dataproducts", safeFilename),
      path.join(uploadsPath, safeFilename)
    ];
    for (const p of candidatePaths) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.sendFile(p);
      }
    }
    next();
  });

  // Dedicated routes with cross-folder fallback for uploaded documents/PDFs
  app.get("/uploads/stemgedrag/:filename", (req, res, next) => {
    const safeFilename = path.basename(req.params.filename);
    const filePath = path.join(uploadsPath, "stemgedrag", safeFilename);
    if (fs.existsSync(filePath)) {
      if (filePath.endsWith('.pdf')) {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'inline');
      }
      return res.sendFile(filePath);
    }
    const fallbackPath = path.join(uploadsPath, "documents", safeFilename);
    if (fs.existsSync(fallbackPath)) {
      if (fallbackPath.endsWith('.pdf')) {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'inline');
      }
      return res.sendFile(fallbackPath);
    }
    next();
  });

  app.get("/uploads/documents/:filename", async (req, res, next) => {
    const safeFilename = path.basename(req.params.filename.trim());
    const candidatePaths = [
      path.join(uploadsPath, "documents", safeFilename),
      path.join(distUploadsPath, "documents", safeFilename),
      path.join(uploadsPath, safeFilename),
      path.join(distUploadsPath, safeFilename),
      path.join(uploadsPath, "stemgedrag", safeFilename),
      path.join(uploadsPath, "fractiestukken", safeFilename),
      path.join(process.cwd(), "public", "uploads", "documents", safeFilename),
      path.join(process.cwd(), "dist", "uploads", "documents", safeFilename),
      path.join(process.cwd(), "public", "uploads", safeFilename)
    ];

    for (const filePath of candidatePaths) {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        if (filePath.endsWith('.pdf')) {
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
        }
        try {
          recordCouncilDocumentView({
            filename: safeFilename,
            title: safeFilename,
            dossierName: "Bestuurs- en Organisatie Documenten",
            documentId: null,
            userId: null,
            userName: "Anoniem",
            userEmail: null,
            userRole: "Gast / Bezoeker",
            isAnonymous: true,
            source: "direct_access",
            ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || req.ip || "Onbekend").split(",")[0].trim(),
            userAgent: req.headers["user-agent"] || "",
          });
        } catch (_e) {
          // Ignore audit logging error on direct file access
        }
        return res.sendFile(filePath);
      }
    }

    // Try resolving real municipal archive URL from metadata / councilAgendaTopics before returning 404
    if (safeFilename.toLowerCase().endsWith(".pdf")) {
      const resolvedCouncil = resolveCouncilDocumentUrlByName(safeFilename);
      if (resolvedCouncil?.url) {
        const params = new URLSearchParams({
          url: resolvedCouncil.url,
          title: resolvedCouncil.title,
          filename: resolvedCouncil.filename,
        });
        return res.redirect(302, `/api/council/document-proxy?${params.toString()}`);
      }

      // Only generate party governance PDFs for recognized organization/board filenames (never random council files)
      const lower = safeFilename.toLowerCase();
      const orgFiles = new Set([
        "statuten_osl.pdf",
        "statuten_lijstvanandel.pdf",
        "statuten.pdf",
        "huishoudelijk_reglement.pdf",
        "huishoudelijk.pdf",
        "integriteitscode_osl.pdf",
        "integriteitscode_lijstvanandel.pdf",
        "integriteitscode.pdf",
        "integriteit.pdf",
        "bestuursreglement.pdf",
        "kandidaatstellingsreglement.pdf",
      ]);
      const dbOrgDocs = Array.isArray(getDb().organizationDocs) ? getDb().organizationDocs : [];
      const isKnownOrgDoc = orgFiles.has(lower) || dbOrgDocs.some((d: any) => String(d.fileName || "").toLowerCase() === lower);

      if (isKnownOrgDoc) {
        try {
          const genPath = await ensureBestuurDocumentPdf(safeFilename);
          if (genPath && fs.existsSync(genPath)) {
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Disposition", `inline; filename="${safeFilename}"`);
            return res.sendFile(genPath);
          }
        } catch (err) {
          console.warn(`[DOC VIEW] Kon bestuursdocument niet on-demand genereren voor ${safeFilename}:`, err);
        }
      }
    }

    next();
  });

  // Serve real council documents for fractiestukken links (redirecting missing local files to real iBabs/Notubiz proxy URLs, never fabricating fake PDFs)
  app.get("/uploads/fractiestukken/:filename", async (req: any, res: any) => {
    const safeFilename = path.basename(req.params.filename.trim());
    const candidates = [
      path.join(uploadsPath, "documents", safeFilename),
      path.join(distUploadsPath, "documents", safeFilename),
      path.join(uploadsPath, "stemgedrag", safeFilename),
      path.join(uploadsPath, safeFilename),
    ];

    for (const cand of candidates) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile() && fs.statSync(cand).size > 0) {
        if (cand.endsWith(".pdf")) {
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", "inline");
        }
        return res.sendFile(cand);
      }
    }

    const resolvedCouncil = resolveCouncilDocumentUrlByName(safeFilename);
    if (resolvedCouncil?.url) {
      const params = new URLSearchParams({
        url: resolvedCouncil.url,
        title: resolvedCouncil.title,
        filename: resolvedCouncil.filename,
      });
      return res.redirect(302, `/api/council/document-proxy?${params.toString()}`);
    }

    return res.status(404).json({ error: "Origineel raadsdocument kon niet worden gevonden." });
  });

  // Health and Version Check Endpoints for Platform and Dev Server Watchdog
  app.get("/api/health", (_req: any, res: any) => {
    res.status(200).json({ status: "healthy", timestamp: new Date().toISOString() });
  });

  app.get("/api/version", (_req: any, res: any) => {
    let versionData: any = { status: "ok", version: "1.0.0", timestamp: new Date().toISOString() };
    try {
      const verPath = path.join(process.cwd(), "dist", "version.json");
      if (fs.existsSync(verPath)) {
        versionData = { ...versionData, ...JSON.parse(fs.readFileSync(verPath, "utf-8")) };
      }
    } catch (_e) {
      // ignore version read error
    }
    res.status(200).json(versionData);
  });

  // Public feature-flag endpoint (dynamic per-request check of .env toggles)
  app.get("/api/features", (_req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json(getFeatureFlags());
  });

  // Guaranteed document streaming endpoint that Nginx static regex will NEVER intercept (bypasses .pdf static regex)
  // Protected with strict sandbox jail against LFI, SSRF, and sensitive file traversal
  app.get("/api/document/view", async (req: any, res: any) => {
    const rawFile = req.query.file || req.query.path || "";
    if (!rawFile || typeof rawFile !== "string") {
      return res.status(400).json({ error: "Geen bestandspad opgegeven" });
    }

    // Strict LFI / System File Protection: Block attempts to access databases, keys, env files, code
    const forbiddenPatterns = [
      /\.sqlite/i, /\.db/i, /\.json/i, /\.env/i, /\.key/i, /\.ts$/i, /\.js$/i,
      /\.lock$/i, /\.sh$/i, /\.yml$/i, /\.yaml$/i, /\.config/i, /\.git/i,
      /node_modules/i, /vault/i, /database/i
    ];

    if (forbiddenPatterns.some(rx => rx.test(rawFile))) {
      console.warn(`[SECURITY JAIL] Poging tot toegang van verboden bestand geblokkeerd in /api/document/view: ${rawFile}`);
      return res.status(403).json({ error: "Toegang geweigerd: Onbevoegd bestandstype of systeembestand." });
    }

    const cleanPath = rawFile.replace(/^\/+/, "").replace(/\.\./g, "");
    const baseName = path.basename(cleanPath);
    let decodedName = baseName;
    try {
      decodedName = decodeURIComponent(baseName);
    } catch (_e) {
      decodedName = baseName;
    }
    const relClean = cleanPath.replace(/^public\//, "").replace(/^dist\//, "");

    // Allowed extensions whitelist for public documents and media
    const ALLOWED_EXTS = new Set([".pdf", ".jpg", ".jpeg", ".png", ".webp", ".doc", ".docx", ".xlsx", ".csv"]);
    const requestedExt = path.extname(baseName).toLowerCase();
    if (requestedExt && !ALLOWED_EXTS.has(requestedExt)) {
      return res.status(403).json({ error: "Toegang geweigerd: Bestandsextensie niet toegestaan." });
    }

    const allowedPublicRoot = path.resolve(path.join(process.cwd(), "public"));
    const allowedDistRoot = path.resolve(path.join(process.cwd(), "dist"));

    const candidatePaths = [
      path.join(process.cwd(), "public", relClean),
      path.join(process.cwd(), "dist", relClean),
      path.join(process.cwd(), "public", "uploads", "documents", baseName),
      path.join(process.cwd(), "dist", "uploads", "documents", baseName),
      path.join(process.cwd(), "public", "uploads", "documents", decodedName),
      path.join(process.cwd(), "dist", "uploads", "documents", decodedName),
      path.join(process.cwd(), "public", "uploads", baseName),
      path.join(process.cwd(), "dist", "uploads", baseName),
      path.join(process.cwd(), "public", "uploads", decodedName),
      path.join(process.cwd(), "dist", "uploads", decodedName),
      path.join(process.cwd(), "public", "uploads", "documents", decodedName.replace(/[^a-zA-Z0-9._-]/g, "_")),
      path.join(process.cwd(), "dist", "uploads", "documents", decodedName.replace(/[^a-zA-Z0-9._-]/g, "_")),
      path.join(process.cwd(), "public", "uploads", "stemgedrag", baseName),
      path.join(process.cwd(), "dist", "uploads", "stemgedrag", baseName),
      path.join(process.cwd(), "public", "uploads", "fractiestukken", baseName),
      path.join(process.cwd(), "dist", "uploads", "fractiestukken", baseName),
    ];

    for (const p of candidatePaths) {
      const resolved = path.resolve(p);
      // Strictly verify that the path is safely contained within public or dist root
      if (
        !resolved.startsWith(allowedPublicRoot + path.sep) &&
        !resolved.startsWith(allowedDistRoot + path.sep)
      ) {
        continue;
      }

      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        const ext = path.extname(resolved).toLowerCase();
        if (ext === ".pdf") {
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", `inline; filename="${baseName}"`);
        } else if (ext === ".jpg" || ext === ".jpeg") {
          res.setHeader("Content-Type", "image/jpeg");
        } else if (ext === ".png") {
          res.setHeader("Content-Type", "image/png");
        }
        return res.sendFile(resolved);
      }
    }

    // Only synthesize official default PDF on-demand if the requested file is one of the default document filenames
    let targetPdfName = "";
    if (baseName === "statuten_osl.pdf" || baseName === "statuten_lijstvanandel.pdf" || baseName === "statuten.pdf") {
      targetPdfName = baseName === "statuten_lijstvanandel.pdf" ? "statuten_lijstvanandel.pdf" : "statuten_osl.pdf";
    } else if (baseName === "huishoudelijk_reglement.pdf" || baseName === "huishoudelijk.pdf") {
      targetPdfName = "huishoudelijk_reglement.pdf";
    } else if (baseName === "integriteitscode_osl.pdf" || baseName === "integriteitscode_lijstvanandel.pdf" || baseName === "integriteit.pdf") {
      targetPdfName = baseName === "integriteitscode_lijstvanandel.pdf" ? "integriteitscode_lijstvanandel.pdf" : "integriteitscode_osl.pdf";
    } else if (baseName === "bestuursreglement.pdf") {
      targetPdfName = "bestuursreglement.pdf";
    } else if (baseName === "kandidaatstellingsreglement.pdf") {
      targetPdfName = "kandidaatstellingsreglement.pdf";
    }

    if (targetPdfName) {
      try {
        const genPath = await ensureBestuurDocumentPdf(targetPdfName);
        if (genPath && fs.existsSync(genPath)) {
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", `inline; filename="${targetPdfName}"`);
          return res.sendFile(genPath);
        }
      } catch (genErr) {
        console.warn(`[DOC VIEW] Kon PDF niet on-demand genereren voor ${targetPdfName}:`, genErr);
      }
    }

    return res.status(404).json({ error: `Document '${baseName}' kon niet worden gevonden op de server.` });
  });

  // Dedicated direct routes for core party documents
  app.get(["/statuten", "/statuten.pdf", "/api/statuten"], async (req: any, res: any) => {
    try {
      const genPath = await ensureBestuurDocumentPdf("statuten_osl.pdf");
      if (genPath && fs.existsSync(genPath)) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", 'inline; filename="statuten_osl.pdf"');
        return res.sendFile(genPath);
      }
    } catch (_e) {
      console.debug("[DOC ROUTE] Statuten fallback to view endpoint");
    }
    res.redirect("/api/document/view?file=statuten_osl.pdf");
  });

  app.get(["/huishoudelijk-reglement", "/huishoudelijk-reglement.pdf", "/api/huishoudelijk-reglement"], async (req: any, res: any) => {
    try {
      const genPath = await ensureBestuurDocumentPdf("huishoudelijk_reglement.pdf");
      if (genPath && fs.existsSync(genPath)) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", 'inline; filename="huishoudelijk_reglement.pdf"');
        return res.sendFile(genPath);
      }
    } catch (_e) {
      console.debug("[DOC ROUTE] Huishoudelijk reglement fallback to view endpoint");
    }
    res.redirect("/api/document/view?file=huishoudelijk_reglement.pdf");
  });

  app.get(["/integriteitscode", "/integriteitscode.pdf", "/api/integriteitscode"], async (req: any, res: any) => {
    try {
      const genPath = await ensureBestuurDocumentPdf("integriteitscode_osl.pdf");
      if (genPath && fs.existsSync(genPath)) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", 'inline; filename="integriteitscode_osl.pdf"');
        return res.sendFile(genPath);
      }
    } catch (_e) {
      console.debug("[DOC ROUTE] Integriteitscode fallback to view endpoint");
    }
    res.redirect("/api/document/view?file=integriteitscode_osl.pdf");
  });

  app.get(["/bestuursreglement", "/bestuursreglement.pdf", "/api/bestuursreglement"], async (req: any, res: any) => {
    try {
      const genPath = await ensureBestuurDocumentPdf("bestuursreglement.pdf");
      if (genPath && fs.existsSync(genPath)) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", 'inline; filename="bestuursreglement.pdf"');
        return res.sendFile(genPath);
      }
    } catch (_e) {
      console.debug("[DOC ROUTE] Bestuursreglement fallback to view endpoint");
    }
    res.redirect("/api/document/view?file=bestuursreglement.pdf");
  });

  app.get(["/kandidaatstellingsreglement", "/kandidaatstellingsreglement.pdf", "/api/kandidaatstellingsreglement"], async (req: any, res: any) => {
    try {
      const genPath = await ensureBestuurDocumentPdf("kandidaatstellingsreglement.pdf");
      if (genPath && fs.existsSync(genPath)) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", 'inline; filename="kandidaatstellingsreglement.pdf"');
        return res.sendFile(genPath);
      }
    } catch (_e) {
      console.debug("[DOC ROUTE] Kandidaatstellingsreglement fallback to view endpoint");
    }
    res.redirect("/api/document/view?file=kandidaatstellingsreglement.pdf");
  });

  // Dedicated alias for organization docs
  app.get("/api/organization-docs/view", (req: any, res: any) => {
    const file = req.query.file || req.query.path || "";
    res.redirect(`/api/document/view?file=${encodeURIComponent(file)}`);
  });

  // Guaranteed endpoint for viewing and embedding interactive .html dataproducts (Folium kaarten, Plotly etc.)
  app.get("/api/dataproduct/view", (req: any, res: any) => {
    const rawFile = req.query.file || req.query.path || "";
    if (!rawFile || typeof rawFile !== "string") {
      return res.status(400).json({ error: "Geen bestandspad opgegeven" });
    }

    // Only allow .html dataproducts and block sensitive files
    const cleanPath = rawFile.replace(/^\/+/, "").replace(/\.\./g, "");
    const baseName = path.basename(cleanPath);
    if (!baseName.toLowerCase().endsWith(".html")) {
      return res.status(403).json({ error: "Toegang geweigerd: Alleen interactieve HTML dataproducten zijn toegestaan." });
    }

    const allowedPublicRoot = path.resolve(path.join(process.cwd(), "public"));
    const allowedDistRoot = path.resolve(path.join(process.cwd(), "dist"));

    const candidatePaths = [
      path.join(process.cwd(), "public", "uploads", "dataproducts", baseName),
      path.join(process.cwd(), "dist", "uploads", "dataproducts", baseName),
      path.join(process.cwd(), "public", "uploads", baseName),
      path.join(process.cwd(), "dist", "uploads", baseName)
    ];

    for (const p of candidatePaths) {
      const resolved = path.resolve(p);
      if (!resolved.startsWith(allowedPublicRoot) && !resolved.startsWith(allowedDistRoot)) {
        continue;
      }

      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Frame-Options", "SAMEORIGIN");
        res.setHeader("Access-Control-Allow-Origin", "*");

        try {
          let htmlContent = fs.readFileSync(resolved, "utf-8");
          const resizeScript = `<script>
            (function() {
              function sendHeight() {
                try {
                  var body = document.body, html = document.documentElement;
                  var h = Math.max(
                    body ? body.scrollHeight : 0,
                    body ? body.offsetHeight : 0,
                    html ? html.clientHeight : 0,
                    html ? html.scrollHeight : 0,
                    html ? html.offsetHeight : 0
                  );
                  if (h > 100) {
                    window.parent.postMessage({ type: 'dataproduct-resize', height: h }, '*');
                  }
                } catch(e) {}
              }
              window.addEventListener('load', sendHeight);
              window.addEventListener('resize', sendHeight);
              if (window.ResizeObserver && document.body) {
                try { new ResizeObserver(sendHeight).observe(document.body); } catch(e) {}
              }
              setInterval(sendHeight, 800);
              sendHeight();
            })();
          </script>`;
          if (htmlContent.includes("</body>")) {
            htmlContent = htmlContent.replace("</body>", `${resizeScript}</body>`);
          } else {
            htmlContent += resizeScript;
          }
          return res.send(htmlContent);
        } catch (e) {
          return res.sendFile(resolved);
        }
      }
    }

    return res.status(404).json({ error: `Dataproduct '${baseName}' kon niet worden gevonden op de server.` });
  });

  const ALLOWED_IMAGE_WIDTHS = [128, 256, 320, 400, 480, 640, 768, 960, 1280, 1600];
  const snapImageWidth = (rawW: unknown): number | null => {
    const parsed = Number(rawW);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    for (const w of ALLOWED_IMAGE_WIDTHS) {
      if (parsed <= w) return w;
    }
    return 1600;
  };

  const imageCacheDir = path.join(uploadsPath, "image-cache");
  const getOrCreateOptimizedWebp = async (
    sourcePath: string,
    targetWidth: number | null
  ): Promise<string | null> => {
    const sharp = await getSafeSharp();
    if (!sharp) return null;
    try {
      const stat = fs.statSync(sourcePath);
      const effectiveW = targetWidth || 1600;
      const cacheKey = crypto
        .createHash("sha1")
        .update(`${sourcePath}|${stat.mtimeMs}|${stat.size}|${effectiveW}|webp78`)
        .digest("hex");
      if (!fs.existsSync(imageCacheDir)) {
        fs.mkdirSync(imageCacheDir, { recursive: true });
      }
      const cachedFile = path.join(imageCacheDir, `${cacheKey}.webp`);
      if (fs.existsSync(cachedFile) && fs.statSync(cachedFile).size > 0) {
        return cachedFile;
      }
      const tmpFile = `${cachedFile}.${process.pid}.${Date.now()}.tmp`;
      await sharp(sourcePath)
        .rotate()
        .resize({ width: effectiveW, withoutEnlargement: true })
        .webp({ quality: 78, alphaQuality: 90, effort: 4 })
        .toFile(tmpFile);
      fs.renameSync(tmpFile, cachedFile);
      return cachedFile;
    } catch {
      return null;
    }
  };

  // Guaranteed endpoint for viewing images (supports responsive width ?w= & WebP ?fmt=webp with disk cache)
  app.get("/api/image/view", async (req: any, res: any) => {
    const rawFile = req.query.file || req.query.path || "";
    if (!rawFile || typeof rawFile !== "string") {
      return res.status(400).json({ error: "Geen bestandspad opgegeven" });
    }

    let decodedFile = rawFile;
    try {
      decodedFile = decodeURIComponent(rawFile);
    } catch {
      decodedFile = rawFile;
    }

    const cleanPath = decodedFile.split("?")[0].replace(/^\/+/, "").replace(/\.\./g, "");
    const baseName = path.basename(cleanPath);
    const subdirs = ["news", "fractieleden", "stemgedrag", "wijken", "events", "videos", "documents", "dataproducts"];

    const candidatePaths = [
      path.join(process.cwd(), "public", cleanPath),
      path.join(process.cwd(), "dist", cleanPath),
      path.join(process.cwd(), "public", "uploads", baseName),
      path.join(process.cwd(), "dist", "uploads", baseName)
    ];

    for (const sub of subdirs) {
      candidatePaths.push(path.join(process.cwd(), "public", "uploads", sub, baseName));
      candidatePaths.push(path.join(process.cwd(), "dist", "uploads", sub, baseName));
    }

    const sendOriginal = (filePath: string) => {
      const ext = path.extname(filePath).toLowerCase();
      if (ext === ".png") res.setHeader("Content-Type", "image/png");
      else if (ext === ".jpg" || ext === ".jpeg") res.setHeader("Content-Type", "image/jpeg");
      else if (ext === ".webp") res.setHeader("Content-Type", "image/webp");
      else if (ext === ".svg") res.setHeader("Content-Type", "image/svg+xml");
      else if (ext === ".gif") res.setHeader("Content-Type", "image/gif");
      return res.sendFile(filePath, { dotfiles: "allow" }, (err: any) => {
        if (err && !res.headersSent) {
          res.status(404).json({ error: `Afbeelding '${baseName}' kon niet worden gelezen.` });
        }
      });
    };

    for (const p of candidatePaths) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
        const ext = path.extname(p).toLowerCase();
        const reqWidth = snapImageWidth(req.query.w);
        const wantsWebp =
          req.query.fmt === "webp" ||
          (req.query.fmt !== "raw" &&
            (reqWidth !== null || (req.headers.accept || "").includes("image/webp")));

        if (wantsWebp && /\.(png|jpe?g|webp)$/i.test(ext)) {
          const optimizedPath = await getOrCreateOptimizedWebp(p, reqWidth);
          if (optimizedPath) {
            if (req.query.fmt !== "webp") {
              res.setHeader("Vary", "Accept");
            }
            res.setHeader("Content-Type", "image/webp");
            return res.sendFile(optimizedPath, { dotfiles: "allow" }, (err: any) => {
              if (err && !res.headersSent) {
                sendOriginal(p);
              }
            });
          }
        }

        return sendOriginal(p);
      }
    }

    return res.status(404).json({ error: `Afbeelding '${baseName}' kon niet worden gevonden op de server.` });
  });

  // Dedicated high-performance Open Graph & WhatsApp Link Preview image optimizer (< 150KB, 1200x630 JPEG)
  const ogImageCache = new Map<string, { buffer: Buffer; timestamp: number }>();

  app.get("/api/og-image", async (req: any, res: any) => {
    try {
      const rawUrl = req.query.url || req.query.path || "";
      const targetStr = typeof rawUrl === "string" ? rawUrl.trim() : "";
      const cacheKey = targetStr || "default";

      // 1. Serve from in-memory cache if available (< 5ms response time)
      const cached = ogImageCache.get(cacheKey);
      if (cached && (Date.now() - cached.timestamp < 3600 * 1000 * 24)) {
        res.setHeader("Content-Type", "image/jpeg");
        res.setHeader("Content-Length", cached.buffer.length);
        res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400");
        res.setHeader("Access-Control-Allow-Origin", "*");
        return res.send(cached.buffer);
      }

      let inputBuffer: Buffer | null = null;

      // 2. Fetch external image URL (e.g. Cloudflare R2, Unsplash, YouTube)
      if (targetStr.startsWith("http://") || targetStr.startsWith("https://")) {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 4000);
          const response = await fetch(targetStr, {
            signal: controller.signal,
            headers: { "User-Agent": "OnafhankelijkSteenwijkerland-OGBot/1.0" }
          });
          clearTimeout(timeout);
          if (response.ok) {
            const arr = await response.arrayBuffer();
            inputBuffer = Buffer.from(arr);
          }
        } catch (fetchErr) {
          console.warn("[OG IMAGE] Kon externe afbeelding niet downloaden:", targetStr, fetchErr);
        }
      }

      // 3. Search local filesystem for the file if not loaded from URL
      if (!inputBuffer && targetStr) {
        const cleanPath = targetStr.split("?")[0].replace(/^\/+/, "").replace(/\.\./g, "");
        const baseName = path.basename(cleanPath);
        const subdirs = ["news", "events", "fractieleden", "wijken", "videos", "documents", "dataproducts"];

        const candidatePaths = [
          path.join(process.cwd(), "public", cleanPath),
          path.join(process.cwd(), "dist", cleanPath),
          path.join(process.cwd(), cleanPath),
          path.join(process.cwd(), "public", "assets", baseName),
          path.join(process.cwd(), "dist", "assets", baseName),
          path.join(process.cwd(), "public", "uploads", baseName),
          path.join(process.cwd(), "dist", "uploads", baseName),
        ];

        for (const sub of subdirs) {
          candidatePaths.push(path.join(process.cwd(), "public", "uploads", sub, baseName));
          candidatePaths.push(path.join(process.cwd(), "dist", "uploads", sub, baseName));
        }

        for (const p of candidatePaths) {
          if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            inputBuffer = fs.readFileSync(p);
            break;
          }
        }
      }

      // 4. Default fallback image if target was missing or unreadable
      if (!inputBuffer) {
        const defaultCandidates = [
          path.join(process.cwd(), "public", "assets", "markt-steenwijk.jpg"),
          path.join(process.cwd(), "dist", "assets", "markt-steenwijk.jpg"),
          path.join(process.cwd(), "public", "assets", "hero-banner.jpg"),
          path.join(process.cwd(), "public", "apple-touch-icon.png"),
        ];
        for (const p of defaultCandidates) {
          if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            inputBuffer = fs.readFileSync(p);
            break;
          }
        }
      }

      let finalBuffer: Buffer;
      const sharpLib = await getSafeSharp();

      if (inputBuffer) {
        if (sharpLib) {
          try {
            finalBuffer = await sharpLib(inputBuffer)
              .resize(1200, 630, {
                fit: "cover",
                position: "center",
              })
              .flatten({ background: { r: 15, g: 23, b: 42 } })
              .jpeg({
                quality: 82,
                progressive: true,
                mozjpeg: true,
              })
              .toBuffer();
          } catch {
            finalBuffer = inputBuffer;
          }
        } else {
          finalBuffer = inputBuffer;
        }
      } else {
        if (sharpLib) {
          try {
            finalBuffer = await sharpLib({
              create: {
                width: 1200,
                height: 630,
                channels: 3,
                background: { r: 15, g: 23, b: 42 },
              }
            })
              .jpeg({ quality: 82 })
              .toBuffer();
          } catch {
            finalBuffer = Buffer.from("");
          }
        } else {
          finalBuffer = Buffer.from("");
        }
      }

      // Cache eviction policy (keep max 200 entries in RAM)
      if (ogImageCache.size > 200) {
        const firstKey = ogImageCache.keys().next().value;
        if (firstKey) ogImageCache.delete(firstKey);
      }
      ogImageCache.set(cacheKey, { buffer: finalBuffer, timestamp: Date.now() });

      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Content-Length", finalBuffer.length);
      res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400");
      res.setHeader("Access-Control-Allow-Origin", "*");
      return res.send(finalBuffer);
    } catch (err) {
      console.error("[OG IMAGE FOUT]:", err);
      res.status(500).send("Fout bij genereren van preview afbeelding");
    }
  });

  // Automatic WebP + responsive width negotiation for direct /uploads/*.png|jpg requests
  const negotiateUploadedWebp = async (req: any, res: any, next: any) => {
    if (req.method !== "GET" || req.query.raw === "1" || req.query.download === "1") {
      return next();
    }
    let decodedPath = req.path || "";
    try {
      decodedPath = decodeURIComponent(decodedPath);
    } catch {
      decodedPath = req.path || "";
    }
    const reqPath = decodedPath.replace(/^\/+/, "").replace(/\.\./g, "");
    if (!/\.(png|jpe?g)$/i.test(reqPath)) {
      return next();
    }
    const reqWidth = snapImageWidth(req.query.w);
    const acceptsWebp = (req.headers.accept || "").includes("image/webp") || req.query.fmt === "webp";
    if (!acceptsWebp && !reqWidth) {
      return next();
    }
    const candidates = [
      path.join(uploadsPath, reqPath),
      path.join(distUploadsPath, reqPath),
    ];
    for (const cand of candidates) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        if (fs.statSync(cand).size <= 4096 && !reqWidth) {
          return next();
        }
        const optimized = await getOrCreateOptimizedWebp(cand, reqWidth);
        if (optimized) {
          res.setHeader("Access-Control-Allow-Origin", "*");
          res.setHeader("Vary", "Accept");
          res.setHeader("Content-Type", "image/webp");
          res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
          return res.sendFile(optimized, { dotfiles: "allow" }, (err: any) => {
            if (err && !res.headersSent) {
              next();
            }
          });
        }
        break;
      }
    }
    return next();
  };

  // Serve static uploads from BOTH public/uploads AND dist/uploads
  app.use("/uploads", negotiateUploadedWebp);
  app.use("/public/uploads", negotiateUploadedWebp);
  app.use("/api/uploads", negotiateUploadedWebp);
  app.use("/uploads", express.static(uploadsPath, staticUploadsOptions));
  app.use("/uploads", express.static(distUploadsPath, staticUploadsOptions));
  app.use("/public/uploads", express.static(uploadsPath, staticUploadsOptions));
  app.use("/public/uploads", express.static(distUploadsPath, staticUploadsOptions));
  app.use("/api/uploads", express.static(uploadsPath, staticUploadsOptions));
  app.use("/api/uploads", express.static(distUploadsPath, staticUploadsOptions));

  // Serve static public assets (/assets, /maps, and public root) with fallback
  const publicDir = path.join(process.cwd(), "public");
  const publicAssetsDir = path.join(publicDir, "assets");
  const distAssetsDir = path.join(process.cwd(), "dist", "assets");
  const staticAssetsOptions = {
    maxAge: "365d",
    setHeaders: (res: any, filePath: string) => {
      if (/\.(jpg|jpeg|png|webp|avif|svg|ico|woff2?)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
        res.setHeader("Access-Control-Allow-Origin", "*");
      }
    }
  };

  app.use("/assets", express.static(publicAssetsDir, staticAssetsOptions));
  app.use("/assets", express.static(distAssetsDir, staticAssetsOptions));
  app.use("/public/assets", express.static(publicAssetsDir, staticAssetsOptions));
  app.use("/public/assets", express.static(distAssetsDir, staticAssetsOptions));
  app.use("/maps", express.static(path.join(publicDir, "maps"), staticAssetsOptions));
  app.use("/maps", express.static(path.join(process.cwd(), "dist", "maps"), staticAssetsOptions));

  // Explicit OpenGraph root asset handler so social crawlers always receive 200 image/webp
  app.get("/8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp", (_req: any, res: any, next: any) => {
    const candidates = [
      path.join(publicDir, "8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp"),
      path.join(process.cwd(), "dist", "8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp"),
      path.join(process.cwd(), "8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp"),
    ];
    for (const file of candidates) {
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.setHeader("Content-Type", "image/webp");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cache-Control", "public, max-age=2592000, s-maxage=31536000, stale-while-revalidate=86400");
        return res.sendFile(file);
      }
    }
    next();
  });

  // Fallback handler for /assets when direct static match didn't find the file
  app.use(["/assets", "/public/assets"], (req: any, res: any, next: any) => {
    const rawPath = req.path || "";
    const cleanPath = rawPath.replace(/^\/+/, "").replace(/\.\./g, "");
    const baseName = path.basename(cleanPath);

    const candidatePaths = [
      path.join(publicAssetsDir, cleanPath),
      path.join(distAssetsDir, cleanPath),
      path.join(publicAssetsDir, baseName),
      path.join(distAssetsDir, baseName),
      path.join(publicDir, cleanPath),
      path.join(process.cwd(), "dist", cleanPath),
    ];

    for (const p of candidatePaths) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cache-Control", "public, max-age=2592000, immutable");
        const ext = path.extname(p).toLowerCase();
        if (ext === ".png") res.setHeader("Content-Type", "image/png");
        else if (ext === ".jpg" || ext === ".jpeg") res.setHeader("Content-Type", "image/jpeg");
        else if (ext === ".webp") res.setHeader("Content-Type", "image/webp");
        else if (ext === ".svg") res.setHeader("Content-Type", "image/svg+xml");
        else if (ext === ".ico") res.setHeader("Content-Type", "image/x-icon");
        return res.sendFile(p);
      }
    }
    next();
  });

  // Fallback handler for /uploads when direct static match didn't find the file
  app.use("/uploads", async (req: any, res: any) => {
    const rawPath = req.path || "";
    const cleanPath = rawPath.replace(/^\/+/, "").replace(/\.\./g, "");
    const baseName = path.basename(cleanPath);
    const subdirs = ["thumbnails", "news", "dataproducts", "fractieleden", "stemgedrag", "documents", "videos", "events", "wijken"];

    const candidatePaths = [
      path.join(uploadsPath, cleanPath),
      path.join(distUploadsPath, cleanPath),
      path.join(uploadsPath, baseName),
      path.join(distUploadsPath, baseName)
    ];

    for (const sub of subdirs) {
      candidatePaths.push(path.join(uploadsPath, sub, baseName));
      candidatePaths.push(path.join(distUploadsPath, sub, baseName));
    }

    for (const p of candidatePaths) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        if (p.endsWith(".pdf")) {
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", "inline");
        } else if (p.endsWith(".html") || p.endsWith(".htm")) {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("X-Frame-Options", "SAMEORIGIN");
        } else if (/\.(jpg|jpeg|png|webp|svg|gif)$/i.test(p)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable");
          const ext = path.extname(p).toLowerCase();
          if (ext === ".png") res.setHeader("Content-Type", "image/png");
          else if (ext === ".jpg" || ext === ".jpeg") res.setHeader("Content-Type", "image/jpeg");
          else if (ext === ".webp") res.setHeader("Content-Type", "image/webp");
          else if (ext === ".svg") res.setHeader("Content-Type", "image/svg+xml");
        }
        return res.sendFile(p);
      }
    }

    // Dynamic on-demand pre-bake if a static video thumbnail (/uploads/thumbnails/video-{id}.webp or .jpg) was requested before boot warm-up finished
    const thumbMatch = baseName.match(/^video-([a-zA-Z0-9_-]+)\.(webp|jpg|jpeg)$/i);
    if (thumbMatch) {
      try {
        const requestedVidId = thumbMatch[1];
        const requestedExt = thumbMatch[2].toLowerCase();
        const db = getDb();
        const video = (db.videos || []).find((v: any) => String(v.id) === String(requestedVidId)) || {
          id: requestedVidId,
          title: "het raadsvoorstel",
          category: "Raadsdebat",
        };
        const format = requestedExt === "webp" ? "webp" : "jpeg";
        const buf = await generateVideoThumbnailBuffer(video, db, format);
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Content-Type", format === "webp" ? "image/webp" : "image/jpeg");
        res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable");
        return res.send(buf);
      } catch (thumbErr) {
        console.warn("[UPLOADS THUMBNAIL FALLBACK ERROR]:", thumbErr);
      }
    }

    return res.status(404).json({ error: `Upload '${baseName}' niet gevonden op server.` });
  });

  // Middleware for checking auth & admin
  const requireAuth = (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    let token: string | undefined;

    if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
      token = authHeader.slice(7).trim();
    } else if (req.query && typeof req.query.token === "string" && req.query.token.trim()) {
      token = req.query.token.trim();
    }

    if (!token) {
      return res.status(401).json({ error: "Niet geautoriseerd: geen sessietoken gevonden. Log alstublieft opnieuw in.", code: "NO_TOKEN" });
    }
    if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
      token = token.slice(1, -1).trim();
    }
    if (!token || token === "null" || token === "undefined" || token === "") {
      return res.status(401).json({ error: "Niet geautoriseerd: ongeldig sessietoken. Log alstublieft opnieuw in.", code: "NO_TOKEN" });
    }
    try {
      let decoded: any;
      try {
        decoded = jwt.verify(token, JWT_SECRET);
      } catch (err: any) {
        // Fallback for transition if JWT_SECRET was newly loaded or updated in .env
        let recovered = false;
        const candidateSecrets = [
          process.env.JWT_SECRET,
          "super-secret-dev-key",
          "vervang_dit_door_een_willekeurige_geheime_sleutel_van_minstens_32_tekens",
        ].filter(Boolean) as string[];

        for (const candidate of candidateSecrets) {
          if (candidate !== JWT_SECRET) {
            try {
              decoded = jwt.verify(token, candidate);
              recovered = true;
              break;
            } catch (_verifyErr) {
              // Try next fallback secret
            }
          }
        }
        if (!recovered) {
          throw err;
        }
      }

      if (decoded?.purpose === "2fa_challenge") {
        return res.status(401).json({ error: "Tweestapsverificatie nog niet afgerond. Voer eerst uw authenticatiecode in.", code: "TWO_FACTOR_REQUIRED" });
      }

      const db = getDb();
      const user = db.users.find((u: any) => String(u.id) === String(decoded.id) || (decoded.username && u.username === decoded.username));
      if (!user) {
        return res.status(401).json({ error: "Gebruiker niet gevonden of sessie ongeldig. Log opnieuw in.", code: "USER_NOT_FOUND" });
      }
      req.user = user;
      next();
    } catch (error: any) {
      const isExpired = error?.name === "TokenExpiredError";
      return res.status(401).json({
        error: isExpired
          ? "Uw inlogsessie is verlopen. Log alstublieft even opnieuw in via het menu."
          : "Uw inlogsessie is niet meer geldig of vernieuwd. Log alstublieft even opnieuw in via het menu.",
        code: isExpired ? "TOKEN_EXPIRED" : "INVALID_TOKEN",
      });
    }
  };

  const requireAdmin = (req: any, res: any, next: any) => {
    const role = String(req.user?.role || "").toLowerCase().trim();
    if (role !== 'admin' && role !== 'superadmin' && role !== 'voorzitter' && role !== 'secretaris' && role !== 'bestuur' && role !== 'key-user') {
      return res.status(403).json({ error: "Toegang geweigerd: beheerdersrechten vereist" });
    }
    next();
  };

  const requireTreasurerOrAdmin = (req: any, res: any, next: any) => {
    if (req.user.role !== 'admin' && req.user.role !== 'penningmeester') {
      return res.status(403).json({ error: "Toegang geweigerd: beheerders- of penningmeestersrechten vereist" });
    }
    next();
  };

  const requireSecretaryOrAdmin = (req: any, res: any, next: any) => {
    if (req.user.role !== 'admin' && req.user.role !== 'secretaris') {
      return res.status(403).json({ error: "Toegang geweigerd: beheerders- of secretarisrechten vereist" });
    }
    next();
  };

  const requireChairmanOrAdmin = (req: any, res: any, next: any) => {
    if (req.user.role !== 'admin' && req.user.role !== 'voorzitter') {
      return res.status(403).json({ error: "Toegang geweigerd: beheerders- of voorzittersrechten vereist" });
    }
    next();
  };

  const requireBoardOrAdmin = (req: any, res: any, next: any) => {
    if (req.user.role !== 'admin' && req.user.role !== 'key-user' && req.user.role !== 'voorzitter' && req.user.role !== 'secretaris' && req.user.role !== 'penningmeester' && req.user.role !== 'bestuur') {
      return res.status(403).json({ error: "Toegang geweigerd: bestuurs-, beheerders- of key-userrechten vereist" });
    }
    next();
  };

  const requireVolunteerOrAdmin = (req: any, res: any, next: any) => {
    if (req.user.role !== 'admin' && req.user.role !== 'vrijwilliger') {
      return res.status(403).json({ error: "Toegang geweigerd: beheerders- of vrijwilligersrechten vereist" });
    }
    next();
  };

  const requireKeyUserOrAdmin = (req: any, res: any, next: any) => {
    if (req.user.role !== 'admin' && req.user.role !== 'key-user' && req.user.role !== 'voorzitter') {
      return res.status(403).json({ error: "Toegang geweigerd: beheerder- of key-userrechten vereist" });
    }
    next();
  };

  const requireCouncilOrAdmin = (req: any, res: any, next: any) => {
    if (req.user.role !== 'admin' && req.user.role !== 'key-user' && req.user.role !== 'raadslid' && req.user.role !== 'fractielid' && req.user.role !== 'voorzitter' && req.user.role !== 'bestuur' && req.user.role !== 'secretaris' && req.user.role !== 'penningmeester') {
      return res.status(403).json({ error: "Toegang geweigerd: alleen toegankelijk voor raadsleden, fractieleden of het bestuur." });
    }
    next();
  };

  const optionalAuth = (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      req.user = null;
      return next();
    }
    const token = authHeader.split(" ")[1];
    if (!token) {
      req.user = null;
      return next();
    }
    try {
      const decoded: any = jwt.verify(token, JWT_SECRET);
      const db = getDb();
      const user = (db.users || []).find((u: any) => u.id === decoded.id || u.username === decoded.username);
      req.user = user || decoded;
    } catch (_err) {
      req.user = null;
    }
    next();
  };

  // Module feature-flag middlewares (.env: ENABLE_PODCASTS, ENABLE_NEWSLETTER, ENABLE_SSO_DATAPRODUCTS, ENABLE_COUNCIL_AUDIT_LOGS)
  const requirePodcastsEnabled = (_req: any, res: any, next: any) => {
    if (!getFeatureFlags().podcasts) {
      return res.status(403).json({ error: "Podcastmodule is uitgeschakeld via .env (ENABLE_PODCASTS=0).", code: "MODULE_DISABLED" });
    }
    next();
  };

  const requireNewsletterEnabled = (_req: any, res: any, next: any) => {
    if (!getFeatureFlags().newsletter) {
      return res.status(403).json({ error: "Nieuwsbrief- & mailingmodule is uitgeschakeld via .env (ENABLE_NEWSLETTER=0).", code: "MODULE_DISABLED" });
    }
    next();
  };

  const requireSsoEnabled = (_req: any, res: any, next: any) => {
    if (!getFeatureFlags().ssoDataproducts) {
      return res.status(403).json({ error: "SSO & Dataproducten module is uitgeschakeld via .env (ENABLE_SSO_DATAPRODUCTS=0).", code: "MODULE_DISABLED" });
    }
    next();
  };

  const requireCouncilAuditEnabled = (_req: any, res: any, next: any) => {
    if (!getFeatureFlags().councilAuditLogs) {
      return res.status(403).json({ error: "Raadsarchief Auditlogs module is uitgeschakeld via .env (ENABLE_COUNCIL_AUDIT_LOGS=0).", code: "MODULE_DISABLED" });
    }
    next();
  };

  const realIpKeyGenerator = (req: any) => ipKeyGenerator(getClientIp(req));

  // Rate Limiting voor anti-spam challenge ophalen
  const captchaChallengeLimiter = rateLimit({
    windowMs: 10 * 60 * 1000, // 10 minuten
    max: 60,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel beveiligingscontroles opgevraagd vanaf dit IP-adres. Wacht enkele minuten.",
      code: "RATE_LIMIT_EXCEEDED"
    }
  });

  // Publiek endpoint om actieve CAPTCHA provider (Cloudflare Turnstile / Google reCAPTCHA / Built-in PoW) op te halen
  app.get("/api/security/captcha-config", captchaChallengeLimiter, (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    return res.json(getPublicCaptchaConfig(req));
  });

  app.post("/api/security/challenge", captchaChallengeLimiter, (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    const cfg = getPublicCaptchaConfig(req);
    return res.json({
      provider: cfg.provider,
      powDifficulty: cfg.powDifficulty,
      challengeToken: cfg.provider === "builtin" ? issueBuiltinChallenge(getClientIp(req)) : null,
    });
  });

  // Rate Limiting: Max 3 belafspraken per IP per uur ter voorkoming van spam / abuse
  const belafspraakLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 uur
    max: 3, // Max 3 verzoeken per uur per IP
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "U heeft te veel belafspraken aangevraagd vanaf dit IP-adres in een kort tijdsbestek. Probeer het over een uur opnieuw.",
      code: "RATE_LIMIT_EXCEEDED"
    }
  });

  // Rate Limiting: Max 5 contactberichten per IP per 30 minuten
  const contactLimiter = rateLimit({
    windowMs: 30 * 60 * 1000, // 30 minuten
    max: 5,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "U heeft te veel berichten verstuurd. Probeer het later opnieuw.",
      code: "RATE_LIMIT_EXCEEDED"
    }
  });

  // Rate Limiting: Max 3 artikel-foutmeldingen per IP per 30 minuten
  const articleErrorLimiter = rateLimit({
    windowMs: 30 * 60 * 1000, // 30 minuten
    max: 3,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "U heeft te veel foutmeldingen ingediend vanaf dit IP-adres. Probeer het over 30 minuten opnieuw.",
      code: "RATE_LIMIT_EXCEEDED"
    }
  });

  // Rate Limiting: Max 10 mislukte inlogpogingen per IP per 15 minuten tegen brute-force & credential stuffing
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minuten
    max: 10, // Max 10 mislukte pogingen per IP
    skipSuccessfulRequests: true, // Succesvolle inlogs tellen niet mee tegen de limiet
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel mislukte inlogpogingen vanaf dit IP-adres. Wacht 15 minuten voordat u het opnieuw probeert.",
      code: "RATE_LIMIT_EXCEEDED"
    }
  });

  // Rate Limiting: Max 5 wachtwoordherstel-aanvragen per IP per 15 minuten tegen spam en e-mail enumeration
  const forgotPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minuten
    max: 5,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel verzoeken voor wachtwoordherstel vanaf dit IP-adres. Probeer het over 15 minuten opnieuw.",
      code: "RATE_LIMIT_EXCEEDED"
    }
  });

  // Rate Limiting: Max 5 registraties per IP per uur ter voorkoming van spam-accounts
  const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 uur
    max: 5,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "U heeft te veel registraties uitgevoerd vanaf dit IP-adres in een kort tijdsbestek. Probeer het over een uur opnieuw.",
      code: "RATE_LIMIT_EXCEEDED"
    }
  });

  // Rate Limiting: Max 10 nieuwsbrief inschrijvingen per IP per uur
  const newsletterLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 uur
    max: 10,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel aanmeldingen vanaf dit IP-adres. Probeer het later opnieuw.",
      code: "RATE_LIMIT_EXCEEDED"
    }
  });

  // Helper to compute whether an account is officially a full 'lid' (active only 24 hours after registration / checkout)
  function computeMembershipDetails(user: any) {
    if (!user) {
      return {
        isFullMember: false,
        isLid: false,
        membershipState: 'unpaid' as const,
        hoursRemaining24h: 24,
        activatedAt: null,
        membershipNotice: 'Geen gebruiker gevonden'
      };
    }

    const isAdmin = user.role === 'admin';
    const isTreasurer = user.role === 'penningmeester';
    const isExempt = user.billingStatus === 'exempt' || isAdmin || isTreasurer;
    const isPaid = user.billingStatus === 'paid' || isExempt;

    if (isAdmin || isTreasurer) {
      return {
        isFullMember: true,
        isLid: true,
        membershipState: 'active' as const,
        hoursRemaining24h: 0,
        activatedAt: user.createdAt || new Date().toISOString(),
        membershipNotice: isTreasurer
          ? 'Penningmeester / bestuursaccount met volledige toegang'
          : 'Beheerdersaccount met volledige toegang'
      };
    }

    if (!isPaid) {
      return {
        isFullMember: false,
        isLid: false,
        membershipState: 'unpaid' as const,
        hoursRemaining24h: 24,
        activatedAt: null,
        membershipNotice: 'Contributie nog niet voldaan'
      };
    }

    // User is paid or exempt. Calculate 24-hour cooldown after registration or payment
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
        membershipState: 'active' as const,
        hoursRemaining24h: 0,
        activatedAt,
        membershipNotice: 'Volwaardig lid met volledige toegang'
      };
    } else {
      return {
        isFullMember: false,
        isLid: false,
        membershipState: 'pending_24h' as const,
        hoursRemaining24h: hoursRemaining,
        activatedAt,
        membershipNotice: `Lidmaatschap in verwerking. Volledige toegang als lid (inclusief stemrecht) is actief over ${hoursRemaining} uur (24 uur na registratie/afrekenen).`
      };
    }
  }

  function getSafeUserWithMembership(user: any) {
    const {
      password,
      failedLoginAttempts,
      lockoutUntil,
      resetToken,
      resetPasswordToken,
      twoFactorSecret,
      twoFactorPendingSecret,
      twoFactorRecoveryCodes,
      twoFactorLastUsedStep,
      ...safeUser
    } = user;
    const memDetails = computeMembershipDetails(user);
    const resolvedEmail = safeUser.email || (safeUser.username?.includes("@") ? safeUser.username : "");
    const newsletterSubscribed = safeUser.newsletterSubscribed !== undefined ? Boolean(safeUser.newsletterSubscribed) : true;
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
      twoFactorEnabledAt: twoFactorEnabled ? (user.twoFactorEnabledAt || null) : null,
      twoFactorRecoveryCodesRemaining: twoFactorEnabled ? twoFactorRecoveryCodesRemaining : 0,
    };
  }

  // Auth Routes
  app.post("/api/register", registerLimiter, async (req, res) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const {
      salutation,
      fullName,
      address,
      city,
      username,
      email,
      password,
      remarks,
      directDebit,
      newsletterSubscribed,
      portalMode,
    } = req.body || {};

    if (typeof username !== "string" || username.trim().length < 2 || username.trim().length > 100) {
      return res.status(400).json({ error: "Gebruikersnaam moet tussen de 2 en 100 tekens zijn." });
    }
    if (typeof password !== "string" || password.length < 6 || password.length > 200) {
      return res.status(400).json({ error: "Wachtwoord moet tussen de 6 en 200 tekens zijn." });
    }
    if (typeof fullName !== "string" || fullName.trim().length < 2 || fullName.trim().length > 150) {
      return res.status(400).json({ error: "Vul een geldige volledige naam in (2 tot 150 tekens)." });
    }

    const cleanUsername = username.trim();
    const cleanFullName = fullName.trim();
    const resolvedEmail = (email && typeof email === "string")
      ? email.trim()
      : (cleanUsername.includes("@") ? cleanUsername : "");

    if (resolvedEmail && !isValidEmailStrict(resolvedEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const cleanRemarks = typeof remarks === "string" ? remarks.trim().slice(0, 2000) : "";
    if (countUrlsInText(cleanRemarks) > 2) {
      return res.status(400).json({ error: "Opmerkingen mogen maximaal 2 weblinks bevatten." });
    }

    const dupGuard = checkDuplicateSubmissionFlood("register", `${getClientIp(req)}:${cleanUsername}`, 10 * 60 * 1000, 3);
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const isPortalReg = Boolean(portalMode);
    const db = getDb();
    if (db.users.find((u: any) => (u.username || "").toLowerCase() === cleanUsername.toLowerCase())) {
      return res.status(400).json({ error: "Gebruikersnaam is al in gebruik." });
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    const isFirstUser = db.users.length === 0;
    const isAdminUser = cleanUsername === 'admin' || isFirstUser;

    const assignedMunicipality = "steenwijkerland";

    const settings = db.membershipSettings || {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      interval: "year",
      productName: "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
      description: "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)",
      requirePaymentAtRegistration: true,
    };

    const initialBillingStatus = isAdminUser
      ? 'exempt'
      : (settings.enabled && settings.requirePaymentAtRegistration ? 'pending' : 'paid');

    const newUser: any = {
      id: Date.now().toString(),
      salutation: typeof salutation === "string" ? salutation.trim().slice(0, 30) : "",
      fullName: cleanFullName,
      address: typeof address === "string" ? address.trim().slice(0, 200) : "",
      city: typeof city === "string" ? city.trim().slice(0, 100) : "",
      username: cleanUsername,
      email: resolvedEmail,
      password: hashedPassword,
      remarks: cleanRemarks,
      directDebit: Boolean(directDebit),
      newsletterSubscribed: newsletterSubscribed !== undefined ? Boolean(newsletterSubscribed) : true,
      role: isAdminUser ? 'admin' : 'member',
      isActive: isPortalReg ? false : true,
      portalApproved: isPortalReg ? false : true,
      isPortalUser: isPortalReg,
      municipality: assignedMunicipality,
      billingStatus: initialBillingStatus,
      paidAmount: initialBillingStatus === 'paid' ? Number(settings.amount) || 12 : 0,
      paidAt: initialBillingStatus === 'paid' ? new Date().toISOString() : null,
      paidUntil: initialBillingStatus === 'paid' ? new Date(Date.now() + 365*24*60*60*1000).toISOString() : null,
      stripeCustomerId: null,
      stripeSessionId: null,
      createdAt: new Date().toISOString()
    };

    let checkoutUrl: string | null = null;
    let sessionId: string | null = null;

    if (!isPortalReg && settings.enabled && settings.requirePaymentAtRegistration && !isAdminUser) {
      const stripe = getStripe();
      const origin = resolveRequestOrigin(req);

      if (stripe) {
        try {
          const session = await stripe.checkout.sessions.create({
            line_items: [
              {
                price_data: {
                  currency: (settings.currency || "eur").toLowerCase(),
                  product_data: {
                    name: settings.productName || "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
                    description: settings.description || `Jaarlijkse lidmaatschapscontributie voor ${fullName || username}`,
                  },
                  unit_amount: Math.round((Number(settings.amount) || 12) * 100),
                },
                quantity: 1,
              },
            ],
            mode: "payment",
            customer_email: resolvedEmail && resolvedEmail.includes("@") ? resolvedEmail : undefined,
            client_reference_id: newUser.id,
            metadata: {
              userId: newUser.id,
              username: newUser.username,
              type: "membership_registration",
            },
            success_url: `${origin}/registreren?payment_success=true&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}/registreren?payment_cancelled=true`,
          });

          checkoutUrl = session.url;
          sessionId = session.id;
          newUser.stripeSessionId = session.id;
        } catch (stripeErr: any) {
          console.error("Fout bij aanmaken Stripe checkout sessie:", stripeErr.message);
          // Fallback to simulated test session
          sessionId = `sim_session_${newUser.id}_${Date.now()}`;
          newUser.stripeSessionId = sessionId;
          checkoutUrl = `/registreren?payment_success=true&session_id=${sessionId}&simulated=true`;
        }
      } else {
        // Stripe secret key is not yet set in .env on server
        sessionId = `sim_session_${newUser.id}_${Date.now()}`;
        newUser.stripeSessionId = sessionId;
        checkoutUrl = `/registreren?payment_success=true&session_id=${sessionId}&simulated=true`;
      }
    }

    db.users.push(newUser);
    saveVaultItem("users", newUser);

    const safeUser = getSafeUserWithMembership(newUser);

    if (isPortalReg) {
      return res.status(201).json({
        message: "in afwachting van goedkeuring. De beheerder is op de hoogte.",
        pendingApproval: true,
        user: safeUser
      });
    }

    res.status(201).json({ 
      message: "Registratie succesvol", 
      user: safeUser,
      checkoutUrl,
      sessionId
    });
  });

  const handleLoginLogic = async (req: any, res: any) => {
    // Anti-spam / CAPTCHA / PoW verificatie VOOR bcrypt.compare zodat aanvallers geen CPU kunnen uitputten
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { username, password, rememberMe } = req.body || {};
    if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
      return res.status(400).json({ error: "Gebruikersnaam of e-mailadres en wachtwoord zijn verplicht." });
    }
    if (username.length > 150 || password.length > 200) {
      return res.status(400).json({ error: "Ongeldige lengte van inloggegevens." });
    }

    const identifier = username.trim().toLowerCase();
    const db = getDb();
    const user = db.users.find((u: any) => {
      const uName = (u.username || "").toLowerCase();
      const uEmail = (u.email || "").toLowerCase();
      return uName === identifier || uEmail === identifier;
    });

    // Check of het account tijdelijk vergrendeld is wegens te veel mislukte inlogpogingen
    if (user && user.lockoutUntil && Date.now() < user.lockoutUntil) {
      const remainingMinutes = Math.max(1, Math.ceil((user.lockoutUntil - Date.now()) / 60000));
      return res.status(429).json({
        error: `Dit account is tijdelijk vergrendeld vanwege te veel opeenvolgende mislukte inlogpogingen. Probeer het over ${remainingMinutes} minuten opnieuw.`,
        code: "ACCOUNT_LOCKED"
      });
    }

    if (!user) {
      // Dummy bcrypt vergelijking om timing attacks (user enumeration) te neutraliseren
      await bcrypt.compare(String(password), "$2a$10$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuu").catch(() => {});
      return res.status(401).json({ error: "Ongeldige inloggegevens" });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      const MAX_ATTEMPTS = 5;
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      
      if (user.failedLoginAttempts >= MAX_ATTEMPTS) {
        user.lockoutUntil = Date.now() + 15 * 60 * 1000; // 15 minuten blokkade
        saveVaultItem("users", user);
        return res.status(429).json({
          error: "Dit account is voor 15 minuten vergrendeld wegens 5 opeenvolgende onjuiste inlogpogingen.",
          code: "ACCOUNT_LOCKED"
        });
      }

      saveVaultItem("users", user);
      const remainingAttempts = MAX_ATTEMPTS - user.failedLoginAttempts;
      return res.status(401).json({ 
        error: `Ongeldige inloggegevens. Let op: na nog ${remainingAttempts} mislukte ${remainingAttempts === 1 ? "poging" : "pogingen"} wordt dit account tijdelijk vergrendeld.` 
      });
    }

    // Succesvolle inlog: reset eventuele eerdere gefaalde pogingen en lockout
    if (user.failedLoginAttempts || user.lockoutUntil) {
      user.failedLoginAttempts = 0;
      delete user.lockoutUntil;
      saveVaultItem("users", user);
    }

    // Approval check for accounts awaiting activation
    const isPrivileged = user.role === "admin" || user.role === "key-user" || user.role === "voorzitter";
    if (user.portalApproved === false && !isPrivileged) {
      return res.status(403).json({
        error: "in afwachting van goedkeuring. De beheerder is op de hoogte.",
        pendingApproval: true
      });
    }

    // Optionele 2FA (Google Authenticator) controle voor niet-leden die 2FA hebben ingeschakeld
    if (isTwoFactorActiveForUser(user)) {
      const challenge = createLoginTwoFactorChallenge({
        userId: user.id,
        username: user.username,
        rememberMe: rememberMe !== false,
      });
      return res.status(200).json({
        requiresTwoFactor: true,
        challengeToken: challenge.challengeToken,
        twoFactorMethod: "totp",
        expiresInSeconds: 300,
        accountLabel: user.email || user.username,
        message: "Voer de 6-cijferige code uit Google Authenticator in om het inloggen af te ronden.",
      });
    }

    const tokenExpiresIn = rememberMe !== false ? "365d" : "1d";
    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: tokenExpiresIn });
    const safeUser = getSafeUserWithMembership(user);
    res.status(200).json({ 
      message: "Succesvol ingelogd", 
      user: safeUser,
      token
    });
  };

  app.post("/api/login", loginLimiter, handleLoginLogic);
  app.post("/api/auth/login", loginLimiter, handleLoginLogic);

  const handleVerifyTwoFactorLogin = async (req: any, res: any) => {
    const { challengeToken, code } = req.body || {};
    if (typeof challengeToken !== "string" || !challengeToken.trim()) {
      return res.status(400).json({
        error: "Ongeldige of ontbrekende verificatiesessie. Log opnieuw in.",
        code: "CHALLENGE_EXPIRED",
      });
    }
    if (typeof code !== "string" || !code.trim() || code.length > 32) {
      return res.status(400).json({
        error: "Voer een geldige 6-cijferige Google Authenticator code of herstelcode in.",
      });
    }

    const challenge = getLoginTwoFactorChallenge(challengeToken);
    if (!challenge) {
      return res.status(401).json({
        error: "Uw verificatiesessie is verlopen. Log opnieuw in met uw gebruikersnaam en wachtwoord.",
        code: "CHALLENGE_EXPIRED",
      });
    }

    const db = getDb();
    const user = db.users.find((u: any) => String(u.id) === String(challenge.userId));
    if (!user || !isTwoFactorActiveForUser(user)) {
      consumeLoginTwoFactorChallenge(challenge.challengeToken);
      return res.status(401).json({
        error: "Tweestapsverificatie is niet actief voor dit account. Log opnieuw in.",
        code: "CHALLENGE_EXPIRED",
      });
    }

    if (user.lockoutUntil && Date.now() < user.lockoutUntil) {
      consumeLoginTwoFactorChallenge(challenge.challengeToken);
      const remainingMinutes = Math.max(1, Math.ceil((user.lockoutUntil - Date.now()) / 60000));
      return res.status(429).json({
        error: `Dit account is tijdelijk vergrendeld. Probeer het over ${remainingMinutes} minuten opnieuw.`,
        code: "ACCOUNT_LOCKED",
      });
    }

    const totpResult = verifyTotpCode(user.twoFactorSecret, code, {
      lastUsedStep: typeof user.twoFactorLastUsedStep === "number" ? user.twoFactorLastUsedStep : undefined,
    });

    let verified = false;
    let usedRecoveryCode = false;

    if (totpResult.valid && typeof totpResult.matchedStep === "number") {
      verified = true;
      user.twoFactorLastUsedStep = totpResult.matchedStep;
      saveVaultItem("users", user);
    } else if (totpResult.replayed) {
      return res.status(401).json({
        error: "Deze 6-cijferige code is zojuist al gebruikt. Wacht op de volgende code in Google Authenticator.",
        code: "CODE_REPLAYED",
      });
    } else {
      const recoveryResult = await consumeRecoveryCode(user.twoFactorRecoveryCodes, code);
      if (recoveryResult.matched) {
        verified = true;
        usedRecoveryCode = true;
        user.twoFactorRecoveryCodes = recoveryResult.remainingHashes;
        saveVaultItem("users", user);
      }
    }

    if (!verified) {
      const attemptState = recordFailedChallengeAttempt(challenge.challengeToken);
      if (attemptState.exhausted) {
        return res.status(401).json({
          error: "Te veel onjuiste verificatiecodes. Log opnieuw in met uw gebruikersnaam en wachtwoord.",
          code: "CHALLENGE_EXPIRED",
        });
      }
      return res.status(401).json({
        error: `Ongeldige code. Nog ${attemptState.remainingAttempts} ${attemptState.remainingAttempts === 1 ? "poging" : "pogingen"} over.`,
        remainingAttempts: attemptState.remainingAttempts,
      });
    }

    consumeLoginTwoFactorChallenge(challenge.challengeToken);

    const tokenExpiresIn = challenge.rememberMe ? "365d" : "1d";
    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: tokenExpiresIn });
    const safeUser = getSafeUserWithMembership(user);
    return res.status(200).json({
      message: "Succesvol ingelogd",
      user: safeUser,
      token,
      usedRecoveryCode,
      recoveryCodesRemaining: safeUser.twoFactorRecoveryCodesRemaining,
    });
  };

  app.post("/api/login/verify-2fa", loginLimiter, handleVerifyTwoFactorLogin);
  app.post("/api/auth/login/verify-2fa", loginLimiter, handleVerifyTwoFactorLogin);

  // ==========================================
  // GOOGLE AUTHENTICATOR (TOTP 2FA) BEHEER API
  // ==========================================
  app.get("/api/auth/2fa/status", requireAuth, (req: any, res: any) => {
    const user = req.user;
    const eligible = isRoleEligibleForTwoFactor(user.role);
    const enabled = isTwoFactorActiveForUser(user);
    const recoveryCodesRemaining = enabled && Array.isArray(user.twoFactorRecoveryCodes)
      ? user.twoFactorRecoveryCodes.length
      : 0;
    return res.json({
      eligible,
      enabled,
      enabledAt: enabled ? (user.twoFactorEnabledAt || null) : null,
      recoveryCodesRemaining,
      hasPendingSetup: eligible && !enabled && Boolean(user.twoFactorPendingSecret),
    });
  });

  app.post("/api/auth/2fa/setup", requireAuth, async (req: any, res: any) => {
    const user = req.user;
    if (!isRoleEligibleForTwoFactor(user.role)) {
      return res.status(403).json({
        error: "Tweestapsverificatie met Google Authenticator is beschikbaar voor functionele rollen (niet voor reguliere leden).",
      });
    }
    if (isTwoFactorActiveForUser(user)) {
      return res.status(400).json({
        error: "Tweestapsverificatie is al ingeschakeld voor dit account. Schakel 2FA eerst uit om opnieuw te koppelen.",
      });
    }

    try {
      const secret = generateTotpSecret();
      const accountLabel = user.email || user.username || user.fullName || "gebruiker";
      const otpAuthUri = buildOtpAuthUri(accountLabel, secret);
      const qrCodeDataUrl = await generateTwoFactorQrDataUrl(otpAuthUri);

      user.twoFactorPendingSecret = secret;
      saveVaultItem("users", user);

      return res.json({
        qrCodeDataUrl,
        manualKey: formatBase32SecretForDisplay(secret),
        issuer: "Onafhankelijk Steenwijkerland",
        accountLabel,
      });
    } catch (err) {
      console.error("[2FA SETUP ERROR]", err);
      return res.status(500).json({ error: "Kon geen QR-code voor Google Authenticator genereren." });
    }
  });

  app.post("/api/auth/2fa/confirm", requireAuth, async (req: any, res: any) => {
    const user = req.user;
    if (!isRoleEligibleForTwoFactor(user.role)) {
      return res.status(403).json({
        error: "Tweestapsverificatie is niet beschikbaar voor deze rol.",
      });
    }

    const pendingSecret = typeof user.twoFactorPendingSecret === "string" ? user.twoFactorPendingSecret.trim() : "";
    if (!pendingSecret) {
      return res.status(400).json({
        error: "Er staat geen actieve 2FA-koppeling klaar. Genereer eerst een nieuwe QR-code.",
      });
    }

    const { code } = req.body || {};
    if (typeof code !== "string" || !code.trim()) {
      return res.status(400).json({ error: "Voer de 6-cijferige code uit Google Authenticator in." });
    }

    const check = verifyTotpCode(pendingSecret, code);
    if (!check.valid || typeof check.matchedStep !== "number") {
      return res.status(400).json({
        error: "De ingevoerde 6-cijferige code klopt niet. Controleer de tijd op uw telefoon en probeer de huidige code.",
      });
    }

    const { plainCodes, hashedCodes } = await generateRecoveryCodes(8);
    user.twoFactorSecret = pendingSecret;
    user.twoFactorEnabled = true;
    user.twoFactorEnabledAt = new Date().toISOString();
    user.twoFactorLastUsedStep = check.matchedStep;
    user.twoFactorRecoveryCodes = hashedCodes;
    delete user.twoFactorPendingSecret;
    saveVaultItem("users", user);

    return res.json({
      message: "Tweestapsverificatie met Google Authenticator is ingeschakeld.",
      recoveryCodes: plainCodes,
      user: getSafeUserWithMembership(user),
    });
  });

  app.post("/api/auth/2fa/disable", requireAuth, async (req: any, res: any) => {
    const user = req.user;
    if (!isTwoFactorActiveForUser(user)) {
      return res.status(400).json({ error: "Tweestapsverificatie staat momenteel niet aan." });
    }

    const { password, code } = req.body || {};
    if (typeof password !== "string" || !password || typeof code !== "string" || !code.trim()) {
      return res.status(400).json({
        error: "Vul zowel uw huidige wachtwoord als een geldige Google Authenticator code (of herstelcode) in.",
      });
    }

    const passwordOk = await bcrypt.compare(password, user.password);
    if (!passwordOk) {
      return res.status(401).json({ error: "Onjuist wachtwoord." });
    }

    const totpCheck = verifyTotpCode(user.twoFactorSecret, code, {
      lastUsedStep: typeof user.twoFactorLastUsedStep === "number" ? user.twoFactorLastUsedStep : undefined,
    });
    let codeOk = totpCheck.valid;
    if (!codeOk && !totpCheck.replayed) {
      const recoveryCheck = await consumeRecoveryCode(user.twoFactorRecoveryCodes, code);
      codeOk = recoveryCheck.matched;
    }

    if (!codeOk) {
      return res.status(401).json({
        error: totpCheck.replayed
          ? "Deze code is zojuist al gebruikt. Wacht op de volgende 6-cijferige code."
          : "Ongeldige Google Authenticator code of herstelcode.",
      });
    }

    user.twoFactorEnabled = false;
    delete user.twoFactorSecret;
    delete user.twoFactorPendingSecret;
    delete user.twoFactorRecoveryCodes;
    delete user.twoFactorEnabledAt;
    delete user.twoFactorLastUsedStep;
    saveVaultItem("users", user);

    return res.json({
      message: "Tweestapsverificatie is uitgeschakeld voor uw account.",
      user: getSafeUserWithMembership(user),
    });
  });

  app.post("/api/auth/2fa/recovery-codes/regenerate", requireAuth, async (req: any, res: any) => {
    const user = req.user;
    if (!isTwoFactorActiveForUser(user)) {
      return res.status(400).json({ error: "Tweestapsverificatie staat niet aan voor dit account." });
    }

    const { password, code } = req.body || {};
    if (typeof password !== "string" || !password || typeof code !== "string" || !code.trim()) {
      return res.status(400).json({
        error: "Vul uw wachtwoord en huidige 6-cijferige Google Authenticator code in.",
      });
    }

    const passwordOk = await bcrypt.compare(password, user.password);
    if (!passwordOk) {
      return res.status(401).json({ error: "Onjuist wachtwoord." });
    }

    const totpCheck = verifyTotpCode(user.twoFactorSecret, code, {
      lastUsedStep: typeof user.twoFactorLastUsedStep === "number" ? user.twoFactorLastUsedStep : undefined,
    });
    if (!totpCheck.valid || typeof totpCheck.matchedStep !== "number") {
      return res.status(401).json({
        error: totpCheck.replayed
          ? "Deze code is zojuist al gebruikt. Wacht op de volgende 6-cijferige code."
          : "Ongeldige 6-cijferige Google Authenticator code.",
      });
    }

    const { plainCodes, hashedCodes } = await generateRecoveryCodes(8);
    user.twoFactorLastUsedStep = totpCheck.matchedStep;
    user.twoFactorRecoveryCodes = hashedCodes;
    saveVaultItem("users", user);

    return res.json({
      message: "Nieuwe eenmalige herstelcodes zijn aangemaakt. Oude herstelcodes zijn direct ongeldig.",
      recoveryCodes: plainCodes,
      user: getSafeUserWithMembership(user),
    });
  });

  // ==========================================
  // CENTRALE OSL SSO / IDENTITY PROVIDER API
  // ==========================================
  const ssoTelemetryLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minuut
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel telemetrieverzoeken vanaf dit IP-adres.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const applySsoCors = (req: any, res: any, allowWildcard = false) => {
    const reqOrigin = req.headers.origin;
    if (reqOrigin && isAllowedSsoOrigin(reqOrigin)) {
      res.setHeader("Access-Control-Allow-Origin", reqOrigin);
      res.setHeader("Vary", "Origin");
    } else if (allowWildcard) {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-OSL-Action, X-OSL-Client");
  };

  app.options(
    [
      "/.well-known/jwks.json",
      "/.well-known/openid-configuration",
      "/api/auth/token",
      "/api/auth/verify",
      "/api/auth/userinfo",
      "/api/auth/logout",
      "/api/sso/telemetry",
    ],
    (req: any, res: any) => {
      applySsoCors(req, res, true);
      return res.status(204).end();
    }
  );

  // Publieke RS256 sleutel voor offline JWT-verificatie door gekoppelde dashboards
  app.get("/.well-known/jwks.json", requireSsoEnabled, (_req: any, res: any) => {
    applySsoCors(_req, res, true);
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    return res.json(getJwksResponse());
  });

  // OpenID Connect Discovery metadata
  app.get("/.well-known/openid-configuration", requireSsoEnabled, (req: any, res: any) => {
    applySsoCors(req, res, true);
    const iss = getIssuerBaseUrl();
    return res.json({
      issuer: iss,
      authorization_endpoint: `${iss}/authorize`,
      token_endpoint: `${iss}/api/auth/token`,
      userinfo_endpoint: `${iss}/api/auth/userinfo`,
      jwks_uri: `${iss}/.well-known/jwks.json`,
      end_session_endpoint: `${iss}/sso/logout`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256", "plain"],
      scopes_supported: ["openid", "profile", "email", "export:csv", "export:json"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    });
  });

  // Valideer client_id & redirect_uri voor het /authorize scherm (en /sso/logout)
  app.get("/api/sso/client-info", requireSsoEnabled, (req: any, res: any) => {
    const clientId = typeof req.query.client_id === "string" ? req.query.client_id : "";
    const redirectUri = typeof req.query.redirect_uri === "string" ? req.query.redirect_uri : "";
    const allowed = isAllowedRedirectUri(redirectUri);
    const info = resolveSsoClientInfo(clientId, redirectUri);
    if (!allowed) {
      return res.status(400).json({
        allowed: false,
        ...info,
        error: "Ongeldige of niet-toegestane redirect_uri voor OSL SSO.",
      });
    }
    return res.json({
      allowed: true,
      ...info,
    });
  });

  // Geef een eenmalige autorisatiecode (+ optionele PKCE challenge) af voor de ingelogde gebruiker
  app.post("/api/sso/authorize", requireSsoEnabled, requireAuth, (req: any, res: any) => {
    const {
      client_id,
      redirect_uri,
      state,
      code_challenge,
      code_challenge_method,
      scope,
      nonce,
    } = req.body || {};

    if (!redirect_uri || typeof redirect_uri !== "string" || !isAllowedRedirectUri(redirect_uri)) {
      return res.status(400).json({ error: "Ongeldige of niet-toegestane redirect_uri." });
    }

    const user = req.user;
    const isPrivileged = user.role === "admin" || user.role === "key-user" || user.role === "voorzitter";
    if (user.portalApproved === false && !isPrivileged) {
      return res.status(403).json({ error: "Account wacht nog op goedkeuring van een beheerder." });
    }

    const effectiveClientId = String(client_id || "osl-dataproduct").trim() || "osl-dataproduct";
    const code = createAuthorizationCode({
      userId: String(user.id),
      clientId: effectiveClientId,
      redirectUri: redirect_uri,
      codeChallenge: typeof code_challenge === "string" ? code_challenge : undefined,
      codeChallengeMethod: typeof code_challenge_method === "string" ? code_challenge_method : undefined,
      scope: typeof scope === "string" ? scope : undefined,
      nonce: typeof nonce === "string" ? nonce : undefined,
    });

    const targetUrl = new URL(redirect_uri);
    targetUrl.searchParams.set("code", code);
    if (typeof state === "string" && state.length > 0) {
      targetUrl.searchParams.set("state", state);
    }
    targetUrl.searchParams.set("iss", getIssuerBaseUrl());

    return res.json({
      code,
      state: state || "",
      redirectTo: targetUrl.toString(),
    });
  });

  // Wissel autorisatiecode (+ code_verifier) of refresh_token om voor RS256 JWT access_token
  app.post(
    "/api/auth/token",
    requireSsoEnabled,
    express.urlencoded({ extended: false }),
    loginLimiter,
    (req: any, res: any) => {
      applySsoCors(req, res, true);
      const body = req.body || {};
      const grantType = String(body.grant_type || (body.refresh_token ? "refresh_token" : "authorization_code"));
      const db = getDb();

      if (grantType === "refresh_token") {
        const refreshToken = body.refresh_token;
        if (!refreshToken || typeof refreshToken !== "string") {
          return res.status(400).json({ error: "invalid_request", error_description: "refresh_token ontbreekt." });
        }
        const verified = verifyRefreshToken(refreshToken);
        if (!verified.ok) {
          return res.status(401).json({ error: "invalid_grant", error_description: verified.error });
        }
        const user = db.users.find((u: any) => String(u.id) === String(verified.payload.sub));
        if (!user) {
          return res.status(401).json({ error: "invalid_grant", error_description: "Gebruiker niet gevonden." });
        }
        const safeUser = getSafeUserWithMembership(user);
        const tokens = issueTokensForUser({
          user,
          safeUser,
          clientId: String(body.client_id || verified.payload.client_id || "osl-dataproduct"),
          scope: verified.payload.scope,
        });
        return res.json(tokens);
      }

      if (grantType !== "authorization_code") {
        return res.status(400).json({
          error: "unsupported_grant_type",
          error_description: "Ondersteunde grant_types zijn authorization_code en refresh_token.",
        });
      }

      const code = body.code;
      if (!code || typeof code !== "string") {
        return res.status(400).json({ error: "invalid_request", error_description: "Autorisatiecode ontbreekt." });
      }

      const consumed = consumeAuthorizationCode({
        code,
        redirectUri: typeof body.redirect_uri === "string" ? body.redirect_uri : undefined,
        clientId: typeof body.client_id === "string" ? body.client_id : undefined,
        codeVerifier: typeof body.code_verifier === "string" ? body.code_verifier : undefined,
      });

      if (!consumed.ok) {
        return res.status(consumed.status).json({
          error: "invalid_grant",
          error_description: consumed.error,
        });
      }

      const user = db.users.find((u: any) => String(u.id) === String(consumed.entry.userId));
      if (!user) {
        return res.status(401).json({ error: "invalid_grant", error_description: "Gebruiker niet gevonden." });
      }

      const safeUser = getSafeUserWithMembership(user);
      const tokens = issueTokensForUser({
        user,
        safeUser,
        clientId: consumed.entry.clientId,
        scope: consumed.entry.scope,
        nonce: consumed.entry.nonce,
      });

      recordSsoTelemetryEvent({
        clientId: consumed.entry.clientId,
        redirectUri: consumed.entry.redirectUri,
        eventType: "sso_login_completed",
        actorStatus: tokens.user.is_member ? "member" : "non_member",
        scope: consumed.entry.scope,
        userLabel: `${tokens.user.name} (${tokens.user.is_member ? "Lid" : "Geen lid"})`,
        note: "SSO autorisatiecode omgewisseld",
      });

      return res.json(tokens);
    }
  );

  // Publiek CORS & sendBeacon telemetry-endpoint voor gekoppelde dataproducten
  app.post(
    "/api/sso/telemetry",
    requireSsoEnabled,
    express.text({ type: "text/plain", limit: "32kb" }),
    ssoTelemetryLimiter,
    (req: any, res: any) => {
      applySsoCors(req, res, true);
      let body: Record<string, any> = {};
      if (typeof req.body === "string") {
        try {
          body = JSON.parse(req.body);
        } catch {
          return res.status(400).json({ error: "Ongeldige JSON payload." });
        }
      } else if (req.body && typeof req.body === "object") {
        body = req.body;
      }

      const clientId = String(body.client_id || body.clientId || "").trim();
      const redirectUri = typeof body.redirect_uri === "string" ? body.redirect_uri : undefined;
      const originHeader =
        (typeof body.origin === "string" && body.origin) ||
        (typeof req.headers.origin === "string" && req.headers.origin) ||
        (typeof req.headers.referer === "string" && req.headers.referer) ||
        redirectUri ||
        undefined;

      const allowedOrigin = isAllowedSsoOrigin(originHeader) || isAllowedSsoOrigin(redirectUri);
      if (!allowedOrigin && !isKnownSsoClient(clientId)) {
        return res.status(403).json({ error: "Herkomst of client_id is niet geregistreerd voor OSL SSO-telemetrie." });
      }

      const authHeader = String(req.headers.authorization || "");
      const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const candidateToken = bearerToken || (typeof body.access_token === "string" ? body.access_token.trim() : "");

      let actorStatus: SsoActorStatus = "anonymous";
      let userLabel = "Anonieme bezoeker";

      if (candidateToken) {
        const db = getDb();
        const verified = verifySsoOrPortalAccessToken(
          candidateToken,
          JWT_SECRET,
          db.users || [],
          getSafeUserWithMembership
        );
        if (verified.valid) {
          actorStatus = verified.claims.is_member ? "member" : "non_member";
          userLabel = `${verified.claims.name} (${verified.claims.is_member ? "Lid" : "Geen lid"})`;
        } else {
          // Ongeldig/verlopen token behandelen als anonieme poging tenzij expliciet niet-lid gerapporteerd
          actorStatus = "anonymous";
          userLabel = "Anonieme bezoeker (verlopen sessie)";
        }
      } else if (
        body.actor_status === "non_member" ||
        body.status === "non_member" ||
        (body.authenticated === true && body.is_member === false)
      ) {
        actorStatus = "non_member";
        userLabel = "Ingelogde gebruiker (geen lid)";
      } else if (body.actor_status === "member" || (body.authenticated === true && body.is_member === true)) {
        actorStatus = "member";
        userLabel = "Ingelogd partijlid";
      }

      const rawEventType = String(body.event_type || body.eventType || "export_attempt").toLowerCase();
      const eventType: SsoTelemetryEventType =
        rawEventType === "sso_prompt_opened"
          ? "sso_prompt_opened"
          : rawEventType === "token_verified"
          ? "token_verified"
          : "export_attempt";

      const format = typeof body.format === "string" ? body.format : undefined;
      const scope = typeof body.scope === "string" ? body.scope : undefined;
      const note = typeof body.note === "string" ? body.note : body.exported === false ? "Export geblokkeerd (inlog vereist)" : undefined;

      recordSsoTelemetryEvent({
        clientId: clientId || "osl-dataproduct",
        redirectUri,
        origin: originHeader,
        eventType,
        actorStatus,
        format,
        scope,
        userLabel,
        note,
      });

      return res.status(202).json({
        recorded: true,
        client_id: clientId || "osl-dataproduct",
        actor_status: actorStatus,
        event_type: eventType,
      });
    }
  );

  // Interne registratie vanuit /authorize zodat ook geannuleerde SSO-aanvragen vanuit dashboards zichtbaar zijn
  app.post("/api/sso/prompt-opened", requireSsoEnabled, ssoTelemetryLimiter, (req: any, res: any) => {
    const body = req.body || {};
    const clientId = String(body.client_id || "osl-dataproduct").trim();
    const redirectUri = typeof body.redirect_uri === "string" ? body.redirect_uri : undefined;
    if (!redirectUri || !isAllowedRedirectUri(redirectUri)) {
      return res.status(400).json({ error: "Ongeldige redirect_uri." });
    }

    const authHeader = String(req.headers.authorization || "");
    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    let actorStatus: SsoActorStatus = "anonymous";
    let userLabel = "Anonieme bezoeker";

    if (bearerToken) {
      const db = getDb();
      const verified = verifySsoOrPortalAccessToken(
        bearerToken,
        JWT_SECRET,
        db.users || [],
        getSafeUserWithMembership
      );
      if (verified.valid) {
        actorStatus = verified.claims.is_member ? "member" : "non_member";
        userLabel = `${verified.claims.name} (${verified.claims.is_member ? "Lid" : "Geen lid"})`;
      }
    }

    const scope = typeof body.scope === "string" ? body.scope : undefined;
    const format = typeof body.format === "string" ? body.format : undefined;
    const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";

    recordSsoTelemetryEvent({
      clientId,
      redirectUri,
      eventType: "sso_prompt_opened",
      actorStatus,
      format,
      scope,
      userLabel,
      note: action === "export" ? "SSO geopend via exportknop" : "SSO inlogscherm geopend",
    });

    if (action === "export" || action.startsWith("export")) {
      recordSsoTelemetryEvent({
        clientId,
        redirectUri,
        eventType: "export_attempt",
        actorStatus,
        format,
        scope,
        userLabel,
        note: actorStatus === "anonymous" ? "Export aangeklikt (niet ingelogd -> naar SSO)" : "Export aangeklikt via SSO",
      });
    }

    return res.status(202).json({ recorded: true, actor_status: actorStatus });
  });

  const handleSsoVerify = (req: any, res: any) => {
    applySsoCors(req, res, true);
    const authHeader = String(req.headers.authorization || "");
    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const token = bearerToken || (typeof req.body?.token === "string" ? req.body.token.trim() : "");

    const clientId = String(
      req.query?.client_id || req.body?.client_id || req.headers["x-osl-client"] || ""
    ).trim();
    const action = String(
      req.query?.action || req.body?.action || req.headers["x-osl-action"] || ""
    )
      .trim()
      .toLowerCase();
    const format =
      (typeof req.query?.format === "string" && req.query.format) ||
      (typeof req.body?.format === "string" && req.body.format) ||
      undefined;
    const originHeader =
      (typeof req.headers.origin === "string" && req.headers.origin) ||
      (typeof req.headers.referer === "string" && req.headers.referer) ||
      undefined;

    if (!token) {
      if (action === "export" && clientId) {
        recordSsoTelemetryEvent({
          clientId,
          origin: originHeader,
          eventType: "export_attempt",
          actorStatus: "anonymous",
          format,
          userLabel: "Anonieme bezoeker",
          note: "Export geblokkeerd bij backend-check (geen token)",
        });
      }
      return res.status(401).json({
        active: false,
        valid: false,
        error: "Geen Bearer token meegegeven.",
      });
    }

    const db = getDb();
    const result = verifySsoOrPortalAccessToken(token, JWT_SECRET, db.users || [], getSafeUserWithMembership);
    if (!result.valid) {
      if (action === "export" && clientId) {
        recordSsoTelemetryEvent({
          clientId,
          origin: originHeader,
          eventType: "export_attempt",
          actorStatus: "anonymous",
          format,
          userLabel: "Anonieme bezoeker (ongeldig token)",
          note: "Export geweigerd bij token-verificatie",
        });
      }
      return res.status(401).json({
        active: false,
        valid: false,
        error: result.error,
      });
    }

    const effectiveClientId = clientId || (typeof result.claims?.aud === "string" ? result.claims.aud : "");
    if (action === "export") {
      recordSsoTelemetryEvent({
        clientId: effectiveClientId || "osl-dataproduct",
        origin: originHeader,
        eventType: "export_attempt",
        actorStatus: result.claims.is_member ? "member" : "non_member",
        format,
        userLabel: `${result.claims.name} (${result.claims.is_member ? "Lid" : "Geen lid"})`,
        note: "Export geverifieerd via /api/auth/verify",
      });
    } else if (clientId) {
      recordSsoTelemetryEvent({
        clientId,
        origin: originHeader,
        eventType: "token_verified",
        actorStatus: result.claims.is_member ? "member" : "non_member",
        format,
        userLabel: `${result.claims.name} (${result.claims.is_member ? "Lid" : "Geen lid"})`,
      });
    }

    return res.json({
      active: true,
      valid: true,
      ...result.claims,
      user: result.user,
    });
  };

  // Live verificatie en gebruikersinfo voor gekoppelde dashboard-backends of SPAs
  app.get("/api/auth/verify", requireSsoEnabled, handleSsoVerify);
  app.post("/api/auth/verify", requireSsoEnabled, handleSsoVerify);

  app.get("/api/auth/userinfo", requireSsoEnabled, (req: any, res: any) => {
    applySsoCors(req, res, true);
    const authHeader = String(req.headers.authorization || "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      return res.status(401).json({ error: "Geen Bearer token meegegeven." });
    }
    const db = getDb();
    const result = verifySsoOrPortalAccessToken(token, JWT_SECRET, db.users || [], getSafeUserWithMembership);
    if (!result.valid) {
      return res.status(401).json({ error: result.error });
    }
    return res.json(result.claims);
  });

  app.post("/api/auth/logout", requireSsoEnabled, (req: any, res: any) => {
    applySsoCors(req, res, true);
    const refreshToken = req.body?.refresh_token;
    const revoked = revokeRefreshToken(typeof refreshToken === "string" ? refreshToken : null);
    return res.json({ success: true, revoked });
  });

  // Admin SSO & Dataproduct Export Analytics
  app.get("/api/admin/sso/analytics", requireSsoEnabled, requireAuth, requireAdmin, (_req: any, res: any) => {
    return res.json(getSsoAnalyticsSummary());
  });

  app.post("/api/admin/sso/analytics/reset", requireSsoEnabled, requireAuth, requireAdmin, (_req: any, res: any) => {
    return res.json(resetSsoAnalytics());
  });

  // User Approval Routes (Key-Users & Admins)
  app.get("/api/portal/pending-users", requireAuth, requireKeyUserOrAdmin, (_req: any, res: any) => {
    const db = getDb();

    const pending = db.users
      .filter((u: any) => {
        if (u.role === "admin" || u.role === "voorzitter" || u.role === "secretaris" || u.role === "penningmeester" || u.role === "key-user") return false;
        return u.portalApproved === false;
      })
      .map((u: any) => getSafeUserWithMembership(u));

    res.json(pending);
  });

  app.patch("/api/portal/users/:id/approve", requireAuth, requireKeyUserOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const user = db.users.find((u: any) => String(u.id) === String(req.params.id));
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    user.portalApproved = true;
    user.isActive = true;
    user.approvedAt = new Date().toISOString();
    user.approvedBy = req.user.username;
    if (!user.role || user.role === "member") {
      user.role = "raadslid"; // Default to raadslid/fractielid upon portal approval
    }

    saveVaultItem("users", user);
    res.json({
      message: `Gebruiker ${user.fullName || user.username} is succesvol geaccepteerd voor het raadsportaal.`,
      user: getSafeUserWithMembership(user)
    });
  });

  app.delete("/api/portal/users/:id/reject", requireAuth, requireKeyUserOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const userIndex = db.users.findIndex((u: any) => String(u.id) === String(req.params.id));
    if (userIndex === -1) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const [removedUser] = db.users.splice(userIndex, 1);
    deleteVaultItem("users", removedUser.id);
    res.json({
      message: `Aanmelding van ${removedUser.fullName || removedUser.username} is afgewezen.`
    });
  });

  // Forgot Password Request Endpoint
  app.post("/api/auth/forgot-password", forgotPasswordLimiter, async (req: any, res: any) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { email } = req.body || {};
    if (!email || typeof email !== "string" || !isValidEmailStrict(email)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const db = getDb();
    if (!Array.isArray(db.passwordResetTokens)) {
      db.passwordResetTokens = [];
    }

    // Clean up expired tokens (older than 1 hour)
    const now = Date.now();
    db.passwordResetTokens = db.passwordResetTokens.filter((t: any) => t.expiresAt > now);

    const user = db.users.find((u: any) => {
      const uEmail = (u.email || "").toLowerCase();
      const uName = (u.username || "").toLowerCase();
      return uEmail === normalizedEmail || (uName === normalizedEmail && uName.includes("@"));
    });

    const origin = resolveRequestOrigin(req);

    if (user) {
      const resetToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(resetToken).digest("hex");
      const expiresAt = now + 60 * 60 * 1000; // 1 hour

      db.passwordResetTokens.push({
        token: tokenHash, // Store SHA-256 hash in database to protect token at rest
        tokenHash,
        userId: user.id,
        email: user.email || normalizedEmail,
        expiresAt,
        createdAt: new Date().toISOString()
      });
      saveDb(db);

      const resetUrl = `${origin}/reset-wachtwoord?token=${resetToken}`;
      console.log(`[PASSWORD RESET] Wachtwoord herstelverzoek aangemaakt voor ${user.username}`);

      const emailSubject = "Wachtwoord opnieuw instellen - Onafhankelijk Steenwijkerland (OSL)";
      const emailHtml = `
        <!DOCTYPE html>
        <html lang="nl">
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b; padding: 24px 0; }
            .container { max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; padding: 32px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05); }
            .header { text-align: center; margin-bottom: 24px; }
            .header h1 { color: #143627; font-size: 24px; margin: 0 0 8px 0; }
            .btn { display: inline-block; background-color: #143627; border-bottom: 3px solid #EAB308; color: #ffffff !important; padding: 12px 28px; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 15px; margin: 20px 0; }
            .footer { margin-top: 32px; pt-4; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; line-height: 1.5; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Onafhankelijk Steenwijkerland</h1>
              <p style="color: #64748b; font-size: 14px; margin: 0;">Ledenportaal Steenwijkerland</p>
            </div>
            <p>Beste <strong>${user.name || user.username}</strong>,</p>
            <p>Er is een aanvraag gedaan om het wachtwoord van uw ledenaccount bij Onafhankelijk Steenwijkerland (OSL) opnieuw in te stellen.</p>
            <p>Klik op de onderstaande knop om een nieuw wachtwoord te kiezen:</p>
            <div style="text-align: center;">
              <a href="${resetUrl}" class="btn" target="_blank">Nieuw wachtwoord instellen</a>
            </div>
            <p style="font-size: 13px; color: #64748b;">
              Deze link is <strong>1 uur geldig</strong>. Heeft u deze aanvraag niet zelf gedaan? Dan kunt u deze e-mail veilig negeren; uw huidige wachtwoord blijft ongewijzigd.
            </p>
            <p style="font-size: 12px; color: #94a3b8; word-break: break-all;">
              Werkt de knop niet? Kopieer en plak deze link in uw browser:<br>
              <a href="${resetUrl}" style="color: #143627;">${resetUrl}</a>
            </p>
            <div class="footer">
              <p>Met vriendelijke groet,<br><strong>Onafhankelijk Steenwijkerland (OSL)</strong><br>
              <a href="https://onafhankelijksteenwijkerland.nl" style="color: #143627;">onafhankelijksteenwijkerland.nl</a> &bull; info@onafhankelijksteenwijkerland.nl</p>
            </div>
          </div>
        </body>
        </html>
      `;
      const emailText = `Beste ${user.name || user.username},\n\nEr is een aanvraag gedaan om het wachtwoord van uw ledenaccount bij Onafhankelijk Steenwijkerland (OSL) opnieuw in te stellen.\n\nOpen deze link om een nieuw wachtwoord in te stellen:\n${resetUrl}\n\nDeze link is 1 uur geldig.\n\nMet vriendelijke groet,\nOnafhankelijk Steenwijkerland (OSL)`;

      try {
        const mailRes = await sendTransactionalEmail(user.email || normalizedEmail, emailSubject, emailHtml, emailText);
        if (!mailRes.success) {
          console.error(`[WACHTWOORD HERSTEL] Kon mail niet verzenden naar ${normalizedEmail}:`, mailRes.error);
        } else {
          console.log(`[WACHTWOORD HERSTEL] Herstelmail succesvol verzonden naar ${normalizedEmail}, id: ${mailRes.messageId}`);
        }
      } catch (err: any) {
        console.error(`[WACHTWOORD HERSTEL] Onverwachte fout bij e-mailverzending naar ${normalizedEmail}:`, err.message);
      }

      const responsePayload: any = {
        success: true,
        message: "Als dit e-mailadres bij ons bekend is, ontvangt u een link om uw wachtwoord opnieuw in te stellen."
      };
      // In non-production environments where SMTP is simulated/not configured, include testlink for developers only
      if (process.env.NODE_ENV !== "production" && !getEmailTransporter()) {
        responsePayload.previewResetUrl = resetUrl;
      }
      return res.status(200).json(responsePayload);
    }

    // Return generic success to prevent email enumeration
    return res.status(200).json({
      success: true,
      message: "Als dit e-mailadres bij ons bekend is, ontvangt u een link om uw wachtwoord opnieuw in te stellen."
    });
  });

  // Reset Password Execution Endpoint
  app.post("/api/auth/reset-password", loginLimiter, async (req: any, res: any) => {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) {
      return res.status(400).json({ error: "Ongeldige gegevens opgegeven." });
    }

    if (typeof newPassword !== "string" || newPassword.length < 6) {
      return res.status(400).json({ error: "Het nieuwe wachtwoord moet minimaal 6 tekens lang zijn." });
    }

    const db = getDb();
    if (!Array.isArray(db.passwordResetTokens)) {
      db.passwordResetTokens = [];
    }

    const now = Date.now();
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const tokenRecordIndex = db.passwordResetTokens.findIndex(
      (t: any) => (t.token === token || t.token === tokenHash || t.tokenHash === tokenHash) && t.expiresAt > now
    );

    if (tokenRecordIndex === -1) {
      return res.status(400).json({ error: "Deze herstellink is ongeldig of verlopen. Vraag een nieuwe herstellink aan." });
    }

    const tokenRecord = db.passwordResetTokens[tokenRecordIndex];
    const user = db.users.find((u: any) => u.id === tokenRecord.userId);
    if (!user) {
      return res.status(404).json({ error: "De bijbehorende gebruiker kon niet worden gevonden." });
    }

    user.password = await bcrypt.hash(newPassword.trim(), 10);
    // Remove used token
    db.passwordResetTokens.splice(tokenRecordIndex, 1);
    saveDb(db);

    console.log(`[PASSWORD RESET] Wachtwoord succesvol gewijzigd voor gebruiker ${user.username}`);
    return res.status(200).json({
      success: true,
      message: "Uw wachtwoord is succesvol gewijzigd. U kunt nu inloggen met uw nieuwe wachtwoord."
    });
  });

  // Donations Endpoints (Stripe checkout + verification)
  app.post("/api/donations/create-checkout-session", async (req: any, res: any) => {
    const { amount, donorName, donorEmail, message, agreedToTerms } = req.body;
    const numAmount = parseFloat(amount);

    if (isNaN(numAmount) || numAmount < 1) {
      return res.status(400).json({ error: "Donatiebedrag moet minimaal € 1,00 zijn." });
    }

    if (numAmount > 4500) {
      return res.status(400).json({
        error: "Giften boven € 4.500,- vereisen voorafgaande schriftelijke instemming van het bestuur conform artikel 3 van het Giftenreglement."
      });
    }

    if (!agreedToTerms) {
      return res.status(400).json({ error: "U dient akkoord te gaan met de bepalingen uit het Giftenreglement." });
    }

    const db = getDb();
    if (!Array.isArray(db.donations)) {
      db.donations = [];
    }

    const donationId = `don_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const origin = resolveRequestOrigin(req);
    const stripe = getStripe();

    if (stripe) {
      try {
        const session = await stripe.checkout.sessions.create({
          line_items: [
            {
              price_data: {
                currency: "eur",
                product_data: {
                  name: "Vrijwillige Gift aan Onafhankelijk Steenwijkerland",
                  description: `Steun aan politieke partij Onafhankelijk Steenwijkerland (OSL) (Giftenreglement conform)`,
                },
                unit_amount: Math.round(numAmount * 100),
              },
              quantity: 1,
            },
          ],
          mode: "payment",
          customer_email: donorEmail && donorEmail.includes("@") ? donorEmail.trim() : undefined,
          client_reference_id: donationId,
          metadata: {
            donationId,
            donorName: donorName || "Anoniem",
            donorEmail: donorEmail || "",
            message: message || "",
            type: "party_donation",
          },
          success_url: `${origin}/doneren?donation_success=true&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/doneren?donation_cancelled=true`,
        });

        db.donations.push({
          id: donationId,
          amount: numAmount,
          donorName: donorName || "Anoniem",
          donorEmail: donorEmail || "",
          message: message || "",
          status: "pending",
          stripeSessionId: session.id,
          createdAt: new Date().toISOString(),
        });
        saveDb(db);

        return res.json({ checkoutUrl: session.url, sessionId: session.id, donationId });
      } catch (err: any) {
        console.error("Fout bij aanmaken Stripe checkout sessie voor donatie:", err.message);
        return res.status(500).json({ error: "Fout bij initialiseren van Stripe betaalomgeving: " + err.message });
      }
    } else {
      // Graceful simulation fallback when STRIPE_SECRET_KEY is not configured
      const simSessionId = `sim_don_session_${donationId}`;
      db.donations.push({
        id: donationId,
        amount: numAmount,
        donorName: donorName || "Anoniem",
        donorEmail: donorEmail || "",
        message: message || "",
        status: "pending",
        stripeSessionId: simSessionId,
        createdAt: new Date().toISOString(),
      });
      saveDb(db);

      return res.json({
        checkoutUrl: `${origin}/doneren?donation_success=true&session_id=${simSessionId}&simulated=true`,
        sessionId: simSessionId,
        donationId
      });
    }
  });

  // Verify Donation Session (Called from Frontend or Polling)
  app.get("/api/donations/verify-session", async (req: any, res: any) => {
    const sessionId = (req.query.sessionId as string || "").trim();
    if (!sessionId) {
      return res.status(400).json({ error: "Geen sessie ID opgegeven" });
    }

    const db = getDb();
    if (!Array.isArray(db.donations)) {
      db.donations = [];
    }

    const donation = db.donations.find((d: any) => d.stripeSessionId === sessionId || sessionId.includes(d.id));
    if (!donation) {
      return res.status(404).json({ error: "Donatie bij deze sessie niet gevonden" });
    }

    if (donation.status === "completed") {
      return res.json({ success: true, donation });
    }

    let isPaid = false;
    const stripe = getStripe();

    if (sessionId.startsWith("sim_don_session_")) {
      isPaid = true;
    } else if (stripe) {
      try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        if (session.payment_status === "paid") {
          isPaid = true;
          if (session.amount_total) {
            donation.amount = session.amount_total / 100;
          }
        }
      } catch (err: any) {
        console.error("Fout bij ophalen Stripe donatiesessie:", err.message);
      }
    }

    if (isPaid) {
      donation.status = "completed";
      donation.completedAt = new Date().toISOString();
      saveDb(db);

      return res.json({
        success: true,
        message: "Donatie succesvol ontvangen!",
        donation
      });
    }

    return res.json({
      success: false,
      status: donation.status,
      message: "Betaling is nog niet afgerond bij Stripe."
    });
  });

  // List Donations (Publicly visible totals and verified donations for ANBI transparency)
  app.get("/api/donations", (req: any, res: any) => {
    const db = getDb();
    const donations = Array.isArray(db.donations) ? db.donations : [];
    const completed = donations.filter((d: any) => d.status === "completed");
    const totalRaised = completed.reduce((sum: number, d: any) => sum + (Number(d.amount) || 0), 0);

    // Return sanitized donation records (respecting privacy if requested)
    const publicDonations = completed.map((d: any) => ({
      id: d.id,
      amount: d.amount,
      donorName: d.donorName ? (d.donorName.length > 25 ? d.donorName.substring(0, 25) + '...' : d.donorName) : 'Anoniem',
      message: d.message || null,
      createdAt: d.completedAt || d.createdAt,
    }));

    res.json({
      totalRaised,
      donationCount: completed.length,
      donations: publicDonations
    });
  });

  app.get("/api/me", requireAuth, (req: any, res: any) => {
    const safeUser = getSafeUserWithMembership(req.user);
    res.status(200).json({ user: safeUser });
  });

  // Member Newsletter Preferences Toggle & Email update
  app.patch("/api/me/newsletter", requireAuth, (req: any, res: any) => {
    const { newsletterSubscribed, email } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    if (typeof newsletterSubscribed === "boolean") {
      user.newsletterSubscribed = newsletterSubscribed;
    }
    if (typeof email === "string") {
      user.email = email.trim();
    }
    saveDb(db);
    const { password, ...userProfile } = user;
    res.status(200).json({
      message: user.newsletterSubscribed
        ? "U ontvangt voortaan onze nieuwsbrief."
        : "U bent afgemeld voor de nieuwsbrief.",
      user: userProfile
    });
  });

  // Member Registration Profile Update (Edit profile data)
  app.put("/api/me/profile", requireAuth, async (req: any, res: any) => {
    const { salutation, fullName, email, address, city, username, password, remarks, directDebit } = req.body;
    const db = getDb();
    const userIndex = db.users.findIndex((u: any) => u.id === req.user.id);
    if (userIndex === -1) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    const existingUser = db.users[userIndex];

    // Check if username changed and is already taken
    if (username && username.trim() !== existingUser.username) {
      const trimmedUsername = username.trim();
      const conflict = db.users.find((u: any) => u.username.toLowerCase() === trimmedUsername.toLowerCase() && u.id !== existingUser.id);
      if (conflict) {
        return res.status(400).json({ error: "Deze gebruikersnaam is al in gebruik door een ander lid." });
      }
      existingUser.username = trimmedUsername;
    }

    if (salutation !== undefined) existingUser.salutation = salutation;
    if (fullName !== undefined && fullName.trim()) existingUser.fullName = fullName.trim();
    if (email !== undefined) existingUser.email = email.trim();
    if (address !== undefined) existingUser.address = address.trim();
    if (city !== undefined) existingUser.city = city.trim();
    if (remarks !== undefined) existingUser.remarks = remarks;
    if (directDebit !== undefined) existingUser.directDebit = Boolean(directDebit);

    if (password && typeof password === "string" && password.trim().length > 0) {
      if (password.trim().length < 6) {
        return res.status(400).json({ error: "Het nieuwe wachtwoord moet minimaal 6 tekens bevatten." });
      }
      existingUser.password = await bcrypt.hash(password.trim(), 10);
    }

    saveDb(db);

    const token = jwt.sign({ id: existingUser.id, username: existingUser.username }, JWT_SECRET, { expiresIn: "30d" });
    const { password: _p, ...safeUser } = existingUser;

    res.status(200).json({
      message: "Uw gegevens zijn succesvol bijgewerkt!",
      user: safeUser,
      token
    });
  });

  // Member Self-Deletion of Account
  app.delete("/api/me/account", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    // Protect primary root admin account
    if (user.username === "admin") {
      return res.status(403).json({ error: "Het hoofdbeheerdersaccount 'admin' kan niet worden verwijderd." });
    }

    // Remove from db.users
    db.users = db.users.filter((u: any) => u.id !== req.user.id);

    // Remove user ID from all event attendees
    if (Array.isArray(db.events)) {
      db.events.forEach((ev: any) => {
        if (Array.isArray(ev.attendees)) {
          ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(req.user.id));
        }
      });
    }

    saveDb(db);

    res.json({
      success: true,
      message: "Uw account is definitief verwijderd. Al uw gegevens zijn gewist."
    });
  });

  // =========================================================================
  // AVG / GDPR DYNAMISCHE ZELFSERVICE ENDPOINTS (ART. 15, 16, 17, 18, 20 AVG)
  // =========================================================================

  // 1 & 5. Recht op Inzage & Dataportabiliteit (Dynamische Export in JSON of CSV)
  app.get("/api/me/gdpr/export", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const safeUser = getSafeUserWithMembership(user);
    
    // Attending events for this member
    const userEvents = (db.events || [])
      .filter((ev: any) => Array.isArray(ev.attendees) && ev.attendees.map(String).includes(String(user.id)))
      .map((ev: any) => ({
        id: ev.id,
        title: ev.title,
        date: ev.date,
        time: ev.time || "Niet gespecificeerd",
        location: ev.location || ev.address || "Steenwijkerland",
        status: ev.isCancelled ? "Geannuleerd" : "Aangemeld"
      }));

    // Member documents accessible
    const accessibleDocsCount = (db.documents || []).filter((d: any) => {
      if (d.category === "Juridisch & Privacy" || d.isPublic) return true;
      if (safeUser.isFullMember || safeUser.isLid) return true;
      return false;
    }).length;

    const exportPayload = {
      meta: {
        exportTitle: "Persoonsgegevens Dossier (AVG / GDPR)",
        exportTimestamp: new Date().toISOString(),
        formatVersion: "AVG-GDPR-Art15-Art20-v1",
        legalBasis: "Algemene Verordening Gegevensbescherming (EU) 2016/679",
        dataController: {
          name: "Onafhankelijk Steenwijkerland (OSL)",
          legalForm: "Politieke partij / kiesvereniging Gemeente Steenwijkerland",
          contactEmail: "privacy@onafhankelijksteenwijkerland.nl",
          website: "https://onafhankelijksteenwijkerland.nl",
          dpoOfficer: "Functionaris Gegevensbescherming Onafhankelijk Steenwijkerland"
        }
      },
      dataSubject: {
        id: user.id,
        username: user.username,
        salutation: user.salutation || "Niet opgegeven",
        fullName: user.fullName || "",
        email: safeUser.email,
        address: user.address || "Niet opgegeven",
        city: user.city || "Steenwijkerland",
        role: user.role || "lid",
        createdAt: user.createdAt || "2024-01-01T00:00:00.000Z",
        remarks: user.remarks || ""
      },
      membershipAndFinance: {
        isLid: Boolean(safeUser.isLid),
        isFullMember: Boolean(safeUser.isFullMember),
        membershipState: safeUser.membershipState,
        billingStatus: safeUser.billingStatus,
        directDebitConsent: Boolean(user.directDebit),
        paidAmount: user.paidAmount || 0,
        paidUntil: user.paidUntil || null,
        statutoryRetentionNotice: "Financiële bijdragen vallen onder de wettelijke fiscale bewaarplicht van 7 jaar conform de Algemene wet inzake rijksbelastingen."
      },
      preferencesAndConsents: {
        newsletterSubscribed: Boolean(safeUser.newsletterSubscribed),
        processingRestricted: Boolean(user.processingRestricted),
        processingRestrictedAt: user.processingRestrictedAt || null,
        restrictionReason: user.restrictionReason || null,
        agreedToPrivacyPolicy: true,
        agreedToTerms: true,
        agreedToProcessingRegulations: true
      },
      securityAndAccount: {
        authenticationMethod: "Wachtwoord beveiligd (bcrypt gezouten hash, niet leesbaar voor beheerders)",
        twoFactorConfigured: Boolean(user.twoFactorEnabled),
        accountStatus: user.isActive !== false ? "Actief" : "Inactief"
      },
      activityAndEvents: {
        totalEventsRegistered: userEvents.length,
        events: userEvents,
        accessibleDocumentsCount: accessibleDocsCount
      }
    };

    // Check if CSV format requested
    if (req.query.format === "csv") {
      const csvRows = [
        ["Categorie", "Veld", "Waarde"],
        ["Identificatie", "Gebruikers-ID", user.id],
        ["Identificatie", "Gebruikersnaam", user.username],
        ["Identificatie", "Aanhef", user.salutation || ""],
        ["Identificatie", "Volledige naam", user.fullName || ""],
        ["Identificatie", "E-mailadres", safeUser.email],
        ["Identificatie", "Adres", user.address || ""],
        ["Identificatie", "Woonplaats", user.city || ""],
        ["Identificatie", "Rol", user.role || "lid"],
        ["Identificatie", "Account aangemaakt op", user.createdAt || ""],
        ["Lidmaatschap", "Is volwaardig lid", safeUser.isFullMember ? "Ja" : "Nee"],
        ["Lidmaatschap", "Lidmaatschapsstatus", safeUser.membershipState || "active"],
        ["Lidmaatschap", "Facturatiestatus", safeUser.billingStatus || "paid"],
        ["Lidmaatschap", "Automatische incasso", user.directDebit ? "Toegestaan" : "Nee"],
        ["Voorkeuren", "Nieuwsbrief actief", safeUser.newsletterSubscribed ? "Ja" : "Nee"],
        ["Voorkeuren", "Verwerking beperkt (opschorting)", user.processingRestricted ? "Ja" : "Nee"],
        ["Voorkeuren", "Reden opschorting", user.restrictionReason || "Geen"],
        ["Voorkeuren", "Datum opschorting", user.processingRestrictedAt || ""],
        ["Activiteit", "Aantal geregistreerde evenementen", String(userEvents.length)],
        ...userEvents.map((e: any, idx: number) => ["Evenement " + (idx + 1), `${e.title} (${e.date})`, e.location])
      ];

      const csvContent = "\uFEFF" + csvRows.map(row => 
        row.map(val => `"${String(val).replace(/"/g, '""')}"`).join(";")
      ).join("\r\n");

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="osl-avg-export-${user.username}.csv"`);
      return res.status(200).send(csvContent);
    }

    res.status(200).json(exportPayload);
  });

  // 4. Recht op Beperking van de Verwerking (Tijdelijk opschorten van verwerking)
  app.patch("/api/me/gdpr/restriction", requireAuth, (req: any, res: any) => {
    const { restricted, reason } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const isRestricted = Boolean(restricted);
    user.processingRestricted = isRestricted;
    user.processingRestrictedAt = isRestricted ? new Date().toISOString() : null;
    user.restrictionReason = isRestricted ? (reason ? String(reason).trim().slice(0, 500) : "Verzoek lid tot tijdelijke beperking verwerking") : null;

    if (isRestricted) {
      // Direct halt newsletter mailings during restriction
      user.newsletterSubscribed = false;
    }

    saveDb(db);

    const safeUser = getSafeUserWithMembership(user);
    res.status(200).json({
      success: true,
      message: isRestricted
        ? "De verwerking van uw gegevens is tijdelijk opgeschort conform art. 18 AVG. Automatische communicatie is gepauzeerd."
        : "De beperking van de verwerking is opgeheven. Uw gegevens worden weer normaal verwerkt.",
      user: safeUser
    });
  });

  // 3. Recht op Gegevenswissing - Selectieve opschoning van niet-essentiële gegevens
  app.post("/api/me/gdpr/erasure/selective", requireAuth, (req: any, res: any) => {
    const { clearRemarks, clearEventHistory, unsubscribeNewsletter } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const clearedItems: string[] = [];

    if (clearRemarks) {
      user.remarks = "";
      clearedItems.push("persoonlijke opmerkingen/interesses");
    }

    if (unsubscribeNewsletter) {
      user.newsletterSubscribed = false;
      clearedItems.push("nieuwsbriefinschrijving");
    }

    if (clearEventHistory && Array.isArray(db.events)) {
      let removedCount = 0;
      db.events.forEach((ev: any) => {
        if (Array.isArray(ev.attendees) && ev.attendees.map(String).includes(String(user.id))) {
          ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(user.id));
          removedCount++;
        }
      });
      clearedItems.push(`${removedCount} bijeenkomst-aanmelding(en)`);
    }

    saveDb(db);

    const safeUser = getSafeUserWithMembership(user);
    res.status(200).json({
      success: true,
      message: `Niet-essentiële gegevens succesvol gewist: ${clearedItems.join(", ") || "geen wijzigingen"}.`,
      user: safeUser
    });
  });
  app.get("/api/admin/users", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const safeUsers = db.users.map((u: any) => {
      return getSafeUserWithMembership(u);
    });
    res.json(safeUsers);
  });

  // Admin & Treasurer: Update user billing status manually (e.g. marked as paid after bank transfer or cash)
  app.patch("/api/admin/users/:id/billing", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { billingStatus, paidAmount, notes } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const validStatuses = ["paid", "pending", "exempt", "failed", "cancelled"];
    if (!validStatuses.includes(billingStatus)) {
      return res.status(400).json({ error: "Ongeldige facturatiestatus" });
    }

    user.billingStatus = billingStatus;
    if (billingStatus === "paid") {
      user.paidAmount = paidAmount !== undefined ? parseFloat(paidAmount) : (db.membershipSettings?.amount || 12);
      user.paidAt = user.paidAt || new Date().toISOString();
      const nextYear = new Date();
      nextYear.setFullYear(nextYear.getFullYear() + 1);
      user.paidUntil = nextYear.toISOString();
    } else if (billingStatus === "pending") {
      user.paidAmount = 0;
      user.paidAt = null;
      user.paidUntil = null;
    }
    if (notes !== undefined) {
      user.billingNotes = notes;
    }

    saveVaultItem("users", user);
    const safeUser = getSafeUserWithMembership(user);
    res.json({ message: "Facturatiestatus succesvol bijgewerkt", user: safeUser });
  });

  // Public: Membership Configuration Info
  app.get("/api/membership/config", (req: any, res: any) => {
    const db = getDb();
    const settings = db.membershipSettings || {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      interval: "year",
      productName: "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
      description: "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)",
      requirePaymentAtRegistration: true,
      bankIban: "NL91 RBRB 0823 4192 11",
      bankAccountName: "Onafhankelijk Steenwijkerland",
      manualPaymentAmount: 25.00,
      popupEnabled: true,
      popupDelaySeconds: 90,
      popupTitle: "Lukt het lid worden niet?",
      popupText: "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."
    };
    res.json({
      enabled: settings.enabled !== false,
      amount: settings.amount || 12.00,
      currency: settings.currency || "eur",
      interval: settings.interval || "year",
      productName: settings.productName || "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
      description: settings.description || "Jaarlijkse contributie voor partijleden",
      requirePaymentAtRegistration: settings.requirePaymentAtRegistration !== false,
      isStripeConfigured: Boolean(process.env.STRIPE_SECRET_KEY),
      // Bank transfer & Help Pop-up settings (dynamically managed)
      bankIban: settings.bankIban || "NL91 RBRB 0823 4192 11",
      bankAccountName: settings.bankAccountName || "Onafhankelijk Steenwijkerland",
      manualPaymentAmount: settings.manualPaymentAmount !== undefined ? Number(settings.manualPaymentAmount) : 25.00,
      popupEnabled: settings.popupEnabled !== false,
      popupDelaySeconds: settings.popupDelaySeconds !== undefined ? Number(settings.popupDelaySeconds) : 90,
      popupTitle: settings.popupTitle || "Lukt het lid worden niet?",
      popupText: settings.popupText || "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."
    });
  });

  // Admin & Treasurer: Membership Settings & Stripe Status
  app.get("/api/admin/membership/settings", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const settings = db.membershipSettings || {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      interval: "year",
      productName: "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
      description: "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)",
      requirePaymentAtRegistration: true,
      bankIban: "NL91 RBRB 0823 4192 11",
      bankAccountName: "Onafhankelijk Steenwijkerland",
      manualPaymentAmount: 25.00,
      popupEnabled: true,
      popupDelaySeconds: 90,
      popupTitle: "Lukt het lid worden niet?",
      popupText: "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."
    };

    const hasStripeKey = Boolean(process.env.STRIPE_SECRET_KEY);
    const hasWebhookSecret = Boolean(process.env.STRIPE_WEBHOOK_SECRET);
    const maskedSecretKey = process.env.STRIPE_SECRET_KEY
      ? `${process.env.STRIPE_SECRET_KEY.substring(0, 7)}...${process.env.STRIPE_SECRET_KEY.slice(-4)}`
      : "";

    // Calculate billing metrics
    const users = db.users || [];
    const paidUsers = users.filter((u: any) => u.billingStatus === "paid");
    const pendingUsers = users.filter((u: any) => u.billingStatus === "pending");
    const exemptUsers = users.filter((u: any) => u.billingStatus === "exempt" || u.role === "admin" || u.role === "penningmeester");
    const totalRevenue = paidUsers.reduce((sum: number, u: any) => sum + (Number(u.paidAmount) || Number(settings.amount) || 12), 0);

    res.json({
      settings,
      stripe: {
        isConfigured: hasStripeKey,
        hasWebhookSecret,
        maskedSecretKey,
        publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || "",
        webhookUrl: `${req.protocol}://${req.get("host")}/api/stripe/webhook`
      },
      stats: {
        totalMembers: users.length,
        paidMembers: paidUsers.length,
        pendingMembers: pendingUsers.length,
        exemptMembers: exemptUsers.length,
        totalRevenue: Math.round(totalRevenue * 100) / 100,
        expectedAnnualRevenue: Math.round((users.length * (settings.amount || 12)) * 100) / 100
      }
    });
  });

  app.patch("/api/admin/membership/settings", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const {
      enabled,
      amount,
      currency,
      interval,
      productName,
      description,
      requirePaymentAtRegistration,
      bankIban,
      bankAccountName,
      manualPaymentAmount,
      popupEnabled,
      popupDelaySeconds,
      popupTitle,
      popupText
    } = req.body;
    const db = getDb();
    if (!db.membershipSettings) db.membershipSettings = {};

    if (enabled !== undefined) db.membershipSettings.enabled = Boolean(enabled);
    if (amount !== undefined) db.membershipSettings.amount = Math.max(0, parseFloat(amount) || 0);
    if (currency !== undefined) db.membershipSettings.currency = String(currency).toLowerCase();
    if (interval !== undefined) db.membershipSettings.interval = String(interval);
    if (productName !== undefined) db.membershipSettings.productName = String(productName).trim();
    if (description !== undefined) db.membershipSettings.description = String(description).trim();
    if (requirePaymentAtRegistration !== undefined) db.membershipSettings.requirePaymentAtRegistration = Boolean(requirePaymentAtRegistration);
    
    // Dynamic pop-up & bank transfer fields
    if (bankIban !== undefined) db.membershipSettings.bankIban = String(bankIban).trim().toUpperCase();
    if (bankAccountName !== undefined) db.membershipSettings.bankAccountName = String(bankAccountName).trim();
    if (manualPaymentAmount !== undefined) db.membershipSettings.manualPaymentAmount = Math.max(0, parseFloat(manualPaymentAmount) || 0);
    if (popupEnabled !== undefined) db.membershipSettings.popupEnabled = Boolean(popupEnabled);
    if (popupDelaySeconds !== undefined) db.membershipSettings.popupDelaySeconds = Math.max(5, parseInt(popupDelaySeconds, 10) || 90);
    if (popupTitle !== undefined) db.membershipSettings.popupTitle = String(popupTitle).trim();
    if (popupText !== undefined) db.membershipSettings.popupText = String(popupText).trim();

    db.membershipSettings.updatedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "Contributie- en overboekingsinstellingen succesvol opgeslagen", settings: db.membershipSettings });
  });

  // ==========================================
  // PENNINGMEESTER / TREASURER SUITE API
  // ==========================================

  // Full Treasurer Dataset Endpoint
  app.get("/api/treasurer/data", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const accounts = db.treasurerAccounts || [];
    const invoices = db.treasurerInvoices || [];
    const afdrachten = db.treasurerAfdrachten || [];
    const budget = db.treasurerBudget || [];
    const kascommissie = db.treasurerKascommissie || {};
    const settings = db.treasurerSettings || { fourEyesThreshold: 250, wbtrCompliant: true, anbiStatusActive: true };
    const membershipSettings = db.membershipSettings || { amount: 12.00, enabled: true };
    const donations = Array.isArray(db.donations) ? db.donations : [];
    const members = (db.users || []).map((u: any) => getSafeUserWithMembership(u));

    const totalLiquidity = accounts.reduce((sum: number, a: any) => sum + (Number(a.balance) || 0), 0);
    const lopendAcc = accounts.find((a: any) => a.type === "lopend");
    const spaarAcc = accounts.find((a: any) => a.type === "spaar");
    const fractieAcc = accounts.find((a: any) => a.type === "fractie");
    const kasAcc = accounts.find((a: any) => a.type === "kas");

    const pendingInvoices = invoices.filter((inv: any) => inv.status === "pending_approval");
    const pendingInvoicesAmount = pendingInvoices.reduce((sum: number, inv: any) => sum + (Number(inv.amount) || 0), 0);
    const fourEyesWaiting = invoices.filter((inv: any) => inv.requiresFourEyes && inv.status === "pending_approval");

    const paidMembers = members.filter((m: any) => m.billingStatus === "paid");
    const totalContributieRevenue = paidMembers.reduce((sum: number, m: any) => sum + (Number(m.paidAmount) || Number(membershipSettings.amount) || 12), 0);
    const totalDonationsAmount = donations.reduce((sum: number, d: any) => sum + (Number(d.amount) || 0), 0);

    res.json({
      accounts,
      invoices,
      afdrachten,
      budget,
      kascommissie,
      settings,
      membershipSettings,
      donations,
      members,
      stats: {
        totalLiquidity: Math.round(totalLiquidity * 100) / 100,
        lopendBalance: lopendAcc ? lopendAcc.balance : 0,
        spaarBalance: spaarAcc ? spaarAcc.balance : 0,
        fractieBalance: fractieAcc ? fractieAcc.balance : 0,
        kasBalance: kasAcc ? kasAcc.balance : 0,
        pendingInvoicesCount: pendingInvoices.length,
        pendingInvoicesAmount: Math.round(pendingInvoicesAmount * 100) / 100,
        fourEyesWaitingCount: fourEyesWaiting.length,
        totalMembersCount: members.length,
        paidMembersCount: paidMembers.length,
        pendingMembersCount: members.filter((m: any) => m.billingStatus === "pending" || !m.billingStatus).length,
        exemptMembersCount: members.filter((m: any) => m.billingStatus === "exempt" || m.role === "admin" || m.role === "penningmeester").length,
        totalContributieRevenue: Math.round(totalContributieRevenue * 100) / 100,
        totalDonationsAmount: Math.round(totalDonationsAmount * 100) / 100
      }
    });
  });

  // Invoices & Declaraties: Create
  app.post("/api/treasurer/invoices", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { invoiceNumber, description, creditor, amount, date, category, accountId, receiptName, receiptUrl, notes } = req.body;
    if (!description || !creditor || amount === undefined) {
      return res.status(400).json({ error: "Omschrijving, crediteur en bedrag zijn verplicht" });
    }

    const db = getDb();
    if (!Array.isArray(db.treasurerInvoices)) db.treasurerInvoices = [];
    const threshold = db.treasurerSettings?.fourEyesThreshold || 250;
    const numAmount = Math.max(0, parseFloat(amount) || 0);
    const requiresFourEyes = numAmount >= threshold;

    const newInvoice = {
      id: `inv-${Date.now()}`,
      invoiceNumber: invoiceNumber ? String(invoiceNumber).trim() : `FACT-${new Date().getFullYear()}-${String(db.treasurerInvoices.length + 1).padStart(3, '0')}`,
      description: String(description).trim(),
      creditor: String(creditor).trim(),
      amount: numAmount,
      date: date || new Date().toISOString().split("T")[0],
      category: category || "Algemeen",
      accountId: accountId || "acc_lopend",
      receiptName: receiptName || "bon_bewijs.pdf",
      receiptUrl: receiptUrl || "",
      requiresFourEyes,
      status: "pending_approval",
      submittedBy: req.user.fullName || req.user.username,
      submittedAt: new Date().toISOString(),
      notes: notes || ""
    };

    db.treasurerInvoices.unshift(newInvoice);
    saveDb(db);
    res.status(201).json({ message: "Factuur/declaratie succesvol ingediend", invoice: newInvoice });
  });

  // Vierogenprincipe: 2e Goedkeuring
  app.patch("/api/treasurer/invoices/:id/approve", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const invoice = (db.treasurerInvoices || []).find((inv: any) => inv.id === req.params.id);
    if (!invoice) return res.status(404).json({ error: "Factuur niet gevonden" });

    invoice.status = "approved";
    invoice.approvedBy = `${req.user.fullName || req.user.username} (${req.user.role === 'admin' ? 'Voorzitter / Beheerder' : '2e Bestuurslid'})`;
    invoice.approvedAt = new Date().toISOString();
    saveDb(db);

    res.json({ message: "Factuur succesvol geaccordeerd volgens het vierogenprincipe", invoice });
  });

  // Factuur markeren als betaald
  app.patch("/api/treasurer/invoices/:id/pay", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const invoice = (db.treasurerInvoices || []).find((inv: any) => inv.id === req.params.id);
    if (!invoice) return res.status(404).json({ error: "Factuur niet gevonden" });

    const targetAccount = (db.treasurerAccounts || []).find((a: any) => a.id === invoice.accountId);
    if (targetAccount && invoice.status !== "paid") {
      targetAccount.balance = Math.round((targetAccount.balance - invoice.amount) * 100) / 100;
    }

    invoice.status = "paid";
    invoice.paidAt = new Date().toISOString();
    saveDb(db);

    res.json({ message: "Factuur als uitbetaald gemarkeerd en rekening bijgewerkt", invoice });
  });

  // Factuur verwijderen
  app.delete("/api/treasurer/invoices/:id", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const initialLen = (db.treasurerInvoices || []).length;
    db.treasurerInvoices = (db.treasurerInvoices || []).filter((inv: any) => inv.id !== req.params.id);
    if (db.treasurerInvoices.length === initialLen) {
      return res.status(404).json({ error: "Factuur niet gevonden" });
    }
    saveDb(db);
    res.json({ message: "Factuur succesvol verwijderd" });
  });

  // Bankrekening mutatie toevoegen
  app.post("/api/treasurer/accounts/:id/transaction", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { amount, description, type } = req.body; // type: "deposit" | "withdrawal"
    const db = getDb();
    const account = (db.treasurerAccounts || []).find((a: any) => a.id === req.params.id);
    if (!account) return res.status(404).json({ error: "Rekening niet gevonden" });

    const numAmount = Math.max(0, parseFloat(amount) || 0);
    if (type === "withdrawal") {
      account.balance = Math.round((account.balance - numAmount) * 100) / 100;
    } else {
      account.balance = Math.round((account.balance + numAmount) * 100) / 100;
    }
    saveDb(db);

    res.json({ message: "Transactie verwerkt", account });
  });

  // Nieuwe bankrekening toevoegen
  app.post("/api/treasurer/accounts", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { name, iban, type, institution, balance, description } = req.body;
    if (!name || !iban) return res.status(400).json({ error: "Rekeningnaam en IBAN zijn verplicht" });

    const db = getDb();
    if (!Array.isArray(db.treasurerAccounts)) db.treasurerAccounts = [];

    const newAccount = {
      id: `acc_${Date.now()}`,
      name: String(name).trim(),
      iban: String(iban).trim().toUpperCase(),
      type: type || "operationeel",
      institution: institution || "Rabobank Kop van Overijssel",
      balance: parseFloat(balance) || 0,
      description: description || ""
    };

    db.treasurerAccounts.push(newAccount);
    saveDb(db);
    res.status(201).json({ message: "Rekening succesvol toegevoegd", account: newAccount, accounts: db.treasurerAccounts });
  });

  // Bankrekening bewerken
  app.patch("/api/treasurer/accounts/:id", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const account = (db.treasurerAccounts || []).find((a: any) => a.id === req.params.id);
    if (!account) return res.status(404).json({ error: "Rekening niet gevonden" });

    const { name, iban, type, institution, balance, description } = req.body;
    if (name !== undefined) account.name = String(name).trim();
    if (iban !== undefined) account.iban = String(iban).trim().toUpperCase();
    if (type !== undefined) account.type = type;
    if (institution !== undefined) account.institution = institution;
    if (balance !== undefined) account.balance = parseFloat(balance) || 0;
    if (description !== undefined) account.description = description;

    saveDb(db);
    res.json({ message: "Rekening succesvol bijgewerkt", account, accounts: db.treasurerAccounts });
  });

  // Bankrekening verwijderen
  app.delete("/api/treasurer/accounts/:id", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const initialLen = (db.treasurerAccounts || []).length;
    db.treasurerAccounts = (db.treasurerAccounts || []).filter((a: any) => a.id !== req.params.id);
    if (db.treasurerAccounts.length === initialLen) {
      return res.status(404).json({ error: "Rekening niet gevonden" });
    }
    saveDb(db);
    res.json({ message: "Rekening succesvol verwijderd", accounts: db.treasurerAccounts });
  });

  // Afdrachten politieke ambtsdragers
  app.post("/api/treasurer/afdrachten", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { politicianName, roleTitle, mandateTerm, percentageOrAmount, remarks } = req.body;
    if (!politicianName) return res.status(400).json({ error: "Naam ambtsdrager is verplicht" });

    const db = getDb();
    if (!Array.isArray(db.treasurerAfdrachten)) db.treasurerAfdrachten = [];

    const newAfdracht = {
      id: `afd-${Date.now()}`,
      politicianName: String(politicianName).trim(),
      roleTitle: roleTitle || "Raadslid",
      mandateTerm: mandateTerm || "2022 - 2026",
      percentageOrAmount: percentageOrAmount || "€ 100,- per kwartaal",
      quarterDues: {
        "2026-Q1": { status: "pending", amount: 100, paidAt: null },
        "2026-Q2": { status: "pending", amount: 100, paidAt: null },
        "2026-Q3": { status: "pending", amount: 100, paidAt: null },
        "2026-Q4": { status: "pending", amount: 100, paidAt: null }
      },
      remarks: remarks || ""
    };

    db.treasurerAfdrachten.push(newAfdracht);
    saveDb(db);
    res.status(201).json({ message: "Ambtsdrager afdracht toegevoegd", afdracht: newAfdracht });
  });

  app.patch("/api/treasurer/afdrachten/:id", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const afdracht = (db.treasurerAfdrachten || []).find((a: any) => a.id === req.params.id);
    if (!afdracht) return res.status(404).json({ error: "Afdracht niet gevonden" });

    const { quarterKey, status, amount, politicianName, roleTitle, percentageOrAmount, remarks } = req.body;
    if (politicianName !== undefined) afdracht.politicianName = politicianName;
    if (roleTitle !== undefined) afdracht.roleTitle = roleTitle;
    if (percentageOrAmount !== undefined) afdracht.percentageOrAmount = percentageOrAmount;
    if (remarks !== undefined) afdracht.remarks = remarks;

    if (quarterKey && afdracht.quarterDues) {
      afdracht.quarterDues[quarterKey] = {
        status: status || "paid",
        amount: amount !== undefined ? parseFloat(amount) : (afdracht.quarterDues[quarterKey]?.amount || 100),
        paidAt: status === "paid" ? new Date().toISOString().split("T")[0] : null
      };
    }

    saveDb(db);
    res.json({ message: "Afdracht bijgewerkt", afdracht });
  });

  // Planning & Control: Begroting bijwerken
  app.patch("/api/treasurer/planning/budget", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { budgetItems } = req.body;
    if (!Array.isArray(budgetItems)) return res.status(400).json({ error: "Ongeldige begrotingsposten" });

    const db = getDb();
    db.treasurerBudget = budgetItems;
    saveDb(db);
    res.json({ message: "Begroting succesvol bijgewerkt", budget: db.treasurerBudget });
  });

  // Kascommissie decharge & controle bijwerken
  app.patch("/api/treasurer/planning/kascommissie", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { commissieLeden, lastAuditDate, nextAuditDate, dechargeStatus, dechargeAdvice, reportFileName } = req.body;
    const db = getDb();
    if (!db.treasurerKascommissie) db.treasurerKascommissie = {};

    if (commissieLeden) db.treasurerKascommissie.commissieLeden = commissieLeden;
    if (lastAuditDate) db.treasurerKascommissie.lastAuditDate = lastAuditDate;
    if (nextAuditDate) db.treasurerKascommissie.nextAuditDate = nextAuditDate;
    if (dechargeStatus) db.treasurerKascommissie.dechargeStatus = dechargeStatus;
    if (dechargeAdvice) db.treasurerKascommissie.dechargeAdvice = dechargeAdvice;
    if (reportFileName) db.treasurerKascommissie.reportFileName = reportFileName;

    saveDb(db);
    res.json({ message: "Kascommissiegegevens bijgewerkt", kascommissie: db.treasurerKascommissie });
  });

  // Penningmeester Instellingen (Vierogenprincipe drempel, WBTR & ANBI)
  app.patch("/api/treasurer/settings", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { fourEyesThreshold, wbtrCompliant, anbiStatusActive, anbiRsin, kvkNumber, bankName } = req.body;
    const db = getDb();
    if (!db.treasurerSettings) db.treasurerSettings = {};

    if (fourEyesThreshold !== undefined) db.treasurerSettings.fourEyesThreshold = Math.max(0, parseFloat(fourEyesThreshold) || 250);
    if (wbtrCompliant !== undefined) db.treasurerSettings.wbtrCompliant = Boolean(wbtrCompliant);
    if (anbiStatusActive !== undefined) db.treasurerSettings.anbiStatusActive = Boolean(anbiStatusActive);
    if (anbiRsin !== undefined) db.treasurerSettings.anbiRsin = String(anbiRsin).trim();
    if (kvkNumber !== undefined) db.treasurerSettings.kvkNumber = String(kvkNumber).trim();
    if (bankName !== undefined) db.treasurerSettings.bankName = String(bankName).trim();
    db.treasurerSettings.lastReviewedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "Penningmeester instellingen opgeslagen", settings: db.treasurerSettings });
  });

  // Handmatige gift/donatie conform Giftenreglement
  app.post("/api/treasurer/donations", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { donorName, donorEmail, amount, message, paymentMethod } = req.body;
    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ error: "Bedrag moet groter zijn dan nul" });
    }

    const db = getDb();
    if (!Array.isArray(db.donations)) db.donations = [];

    const newDonation = {
      id: `don_manual_${Date.now()}`,
      amount: parseFloat(amount),
      donorName: donorName ? String(donorName).trim() : "Anoniem (conform reglement)",
      donorEmail: donorEmail ? String(donorEmail).trim() : "",
      message: message ? String(message).trim() : "Handmatige registratie penningmeester",
      status: "completed",
      paymentMethod: paymentMethod || "bankoverschrijving",
      createdAt: new Date().toISOString()
    };

    db.donations.unshift(newDonation);

    // Also update lopende rekening
    const lopendAcc = (db.treasurerAccounts || []).find((a: any) => a.id === "acc_lopend");
    if (lopendAcc) {
      lopendAcc.balance = Math.round((lopendAcc.balance + newDonation.amount) * 100) / 100;
    }

    saveDb(db);
    res.status(201).json({ message: "Donatie succesvol geregistreerd in het giftenregister", donation: newDonation });
  });

  // Export Donaties (Giftenregister CSV)
  app.get("/api/treasurer/export/donations", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const donations = Array.isArray(db.donations) ? db.donations : [];

    const headers = ["ID", "Datum", "Gever", "Email", "Bedrag_EUR", "Status", "Wpp_Toetsing"];
    const rows = donations.map((d: any) => {
      const isAboveLimit = d.amount >= 1000;
      const wppStatus = isAboveLimit ? "Publicatieplicht_Jaarverslag" : "Regulier";
      return [
        `"${d.id || ""}"`,
        `"${(d.createdAt || "").split("T")[0]}"`,
        `"${(d.donorName || "Anoniem").replace(/"/g, '""')}"`,
        `"${(d.donorEmail || "").replace(/"/g, '""')}"`,
        (d.amount || 0).toFixed(2),
        `"${d.status || "completed"}"`,
        `"${wppStatus}"`
      ].join(",");
    });

    const csvContent = [headers.join(","), ...rows].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="giftenregister_osl_${new Date().toISOString().split("T")[0]}.csv"`);
    res.send(csvContent);
  });

  // Export Contributieoverzicht CSV
  app.get("/api/treasurer/export/contributie", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const users = (db.users || []).map((u: any) => getSafeUserWithMembership(u));
    const defaultAmount = db.membershipSettings?.amount || 12;

    const headers = ["Lid_ID", "Volledige_Naam", "Gebruikersnaam", "Email", "Woonplaats", "Rol", "Contributie_Status", "Bedrag_EUR", "Betaaldatum", "Geldig_Tot"];
    const rows = users.map((u: any) => [
      `"${u.id || ""}"`,
      `"${(u.fullName || "").replace(/"/g, '""')}"`,
      `"${(u.username || "").replace(/"/g, '""')}"`,
      `"${(u.email || "").replace(/"/g, '""')}"`,
      `"${(u.city || "").replace(/"/g, '""')}"`,
      `"${u.role || "member"}"`,
      `"${u.billingStatus || "pending"}"`,
      (u.paidAmount !== undefined ? u.paidAmount : (u.billingStatus === "paid" ? defaultAmount : 0)).toFixed(2),
      `"${(u.paidAt || "").split("T")[0]}"`,
      `"${(u.paidUntil || "").split("T")[0]}"`
    ].join(","));

    const csvContent = [headers.join(","), ...rows].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="contributielijst_osl_${new Date().toISOString().split("T")[0]}.csv"`);
    res.send(csvContent);
  });

  // ==========================================
  // SECRETARIS / SECRETARIAAT API ROUTES
  // (Conform Kennispunt Lokale Politieke Partijen)
  // ==========================================

  // Get all secretary dashboard data & consolidated stats
  app.get("/api/secretary/data", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    
    const contactMessages = db.contactMessages || [];
    const pendingMessages = contactMessages.filter((m: any) => m.status === "moet nog beantwoord worden").length;

    const belafspraken = db.belafspraken || [];
    const openAppointments = belafspraken.filter((b: any) => b.status === "ingepland").length;

    const documents = db.documents || [];
    const applications = db.applications || [];
    const pendingApplications = applications.filter((a: any) => !a.status || a.status === "nieuw" || a.status === "in_behandeling").length;

    const users = db.users || [];
    const actions = db.secretaryActions || [];
    const openActions = actions.filter((a: any) => a.status !== "voltooid").length;

    res.json({
      meetings: (db.secretaryMeetings || []).slice().sort((a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime()),
      actions: actions,
      compliance: db.secretaryCompliance || {},
      yearcycle: db.secretaryYearcycle || [],
      elections: db.secretaryElections || {},
      dailyBoard: db.chairmanDailyBoard || null,
      stats: {
        totalMessages: contactMessages.length,
        pendingMessages,
        totalAppointments: belafspraken.length,
        openAppointments,
        totalDocuments: documents.length,
        totalApplications: applications.length,
        pendingApplications,
        totalMembers: users.length,
        openActions,
        totalMeetings: (db.secretaryMeetings || []).length
      }
    });
  });

  // Meetings CRUD
  app.post("/api/secretary/meetings", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, type, date, time, location, agenda, attachments } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: "Titel van de vergadering is verplicht" });
    if (!date) return res.status(400).json({ error: "Datum is verplicht" });

    const db = getDb();
    if (!db.secretaryMeetings) db.secretaryMeetings = [];

    const newMeeting = {
      id: "meet-" + Date.now(),
      title: title.trim(),
      type: type || "Bestuursvergadering",
      date,
      time: time || "20:00 - 22:00",
      location: location || "Partijkantoor Steenwijk",
      status: "voorbereiding",
      agenda: Array.isArray(agenda) ? agenda : (agenda ? [agenda] : ["1. Opening & vaststelling agenda", "2. Mededelingen secretariaat", "3. Rondvraag & sluiting"]),
      minutes: "",
      decisions: [],
      attachments: Array.isArray(attachments) ? attachments : [],
      attendeesCount: 0,
      createdAt: new Date().toISOString()
    };

    db.secretaryMeetings.unshift(newMeeting);
    saveDb(db);
    res.status(201).json({ message: "Vergadering succesvol aangemaakt", meeting: newMeeting });
  });

  app.patch("/api/secretary/meetings/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const meeting = (db.secretaryMeetings || []).find((m: any) => m.id === req.params.id);
    if (!meeting) return res.status(404).json({ error: "Vergadering niet gevonden" });

    const { title, type, date, time, location, status, agenda, minutes, decisions, attachments, attendeesCount } = req.body;
    if (title !== undefined) meeting.title = title.trim();
    if (type !== undefined) meeting.type = type;
    if (date !== undefined) meeting.date = date;
    if (time !== undefined) meeting.time = time;
    if (location !== undefined) meeting.location = location;
    if (status !== undefined) meeting.status = status;
    if (agenda !== undefined) meeting.agenda = Array.isArray(agenda) ? agenda : meeting.agenda;
    if (minutes !== undefined) meeting.minutes = String(minutes);
    if (decisions !== undefined) meeting.decisions = Array.isArray(decisions) ? decisions : meeting.decisions;
    if (attachments !== undefined) meeting.attachments = Array.isArray(attachments) ? attachments : meeting.attachments;
    if (attendeesCount !== undefined) meeting.attendeesCount = Number(attendeesCount) || 0;

    meeting.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Vergadering bijgewerkt", meeting });
  });

  app.delete("/api/secretary/meetings/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.secretaryMeetings = (db.secretaryMeetings || []).filter((m: any) => m.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Vergadering verwijderd" });
  });

  // Action Items CRUD
  app.post("/api/secretary/actions", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, meetingTitle, assignedTo, dueDate, priority, notes } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: "Titel van actiepunt is verplicht" });

    const db = getDb();
    if (!db.secretaryActions) db.secretaryActions = [];

    const newAction = {
      id: "act-" + Date.now(),
      title: title.trim(),
      meetingTitle: meetingTitle?.trim() || "Regulier Secretariaat",
      assignedTo: assignedTo?.trim() || req.user.fullName || "Secretaris",
      dueDate: dueDate || new Date(Date.now() + 14 * 86400000).toISOString().split("T")[0],
      priority: priority || "normaal",
      status: "open",
      notes: notes?.trim() || "",
      createdAt: new Date().toISOString()
    };

    db.secretaryActions.unshift(newAction);
    saveDb(db);
    res.status(201).json({ message: "Actiepunt succesvol geregistreerd", action: newAction });
  });

  app.patch("/api/secretary/actions/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const action = (db.secretaryActions || []).find((a: any) => a.id === req.params.id);
    if (!action) return res.status(404).json({ error: "Actiepunt niet gevonden" });

    const { title, meetingTitle, assignedTo, dueDate, priority, status, notes } = req.body;
    if (title !== undefined) action.title = title.trim();
    if (meetingTitle !== undefined) action.meetingTitle = meetingTitle.trim();
    if (assignedTo !== undefined) action.assignedTo = assignedTo.trim();
    if (dueDate !== undefined) action.dueDate = dueDate;
    if (priority !== undefined) action.priority = priority;
    if (notes !== undefined) action.notes = String(notes);
    if (status !== undefined) {
      action.status = status;
      if (status === "voltooid") {
        action.completedAt = new Date().toISOString().split("T")[0];
      } else {
        action.completedAt = null;
      }
    }

    action.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Actiepunt bijgewerkt", action });
  });

  app.delete("/api/secretary/actions/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.secretaryActions = (db.secretaryActions || []).filter((a: any) => a.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Actiepunt verwijderd" });
  });

  // Compliance & Governance Update
  app.patch("/api/secretary/compliance", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.secretaryCompliance) db.secretaryCompliance = {};

    const { kvk, wbtr, ubo, avg, giftenreglement } = req.body;
    if (kvk) db.secretaryCompliance.kvk = { ...db.secretaryCompliance.kvk, ...kvk };
    if (wbtr) db.secretaryCompliance.wbtr = { ...db.secretaryCompliance.wbtr, ...wbtr };
    if (ubo) db.secretaryCompliance.ubo = { ...db.secretaryCompliance.ubo, ...ubo };
    if (avg) db.secretaryCompliance.avg = { ...db.secretaryCompliance.avg, ...avg };
    if (giftenreglement) db.secretaryCompliance.giftenreglement = { ...db.secretaryCompliance.giftenreglement, ...giftenreglement };

    db.secretaryCompliance.lastUpdated = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Wettelijk compliance dossier succesvol bijgewerkt", compliance: db.secretaryCompliance });
  });

  // 1-Year Cycle Update
  app.patch("/api/secretary/yearcycle/:quarter", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.secretaryYearcycle) db.secretaryYearcycle = [];

    const item = db.secretaryYearcycle.find((y: any) => y.quarter === req.params.quarter);
    if (!item) return res.status(404).json({ error: "Kwartaal niet gevonden in jaarcyclus" });

    const { status, items, title } = req.body;
    if (status !== undefined) item.status = status;
    if (title !== undefined) item.title = title;
    if (Array.isArray(items)) item.items = items;

    saveDb(db);
    res.json({ message: "Bestuurlijke jaarcyclus bijgewerkt", yearcycle: db.secretaryYearcycle });
  });

  // Election Preparation Update
  app.patch("/api/secretary/elections", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.secretaryElections) db.secretaryElections = {};

    const { campaignEvaluation, programCommittee, candidateCommittee } = req.body;
    if (campaignEvaluation) db.secretaryElections.campaignEvaluation = { ...db.secretaryElections.campaignEvaluation, ...campaignEvaluation };
    if (programCommittee) db.secretaryElections.programCommittee = { ...db.secretaryElections.programCommittee, ...programCommittee };
    if (candidateCommittee) db.secretaryElections.candidateCommittee = { ...db.secretaryElections.candidateCommittee, ...candidateCommittee };

    saveDb(db);
    res.json({ message: "Verkiezingsvoorbereiding bijgewerkt", elections: db.secretaryElections });
  });

  // Export Action List CSV
  app.get("/api/secretary/export/actions", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const actions = db.secretaryActions || [];

    const headers = ["ID", "Titel", "Vergadering", "Verantwoordelijke", "Deadline", "Prioriteit", "Status", "Voltooid_Op", "Notities"];
    const rows = actions.map((a: any) => [
      `"${a.id || ""}"`,
      `"${(a.title || "").replace(/"/g, '""')}"`,
      `"${(a.meetingTitle || "").replace(/"/g, '""')}"`,
      `"${(a.assignedTo || "").replace(/"/g, '""')}"`,
      `"${a.dueDate || ""}"`,
      `"${a.priority || "normaal"}"`,
      `"${a.status || "open"}"`,
      `"${a.completedAt || ""}"`,
      `"${(a.notes || "").replace(/"/g, '""')}"`
    ].join(","));

    const csvContent = [headers.join(","), ...rows].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="secretariaat_actielijst_${new Date().toISOString().split("T")[0]}.csv"`);
    res.send(csvContent);
  });

  // ==========================================
  // VOORZITTERPANEEL & BESTUURSLEIDING APIS
  // (Conform Kennispunt Lokale Politieke Partijen: 'Voorzitter politieke partij')
  // ==========================================

  // Get consolidated Chairman domain data
  app.get("/api/chairman/data", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    
    // Synchronize meetings with secretary meetings
    const meetings = db.secretaryMeetings || [];
    const fractieInterviews = db.chairmanFractieInterviews || [];
    const fractieStart = db.chairmanFractieStart || {};
    const tussenbalans = db.chairmanTussenbalans || {};
    const coffeeChats = db.chairmanCoffeeChats || [];
    const fractieAttendances = db.chairmanFractieAttendances || [];
    const committees = db.chairmanCommittees || [];
    const fourYearCycle = db.chairmanFourYearCycle || [];
    const integrity = db.chairmanIntegrity || {};
    const network = db.chairmanNetwork || {};
    const belafspraken = db.belafspraken || [];
    const fractieleden = db.fractieleden || [];
    const dailyBoard = db.chairmanDailyBoard || {
      partyName: "Onafhankelijk Steenwijkerland",
      boardTitle: "Bestuur",
      boardSubtitle: "Statutaire taakverdeling en wisselwerking binnen het dagelijks bestuur conform verenigingsrecht en de WBTR.",
      status: "Bestuur Compleet & Operationeel",
      chairman: {
        roleTitle: "Partijvoorzitter",
        name: "Sammy van Andel",
        description: "Leidt ALV en bestuursvergaderingen, bewaakt fractierelatie via 5 instrumenten, stuurt commissies aan en is het gezicht naar buiten.",
        email: "voorzitter@onafhankelijksteenwijkerland.nl",
        phone: "",
        panelNote: "U bevindt zich in het Voorzitterpaneel"
      },
      secretary: {
        roleTitle: "Secretaris",
        name: "Anja ter Horst",
        description: "Verantwoordelijk voor correspondentie, notulering ALV, ledenadministratie, KvK/WBTR-formaliteiten en het partijarchief.",
        email: "secretariaat@onafhankelijksteenwijkerland.nl",
        phone: "",
        panelNote: "Eigen beveiligd Secretarispaneel"
      },
      treasurer: {
        roleTitle: "Penningmeester",
        name: "Stef Mars",
        description: "Beheert begroting, kasboek, contributie-inning via Stripe/SEPA, giftenregister en verantwoording naar de kascommissie.",
        email: "penningmeester@onafhankelijksteenwijkerland.nl",
        phone: "",
        panelNote: "Eigen beveiligd Penningmeesterpaneel"
      },
      additionalMembers: []
    };

    const stats = {
      totalMeetings: meetings.length,
      upcomingMeetings: meetings.filter((m: any) => m.status === "gepland").length,
      completedInterviews: fractieInterviews.filter((i: any) => i.status === "afgerond").length,
      pendingInterviews: fractieInterviews.filter((i: any) => i.status === "gepland").length,
      activeCommittees: committees.filter((c: any) => c.status === "actief").length,
      coffeeChatsCount: coffeeChats.length,
      attendancesCount: fractieAttendances.length,
      communitySignalsCount: (network.communitySignals || []).length,
      unresolvedSignals: (network.communitySignals || []).filter((s: any) => !s.status?.toLowerCase().includes("afgehandeld")).length,
      integrityReportsCount: (integrity.reports || []).length,
      belafsprakenCount: belafspraken.length,
      currentYearInCycle: 3
    };

    res.json({
      meetings,
      fractieInterviews,
      fractieStart,
      tussenbalans,
      coffeeChats,
      fractieAttendances,
      committees,
      fourYearCycle,
      integrity,
      network,
      stats,
      fractieleden,
      dailyBoard
    });
  });

  // Public & Admin: Get Bestuur & Organisatie-informatie
  app.get("/api/public/bestuur", (req: any, res: any) => {
    const db = getDb();
    const board = db.chairmanDailyBoard || {};
    if (!board.boardTitle || board.boardTitle === "Dagelijks Bestuur Lijst van Andel" || board.boardTitle === "Dagelijks Bestuur Onafhankelijk Steenwijkerland") {
      board.boardTitle = "Bestuur";
    }
    if (board.organisatieDocs && Array.isArray(board.organisatieDocs)) {
      board.organisatieDocs = board.organisatieDocs.map((d: any) => {
        let fileUrl = d.fileUrl || "";
        if (fileUrl.startsWith("/uploads/")) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileUrl))}`;
        }
        if ((!fileUrl || fileUrl === "#") && d.fileName) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
        }
        return { ...d, fileUrl };
      });
    }
    res.json(board);
  });

  app.get("/api/bestuur", (req: any, res: any) => {
    const db = getDb();
    const board = db.chairmanDailyBoard || {};
    if (!board.boardTitle || board.boardTitle === "Dagelijks Bestuur Lijst van Andel" || board.boardTitle === "Dagelijks Bestuur Onafhankelijk Steenwijkerland") {
      board.boardTitle = "Bestuur";
    }
    if (board.organisatieDocs && Array.isArray(board.organisatieDocs)) {
      board.organisatieDocs = board.organisatieDocs.map((d: any) => {
        let fileUrl = d.fileUrl || "";
        if (fileUrl.startsWith("/uploads/")) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileUrl))}`;
        }
        if ((!fileUrl || fileUrl === "#") && d.fileName) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
        }
        return { ...d, fileUrl };
      });
    }
    res.json(board);
  });

  // Admin & Voorzitter: Board Member Image Upload
  app.post("/api/chairman/board-member/upload-image", requireAuth, requireBoardOrAdmin, upload.single("image"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen afbeelding geüpload" });
    }
    const imageUrl = `/uploads/fractieleden/${req.file.filename}`;
    res.json({ success: true, imageUrl, filename: req.file.filename });
  });

  app.post("/api/admin/board-member/upload-image", requireAuth, requireBoardOrAdmin, upload.single("image"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen afbeelding geüpload" });
    }
    const imageUrl = `/uploads/fractieleden/${req.file.filename}`;
    res.json({ success: true, imageUrl, filename: req.file.filename });
  });

  // Admin & Voorzitter: Organization Document File Upload
  app.post("/api/organization-docs/upload", requireAuth, requireBoardOrAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen bestand geüpload" });
    }

    const filename = req.file.filename;
    const targetDocPath = path.join(process.cwd(), "public", "uploads", "documents", filename);
    const targetDistDocPath = path.join(process.cwd(), "dist", "uploads", "documents", filename);
    const targetUploadsPath = path.join(process.cwd(), "public", "uploads", filename);

    // Ensure all target folders exist
    [
      path.dirname(targetDocPath),
      path.dirname(targetDistDocPath),
      path.dirname(targetUploadsPath)
    ].forEach((d) => {
      if (!fs.existsSync(d)) {
        try {
          fs.mkdirSync(d, { recursive: true });
        } catch (_e) {
          // ignore directory creation error if already exists
        }
      }
    });

    // Mirror file across all storage locations to prevent any path mismatch
    if (req.file.path && fs.existsSync(req.file.path)) {
      if (req.file.path !== targetDocPath) {
        try {
          fs.copyFileSync(req.file.path, targetDocPath);
        } catch (_e) {
          // ignore copy error
        }
      }
      try {
        fs.copyFileSync(req.file.path, targetDistDocPath);
        if (req.file.path !== targetUploadsPath) {
          fs.copyFileSync(req.file.path, targetUploadsPath);
        }
        const safeOriginalName = path.basename(req.file.originalname).replace(/[^a-zA-Z0-9._-]/g, "_");
        if (safeOriginalName && safeOriginalName !== filename) {
          const targetOrigPub = path.join(process.cwd(), "public", "uploads", "documents", safeOriginalName);
          const targetOrigDist = path.join(process.cwd(), "dist", "uploads", "documents", safeOriginalName);
          fs.copyFileSync(req.file.path, targetOrigPub);
          fs.copyFileSync(req.file.path, targetOrigDist);
        }
      } catch (_e) {
        // ignore copy error
      }
    }

    const viewUrl = `/api/document/view?file=${encodeURIComponent(filename)}`;
    const directFileUrl = `/uploads/documents/${filename}`;
    const fileSize = req.file.size > 1024 * 1024 
      ? `${(req.file.size / (1024 * 1024)).toFixed(1)} MB` 
      : `${Math.round(req.file.size / 1024)} KB`;
    
    res.json({
      success: true,
      fileUrl: viewUrl, // Primary safe streaming URL that bypasses Nginx static rules
      rawFileUrl: directFileUrl,
      viewUrl,
      fileName: req.file.originalname,
      fileSize
    });
  });

  // Organization Documents CRUD (Accessible by Admin and Chairman/Board)
  app.get("/api/organization-docs", (req: any, res: any) => {
    const db = getDb();
    const docs = (db.chairmanDailyBoard && db.chairmanDailyBoard.organisatieDocs) || [];
    res.json(docs);
  });

  app.post("/api/organization-docs", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const { titel, beschrijving, category, fileUrl, fileName, fileSize, href, datum } = req.body;
    if (!titel || !titel.trim()) {
      return res.status(400).json({ error: "Titel is verplicht" });
    }
    const db = getDb();
    if (!db.chairmanDailyBoard) db.chairmanDailyBoard = {};
    if (!db.chairmanDailyBoard.organisatieDocs) db.chairmanDailyBoard.organisatieDocs = [];

    let safeFileUrl = fileUrl || "";
    if (safeFileUrl.startsWith("/uploads/")) {
      safeFileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(safeFileUrl))}`;
    } else if ((!safeFileUrl || safeFileUrl === "#") && fileName) {
      safeFileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileName))}`;
    }

    const newDoc = {
      id: "doc-" + Date.now(),
      titel: titel.trim(),
      beschrijving: beschrijving ? beschrijving.trim() : "",
      category: category ? category.trim() : "Organisatie",
      fileUrl: safeFileUrl,
      fileName: fileName || "",
      fileSize: fileSize || "",
      href: href || "",
      datum: datum || new Date().toISOString().split("T")[0],
      createdAt: new Date().toISOString()
    };

    db.chairmanDailyBoard.organisatieDocs.push(newDoc);
    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);

    res.status(201).json({ message: "Document succesvol toegevoegd", doc: newDoc, docs: db.chairmanDailyBoard.organisatieDocs });
  });

  app.put("/api/organization-docs/:id", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const { titel, beschrijving, category, fileUrl, fileName, fileSize, href, datum } = req.body;
    const db = getDb();
    if (!db.chairmanDailyBoard || !db.chairmanDailyBoard.organisatieDocs) {
      return res.status(404).json({ error: "Geen documenten gevonden" });
    }

    const docIndex = db.chairmanDailyBoard.organisatieDocs.findIndex((d: any) => d.id === req.params.id);
    if (docIndex === -1) {
      return res.status(404).json({ error: "Document niet gevonden" });
    }

    const existing = db.chairmanDailyBoard.organisatieDocs[docIndex];
    let safeFileUrl = fileUrl !== undefined ? fileUrl : existing.fileUrl;
    if (typeof safeFileUrl === "string" && safeFileUrl.startsWith("/uploads/")) {
      safeFileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(safeFileUrl))}`;
    } else if ((!safeFileUrl || safeFileUrl === "#") && (fileName || existing.fileName)) {
      safeFileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileName || existing.fileName))}`;
    }

    db.chairmanDailyBoard.organisatieDocs[docIndex] = {
      ...existing,
      titel: titel !== undefined ? titel.trim() : existing.titel,
      beschrijving: beschrijving !== undefined ? beschrijving.trim() : existing.beschrijving,
      category: category !== undefined ? category.trim() : existing.category,
      fileUrl: safeFileUrl,
      fileName: fileName !== undefined ? fileName : existing.fileName,
      fileSize: fileSize !== undefined ? fileSize : existing.fileSize,
      href: href !== undefined ? href : existing.href,
      datum: datum !== undefined ? datum : existing.datum,
      updatedAt: new Date().toISOString()
    };

    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);

    res.json({ message: "Document succesvol bijgewerkt", doc: db.chairmanDailyBoard.organisatieDocs[docIndex], docs: db.chairmanDailyBoard.organisatieDocs });
  });

  app.delete("/api/organization-docs/:id", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.chairmanDailyBoard || !db.chairmanDailyBoard.organisatieDocs) {
      return res.status(404).json({ error: "Geen documenten gevonden" });
    }

    const initialLen = db.chairmanDailyBoard.organisatieDocs.length;
    db.chairmanDailyBoard.organisatieDocs = db.chairmanDailyBoard.organisatieDocs.filter((d: any) => d.id !== req.params.id);

    if (db.chairmanDailyBoard.organisatieDocs.length === initialLen) {
      return res.status(404).json({ error: "Document niet gevonden" });
    }

    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);

    res.json({ message: "Document succesvol verwijderd", docs: db.chairmanDailyBoard.organisatieDocs });
  });

  // Update Daily Board (Dagelijks Bestuur & /bestuur) Composition & Roles
  app.patch("/api/chairman/daily-board", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.chairmanDailyBoard) {
      db.chairmanDailyBoard = {};
    }

    const {
      partyName,
      boardTitle,
      boardSubtitle,
      pageIntro,
      status,
      chairman,
      secretary,
      treasurer,
      additionalMembers,
      organisatieDocs
    } = req.body;

    if (partyName !== undefined) db.chairmanDailyBoard.partyName = partyName;
    if (boardTitle !== undefined) db.chairmanDailyBoard.boardTitle = boardTitle;
    if (boardSubtitle !== undefined) db.chairmanDailyBoard.boardSubtitle = boardSubtitle;
    if (pageIntro !== undefined) db.chairmanDailyBoard.pageIntro = pageIntro;
    if (status !== undefined) db.chairmanDailyBoard.status = status;
    if (chairman !== undefined) db.chairmanDailyBoard.chairman = { ...(db.chairmanDailyBoard.chairman || {}), ...chairman };
    if (secretary !== undefined) db.chairmanDailyBoard.secretary = { ...(db.chairmanDailyBoard.secretary || {}), ...secretary };
    if (treasurer !== undefined) db.chairmanDailyBoard.treasurer = { ...(db.chairmanDailyBoard.treasurer || {}), ...treasurer };
    if (additionalMembers !== undefined) db.chairmanDailyBoard.additionalMembers = additionalMembers;
    if (organisatieDocs !== undefined && Array.isArray(organisatieDocs)) {
      db.chairmanDailyBoard.organisatieDocs = organisatieDocs.map((d: any) => {
        let fileUrl = d.fileUrl || "";
        if (typeof fileUrl === "string" && fileUrl.startsWith("/uploads/")) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileUrl))}`;
        }
        if ((!fileUrl || fileUrl === "#") && d.fileName) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
        }
        if (d.fileName && d.fileName.toLowerCase().endsWith(".pdf")) {
          ensureBestuurDocumentPdf(d.fileName).catch(() => {});
        }
        return { ...d, fileUrl };
      });
    }

    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Bestuurspagina en samenstelling succesvol bijgewerkt", dailyBoard: db.chairmanDailyBoard });
  });

  app.put("/api/admin/bestuur", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.chairmanDailyBoard) {
      db.chairmanDailyBoard = {};
    }

    const {
      partyName,
      boardTitle,
      boardSubtitle,
      pageIntro,
      status,
      chairman,
      secretary,
      treasurer,
      additionalMembers,
      organisatieDocs
    } = req.body;

    if (partyName !== undefined) db.chairmanDailyBoard.partyName = partyName;
    if (boardTitle !== undefined) db.chairmanDailyBoard.boardTitle = boardTitle;
    if (boardSubtitle !== undefined) db.chairmanDailyBoard.boardSubtitle = boardSubtitle;
    if (pageIntro !== undefined) db.chairmanDailyBoard.pageIntro = pageIntro;
    if (status !== undefined) db.chairmanDailyBoard.status = status;
    if (chairman !== undefined) db.chairmanDailyBoard.chairman = { ...(db.chairmanDailyBoard.chairman || {}), ...chairman };
    if (secretary !== undefined) db.chairmanDailyBoard.secretary = { ...(db.chairmanDailyBoard.secretary || {}), ...secretary };
    if (treasurer !== undefined) db.chairmanDailyBoard.treasurer = { ...(db.chairmanDailyBoard.treasurer || {}), ...treasurer };
    if (additionalMembers !== undefined) db.chairmanDailyBoard.additionalMembers = additionalMembers;
    if (organisatieDocs !== undefined && Array.isArray(organisatieDocs)) {
      db.chairmanDailyBoard.organisatieDocs = organisatieDocs.map((d: any) => {
        let fileUrl = d.fileUrl || "";
        if (typeof fileUrl === "string" && fileUrl.startsWith("/uploads/")) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(fileUrl))}`;
        }
        if ((!fileUrl || fileUrl === "#") && d.fileName) {
          fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
        }
        if (d.fileName && d.fileName.toLowerCase().endsWith(".pdf")) {
          ensureBestuurDocumentPdf(d.fileName).catch(() => {});
        }
        return { ...d, fileUrl };
      });
    }

    db.chairmanDailyBoard.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Bestuurspagina en documenten succesvol opgeslagen", dailyBoard: db.chairmanDailyBoard });
  });

  // Update Chairman Notes on Meeting
  app.patch("/api/chairman/meetings/:id/notes", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { chairmanOpeningNotes, orderNotes, speakingTimeLimits, votingProcedureNotes } = req.body;
    const db = getDb();
    const meeting = (db.secretaryMeetings || []).find((m: any) => m.id === req.params.id);
    if (!meeting) return res.status(404).json({ error: "Vergadering niet gevonden" });

    meeting.chairmanOpeningNotes = chairmanOpeningNotes !== undefined ? chairmanOpeningNotes : meeting.chairmanOpeningNotes;
    meeting.orderNotes = orderNotes !== undefined ? orderNotes : meeting.orderNotes;
    meeting.speakingTimeLimits = speakingTimeLimits !== undefined ? speakingTimeLimits : meeting.speakingTimeLimits;
    meeting.votingProcedureNotes = votingProcedureNotes !== undefined ? votingProcedureNotes : meeting.votingProcedureNotes;
    meeting.updatedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "Voorzittersnotities vergadering opgeslagen", meeting });
  });

  // 1. Startgesprek fractie update
  app.patch("/api/chairman/fractie-start", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanFractieStart = {
      ...(db.chairmanFractieStart || {}),
      ...req.body,
      lastReviewedAt: new Date().toISOString().split("T")[0]
    };
    saveDb(db);
    res.json({ message: "Startgesprek kaders succesvol bijgewerkt", fractieStart: db.chairmanFractieStart });
  });

  // 2. Voortgangs- & functioneringsgesprekken CRUD
  app.post("/api/chairman/fractie-interviews", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { politicianName, roleTitle, interviewDate, status, competencies, supportNeeded, expectations, notes, nextReviewDate } = req.body;
    if (!politicianName || !interviewDate) {
      return res.status(400).json({ error: "Naam fractielid en gespreksdatum zijn verplicht" });
    }

    const db = getDb();
    if (!db.chairmanFractieInterviews) db.chairmanFractieInterviews = [];

    const newInterview = {
      id: `int-${Date.now()}`,
      politicianName,
      roleTitle: roleTitle || "Raadslid",
      interviewDate,
      status: status || "gepland",
      competencies: competencies || "",
      supportNeeded: supportNeeded || "",
      expectations: expectations || "",
      notes: notes || "",
      nextReviewDate: nextReviewDate || "",
      createdAt: new Date().toISOString()
    };

    db.chairmanFractieInterviews.unshift(newInterview);
    saveDb(db);
    res.status(201).json({ message: "Voortgangsgesprek succesvol geregistreerd", interview: newInterview });
  });

  app.patch("/api/chairman/fractie-interviews/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const interview = (db.chairmanFractieInterviews || []).find((i: any) => i.id === req.params.id);
    if (!interview) return res.status(404).json({ error: "Voortgangsgesprek niet gevonden" });

    Object.assign(interview, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Voortgangsgesprek bijgewerkt", interview });
  });

  app.delete("/api/chairman/fractie-interviews/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const initialLen = (db.chairmanFractieInterviews || []).length;
    db.chairmanFractieInterviews = (db.chairmanFractieInterviews || []).filter((i: any) => i.id !== req.params.id);
    if (db.chairmanFractieInterviews.length === initialLen) {
      return res.status(404).json({ error: "Voortgangsgesprek niet gevonden" });
    }
    saveDb(db);
    res.json({ message: "Voortgangsgesprek verwijderd" });
  });

  // 3. Tussenbalans update
  app.patch("/api/chairman/tussenbalans", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanTussenbalans = {
      ...(db.chairmanTussenbalans || {}),
      ...req.body,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json({ message: "Tussenbalans succesvol geactualiseerd", tussenbalans: db.chairmanTussenbalans });
  });

  // 4. Bijwonen fractievergaderingen
  app.post("/api/chairman/fractie-attendances", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { date, attendee, keyTopics, alignmentNotes, nextDate } = req.body;
    if (!date) return res.status(400).json({ error: "Datum is verplicht" });

    const db = getDb();
    if (!db.chairmanFractieAttendances) db.chairmanFractieAttendances = [];

    const newAttendance = {
      id: `att-${Date.now()}`,
      date,
      attendee: attendee || "Sammy van Andel (Partijvoorzitter)",
      keyTopics: keyTopics || "",
      alignmentNotes: alignmentNotes || "",
      nextDate: nextDate || "",
      createdAt: new Date().toISOString()
    };

    db.chairmanFractieAttendances.unshift(newAttendance);
    saveDb(db);
    res.status(201).json({ message: "Fractiebezoek vastgelegd", attendance: newAttendance });
  });

  app.patch("/api/chairman/fractie-attendances/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const item = (db.chairmanFractieAttendances || []).find((a: any) => a.id === req.params.id);
    if (!item) return res.status(404).json({ error: "Fractiebezoek niet gevonden" });

    Object.assign(item, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Fractiebezoek bijgewerkt", attendance: item });
  });

  app.delete("/api/chairman/fractie-attendances/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanFractieAttendances = (db.chairmanFractieAttendances || []).filter((a: any) => a.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Fractiebezoek verwijderd" });
  });

  // 5. Bilaterale koffiegesprekken fractievoorzitter
  app.post("/api/chairman/coffee-chats", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { date, location, topics, conclusions, actionAgreed } = req.body;
    if (!date) return res.status(400).json({ error: "Datum is verplicht" });

    const db = getDb();
    if (!db.chairmanCoffeeChats) db.chairmanCoffeeChats = [];

    const newChat = {
      id: `cof-${Date.now()}`,
      date,
      location: location || "Fractiekamer / Steenwijk",
      topics: topics || "",
      conclusions: conclusions || "",
      actionAgreed: actionAgreed || "",
      createdAt: new Date().toISOString()
    };

    db.chairmanCoffeeChats.unshift(newChat);
    saveDb(db);
    res.status(201).json({ message: "Bilateraal overleg vastgelegd", chat: newChat });
  });

  app.patch("/api/chairman/coffee-chats/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const item = (db.chairmanCoffeeChats || []).find((c: any) => c.id === req.params.id);
    if (!item) return res.status(404).json({ error: "Overleg niet gevonden" });

    Object.assign(item, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Overleg bijgewerkt", chat: item });
  });

  app.delete("/api/chairman/coffee-chats/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanCoffeeChats = (db.chairmanCoffeeChats || []).filter((c: any) => c.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Overleg verwijderd" });
  });

  // Commissies (Scouting & talent, communicatie, ledenwerving, programma)
  app.patch("/api/chairman/committees/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const com = (db.chairmanCommittees || []).find((c: any) => c.id === req.params.id);
    if (!com) return res.status(404).json({ error: "Commissie niet gevonden" });

    Object.assign(com, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Commissiegegevens bijgewerkt", committee: com });
  });

  app.post("/api/chairman/committees", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { name, purpose, lead, members, status, mandate, progressNotes } = req.body;
    if (!name) return res.status(400).json({ error: "Commissienaam is verplicht" });

    const db = getDb();
    if (!db.chairmanCommittees) db.chairmanCommittees = [];

    const newCom = {
      id: `com-${Date.now()}`,
      name,
      purpose: purpose || "",
      lead: lead || "",
      members: Array.isArray(members) ? members : (members ? [members] : []),
      status: status || "actief",
      mandate: mandate || "",
      progressNotes: progressNotes || "",
      createdAt: new Date().toISOString()
    };

    db.chairmanCommittees.push(newCom);
    saveDb(db);
    res.status(201).json({ message: "Commissie toegevoegd", committee: newCom });
  });

  app.delete("/api/chairman/committees/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanCommittees = (db.chairmanCommittees || []).filter((c: any) => c.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Commissie verwijderd" });
  });

  // 4-Jaarcyclus milestones
  app.patch("/api/chairman/four-year-cycle/:year", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const targetYear = parseInt(req.params.year, 10);
    const db = getDb();
    const cycleYear = (db.chairmanFourYearCycle || []).find((y: any) => y.year === targetYear);
    if (!cycleYear) return res.status(404).json({ error: "Jaarcyclus niet gevonden" });

    if (req.body.milestones) cycleYear.milestones = req.body.milestones;
    if (req.body.focus) cycleYear.focus = req.body.focus;
    if (req.body.status) cycleYear.status = req.body.status;

    saveDb(db);
    res.json({ message: `Jaar ${targetYear} bijgewerkt`, cycleYear });
  });

  // Integriteitskader & rapportages
  app.patch("/api/chairman/integrity", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.chairmanIntegrity = {
      ...(db.chairmanIntegrity || {}),
      ...req.body,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json({ message: "Integriteitskader bijgewerkt", integrity: db.chairmanIntegrity });
  });

  app.post("/api/chairman/integrity/reports", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { subject, resolution, status } = req.body;
    if (!subject) return res.status(400).json({ error: "Onderwerp melding is verplicht" });

    const db = getDb();
    if (!db.chairmanIntegrity) db.chairmanIntegrity = { reports: [] };
    if (!db.chairmanIntegrity.reports) db.chairmanIntegrity.reports = [];

    const newReport = {
      id: `int-rep-${Date.now()}`,
      date: new Date().toISOString().split("T")[0],
      subject,
      status: status || "in behandeling",
      resolution: resolution || ""
    };

    db.chairmanIntegrity.reports.unshift(newReport);
    saveDb(db);
    res.status(201).json({ message: "Integriteitsmelding vastgelegd", report: newReport });
  });

  // Inwonerssignalen & verbinding
  app.post("/api/chairman/signals", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { location, topic, source, status, followUp } = req.body;
    if (!topic || !location) return res.status(400).json({ error: "Locatie en onderwerp zijn verplicht" });

    const db = getDb();
    if (!db.chairmanNetwork) db.chairmanNetwork = { communitySignals: [], colleagueChairs: [] };
    if (!db.chairmanNetwork.communitySignals) db.chairmanNetwork.communitySignals = [];

    const newSignal = {
      id: `sig-${Date.now()}`,
      location,
      topic,
      source: source || "Inwonergesprek / Inloop",
      receivedDate: new Date().toISOString().split("T")[0],
      status: status || "nieuw",
      followUp: followUp || ""
    };

    db.chairmanNetwork.communitySignals.unshift(newSignal);
    saveDb(db);
    res.status(201).json({ message: "Inwonerssignaal geregistreerd", signal: newSignal });
  });

  app.patch("/api/chairman/signals/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const signal = (db.chairmanNetwork?.communitySignals || []).find((s: any) => s.id === req.params.id);
    if (!signal) return res.status(404).json({ error: "Signaal niet gevonden" });

    Object.assign(signal, req.body, { updatedAt: new Date().toISOString() });
    saveDb(db);
    res.json({ message: "Signaal bijgewerkt", signal });
  });

  app.delete("/api/chairman/signals/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (db.chairmanNetwork?.communitySignals) {
      db.chairmanNetwork.communitySignals = db.chairmanNetwork.communitySignals.filter((s: any) => s.id !== req.params.id);
      saveDb(db);
    }
    res.json({ message: "Signaal verwijderd" });
  });

  // Colleague Chairs (Collega-voorzitters Steenwijkerland) CRUD
  app.post("/api/chairman/colleague-chairs", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const { party, contactPerson, lastContact, notes, email, phone } = req.body;
    if (!party) return res.status(400).json({ error: "Partijnaam is verplicht" });

    const db = getDb();
    if (!db.chairmanNetwork) db.chairmanNetwork = { communitySignals: [], colleagueChairs: [] };
    if (!Array.isArray(db.chairmanNetwork.colleagueChairs)) db.chairmanNetwork.colleagueChairs = [];

    const newChair = {
      id: `chair-${Date.now()}`,
      party: String(party).trim(),
      contactPerson: contactPerson || "Voorzitter",
      lastContact: lastContact || new Date().toISOString().split("T")[0],
      notes: notes || "",
      email: email || "",
      phone: phone || ""
    };

    db.chairmanNetwork.colleagueChairs.push(newChair);
    saveDb(db);
    res.status(201).json({ message: "Collega-voorzitter toegevoegd", chair: newChair, colleagueChairs: db.chairmanNetwork.colleagueChairs });
  });

  app.patch("/api/chairman/colleague-chairs/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.chairmanNetwork?.colleagueChairs) return res.status(404).json({ error: "Geen contacten gevonden" });

    let chair = db.chairmanNetwork.colleagueChairs.find((c: any) => c.id === req.params.id);
    if (!chair) {
      // fallback by party if id not present
      chair = db.chairmanNetwork.colleagueChairs.find((c: any) => c.party === req.params.id);
    }
    if (!chair) return res.status(404).json({ error: "Collega-voorzitter niet gevonden" });

    const { party, contactPerson, lastContact, notes, email, phone } = req.body;
    if (party !== undefined) chair.party = party;
    if (contactPerson !== undefined) chair.contactPerson = contactPerson;
    if (lastContact !== undefined) chair.lastContact = lastContact;
    if (notes !== undefined) chair.notes = notes;
    if (email !== undefined) chair.email = email;
    if (phone !== undefined) chair.phone = phone;

    saveDb(db);
    res.json({ message: "Contactgegevens bijgewerkt", chair, colleagueChairs: db.chairmanNetwork.colleagueChairs });
  });

  app.delete("/api/chairman/colleague-chairs/:id", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (db.chairmanNetwork?.colleagueChairs) {
      db.chairmanNetwork.colleagueChairs = db.chairmanNetwork.colleagueChairs.filter((c: any) => (c.id || c.party) !== req.params.id);
      saveDb(db);
    }
    res.json({ message: "Collega-voorzitter verwijderd", colleagueChairs: db.chairmanNetwork?.colleagueChairs || [] });
  });

  // Export Chairman Dossier CSV
  app.get("/api/chairman/export/dossier", requireAuth, requireChairmanOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const interviews = db.chairmanFractieInterviews || [];

    const headers = ["ID", "Fractielid", "Functie", "Gespreksdatum", "Status", "Competenties", "Ondersteuningsbehoefte", "Verwachtingen", "Volgende_Afspraak", "Notities"];
    const rows = interviews.map((i: any) => [
      `"${i.id || ""}"`,
      `"${(i.politicianName || "").replace(/"/g, '""')}"`,
      `"${(i.roleTitle || "").replace(/"/g, '""')}"`,
      `"${i.interviewDate || ""}"`,
      `"${i.status || ""}"`,
      `"${(i.competencies || "").replace(/"/g, '""')}"`,
      `"${(i.supportNeeded || "").replace(/"/g, '""')}"`,
      `"${(i.expectations || "").replace(/"/g, '""')}"`,
      `"${i.nextReviewDate || ""}"`,
      `"${(i.notes || "").replace(/"/g, '""')}"`
    ].join(","));

    const csvContent = [headers.join(","), ...rows].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="voorzitter_fractiegesprekken_${new Date().toISOString().split("T")[0]}.csv"`);
    res.send(csvContent);
  });

  // Member Portal: Create Stripe Checkout Session for Pending Member
  app.post("/api/membership/create-checkout-session", requireAuth, async (req: any, res: any) => {
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const settings = db.membershipSettings || {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      productName: "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
      description: "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)",
    };

    const stripe = getStripe();
    const origin = resolveRequestOrigin(req);

    if (stripe) {
      try {
        const session = await stripe.checkout.sessions.create({
          line_items: [
            {
              price_data: {
                currency: (settings.currency || "eur").toLowerCase(),
                product_data: {
                  name: settings.productName || "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
                  description: settings.description || `Jaarlijkse contributie voor ${user.fullName || user.username}`,
                },
                unit_amount: Math.round((Number(settings.amount) || 12) * 100),
              },
              quantity: 1,
            },
          ],
          mode: "payment",
          customer_email: user.email && user.email.includes("@") ? user.email : undefined,
          client_reference_id: user.id,
          metadata: {
            userId: user.id,
            username: user.username,
            type: "membership_dues",
          },
          success_url: `${origin}/dashboard?payment_success=true&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/dashboard?payment_cancelled=true`,
        });

        user.stripeSessionId = session.id;
        saveDb(db);
        return res.json({ checkoutUrl: session.url, sessionId: session.id });
      } catch (err: any) {
        console.error("Fout bij aanmaken Stripe sessie voor lid:", err.message);
        return res.status(500).json({ error: "Fout bij initialiseren van Stripe: " + err.message });
      }
    } else {
      const simSessionId = `sim_session_${user.id}_${Date.now()}`;
      user.stripeSessionId = simSessionId;
      saveDb(db);
      return res.json({ 
        checkoutUrl: `/dashboard?payment_success=true&session_id=${simSessionId}&simulated=true`,
        sessionId: simSessionId
      });
    }
  });

  // Verify Checkout Session (Called from Frontend when redirected back from Stripe)
  app.get("/api/checkout/verify-session", async (req: any, res: any) => {
    const sessionId = req.query.sessionId as string;
    if (!sessionId) {
      return res.status(400).json({ error: "Geen sessie ID opgegeven" });
    }

    const db = getDb();
    const user = db.users.find((u: any) => u.stripeSessionId === sessionId || (sessionId.startsWith("sim_session_") && sessionId.includes(u.id)));
    if (!user) {
      return res.status(404).json({ error: "Gebruiker bij deze sessie niet gevonden" });
    }

    const stripe = getStripe();
    let isPaymentValid = false;
    let paymentAmount = db.membershipSettings?.amount || 12;

    if (sessionId.startsWith("sim_session_")) {
      isPaymentValid = true;
    } else if (stripe) {
      try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        if (session.payment_status === "paid") {
          isPaymentValid = true;
          if (session.amount_total) {
            paymentAmount = session.amount_total / 100;
          }
          if (session.customer) {
            user.stripeCustomerId = session.customer as string;
          }
        }
      } catch (err: any) {
        console.error("Fout bij ophalen Stripe sessie:", err.message);
      }
    }

    if (isPaymentValid) {
      user.billingStatus = "paid";
      user.paidAmount = paymentAmount;
      user.paidAt = new Date().toISOString();
      const nextYear = new Date();
      nextYear.setFullYear(nextYear.getFullYear() + 1);
      user.paidUntil = nextYear.toISOString();
      saveDb(db);

      const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: "30d" });
      const safeUser = getSafeUserWithMembership(user);
      return res.json({
        success: true,
        message: "Betaling succesvol geverifieerd! Uw account wordt conform ons partijreglement 24 uur na registratie geactiveerd als volwaardig lid.",
        user: safeUser,
        token
      });
    }

    return res.status(400).json({ error: "Betaling is nog niet voltooid of niet geldig." });
  });

  // Stripe Webhook Handler for asynchronous events
  app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), async (req: any, res: any) => {
    const stripe = getStripe();
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    let event: any;

    if (stripe && webhookSecret) {
      const sig = req.headers["stripe-signature"];
      try {
        event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
      } catch (err: any) {
        console.error("Webhook signature verification failed:", err.message);
        return res.status(400).send(`Webhook Error: ${err.message}`);
      }
    } else {
      try {
        event = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      } catch (e) {
        event = {};
      }
    }

    if (event?.type === "checkout.session.completed") {
      const session = event.data?.object;
      const userId = session?.client_reference_id || session?.metadata?.userId;
      if (userId) {
        const db = getDb();
        const user = db.users.find((u: any) => u.id === userId);
        if (user) {
          user.billingStatus = "paid";
          user.paidAmount = session.amount_total ? session.amount_total / 100 : (db.membershipSettings?.amount || 12);
          user.paidAt = new Date().toISOString();
          const nextYear = new Date();
          nextYear.setFullYear(nextYear.getFullYear() + 1);
          user.paidUntil = nextYear.toISOString();
          if (session.customer) user.stripeCustomerId = session.customer;
          saveDb(db);
          console.log(`Lidmaatschap succesvol geactiveerd voor ${user.username} via webhook.`);
        }
      }
    }

    res.json({ received: true });
  });

  app.patch("/api/admin/users/:id/status", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { isActive } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    user.isActive = isActive;
    saveVaultItem("users", user);
    res.json({ message: "Status bijgewerkt", user });
  });

  app.patch("/api/admin/users/:id/password", requireAuth, requireAdmin, async (req: any, res: any) => {
    const rawPassword = req.body?.newPassword;
    if (typeof rawPassword !== "string") {
      return res.status(400).json({ error: "Geef een geldig nieuw wachtwoord op." });
    }
    const trimmedPassword = rawPassword.trim();
    if (trimmedPassword.length < 6) {
      return res.status(400).json({ error: "Het nieuwe wachtwoord moet minimaal 6 tekens lang zijn." });
    }
    if (trimmedPassword.length > 128) {
      return res.status(400).json({ error: "Het nieuwe wachtwoord mag maximaal 128 tekens lang zijn." });
    }

    const db = getDb();
    const user = (db.users || []).find((u: any) => u.id === req.params.id);
    if (!user) {
      return res.status(404).json({ error: "Gebruiker niet gevonden" });
    }

    const callerRole = String(req.user?.role || "").toLowerCase().trim();
    const targetRole = String(user.role || "").toLowerCase().trim();
    if ((targetRole === "admin" || targetRole === "superadmin") && callerRole !== "admin" && callerRole !== "superadmin") {
      return res.status(403).json({ error: "Alleen een hoofdbeheerder mag het wachtwoord van een beheerder resetten." });
    }

    user.password = await bcrypt.hash(trimmedPassword, 10);
    user.failedLoginAttempts = 0;
    delete user.lockoutUntil;
    delete user.resetToken;
    delete user.resetPasswordToken;

    if (Array.isArray(db.passwordResetTokens) && db.passwordResetTokens.length > 0) {
      const beforeCount = db.passwordResetTokens.length;
      db.passwordResetTokens = db.passwordResetTokens.filter((t: any) => t.userId !== user.id);
      if (db.passwordResetTokens.length !== beforeCount) {
        saveDb(db);
      }
    }

    saveVaultItem("users", user);
    console.log(`[ADMIN PASSWORD RESET] Wachtwoord handmatig gereset voor ${user.username} door ${req.user?.username || "admin"}`);
    res.json({
      success: true,
      message: "Wachtwoord succesvol gereset",
      user: getSafeUserWithMembership(user),
    });
  });

  app.patch("/api/admin/users/:id/role", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    if (req.user.role !== 'admin' && req.user.role !== 'voorzitter') {
      return res.status(403).json({ error: "Alleen de beheerder kan gebruikersrollen toekennen." });
    }
    const { role, municipality } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    if (role !== undefined) {
      user.role = role;
      if (!isRoleEligibleForTwoFactor(role)) {
        user.twoFactorEnabled = false;
        delete user.twoFactorSecret;
        delete user.twoFactorPendingSecret;
        delete user.twoFactorRecoveryCodes;
        delete user.twoFactorEnabledAt;
        delete user.twoFactorLastUsedStep;
      }
    }
    if (municipality !== undefined) user.municipality = municipality;
    saveVaultItem("users", user);
    res.json({ message: "Rol bijgewerkt", user: getSafeUserWithMembership(user) });
  });

  app.post("/api/admin/users/:id/reset-2fa", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const targetUser = db.users.find((u: any) => String(u.id) === String(req.params.id));
    if (!targetUser) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const actorRole = String(req.user?.role || "").toLowerCase().trim();
    const targetRole = String(targetUser.role || "").toLowerCase().trim();
    const isTargetAdmin = targetRole === "admin" || targetRole === "superadmin";
    const isActorAdmin = actorRole === "admin" || actorRole === "superadmin";

    if (isTargetAdmin && !isActorAdmin && String(req.user?.id) !== String(targetUser.id)) {
      return res.status(403).json({
        error: "Alleen een beheerder (admin) kan 2FA van een andere beheerder resetten.",
      });
    }

    targetUser.twoFactorEnabled = false;
    delete targetUser.twoFactorSecret;
    delete targetUser.twoFactorPendingSecret;
    delete targetUser.twoFactorRecoveryCodes;
    delete targetUser.twoFactorEnabledAt;
    delete targetUser.twoFactorLastUsedStep;
    saveVaultItem("users", targetUser);
    console.log(`[ADMIN 2FA RESET] 2FA gereset voor ${targetUser.username} door ${req.user?.username || "admin"}`);
    res.json({
      success: true,
      message: `Tweestapsverificatie voor ${targetUser.fullName || targetUser.username} is gereset.`,
      user: getSafeUserWithMembership(targetUser),
    });
  });

  app.patch("/api/admin/users/:id/municipality", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const { municipality } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    user.municipality = municipality || "steenwijkerland";
    saveVaultItem("users", user);
    res.json({ message: "Gemeente bijgewerkt", user: getSafeUserWithMembership(user) });
  });

  app.patch("/api/admin/users/:id/newsletter", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const { newsletterSubscribed } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    user.newsletterSubscribed = Boolean(newsletterSubscribed);
    saveVaultItem("users", user);
    res.json({ message: "Nieuwsbriefstatus bijgewerkt", user: getSafeUserWithMembership(user) });
  });

  // Export all newsletter subscribers
  app.get("/api/admin/users/export-newsletter", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const format = (req.query.format as string) || "csv";
    
    // Select members who want the newsletter
    const subscribers = db.users.filter((u: any) => {
      const isSubscribed = u.newsletterSubscribed !== undefined ? Boolean(u.newsletterSubscribed) : true;
      return isSubscribed && u.isActive !== false;
    });

    if (format === "txt") {
      const emails = subscribers
        .map((u: any) => (u.email && u.email.trim()) || (u.username?.includes("@") ? u.username : `${u.username}@leden.onafhankelijksteenwijkerland.nl`))
        .filter(Boolean);

      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Content-Disposition", "attachment; filename=\"nieuwsbrief-leden-steenwijkerland.txt\"");
      return res.send(emails.join("\n"));
    }

    // CSV format with UTF-8 BOM for Microsoft Excel compatibility
    const csvHeader = "Volledige Naam,Aanhef,Gebruikersnaam,E-mailadres,Woonplaats,Rol,Status,Nieuwsbrief,Registratiedatum\r\n";
    const escapeCsv = (str: any) => `"${String(str || "").replace(/"/g, '""')}"`;
    
    const csvRows = subscribers.map((u: any) => {
      const email = (u.email && u.email.trim()) || (u.username?.includes("@") ? u.username : `${u.username}@leden.onafhankelijksteenwijkerland.nl`);
      return [
        escapeCsv(u.fullName || ""),
        escapeCsv(u.salutation || ""),
        escapeCsv(u.username || ""),
        escapeCsv(email),
        escapeCsv(u.city || ""),
        escapeCsv(u.role || "member"),
        escapeCsv(u.isActive ? "Actief" : "Inactief"),
        escapeCsv("Aangemeld"),
        escapeCsv(u.createdAt || "")
      ].join(",");
    }).join("\r\n");

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=\"nieuwsbrief-leden-steenwijkerland.csv\"");
    return res.send("\uFEFF" + csvHeader + csvRows);
  });

  // Helper: Get unsubscribe token
  function getUnsubscribeToken(email: string): string {
    return crypto.createHash("sha256").update(email.toLowerCase() + JWT_SECRET).digest("hex").substring(0, 24);
  }

  // Helper: Get all active newsletter recipients (both registered members and external subscribers)
  function getActiveNewsletterRecipients(db: any): Array<{ email: string; name: string; type: "member" | "external"; id?: string }> {
    const map = new Map<string, { email: string; name: string; type: "member" | "external"; id?: string }>();

    // 1. Members
    if (Array.isArray(db.users)) {
      db.users.forEach((u: any) => {
        const isSubscribed = u.newsletterSubscribed !== false && u.newsletterSubscribed !== "false" && u.newsletterSubscribed !== 0;
        if (isSubscribed && u.isActive !== false) {
          const rawEmail = (u.email && typeof u.email === "string" && u.email.trim()) || 
                           (u.username?.includes("@") ? u.username.trim() : "");
          if (rawEmail && rawEmail.includes("@")) {
            const lower = rawEmail.toLowerCase();
            map.set(lower, {
              email: rawEmail,
              name: u.fullName || u.username,
              type: "member",
              id: u.id
            });
          }
        }
      });
    }

    // 2. External subscribers
    if (Array.isArray(db.newsletterSubscribers)) {
      db.newsletterSubscribers.forEach((s: any) => {
        if (!s.unsubscribedAt && s.email && s.email.includes("@")) {
          const lower = s.email.trim().toLowerCase();
          if (!map.has(lower)) {
            map.set(lower, {
              email: s.email.trim(),
              name: s.name || "",
              type: "external",
              id: s.id
            });
          }
        }
      });
    }

    return Array.from(map.values());
  }

  // Public: Subscribe to newsletter
  app.post("/api/newsletter/subscribe", requireNewsletterEnabled, newsletterLimiter, async (req: any, res: any) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { email, name } = req.body || {};
    if (!email || typeof email !== "string" || !isValidEmailStrict(email)) {
      return res.status(400).json({ error: "Vul alstublieft een geldig e-mailadres in." });
    }

    const normalized = email.trim().toLowerCase();
    const cleanName = typeof name === "string" ? name.trim().slice(0, 120) : "";

    const dupGuard = checkDuplicateSubmissionFlood("newsletter", `${getClientIp(req)}:${normalized}`, 10 * 60 * 1000, 3);
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const db = getDb();
    let isNew = false;

    // If user exists, update their preference
    if (Array.isArray(db.users)) {
      db.users.forEach((u: any) => {
        const uEmail = (u.email || (u.username?.includes("@") ? u.username : "")).toLowerCase();
        if (uEmail === normalized) {
          u.newsletterSubscribed = true;
        }
      });
    }

    // External subscriber record
    if (!db.newsletterSubscribers) db.newsletterSubscribers = [];
    const existing = db.newsletterSubscribers.find((s: any) => s.email?.toLowerCase() === normalized);

    if (existing) {
      existing.unsubscribedAt = null;
      if (cleanName) existing.name = cleanName;
    } else {
      isNew = true;
      db.newsletterSubscribers.push({
        id: String(Date.now()),
        email: normalized,
        name: cleanName,
        createdAt: new Date().toISOString(),
        unsubscribedAt: null,
        unsubscribeToken: getUnsubscribeToken(normalized),
        source: "website"
      });
    }

    saveDb(db);
    return res.json({
      success: true,
      isNew,
      message: "Hartelijk dank! U bent succesvol aangemeld voor de nieuwsbrief van Onafhankelijk Steenwijkerland (OSL)."
    });
  });

  // Public: Unsubscribe from newsletter (POST)
  app.post("/api/newsletter/unsubscribe", requireNewsletterEnabled, (req: any, res: any) => {
    const { email, token } = req.body;
    if (!email || typeof email !== "string" || !email.includes("@")) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const normalized = email.trim().toLowerCase();
    const db = getDb();
    let modified = false;

    // Check token if provided
    const expectedToken = getUnsubscribeToken(normalized);
    if (token && token !== expectedToken) {
      const subWithToken = (db.newsletterSubscribers || []).find((s: any) => s.email?.toLowerCase() === normalized && s.unsubscribeToken === token);
      if (!subWithToken && token.length < 8) {
        return res.status(400).json({ error: "Ongeldige afmeldlink of token." });
      }
    }

    // 1. Update matching users
    if (Array.isArray(db.users)) {
      db.users.forEach((u: any) => {
        const uEmail = (u.email || (u.username?.includes("@") ? u.username : "")).toLowerCase();
        if (uEmail === normalized) {
          u.newsletterSubscribed = false;
          modified = true;
        }
      });
    }

    // 2. Update matching newsletterSubscribers
    if (!db.newsletterSubscribers) db.newsletterSubscribers = [];
    let foundSub = false;
    db.newsletterSubscribers.forEach((s: any) => {
      if (s.email?.toLowerCase() === normalized) {
        s.unsubscribedAt = new Date().toISOString();
        foundSub = true;
        modified = true;
      }
    });

    if (!foundSub) {
      db.newsletterSubscribers.push({
        id: String(Date.now()),
        email: normalized,
        name: "",
        createdAt: new Date().toISOString(),
        unsubscribedAt: new Date().toISOString(),
        unsubscribeToken: expectedToken,
        source: "unsubscribe"
      });
      modified = true;
    }

    if (modified) saveDb(db);

    return res.json({
      success: true,
      message: "U bent succesvol afgemeld voor de nieuwsbrief van Onafhankelijk Steenwijkerland (OSL)."
    });
  });

  // Public: Unsubscribe GET redirect
  app.get("/api/newsletter/unsubscribe", requireNewsletterEnabled, (req: any, res: any) => {
    const email = (req.query.email as string) || "";
    const token = (req.query.token as string) || "";
    return res.redirect(`/nieuwsbrief/afmelden?email=${encodeURIComponent(email)}&token=${encodeURIComponent(token)}`);
  });

  // Admin: Get newsletter subscribers
  app.get("/api/admin/newsletter/subscribers", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const activeRecipients = getActiveNewsletterRecipients(db);
    const externalSubscribers = (db.newsletterSubscribers || []).map((s: any) => ({
      id: s.id,
      email: s.email,
      name: s.name || "",
      createdAt: s.createdAt,
      unsubscribedAt: s.unsubscribedAt,
      isSubscribed: !s.unsubscribedAt,
      type: "external"
    }));

    const memberSubscribers = (db.users || []).filter((u: any) => {
      const email = (u.email && u.email.trim()) || (u.username?.includes("@") ? u.username : "");
      return Boolean(email);
    }).map((u: any) => ({
      id: u.id,
      email: (u.email && u.email.trim()) || u.username,
      name: u.fullName || u.username,
      createdAt: u.createdAt,
      isSubscribed: u.newsletterSubscribed !== false && u.isActive !== false,
      role: u.role || "member",
      type: "member"
    }));

    return res.json({
      totalActive: activeRecipients.length,
      activeRecipients,
      externalSubscribers,
      memberSubscribers
    });
  });

  // Admin: Add subscriber manually
  app.post("/api/admin/newsletter/subscribers", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const { email, name } = req.body;
    if (!email || typeof email !== "string" || !email.includes("@")) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const normalized = email.trim().toLowerCase();
    const db = getDb();
    if (!db.newsletterSubscribers) db.newsletterSubscribers = [];

    const existing = db.newsletterSubscribers.find((s: any) => s.email?.toLowerCase() === normalized);
    if (existing) {
      existing.unsubscribedAt = null;
      if (name) existing.name = name.trim();
    } else {
      db.newsletterSubscribers.push({
        id: String(Date.now()),
        email: normalized,
        name: name ? name.trim() : "",
        createdAt: new Date().toISOString(),
        unsubscribedAt: null,
        unsubscribeToken: getUnsubscribeToken(normalized),
        source: "admin_manual"
      });
    }

    saveDb(db);
    return res.json({ success: true, message: `Abonnee ${normalized} succesvol toegevoegd.` });
  });

  // Admin: Remove / Unsubscribe subscriber
  app.delete("/api/admin/newsletter/subscribers", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const email = req.body?.email || req.query?.email;
    if (!email) return res.status(400).json({ error: "E-mailadres is verplicht." });

    const normalized = String(email).trim().toLowerCase();
    const db = getDb();

    if (Array.isArray(db.users)) {
      db.users.forEach((u: any) => {
        const uEmail = (u.email || (u.username?.includes("@") ? u.username : "")).toLowerCase();
        if (uEmail === normalized) u.newsletterSubscribed = false;
      });
    }

    if (Array.isArray(db.newsletterSubscribers)) {
      db.newsletterSubscribers.forEach((s: any) => {
        if (s.email?.toLowerCase() === normalized) {
          s.unsubscribedAt = new Date().toISOString();
        }
      });
    }

    saveDb(db);
    return res.json({ success: true, message: `Abonnee ${normalized} afgemeld.` });
  });

  // Admin: Newsletter Mailings History & Drafts
  app.get("/api/admin/newsletter/history", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    return res.json(db.newsletters || []);
  });

  // Admin: Save Newsletter Draft
  app.post("/api/admin/newsletter/save", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const { id, subject, preheader, bannerUrl, introTitle, introText, ctaButtonText, ctaButtonUrl, ctaButtonColor, items } = req.body;
    if (!subject) return res.status(400).json({ error: "Onderwerp is verplicht." });

    const db = getDb();
    if (!db.newsletters) db.newsletters = [];

    const newsletterRecord = {
      id: id || String(Date.now()),
      subject: String(subject).trim(),
      preheader: preheader ? String(preheader).trim() : "",
      bannerUrl: bannerUrl || "",
      introTitle: introTitle ? String(introTitle).trim() : "",
      introText: introText || "",
      ctaButtonText: ctaButtonText || "",
      ctaButtonUrl: ctaButtonUrl || "",
      ctaButtonColor: ctaButtonColor || "#EAB308",
      items: Array.isArray(items) ? items : [],
      status: "draft",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const existingIdx = db.newsletters.findIndex((n: any) => n.id === newsletterRecord.id);
    if (existingIdx >= 0) {
      db.newsletters[existingIdx] = {
        ...db.newsletters[existingIdx],
        ...newsletterRecord,
        createdAt: db.newsletters[existingIdx].createdAt,
        updatedAt: new Date().toISOString()
      };
    } else {
      db.newsletters.unshift(newsletterRecord);
    }

    saveDb(db);
    return res.json({ success: true, newsletter: newsletterRecord, message: "Concept opgeslagen." });
  });

  // Admin: Delete Newsletter Draft or History
  app.delete("/api/admin/newsletter/:id", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.newsletters) db.newsletters = [];
    db.newsletters = db.newsletters.filter((n: any) => n.id !== req.params.id);
    saveDb(db);
    return res.json({ success: true, message: "Mailing verwijderd." });
  });

  // Admin: Preview Newsletter HTML
  app.post("/api/admin/newsletter/preview", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const { newsletter } = req.body;
    if (!newsletter) return res.status(400).json({ error: "Nieuwsbrief data ontbreekt." });

    const host = req.headers["x-forwarded-host"] || req.get("host") || "localhost:3000";
    const isLocal = host.includes("localhost") || host.includes("127.0.0.1");
    const protocol = isLocal ? "http" : "https";
    const baseUrl = `${protocol}://${host}`;

    const previewEmail = req.user.email || req.user.username || "lezer@onafhankelijksteenwijkerland.nl";
    const token = getUnsubscribeToken(previewEmail);
    const html = generateNewsletterHtml(newsletter, previewEmail, baseUrl, token);
    const text = generateNewsletterText(newsletter, previewEmail, baseUrl, token);

    return res.json({ html, text });
  });

  // Admin: Send Newsletter (Test or Live to All)
  app.post("/api/admin/newsletter/send", requireNewsletterEnabled, requireAuth, requireAdmin, async (req: any, res: any) => {
    const { newsletter, isTest, testEmail, testRecipient } = req.body;
    if (!newsletter || !newsletter.subject) {
      return res.status(400).json({ error: "Nieuwsbrief onderwerp en inhoud zijn verplicht." });
    }

    const db = getDb();
    const host = req.headers["x-forwarded-host"] || req.get("host") || "localhost:3000";
    const isLocal = host.includes("localhost") || host.includes("127.0.0.1");
    const protocol = isLocal ? "http" : "https";
    const baseUrl = `${protocol}://${host}`;
    const publicDir = path.join(process.cwd(), "public");

    if (isTest) {
      const candidateEmail = testEmail || testRecipient;
      const targetEmail = (candidateEmail && typeof candidateEmail === "string" && candidateEmail.includes("@"))
        ? candidateEmail.trim()
        : (req.user.email || req.user.username);

      if (!targetEmail || !targetEmail.includes("@")) {
        return res.status(400).json({ error: "Vul een geldig e-mailadres in voor de test e-mail." });
      }

      const testToken = getUnsubscribeToken(targetEmail);
      const testSubject = `[TEST] ${newsletter.subject}`;
      const dispatchPkg = prepareNewsletterForDispatch(newsletter, targetEmail, baseUrl, testToken, publicDir);
      const unsubscribeUrl = `${baseUrl.replace(/\/+$/, "")}/nieuwsbrief/afmelden?email=${encodeURIComponent(targetEmail)}&token=${encodeURIComponent(testToken)}`;

      const dispatchResult = await sendTransactionalEmail(
        targetEmail,
        testSubject,
        dispatchPkg.html,
        dispatchPkg.text,
        {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        },
        dispatchPkg.attachments
      );

      if (!dispatchResult.success) {
        return res.status(500).json({
          error: dispatchResult.simulated
            ? "SMTP-configuratie ontbreekt op deze server. Voeg SMTP_HOST, SMTP_USER en SMTP_PASS toe aan het .env bestand (/var/www/onafhankelijksteenwijkerland/.env) en herstart de server."
            : `Fout bij verzenden via SMTP-server (${process.env.SMTP_HOST || 'onbekend'}): ${dispatchResult.error}`
        });
      }

      return res.json({
        success: true,
        isTest: true,
        delivered: true,
        recipient: targetEmail,
        message: `Test e-mail succesvol verzonden naar ${targetEmail}!`
      });
    }

    // Live blast to all active recipients
    const recipients = getActiveNewsletterRecipients(db);
    if (recipients.length === 0) {
      return res.status(400).json({ error: "Er zijn momenteel geen actieve abonnees geregistreerd om de nieuwsbrief naar te verzenden." });
    }

    let sentCount = 0;
    for (const recipient of recipients) {
      const token = getUnsubscribeToken(recipient.email);
      const dispatchPkg = prepareNewsletterForDispatch(newsletter, recipient.email, baseUrl, token, publicDir);
      const unsubscribeUrl = `${baseUrl.replace(/\/+$/, "")}/nieuwsbrief/afmelden?email=${encodeURIComponent(recipient.email)}&token=${encodeURIComponent(token)}`;

      try {
        const sendRes = await sendTransactionalEmail(
          recipient.email,
          newsletter.subject,
          dispatchPkg.html,
          dispatchPkg.text,
          {
            "List-Unsubscribe": `<${unsubscribeUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
          },
          dispatchPkg.attachments
        );
        if (sendRes.success) {
          sentCount++;
        } else {
          console.error(`Fout bij verzenden naar ${recipient.email}:`, sendRes.error);
        }
      } catch (err: any) {
        console.error(`Fout bij verzenden naar ${recipient.email}:`, err.message);
      }
    }

    if (sentCount === 0) {
      return res.status(500).json({
        error: "Nieuwsbrief kon naar geen enkele abonnee verzonden worden. Controleer de SMTP-instellingen in .env en de serverlogs."
      });
    }

    // Save sent newsletter in archive
    if (!db.newsletters) db.newsletters = [];
    const newsletterRecord = {
      ...newsletter,
      id: newsletter.id || String(Date.now()),
      status: "sent",
      sentAt: new Date().toISOString(),
      recipientCount: recipients.length,
      sentCount,
      sentBy: req.user.username || "Admin"
    };

    const existingIdx = db.newsletters.findIndex((n: any) => n.id === newsletterRecord.id);
    if (existingIdx >= 0) {
      db.newsletters[existingIdx] = newsletterRecord;
    } else {
      db.newsletters.unshift(newsletterRecord);
    }
    saveDb(db);

    return res.json({
      success: true,
      recipientCount: recipients.length,
      sentCount,
      message: `Nieuwsbrief '${newsletter.subject}' is succesvol verzonden naar ${sentCount} van de ${recipients.length} abonnees!`
    });
  });

  // Admin: Check / Test SMTP Configuration
  app.get("/api/admin/system/smtp-status", requireAuth, requireAdmin, async (req: any, res: any) => {
    const host = process.env.SMTP_HOST || "";
    const user = process.env.SMTP_USER || "";
    const pass = process.env.SMTP_PASS || "";
    const port = process.env.SMTP_PORT || "587";

    if (!host || !user || !pass) {
      return res.json({
        configured: false,
        host: host || null,
        user: user || null,
        port,
        hasPass: !!pass,
        message: "SMTP is nog NIET volledig geconfigureerd in .env (host, user of pass ontbreekt)."
      });
    }

    const transporter = getEmailTransporter();
    if (!transporter) {
      return res.json({
        configured: false,
        message: "Kon geen e-mail transporter aanmaken."
      });
    }

    try {
      await transporter.verify();
      return res.json({
        configured: true,
        verified: true,
        host,
        user,
        port,
        message: `SMTP-verbinding met ${host}:${port} is succesvol geverifieerd!`
      });
    } catch (err: any) {
      return res.json({
        configured: true,
        verified: false,
        host,
        user,
        port,
        error: err.message,
        message: `SMTP-verbinding of authenticatie met ${host}:${port} is mislukt: ${err.message}`
      });
    }
  });

  // Helper to sanitize internal asset photos to modern lightweight WebP format and resolve cutout photo
  const sanitizeFractielidPhoto = (m: any) => {
    if (!m) return m;
    let img = m.imgUrl || m.img || "";
    if (img.startsWith("/assets/") && (img.endsWith(".png") || img.endsWith(".jpg"))) {
      img = img.replace(/\.(png|jpg)$/i, ".webp");
    }
    let cutout = m.cutoutImageUrl || m.photoNoBgUrl || "";
    if (!cutout) {
      const matchDefault = DEFAULT_FRACTIELEDEN.find(
        (df) =>
          String(df.id) === String(m.id) ||
          df.name.toLowerCase() === (m.name || "").toLowerCase()
      );
      if (matchDefault?.cutoutImageUrl) {
        cutout = matchDefault.cutoutImageUrl;
      }
    }
    let beloftes = m.beloftes;
    if (beloftes === undefined) {
      const matchDefault = DEFAULT_FRACTIELEDEN.find(
        (df) =>
          String(df.id) === String(m.id) ||
          df.name.toLowerCase() === (m.name || "").toLowerCase()
      );
      if (matchDefault?.beloftes) {
        beloftes = matchDefault.beloftes;
      }
    }
    return { ...m, imgUrl: img, img: img, cutoutImageUrl: cutout, beloftes };
  };

  // Public & Admin Routes - Fractieleden (Served from In-Memory Snapshot with CDN ETag & Cache-Control)
  app.get("/api/fractieleden", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    if (req.headers["if-none-match"] === snap.etag) {
      return res.status(304).end();
    }
    res.json(snap.fractieleden);
  });

  app.get("/api/fractieleden/:id", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    const lid = (snap.fractieleden || []).find((f: any) => String(f.id) === String(req.params.id));
    if (!lid) return res.status(404).json({ error: "Fractielid niet gevonden" });
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    res.json(lid);
  });

  // Helper to convert newly uploaded fractielid images to optimized WebP (max 1200px)
  const optimizeFractielidUploadToWebp = async (file?: Express.Multer.File): Promise<string | null> => {
    if (!file?.path) return null;
    const ext = path.extname(file.filename).toLowerCase();
    if (!/\.(png|jpe?g|webp)$/i.test(ext)) {
      syncFileAcrossUploadDirs(file.path);
      return `/uploads/fractieleden/${file.filename}`;
    }
    const sharp = await getSafeSharp();
    if (!sharp) {
      syncFileAcrossUploadDirs(file.path);
      return `/uploads/fractieleden/${file.filename}`;
    }
    try {
      const webpFilename = file.filename.replace(/\.(png|jpe?g|webp)$/i, ".webp");
      const targetPath = path.join(path.dirname(file.path), webpFilename);
      const tmpPath = `${targetPath}.tmp`;
      await sharp(file.path)
        .rotate()
        .resize({ width: 1200, withoutEnlargement: true })
        .webp({ quality: 82, alphaQuality: 92, effort: 5 })
        .toFile(tmpPath);
      if (targetPath !== file.path && fs.existsSync(file.path)) {
        try {
          fs.unlinkSync(file.path);
        } catch (_unlinkErr) {
          // Ignore cleanup error
        }
      }
      fs.renameSync(tmpPath, targetPath);
      syncFileAcrossUploadDirs(targetPath);
      return `/uploads/fractieleden/${webpFilename}`;
    } catch {
      syncFileAcrossUploadDirs(file.path);
      return `/uploads/fractieleden/${file.filename}`;
    }
  };

  const parseSafeJsonArray = (raw: any): any[] => {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === "string" && raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  };

  const sanitizeSafeVideoUrl = (raw?: any): string => {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed.slice(0, 500);
    if (/^https?:\/\//i.test(trimmed)) return trimmed.slice(0, 500);
    return "";
  };

  const sanitizeBeloftes = (raw: any) => {
    return parseSafeJsonArray(raw)
      .map((item: any) => ({
        title: typeof item?.title === "string" ? item.title.trim().slice(0, 200) : "",
        detail: typeof item?.detail === "string" ? item.detail.trim().slice(0, 400) : "",
      }))
      .filter((item) => item.title.length > 0)
      .slice(0, 3);
  };

  const sanitizeMonthlyResults = (raw: any) => {
    return parseSafeJsonArray(raw)
      .map((item: any, idx: number) => ({
        id:
          typeof item?.id === "string" && item.id.trim()
            ? item.id.trim().slice(0, 64)
            : `mr-${Date.now()}-${idx}`,
        title: typeof item?.title === "string" ? item.title.trim().slice(0, 220) : "",
        result: typeof item?.result === "string" ? item.result.trim().slice(0, 500) : "",
        videoId: typeof item?.videoId === "string" ? item.videoId.trim().slice(0, 64) : "",
        videoUrl: sanitizeSafeVideoUrl(item?.videoUrl),
        durationLabel:
          typeof item?.durationLabel === "string" && item.durationLabel.trim()
            ? item.durationLabel.trim().slice(0, 20)
            : "0:45",
      }))
      .filter((item) => item.title.length > 0)
      .slice(0, 12);
  };

  app.post(
    "/api/admin/fractieleden",
    requireAuth,
    requireAdmin,
    upload.fields([{ name: "img", maxCount: 1 }, { name: "cutout", maxCount: 1 }]),
    async (req: any, res: any) => {
      const db = getDb();
      const { name, firstName, role, type, bio, speerpunten, beloftes, monthlyResultsMonth, monthlyResults, email, facebook, instagram, linkedin } = req.body;
      const imgFile = req.files?.["img"]?.[0];
      const cutoutFile = req.files?.["cutout"]?.[0];
      const optimizedImgUrl = await optimizeFractielidUploadToWebp(imgFile);
      const optimizedCutoutUrl = await optimizeFractielidUploadToWebp(cutoutFile);
      const imgUrl = optimizedImgUrl || (req.body.imgUrl || "");
      const cutoutImageUrl = optimizedCutoutUrl || (req.body.cutoutImageUrl || "");
      const newLid = {
        id: Date.now().toString(),
        name,
        firstName,
        role,
        type,
        bio,
        speerpunten: speerpunten ? parseSafeJsonArray(speerpunten) : [],
        beloftes: beloftes !== undefined ? sanitizeBeloftes(beloftes) : [],
        monthlyResultsMonth:
          typeof monthlyResultsMonth === "string" ? monthlyResultsMonth.trim().slice(0, 80) : "",
        monthlyResults: monthlyResults !== undefined ? sanitizeMonthlyResults(monthlyResults) : [],
        email,
        socials: { facebook, instagram, linkedin },
        imgUrl,
        cutoutImageUrl,
      };
      if (!db.fractieleden) db.fractieleden = [];
      db.fractieleden.push(newLid);
      invalidateVideoThumbnailCache();
      saveDb(db);
      prebakeAllVideoThumbnails(db, true).catch(() => {});
      res.status(201).json(sanitizeFractielidPhoto(newLid));
    }
  );

  app.put(
    "/api/admin/fractieleden/:id",
    requireAuth,
    requireAdmin,
    upload.fields([{ name: "img", maxCount: 1 }, { name: "cutout", maxCount: 1 }]),
    async (req: any, res: any) => {
      const db = getDb();
      const idx = (db.fractieleden || []).findIndex((f: any) => String(f.id) === String(req.params.id));
      if (idx === -1) return res.status(404).json({ error: "Fractielid niet gevonden" });
      const current = db.fractieleden[idx];
      const { name, firstName, role, type, bio, speerpunten, beloftes, monthlyResultsMonth, monthlyResults, email, facebook, instagram, linkedin } = req.body;
      const imgFile = req.files?.["img"]?.[0];
      const cutoutFile = req.files?.["cutout"]?.[0];
      const optimizedImgUrl = await optimizeFractielidUploadToWebp(imgFile);
      const optimizedCutoutUrl = await optimizeFractielidUploadToWebp(cutoutFile);

      const imgUrl = optimizedImgUrl || (req.body.imgUrl !== undefined ? req.body.imgUrl : current.imgUrl);
      const cutoutImageUrl = optimizedCutoutUrl || (req.body.cutoutImageUrl !== undefined ? req.body.cutoutImageUrl : current.cutoutImageUrl);

      const updatedLid = {
        ...current,
        name: name !== undefined ? name : current.name,
        firstName: firstName !== undefined ? firstName : current.firstName,
        role: role !== undefined ? role : current.role,
        type: type !== undefined ? type : current.type,
        bio: bio !== undefined ? bio : current.bio,
        speerpunten: speerpunten !== undefined ? parseSafeJsonArray(speerpunten) : current.speerpunten,
        beloftes: beloftes !== undefined ? sanitizeBeloftes(beloftes) : current.beloftes,
        monthlyResultsMonth:
          monthlyResultsMonth !== undefined
            ? String(monthlyResultsMonth || "").trim().slice(0, 80)
            : current.monthlyResultsMonth,
        monthlyResults:
          monthlyResults !== undefined ? sanitizeMonthlyResults(monthlyResults) : current.monthlyResults,
        email: email !== undefined ? email : current.email,
        socials: {
          facebook: facebook !== undefined ? facebook : current.socials?.facebook,
          instagram: instagram !== undefined ? instagram : current.socials?.instagram,
          linkedin: linkedin !== undefined ? linkedin : current.socials?.linkedin,
        },
        imgUrl,
        cutoutImageUrl,
      };
      db.fractieleden[idx] = updatedLid;
      invalidateVideoThumbnailCache();
      saveDb(db);
      prebakeAllVideoThumbnails(db, true).catch(() => {});
      res.json(sanitizeFractielidPhoto(updatedLid));
    }
  );

  app.delete("/api/admin/fractieleden/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.fractieleden = db.fractieleden.filter((f: any) => f.id !== req.params.id);
    invalidateVideoThumbnailCache();
    saveDb(db);
    prebakeAllVideoThumbnails(db, true).catch(() => {});
    res.json({ message: "Verwijderd" });
  });

  // Admin: Link a registered user to a fractielid / burgerraadslid
  app.post("/api/admin/fractieleden/:id/link-user", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const lid = (db.fractieleden || []).find((f: any) => String(f.id) === String(req.params.id));
    if (!lid) return res.status(404).json({ error: "Fractielid niet gevonden" });

    // Safely parse body if sent as string or if body parser was bypassed
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }
    const { userId } = body || {};

    if (userId && userId !== "none") {
      const targetUser = (db.users || []).find((u: any) => String(u.id) === String(userId));
      if (!targetUser) return res.status(404).json({ error: "Gekozen gebruiker niet gevonden" });
      lid.linkedUserId = targetUser.id;
      lid.linkedUsername = targetUser.username;
    } else {
      lid.linkedUserId = null;
      lid.linkedUsername = null;
    }

    // Synchronize existing belafspraken for this fractielid
    if (db.belafspraken && Array.isArray(db.belafspraken)) {
      db.belafspraken.forEach((b: any) => {
        if (String(b.fractielidId) === String(lid.id)) {
          b.linkedUserId = lid.linkedUserId;
          b.linkedUsername = lid.linkedUsername;
        }
      });
    }

    saveDb(db);
    res.json({ success: true, message: "Koppeling succesvol opgeslagen", fractielid: lid });
  });

  // =================================================================
  // QR LOCATIES & STICKER BEHEER (Voor stellingen via QR-codes)
  // =================================================================

  // GET /api/qr-locations/public/:slug - Get public QR location info (no auth required)
  app.get("/api/qr-locations/public/:slug", (req: any, res: any) => {
    const db = getDb();
    const qrLocations = db.qrLocations || [];
    const location = qrLocations.find((l: any) => l.slug === req.params.slug || l.id === req.params.slug);
    if (!location) {
      return res.status(404).json({ error: "QR-locatie niet gevonden" });
    }
    res.json(location);
  });

  // GET /api/admin/qr-locations - List all QR locations
  app.get("/api/admin/qr-locations", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const qrLocations = db.qrLocations || [];
    const submissions = db.stellingSubmissions || [];

    // Calculate submissions count per location
    const listWithStats = qrLocations.map((loc: any) => {
      const locationSubmissions = submissions.filter((s: any) => s.qrLocationId === loc.id || s.qrLocationId === loc.slug);
      return {
        ...loc,
        submissionCount: locationSubmissions.length
      };
    });

    res.json(listWithStats);
  });

  // POST /api/admin/qr-locations - Create a new QR location
  app.post("/api/admin/qr-locations", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.qrLocations) db.qrLocations = [];

    const { name, stickerText, description, address, customSlug } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Naam van de locatie is verplicht." });
    }

    const baseSlug = (customSlug || name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

    let finalSlug = baseSlug || `loc-${Date.now()}`;
    // Check if slug exists
    let counter = 1;
    while (db.qrLocations.some((l: any) => l.slug === finalSlug)) {
      finalSlug = `${baseSlug}-${counter++}`;
    }

    const newLocation = {
      id: `qr_${Date.now()}`,
      name: name.trim(),
      slug: finalSlug,
      stickerText: (stickerText || "Scan en geef direct je mening").trim(),
      description: (description || "").trim(),
      address: (address || "").trim(),
      createdAt: new Date().toISOString()
    };

    db.qrLocations.push(newLocation);
    saveDb(db);

    res.status(201).json({ success: true, location: newLocation });
  });

  // PUT /api/admin/qr-locations/:id - Update QR location
  app.put("/api/admin/qr-locations/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.qrLocations) db.qrLocations = [];

    const index = db.qrLocations.findIndex((l: any) => l.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: "Locatie niet gevonden." });
    }

    const current = db.qrLocations[index];
    const { name, stickerText, description, address } = req.body;

    const updated = {
      ...current,
      name: name ? name.trim() : current.name,
      stickerText: stickerText !== undefined ? stickerText.trim() : current.stickerText,
      description: description !== undefined ? description.trim() : current.description,
      address: address !== undefined ? address.trim() : current.address,
      updatedAt: new Date().toISOString()
    };

    db.qrLocations[index] = updated;
    saveDb(db);

    res.json({ success: true, location: updated });
  });

  // DELETE /api/admin/qr-locations/:id - Delete QR location
  app.delete("/api/admin/qr-locations/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.qrLocations) db.qrLocations = [];

    db.qrLocations = db.qrLocations.filter((l: any) => l.id !== req.params.id);
    saveDb(db);

    res.json({ success: true, message: "QR Locatie verwijderd." });
  });

  // =================================================================
  // STELLINGEN & PEILINGEN (PWA & Anonieme QR-code Peilingen)
  // =================================================================

  // GET /api/stellingen - Get active stellingen for paid members OR anonymous QR location visitors
  app.get("/api/stellingen", (req: any, res: any) => {
    const db = getDb();
    const qrSlug = req.query.location as string | undefined;

    let user: any = null;
    let isAnonymousQr = false;
    let activeQrLocation: any = null;

    // Check if accessing via QR location
    if (qrSlug) {
      const qrLocations = db.qrLocations || [];
      activeQrLocation = qrLocations.find((l: any) => l.slug === qrSlug || l.id === qrSlug);
      if (activeQrLocation) {
        isAnonymousQr = true;
      }
    }

    // If not valid QR location, require authentication with paid dues
    if (!isAnonymousQr) {
      // Check auth manually from session/token since route is public-accessible with QR
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
          error: "Inloggen vereist",
          code: "AUTH_REQUIRED",
          message: "Log in met een account van Onafhankelijk Steenwijkerland (OSL) om mee te doen aan peilingen, of scan een QR-code op locatie."
        });
      }

      const token = authHeader.split(" ")[1];
      try {
        const decoded: any = jwt.verify(token, JWT_SECRET);
        user = (db.users || []).find((u: any) => u.id === decoded.id);
        if (!user) {
          return res.status(401).json({ error: "Gebruiker niet gevonden" });
        }
      } catch (err) {
        return res.status(401).json({ error: "Ongeldig of verlopen token" });
      }

      const memDetails = computeMembershipDetails(user);
      if (!memDetails.isFullMember) {
        if (memDetails.membershipState === 'pending_24h') {
          return res.status(403).json({
            error: "Lidmaatschap in verwerking (24-uurs verificatieperiode)",
            code: "MEMBERSHIP_PENDING_24H",
            message: `Conform partijreglement is een account pas 24 uur na registratie/afrekenen volwaardig lid met stemrecht. Uw toegang wordt over ${memDetails.hoursRemaining24h} uur automatisch actief.`,
            hoursRemaining: memDetails.hoursRemaining24h,
            activatedAt: memDetails.activatedAt
          });
        }
        return res.status(403).json({
          error: "Exclusief voor contributiebetalende leden",
          code: "MEMBERSHIP_DUES_REQUIRED",
          message: "Deze peilingen zijn exclusief voor leden van Onafhankelijk Steenwijkerland (OSL) waarvan de contributie is voldaan."
        });
      }
    }

    const allStellingen = db.stellingen || [];
    const submissions = db.stellingSubmissions || [];
    const now = new Date();
    const todayStr = now.toISOString().split("T")[0];

    // Filter stellingen according to access mode (PWA/Login vs QR Location) and date window
    const formattedList = allStellingen
      .filter((s: any) => {
        if (s.active === false) return false;

        // Check start date (vanaf wanneer)
        if (s.startDate && s.startDate > todayStr) {
          return false; // Not yet started
        }

        // Check deadline date (tot wanneer)
        if (s.deadlineDate && s.deadlineDate < todayStr) {
          return false; // Expired
        }

        // Location filtering
        if (isAnonymousQr && activeQrLocation) {
          // If targeted to specific locations, must match this location
          if (Array.isArray(s.targetLocations) && s.targetLocations.length > 0) {
            const matchesLocation = s.targetLocations.includes(activeQrLocation.id) || s.targetLocations.includes(activeQrLocation.slug);
            if (!matchesLocation) return false;
          }
        } else {
          // Member PWA / Web login: Show if showInPwaAndApp is true or targetLocations is empty
          if (s.showInPwaAndApp === false && Array.isArray(s.targetLocations) && s.targetLocations.length > 0) {
            return false;
          }
        }

        return true;
      })
      .map((s: any) => {
        const totalAnswers = submissions.filter((sub: any) =>
          sub.answers && sub.answers.some((a: any) => a.stellingId === s.id)
        ).length;

        const isDeadlinePassed = s.deadlineDate ? s.deadlineDate < todayStr : false;
        const isMaxReached = s.maxParticipants && s.maxParticipants > 0 ? totalAnswers >= s.maxParticipants : false;
        const isNotStarted = s.startDate ? s.startDate > todayStr : false;
        const isOpen = !isDeadlinePassed && !isMaxReached && !isNotStarted;

        return {
          ...s,
          totalAnswers,
          isDeadlinePassed,
          isMaxReached,
          isOpen
        };
      })
      // Only keep open ones for active polling (or if max reached, hide them from active deck)
      .filter((s: any) => s.isOpen);

    // Check if user already submitted and calculate unvoted stellingen
    let userSubmission = null;
    let unvotedStellingen = formattedList;
    let hasSubmittedAllActive = false;

    if (user) {
      userSubmission = submissions.find((sub: any) => sub.userId === user.id);
      if (userSubmission && Array.isArray(userSubmission.answers)) {
        const answeredIds = new Set(userSubmission.answers.map((a: any) => a.stellingId));
        unvotedStellingen = formattedList.filter((s: any) => !answeredIds.has(s.id));
        hasSubmittedAllActive = formattedList.length > 0 && unvotedStellingen.length === 0;
      }
    }

    res.json({
      stellingen: user ? unvotedStellingen : formattedList,
      totalActiveStellingenCount: formattedList.length,
      isAnonymousQr,
      activeQrLocation: activeQrLocation || null,
      hasSubmitted: !!userSubmission,
      hasSubmittedAllActive,
      userSubmission: userSubmission || null
    });
  });

  // GET /api/admin/stellingen/export-csv - Export stelling(en) results to CSV format
  app.get("/api/admin/stellingen/export-csv", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const stellingen = db.stellingen || [];
    const submissions = db.stellingSubmissions || [];
    const stellingId = req.query.stellingId as string | undefined;

    let targetStellingen = stellingen;
    if (stellingId) {
      targetStellingen = stellingen.filter((s: any) => s.id === stellingId);
      if (targetStellingen.length === 0) {
        return res.status(404).json({ error: "Stelling niet gevonden." });
      }
    }

    // Prepare CSV rows
    const csvRows: string[] = [];
    // Header
    csvRows.push([
      "Inzending ID",
      "Datum & Tijd",
      "Type Deelnemer",
      "QR Locatie / Kanaal",
      "Gebruikersnaam / Deelnemer",
      "Woonplaats",
      "Stelling ID",
      "Stelling Titel",
      "Categorie",
      "Type Vraag",
      "Gegeven Antwoord / Score",
      "Algemene Opmerking Fractie"
    ].map(col => `"${String(col).replace(/"/g, '""')}"`).join(";"));

    submissions.forEach((sub: any) => {
      const isAnon = !!sub.isAnonymous;
      const channel = sub.qrLocationName || (sub.isPWA ? "PWA App (Leden)" : "Website (Leden)");
      const participant = isAnon ? `Anoniem (${sub.qrLocationName || "QR"})` : (sub.fullName || sub.username || "Lid");
      const city = sub.city || "Steenwijkerland";
      const dateStr = sub.submittedAt ? new Date(sub.submittedAt).toLocaleString("nl-NL") : "";
      const feedback = sub.generalFeedback || "";

      if (Array.isArray(sub.answers)) {
        sub.answers.forEach((ans: any) => {
          const stellingObj = targetStellingen.find((s: any) => s.id === ans.stellingId);
          if (!stellingObj) return;

          let displayVal = "";
          if (ans.value === "eens" || ans.value === true) displayVal = "Eens";
          else if (ans.value === "oneens" || ans.value === false) displayVal = "Oneens";
          else displayVal = String(ans.value);

          csvRows.push([
            sub.id || "",
            dateStr,
            isAnon ? "QR Locatie (Anoniem)" : "Partijlid",
            channel,
            participant,
            city,
            stellingObj.id,
            stellingObj.title,
            stellingObj.category || "Algemeen",
            stellingObj.type === "scale" ? "Schaal 1-10" : "Tinder Swipe",
            displayVal,
            feedback
          ].map(col => `"${String(col).replace(/"/g, '""')}"`).join(";"));
        });
      }
    });

    const csvContent = "\uFEFF" + csvRows.join("\r\n"); // UTF-8 BOM for proper Excel rendering in Dutch
    const filename = stellingId 
      ? `stelling_${stellingId}_export_${new Date().toISOString().split("T")[0]}.csv`
      : `alle_stellingen_export_${new Date().toISOString().split("T")[0]}.csv`;

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    return res.send(csvContent);
  });

  // POST /api/stellingen/submit - Submit answers and optional fractie feedback (Supports member or anonymous QR)
  app.post("/api/stellingen/submit", (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingSubmissions) db.stellingSubmissions = [];

    const { answers, generalFeedback, isPWA, qrLocationSlug, qrLocationId } = req.body;

    if (!Array.isArray(answers) || answers.length === 0) {
      return res.status(400).json({ error: "Er zijn geen antwoorden verzonden." });
    }

    let user: any = null;
    let isAnonymous = false;
    let matchedLocation: any = null;

    // Check if submitted via a valid QR location
    const qrSlug = qrLocationSlug || qrLocationId;
    if (qrSlug) {
      const qrLocations = db.qrLocations || [];
      matchedLocation = qrLocations.find((l: any) => l.slug === qrSlug || l.id === qrSlug);
      if (matchedLocation) {
        isAnonymous = true;
      }
    }

    // If not anonymous QR submission, authenticate user & check paid dues
    if (!isAnonymous) {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
          error: "Inloggen vereist",
          code: "AUTH_REQUIRED",
          message: "Log in om uw stem uit te brengen of scan een QR-code op locatie."
        });
      }

      const token = authHeader.split(" ")[1];
      try {
        const decoded: any = jwt.verify(token, JWT_SECRET);
        user = (db.users || []).find((u: any) => u.id === decoded.id);
        if (!user) {
          return res.status(401).json({ error: "Gebruiker niet gevonden" });
        }
      } catch (err) {
        return res.status(401).json({ error: "Ongeldig of verlopen token" });
      }

      const memDetails = computeMembershipDetails(user);
      if (!memDetails.isFullMember) {
        if (memDetails.membershipState === 'pending_24h') {
          return res.status(403).json({
            error: "Lidmaatschap in verwerking (24-uurs verificatieperiode)",
            code: "MEMBERSHIP_PENDING_24H",
            message: `Conform partijreglement is een account pas 24 uur na registratie/afrekenen volwaardig lid met stemrecht. Uw toegang wordt over ${memDetails.hoursRemaining24h} uur automatisch actief.`,
            hoursRemaining: memDetails.hoursRemaining24h,
            activatedAt: memDetails.activatedAt
          });
        }
        return res.status(403).json({
          error: "Exclusief voor contributiebetalende leden",
          code: "MEMBERSHIP_DUES_REQUIRED",
          message: "Stemmen op fractiestellingen is exclusief voor volwaardige leden."
        });
      }
    }

    // Check max participants limit per stelling
    const submissions = db.stellingSubmissions;
    const stellingen = db.stellingen || [];
    answers.forEach((ans: any) => {
      const stellingObj = stellingen.find((s: any) => s.id === ans.stellingId);
      if (stellingObj && stellingObj.maxParticipants && stellingObj.maxParticipants > 0) {
        const currentCount = submissions.filter((sub: any) =>
          sub.answers && sub.answers.some((a: any) => a.stellingId === ans.stellingId)
        ).length;
        if (currentCount >= stellingObj.maxParticipants) {
          // Max reached, stelling is now closed
          stellingObj.isMaxReached = true;
        }
      }
    });

    let submissionRecord: any;

    if (isAnonymous) {
      submissionRecord = {
        id: `sub_qr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        isAnonymous: true,
        qrLocationId: matchedLocation.id,
        qrLocationName: matchedLocation.name,
        qrLocationSlug: matchedLocation.slug,
        fullName: `Anonieme bezoeker (${matchedLocation.name})`,
        city: "Steenwijkerland",
        answers: answers.map((a: any) => ({
          stellingId: a.stellingId,
          type: a.type || "swipe",
          value: a.value,
          answeredAt: a.answeredAt || new Date().toISOString()
        })),
        generalFeedback: (generalFeedback || "").trim(),
        submittedAt: new Date().toISOString(),
        isPWA: !!isPWA
      };
      db.stellingSubmissions.push(submissionRecord);
    } else {
      // Member submission - merge answers with previous submissions if any
      const existingIdx = db.stellingSubmissions.findIndex((s: any) => s.userId === user.id);
      let mergedAnswers = answers.map((a: any) => ({
        stellingId: a.stellingId,
        type: a.type || "swipe",
        value: a.value,
        answeredAt: a.answeredAt || new Date().toISOString()
      }));

      if (existingIdx >= 0) {
        const oldAnswers = db.stellingSubmissions[existingIdx].answers || [];
        const newIds = new Set(mergedAnswers.map((a: any) => a.stellingId));
        // Keep old answers for previous stellingen and add / update new ones
        mergedAnswers = [...oldAnswers.filter((a: any) => !newIds.has(a.stellingId)), ...mergedAnswers];
      }

      submissionRecord = {
        id: existingIdx >= 0 ? db.stellingSubmissions[existingIdx].id : `sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        userId: user.id,
        username: user.username,
        fullName: user.fullName || user.username,
        city: user.city || "Steenwijkerland",
        isAnonymous: false,
        answers: mergedAnswers,
        generalFeedback: (generalFeedback || (existingIdx >= 0 ? db.stellingSubmissions[existingIdx].generalFeedback : "") || "").trim(),
        submittedAt: new Date().toISOString(),
        isPWA: !!isPWA
      };

      if (existingIdx >= 0) {
        db.stellingSubmissions[existingIdx] = submissionRecord;
      } else {
        db.stellingSubmissions.push(submissionRecord);
      }
    }

    saveDb(db);

    res.json({
      success: true,
      message: "Hartelijk dank voor uw mening! Uw reactie en eventuele opmerkingen worden meegenomen in de voorbereiding van onze fractievergadering.",
      submission: submissionRecord
    });
  });

  // GET /api/admin/stellingen - Admin overview of all stellingen + submissions & detailed statistics
  app.get("/api/admin/stellingen", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const stellingen = db.stellingen || [];
    const submissions = db.stellingSubmissions || [];
    const qrLocations = db.qrLocations || [];

    const now = new Date();
    const todayStr = now.toISOString().split("T")[0];

    const perStelling: Record<string, any> = {};
    const perLocationCount: Record<string, number> = {};

    submissions.forEach((sub: any) => {
      if (sub.qrLocationName) {
        perLocationCount[sub.qrLocationName] = (perLocationCount[sub.qrLocationName] || 0) + 1;
      } else if (sub.isPWA) {
        perLocationCount["PWA App (Leden)"] = (perLocationCount["PWA App (Leden)"] || 0) + 1;
      } else {
        perLocationCount["Website Portaal (Leden)"] = (perLocationCount["Website Portaal (Leden)"] || 0) + 1;
      }
    });

    stellingen.forEach((s: any) => {
      const answersForThis = submissions
        .map((sub: any) => {
          const ans = sub.answers?.find((a: any) => a.stellingId === s.id);
          if (!ans) return null;
          return {
            ...ans,
            location: sub.qrLocationName || (sub.isPWA ? "PWA Leden" : "Website Leden")
          };
        })
        .filter(Boolean);

      const totalResponses = answersForThis.length;
      let eensCount = 0;
      let oneensCount = 0;
      const scaleDistribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 };
      let scaleSum = 0;
      let scaleCount = 0;

      const locationBreakdown: Record<string, { total: number; eens: number; oneens: number; avgScale: number; scaleSum: number; scaleCount: number }> = {};

      answersForThis.forEach((ans: any) => {
        const loc = ans.location || "Onbekend";
        if (!locationBreakdown[loc]) {
          locationBreakdown[loc] = { total: 0, eens: 0, oneens: 0, avgScale: 0, scaleSum: 0, scaleCount: 0 };
        }
        locationBreakdown[loc].total++;

        if (ans.value === "eens" || ans.value === true) {
          eensCount++;
          locationBreakdown[loc].eens++;
        } else if (ans.value === "oneens" || ans.value === false) {
          oneensCount++;
          locationBreakdown[loc].oneens++;
        } else if (typeof ans.value === "number") {
          const num = Math.min(10, Math.max(1, Math.round(ans.value)));
          scaleDistribution[num] = (scaleDistribution[num] || 0) + 1;
          scaleSum += num;
          scaleCount++;
          locationBreakdown[loc].scaleSum += num;
          locationBreakdown[loc].scaleCount++;
        }
      });

      // Calculate averages for location breakdown
      Object.keys(locationBreakdown).forEach((loc) => {
        const item = locationBreakdown[loc];
        item.avgScale = item.scaleCount > 0 ? Math.round((item.scaleSum / item.scaleCount) * 10) / 10 : 0;
      });

      const isNotStartedYet = s.startDate ? s.startDate > todayStr : false;
      const isDeadlinePassed = s.deadlineDate ? s.deadlineDate < todayStr : false;
      const isMaxReached = s.maxParticipants && s.maxParticipants > 0 ? totalResponses >= s.maxParticipants : false;

      perStelling[s.id] = {
        title: s.title,
        type: s.type,
        totalResponses,
        eensCount,
        oneensCount,
        eensPercentage: totalResponses > 0 && (eensCount + oneensCount > 0) ? Math.round((eensCount / (eensCount + oneensCount)) * 100) : 0,
        oneensPercentage: totalResponses > 0 && (eensCount + oneensCount > 0) ? Math.round((oneensCount / (eensCount + oneensCount)) * 100) : 0,
        scaleDistribution,
        scaleAverage: scaleCount > 0 ? Math.round((scaleSum / scaleCount) * 10) / 10 : 0,
        isNotStartedYet,
        isDeadlinePassed,
        isMaxReached,
        isOpen: !isDeadlinePassed && !isMaxReached && !isNotStartedYet && s.active !== false,
        locationBreakdown
      };
    });

    // Remarks collected from members & QR locations
    const remarks = submissions
      .filter((sub: any) => sub.generalFeedback && sub.generalFeedback.trim().length > 0)
      .map((sub: any) => ({
        id: sub.id,
        userId: sub.userId,
        fullName: sub.fullName,
        city: sub.city,
        isAnonymous: !!sub.isAnonymous,
        qrLocationName: sub.qrLocationName,
        generalFeedback: sub.generalFeedback,
        submittedAt: sub.submittedAt,
        isPWA: sub.isPWA
      }));

    res.json({
      stellingen,
      qrLocations,
      submissions,
      stats: {
        totalSubmissions: submissions.length,
        totalParticipants: new Set(submissions.filter((s: any) => !s.isAnonymous).map((s: any) => s.userId)).size,
        totalAnonymous: submissions.filter((s: any) => s.isAnonymous).length,
        perLocationCount,
        perStelling,
        remarks
      }
    });
  });

  // POST /api/admin/stellingen - Create a new stelling
  app.post("/api/admin/stellingen", requireAuth, requireAdmin, upload.single("stellingImage"), (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingen) db.stellingen = [];

    const {
      title,
      category,
      description,
      type,
      scaleMinLabel,
      scaleMaxLabel,
      startDate,
      deadlineDate,
      maxParticipants,
      targetLocations,
      showInPwaAndApp,
      active
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: "Titel van de stelling is verplicht." });
    }

    const imageUrl = req.file ? `/uploads/stellingen/${req.file.filename}` : (req.body.imageUrl || "/assets/stemmen.jpg");

    let parsedLocations: string[] = [];
    if (Array.isArray(targetLocations)) {
      parsedLocations = targetLocations;
    } else if (typeof targetLocations === "string") {
      try {
        parsedLocations = JSON.parse(targetLocations);
      } catch {
        parsedLocations = targetLocations.split(",").map((s) => s.trim()).filter(Boolean);
      }
    }

    const newStelling = {
      id: `stelling_${Date.now()}`,
      title: title.trim(),
      category: (category || "Algemeen").trim(),
      description: (description || "").trim(),
      imageUrl,
      type: type === "scale" ? "scale" : "swipe",
      scaleMinLabel: (scaleMinLabel || "1 - Helemaal oneens").trim(),
      scaleMaxLabel: (scaleMaxLabel || "10 - Volledig mee eens").trim(),
      startDate: startDate || "",
      deadlineDate: deadlineDate || "",
      maxParticipants: maxParticipants ? parseInt(maxParticipants, 10) : undefined,
      targetLocations: parsedLocations,
      showInPwaAndApp: showInPwaAndApp === "false" || showInPwaAndApp === false ? false : true,
      active: active === "false" || active === false ? false : true,
      createdAt: new Date().toISOString(),
      createdBy: req.user.username || "Admin"
    };

    db.stellingen.unshift(newStelling);
    saveDb(db);

    res.status(201).json({ success: true, stelling: newStelling });
  });

  // PUT /api/admin/stellingen/:id - Update an existing stelling
  app.put("/api/admin/stellingen/:id", requireAuth, requireAdmin, upload.single("stellingImage"), (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingen) db.stellingen = [];

    const index = db.stellingen.findIndex((s: any) => s.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: "Stelling niet gevonden." });
    }

    const current = db.stellingen[index];
    const {
      title,
      category,
      description,
      type,
      scaleMinLabel,
      scaleMaxLabel,
      startDate,
      deadlineDate,
      maxParticipants,
      targetLocations,
      showInPwaAndApp,
      active
    } = req.body;

    const imageUrl = req.file ? `/uploads/stellingen/${req.file.filename}` : (req.body.imageUrl || current.imageUrl);

    let parsedLocations: string[] = current.targetLocations || [];
    if (targetLocations !== undefined) {
      if (Array.isArray(targetLocations)) {
        parsedLocations = targetLocations;
      } else if (typeof targetLocations === "string") {
        try {
          parsedLocations = JSON.parse(targetLocations);
        } catch {
          parsedLocations = targetLocations.split(",").map((s) => s.trim()).filter(Boolean);
        }
      }
    }

    const updated = {
      ...current,
      title: title ? title.trim() : current.title,
      category: category ? category.trim() : current.category,
      description: description !== undefined ? description.trim() : current.description,
      imageUrl,
      type: type === "scale" ? "scale" : "swipe",
      scaleMinLabel: scaleMinLabel !== undefined ? scaleMinLabel.trim() : current.scaleMinLabel,
      scaleMaxLabel: scaleMaxLabel !== undefined ? scaleMaxLabel.trim() : current.scaleMaxLabel,
      startDate: startDate !== undefined ? startDate : current.startDate,
      deadlineDate: deadlineDate !== undefined ? deadlineDate : current.deadlineDate,
      maxParticipants: maxParticipants !== undefined && maxParticipants !== "" ? parseInt(maxParticipants, 10) : undefined,
      targetLocations: parsedLocations,
      showInPwaAndApp: showInPwaAndApp !== undefined ? (showInPwaAndApp === "true" || showInPwaAndApp === true) : current.showInPwaAndApp !== false,
      active: active === "false" || active === false ? false : true,
      updatedAt: new Date().toISOString()
    };

    db.stellingen[index] = updated;
    saveDb(db);

    res.json({ success: true, stelling: updated });
  });

  // DELETE /api/admin/stellingen/:id - Delete a stelling
  app.delete("/api/admin/stellingen/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingen) db.stellingen = [];

    db.stellingen = db.stellingen.filter((s: any) => s.id !== req.params.id);
    saveDb(db);

    res.json({ success: true, message: "Stelling verwijderd." });
  });

  // DELETE /api/admin/stellingen/submissions/:id - Delete a single submission (if needed)
  app.delete("/api/admin/stellingen/submissions/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingSubmissions) db.stellingSubmissions = [];

    db.stellingSubmissions = db.stellingSubmissions.filter((s: any) => s.id !== req.params.id);
    saveDb(db);

    res.json({ success: true, message: "Inzending verwijderd." });
  });

  // Default standpunt-koppelingen voor de standaard seed-video's wanneer nog niet handmatig ingesteld of ontkoppeld
  const DEFAULT_VIDEO_STANDPUNTEN: Record<string, { hoofdstukNr: number; standpuntNr: number; standpuntTitel: string }> = {
    "1001": { hoofdstukNr: 5, standpuntNr: 3, standpuntTitel: "Meer betaalbare koopwoningen" },
    "1002": { hoofdstukNr: 6, standpuntNr: 1, standpuntTitel: "Betere bereikbaarheid en doorstroming" },
    "1003": { hoofdstukNr: 6, standpuntNr: 4, standpuntTitel: "Geen betaald parkeren Weerribben-Wieden" },
    "1004": { hoofdstukNr: 7, standpuntNr: 1, standpuntTitel: "Lagere lokale lasten voor inwoners en ondernemers" },
    "1005": { hoofdstukNr: 1, standpuntNr: 6, standpuntTitel: "Lokale autonomie herstellen" },
    "1006": { hoofdstukNr: 8, standpuntNr: 11, standpuntTitel: "Sterke lokale sportverenigingen" },
    "1007": { hoofdstukNr: 6, standpuntNr: 13, standpuntTitel: "Lokale knelpunten oplossen" },
    "1008": { hoofdstukNr: 1, standpuntNr: 12, standpuntTitel: "Verantwoordelijke financiën" },
    "1009": { hoofdstukNr: 4, standpuntNr: 7, standpuntTitel: "Ondersteuning van lokale verenigingen" },
    "1010": { hoofdstukNr: 8, standpuntNr: 5, standpuntTitel: "Regie terug in de jeugdzorg" },
  };

  // Public & Admin Routes - Videos (Served from In-Memory Snapshot with Static Pre-Baked Thumbnails)
  app.get("/api/videos", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    let videos = snap.videos || [];

    if (req.query.memberId) {
      const mId = String(req.query.memberId).toLowerCase();
      videos = videos.filter((v: any) =>
        (v.fractieledenIds && v.fractieledenIds.some((id: any) => String(id).toLowerCase() === mId)) ||
        (v.personId && String(v.personId).toLowerCase() === mId)
      );
    }
    if (req.query.wijkSlug) videos = videos.filter((v: any) => v.wijkSlug === req.query.wijkSlug);
    if (req.query.hoofdstukNr) videos = videos.filter((v: any) => Number(v.hoofdstukNr) === Number(req.query.hoofdstukNr));
    if (req.query.standpuntNr) videos = videos.filter((v: any) => Number(v.standpuntNr) === Number(req.query.standpuntNr));

    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    res.json(videos);
  });

  // Pre-baked & cached thumbnail endpoint for saved videos (supports WebP & JPEG with Cloudflare Edge caching)
  app.get([
    "/api/videos/:id/thumbnail.jpg",
    "/api/videos/:id/thumbnail.webp",
    "/api/videos/:id/thumbnail.png",
    "/api/videos/:id/thumbnail",
    "/api/videos/:id/poster.jpg",
    "/api/videos/:id/poster"
  ], async (req, res) => {
    try {
      const db = getDb();
      const video = (db.videos || []).find((v: any) => String(v.id) === String(req.params.id));
      const queryPersonId = (req.query.personId || req.query.memberId) as string;
      const queryTitle = req.query.title as string;
      const queryWijk = req.query.wijk as string;
      const wantsWebp = req.path.endsWith(".webp") || (req.headers.accept && req.headers.accept.includes("image/webp") && !req.path.endsWith(".jpg"));
      const format: "webp" | "jpeg" = wantsWebp ? "webp" : "jpeg";

      if (!video) {
        const fallbackBuf = await generateVideoThumbnailBuffer(
          {
            title: queryTitle || "het raadsvoorstel",
            category: "Raadsdebat",
            personId: queryPersonId,
            wijkSlug: queryWijk,
          },
          db,
          format
        );
        res.setHeader("Content-Type", format === "webp" ? "image/webp" : "image/jpeg");
        res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400");
        return res.send(fallbackBuf);
      }

      const targetVideo = {
        ...video,
        personId: queryPersonId || video.personId,
        title: queryTitle || video.title,
        wijkSlug: queryWijk || video.wijkSlug,
      };

      const buffer = await generateVideoThumbnailBuffer(targetVideo, db, format);
      res.setHeader("Content-Type", format === "webp" ? "image/webp" : "image/jpeg");
      res.setHeader(
        "Cache-Control",
        req.query.v
          ? "public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable"
          : "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400"
      );
      return res.send(buffer);
    } catch (err: any) {
      console.error("[VIDEO THUMBNAIL GET ERROR]:", err);
      res.status(500).send("Fout bij genereren van video thumbnail");
    }
  });

  // Dynamisch gegenereerde preview thumbnail op basis van query params (voor admin live preview & 45s korte video's)
  app.get("/api/thumbnail/video/compose", async (req, res) => {
    try {
      const db = getDb();
      const title = (req.query.title as string) || "het raadsvoorstel";
      const wijkSlug = (req.query.wijk as string) || "";
      const personId = (req.query.personId || req.query.memberId as string) || "";
      const category = (req.query.category as string) || "Raadsdebat";
      const format = req.query.format === "webp" ? "webp" : "jpeg";
      const allowCache = req.query.cache === "1" || Boolean(req.query.v);

      const buffer = await generateVideoThumbnailBuffer(
        {
          title,
          category,
          wijkSlug,
          personId,
        },
        db,
        format
      );

      res.setHeader("Content-Type", format === "webp" ? "image/webp" : "image/jpeg");
      if (allowCache) {
        res.setHeader("Cache-Control", "public, max-age=3600");
      } else {
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        res.setHeader("Pragma", "no-cache");
      }
      return res.send(buffer);
    } catch (err: any) {
      console.error("[VIDEO THUMBNAIL COMPOSE ERROR]:", err);
      res.status(500).send("Fout bij samenstellen van thumbnail preview");
    }
  });

  // Chunked upload for large video files (supports up to 600 MB reliably across Cloud Run / proxies)
  app.post(
    "/api/admin/videos/chunk-upload",
    requireAuth,
    requireBoardOrAdmin,
    (req: any, res: any, next: any) => {
      uploadChunkMulter.single("chunk")(req, res, (err: any) => {
        if (err) {
          console.error("[VIDEO CHUNK MULTER ERROR]:", err);
          return res.status(400).json({ error: "Fout bij uploaden videodeel: " + (err.message || String(err)) });
        }
        next();
      });
    },
    async (req: any, res: any) => {
      try {
        const uploadId = req.body.uploadId || (req.headers["x-upload-id"] as string);
        const chunkIndex = parseInt(req.body.chunkIndex || (req.headers["x-chunk-index"] as string) || "0", 10);
        const totalChunks = parseInt(req.body.totalChunks || (req.headers["x-total-chunks"] as string) || "1", 10);
        const rawFileName = req.body.fileName || (req.headers["x-file-name"] as string) || "video.mp4";

        if (!uploadId) {
          return res.status(400).json({ error: "uploadId is verplicht" });
        }

        const cleanId = String(uploadId).replace(/[^a-zA-Z0-9_-]/g, "_");
        const tempDir = path.join(process.cwd(), "data/temp_chunks", cleanId);

        if (!fs.existsSync(tempDir)) {
          return res.status(400).json({ error: "Chunk directory niet gevonden" });
        }

        // Check how many chunks are present
        const chunkFiles = fs.readdirSync(tempDir).filter((f) => f.startsWith("chunk_") && f.endsWith(".part"));

        if (chunkFiles.length < totalChunks) {
          return res.json({
            success: true,
            isComplete: false,
            receivedChunks: chunkFiles.length,
            totalChunks,
            chunkIndex,
          });
        }

        // Verify all parts from 0 to totalChunks - 1 are present
        for (let i = 0; i < totalChunks; i++) {
          const expectedFile = path.join(tempDir, `chunk_${String(i).padStart(6, "0")}.part`);
          if (!fs.existsSync(expectedFile)) {
            return res.json({
              success: true,
              isComplete: false,
              receivedChunks: chunkFiles.length,
              totalChunks,
              chunkIndex,
            });
          }
        }

        // All chunks are present! Merge them into the videos upload directory
        const videosDir = path.join(process.cwd(), "public/uploads/videos");
        if (!fs.existsSync(videosDir)) {
          fs.mkdirSync(videosDir, { recursive: true, mode: 0o755 });
        }

        let cleanExt = path.extname(rawFileName) || ".mp4";
        try {
          cleanExt = path.extname(decodeURIComponent(rawFileName)) || cleanExt;
        } catch (_decodeErr) {
          // ignore decode error and keep fallback cleanExt
        }
        if (!cleanExt.startsWith(".")) cleanExt = `.${cleanExt}`;

        const uniqueFilename = `video-${Date.now()}-${Math.round(Math.random() * 1e6)}${cleanExt}`;
        const finalFilePath = path.join(videosDir, uniqueFilename);
        const writeStream = fs.createWriteStream(finalFilePath);

        for (let i = 0; i < totalChunks; i++) {
          const partPath = path.join(tempDir, `chunk_${String(i).padStart(6, "0")}.part`);
          await new Promise<void>((resolve, reject) => {
            const readStream = fs.createReadStream(partPath);
            readStream.pipe(writeStream, { end: false });
            readStream.on("end", resolve);
            readStream.on("error", reject);
          });
        }
        await new Promise<void>((resolve, reject) => {
          writeStream.end();
          writeStream.on("finish", resolve);
          writeStream.on("error", reject);
        });

        // Mirror to dist and enforce permissions
        syncFileAcrossUploadDirs(`public/uploads/videos/${uniqueFilename}`);

        // Cleanup temp directory
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (_cleanupErr) {
          // ignore cleanup error
        }

        const videoUrl = `/uploads/videos/${uniqueFilename}`;
        return res.json({
          success: true,
          isComplete: true,
          videoUrl,
          filename: uniqueFilename,
        });
      } catch (error: any) {
        console.error("[VIDEO CHUNK MERGE ERROR]:", error);
        return res.status(500).json({ error: "Fout bij samenvoegen van videobestand: " + (error?.message || String(error)) });
      }
    }
  );

  app.post(
    "/api/admin/videos",
    requireAuth,
    requireBoardOrAdmin,
    (req: any, res: any, next: any) => {
      upload.fields([{ name: 'video', maxCount: 1 }, { name: 'thumbnail', maxCount: 1 }])(req, res, (err: any) => {
        if (err) {
          console.error("[VIDEO UPLOAD MULTER ERROR]", err);
          if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({
              error: "Het geüploade bestand is te groot (limiet van 600 MB). Gebruik voor grotere video's een YouTube of Vimeo link."
            });
          }
          return res.status(400).json({ error: `Uploadfout: ${err.message || 'Onbekende fout bij verwerken van bestand'}` });
        }
        next();
      });
    },
    (req: any, res: any) => {
      try {
        const db = getDb();
        if (!db.videos) db.videos = [];
        const { title, category, date, fractieledenIds, wijkSlug, burgerraadslidTitle, description, hoofdstukNr, standpuntNr, standpuntTitel } = req.body;
        let parsedIds: string[] = [];
        if (fractieledenIds) {
          try {
            parsedIds = typeof fractieledenIds === "string" ? JSON.parse(fractieledenIds) : fractieledenIds;
          } catch {
            parsedIds = Array.isArray(fractieledenIds) ? fractieledenIds : [fractieledenIds];
          }
        }
        if (!Array.isArray(parsedIds)) {
          parsedIds = [parsedIds].filter(Boolean);
        }

        // Controleer of de video aan een burgerraadslid is gekoppeld
        const linkedMembers = (db.fractieleden || []).filter((f: any) => parsedIds.map(String).includes(String(f.id)));
        const hasBurgerraadslid = linkedMembers.some((f: any) =>
          f.type?.toLowerCase() === "burgerraadslid" || f.role?.toLowerCase().includes("burgerraadslid")
        );

        const effectiveTitle = (title || burgerraadslidTitle || "").trim();
        if (hasBurgerraadslid && !effectiveTitle) {
          return res.status(400).json({
            error: "Een titel is verplicht wanneer de video aan een burgerraadslid is gekoppeld."
          });
        }

        const videoFile = req.files?.video?.[0];
        const thumbFile = req.files?.thumbnail?.[0];

        const videoUrl = videoFile ? `/uploads/videos/${videoFile.filename}` : (req.body.videoUrl ? String(req.body.videoUrl).trim() : "");
        let thumbnailUrl = thumbFile ? `/uploads/videos/${thumbFile.filename}` : (req.body.thumbnailUrl ? String(req.body.thumbnailUrl).trim() : null);

        if (!videoUrl) {
          return res.status(400).json({
            error: "Een video URL (YouTube, Vimeo, directe MP4 link) of een geüpload videobestand is verplicht."
          });
        }

        const videoId = Date.now().toString();
        // Als er geen expliciete thumbnail is meegegeven, stel automatisch de dynamische thumbnail in
        if (!thumbnailUrl) {
          thumbnailUrl = `/api/videos/${videoId}/thumbnail.jpg`;
        }

        const newVideo = {
          id: videoId,
          title: effectiveTitle || "Videobijdrage",
          burgerraadslidTitle: burgerraadslidTitle?.trim() || effectiveTitle || "",
          description: description ? String(description).trim() : "",
          category: category || "Algemeen",
          date: date || new Date().toISOString().slice(0, 10),
          videoUrl,
          thumbnailUrl,
          fractieledenIds: parsedIds,
          wijkSlug: wijkSlug || null,
          hoofdstukNr: (hoofdstukNr !== undefined && hoofdstukNr !== null && hoofdstukNr !== "") ? parseInt(hoofdstukNr, 10) : null,
          standpuntNr: (standpuntNr !== undefined && standpuntNr !== null && standpuntNr !== "") ? parseInt(standpuntNr, 10) : null,
          standpuntTitel: standpuntTitel ? String(standpuntTitel).trim() : null
        };
        db.videos.push(newVideo);
        invalidateVideoThumbnailCache(videoId);
        saveDb(db);
        prebakeVideoThumbnailToDisk(newVideo, db, true).catch(() => {});
        return res.status(201).json(newVideo);
      } catch (err: any) {
        console.error("[POST /api/admin/videos ERROR]", err);
        return res.status(500).json({ error: "Fout bij opslaan van video: " + (err?.message || "Serverfout") });
      }
    }
  );

  app.put(
    "/api/admin/videos/:id",
    requireAuth,
    requireBoardOrAdmin,
    (req: any, res: any, next: any) => {
      upload.fields([{ name: "video", maxCount: 1 }, { name: "thumbnail", maxCount: 1 }])(req, res, (err: any) => {
        if (err) {
          console.error("[VIDEO UPDATE MULTER ERROR]", err);
          if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({
              error: "Het geüploade bestand is te groot (limiet van 600 MB). Gebruik voor grotere video\x27s een YouTube of Vimeo link."
            });
          }
          return res.status(400).json({ error: `Uploadfout: ${err.message || "Onbekende fout bij verwerken van bestand"}` });
        }
        next();
      });
    },
    (req: any, res: any) => {
      try {
        const db = getDb();
        if (!db.videos) db.videos = [];
        const index = db.videos.findIndex((v: any) => String(v.id) === String(req.params.id));
        if (index === -1) {
          return res.status(404).json({ error: "Video niet gevonden" });
        }

        const existingVideo = db.videos[index];
        const { title, category, date, fractieledenIds, wijkSlug, burgerraadslidTitle, description, hoofdstukNr, standpuntNr, standpuntTitel } = req.body;

        let parsedIds: string[] = existingVideo.fractieledenIds || [];
        if (fractieledenIds !== undefined) {
          try {
            parsedIds = typeof fractieledenIds === "string" ? JSON.parse(fractieledenIds) : fractieledenIds;
          } catch {
            parsedIds = Array.isArray(fractieledenIds) ? fractieledenIds : [fractieledenIds];
          }
        }
        if (!Array.isArray(parsedIds)) {
          parsedIds = [parsedIds].filter(Boolean);
        }

        const videoFile = req.files?.video?.[0];
        const thumbFile = req.files?.thumbnail?.[0];

        const videoUrl = videoFile ? `/uploads/videos/${videoFile.filename}` : (req.body.videoUrl !== undefined ? String(req.body.videoUrl).trim() : existingVideo.videoUrl);
        let thumbnailUrl = thumbFile ? `/uploads/videos/${thumbFile.filename}` : (req.body.thumbnailUrl !== undefined ? String(req.body.thumbnailUrl).trim() : existingVideo.thumbnailUrl);

        if (!thumbnailUrl || thumbnailUrl.includes("/thumbnail.jpg") || thumbnailUrl.includes("/uploads/thumbnails/video-") || thumbnailUrl.includes("ytimg")) {
          thumbnailUrl = `/uploads/thumbnails/video-${req.params.id}.webp`;
        }

        const updatedVideo = {
          ...existingVideo,
          title: title !== undefined ? String(title).trim() : existingVideo.title,
          burgerraadslidTitle: burgerraadslidTitle !== undefined ? String(burgerraadslidTitle).trim() : existingVideo.burgerraadslidTitle,
          description: description !== undefined ? String(description).trim() : existingVideo.description,
          category: category !== undefined ? category : existingVideo.category,
          date: date !== undefined ? date : existingVideo.date,
          videoUrl,
          thumbnailUrl,
          fractieledenIds: parsedIds,
          wijkSlug: wijkSlug !== undefined ? (wijkSlug || null) : existingVideo.wijkSlug,
          hoofdstukNr: (hoofdstukNr !== undefined && hoofdstukNr !== null && hoofdstukNr !== "") ? parseInt(hoofdstukNr, 10) : (hoofdstukNr === "" ? null : existingVideo.hoofdstukNr),
          standpuntNr: (standpuntNr !== undefined && standpuntNr !== null && standpuntNr !== "") ? parseInt(standpuntNr, 10) : (standpuntNr === "" ? null : existingVideo.standpuntNr),
          standpuntTitel: standpuntTitel !== undefined ? (standpuntTitel ? String(standpuntTitel).trim() : null) : existingVideo.standpuntTitel
        };

        db.videos[index] = updatedVideo;
        invalidateVideoThumbnailCache(req.params.id);
        saveDb(db);
        prebakeVideoThumbnailToDisk(updatedVideo, db, true).catch(() => {});
        return res.json(updatedVideo);
      } catch (err: any) {
        console.error("[PUT /api/admin/videos ERROR]", err);
        return res.status(500).json({ error: "Fout bij bijwerken van video: " + (err?.message || "Serverfout") });
      }
    }
  );

  app.delete("/api/admin/videos/:id", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.videos) db.videos = [];
      db.videos = db.videos.filter((v: any) => String(v.id) !== String(req.params.id));
      invalidateVideoThumbnailCache(req.params.id);
      saveDb(db);
      res.json({ message: "Verwijderd" });
    } catch (err: any) {
      console.error("[DELETE /api/admin/videos ERROR]", err);
      res.status(500).json({ error: "Fout bij verwijderen: " + (err?.message || "Serverfout") });
    }
  });

  // News Routes (Served from In-Memory Snapshot for Public Lists & O(1) Article Cache)
  app.get("/api/news", (req, res) => {
    const { wijkSlug, category, includeAll, includeHidden, memberId, authorId, summary } = req.query;
    const snap = getPublicSiteSnapshot(getDb);
    const wantsHiddenOrFullAdmin = includeHidden === "true" || includeAll === "true";

    let newsList: any[] = wantsHiddenOrFullAdmin
      ? [...(getDb().news || [])]
      : [...(snap.newsSummaries || [])];

    if (!wantsHiddenOrFullAdmin) {
      newsList = newsList.filter((n: any) => !n.isHidden && n.isHidden !== "true");
    }

    if (memberId || authorId) {
      const targetId = String(memberId || authorId).trim();
      const targetMember = (snap.fractieleden || []).find((f: any) => String(f.id) === targetId);
      const targetName = targetMember ? targetMember.name.toLowerCase().trim() : "";

      newsList = newsList.filter((n: any) => {
        if (n.authorId && String(n.authorId).trim() === targetId) {
          return true;
        }
        if (!n.authorId && targetName) {
          const aName = (n.authorName || n.author || "").toLowerCase().trim();
          const genericUnlinkedAuthors = [
            "",
            "onafhankelijk steenwijkerland",
            "fractie onafhankelijk steenwijkerland",
            "redactie onafhankelijk steenwijkerland",
            "osl",
            "fractie osl",
            "lijst van andel",
            "fractie lijst van andel",
            "fractie",
            "redactie",
            "redactie lijst van andel",
            "algemeen",
            "beheerder",
            "admin",
            "onbekend",
            "gemeente steenwijkerland",
          ];
          if (!genericUnlinkedAuthors.includes(aName) && aName === targetName) {
            return true;
          }
        }
        return false;
      });
    } else if (wijkSlug) {
      const ws = String(wijkSlug).toLowerCase().trim();
      newsList = newsList.filter(
        (n: any) =>
          (n.wijkSlug && n.wijkSlug.toLowerCase() === ws) ||
          (n.wijkNaam && n.wijkNaam.toLowerCase() === ws)
      );
    }

    if (category) {
      newsList = newsList.filter((n: any) => n.category?.toLowerCase() === String(category).toLowerCase());
    }

    // If summary=true is passed even with includeAll, strip heavy content HTML for fast list rendering
    if (summary === "true") {
      newsList = newsList.map((n: any) => {
        const { content: _c, ...rest } = n;
        return rest;
      });
    }

    newsList = [...newsList].sort((a: any, b: any) => {
      const timeA = new Date(a.createdAt || a.date || 0).getTime();
      const timeB = new Date(b.createdAt || b.date || 0).getTime();
      if (isNaN(timeA) || isNaN(timeB) || timeA === timeB) {
        return (Number(b.id) || 0) - (Number(a.id) || 0);
      }
      return timeB - timeA;
    });

    if (!wantsHiddenOrFullAdmin) {
      res.setHeader("ETag", snap.etag);
      res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    }
    res.json(newsList);
  });

  app.get("/api/news/:id", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    const paramLower = String(req.params.id || "").toLowerCase();
    const article =
      getCachedNewsArticleById(req.params.id, getDb) ||
      (getDb().news || []).find(
        (n: any) =>
          String(n.id).toLowerCase() === paramLower ||
          (n.slug && String(n.slug).toLowerCase() === paramLower) ||
          slugify(n.title || "") === paramLower
      );
    if (!article) return res.status(404).json({ error: "Nieuws niet gevonden" });
    if ((article.isHidden || article.isHidden === "true") && req.query.includeHidden !== "true") {
      return res.status(404).json({ error: "Nieuwsbericht is onzichtbaar of niet gevonden" });
    }
    const {
      createdBy: _cb,
      createdByUsername: _cbu,
      updatedBy: _ub,
      updatedByUsername: _ubu,
      editedBy: _eb,
      authorUsername: _au,
      ...publicArticle
    } = article;
    if (typeof publicArticle.author === "string" && publicArticle.author.toLowerCase().startsWith("tempadmin")) {
      publicArticle.author = "Onafhankelijk Steenwijkerland";
    }
    if (typeof publicArticle.authorName === "string" && publicArticle.authorName.toLowerCase().startsWith("tempadmin")) {
      publicArticle.authorName = "Onafhankelijk Steenwijkerland";
    }
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    res.json(publicArticle);
  });

  function validateAndFormatUploadedSourcePdf(file: Express.Multer.File): {
    valid: boolean;
    error?: string;
    sizeLabel: string;
    safeOriginalName: string;
  } {
    const allowedDocsRoot = path.resolve(path.join(process.cwd(), "public", "uploads", "documents"));
    const resolvedFilePath = path.resolve(file.path || "");
    const safeRemoveIfInside = () => {
      try {
        if (resolvedFilePath.startsWith(allowedDocsRoot + path.sep) && fs.existsSync(resolvedFilePath)) {
          fs.unlinkSync(resolvedFilePath);
        }
      } catch {
        // Ignore cleanup failure
      }
    };

    const ext = path.extname(file.originalname || "").toLowerCase();
    if (ext !== ".pdf") {
      safeRemoveIfInside();
      return {
        valid: false,
        error: "Alleen PDF-bestanden (.pdf) zijn toegestaan als verdiepend brondocument.",
        sizeLabel: "",
        safeOriginalName: "",
      };
    }

    if (!resolvedFilePath.startsWith(allowedDocsRoot + path.sep) || !fs.existsSync(resolvedFilePath)) {
      return {
        valid: false,
        error: "Geüpload brondocument kon niet veilig worden opgeslagen.",
        sizeLabel: "",
        safeOriginalName: "",
      };
    }

    try {
      const fd = fs.openSync(resolvedFilePath, "r");
      const headerBuf = Buffer.alloc(5);
      const bytesRead = fs.readSync(fd, headerBuf, 0, 5, 0);
      fs.closeSync(fd);
      if (bytesRead < 5 || headerBuf.toString("ascii") !== "%PDF-") {
        safeRemoveIfInside();
        return {
          valid: false,
          error: "Het geüploade bestand is geen geldig PDF-document.",
          sizeLabel: "",
          safeOriginalName: "",
        };
      }
    } catch {
      safeRemoveIfInside();
      return {
        valid: false,
        error: "Kon het geüploade PDF-bestand niet verifiëren.",
        sizeLabel: "",
        safeOriginalName: "",
      };
    }

    const bytes = Number(file.size) || 0;
    const sizeLabel =
      bytes >= 1024 * 1024
        ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
        : `${Math.max(1, Math.round(bytes / 1024))} KB`;
    const safeOriginalName = path.basename(file.originalname || file.filename);
    return { valid: true, sizeLabel, safeOriginalName };
  }

  const newsUploadMiddleware = upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'header', maxCount: 1 },
    { name: 'video', maxCount: 1 },
    { name: 'podcastAudio', maxCount: 1 },
    { name: 'sourceDocuments', maxCount: 25 },
    { name: 'sourceDocument', maxCount: 25 },
  ]);

  const handleNewsUpload = (req: any, res: any, next: any) => {
    newsUploadMiddleware(req, res, (err: any) => {
      if (!err) return next();
      console.error("[NEWS UPLOAD ERROR]", err?.code || err?.name, err?.field || "", err?.message);
      if (err.code === "LIMIT_UNEXPECTED_FILE") {
        return res.status(400).json({
          error: `Onverwacht bestandsveld bij uploaden (${err.field || "onbekend"}). Maximaal 25 PDF-brondocumenten toegestaan.`,
        });
      }
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          error: "Een van de geüploade bestanden overschrijdt de maximale bestandsgrootte.",
        });
      }
      return res.status(400).json({
        error: err?.message || "Fout bij verwerken van geüploade bestanden.",
      });
    });
  };

  function normalizeExistingArticleDocs(article: any): Array<{
    id: string;
    url: string;
    name: string;
    title: string;
    size: string;
    uploadedAt?: string;
  }> {
    if (!article) return [];
    if (Array.isArray(article.sourceDocuments) && article.sourceDocuments.length > 0) {
      return article.sourceDocuments
        .filter((d: any) => d && typeof d.url === "string" && d.url.trim())
        .map((d: any, idx: number) => ({
          id: String(d.id || `doc-${idx}-${Date.now()}`),
          url: String(d.url).trim(),
          name: String(d.name || path.basename(String(d.url)) || "Brondocument.pdf"),
          title: String(d.title || d.name || "Verdiepend brondocument"),
          size: String(d.size || ""),
          ...(d.uploadedAt ? { uploadedAt: String(d.uploadedAt) } : {}),
        }));
    }
    if (typeof article.sourceDocumentUrl === "string" && article.sourceDocumentUrl.trim()) {
      const url = article.sourceDocumentUrl.trim();
      const name = String(article.sourceDocumentName || path.basename(url) || "Brondocument.pdf");
      return [
        {
          id: "primary-source-doc",
          url,
          name,
          title: String(article.sourceDocumentTitle || name.replace(/\.pdf$/i, "")),
          size: String(article.sourceDocumentSize || ""),
        },
      ];
    }
    return [];
  }

  function processUploadedSourceDocuments(
    files: { [fieldname: string]: Express.Multer.File[] } | undefined,
    body: any
  ): {
    error?: string;
    docs: Array<{
      id: string;
      url: string;
      name: string;
      title: string;
      size: string;
      uploadedAt: string;
    }>;
  } {
    const uploadedFiles: Express.Multer.File[] = [
      ...(files?.['sourceDocuments'] || []),
      ...(files?.['sourceDocument'] || []),
    ];
    if (uploadedFiles.length === 0) {
      return { docs: [] };
    }

    let parsedTitles: string[] = [];
    if (body?.newSourceDocumentTitles) {
      if (typeof body.newSourceDocumentTitles === "string") {
        try {
          const parsed = JSON.parse(body.newSourceDocumentTitles);
          if (Array.isArray(parsed)) parsedTitles = parsed.map((t) => String(t || ""));
        } catch {
          parsedTitles = [];
        }
      } else if (Array.isArray(body.newSourceDocumentTitles)) {
        parsedTitles = body.newSourceDocumentTitles.map((t: any) => String(t || ""));
      }
    }

    const docs: Array<{
      id: string;
      url: string;
      name: string;
      title: string;
      size: string;
      uploadedAt: string;
    }> = [];
    const allowedDocsRoot = path.resolve(path.join(process.cwd(), "public", "uploads", "documents"));

    for (let i = 0; i < uploadedFiles.length; i++) {
      const f = uploadedFiles[i];
      const check = validateAndFormatUploadedSourcePdf(f);
      if (!check.valid) {
        // Clean up any other files uploaded in this failed batch
        for (let j = i + 1; j < uploadedFiles.length; j++) {
          try {
            const p = path.resolve(uploadedFiles[j].path || "");
            if (p.startsWith(allowedDocsRoot + path.sep) && fs.existsSync(p)) {
              fs.unlinkSync(p);
            }
          } catch {
            // ignore
          }
        }
        return { error: check.error, docs: [] };
      }
      mirrorUploadToDist(path.join("uploads", "documents", f.filename));
      const customTitle =
        (parsedTitles[i] && parsedTitles[i].trim()) ||
        (uploadedFiles.length === 1 && typeof body?.sourceDocumentTitle === "string"
          ? body.sourceDocumentTitle.trim()
          : "");
      docs.push({
        id: `doc_${Date.now()}_${i}_${Math.round(Math.random() * 1e6)}`,
        url: `/uploads/documents/${f.filename}`,
        name: check.safeOriginalName,
        title: customTitle
          ? customTitle.slice(0, 180)
          : check.safeOriginalName.replace(/\.pdf$/i, ""),
        size: check.sizeLabel,
        uploadedAt: new Date().toISOString(),
      });
    }

    return { docs };
  }

  app.post("/api/admin/news", requireAuth, requireAdmin, handleNewsUpload, (req: any, res: any) => {
    const db = getDb();
    const {
      title,
      category,
      description,
      content,
      wijkSlug,
      wijkNaam,
      authorId,
      authorName,
      authorRole,
      authorAvatar,
      isHidden,
      videoTitle,
      videoUrl: bodyVideoUrl,
      isPodcast,
      podcastAudioUrl: bodyPodcastAudioUrl,
      podcastTitle,
      podcastDuration,
      podcastSpotifyUrl,
      podcastAppleUrl,
      podcastViews,
      membersOnly,
      isMembersOnly,
    } = req.body;
    const files = req.files as { [fieldname: string]: Express.Multer.File[] };
    const thumbnailUrl = files?.['thumbnail']?.[0] ? `/uploads/news/${files['thumbnail'][0].filename}` : '';
    const headerUrl = files?.['header']?.[0] ? `/uploads/news/${files['header'][0].filename}` : '';

    const videoFile = files?.['video']?.[0];
    const podcastAudioFile = files?.['podcastAudio']?.[0];
    if (videoFile) mirrorUploadToDist(path.join("uploads", "videos", videoFile.filename));
    if (podcastAudioFile) mirrorUploadToDist(path.join("uploads", "podcasts", podcastAudioFile.filename));

    const uploadedDocsResult = processUploadedSourceDocuments(files, req.body);
    if (uploadedDocsResult.error) {
      return res.status(400).json({ error: uploadedDocsResult.error });
    }
    const sourceDocuments = uploadedDocsResult.docs;
    const primaryDoc = sourceDocuments[0];

    const finalVideoUrl = videoFile ? `/uploads/videos/${videoFile.filename}` : (bodyVideoUrl || '');
    const finalPodcastAudioUrl = podcastAudioFile ? `/uploads/podcasts/${podcastAudioFile.filename}` : (bodyPodcastAudioUrl || '');
    const finalIsPodcast = isPodcast === "true" || isPodcast === true || Boolean(finalPodcastAudioUrl);
    const finalMembersOnly = membersOnly === "true" || membersOnly === true || isMembersOnly === "true" || isMembersOnly === true;

    // Gekoppelde standpunten (/standpunten als verdieping of als bron)
    const rawLinkedStandpunten = req.body.linkedStandpunten;
    let linkedStandpunten: any[] = [];
    if (rawLinkedStandpunten) {
      if (typeof rawLinkedStandpunten === "string") {
        try {
          linkedStandpunten = JSON.parse(rawLinkedStandpunten);
        } catch (_e) {
          linkedStandpunten = [];
        }
      } else if (Array.isArray(rawLinkedStandpunten)) {
        linkedStandpunten = rawLinkedStandpunten;
      }
    }

    const rawPubDate = req.body.publishedAt || req.body.createdAt || req.body.date;
    let resolvedCreatedAt = new Date().toISOString();
    if (rawPubDate && typeof rawPubDate === "string" && rawPubDate.trim()) {
      const trimmed = rawPubDate.trim();
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? new Date(`${trimmed}T12:00:00.000Z`)
        : new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        resolvedCreatedAt = parsed.toISOString();
      }
    }
    const resolvedDateOnly =
      typeof req.body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
        ? req.body.date.trim()
        : resolvedCreatedAt.slice(0, 10);

    const newArticle = {
      id: Date.now().toString(),
      title,
      category: category || (finalIsPodcast ? "Podcast" : "Algemeen"),
      description: description || "",
      content: content || "",
      wijkSlug: wijkSlug || "",
      wijkNaam: wijkNaam || "",
      author: authorName || req.body.author || "",
      authorId: authorId || "",
      authorName: authorName || "",
      authorRole: authorRole || "",
      authorAvatar: authorAvatar || "",
      thumbnailUrl,
      headerUrl,
      // Video fields
      videoUrl: finalVideoUrl,
      videoTitle: videoTitle || "",
      // Podcast fields
      isPodcast: finalIsPodcast,
      podcastAudioUrl: finalPodcastAudioUrl,
      podcastTitle: podcastTitle || "",
      podcastDuration: podcastDuration || "",
      podcastSpotifyUrl: podcastSpotifyUrl || "",
      podcastAppleUrl: podcastAppleUrl || "",
      podcastViews: Number(podcastViews) || 0,
      // Verdiepende brondocumenten (.PDF)
      sourceDocuments,
      sourceDocumentUrl: primaryDoc?.url || "",
      sourceDocumentName: primaryDoc?.name || "",
      sourceDocumentTitle: primaryDoc?.title || "",
      sourceDocumentSize: primaryDoc?.size || "",
      isHidden: isHidden === "true" || isHidden === true,
      membersOnly: finalMembersOnly,
      isMembersOnly: finalMembersOnly,
      linkedStandpunten,
      date: resolvedDateOnly,
      createdAt: resolvedCreatedAt
    };
    db.news.push(newArticle);
    saveDb(db);
    res.status(201).json(newArticle);
  });

  app.put("/api/admin/news/:id", requireAuth, requireAdmin, handleNewsUpload, (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const {
      title,
      category,
      description,
      content,
      wijkSlug,
      wijkNaam,
      authorId,
      authorName,
      authorRole,
      authorAvatar,
      isHidden,
      videoTitle,
      videoUrl: bodyVideoUrl,
      isPodcast,
      podcastAudioUrl: bodyPodcastAudioUrl,
      podcastTitle,
      podcastDuration,
      podcastSpotifyUrl,
      podcastAppleUrl,
      podcastViews,
      membersOnly,
      isMembersOnly,
      sourceDocumentTitle,
      removeSourceDocument,
      existingSourceDocuments,
    } = req.body;
    const files = req.files as { [fieldname: string]: Express.Multer.File[] };
    const current = db.news[index];

    const thumbnailUrl = files?.['thumbnail']?.[0] ? `/uploads/news/${files['thumbnail'][0].filename}` : current.thumbnailUrl;
    const headerUrl = files?.['header']?.[0] ? `/uploads/news/${files['header'][0].filename}` : current.headerUrl;

    const videoFile = files?.['video']?.[0];
    const podcastAudioFile = files?.['podcastAudio']?.[0];
    if (videoFile) mirrorUploadToDist(path.join("uploads", "videos", videoFile.filename));
    if (podcastAudioFile) mirrorUploadToDist(path.join("uploads", "podcasts", podcastAudioFile.filename));

    const uploadedDocsResult = processUploadedSourceDocuments(files, req.body);
    if (uploadedDocsResult.error) {
      return res.status(400).json({ error: uploadedDocsResult.error });
    }

    const currentExistingDocs = normalizeExistingArticleDocs(current);
    let keptExistingDocs = currentExistingDocs;

    if (existingSourceDocuments !== undefined) {
      let requestedKept: any[] = [];
      if (typeof existingSourceDocuments === "string") {
        try {
          const parsed = JSON.parse(existingSourceDocuments);
          if (Array.isArray(parsed)) requestedKept = parsed;
        } catch {
          requestedKept = [];
        }
      } else if (Array.isArray(existingSourceDocuments)) {
        requestedKept = existingSourceDocuments;
      }
      // Allowlist: only retain documents that actually belong to the existing article
      const currentByUrl = new Map(currentExistingDocs.map((d) => [d.url, d]));
      const currentById = new Map(currentExistingDocs.map((d) => [d.id, d]));
      keptExistingDocs = [];
      const seenUrls = new Set<string>();
      for (const reqDoc of requestedKept) {
        if (!reqDoc || typeof reqDoc !== "object") continue;
        const matched =
          (typeof reqDoc.url === "string" && currentByUrl.get(reqDoc.url.trim())) ||
          (typeof reqDoc.id === "string" && currentById.get(reqDoc.id.trim()));
        if (!matched || seenUrls.has(matched.url)) continue;
        seenUrls.add(matched.url);
        keptExistingDocs.push({
          ...matched,
          title:
            typeof reqDoc.title === "string" && reqDoc.title.trim()
              ? reqDoc.title.trim().slice(0, 180)
              : matched.title,
        });
      }
    } else if (removeSourceDocument === "true" || removeSourceDocument === true) {
      keptExistingDocs = [];
    } else if (sourceDocumentTitle !== undefined && keptExistingDocs.length === 1) {
      keptExistingDocs = [
        {
          ...keptExistingDocs[0],
          title:
            typeof sourceDocumentTitle === "string" && sourceDocumentTitle.trim()
              ? sourceDocumentTitle.trim().slice(0, 180)
              : keptExistingDocs[0].name.replace(/\.pdf$/i, ""),
        },
      ];
    }

    const sourceDocuments = [...keptExistingDocs, ...uploadedDocsResult.docs];
    const primaryDoc = sourceDocuments[0];

    const finalVideoUrl = videoFile
      ? `/uploads/videos/${videoFile.filename}`
      : bodyVideoUrl !== undefined
      ? bodyVideoUrl
      : current.videoUrl || '';

    const finalPodcastAudioUrl = podcastAudioFile
      ? `/uploads/podcasts/${podcastAudioFile.filename}`
      : bodyPodcastAudioUrl !== undefined
      ? bodyPodcastAudioUrl
      : current.podcastAudioUrl || '';

    const finalIsPodcast =
      isPodcast !== undefined
        ? isPodcast === "true" || isPodcast === true
        : Boolean(current.isPodcast || finalPodcastAudioUrl);

    const parsedIsHidden = isHidden !== undefined ? (isHidden === "true" || isHidden === true) : Boolean(current.isHidden);

    const parsedMembersOnly =
      membersOnly !== undefined
        ? (membersOnly === "true" || membersOnly === true)
        : isMembersOnly !== undefined
        ? (isMembersOnly === "true" || isMembersOnly === true)
        : Boolean(current.membersOnly || current.isMembersOnly);

    // Gekoppelde standpunten (/standpunten als verdieping of als bron)
    const rawLinkedStandpunten = req.body.linkedStandpunten;
    let parsedLinkedStandpunten = current.linkedStandpunten || [];
    if (rawLinkedStandpunten !== undefined) {
      if (typeof rawLinkedStandpunten === "string") {
        try {
          parsedLinkedStandpunten = JSON.parse(rawLinkedStandpunten);
        } catch (_e) {
          parsedLinkedStandpunten = [];
        }
      } else if (Array.isArray(rawLinkedStandpunten)) {
        parsedLinkedStandpunten = rawLinkedStandpunten;
      }
    }

    const rawPubDate = req.body.publishedAt || req.body.createdAt || req.body.date;
    let updatedCreatedAt = current.createdAt || current.date || new Date().toISOString();
    let updatedDateOnly = current.date || (typeof updatedCreatedAt === "string" ? updatedCreatedAt.slice(0, 10) : new Date().toISOString().slice(0, 10));
    if (rawPubDate && typeof rawPubDate === "string" && rawPubDate.trim()) {
      const trimmed = rawPubDate.trim();
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? new Date(`${trimmed}T12:00:00.000Z`)
        : new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        updatedCreatedAt = parsed.toISOString();
        updatedDateOnly =
          typeof req.body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
            ? req.body.date.trim()
            : updatedCreatedAt.slice(0, 10);
      }
    }

    db.news[index] = {
      ...current,
      title: title !== undefined ? title : current.title,
      category: category !== undefined ? category : current.category,
      description: description !== undefined ? description : current.description,
      content: content !== undefined ? content : current.content,
      wijkSlug: wijkSlug !== undefined ? wijkSlug : current.wijkSlug,
      wijkNaam: wijkNaam !== undefined ? wijkNaam : current.wijkNaam,
      author: authorName !== undefined ? authorName : current.author,
      authorId: authorId !== undefined ? authorId : current.authorId,
      authorName: authorName !== undefined ? authorName : current.authorName,
      authorRole: authorRole !== undefined ? authorRole : current.authorRole,
      authorAvatar: authorAvatar !== undefined ? authorAvatar : current.authorAvatar,
      thumbnailUrl,
      headerUrl,
      // Video fields
      videoUrl: finalVideoUrl,
      videoTitle: videoTitle !== undefined ? videoTitle : (current.videoTitle || ''),
      // Podcast fields
      isPodcast: finalIsPodcast,
      podcastAudioUrl: finalPodcastAudioUrl,
      podcastTitle: podcastTitle !== undefined ? podcastTitle : (current.podcastTitle || ''),
      podcastDuration: podcastDuration !== undefined ? podcastDuration : (current.podcastDuration || ''),
      podcastSpotifyUrl: podcastSpotifyUrl !== undefined ? podcastSpotifyUrl : (current.podcastSpotifyUrl || ''),
      podcastAppleUrl: podcastAppleUrl !== undefined ? podcastAppleUrl : (current.podcastAppleUrl || ''),
      podcastViews: podcastViews !== undefined ? Number(podcastViews) : (current.podcastViews || 0),
      // Verdiepende brondocumenten (.PDF)
      sourceDocuments,
      sourceDocumentUrl: primaryDoc?.url || "",
      sourceDocumentName: primaryDoc?.name || "",
      sourceDocumentTitle: primaryDoc?.title || "",
      sourceDocumentSize: primaryDoc?.size || "",
      isHidden: parsedIsHidden,
      membersOnly: parsedMembersOnly,
      isMembersOnly: parsedMembersOnly,
      linkedStandpunten: parsedLinkedStandpunten,
      date: updatedDateOnly,
      createdAt: updatedCreatedAt,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json(db.news[index]);
  });

  app.delete("/api/admin/news/:id/source-documents/:docId", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const current = db.news[index];
    const targetDocId = decodeURIComponent(String(req.params.docId || "")).trim();
    const existingDocs = normalizeExistingArticleDocs(current);
    const remainingDocs = existingDocs.filter((d) => d.id !== targetDocId && d.url !== targetDocId);

    if (remainingDocs.length === existingDocs.length) {
      return res.status(404).json({ error: "Brondocument niet gevonden bij dit artikel" });
    }

    const primaryDoc = remainingDocs[0];
    db.news[index] = {
      ...current,
      sourceDocuments: remainingDocs,
      sourceDocumentUrl: primaryDoc?.url || "",
      sourceDocumentName: primaryDoc?.name || "",
      sourceDocumentTitle: primaryDoc?.title || "",
      sourceDocumentSize: primaryDoc?.size || "",
      updatedAt: new Date().toISOString(),
    };
    saveDb(db);
    res.json({ success: true, sourceDocuments: remainingDocs, article: db.news[index] });
  });

  // Generate & download spoken accessibility audio (.mp3) for a news article (strictly 'admin' role only)
  app.post("/api/admin/news/:id/speech-audio", requireAuth, async (req: any, res: any) => {
    try {
      const role = String(req.user?.role || "").toLowerCase().trim();
      if (role !== "admin") {
        return res.status(403).json({
          error: "Toegang geweigerd: het downloaden van het voorleesbestand is uitsluitend beschikbaar voor de rol 'admin'.",
        });
      }

      const db = getDb();
      const targetId = decodeURIComponent(String(req.params.id || "")).trim();
      const article = (db.news || []).find(
        (n: any) =>
          String(n.id) === targetId ||
          String(n.slug || "") === targetId ||
          slugify(String(n.title || "")) === targetId
      );

      if (!article) {
        return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });
      }

      const stripBalancedTagBlocks = (
        html: string,
        tagName: string,
        matcher: (openTag: string) => boolean
      ): string => {
        if (!html) return "";
        const tokenRegex = new RegExp(`<\\/?${tagName}\\b[^>]*>`, "gi");
        let out = "";
        let cursor = 0;
        let depth = 0;
        let m: RegExpExecArray | null;
        while ((m = tokenRegex.exec(html)) !== null) {
          const token = m[0];
          const isClosing = token.startsWith("</");
          const isSelfClosing = token.endsWith("/>");
          if (depth === 0) {
            if (!isClosing && matcher(token)) {
              out += html.slice(cursor, m.index) + " ";
              cursor = m.index + token.length;
              if (!isSelfClosing) depth = 1;
            }
          } else if (isClosing) {
            depth--;
            if (depth === 0) cursor = m.index + token.length;
          } else if (!isSelfClosing) {
            depth++;
          }
        }
        if (depth === 0) out += html.slice(cursor);
        return out;
      };

      const cleanHtmlForSpeech = (rawHtml: string): string => {
        let s = stripBalancedTagBlocks(rawHtml, "div", (t) =>
          /data-dataproduct\s*=|data-product-container|dataproduct-embed|interactive-dataproduct|token-source__card|sidenote-card|infocard-card|infocard-content|\bhidden\b/i.test(
            t
          )
        );
        s = stripBalancedTagBlocks(s, "span", (t) =>
          /token-source__card|sidenote-card|infocard-card|infocard-content|\bhidden\b/i.test(t)
        );
        return s
          .replace(/<iframe[\s\S]*?<\/iframe>/gi, " ")
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
          .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
          .replace(/<button[\s\S]*?<\/button>/gi, " ")
          .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
          .replace(/<details[\s\S]*?<\/details>/gi, " ")
          .replace(/<sup[^>]*class=["'][^"']*token-source__star[^"']*["'][^>]*>[\s\S]*?<\/sup>/gi, "")
          .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, "$1. ")
          .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "$1. ")
          .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "$1. ")
          .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, "$1. ")
          .replace(/<[^>]*>/g, " ")
          .replace(/&nbsp;/gi, " ")
          .replace(/&amp;/gi, "en")
          .replace(/&rsquo;|&lsquo;|&#8217;|&#39;/gi, "'")
          .replace(/&ldquo;|&rdquo;|&quot;/gi, '"')
          .replace(/&mdash;|&ndash;/gi, " — ")
          .replace(/&euro;/gi, "€")
          .replace(/&hellip;/gi, "...")
          .replace(/[↗↘▲▼▴▾✕✖★☆]/g, " ")
          .replace(/\[dataproduct:[^\]]*\]/gi, " ")
          .replace(/\s+([.,!?;:])/g, "$1")
          .replace(/([.!?])\s*\./g, "$1")
          .replace(/\s+/g, " ")
          .trim();
      };

      const providedText = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      let fullText = providedText;

      if (!fullText) {
        const titleText = `Nieuwsbericht van Onafhankelijk Steenwijkerland: ${article.title || ""}. `;
        const rawAuthor = String(article.authorName || "").trim();
        const authorText =
          rawAuthor && !rawAuthor.toLowerCase().startsWith("tempadmin")
            ? `Geschreven door ${rawAuthor}. `
            : "";
        const leadText = cleanHtmlForSpeech(String(article.description || article.excerpt || ""));
        const bodyText = cleanHtmlForSpeech(String(article.content || ""));
        const normLead = leadText.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 60);
        const normBody = bodyText.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 80);
        const includeLead = leadText && (!normLead || !normBody.startsWith(normLead));
        fullText = `${titleText}${authorText}${includeLead ? `${leadText} ` : ""}${bodyText}`.trim();
      }

      // Cap length for safety while accommodating long articles
      fullText = fullText.replace(/\s+/g, " ").trim().slice(0, 50000);
      if (!fullText) {
        return res.status(400).json({ error: "Geen voorleestekst beschikbaar voor dit artikel." });
      }

      // Split text into natural sentence/clause/word chunks of <= 180 characters
      const MAX_CHUNK_LEN = 180;
      const chunks: string[] = [];
      const sentences = fullText.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [fullText];
      let currentChunk = "";

      const pushWords = (segment: string) => {
        const words = segment.trim().split(/\s+/);
        for (const word of words) {
          if (!word) continue;
          if (word.length > MAX_CHUNK_LEN) {
            if (currentChunk) {
              chunks.push(currentChunk.trim());
              currentChunk = "";
            }
            for (let i = 0; i < word.length; i += MAX_CHUNK_LEN) {
              chunks.push(word.slice(i, i + MAX_CHUNK_LEN));
            }
            continue;
          }
          if ((currentChunk + " " + word).trim().length <= MAX_CHUNK_LEN) {
            currentChunk = (currentChunk + " " + word).trim();
          } else {
            if (currentChunk) chunks.push(currentChunk.trim());
            currentChunk = word;
          }
        }
      };

      for (const sentence of sentences) {
        const trimmed = sentence.trim();
        if (!trimmed) continue;
        if (trimmed.length <= MAX_CHUNK_LEN) {
          if ((currentChunk + " " + trimmed).trim().length <= MAX_CHUNK_LEN) {
            currentChunk = (currentChunk + " " + trimmed).trim();
          } else {
            if (currentChunk) chunks.push(currentChunk.trim());
            currentChunk = trimmed;
          }
        } else {
          // Split long sentences on clauses first
          const clauses = trimmed.match(/[^,;—–:]+[,;—–:]+|[^,;—–:]+$/g) || [trimmed];
          for (const clause of clauses) {
            const cTrimmed = clause.trim();
            if (!cTrimmed) continue;
            if (cTrimmed.length <= MAX_CHUNK_LEN) {
              if ((currentChunk + " " + cTrimmed).trim().length <= MAX_CHUNK_LEN) {
                currentChunk = (currentChunk + " " + cTrimmed).trim();
              } else {
                if (currentChunk) chunks.push(currentChunk.trim());
                currentChunk = cTrimmed;
              }
            } else {
              pushWords(cTrimmed);
            }
          }
        }
      }
      if (currentChunk.trim()) {
        chunks.push(currentChunk.trim());
      }

      const audioBuffers: Buffer[] = new Array(chunks.length);
      const BATCH_SIZE = 4;

      for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
        const batch = chunks.slice(i, i + BATCH_SIZE);
        await Promise.all(
          batch.map(async (chunkText, batchIdx) => {
            const ttsUrl = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=nl&client=gtx&q=${encodeURIComponent(
              chunkText
            )}`;
            const ttsRes = await fetch(ttsUrl, {
              headers: {
                "User-Agent":
                  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
              },
            });
            if (!ttsRes.ok) {
              throw new Error(`TTS segment ${i + batchIdx + 1} mislukt (HTTP ${ttsRes.status})`);
            }
            const arrBuf = await ttsRes.arrayBuffer();
            audioBuffers[i + batchIdx] = Buffer.from(arrBuf);
          })
        );
      }

      const combinedMp3 = Buffer.concat(audioBuffers.filter(Boolean));
      const safeSlug =
        slugify(String(article.title || article.id || "nieuwsbericht"))
          .replace(/[^a-z0-9-_]/gi, "-")
          .replace(/-+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 80) || "nieuwsbericht";

      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Content-Length", String(combinedMp3.length));
      res.setHeader("Content-Disposition", `attachment; filename="voorlezen-${safeSlug}.mp3"`);
      res.setHeader("Cache-Control", "no-store");
      return res.send(combinedMp3);
    } catch (err: any) {
      console.error("Fout bij genereren van voorlees-audiobestand:", err);
      return res.status(500).json({
        error: "Het voorleesbestand kon momenteel niet worden gegenereerd. Probeer het opnieuw.",
      });
    }
  });

  // Track / increment podcast view/play count
  app.post("/api/news/:id/podcast-view", (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => n.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: "Nieuws niet gevonden" });

    const current = db.news[index];
    const newViews = (Number(current.podcastViews) || 0) + 1;
    const stats = current.mediaStats || {
      video: { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 },
      podcast: { starts: newViews, p25: 0, p50: 0, p75: 0, p100: 0 }
    };
    if (!stats.podcast) {
      stats.podcast = { starts: newViews, p25: 0, p50: 0, p75: 0, p100: 0 };
    } else {
      stats.podcast.starts = newViews;
    }

    db.news[index] = {
      ...current,
      podcastViews: newViews,
      mediaStats: stats,
    };
    saveDb(db);
    res.json({ success: true, podcastViews: newViews, mediaStats: stats });
  });

  // Track media playback progress / depth milestones (start, 25%, 50%, 75%, 100% ThruPlay)
  app.post("/api/news/:id/media-progress", (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => n.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: "Nieuws niet gevonden" });

    const { mediaType = "podcast", milestone = "start" } = req.body;
    const current = db.news[index];

    // Ensure mediaStats structure
    const stats = current.mediaStats || {
      video: { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 },
      podcast: { starts: Number(current.podcastViews) || 0, p25: 0, p50: 0, p75: 0, p100: 0 }
    };

    const targetType: "video" | "podcast" = mediaType === "video" ? "video" : "podcast";
    if (!stats[targetType]) {
      stats[targetType] = { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 };
    }

    if (milestone === "start") {
      stats[targetType].starts = (Number(stats[targetType].starts) || 0) + 1;
      if (targetType === "podcast") {
        current.podcastViews = stats.podcast.starts;
      }
    } else if (milestone === "p25") {
      stats[targetType].p25 = (Number(stats[targetType].p25) || 0) + 1;
    } else if (milestone === "p50") {
      stats[targetType].p50 = (Number(stats[targetType].p50) || 0) + 1;
    } else if (milestone === "p75") {
      stats[targetType].p75 = (Number(stats[targetType].p75) || 0) + 1;
    } else if (milestone === "p100") {
      stats[targetType].p100 = (Number(stats[targetType].p100) || 0) + 1;
    }

    current.mediaStats = stats;
    db.news[index] = current;
    saveDb(db);

    res.json({
      success: true,
      mediaStats: stats,
      podcastViews: current.podcastViews || stats.podcast?.starts || 0
    });
  });

  const handleToggleVisibility = (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const current = db.news[index];
    const newIsHidden = req.body.isHidden !== undefined
      ? (req.body.isHidden === "true" || req.body.isHidden === true)
      : !current.isHidden;

    db.news[index] = {
      ...current,
      isHidden: newIsHidden,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json(db.news[index]);
  };

  app.patch("/api/admin/news/:id/toggle-visibility", requireAuth, requireAdmin, handleToggleVisibility);
  app.post("/api/admin/news/:id/toggle-visibility", requireAuth, requireAdmin, handleToggleVisibility);

  const handleToggleMembersOnly = (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const current = db.news[index];
    const newMembersOnly = req.body.membersOnly !== undefined
      ? (req.body.membersOnly === "true" || req.body.membersOnly === true)
      : !(current.membersOnly || current.isMembersOnly);

    db.news[index] = {
      ...current,
      membersOnly: newMembersOnly,
      isMembersOnly: newMembersOnly,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json(db.news[index]);
  };

  app.patch("/api/admin/news/:id/toggle-members-only", requireAuth, requireAdmin, handleToggleMembersOnly);
  app.post("/api/admin/news/:id/toggle-members-only", requireAuth, requireAdmin, handleToggleMembersOnly);

  const handleUpdateNewsPublishedAt = (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const rawPubDate = req.body.publishedAt || req.body.createdAt || req.body.date;
    if (!rawPubDate || typeof rawPubDate !== "string" || !rawPubDate.trim()) {
      return res.status(400).json({ error: "Geen geldige publicatiedatum opgegeven" });
    }

    const trimmed = rawPubDate.trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
      ? new Date(`${trimmed}T12:00:00.000Z`)
      : new Date(trimmed);
    if (isNaN(parsed.getTime())) {
      return res.status(400).json({ error: "Ongeldig datumformaat" });
    }

    const updatedCreatedAt = parsed.toISOString();
    const updatedDateOnly =
      typeof req.body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
        ? req.body.date.trim()
        : updatedCreatedAt.slice(0, 10);

    const current = db.news[index];
    db.news[index] = {
      ...current,
      date: updatedDateOnly,
      createdAt: updatedCreatedAt,
      updatedAt: new Date().toISOString(),
    };
    saveDb(db);
    res.json(db.news[index]);
  };

  app.patch("/api/admin/news/:id/published-at", requireAuth, requireAdmin, handleUpdateNewsPublishedAt);
  app.post("/api/admin/news/:id/published-at", requireAuth, requireAdmin, handleUpdateNewsPublishedAt);

  app.delete("/api/admin/news/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.news = db.news.filter((n: any) => String(n.id) !== String(req.params.id));
    saveDb(db);
    res.json({ message: "Nieuws verwijderd" });
  });

  // Admin: Upload news article image (for insertion in article content)
  app.post("/api/admin/news/upload-image", requireAuth, requireAdmin, upload.single("image"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen afbeeldingsbestand ontvangen" });
    }
    mirrorUploadToDist(path.join("uploads", "news", req.file.filename));
    const url = `/uploads/news/${req.file.filename}`;
    res.json({
      success: true,
      url,
      filename: req.file.originalname,
      size: req.file.size
    });
  });

  // --- PODCASTS API (Losgekoppeld van nieuws, geserveerd met caching) ---
  app.get("/api/podcasts", (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    if (!getFeatureFlags().podcasts) {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      return res.json([]);
    }
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=600");

    const snap = getPublicSiteSnapshot(getDb);
    const db = getDb();
    const sourcePodcasts = (snap.podcasts && Array.isArray(snap.podcasts)) ? snap.podcasts : (db.podcasts || []);
    
    const { wijkSlug, category, search } = req.query;
    let list = [...sourcePodcasts];

    if (wijkSlug && typeof wijkSlug === "string" && wijkSlug.trim()) {
      const slugLower = wijkSlug.trim().toLowerCase();
      list = list.filter((p: any) => (p.wijkSlug || "").toLowerCase() === slugLower);
    }

    if (category && typeof category === "string" && category.trim() && category !== "all") {
      const catLower = category.trim().toLowerCase();
      list = list.filter((p: any) => (p.category || "").toLowerCase() === catLower);
    }

    if (search && typeof search === "string" && search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((p: any) =>
        (p.title || "").toLowerCase().includes(q) ||
        (p.description || "").toLowerCase().includes(q) ||
        (p.category || "").toLowerCase().includes(q) ||
        (p.wijkNaam || "").toLowerCase().includes(q)
      );
    }

    list.sort((a: any, b: any) => {
      const dA = new Date(a.date || a.createdAt || 0).getTime();
      const dB = new Date(b.date || b.createdAt || 0).getTime();
      return dB - dA;
    });

    res.json(list);
  });

  app.get("/api/podcasts/:id", (req: any, res: any) => {
    if (!getFeatureFlags().podcasts) {
      return res.status(404).json({ error: "Podcastmodule is uitgeschakeld." });
    }
    const db = getDb();
    if (!db.podcasts) db.podcasts = [];
    const item = db.podcasts.find((p: any) => p.id === req.params.id);
    if (!item) return res.status(404).json({ error: "Podcast aflevering niet gevonden" });
    res.json(item);
  });

  app.post("/api/admin/podcasts", requirePodcastsEnabled, requireAuth, requireAdmin, upload.fields([
    { name: "thumbnail", maxCount: 1 },
    { name: "audio", maxCount: 1 }
  ]), (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.podcasts) db.podcasts = [];
      const {
        title,
        description,
        category,
        wijkSlug,
        wijkNaam,
        duration,
        date,
        author,
        authorId,
        spotifyUrl,
        appleUrl,
        thumbnailUrl: bodyThumbnailUrl,
        audioUrl: bodyAudioUrl
      } = req.body;

      if (!title || !title.trim()) {
        return res.status(400).json({ error: "Titel is verplicht" });
      }

      const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      const thumbFile = files?.["thumbnail"]?.[0];
      const audioFile = files?.["audio"]?.[0];

      if (thumbFile) mirrorUploadToDist(path.join("uploads", "podcasts", thumbFile.filename));
      if (audioFile) mirrorUploadToDist(path.join("uploads", "podcasts", audioFile.filename));

      const finalThumb = thumbFile ? `/uploads/podcasts/${thumbFile.filename}` : (bodyThumbnailUrl || "");
      const finalAudio = audioFile ? `/uploads/podcasts/${audioFile.filename}` : (bodyAudioUrl || "");

      const newPodcast = {
        id: "pod-" + Date.now() + "-" + Math.random().toString(36).substr(2, 4),
        title: title.trim(),
        description: (description || "").trim(),
        category: (category || "Algemeen").trim(),
        wijkSlug: (wijkSlug || "").trim(),
        wijkNaam: (wijkNaam || "").trim(),
        thumbnailUrl: finalThumb,
        audioUrl: finalAudio,
        duration: (duration || "").trim(),
        date: date || new Date().toISOString().split("T")[0],
        author: (author || "Onafhankelijk Steenwijkerland").trim(),
        authorId: (authorId || "").trim(),
        spotifyUrl: (spotifyUrl || "").trim(),
        appleUrl: (appleUrl || "").trim(),
        views: 0,
        mediaStats: { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 },
        createdAt: new Date().toISOString()
      };

      db.podcasts.unshift(newPodcast);
      saveDb(db);
      res.json(newPodcast);
    } catch (err: any) {
      console.error("[POST /api/admin/podcasts ERROR]", err);
      res.status(500).json({ error: "Fout bij aanmaken podcast: " + (err?.message || "Serverfout") });
    }
  });

  app.put("/api/admin/podcasts/:id", requirePodcastsEnabled, requireAuth, requireAdmin, upload.fields([
    { name: "thumbnail", maxCount: 1 },
    { name: "audio", maxCount: 1 }
  ]), (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.podcasts) db.podcasts = [];
      const idx = db.podcasts.findIndex((p: any) => p.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: "Podcast aflevering niet gevonden" });

      const current = db.podcasts[idx];
      const {
        title,
        description,
        category,
        wijkSlug,
        wijkNaam,
        duration,
        date,
        author,
        authorId,
        spotifyUrl,
        appleUrl,
        thumbnailUrl: bodyThumbnailUrl,
        audioUrl: bodyAudioUrl
      } = req.body;

      const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      const thumbFile = files?.["thumbnail"]?.[0];
      const audioFile = files?.["audio"]?.[0];

      if (thumbFile) mirrorUploadToDist(path.join("uploads", "podcasts", thumbFile.filename));
      if (audioFile) mirrorUploadToDist(path.join("uploads", "podcasts", audioFile.filename));

      const finalThumb = thumbFile
        ? `/uploads/podcasts/${thumbFile.filename}`
        : (bodyThumbnailUrl !== undefined ? bodyThumbnailUrl : current.thumbnailUrl);

      const finalAudio = audioFile
        ? `/uploads/podcasts/${audioFile.filename}`
        : (bodyAudioUrl !== undefined ? bodyAudioUrl : current.audioUrl);

      const updated = {
        ...current,
        title: title !== undefined ? title.trim() : current.title,
        description: description !== undefined ? description.trim() : current.description,
        category: category !== undefined ? category.trim() : current.category,
        wijkSlug: wijkSlug !== undefined ? wijkSlug.trim() : current.wijkSlug,
        wijkNaam: wijkNaam !== undefined ? wijkNaam.trim() : current.wijkNaam,
        thumbnailUrl: finalThumb,
        audioUrl: finalAudio,
        duration: duration !== undefined ? duration.trim() : current.duration,
        date: date !== undefined ? date : current.date,
        author: author !== undefined ? author.trim() : current.author,
        authorId: authorId !== undefined ? authorId.trim() : current.authorId,
        spotifyUrl: spotifyUrl !== undefined ? spotifyUrl.trim() : current.spotifyUrl,
        appleUrl: appleUrl !== undefined ? appleUrl.trim() : current.appleUrl,
        updatedAt: new Date().toISOString()
      };

      db.podcasts[idx] = updated;
      saveDb(db);
      res.json(updated);
    } catch (err: any) {
      console.error("[PUT /api/admin/podcasts/:id ERROR]", err);
      res.status(500).json({ error: "Fout bij bijwerken podcast: " + (err?.message || "Serverfout") });
    }
  });

  app.delete("/api/admin/podcasts/:id", requirePodcastsEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.podcasts) db.podcasts = [];
      const countBefore = db.podcasts.length;
      db.podcasts = db.podcasts.filter((p: any) => p.id !== req.params.id);
      if (db.podcasts.length === countBefore) {
        return res.status(404).json({ error: "Podcast niet gevonden" });
      }
      saveDb(db);
      res.json({ success: true, message: "Podcast aflevering succesvol verwijderd" });
    } catch (err: any) {
      console.error("[DELETE /api/admin/podcasts/:id ERROR]", err);
      res.status(500).json({ error: "Fout bij verwijderen podcast" });
    }
  });

  app.post("/api/podcasts/:id/view", (req: any, res: any) => {
    if (!getFeatureFlags().podcasts) {
      return res.status(404).json({ error: "Podcastmodule is uitgeschakeld." });
    }
    const db = getDb();
    if (!db.podcasts) db.podcasts = [];
    const idx = db.podcasts.findIndex((p: any) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: "Podcast niet gevonden" });

    const current = db.podcasts[idx];
    const { milestone = "start" } = req.body || {};
    const stats = current.mediaStats || { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 };

    if (milestone === "start") {
      stats.starts = (Number(stats.starts) || 0) + 1;
      current.views = stats.starts;
    } else if (milestone === "p25") {
      stats.p25 = (Number(stats.p25) || 0) + 1;
    } else if (milestone === "p50") {
      stats.p50 = (Number(stats.p50) || 0) + 1;
    } else if (milestone === "p75") {
      stats.p75 = (Number(stats.p75) || 0) + 1;
    } else if (milestone === "p100") {
      stats.p100 = (Number(stats.p100) || 0) + 1;
    }

    current.mediaStats = stats;
    db.podcasts[idx] = current;
    saveDb(db);
    res.json({ success: true, views: current.views || stats.starts, mediaStats: stats });
  });

  // External News ("In de media") Routes
  app.get("/api/external-news", (req: any, res: any) => {
    const db = getDb();
    if (!db.externalNews || db.externalNews.length === 0) {
      db.externalNews = [
        {
          id: "ext-1",
          title: "Onafhankelijk Steenwijkerland pleit voor meer betaalbare starterswoningen in Steenwijk",
          sourceName: "Steenwijker Courant",
          sourceLogo: "newspaper",
          url: "https://www.steenwijkercourant.nl",
          publishedAt: "2026-10-12",
          summary: "In de raadsvergadering vroeg de fractie aandacht voor de krapte op de woningmarkt voor jongeren."
        },
        {
          id: "ext-2",
          title: "Debat over verduurzaming gemeentelijke gebouwen verhit gemoederen",
          sourceName: "De Stentor",
          sourceLogo: "newspaper",
          url: "https://www.destentor.nl",
          publishedAt: "2026-10-08",
          summary: "Raadslid Sammy van Andel diende een amendement in voor energiebesparing bij sportaccommodaties."
        },
        {
          id: "ext-3",
          title: "Verkeersveiligheid rondom scholen Giethoorn hoog op de agenda",
          sourceName: "RTV Oost",
          sourceLogo: "tv",
          url: "https://www.rtvoost.nl",
          publishedAt: "2026-09-28",
          summary: "Nieuwe verkeersmaatregelen voorgesteld na petitie van verontruste ouders."
        }
      ];
      saveDb(db);
    }
    const sorted = [...db.externalNews].sort((a: any, b: any) => {
      const dA = new Date(a.publishedAt || 0).getTime();
      const dB = new Date(b.publishedAt || 0).getTime();
      return dB - dA;
    });
    res.json(sorted);
  });

  app.post("/api/admin/external-news", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.externalNews) db.externalNews = [];
      const { title, sourceName, sourceLogo, url, publishedAt, summary } = req.body;
      if (!title || !sourceName || !url) {
        return res.status(400).json({ error: "Titel, bronnaam en link zijn verplicht." });
      }
      const newItem = {
        id: "ext-" + Date.now() + "-" + Math.random().toString(36).substr(2, 4),
        title: title.trim(),
        sourceName: sourceName.trim(),
        sourceLogo: (sourceLogo || "newspaper").trim(),
        url: url.trim(),
        publishedAt: publishedAt || new Date().toISOString().split("T")[0],
        summary: (summary || "").trim(),
        createdAt: new Date().toISOString()
      };
      db.externalNews.unshift(newItem);
      saveDb(db);
      res.json(newItem);
    } catch (err: any) {
      console.error("[POST /api/admin/external-news ERROR]", err);
      res.status(500).json({ error: "Fout bij aanmaken extern nieuws: " + (err?.message || "Serverfout") });
    }
  });

  app.put("/api/admin/external-news/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.externalNews) db.externalNews = [];
      const idx = db.externalNews.findIndex((item: any) => item.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: "Extern nieuws niet gevonden" });

      const { title, sourceName, sourceLogo, url, publishedAt, summary } = req.body;
      db.externalNews[idx] = {
        ...db.externalNews[idx],
        title: title !== undefined ? title.trim() : db.externalNews[idx].title,
        sourceName: sourceName !== undefined ? sourceName.trim() : db.externalNews[idx].sourceName,
        sourceLogo: sourceLogo !== undefined ? sourceLogo.trim() : db.externalNews[idx].sourceLogo,
        url: url !== undefined ? url.trim() : db.externalNews[idx].url,
        publishedAt: publishedAt !== undefined ? publishedAt : db.externalNews[idx].publishedAt,
        summary: summary !== undefined ? summary.trim() : db.externalNews[idx].summary,
        updatedAt: new Date().toISOString()
      };
      saveDb(db);
      res.json(db.externalNews[idx]);
    } catch (err: any) {
      console.error("[PUT /api/admin/external-news ERROR]", err);
      res.status(500).json({ error: "Fout bij bewerken extern nieuws: " + (err?.message || "Serverfout") });
    }
  });

  app.delete("/api/admin/external-news/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.externalNews) db.externalNews = [];
      db.externalNews = db.externalNews.filter((item: any) => item.id !== req.params.id);
      saveDb(db);
      res.json({ message: "Extern nieuwsbericht verwijderd" });
    } catch (err: any) {
      console.error("[DELETE /api/admin/external-news ERROR]", err);
      res.status(500).json({ error: "Fout bij verwijderen extern nieuws: " + (err?.message || "Serverfout") });
    }
  });

  // Admin: Upload news article video (.mp4, .webm, .mov)
  app.post("/api/admin/news/upload-video", requireAuth, requireAdmin, upload.single("video"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen videobestand ontvangen" });
    }
    const ext = path.extname(req.file.originalname).toLowerCase();
    const allowed = [".mp4", ".webm", ".mov", ".m4v"];
    if (!allowed.includes(ext)) {
      return res.status(400).json({ error: `Alleen ${allowed.join(", ")} videobestanden zijn toegestaan` });
    }
    mirrorUploadToDist(path.join("uploads", "videos", req.file.filename));
    const url = `/uploads/videos/${req.file.filename}`;
    res.json({
      success: true,
      url,
      filename: req.file.originalname,
      size: req.file.size
    });
  });

  // Admin: Upload news podcast audio (.mp3, .m4a, .wav, .aac, .ogg)
  app.post("/api/admin/news/upload-audio", requireAuth, requireAdmin, upload.single("audio"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen audiobestand ontvangen" });
    }
    const ext = path.extname(req.file.originalname).toLowerCase();
    const allowed = [".mp3", ".m4a", ".wav", ".aac", ".ogg", ".flac"];
    if (!allowed.includes(ext)) {
      return res.status(400).json({ error: `Alleen ${allowed.join(", ")} audiobestanden zijn toegestaan` });
    }
    mirrorUploadToDist(path.join("uploads", "podcasts", req.file.filename));
    const url = `/uploads/podcasts/${req.file.filename}`;
    res.json({
      success: true,
      url,
      filename: req.file.originalname,
      size: req.file.size
    });
  });

  // Admin: Upload interactive .html dataproduct (Python Folium maps, Plotly charts, Altair, etc.)
  app.post("/api/admin/news/upload-dataproduct", requireAuth, requireAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen .html bestand ontvangen" });
    }
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (ext !== ".html" && ext !== ".htm") {
      return res.status(400).json({ error: "Alleen .html of .htm bestanden zijn toegestaan voor interactieve dataproducten" });
    }
    mirrorUploadToDist(path.join("uploads", "dataproducts", req.file.filename));
    const url = `/uploads/dataproducts/${req.file.filename}`;
    res.json({
      success: true,
      url,
      filename: req.file.originalname,
      size: req.file.size
    });
  });

  // Category Management Routes
  app.get("/api/categories", (req, res) => {
    const db = getDb();
    res.json(db.categories || []);
  });

  app.post("/api/admin/categories", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const { name, description, color, slug } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Categorienaam is verplicht" });
    }

    const trimmedName = name.trim();
    const cleanSlug = (slug && slug.trim() ? slug : trimmedName)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

    const exists = db.categories.some(
      (c: any) => c.name.toLowerCase() === trimmedName.toLowerCase() || c.slug === cleanSlug
    );
    if (exists) {
      return res.status(400).json({ error: "Een categorie met deze naam of slug bestaat al" });
    }

    const newCategory = {
      id: Date.now().toString(),
      name: trimmedName,
      slug: cleanSlug || `cat-${Date.now()}`,
      description: description ? description.trim() : "",
      color: color || "#EAB308",
      createdAt: new Date().toISOString()
    };

    db.categories.push(newCategory);
    saveDb(db);
    res.status(201).json(newCategory);
  });

  app.put("/api/admin/categories/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const index = db.categories.findIndex((c: any) => c.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: "Categorie niet gevonden" });

    const { name, description, color, slug } = req.body;
    const current = db.categories[index];

    let cleanSlug = current.slug;
    if (slug && slug.trim()) {
      cleanSlug = slug
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    }

    db.categories[index] = {
      ...current,
      name: name && name.trim() ? name.trim() : current.name,
      slug: cleanSlug,
      description: description !== undefined ? description.trim() : current.description,
      color: color || current.color || "#EAB308",
      updatedAt: new Date().toISOString()
    };

    saveDb(db);
    res.json(db.categories[index]);
  });

  app.delete("/api/admin/categories/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const cat = db.categories.find((c: any) => c.id === req.params.id);
    if (!cat) return res.status(404).json({ error: "Categorie niet gevonden" });

    db.categories = db.categories.filter((c: any) => c.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Categorie verwijderd" });
  });

  // Helper to extract only the place / city (plaats) from an address string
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

  function isEventExpired(item: any): boolean {
    if (!item || !item.date) return false;
    try {
      const rawDate = String(item.date).trim();
      const datePart = rawDate.split("T")[0];
      const parts = datePart.split("-").map(Number);
      if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
        const [year, month, day] = parts;
        let hours = 23;
        let minutes = 59;
        let seconds = 59;

        if (item.endTime) {
          const cleanTime = String(item.endTime).replace(".", ":").trim();
          const tParts = cleanTime.split(":");
          if (tParts.length >= 2 && !isNaN(Number(tParts[0])) && !isNaN(Number(tParts[1]))) {
            hours = Number(tParts[0]);
            minutes = Number(tParts[1]);
            seconds = 0;
          }
        }

        const eventDate = new Date(year, month - 1, day, hours, minutes, seconds);
        return eventDate.getTime() < Date.now();
      }

      const parsed = new Date(rawDate);
      if (!isNaN(parsed.getTime())) {
        if (!rawDate.includes(":") && !rawDate.includes("T")) {
          parsed.setHours(23, 59, 59, 999);
        }
        return parsed.getTime() < Date.now();
      }
    } catch {
      return false;
    }
    return false;
  }

  // ============================================================================
  // PARTNERPARTIJ FEDERATIE ROUTES (HMAC-SHA256 Server-to-Server)
  // ============================================================================
  const requireFederationAuth = (req: any, res: any, next: any) => {
    const check = verifyFederationSignature({
      method: req.method,
      path: req.originalUrl || req.url,
      rawBody: req.rawBody ?? (req.body && Object.keys(req.body).length > 0 ? JSON.stringify(req.body) : ""),
      timestampHeader: req.headers["x-partner-timestamp"] as string | undefined,
      signatureHeader: req.headers["x-partner-signature"] as string | undefined,
      senderSiteId: req.headers["x-partner-id"] as string | undefined,
    });
    if (!check.ok) {
      return res.status(check.status).json({ error: check.error || "Niet geautoriseerd" });
    }
    next();
  };

  app.get("/api/federation/events", requireFederationAuth, (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ownOrigin = own.baseUrl || resolveRequestOrigin(req);
    const sharedEvents = (db.events || [])
      .filter((e: any) => e && e.shareWithPartners && e.isPublished !== false)
      .map((e: any) => toPartnerEventExportPayload(e, ownOrigin));

    res.json({
      site: {
        id: own.siteId,
        name: own.siteName,
        baseUrl: ownOrigin,
      },
      events: sharedEvents,
    });
  });

  app.post("/api/federation/events/sync", requireFederationAuth, (req: any, res: any) => {
    const { action, event, federationUid, originSiteId, remoteEventId } = req.body || {};
    if (action === "delete") {
      const targetUid = federationUid || (originSiteId && remoteEventId ? `${originSiteId}:${remoteEventId}` : "");
      const removed = removeSyncedPartnerEvent(targetUid);
      invalidatePublicSiteSnapshot();
      return res.json({ success: true, action: "delete", removed });
    }

    if (!event || typeof event !== "object") {
      return res.status(400).json({ error: "Geen geldig evenement in sync-payload." });
    }

    const saved = upsertSyncedPartnerEvent(event);
    invalidatePublicSiteSnapshot();
    res.json({ success: true, action: "upsert", event: saved });
  });

  app.get("/api/federation/tickets/scan/:ticketCode", requireFederationAuth, (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();

    const localTicket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (localTicket) {
      const ev = findMergedEventById(db, localTicket.eventId);
      const isSharedOrPartner = Boolean(ev?.shareWithPartners || ev?.isPartnerEvent || localTicket.isSharedEvent);
      if (!isSharedOrPartner) {
        return res.status(404).json({ error: "Ticket behoort niet tot een gedeeld partner-evenement." });
      }
      return res.json({
        success: true,
        ticket: {
          id: localTicket.id,
          ticketCode: localTicket.ticketCode,
          eventId: localTicket.eventId,
          federationUid: ev?.federationUid || `${own.siteId}:${localTicket.eventId}`,
          eventTitle: ev?.title || localTicket.eventTitle || "Evenement",
          eventDate: ev?.date || localTicket.eventDate || "",
          eventTime: ev?.startTime || localTicket.eventTime || "19:30",
          eventCity: extractCity(ev?.address),
          eventAddress: ev?.address || "",
          fullName: localTicket.fullName,
          email: localTicket.email,
          phone: localTicket.phone || "",
          isMember: Boolean(localTicket.isMember),
          price: localTicket.price || 0,
          paid: localTicket.paid !== false,
          status: localTicket.status || "active",
          checkedIn: Boolean(localTicket.checkedIn),
          checkedInAt: localTicket.checkedInAt || null,
          checkInStatus: localTicket.checkInStatus || (localTicket.checkedIn ? "accepted" : "pending"),
          scannedBy: localTicket.scannedBy || null,
          rejectionReason: localTicket.rejectionReason || "",
          originSiteId: localTicket.originSiteId || own.siteId,
          originSiteName: localTicket.originSiteName || own.siteName,
        },
      });
    }

    const remoteTicket = findFederatedRemoteTicketByCode(code);
    if (remoteTicket) {
      const ev = findMergedEventById(db, remoteTicket.eventId) || findMergedEventById(db, remoteTicket.federationUid);
      return res.json({
        success: true,
        ticket: {
          ...remoteTicket,
          eventTitle: ev?.title || "Gezamenlijk evenement",
          eventDate: ev?.date || "",
          eventTime: ev?.startTime || "19:30",
          eventCity: extractCity(ev?.address),
          eventAddress: ev?.address || "",
        },
      });
    }

    return res.status(404).json({ error: "Geen ticket gevonden met deze code." });
  });

  app.post("/api/federation/tickets/:ticketCode/scan-decision", requireFederationAuth, (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const { decision = "accepted", reason = "", scannedBy = null } = req.body || {};

    let updatedPayload: any = null;
    const localTicket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (localTicket) {
      const ev = findMergedEventById(db, localTicket.eventId);
      if (decision === "accepted") {
        localTicket.checkedIn = true;
        localTicket.checkInStatus = "accepted";
        localTicket.checkedInAt = new Date().toISOString();
        localTicket.scannedBy = scannedBy || { id: "partner", name: "Partner Scanner", role: "partner" };
        localTicket.rejectionReason = "";
      } else if (decision === "rejected") {
        localTicket.checkedIn = false;
        localTicket.checkInStatus = "rejected";
        localTicket.checkedInAt = new Date().toISOString();
        localTicket.scannedBy = scannedBy || { id: "partner", name: "Partner Scanner", role: "partner" };
        localTicket.rejectionReason = String(reason || "Toegang geweigerd door partner").trim();
      } else {
        localTicket.checkedIn = false;
        localTicket.checkInStatus = "pending";
        localTicket.checkedInAt = null;
        localTicket.scannedBy = null;
        localTicket.rejectionReason = "";
      }
      saveDb(db);
      updatedPayload = {
        ...localTicket,
        eventTitle: ev?.title || localTicket.eventTitle,
        eventDate: ev?.date || localTicket.eventDate,
        eventTime: ev?.startTime || localTicket.eventTime,
        eventCity: extractCity(ev?.address),
        eventAddress: ev?.address || "",
        originSiteId: localTicket.originSiteId || own.siteId,
        originSiteName: localTicket.originSiteName || own.siteName,
      };
    }

    const remoteUpdated = updateFederatedRemoteTicketScan(
      code,
      decision,
      scannedBy || { id: "partner", name: "Partner Scanner", role: "partner" },
      reason
    );

    if (!updatedPayload && remoteUpdated) {
      const ev = findMergedEventById(db, remoteUpdated.eventId) || findMergedEventById(db, remoteUpdated.federationUid);
      updatedPayload = {
        ...remoteUpdated,
        eventTitle: ev?.title || "Gezamenlijk evenement",
        eventDate: ev?.date || "",
        eventTime: ev?.startTime || "19:30",
        eventCity: extractCity(ev?.address),
        eventAddress: ev?.address || "",
      };
    }

    if (!updatedPayload) {
      return res.status(404).json({ error: "Ticket niet gevonden op deze server." });
    }

    res.json({ success: true, ticket: updatedPayload });
  });

  app.post("/api/federation/tickets/upsert", requireFederationAuth, (req: any, res: any) => {
    const { ticket } = req.body || {};
    if (!ticket || typeof ticket !== "object" || !ticket.ticketCode) {
      return res.status(400).json({ error: "Ongeldig ticket-object." });
    }
    const db = getDb();
    const matchedEv =
      findMergedEventById(db, ticket.federationUid) ||
      findMergedEventById(db, ticket.remoteEventId) ||
      findMergedEventById(db, ticket.eventId);

    upsertFederatedRemoteTicket({
      ...ticket,
      eventId: matchedEv ? matchedEv.id : ticket.eventId,
      syncedAt: new Date().toISOString(),
    });
    res.json({ success: true });
  });

  app.post("/api/federation/tickets/cancel", requireFederationAuth, (req: any, res: any) => {
    const { ticketCode, reason } = req.body || {};
    if (!ticketCode) return res.status(400).json({ error: "Ticketcode ontbreekt." });

    const code = String(ticketCode).trim().toLowerCase();
    const db = getDb();
    const localTicket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );
    if (localTicket && localTicket.status !== "cancelled") {
      localTicket.status = "cancelled";
      localTicket.cancelledAt = new Date().toISOString();
      localTicket.cancelReason = reason || "Geannuleerd via partnerwebsite";
      saveDb(db);
    }
    updateFederatedRemoteTicketCancellation(code, reason);
    res.json({ success: true });
  });

  app.get("/api/admin/federation/status", requireAuth, requireAdmin, (_req: any, res: any) => {
    res.json(getFederationStatusSummary());
  });

  app.post("/api/admin/events/sync-partners", requireAuth, requireAdmin, async (_req: any, res: any) => {
    try {
      const result = await pullAllPartnerEvents();
      invalidatePublicSiteSnapshot();
      res.json({
        success: true,
        ...result,
        status: getFederationStatusSummary(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Synchronisatie mislukt" });
    }
  });

  // Events/Agenda Routes
  app.get("/api/events", (req: any, res: any) => {
    const db = getDb();
    // Parse token optionally to see if user is member or admin
    let isMember = false;
    let currentUserId: string | null = null;
    let isAdmin = false;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      try {
        const token = authHeader.split(" ")[1];
        const decoded: any = jwt.verify(token, JWT_SECRET);
        isMember = true;
        currentUserId = decoded.id;
        isAdmin = decoded.role === "admin";
      } catch (e) {
        // Token verification failed or expired, treat as guest
      }
    }

    let events = getMergedEvents(db).filter((e: any) => e && e.isPublished);
    if (!isMember) {
      events = events.filter((e: any) => e.isPublic);
    }

    const includeExpired = req.query.includeExpired === "true" || req.query.all === "true";
    if (!includeExpired) {
      events = events.filter((e: any) => !isEventExpired(e));
    }

    events.sort((a: any, b: any) => {
      const dateA = new Date(a.date).getTime();
      const dateB = new Date(b.date).getTime();
      return dateA - dateB;
    });

    // Sanitize event payload: strip PII (cancellations, attendees IDs, admin usernames) & hide exact address unless attending/admin
    const sanitizedEvents = events.map((e: any) => {
      const hasTicket = Boolean(
        currentUserId &&
          (db.eventTickets || []).some(
            (t: any) => t.eventId === e.id && t.userId === currentUserId && t.status === "active"
          )
      );
      const isAttending = Boolean((currentUserId && e.attendees?.includes(currentUserId)) || hasTicket);
      const canSeeFullAddress = Boolean(isAttending || isAdmin);
      const city = extractCity(e.address);
      const {
        cancellations: _canc,
        attendees: _att,
        tickets: _tkt,
        guestRegistrations: _gr,
        createdBy: _cb,
        createdByUsername: _cbu,
        updatedBy: _ub,
        updatedByUsername: _ubu,
        ...safeEvent
      } = e;

      const remoteCount = getFederatedRemoteTicketsForEvent(e).length;
      const baseCount = Array.isArray(e.attendees) ? e.attendees.length : Number(e.attendeesCount) || 0;

      return {
        ...safeEvent,
        city,
        address: canSeeFullAddress ? e.address : city,
        fullAddress: canSeeFullAddress ? e.address : undefined,
        attendeesCount: e.isPartnerEvent ? baseCount : baseCount + remoteCount,
        isAttending,
      };
    });

    res.json(sanitizedEvents);
  });

  const eventOgImageCache = new Map<string, { buffer: Buffer; cacheKey: string; timestamp: number }>();

  app.get(["/api/events/:id/og-image.jpg", "/api/events/:id/og-image"], async (req: any, res: any) => {
    try {
      const db = getDb();
      const targetId = String(req.params.id || "").toLowerCase();
      const ev = getMergedEvents(db).find(
        (e: any) => String(e.id).toLowerCase() === targetId || (e.slug && String(e.slug).toLowerCase() === targetId)
      );

      const rawTarget = (
        ev?.thumbnailUrl ||
        ev?.backgroundUrl ||
        ev?.headerUrl ||
        ev?.image ||
        ev?.imageUrl ||
        ev?.bannerUrl ||
        ev?.fotoUrl ||
        "/assets/markt-steenwijk.jpg"
      ).trim();

      const cacheKey = `${ev?.id || targetId}::${rawTarget}`;
      const cached = eventOgImageCache.get(String(ev?.id || targetId));
      if (cached && cached.cacheKey === cacheKey && Date.now() - cached.timestamp < 3600 * 1000 * 24) {
        res.setHeader("Content-Type", "image/jpeg");
        res.setHeader("Content-Length", cached.buffer.length);
        res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400");
        res.setHeader("Access-Control-Allow-Origin", "*");
        return res.send(cached.buffer);
      }

      let inputBuffer: Buffer | null = null;

      if (rawTarget.startsWith("http://") || rawTarget.startsWith("https://")) {
        const urlCheck = validatePartnerUrl(rawTarget);
        if (urlCheck.valid) {
          try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 4000);
            const response = await fetch(rawTarget, {
              signal: controller.signal,
              headers: { "User-Agent": "OnafhankelijkSteenwijkerland-OGBot/1.0" },
            });
            clearTimeout(timeout);
            if (response.ok) {
              const arr = await response.arrayBuffer();
              inputBuffer = Buffer.from(arr);
            }
          } catch (fetchErr) {
            console.warn("[EVENT OG IMAGE] Kon externe afbeelding niet downloaden:", rawTarget, fetchErr);
          }
        }
      }

      if (!inputBuffer && rawTarget) {
        const cleanPath = rawTarget.split("?")[0].replace(/^\/+/, "").replace(/\.\./g, "");
        const baseName = path.basename(cleanPath);
        const subdirs = ["events", "news", "wijken", "fractieleden", "videos", "documents"];

        const candidatePaths = [
          path.join(process.cwd(), "public", cleanPath),
          path.join(process.cwd(), "dist", cleanPath),
          path.join(process.cwd(), cleanPath),
          path.join(process.cwd(), "public", "assets", baseName),
          path.join(process.cwd(), "dist", "assets", baseName),
          path.join(process.cwd(), "public", "uploads", baseName),
          path.join(process.cwd(), "dist", "uploads", baseName),
        ];

        for (const sub of subdirs) {
          candidatePaths.push(path.join(process.cwd(), "public", "uploads", sub, baseName));
          candidatePaths.push(path.join(process.cwd(), "dist", "uploads", sub, baseName));
        }

        for (const p of candidatePaths) {
          if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            inputBuffer = fs.readFileSync(p);
            break;
          }
        }
      }

      if (!inputBuffer) {
        const defaultCandidates = [
          path.join(process.cwd(), "public", "assets", "markt-steenwijk.jpg"),
          path.join(process.cwd(), "dist", "assets", "markt-steenwijk.jpg"),
          path.join(process.cwd(), "public", "assets", "hero-banner.jpg"),
          path.join(process.cwd(), "public", "apple-touch-icon.png"),
        ];
        for (const p of defaultCandidates) {
          if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            inputBuffer = fs.readFileSync(p);
            break;
          }
        }
      }

      let finalBuffer: Buffer;
      const sharpLib = await getSafeSharp();

      if (inputBuffer) {
        if (sharpLib) {
          try {
            finalBuffer = await sharpLib(inputBuffer)
              .resize(1200, 630, {
                fit: "cover",
                position: "center",
              })
              .flatten({ background: { r: 15, g: 23, b: 42 } })
              .jpeg({
                quality: 82,
                progressive: true,
                mozjpeg: true,
              })
              .toBuffer();
          } catch {
            finalBuffer = inputBuffer;
          }
        } else {
          finalBuffer = inputBuffer;
        }
      } else if (sharpLib) {
        finalBuffer = await sharpLib({
          create: {
            width: 1200,
            height: 630,
            channels: 3,
            background: { r: 15, g: 23, b: 42 },
          },
        })
          .jpeg({ quality: 82 })
          .toBuffer();
      } else {
        finalBuffer = Buffer.from("");
      }

      if (eventOgImageCache.size > 200) {
        const firstKey = eventOgImageCache.keys().next().value;
        if (firstKey) eventOgImageCache.delete(firstKey);
      }
      eventOgImageCache.set(String(ev?.id || targetId), {
        buffer: finalBuffer,
        cacheKey,
        timestamp: Date.now(),
      });

      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Content-Length", finalBuffer.length);
      res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400");
      res.setHeader("Access-Control-Allow-Origin", "*");
      return res.send(finalBuffer);
    } catch (err) {
      console.error("[EVENT OG IMAGE FOUT]:", err);
      res.status(500).send("Fout bij genereren van evenement preview afbeelding");
    }
  });

  app.get("/api/events/:id", (req: any, res: any) => {
    const db = getDb();
    let isMember = false;
    let currentUserId: string | null = null;
    let isAdmin = false;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      try {
        const token = authHeader.split(" ")[1];
        const decoded: any = jwt.verify(token, JWT_SECRET);
        isMember = true;
        currentUserId = decoded.id;
        isAdmin = decoded.role === "admin";
      } catch (e) {
        // Token verification failed or expired, treat as guest
      }
    }

    const ev = findMergedEventById(db, req.params.id);
    if (!ev) {
      return res.status(404).json({ error: "Evenement niet gevonden" });
    }

    if (!ev.isPublished && !isMember) {
      return res.status(404).json({ error: "Evenement niet gevonden" });
    }

    const userTicket = currentUserId
      ? db.eventTickets?.find((t: any) => t.eventId === ev.id && t.userId === currentUserId && t.status === "active")
      : null;
    const isAttending = Boolean((currentUserId && ev.attendees?.includes(currentUserId)) || userTicket);

    const regDate = userTicket?.registeredAt || ev.createdAt || new Date().toISOString();
    const locationEval = evaluateLocationRelease(
      regDate,
      ev.date,
      ev.startTime,
      ev.locationHiddenUntil12h !== false
    );

    const canSeeFullAddress = Boolean(isAdmin || (isAttending && locationEval.isReleased));
    const city = extractCity(ev.address);

    const {
      cancellations: _canc,
      attendees: _att,
      tickets: _tkt,
      guestRegistrations: _gr,
      createdBy: _cb,
      createdByUsername: _cbu,
      updatedBy: _ub,
      updatedByUsername: _ubu,
      ...safeEvent
    } = ev;
    const remoteCount = getFederatedRemoteTicketsForEvent(ev).length;
    const baseCount = Array.isArray(ev.attendees) ? ev.attendees.length : Number(ev.attendeesCount) || 0;
    const attendeesCount = ev.isPartnerEvent ? baseCount : baseCount + remoteCount;

    if (!ev.isPublic && !isMember) {
      return res.json({
        ...safeEvent,
        city,
        address: "Locatie zichtbaar voor leden na inloggen",
        fullAddress: undefined,
        attendeesCount,
        isPrivateForUser: true,
        isAttending: false,
        locationStatus: { isReleased: false, message: "Besloten evenement" },
      });
    }

    res.json({
      ...safeEvent,
      city,
      address: canSeeFullAddress ? ev.address : city,
      fullAddress: canSeeFullAddress ? ev.address : undefined,
      attendeesCount,
      isAttending,
      ticketCode: userTicket?.ticketCode,
      locationStatus: locationEval,
    });
  });

  app.get("/api/admin/events", requireAuth, requireAdmin, (_req: any, res: any) => {
    const db = getDb();
    const merged = getMergedEvents(db).map((ev: any) => {
      const remoteCount = ev.isPartnerEvent ? 0 : getFederatedRemoteTicketsForEvent(ev).length;
      const localCount = Array.isArray(ev.attendees) ? ev.attendees.length : Number(ev.attendeesCount) || 0;
      return {
        ...ev,
        attendeesCount: ev.isPartnerEvent ? localCount : localCount + remoteCount,
      };
    });
    res.json(merged);
  });

  const uploadEventMedia = upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'backgroundImage', maxCount: 1 },
    { name: 'background', maxCount: 1 },
    { name: 'header', maxCount: 1 },
  ]);

  app.post("/api/admin/events", requireAuth, requireAdmin, (req: any, res: any, next: any) => {
    uploadEventMedia(req, res, (err: any) => {
      if (err) {
        return res.status(400).json({ error: `Fout bij uploaden van evenement-afbeelding: ${err.message}` });
      }
      next();
    });
  }, (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const {
      title,
      date,
      address,
      startTime,
      endTime,
      shortDescription,
      description,
      isPublic,
      isPublished,
      lat,
      lng,
      nonMemberPrice,
      ticketNotes,
      locationHiddenUntil12h,
      shareWithPartners,
    } = req.body;
    const files = (req.files as { [fieldname: string]: Express.Multer.File[] }) || {};
    const thumbFile = files?.['thumbnail']?.[0] || req.file;
    const bgFile = files?.['backgroundImage']?.[0] || files?.['background']?.[0] || files?.['header']?.[0];
    if (thumbFile) mirrorUploadToDist(path.join("uploads", "events", thumbFile.filename));
    if (bgFile) mirrorUploadToDist(path.join("uploads", "events", bgFile.filename));

    const thumbnailUrl = thumbFile ? `/uploads/events/${thumbFile.filename}` : '';
    const backgroundUrl = bgFile ? `/uploads/events/${bgFile.filename}` : '';

    const parsedPrice = nonMemberPrice !== undefined && nonMemberPrice !== "" ? Math.max(0, parseFloat(nonMemberPrice) || 0) : 0;
    const eventId = Date.now().toString();
    const shouldShareWithPartners = shareWithPartners === "true" || shareWithPartners === true;

    const newEvent: any = {
      id: eventId,
      federationUid: `${own.siteId}:${eventId}`,
      title: title || "",
      date: date || "",
      address: address || "",
      startTime: startTime || "",
      endTime: endTime || "",
      shortDescription: shortDescription || (description ? description.replace(/<[^>]*>/g, '').substring(0, 160) : ""),
      description: description || "",
      isPublic: isPublic === 'true' || isPublic === true,
      isPublished: isPublished === 'true' || isPublished === true,
      isCancelled: false,
      shareWithPartners: shouldShareWithPartners,
      nonMemberPrice: parsedPrice,
      ticketNotes: ticketNotes || "",
      locationHiddenUntil12h: locationHiddenUntil12h === undefined ? true : (locationHiddenUntil12h === 'true' || locationHiddenUntil12h === true),
      lat: lat ? parseFloat(lat) : undefined,
      lng: lng ? parseFloat(lng) : undefined,
      thumbnailUrl,
      backgroundUrl,
      attendees: [],
      createdAt: new Date().toISOString()
    };
    db.events.push(newEvent);
    saveDb(db);
    invalidatePublicSiteSnapshot();

    if (newEvent.shareWithPartners && newEvent.isPublished) {
      pushEventToAllPartners(newEvent, "upsert", resolveRequestOrigin(req)).catch((err) =>
        console.warn("[FEDERATION] Push nieuw evenement mislukt:", err)
      );
    }

    res.status(201).json(newEvent);
  });

  // Geocoding Proxy Route with Steenwijkerland Context
  app.get("/api/geocode", async (req, res) => {
    const query = ((req.query.q as string) || "").trim();
    if (!query) return res.status(400).json({ error: "Geen adres opgegeven" });

    try {
      let searchQuery = query;
      const lower = searchQuery.toLowerCase();
      if (
        !lower.includes("steenwijk") &&
        !lower.includes("steenwijkerland") &&
        !lower.includes("nederland") &&
        !lower.includes("overijssel")
      ) {
        searchQuery += ", Steenwijkerland, Nederland";
      }

      const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(
        searchQuery
      )}&limit=1&addressdetails=1`;

      const geoRes = await fetch(nominatimUrl, {
        headers: {
          "User-Agent": "OnafhankelijkSteenwijkerland-Portal/1.0 (info@onafhankelijksteenwijkerland.nl)",
          "Accept-Language": "nl",
        },
      });

      if (geoRes.ok) {
        const data: any = await geoRes.json();
        if (Array.isArray(data) && data.length > 0) {
          return res.json({
            lat: parseFloat(data[0].lat),
            lng: parseFloat(data[0].lon),
            displayName: data[0].display_name,
          });
        }
      }

      // Fallback: Steenwijkerland Kernen / Belangrijke locaties
      const knownLocations: Record<string, [number, number]> = {
        steenwijk: [52.7885, 6.1172],
        markt: [52.7901, 6.1186],
        "de meenthe": [52.7887, 6.113],
        meenthe: [52.7887, 6.113],
        oostermeenthe: [52.7932, 6.136],
        woldmeenthe: [52.7925, 6.104],
        tuk: [52.8022, 6.0965],
        oldemarkt: [52.8206, 5.9739],
        vollenhove: [52.6797, 5.9525],
        giethoorn: [52.7408, 6.0792],
        blokzijl: [52.7267, 5.9611],
        kuinre: [52.788, 5.841],
        "sint jansklooster": [52.6775, 6.0028],
        wanneperveen: [52.7058, 6.1264],
        willemsoord: [52.8258, 6.0667],
        "de blesse": [52.839, 6.046],
        scheerwolde: [52.7975, 5.9928],
        "belt-schutsloot": [52.6739, 6.0642],
        eesveen: [52.8122, 6.1369],
        onna: [52.7761, 6.1492],
        zuidveen: [52.7753, 6.1175],
        steenwijkerwold: [52.8078, 6.0658],
      };

      for (const [key, coords] of Object.entries(knownLocations)) {
        if (lower.includes(key)) {
          return res.json({
            lat: coords[0],
            lng: coords[1],
            displayName: `${query} (in de buurt van ${key}, Steenwijkerland)`,
          });
        }
      }

      // Default to Steenwijk center
      return res.json({
        lat: 52.7885,
        lng: 6.1172,
        displayName: query,
        fallback: true,
      });
    } catch (err) {
      return res.json({
        lat: 52.7885,
        lng: 6.1172,
        displayName: query,
        fallback: true,
      });
    }
  });

  app.put("/api/admin/events/:id", requireAuth, requireAdmin, (req: any, res: any, next: any) => {
    uploadEventMedia(req, res, (err: any) => {
      if (err) {
        return res.status(400).json({ error: `Fout bij uploaden van evenement-afbeelding: ${err.message}` });
      }
      next();
    });
  }, (req: any, res: any) => {
    if (String(req.params.id || "").startsWith("partner_")) {
      return res.status(403).json({
        error: "Dit is een partner-evenement en kan alleen bij de organiserende partij worden bewerkt.",
      });
    }
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ev = db.events.find((e: any) => e.id === req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });

    const wasSharedAndPublished = Boolean(ev.shareWithPartners && ev.isPublished);

    const {
      title,
      date,
      address,
      startTime,
      endTime,
      shortDescription,
      description,
      isPublic,
      isPublished,
      isCancelled,
      lat,
      lng,
      nonMemberPrice,
      ticketNotes,
      locationHiddenUntil12h,
      shareWithPartners,
      removeThumbnail,
      removeBackgroundImage
    } = req.body;

    if (title !== undefined) ev.title = title;
    if (date !== undefined) ev.date = date;
    if (address !== undefined) ev.address = address;
    if (startTime !== undefined) ev.startTime = startTime;
    if (endTime !== undefined) ev.endTime = endTime;
    if (shortDescription !== undefined) ev.shortDescription = shortDescription;
    if (description !== undefined) ev.description = description;
    if (isPublic !== undefined) ev.isPublic = isPublic === 'true' || isPublic === true;
    if (isPublished !== undefined) ev.isPublished = isPublished === 'true' || isPublished === true;
    if (isCancelled !== undefined) ev.isCancelled = isCancelled === 'true' || isCancelled === true;
    if (shareWithPartners !== undefined) ev.shareWithPartners = shareWithPartners === 'true' || shareWithPartners === true;
    if (!ev.federationUid) ev.federationUid = `${own.siteId}:${ev.id}`;
    if (nonMemberPrice !== undefined && nonMemberPrice !== "") ev.nonMemberPrice = Math.max(0, parseFloat(nonMemberPrice) || 0);
    if (ticketNotes !== undefined) ev.ticketNotes = ticketNotes;
    if (locationHiddenUntil12h !== undefined) ev.locationHiddenUntil12h = locationHiddenUntil12h === 'true' || locationHiddenUntil12h === true;
    if (lat !== undefined && lat !== "") ev.lat = parseFloat(lat);
    if (lng !== undefined && lng !== "") ev.lng = parseFloat(lng);

    const files = (req.files as { [fieldname: string]: Express.Multer.File[] }) || {};
    const thumbFile = files?.['thumbnail']?.[0] || req.file;
    const bgFile = files?.['backgroundImage']?.[0] || files?.['background']?.[0] || files?.['header']?.[0];

    if (thumbFile) {
      mirrorUploadToDist(path.join("uploads", "events", thumbFile.filename));
      ev.thumbnailUrl = `/uploads/events/${thumbFile.filename}`;
    } else if (removeThumbnail === 'true' || removeThumbnail === true) {
      ev.thumbnailUrl = '';
    }

    if (bgFile) {
      mirrorUploadToDist(path.join("uploads", "events", bgFile.filename));
      ev.backgroundUrl = `/uploads/events/${bgFile.filename}`;
    } else if (removeBackgroundImage === 'true' || removeBackgroundImage === true) {
      ev.backgroundUrl = '';
    }

    ev.updatedAt = new Date().toISOString();
    eventOgImageCache.delete(String(ev.id));
    saveDb(db);
    invalidatePublicSiteSnapshot();

    const origin = resolveRequestOrigin(req);
    if (ev.shareWithPartners && ev.isPublished) {
      pushEventToAllPartners(ev, "upsert", origin).catch((err) =>
        console.warn("[FEDERATION] Push bijgewerkt evenement mislukt:", err)
      );
    } else if (wasSharedAndPublished) {
      pushEventToAllPartners(ev, "delete", origin).catch((err) =>
        console.warn("[FEDERATION] Verwijderen gedeeld evenement bij partners mislukt:", err)
      );
    }

    res.json(ev);
  });

  app.delete("/api/admin/events/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    if (String(req.params.id || "").startsWith("partner_")) {
      return res.status(403).json({
        error: "Dit is een partner-evenement en kan alleen bij de organiserende partij worden verwijderd.",
      });
    }
    const db = getDb();
    const targetEv = db.events.find((e: any) => e.id === req.params.id);
    eventOgImageCache.delete(String(req.params.id));
    db.events = db.events.filter((e: any) => e.id !== req.params.id);
    saveDb(db);
    invalidatePublicSiteSnapshot();

    if (targetEv?.shareWithPartners) {
      pushEventToAllPartners(targetEv, "delete", resolveRequestOrigin(req)).catch((err) =>
        console.warn("[FEDERATION] Verwijderen evenement bij partners mislukt:", err)
      );
    }

    res.json({ message: "Evenement verwijderd" });
  });

  function calculateCancellationMetrics(
    registeredAtStr: string,
    cancelledAtStr: string,
    eventDateStr: string,
    eventStartTimeStr?: string
  ) {
    const regTime = new Date(registeredAtStr).getTime();
    const cancelTime = new Date(cancelledAtStr).getTime();
    const timeStr = eventStartTimeStr && eventStartTimeStr.trim() ? eventStartTimeStr.trim() : "19:00";
    const [h, m] = timeStr.split(":").map((n) => parseInt(n, 10) || 0);
    const evStart = new Date(eventDateStr);
    evStart.setHours(h, m, 0, 0);

    const hoursBeforeEvent = Math.max(0, Math.round(((evStart.getTime() - cancelTime) / (1000 * 60 * 60)) * 10) / 10);
    const hoursAfterRegistration = Math.max(0, Math.round(((cancelTime - regTime) / (1000 * 60 * 60)) * 10) / 10);

    return { hoursBeforeEvent, hoursAfterRegistration };
  }

  // Admin: Get all attendees (members, guests & federated partner registrations) for an event
  app.get("/api/admin/events/:id/attendees", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });

    const activeTickets = (db.eventTickets || []).filter(
      (t: any) => t.eventId === ev.id && t.status !== "cancelled"
    );

    const ticketUserIds = new Set(activeTickets.map((t: any) => t.userId).filter(Boolean));
    const legacyMemberAttendees = (ev.attendees || [])
      .filter((uid: string) => !ticketUserIds.has(uid))
      .map((uid: string) => {
        const u = db.users.find((user: any) => user.id === uid);
        if (!u) return null;
        return {
          id: `legacy_${u.id}`,
          ticketCode: "LID-" + u.id.slice(-4),
          eventId: ev.id,
          userId: u.id,
          fullName: u.fullName || u.username,
          email: u.username,
          phone: u.phone || "",
          isMember: true,
          registeredAt: ev.createdAt || new Date().toISOString(),
          price: 0,
          paid: true,
          status: "active",
          checkedIn: false,
        };
      })
      .filter(Boolean);

    const seenTicketCodes = new Set(
      activeTickets.map((t: any) => String(t.ticketCode || "").toLowerCase()).filter(Boolean)
    );
    const remoteTickets = getFederatedRemoteTicketsForEvent(ev)
      .filter((rt) => !seenTicketCodes.has(String(rt.ticketCode || "").toLowerCase()))
      .map((rt) => ({
        ...rt,
        isPartnerTicket: true,
      }));

    const allAttendees = [...activeTickets, ...legacyMemberAttendees, ...remoteTickets];
    res.json(allAttendees);
  });

  // Admin: Get cancellations for a specific event
  app.get("/api/admin/events/:id/cancellations", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const cancellations = (db.eventCancellations || []).filter(
      (c: any) => c.eventId === req.params.id
    );
    res.json(cancellations);
  });

  // Admin: Comprehensive Cancellation & Attendee Analytics
  app.get("/api/admin/events/cancellations/analytics", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const cancellations = db.eventCancellations || [];
    const tickets = db.eventTickets || [];

    const totalCancellations = cancellations.length;
    const activeTickets = tickets.filter((t: any) => t.status === "active").length;

    const sumHoursBefore = cancellations.reduce((acc: number, c: any) => acc + (c.hoursBeforeEvent || 0), 0);
    const avgHoursBeforeEvent = totalCancellations > 0 ? Math.round((sumHoursBefore / totalCancellations) * 10) / 10 : 0;

    const sumHoursAfterReg = cancellations.reduce((acc: number, c: any) => acc + (c.hoursAfterRegistration || 0), 0);
    const avgHoursAfterRegistration = totalCancellations > 0 ? Math.round((sumHoursAfterReg / totalCancellations) * 10) / 10 : 0;

    const reasonsMap: Record<string, number> = {};
    for (const c of cancellations) {
      const reason = (c.reason || "Niet opgegeven").trim();
      reasonsMap[reason] = (reasonsMap[reason] || 0) + 1;
    }

    const totalInteractions = activeTickets + totalCancellations;
    const cancellationRate = totalInteractions > 0 ? Math.round((totalCancellations / totalInteractions) * 1000) / 10 : 0;

    res.json({
      summary: {
        totalRegistrations: totalInteractions,
        activeAttendees: activeTickets,
        totalCancellations,
        cancellationRate,
        avgHoursBeforeEvent,
        avgHoursAfterRegistration,
      },
      reasonsBreakdown: reasonsMap,
      allCancellations: cancellations.sort(
        (a: any, b: any) => new Date(b.cancelledAt).getTime() - new Date(a.cancelledAt).getTime()
      ),
    });
  });

  // Volunteer & Admin: Lookup scanned ticket (Local + Cross-Site Partner Federation)
  app.get("/api/tickets/scan/:ticketCode", requireAuth, requireVolunteerOrAdmin, async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const localTicket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (localTicket) {
      const ev = findMergedEventById(db, localTicket.eventId);
      const isFederated = Boolean(ev?.shareWithPartners || ev?.isPartnerEvent || localTicket.isSharedEvent);

      // If shared event, query partner for potentially fresher scan status without blocking if offline
      let partnerFreshTicket: any = null;
      if (isFederated) {
        const partnerLookup = await lookupTicketOnPartners(code).catch(() => null);
        if (partnerLookup?.ticket) {
          partnerFreshTicket = partnerLookup.ticket;
          if (
            partnerFreshTicket.checkedInAt &&
            (!localTicket.checkedInAt || new Date(partnerFreshTicket.checkedInAt).getTime() > new Date(localTicket.checkedInAt).getTime())
          ) {
            localTicket.checkedIn = Boolean(partnerFreshTicket.checkedIn);
            localTicket.checkInStatus = partnerFreshTicket.checkInStatus || "pending";
            localTicket.checkedInAt = partnerFreshTicket.checkedInAt;
            localTicket.scannedBy = partnerFreshTicket.scannedBy || null;
            localTicket.rejectionReason = partnerFreshTicket.rejectionReason || "";
            saveDb(db);
          }
        }
      }

      return res.json({
        success: true,
        ticket: {
          id: localTicket.id,
          ticketCode: localTicket.ticketCode,
          eventId: localTicket.eventId,
          eventTitle: ev?.title || localTicket.eventTitle || "Evenement",
          eventDate: ev?.date || localTicket.eventDate || "",
          eventTime: ev?.startTime || localTicket.eventTime || "19:30",
          eventCity: ev?.city || extractCity(ev?.address) || "Steenwijkerland",
          eventAddress: ev?.fullAddress || ev?.address || "",
          fullName: localTicket.fullName,
          email: localTicket.email,
          phone: localTicket.phone || "",
          isMember: Boolean(localTicket.isMember),
          price: localTicket.price || 0,
          paid: localTicket.paid !== false,
          status: localTicket.status || "active",
          checkedIn: Boolean(localTicket.checkedIn),
          checkedInAt: localTicket.checkedInAt || null,
          checkInStatus: localTicket.checkInStatus || (localTicket.checkedIn ? "accepted" : "pending"),
          scannedBy: localTicket.scannedBy || null,
          rejectionReason: localTicket.rejectionReason || "",
          isPartnerTicket: Boolean(ev?.isPartnerEvent),
          originSiteId: localTicket.originSiteId || own.siteId,
          originSiteName: localTicket.originSiteName || own.siteName,
        },
      });
    }

    // Not in local DB: ask configured partners directly and check remote cache
    const partnerLookup = await lookupTicketOnPartners(code);
    if (partnerLookup?.ticket) {
      const pt = partnerLookup.ticket;
      return res.json({
        success: true,
        ticket: {
          ...pt,
          isPartnerTicket: true,
          originSiteId: pt.originSiteId || partnerLookup.partner.siteId,
          originSiteName: pt.originSiteName || partnerLookup.partner.siteName,
        },
      });
    }

    const cachedRemote = findFederatedRemoteTicketByCode(code);
    if (cachedRemote) {
      const ev = findMergedEventById(db, cachedRemote.eventId) || findMergedEventById(db, cachedRemote.federationUid);
      return res.json({
        success: true,
        ticket: {
          ...cachedRemote,
          eventTitle: ev?.title || "Gezamenlijk evenement",
          eventDate: ev?.date || "",
          eventTime: ev?.startTime || "19:30",
          eventCity: extractCity(ev?.address),
          eventAddress: ev?.address || "",
          isPartnerTicket: true,
        },
      });
    }

    return res.status(404).json({ error: "Geen ticket gevonden met deze code." });
  });

  // Volunteer & Admin: Process door scan decision (accept or reject) across local & partner sites
  app.post("/api/tickets/:ticketCode/scan-decision", requireAuth, requireVolunteerOrAdmin, async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const { decision, reason } = req.body; // 'accepted' | 'rejected' | 'reset'

    if (decision !== "accepted" && decision !== "rejected" && decision !== "reset" && decision !== "pending") {
      return res.status(400).json({ error: "Ongeldige beslissing. Gebruik 'accepted', 'rejected' of 'reset'." });
    }

    const scannedBy = {
      id: req.user.id,
      name: req.user.fullName || req.user.username,
      role: req.user.role || "vrijwilliger",
    };

    const ticket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (ticket) {
      if (decision === "accepted") {
        ticket.checkedIn = true;
        ticket.checkInStatus = "accepted";
        ticket.checkedInAt = new Date().toISOString();
        ticket.scannedBy = scannedBy;
        ticket.rejectionReason = "";
      } else if (decision === "rejected") {
        ticket.checkedIn = false;
        ticket.checkInStatus = "rejected";
        ticket.checkedInAt = new Date().toISOString();
        ticket.scannedBy = scannedBy;
        ticket.rejectionReason = String(reason || "Toegang geweigerd").trim();
      } else {
        ticket.checkedIn = false;
        ticket.checkInStatus = "pending";
        ticket.checkedInAt = null;
        ticket.scannedBy = null;
        ticket.rejectionReason = "";
      }

      saveDb(db);

      const ev = findMergedEventById(db, ticket.eventId);
      if (ev?.shareWithPartners || ev?.isPartnerEvent || ticket.isSharedEvent) {
        await forwardScanDecisionToPartners({
          ticketCode: ticket.ticketCode,
          decision,
          reason,
          scannedBy,
          targetOriginSiteId: ev?.partnerSource?.siteId,
        }).catch((err) => console.warn("[FEDERATION] Forward scan-decision mislukt:", err));
      }

      return res.json({
        success: true,
        message:
          decision === "accepted"
            ? `Toegang geaccepteerd voor ${ticket.fullName}`
            : decision === "rejected"
            ? `Toegang geweigerd voor ${ticket.fullName}`
            : `Status gereset voor ${ticket.fullName}`,
        ticket: {
          id: ticket.id,
          ticketCode: ticket.ticketCode,
          eventId: ticket.eventId,
          eventTitle: ev?.title || ticket.eventTitle,
          eventDate: ev?.date || ticket.eventDate,
          eventTime: ev?.startTime || ticket.eventTime,
          eventCity: ev?.city || extractCity(ev?.address),
          eventAddress: ev?.fullAddress || ev?.address,
          fullName: ticket.fullName,
          email: ticket.email,
          phone: ticket.phone,
          isMember: ticket.isMember,
          price: ticket.price,
          paid: ticket.paid,
          status: ticket.status,
          checkedIn: ticket.checkedIn,
          checkedInAt: ticket.checkedInAt,
          checkInStatus: ticket.checkInStatus,
          scannedBy: ticket.scannedBy,
          rejectionReason: ticket.rejectionReason,
          isPartnerTicket: Boolean(ev?.isPartnerEvent),
          originSiteId: ticket.originSiteId || own.siteId,
          originSiteName: ticket.originSiteName || own.siteName,
        },
      });
    }

    // Remote partner ticket: update cache + forward to partners
    const remoteUpdated = updateFederatedRemoteTicketScan(code, decision, scannedBy, reason);
    const forwarded = await forwardScanDecisionToPartners({
      ticketCode: code,
      decision,
      reason,
      scannedBy,
      targetOriginSiteId: remoteUpdated?.originSiteId,
    });

    const resultingTicket = forwarded.ticket || remoteUpdated;
    if (!resultingTicket) {
      return res.status(404).json({ error: "Ticket niet gevonden (ook niet bij verbonden partnerpartijen)." });
    }

    const ev = findMergedEventById(db, resultingTicket.eventId) || findMergedEventById(db, resultingTicket.federationUid);
    res.json({
      success: true,
      message:
        decision === "accepted"
          ? `Toegang geaccepteerd voor ${resultingTicket.fullName}`
          : decision === "rejected"
          ? `Toegang geweigerd voor ${resultingTicket.fullName}`
          : `Status gereset voor ${resultingTicket.fullName}`,
      ticket: {
        ...resultingTicket,
        eventTitle: resultingTicket.eventTitle || ev?.title || "Gezamenlijk evenement",
        eventDate: resultingTicket.eventDate || ev?.date || "",
        eventTime: resultingTicket.eventTime || ev?.startTime || "19:30",
        eventCity: resultingTicket.eventCity || extractCity(ev?.address),
        eventAddress: resultingTicket.eventAddress || ev?.address || "",
        isPartnerTicket: true,
      },
    });
  });

  // Admin & Volunteer: Check-in / status update ticket at the door from Agendabeheer
  app.post("/api/admin/events/tickets/:ticketCode/checkin", requireAuth, requireVolunteerOrAdmin, async (req: any, res: any) => {
    const db = getDb();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const { decision = "accepted", reason = "" } = req.body || {};

    const scannedBy = {
      id: req.user.id,
      name: req.user.fullName || req.user.username,
      role: req.user.role,
    };

    const ticket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (ticket) {
      if (decision === "rejected") {
        ticket.checkedIn = false;
        ticket.checkInStatus = "rejected";
        ticket.checkedInAt = new Date().toISOString();
        ticket.scannedBy = scannedBy;
        ticket.rejectionReason = String(reason || "Geweigerd door beheerder").trim();
      } else if (decision === "reset" || decision === "pending") {
        ticket.checkedIn = false;
        ticket.checkInStatus = "pending";
        ticket.checkedInAt = null;
        ticket.scannedBy = null;
        ticket.rejectionReason = "";
      } else {
        ticket.checkedIn = true;
        ticket.checkInStatus = "accepted";
        ticket.checkedInAt = new Date().toISOString();
        ticket.scannedBy = scannedBy;
        ticket.rejectionReason = "";
      }

      saveDb(db);
      const ev = findMergedEventById(db, ticket.eventId);
      if (ev?.shareWithPartners || ev?.isPartnerEvent || ticket.isSharedEvent) {
        await forwardScanDecisionToPartners({
          ticketCode: ticket.ticketCode,
          decision,
          reason,
          scannedBy,
          targetOriginSiteId: ev?.partnerSource?.siteId,
        }).catch(() => {});
      }

      return res.json({
        success: true,
        message:
          decision === "rejected"
            ? `Ticket #${ticket.ticketCode} voor ${ticket.fullName} gemarkeerd als geweigerd.`
            : decision === "reset"
            ? `Ticket #${ticket.ticketCode} voor ${ticket.fullName} gereset.`
            : `Ticket #${ticket.ticketCode} voor ${ticket.fullName} succesvol ingecheckt!`,
        ticket,
      });
    }

    const remoteUpdated = updateFederatedRemoteTicketScan(code, decision, scannedBy, reason);
    const forwarded = await forwardScanDecisionToPartners({
      ticketCode: code,
      decision,
      reason,
      scannedBy,
      targetOriginSiteId: remoteUpdated?.originSiteId,
    });
    const finalTicket = forwarded.ticket || remoteUpdated;
    if (!finalTicket) return res.status(404).json({ error: "Ticket niet gevonden" });

    res.json({
      success: true,
      message:
        decision === "rejected"
          ? `Ticket #${finalTicket.ticketCode} voor ${finalTicket.fullName} gemarkeerd als geweigerd.`
          : decision === "reset"
          ? `Ticket #${finalTicket.ticketCode} voor ${finalTicket.fullName} gereset.`
          : `Ticket #${finalTicket.ticketCode} voor ${finalTicket.fullName} succesvol ingecheckt!`,
      ticket: finalTicket,
    });
  });

  // Member Registration: Ingelogd lid meldt zich aan
  app.post("/api/events/:id/attend", requireAuth, async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });
    if (ev.isCancelled) return res.status(400).json({ error: "Evenement is geannuleerd" });

    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    if (!ev.isPartnerEvent) {
      if (!Array.isArray(ev.attendees)) ev.attendees = [];
      if (!ev.attendees.includes(req.user.id)) {
        ev.attendees.push(req.user.id);
      }
    }

    if (!db.eventTickets) db.eventTickets = [];
    let ticket = db.eventTickets.find(
      (t: any) => t.eventId === ev.id && t.userId === req.user.id && t.status === "active"
    );

    const origin = resolveRequestOrigin(req);

    if (!ticket) {
      const ticketCode = String(Math.floor(10000 + Math.random() * 90000));
      ticket = {
        id: "tkt_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
        ticketCode,
        eventId: ev.id,
        federationUid: ev.federationUid || `${own.siteId}:${ev.id}`,
        remoteEventId: ev.remoteEventId,
        isSharedEvent: Boolean(ev.shareWithPartners || ev.isPartnerEvent),
        originSiteId: own.siteId,
        originSiteName: own.siteName,
        eventTitle: ev.title,
        eventDate: ev.date,
        eventTime: ev.startTime || "19:30",
        userId: user.id,
        fullName: user.fullName || user.username,
        email: user.username,
        phone: user.phone || "",
        isMember: true,
        registeredAt: new Date().toISOString(),
        price: 0,
        paid: true,
        status: "active",
        checkedIn: false,
      };
      db.eventTickets.push(ticket);
      saveDb(db);

      if (ev.shareWithPartners || ev.isPartnerEvent) {
        syncTicketUpsertToPartners(
          {
            id: ticket.id,
            ticketCode: ticket.ticketCode,
            eventId: ev.remoteEventId || ev.id,
            remoteEventId: ev.remoteEventId || ev.id,
            federationUid: ticket.federationUid,
            originSiteId: own.siteId,
            originSiteName: own.siteName,
            fullName: ticket.fullName,
            email: ticket.email,
            phone: ticket.phone,
            isMember: true,
            price: 0,
            paid: true,
            status: "active",
            registeredAt: ticket.registeredAt,
            checkedIn: false,
            checkedInAt: null,
            checkInStatus: "pending",
            syncedAt: new Date().toISOString(),
          },
          ev.partnerSource?.siteId
        ).catch((err) => console.warn("[FEDERATION] Sync lid-ticket mislukt:", err));
      }

      // Verzend e-mail met unieke QR-code en locatie status
      try {
        const locationEval = evaluateLocationRelease(
          ticket.registeredAt,
          ev.date,
          ev.startTime,
          ev.locationHiddenUntil12h !== false
        );

        const qrBuffer = await generateTicketQRCodeBuffer(`${origin}/ticket/${ticket.ticketCode}`);
        const emailHtml = buildTicketEmailHtml({
          ticket,
          event: ev,
          isLocationReleased: locationEval.isReleased,
          releaseDate: locationEval.releaseDate,
          origin,
          qrCodeCidOrDataUrl: "cid:ticket_qr",
        });

        await sendEmailViaSMTP(
          ticket.email,
          `Ticket: ${ev.title} #${ticket.ticketCode}`,
          emailHtml,
          `Uw toegangscode voor ${ev.title} is #${ticket.ticketCode}. Bekijk uw ticket online: ${origin}/ticket/${ticket.ticketCode}`,
          undefined,
          [
            {
              filename: `ticket-${ticket.ticketCode}.png`,
              content: qrBuffer,
              cid: "ticket_qr",
            },
          ]
        );
      } catch (err: any) {
        console.error("Error sending member ticket email:", err);
      }
    } else {
      saveDb(db);
    }

    const locationEval = evaluateLocationRelease(
      ticket.registeredAt,
      ev.date,
      ev.startTime,
      ev.locationHiddenUntil12h !== false
    );

    res.json({
      message: "Succesvol aangemeld",
      ticketCode: ticket.ticketCode,
      ticketUrl: `${origin}/ticket/${ticket.ticketCode}`,
      address: locationEval.isReleased ? ev.address : extractCity(ev.address),
      fullAddress: locationEval.isReleased ? ev.address : undefined,
      city: extractCity(ev.address),
      locationStatus: locationEval,
    });
  });

  // Anonymous / Guest Registration (for public events with price 0)
  app.post("/api/events/:id/guest-register", async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });
    if (ev.isCancelled) return res.status(400).json({ error: "Evenement is geannuleerd" });
    if (!ev.isPublic) {
      return res.status(403).json({ error: "Dit evenement is besloten en uitsluitend toegankelijk voor leden." });
    }

    const { fullName, email, phone } = req.body || {};
    if (!fullName || typeof fullName !== "string" || !fullName.trim()) {
      return res.status(400).json({ error: "Vul alstublieft uw naam in." });
    }
    const cleanEmail = String(email || "").trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in om uw ticket te kunnen ontvangen." });
    }

    if (ev.nonMemberPrice && ev.nonMemberPrice > 0) {
      return res.status(400).json({
        error: `Voor niet-leden geldt een toegangsprijs van €${ev.nonMemberPrice.toFixed(2)}. Gebruik de betaalknop om uw ticket te boeken.`,
        requiresPayment: true,
        price: ev.nonMemberPrice,
      });
    }

    if (!db.eventTickets) db.eventTickets = [];
    const existingTicket = db.eventTickets.find(
      (t: any) => t.eventId === ev.id && t.email.toLowerCase() === cleanEmail && t.status === "active"
    );
    if (existingTicket) {
      const origin = resolveRequestOrigin(req);
      return res.json({
        success: true,
        alreadyRegistered: true,
        message: "U bent al aangemeld voor dit evenement!",
        ticketCode: existingTicket.ticketCode,
        ticketUrl: `${origin}/ticket/${existingTicket.ticketCode}`,
      });
    }

    const ticketCode = String(Math.floor(10000 + Math.random() * 90000));
    const newTicket: any = {
      id: "tkt_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
      ticketCode,
      eventId: ev.id,
      federationUid: ev.federationUid || `${own.siteId}:${ev.id}`,
      remoteEventId: ev.remoteEventId,
      isSharedEvent: Boolean(ev.shareWithPartners || ev.isPartnerEvent),
      originSiteId: own.siteId,
      originSiteName: own.siteName,
      eventTitle: ev.title,
      eventDate: ev.date,
      eventTime: ev.startTime || "19:30",
      userId: null,
      fullName: fullName.trim(),
      email: cleanEmail,
      phone: phone ? String(phone).trim() : "",
      isMember: false,
      registeredAt: new Date().toISOString(),
      price: 0,
      paid: true,
      status: "active",
      checkedIn: false,
    };

    db.eventTickets.push(newTicket);
    if (!ev.isPartnerEvent) {
      if (!Array.isArray(ev.attendees)) ev.attendees = [];
      ev.attendees.push(newTicket.id);
    }
    saveDb(db);

    if (ev.shareWithPartners || ev.isPartnerEvent) {
      syncTicketUpsertToPartners(
        {
          id: newTicket.id,
          ticketCode: newTicket.ticketCode,
          eventId: ev.remoteEventId || ev.id,
          remoteEventId: ev.remoteEventId || ev.id,
          federationUid: newTicket.federationUid,
          originSiteId: own.siteId,
          originSiteName: own.siteName,
          fullName: newTicket.fullName,
          email: newTicket.email,
          phone: newTicket.phone,
          isMember: false,
          price: 0,
          paid: true,
          status: "active",
          registeredAt: newTicket.registeredAt,
          checkedIn: false,
          checkedInAt: null,
          checkInStatus: "pending",
          syncedAt: new Date().toISOString(),
        },
        ev.partnerSource?.siteId
      ).catch((err) => console.warn("[FEDERATION] Sync gast-ticket mislukt:", err));
    }

    const origin = resolveRequestOrigin(req);
    const locationEval = evaluateLocationRelease(
      newTicket.registeredAt,
      ev.date,
      ev.startTime,
      ev.locationHiddenUntil12h !== false
    );

    try {
      const qrBuffer = await generateTicketQRCodeBuffer(`${origin}/ticket/${newTicket.ticketCode}`);
      const emailHtml = buildTicketEmailHtml({
        ticket: newTicket,
        event: ev,
        isLocationReleased: locationEval.isReleased,
        releaseDate: locationEval.releaseDate,
        origin,
        qrCodeCidOrDataUrl: "cid:ticket_qr",
      });

      await sendEmailViaSMTP(
        newTicket.email,
        `Ticket: ${ev.title} #${newTicket.ticketCode}`,
        emailHtml,
        `Uw toegangscode voor ${ev.title} is #${newTicket.ticketCode}. Bekijk uw digitale ticket via: ${origin}/ticket/${newTicket.ticketCode}`,
        undefined,
        [
          {
            filename: `ticket-${newTicket.ticketCode}.png`,
            content: qrBuffer,
            cid: "ticket_qr",
          },
        ]
      );
    } catch (err: any) {
      console.error("Error sending guest ticket email:", err);
    }

    res.status(201).json({
      success: true,
      message: "Aanmelding succesvol! Uw ticket met QR-code is verzonden naar uw e-mailadres.",
      ticketCode: newTicket.ticketCode,
      ticketUrl: `${origin}/ticket/${newTicket.ticketCode}`,
      locationStatus: locationEval,
    });
  });

  // Anonymous / Guest Checkout for paid non-member tickets (no cashback)
  app.post("/api/events/:id/guest-checkout", async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });
    if (ev.isCancelled) return res.status(400).json({ error: "Evenement is geannuleerd" });
    if (!ev.isPublic) {
      return res.status(403).json({ error: "Dit evenement is besloten en uitsluitend toegankelijk voor leden." });
    }

    const { fullName, email, phone } = req.body || {};
    if (!fullName || typeof fullName !== "string" || !fullName.trim()) {
      return res.status(400).json({ error: "Vul alstublieft uw naam in." });
    }
    const cleanEmail = String(email || "").trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const price = ev.nonMemberPrice && ev.nonMemberPrice > 0 ? ev.nonMemberPrice : 0;
    if (price <= 0) {
      return res.status(400).json({ error: "Dit evenement is gratis. Gebruik de gratis aanmeldoptie." });
    }

    const origin = resolveRequestOrigin(req);
    const ticketCode = String(Math.floor(10000 + Math.random() * 90000));

    if (!db.eventTickets) db.eventTickets = [];
    const pendingTicket: any = {
      id: "tkt_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
      ticketCode,
      eventId: ev.id,
      federationUid: ev.federationUid || `${own.siteId}:${ev.id}`,
      remoteEventId: ev.remoteEventId,
      isSharedEvent: Boolean(ev.shareWithPartners || ev.isPartnerEvent),
      originSiteId: own.siteId,
      originSiteName: own.siteName,
      eventTitle: ev.title,
      eventDate: ev.date,
      eventTime: ev.startTime || "19:30",
      userId: null,
      fullName: fullName.trim(),
      email: cleanEmail,
      phone: phone ? String(phone).trim() : "",
      isMember: false,
      registeredAt: new Date().toISOString(),
      price,
      paid: false,
      status: "pending_payment",
      checkedIn: false,
    };
    db.eventTickets.push(pendingTicket);
    saveDb(db);

    const stripe = getStripe();
    if (!stripe) {
      console.warn("[STRIPE] Geen Stripe secret key geconfigureerd. Ticket direct geactiveerd in testmodus.");
      pendingTicket.paid = true;
      pendingTicket.status = "active";
      pendingTicket.paymentMethod = "demo_no_stripe_key";
      if (!ev.isPartnerEvent) {
        if (!Array.isArray(ev.attendees)) ev.attendees = [];
        ev.attendees.push(pendingTicket.id);
      }
      saveDb(db);

      if (ev.shareWithPartners || ev.isPartnerEvent) {
        syncTicketUpsertToPartners(
          {
            id: pendingTicket.id,
            ticketCode: pendingTicket.ticketCode,
            eventId: ev.remoteEventId || ev.id,
            remoteEventId: ev.remoteEventId || ev.id,
            federationUid: pendingTicket.federationUid,
            originSiteId: own.siteId,
            originSiteName: own.siteName,
            fullName: pendingTicket.fullName,
            email: pendingTicket.email,
            phone: pendingTicket.phone,
            isMember: false,
            price,
            paid: true,
            status: "active",
            registeredAt: pendingTicket.registeredAt,
            checkedIn: false,
            checkedInAt: null,
            checkInStatus: "pending",
            syncedAt: new Date().toISOString(),
          },
          ev.partnerSource?.siteId
        ).catch(() => {});
      }

      try {
        const locationEval = evaluateLocationRelease(
          pendingTicket.registeredAt,
          ev.date,
          ev.startTime,
          ev.locationHiddenUntil12h !== false
        );
        const qrBuffer = await generateTicketQRCodeBuffer(`${origin}/ticket/${pendingTicket.ticketCode}`);
        const emailHtml = buildTicketEmailHtml({
          ticket: pendingTicket,
          event: ev,
          isLocationReleased: locationEval.isReleased,
          releaseDate: locationEval.releaseDate,
          origin,
          qrCodeCidOrDataUrl: "cid:ticket_qr",
        });
        await sendEmailViaSMTP(
          pendingTicket.email,
          `Ticket: ${ev.title} #${pendingTicket.ticketCode}`,
          emailHtml,
          `Uw toegangscode voor ${ev.title} is #${pendingTicket.ticketCode}.`
        );
      } catch (mailErr: any) {
        console.warn("Failed sending initial ticket email:", mailErr?.message || mailErr);
      }

      return res.json({
        success: true,
        checkoutUrl: `${origin}/ticket/${pendingTicket.ticketCode}?payment=success`,
      });
    }

    try {
      const session = await stripe.checkout.sessions.create({
        payment_method_types: ["card", "ideal", "bancontact"],
        line_items: [
          {
            price_data: {
              currency: "eur",
              product_data: {
                name: `Toegangsticket: ${ev.title}`,
                description: `${ev.ticketNotes || "Toegangsbewijs"} (Definitieve inschrijving, geen cashback bij afmelding)`,
              },
              unit_amount: Math.round(price * 100),
            },
            quantity: 1,
          },
        ],
        mode: "payment",
        customer_email: cleanEmail,
        client_reference_id: pendingTicket.id,
        metadata: {
          type: "event_ticket",
          ticketId: pendingTicket.id,
          ticketCode: pendingTicket.ticketCode,
          eventId: ev.id,
          email: cleanEmail,
          fullName: pendingTicket.fullName,
        },
        success_url: `${origin}/ticket/${pendingTicket.ticketCode}?payment=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/agenda/${ev.id}?payment=cancelled`,
      });

      pendingTicket.stripeSessionId = session.id;
      saveDb(db);

      res.json({
        success: true,
        checkoutUrl: session.url,
      });
    } catch (err: any) {
      console.error("Stripe error creating ticket checkout session:", err.message);
      res.status(500).json({ error: "Fout bij aanmaken betaalpagina: " + err.message });
    }
  });

  // Public: View Ticket by Code (used by /ticket/:code)
  app.get("/api/tickets/:ticketCode", async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const ticket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || t.id === code
    );
    if (!ticket) return res.status(404).json({ error: "Ticket niet gevonden" });

    // Handle return from Stripe checkout
    if (ticket.status === "pending_payment" && req.query.session_id) {
      const stripe = getStripe();
      if (stripe) {
        try {
          const session = await stripe.checkout.sessions.retrieve(req.query.session_id as string);
          if (session.payment_status === "paid") {
            ticket.paid = true;
            ticket.status = "active";
            ticket.paymentMethod = "stripe";

            const ev = findMergedEventById(db, ticket.eventId);
            if (ev && !ev.isPartnerEvent) {
              if (!Array.isArray(ev.attendees)) ev.attendees = [];
              if (!ev.attendees.includes(ticket.id)) ev.attendees.push(ticket.id);
            }
            saveDb(db);

            if (ev && (ev.shareWithPartners || ev.isPartnerEvent)) {
              syncTicketUpsertToPartners(
                {
                  id: ticket.id,
                  ticketCode: ticket.ticketCode,
                  eventId: ev.remoteEventId || ev.id,
                  remoteEventId: ev.remoteEventId || ev.id,
                  federationUid: ticket.federationUid || ev.federationUid || `${own.siteId}:${ev.id}`,
                  originSiteId: own.siteId,
                  originSiteName: own.siteName,
                  fullName: ticket.fullName,
                  email: ticket.email,
                  phone: ticket.phone || "",
                  isMember: Boolean(ticket.isMember),
                  price: ticket.price || 0,
                  paid: true,
                  status: "active",
                  registeredAt: ticket.registeredAt,
                  checkedIn: false,
                  checkedInAt: null,
                  checkInStatus: "pending",
                  syncedAt: new Date().toISOString(),
                },
                ev.partnerSource?.siteId
              ).catch(() => {});
            }

            try {
              const origin = resolveRequestOrigin(req);
              const locationEval = evaluateLocationRelease(
                ticket.registeredAt,
                ev?.date || new Date().toISOString().split("T")[0],
                ev?.startTime,
                ev?.locationHiddenUntil12h !== false
              );
              const qrBuffer = await generateTicketQRCodeBuffer(`${origin}/ticket/${ticket.ticketCode}`);
              const emailHtml = buildTicketEmailHtml({
                ticket,
                event: ev,
                isLocationReleased: locationEval.isReleased,
                releaseDate: locationEval.releaseDate,
                origin,
                qrCodeCidOrDataUrl: "cid:ticket_qr",
              });
              await sendEmailViaSMTP(
                ticket.email,
                `Ticket: ${ev?.title} #${ticket.ticketCode}`,
                emailHtml,
                `Uw toegangscode voor ${ev?.title} is #${ticket.ticketCode}.`
              );
            } catch (mailErr: any) {
              console.warn("Failed sending paid ticket email:", mailErr?.message || mailErr);
            }
          }
        } catch (err: any) {
          console.error("Error verifying Stripe session:", err.message);
        }
      }
    }

    const ev = findMergedEventById(db, ticket.eventId);
    if (!ev) return res.status(404).json({ error: "Bijbehorend evenement niet gevonden" });

    const locationEval = evaluateLocationRelease(
      ticket.registeredAt,
      ev.date,
      ev.startTime,
      ev.locationHiddenUntil12h !== false
    );

    const origin = resolveRequestOrigin(req);
    const qrCodeDataUrl = await generateTicketQRCodeDataUrl(`${origin}/ticket/${ticket.ticketCode}`);

    res.json({
      ...ticket,
      qrCodeDataUrl,
      event: {
        id: ev.id,
        title: ev.title,
        date: ev.date,
        startTime: ev.startTime,
        endTime: ev.endTime,
        city: extractCity(ev.address),
        address: locationEval.isReleased ? ev.address : extractCity(ev.address),
        fullAddress: locationEval.isReleased ? ev.address : undefined,
        ticketNotes: ev.ticketNotes,
        thumbnailUrl: ev.thumbnailUrl,
        isCancelled: ev.isCancelled,
        isPartnerEvent: Boolean(ev.isPartnerEvent),
        partnerSource: ev.partnerSource,
      },
      locationStatus: locationEval,
    });
  });

  // Ticket Cancellation (Afmelden) via ticket code (by guest or member)
  app.post("/api/tickets/:ticketCode/cancel", async (req: any, res: any) => {
    const db = getDb();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const ticket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || t.id === code
    );
    if (!ticket) return res.status(404).json({ error: "Ticket niet gevonden" });
    if (ticket.status === "cancelled") {
      return res.status(400).json({ error: "Dit ticket is al geannuleerd." });
    }

    const ev = findMergedEventById(db, ticket.eventId);
    const cancelReason = req.body?.reason ? String(req.body.reason).trim() : "Niet opgegeven";
    const cancelledAt = new Date().toISOString();

    ticket.status = "cancelled";
    ticket.cancelledAt = cancelledAt;
    ticket.cancelReason = cancelReason;

    if (ev && !ev.isPartnerEvent && Array.isArray(ev.attendees)) {
      ev.attendees = ev.attendees.filter(
        (idOrUid: string) => idOrUid !== ticket.id && idOrUid !== ticket.userId
      );
    }

    const { hoursBeforeEvent, hoursAfterRegistration } = calculateCancellationMetrics(
      ticket.registeredAt,
      cancelledAt,
      ev ? ev.date : new Date().toISOString().split("T")[0],
      ev ? ev.startTime : "19:00"
    );

    const cancelRecord: any = {
      id: "canc_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
      ticketId: ticket.id,
      ticketCode: ticket.ticketCode,
      eventId: ev ? ev.id : ticket.eventId,
      eventTitle: ev ? ev.title : ticket.eventTitle,
      userId: ticket.userId || null,
      fullName: ticket.fullName,
      email: ticket.email,
      isMember: ticket.isMember,
      registeredAt: ticket.registeredAt,
      cancelledAt,
      hoursBeforeEvent,
      hoursAfterRegistration,
      price: ticket.price || 0,
      paid: ticket.paid,
      reason: cancelReason,
    };

    if (!db.eventCancellations) db.eventCancellations = [];
    db.eventCancellations.unshift(cancelRecord);

    if (ev && !ev.isPartnerEvent) {
      if (!ev.cancellations) ev.cancellations = [];
      ev.cancellations.unshift(cancelRecord);
    }

    saveDb(db);

    if (ev?.shareWithPartners || ev?.isPartnerEvent || ticket.isSharedEvent) {
      syncTicketCancelToPartners({
        ticketCode: ticket.ticketCode,
        federationUid: ticket.federationUid || ev?.federationUid,
        reason: cancelReason,
        targetOriginSiteId: ev?.partnerSource?.siteId,
      }).catch(() => {});
    }

    try {
      const cancelHtml = `
        <div style="font-family: verdana, sans-serif; max-width: 500px; margin: 0 auto; background: #ffffff; padding: 24px; border-radius: 8px; border: 1px solid #e2e8f0; color: #0f172a;">
          <h2 style="color: #0f172a; margin-top: 0;">Afmelding Bevestigd</h2>
          <p>Beste ${ticket.fullName},</p>
          <p>Uw afmelding voor de bijeenkomst <strong>${ev ? ev.title : ticket.eventTitle}</strong> (Ticket #${ticket.ticketCode}) is succesvol verwerkt.</p>
          <p><strong>Tijdstip van afmelding:</strong> ${new Date(cancelledAt).toLocaleString("nl-NL")}</p>
          ${cancelReason && cancelReason !== "Niet opgegeven" ? `<p><strong>Opgegeven reden:</strong> ${cancelReason}</p>` : ""}
          ${ticket.price > 0 ? `<p style="color: #64748b; font-size: 12px; margin-top: 10px;"><em>Let op: conform de reserveringsvoorwaarden voor niet-leden geldt er geen cashback of restitutie.</em></p>` : ""}
          <p style="margin-top: 20px;">Dank voor het tijdig doorgeven. Wij hopen u bij een volgende bijeenkomst te mogen ontmoeten!</p>
          <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
          <p style="font-size: 11px; color: #94a3b8;">Onafhankelijk Steenwijkerland (OSL) &bull; info@onafhankelijksteenwijkerland.nl</p>
        </div>
      `;

      sendEmailViaSMTP(
        ticket.email,
        `Afmelding bevestigd: ${ev ? ev.title : ticket.eventTitle} #${ticket.ticketCode}`,
        cancelHtml,
        `Uw afmelding voor ${ev ? ev.title : ticket.eventTitle} is succesvol verwerkt.`
      ).catch((e: any) => console.error("Error sending cancel email:", e));
    } catch (cancelMailErr: any) {
      console.warn("Failed sending cancellation email:", cancelMailErr?.message || cancelMailErr);
    }

    res.json({
      success: true,
      message: "U bent succesvol afgemeld voor dit evenement.",
    });
  });

  // Member Un-attend / Afmelden for event (with cancellation tracking)
  app.delete("/api/events/:id/attend", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });

    const user = db.users.find((u: any) => u.id === req.user.id);
    const cancelReason = req.body?.reason ? String(req.body.reason).trim() : "Niet opgegeven";
    const cancelledAt = new Date().toISOString();

    const ticket = (db.eventTickets || []).find(
      (t: any) => t.eventId === ev.id && t.userId === req.user.id && t.status === "active"
    );
    if (ticket) {
      ticket.status = "cancelled";
      ticket.cancelledAt = cancelledAt;
      ticket.cancelReason = cancelReason;
    }

    if (!ev.isPartnerEvent && Array.isArray(ev.attendees)) {
      ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(req.user.id));
    }

    const { hoursBeforeEvent, hoursAfterRegistration } = calculateCancellationMetrics(
      ticket?.registeredAt || ev.createdAt || cancelledAt,
      cancelledAt,
      ev.date,
      ev.startTime
    );

    const cancelRecord: any = {
      id: "canc_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
      ticketId: ticket?.id || null,
      ticketCode: ticket?.ticketCode || "LID",
      eventId: ev.id,
      eventTitle: ev.title,
      userId: req.user.id,
      fullName: user ? (user.fullName || user.username) : "Lid",
      email: user ? user.username : "",
      isMember: true,
      registeredAt: ticket?.registeredAt || ev.createdAt || cancelledAt,
      cancelledAt,
      hoursBeforeEvent,
      hoursAfterRegistration,
      price: 0,
      paid: true,
      reason: cancelReason,
    };

    if (!db.eventCancellations) db.eventCancellations = [];
    db.eventCancellations.unshift(cancelRecord);

    if (!ev.isPartnerEvent) {
      if (!ev.cancellations) ev.cancellations = [];
      ev.cancellations.unshift(cancelRecord);
    }

    saveDb(db);

    if (ticket && (ev.shareWithPartners || ev.isPartnerEvent || ticket.isSharedEvent)) {
      syncTicketCancelToPartners({
        ticketCode: ticket.ticketCode,
        federationUid: ticket.federationUid || ev.federationUid,
        reason: cancelReason,
        targetOriginSiteId: ev.partnerSource?.siteId,
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: "U bent succesvol afgemeld voor dit evenement.",
      isAttending: false,
    });
  });

  app.post("/api/events/:id/unattend", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });

    const user = db.users.find((u: any) => u.id === req.user.id);
    const cancelReason = req.body?.reason ? String(req.body.reason).trim() : "Niet opgegeven";
    const cancelledAt = new Date().toISOString();

    const ticket = (db.eventTickets || []).find(
      (t: any) => t.eventId === ev.id && t.userId === req.user.id && t.status === "active"
    );
    if (ticket) {
      ticket.status = "cancelled";
      ticket.cancelledAt = cancelledAt;
      ticket.cancelReason = cancelReason;
    }

    if (!ev.isPartnerEvent && Array.isArray(ev.attendees)) {
      ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(req.user.id));
    }

    const { hoursBeforeEvent, hoursAfterRegistration } = calculateCancellationMetrics(
      ticket?.registeredAt || ev.createdAt || cancelledAt,
      cancelledAt,
      ev.date,
      ev.startTime
    );

    const cancelRecord: any = {
      id: "canc_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
      ticketId: ticket?.id || null,
      ticketCode: ticket?.ticketCode || "LID",
      eventId: ev.id,
      eventTitle: ev.title,
      userId: req.user.id,
      fullName: user ? (user.fullName || user.username) : "Lid",
      email: user ? user.username : "",
      isMember: true,
      registeredAt: ticket?.registeredAt || ev.createdAt || cancelledAt,
      cancelledAt,
      hoursBeforeEvent,
      hoursAfterRegistration,
      price: 0,
      paid: true,
      reason: cancelReason,
    };

    if (!db.eventCancellations) db.eventCancellations = [];
    db.eventCancellations.unshift(cancelRecord);

    if (!ev.isPartnerEvent) {
      if (!ev.cancellations) ev.cancellations = [];
      ev.cancellations.unshift(cancelRecord);
    }

    saveDb(db);

    if (ticket && (ev.shareWithPartners || ev.isPartnerEvent || ticket.isSharedEvent)) {
      syncTicketCancelToPartners({
        ticketCode: ticket.ticketCode,
        federationUid: ticket.federationUid || ev.federationUid,
        reason: cancelReason,
        targetOriginSiteId: ev.partnerSource?.siteId,
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: "U bent succesvol afgemeld voor dit evenement.",
      isAttending: false,
    });
  });

  app.get("/api/me/events", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const now = new Date().toISOString().split('T')[0];
    const allEvents = getMergedEvents(db);
    const activeTicketEventIds = new Set(
      (db.eventTickets || [])
        .filter((t: any) => t.userId === req.user.id && t.status === "active")
        .map((t: any) => t.eventId)
    );

    const attending = allEvents
      .filter((e: any) => (e.attendees?.includes(req.user.id) || activeTicketEventIds.has(e.id)) && e.date >= now && !e.isCancelled)
      .map((e: any) => ({
        ...e,
        city: extractCity(e.address),
        fullAddress: e.address,
        isAttending: true,
      }));
    const cancelled = allEvents
      .filter((e: any) => e.isCancelled && e.date >= now)
      .map((e: any) => {
        const isAtt = Boolean(e.attendees?.includes(req.user.id) || activeTicketEventIds.has(e.id));
        return {
          ...e,
          city: extractCity(e.address),
          fullAddress: isAtt ? e.address : undefined,
          isAttending: isAtt,
        };
      });

    res.json({ attending, cancelled });
  });

  // Contact Messages Routes
  // Public endpoint for submitting contact form (met rate limiter & anti-spam)
  app.post("/api/contact", contactLimiter, async (req, res) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { name, email, phone, subject, message } = req.body || {};
    if (typeof name !== "string" || typeof email !== "string" || typeof message !== "string") {
      return res.status(400).json({ error: "Ongeldig formulierformaat." });
    }

    const cleanName = name.trim();
    const cleanEmail = email.trim();
    const cleanPhone = typeof phone === "string" ? phone.trim() : "";
    const cleanSubject = typeof subject === "string" && subject.trim() ? subject.trim() : "Bericht via contactformulier";
    const cleanMessage = message.trim();

    if (cleanName.length < 2 || cleanName.length > 120) {
      return res.status(400).json({ error: "Vul een geldige naam in (2 tot 120 tekens)." });
    }
    if (!isValidEmailStrict(cleanEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }
    if (cleanPhone && !isValidPhoneStrict(cleanPhone)) {
      return res.status(400).json({ error: "Vul een geldig telefoonnummer in." });
    }
    if (cleanSubject.length > 150) {
      return res.status(400).json({ error: "Onderwerp mag maximaal 150 tekens bevatten." });
    }
    if (cleanMessage.length < 5 || cleanMessage.length > 4000) {
      return res.status(400).json({ error: "Bericht moet tussen de 5 en 4000 tekens bevatten." });
    }
    if (countUrlsInText(cleanMessage) > 2 || countUrlsInText(cleanSubject) > 1) {
      return res.status(400).json({ error: "Berichten mogen maximaal 2 weblinks bevatten ter voorkoming van spam." });
    }

    const dupGuard = checkDuplicateSubmissionFlood(
      "contact",
      `${cleanEmail.toLowerCase()}:${cleanMessage.slice(0, 120)}`,
      10 * 60 * 1000,
      2
    );
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const db = getDb();
    if (!db.contactMessages) db.contactMessages = [];

    const newMessage = {
      id: Date.now().toString(),
      name: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      subject: cleanSubject,
      message: cleanMessage,
      status: "moet nog beantwoord worden",
      createdAt: new Date().toISOString(),
      handledAt: null,
      handledBy: null,
      notes: ""
    };

    db.contactMessages.unshift(newMessage);
    saveDb(db);

    res.status(201).json({
      success: true,
      message: "Uw bericht is succesvol verzonden. We nemen zo snel mogelijk contact met u op.",
      data: newMessage
    });
  });

  // Public endpoint for reporting an error in a news article (anti-spam + 300 char limit -> lands in contactMessages)
  app.post("/api/nieuws/report-error", articleErrorLimiter, optionalAuth, async (req: any, res: any) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { articleId, articleTitle, message } = req.body || {};
    if (typeof message !== "string") {
      return res.status(400).json({ error: "Ongeldig formulierformaat." });
    }

    const cleanMessage = message.trim();
    if (cleanMessage.length < 5 || cleanMessage.length > 300) {
      return res.status(400).json({ error: "Uw foutmelding moet tussen de 5 en 300 tekens bevatten." });
    }

    if (countUrlsInText(cleanMessage) > 1) {
      return res.status(400).json({ error: "Een foutmelding mag maximaal 1 weblink bevatten ter voorkoming van spam." });
    }

    const safeArticleId = typeof articleId === "string" ? articleId.trim().slice(0, 120) : "";
    const db = getDb();
    if (!db.contactMessages) db.contactMessages = [];

    const matchedArticle = safeArticleId && Array.isArray(db.news)
      ? db.news.find((n: any) => String(n.id) === safeArticleId || String(n.slug || "") === safeArticleId)
      : null;

    const fallbackTitle = typeof articleTitle === "string" && articleTitle.trim()
      ? articleTitle.trim().slice(0, 180)
      : "Nieuwsartikel";
    const resolvedTitle = matchedArticle?.title ? String(matchedArticle.title).trim().slice(0, 180) : fallbackTitle;

    const clientIp = getClientIp(req);
    const dupGuard = checkDuplicateSubmissionFlood(
      "article_error",
      `${clientIp}:${safeArticleId || resolvedTitle}:${cleanMessage.slice(0, 80)}`,
      15 * 60 * 1000,
      2
    );
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const reporterName = req.user?.fullName || req.user?.username || "Bezoeker (artikel-foutmelding)";
    const reporterEmail = (req.user?.email && isValidEmailStrict(String(req.user.email)))
      ? String(req.user.email).trim()
      : (req.user?.username && isValidEmailStrict(String(req.user.username)) ? String(req.user.username).trim() : "");

    const newMessage = {
      id: Date.now().toString(),
      name: String(reporterName).slice(0, 120),
      email: reporterEmail,
      phone: "",
      subject: `Foutmelding artikel: ${resolvedTitle}`.slice(0, 150),
      message: `[Foutmelding bij nieuwsartikel]\nArtikel: ${resolvedTitle}${safeArticleId ? `\nLink: /nieuws/${safeArticleId}` : ""}\n\nMelding:\n${cleanMessage}`,
      source: "article_error_report",
      articleId: safeArticleId || null,
      status: "moet nog beantwoord worden",
      createdAt: new Date().toISOString(),
      handledAt: null,
      handledBy: null,
      notes: ""
    };

    db.contactMessages.unshift(newMessage);
    saveDb(db);

    return res.status(201).json({
      success: true,
      message: "Bedankt voor uw melding! Deze is doorgestuurd naar ons contactformulier."
    });
  });

  // Admin & Secretaris: Get all contact messages
  app.get("/api/admin/contact-messages", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const messages = (db.contactMessages || []).slice().sort((a: any, b: any) => {
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    res.json(messages);
  });

  // Admin & Secretaris: Update status / notes of contact message
  app.put("/api/admin/contact-messages/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const msg = (db.contactMessages || []).find((m: any) => m.id === req.params.id);
    if (!msg) return res.status(404).json({ error: "Bericht niet gevonden" });

    const { status, notes } = req.body;
    if (status !== undefined) {
      if (status === "afgehandeld") {
        msg.status = "afgehandeld";
        msg.handledAt = new Date().toISOString();
        msg.handledBy = req.user?.fullName || req.user?.username || "Secretaris";
      } else {
        msg.status = "moet nog beantwoord worden";
        msg.handledAt = null;
        msg.handledBy = null;
      }
    }

    if (notes !== undefined) {
      msg.notes = String(notes);
    }

    saveDb(db);
    res.json({ message: "Status succesvol bijgewerkt", data: msg });
  });

  // Admin & Secretaris: Delete contact message
  app.delete("/api/admin/contact-messages/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.contactMessages = (db.contactMessages || []).filter((m: any) => m.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Bericht verwijderd" });
  });

  // Public: Get published FAQs
  app.get("/api/faqs", (req: any, res: any) => {
    const db = getDb();
    const faqs = (db.faqs || [])
      .filter((f: any) => f.published !== false)
      .sort((a: any, b: any) => (a.order ?? 99) - (b.order ?? 99));
    res.json(faqs);
  });

  // Admin: Get all FAQs (including unpublished)
  app.get("/api/admin/faqs", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const faqs = (db.faqs || []).sort((a: any, b: any) => (a.order ?? 99) - (b.order ?? 99));
    res.json(faqs);
  });

  // Admin: Create new FAQ
  app.post("/api/admin/faqs", requireAuth, requireAdmin, (req: any, res: any) => {
    const { question, answer, category, order, published } = req.body;
    if (!question || !String(question).trim() || !answer || !String(answer).trim()) {
      return res.status(400).json({ error: "Vraag en antwoord zijn verplicht" });
    }

    const db = getDb();
    if (!db.faqs) db.faqs = [];

    const maxOrder = db.faqs.reduce((max: number, f: any) => Math.max(max, f.order || 0), 0);
    const newFaq = {
      id: "faq-" + Date.now(),
      question: String(question).trim(),
      answer: String(answer).trim(),
      category: category ? String(category).trim() : "Algemeen",
      order: typeof order === "number" ? order : maxOrder + 1,
      published: published !== false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    db.faqs.push(newFaq);
    saveDb(db);
    res.status(201).json({ message: "FAQ succesvol aangemaakt", data: newFaq });
  });

  // Admin: Update FAQ
  app.put("/api/admin/faqs/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const { question, answer, category, order, published } = req.body;
    const db = getDb();
    if (!db.faqs) db.faqs = [];

    const faqIndex = db.faqs.findIndex((f: any) => f.id === req.params.id);
    if (faqIndex === -1) {
      return res.status(404).json({ error: "FAQ niet gevonden" });
    }

    const faq = db.faqs[faqIndex];
    if (question !== undefined) faq.question = String(question).trim();
    if (answer !== undefined) faq.answer = String(answer).trim();
    if (category !== undefined) faq.category = String(category).trim();
    if (order !== undefined) faq.order = Number(order);
    if (published !== undefined) faq.published = Boolean(published);
    faq.updatedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "FAQ succesvol bijgewerkt", data: faq });
  });

  // Admin: Reorder FAQs
  app.put("/api/admin/faqs-reorder", requireAuth, requireAdmin, (req: any, res: any) => {
    const { ids } = req.body;
    if (!Array.isArray(ids)) {
      return res.status(400).json({ error: "Array met IDs is vereist" });
    }

    const db = getDb();
    if (!db.faqs) db.faqs = [];

    ids.forEach((id: string, index: number) => {
      const item = db.faqs.find((f: any) => f.id === id);
      if (item) {
        item.order = index + 1;
      }
    });

    saveDb(db);
    res.json({ message: "Volgorde bijgewerkt", data: db.faqs });
  });

  // Admin: Delete FAQ
  app.delete("/api/admin/faqs/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.faqs = (db.faqs || []).filter((f: any) => f.id !== req.params.id);
    saveDb(db);
    res.json({ message: "FAQ verwijderd" });
  });

  // ==========================================
  // SPEERPUNTEN BEHEER & KOPPELING STANDPUNTEN
  // ==========================================

  const sanitizeSpeerpuntLink = (rawHoofdstukNr: any, rawStandpuntNrs: any) => {
    const hNr = Number(rawHoofdstukNr);
    const chapter = hoofdstukken.find((h) => h.nr === hNr);
    if (!chapter) {
      return null;
    }
    const validSet = new Set(chapter.standpunten.map((s) => s.nr));
    const arr = Array.isArray(rawStandpuntNrs) ? rawStandpuntNrs : [];
    const cleaned = Array.from(
      new Set(
        arr
          .map((n: any) => Number(n))
          .filter((n: number) => Number.isInteger(n) && validSet.has(n))
      )
    ).sort((a, b) => a - b);
    return { hoofdstukNr: hNr, standpuntNrs: cleaned };
  };

  // Public: Get published speerpunten
  app.get("/api/speerpunten", (_req: any, res: any) => {
    const db = getDb();
    const list = (Array.isArray(db.speerpunten) && db.speerpunten.length > 0 ? db.speerpunten : DEFAULT_SPEERPUNTEN)
      .filter((s: any) => s && s.published !== false)
      .sort((a: any, b: any) => Number(a.order ?? 99) - Number(b.order ?? 99));
    res.json(list);
  });

  // Admin: Get all speerpunten
  app.get("/api/admin/speerpunten", requireAuth, requireAdmin, (_req: any, res: any) => {
    const db = getDb();
    const list = (Array.isArray(db.speerpunten) && db.speerpunten.length > 0 ? db.speerpunten : DEFAULT_SPEERPUNTEN)
      .slice()
      .sort((a: any, b: any) => Number(a.order ?? 99) - Number(b.order ?? 99));
    res.json(list);
  });

  // Admin: Upload image for a speerpunt
  app.post("/api/admin/speerpunten/upload", requireAuth, requireAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen bestand geüpload" });
    }
    syncFileAcrossUploadDirs(req.file.path);
    try {
      fs.chmodSync(req.file.path, 0o644);
    } catch (_e) {
      // ignore chmod errors
    }
    res.json({ url: `/uploads/speerpunten/${req.file.filename}` });
  });

  // Admin: Create speerpunt
  app.post("/api/admin/speerpunten", requireAuth, requireAdmin, (req: any, res: any) => {
    const { title, description, imageUrl, hoofdstukNr, standpuntNrs, order, published } = req.body || {};
    if (!title || !String(title).trim() || !description || !String(description).trim()) {
      return res.status(400).json({ error: "Titel en omschrijving zijn verplicht." });
    }
    const linkData = sanitizeSpeerpuntLink(hoofdstukNr, standpuntNrs);
    if (!linkData) {
      return res.status(400).json({ error: "Selecteer een geldig hoofdstuk (1–10)." });
    }
    if (linkData.standpuntNrs.length === 0) {
      return res.status(400).json({ error: "Koppel minimaal één standpunt aan dit speerpunt." });
    }

    const db = getDb();
    if (!Array.isArray(db.speerpunten)) db.speerpunten = [];

    const maxOrder = db.speerpunten.reduce((max: number, s: any) => Math.max(max, Number(s.order) || 0), 0);
    const cleanImg = String(imageUrl || "").trim() || "/assets/speerpunt-voorrang.webp";
    const newItem = {
      id: "sp-" + Date.now(),
      title: String(title).trim(),
      description: String(description).trim(),
      imageUrl: cleanImg,
      hoofdstukNr: linkData.hoofdstukNr,
      standpuntNrs: linkData.standpuntNrs,
      order: typeof order === "number" && Number.isFinite(order) ? order : maxOrder + 1,
      published: published !== false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    db.speerpunten.push(newItem);
    saveDb(db);
    res.status(201).json({ message: "Speerpunt succesvol aangemaakt", data: newItem });
  });

  // Admin: Update speerpunt
  app.put("/api/admin/speerpunten/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const { title, description, imageUrl, hoofdstukNr, standpuntNrs, order, published } = req.body || {};
    const db = getDb();
    if (!Array.isArray(db.speerpunten)) db.speerpunten = [];

    const idx = db.speerpunten.findIndex((s: any) => String(s.id) === String(req.params.id));
    if (idx === -1) {
      return res.status(404).json({ error: "Speerpunt niet gevonden" });
    }

    const current = db.speerpunten[idx];
    if (title !== undefined) {
      if (!String(title).trim()) return res.status(400).json({ error: "Titel mag niet leeg zijn." });
      current.title = String(title).trim();
    }
    if (description !== undefined) {
      if (!String(description).trim()) return res.status(400).json({ error: "Omschrijving mag niet leeg zijn." });
      current.description = String(description).trim();
    }
    if (imageUrl !== undefined) {
      current.imageUrl = String(imageUrl).trim() || current.imageUrl;
    }
    if (hoofdstukNr !== undefined || standpuntNrs !== undefined) {
      const targetH = hoofdstukNr !== undefined ? hoofdstukNr : current.hoofdstukNr;
      const targetS = standpuntNrs !== undefined ? standpuntNrs : current.standpuntNrs;
      const linkData = sanitizeSpeerpuntLink(targetH, targetS);
      if (!linkData) {
        return res.status(400).json({ error: "Ongeldig hoofdstuk geselecteerd." });
      }
      if (linkData.standpuntNrs.length === 0) {
        return res.status(400).json({ error: "Koppel minimaal één standpunt uit dit hoofdstuk." });
      }
      current.hoofdstukNr = linkData.hoofdstukNr;
      current.standpuntNrs = linkData.standpuntNrs;
    }
    if (order !== undefined && Number.isFinite(Number(order))) {
      current.order = Number(order);
    }
    if (published !== undefined) {
      current.published = Boolean(published);
    }
    current.updatedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "Speerpunt succesvol bijgewerkt", data: current });
  });

  // Admin: Reorder speerpunten
  app.put("/api/admin/speerpunten-reorder", requireAuth, requireAdmin, (req: any, res: any) => {
    const { ids } = req.body || {};
    if (!Array.isArray(ids)) {
      return res.status(400).json({ error: "Array met IDs is vereist" });
    }

    const db = getDb();
    if (!Array.isArray(db.speerpunten)) db.speerpunten = [];

    ids.forEach((id: string, index: number) => {
      const item = db.speerpunten.find((s: any) => String(s.id) === String(id));
      if (item) {
        item.order = index + 1;
        item.updatedAt = new Date().toISOString();
      }
    });

    saveDb(db);
    res.json({ message: "Volgorde bijgewerkt", data: db.speerpunten });
  });

  // Admin: Delete speerpunt
  app.delete("/api/admin/speerpunten/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.speerpunten = (db.speerpunten || []).filter((s: any) => String(s.id) !== String(req.params.id));
    saveDb(db);
    res.json({ message: "Speerpunt verwijderd" });
  });

  // ==========================================
  // BELAFSPRAKEN API & AUTOMATISCHE AFHANDELING
  // ==========================================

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

        // Als een belafspraak een halfuur (30 min = 1.800.000 ms) na eindtijd niet is afgehandeld:
        if (endMs > 0 && !isNaN(endMs) && now > (endMs + 30 * 60 * 1000)) {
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

  // Public: Get list of raadsleden & burgerraadsleden for booking a call
  app.get("/api/belafspraken/personen", (req, res) => {
    const db = getDb();
    const personen = (db.fractieleden || []).map((f: any) => ({
      id: f.id,
      name: f.name,
      role: f.role,
      type: f.type || "Raadslid",
      imgUrl: f.imgUrl || "",
      linkedUserId: f.linkedUserId || null,
      linkedUsername: f.linkedUsername || null
    }));
    res.json(personen);
  });

  // Public: Book a new call appointment (met rate limiter & anti-spam tegen spam/abuse)
  app.post("/api/belafspraken", belafspraakLimiter, async (req, res) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const body = req.body || {};
    const { email, fractielidId, fractielidNaam, datum, startTijd, eindTijd, onderwerp } = body;
    const rawName = body.name ?? body.naam;
    const rawPhone = body.phone ?? body.telefoon;

    if (typeof rawName !== "string" || rawName.trim().length < 2 || rawName.trim().length > 120) {
      return res.status(400).json({ error: "Vul een geldige naam in (2 tot 120 tekens)." });
    }
    if (typeof rawPhone !== "string" || !isValidPhoneStrict(rawPhone)) {
      return res.status(400).json({ error: "Vul een geldig telefoonnummer in." });
    }

    const cleanEmail = typeof email === "string" ? email.trim() : "";
    if (cleanEmail && !isValidEmailStrict(cleanEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const cleanOnderwerp = typeof onderwerp === "string" ? onderwerp.trim() : "";
    if (cleanOnderwerp.length > 1000) {
      return res.status(400).json({ error: "Onderwerp mag maximaal 1000 tekens bevatten." });
    }
    if (countUrlsInText(cleanOnderwerp) > 2) {
      return res.status(400).json({ error: "Toelichting mag maximaal 2 weblinks bevatten." });
    }

    const resolvedDate = typeof datum === "string" && /^\d{4}-\d{2}-\d{2}$/.test(datum.trim())
      ? datum.trim()
      : new Date().toISOString().split("T")[0];
    const resolvedStart = typeof startTijd === "string" && /^\d{2}:\d{2}$/.test(startTijd.trim())
      ? startTijd.trim()
      : "19:00";
    const resolvedEnd = typeof eindTijd === "string" && /^\d{2}:\d{2}$/.test(eindTijd.trim())
      ? eindTijd.trim()
      : "19:30";

    const parsedStart = new Date(`${resolvedDate}T${resolvedStart}:00`);
    const parsedEnd = new Date(`${resolvedDate}T${resolvedEnd}:00`);
    if (Number.isNaN(parsedStart.getTime()) || Number.isNaN(parsedEnd.getTime())) {
      return res.status(400).json({ error: "Ongeldige datum of tijdslot." });
    }

    const dupGuard = checkDuplicateSubmissionFlood(
      "belafspraak",
      `${getClientIp(req)}:${rawPhone.replace(/\D/g, "")}:${resolvedDate}`,
      15 * 60 * 1000,
      2
    );
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const db = getDb();
    if (!db.belafspraken) db.belafspraken = [];

    // Resolve fractielid
    let chosenFractielid = null;
    if (fractielidId) {
      chosenFractielid = (db.fractieleden || []).find((f: any) => f.id === String(fractielidId));
    }
    if (!chosenFractielid && fractielidNaam) {
      const q = String(fractielidNaam).toLowerCase();
      chosenFractielid = (db.fractieleden || []).find((f: any) => 
        q.includes(f.name.toLowerCase()) || f.name.toLowerCase().includes(q)
      );
    }
    if (!chosenFractielid && db.fractieleden && db.fractieleden.length > 0) {
      chosenFractielid = db.fractieleden[0];
    }

    // Create ISO timestamps with timezone preservation
    const startDateTime = parsedStart.toISOString();
    const endDateTime = parsedEnd.toISOString();

    const newBelafspraak = {
      id: "bel-" + Date.now().toString(),
      name: rawName.trim(),
      email: cleanEmail,
      phone: rawPhone.trim(),
      fractielidId: chosenFractielid?.id || "1",
      fractielidNaam: chosenFractielid ? `${chosenFractielid.name} — ${chosenFractielid.role}` : "Raadslid",
      linkedUserId: chosenFractielid?.linkedUserId || null,
      linkedUsername: chosenFractielid?.linkedUsername || null,
      datum: resolvedDate,
      startTijd: resolvedStart,
      eindTijd: resolvedEnd,
      startDateTime,
      endDateTime,
      onderwerp: cleanOnderwerp,
      status: "ingepland", // 'ingepland' | 'afgehandeld' | 'nam niet op' | 'niet afgehandeld'
      notitie: "",
      handledAt: null,
      handledBy: null,
      createdAt: new Date().toISOString()
    };

    db.belafspraken.unshift(newBelafspraak);
    saveDb(db);

    // Asynchronously dispatch push notification to linked raadslid / council members
    try {
      notifyRaadslidForBelafspraak(db, newBelafspraak, saveDb).catch((err: any) => {
        console.warn("Fout bij versturen push notificatie voor belafspraak:", err);
      });
    } catch (err: any) {
      console.warn("Fout bij triggeren push notificatie:", err);
    }

    res.status(201).json({
      success: true,
      message: "Belafspraak succesvol ingepland! We nemen contact met u op.",
      data: newBelafspraak
    });
  });

  // Push Notifications API endpoints
  app.get("/api/push/vapid-public-key", (req, res) => {
    const db = getDb();
    const { publicKey } = ensureVapidKeys(db, saveDb);
    res.json({ publicKey });
  });

  app.post("/api/push/subscribe", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const { subscription, userAgent } = req.body;
    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({ error: "Ongeldige push subscription gegevens" });
    }

    const saved = savePushSubscription(db, req.user, subscription, userAgent, saveDb);
    if (!saved) {
      return res.status(400).json({ error: "Kon push subscription niet opslaan" });
    }

    res.json({ success: true, message: "Push notificaties succesvol geactiveerd" });
  });

  app.post("/api/push/unsubscribe", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const { endpoint } = req.body;
    removePushSubscription(db, req.user.id, endpoint, saveDb);
    res.json({ success: true, message: "Push subscription verwijderd" });
  });

  app.get("/api/push/status", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const subs = (db.pushSubscriptions || []).filter((s: any) => s.userId === req.user.id);
    res.json({
      isSubscribed: subs.length > 0,
      subscriptionCount: subs.length
    });
  });

  app.post("/api/push/test", requireAuth, async (req: any, res: any) => {
    const db = getDb();
    const payload = {
      title: "🔔 Test Notificatie — Onafhankelijk Steenwijkerland (OSL)",
      body: `Hallo ${req.user.fullName || req.user.username}! Uw PWA push notificaties voor belafspraken werken perfect.`,
      url: "/dashboard",
      tag: "test-notification"
    };

    try {
      const result = await sendPushNotificationToUser(db, req.user.id, payload, saveDb);
      if (result.sent === 0 && result.failed === 0) {
        return res.status(404).json({ error: "Geen actieve push subscriptions gevonden voor uw account op dit apparaat. Schakel eerst notificaties in." });
      }
      res.json({
        success: true,
        message: `Testnotificatie verzonden naar ${result.sent} apparaat/apparaten`,
        sent: result.sent,
        failed: result.failed
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij verzenden van testnotificatie" });
    }
  });

  // Authenticated: Get belafspraken for current logged-in user (or all if admin)
  app.get("/api/belafspraken", requireAuth, (req: any, res: any) => {
    try {
      const db = getDb();
      checkAndUpdateExpiredBelafspraken(db);

      const currentUser = req.user;
      const all = db.belafspraken || [];

      if (currentUser.role === "admin") {
        return res.json(all);
      }

      // Check if user is linked to any fractielid
      const linkedFractielid = (db.fractieleden || []).find((f: any) => 
        f.linkedUserId === currentUser.id || 
        (f.linkedUsername && f.linkedUsername.toLowerCase() === currentUser.username.toLowerCase())
      );

      const myAppointments = all.filter((b: any) => {
        if (b.linkedUserId && b.linkedUserId === currentUser.id) return true;
        if (b.linkedUsername && b.linkedUsername.toLowerCase() === currentUser.username.toLowerCase()) return true;
        if (linkedFractielid && b.fractielidId === linkedFractielid.id) return true;
        return false;
      });

      res.json(myAppointments);
    } catch (err: any) {
      console.error("[API BELAFSPRAKEN ERROR]", err);
      res.status(500).json({ error: "Fout bij ophalen van belafspraken: " + (err?.message || err) });
    }
  });

  // Authenticated: Update appointment status ('afgehandeld', 'nam niet op', 'niet afgehandeld')
  app.patch("/api/belafspraken/:id/status", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const appt = (db.belafspraken || []).find((b: any) => b.id === req.params.id);
    if (!appt) return res.status(404).json({ error: "Belafspraak niet gevonden" });

    const { status, notitie } = req.body;
    const validStatuses = ["ingepland", "afgehandeld", "nam niet op", "niet afgehandeld"];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: "Ongeldige status. Kies uit: afgehandeld, nam niet op, niet afgehandeld of ingepland" });
    }

    appt.status = status;
    appt.handledAt = new Date().toISOString();
    appt.handledBy = req.user.fullName || req.user.username || "Raadslid";

    if (notitie !== undefined) {
      appt.notitie = String(notitie);
    }

    saveDb(db);
    res.json({
      success: true,
      message: `Status bijgewerkt naar '${status}'`,
      data: appt
    });
  });

  // Admin & Secretaris: Get all belafspraken with vertical column counts
  app.get("/api/admin/belafspraken", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    checkAndUpdateExpiredBelafspraken(db);

    const all = (db.belafspraken || []).slice().sort((a: any, b: any) => {
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    const counts = {
      total: all.length,
      ingepland: all.filter((b: any) => b.status === "ingepland").length,
      afgehandeld: all.filter((b: any) => b.status === "afgehandeld").length,
      namNietOp: all.filter((b: any) => b.status === "nam niet op").length,
      nietAfgehandeld: all.filter((b: any) => b.status === "niet afgehandeld").length
    };

    res.json({
      appointments: all,
      counts
    });
  });

  // Admin & Secretaris: Update any appointment field
  app.patch("/api/admin/belafspraken/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const appt = (db.belafspraken || []).find((b: any) => b.id === req.params.id);
    if (!appt) return res.status(404).json({ error: "Belafspraak niet gevonden" });

    const { status, notitie, fractielidId, datum, startTijd, eindTijd } = req.body;

    if (status !== undefined) {
      appt.status = status;
      appt.handledAt = new Date().toISOString();
      appt.handledBy = req.user.fullName || req.user.username || "Secretaris";
    }
    if (notitie !== undefined) appt.notitie = String(notitie);
    if (fractielidId !== undefined) {
      const fl = (db.fractieleden || []).find((f: any) => f.id === fractielidId);
      if (fl) {
        appt.fractielidId = fl.id;
        appt.fractielidNaam = `${fl.name} — ${fl.role}`;
        appt.linkedUserId = fl.linkedUserId || null;
        appt.linkedUsername = fl.linkedUsername || null;
      }
    }
    if (datum !== undefined) appt.datum = datum;
    if (startTijd !== undefined) appt.startTijd = startTijd;
    if (eindTijd !== undefined) appt.eindTijd = eindTijd;

    if (appt.datum && appt.startTijd) {
      appt.startDateTime = new Date(`${appt.datum}T${appt.startTijd}:00`).toISOString();
    }
    if (appt.datum && appt.eindTijd) {
      appt.endDateTime = new Date(`${appt.datum}T${appt.eindTijd}:00`).toISOString();
    }

    saveDb(db);
    res.json({ success: true, message: "Belafspraak bijgewerkt", data: appt });
  });

  // Admin & Secretaris: Delete appointment
  app.delete("/api/admin/belafspraken/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.belafspraken = (db.belafspraken || []).filter((b: any) => b.id !== req.params.id);
    saveDb(db);
    res.json({ success: true, message: "Belafspraak verwijderd" });
  });

  // AVG Artikel 17 / Recht op Vergetelheid: Anonymize citizen contact data after completion
  app.post("/api/admin/belafspraken/:id/anonymize", requireAuth, (req: any, res: any) => {
    const currentUser = req.user;
    const db = getDb();
    const appt = (db.belafspraken || []).find((b: any) => b.id === req.params.id);
    if (!appt) return res.status(404).json({ error: "Belafspraak niet gevonden" });

    // Allow admins, secretaries, or the assigned raadslid to invoke anonymization
    const isAssignedMember =
      appt.linkedUserId === currentUser.id ||
      (appt.linkedUsername && appt.linkedUsername.toLowerCase() === currentUser.username.toLowerCase());
    const isPrivileged = currentUser.role === "admin" || currentUser.role === "bestuur" || currentUser.role === "secretaris";

    if (!isPrivileged && !isAssignedMember) {
      return res.status(403).json({ error: "Onvoldoende rechten om deze inwonergegevens te anonimiseren." });
    }

    const result = anonymizeBelafspraakInVault(req.params.id);
    if (!result.success) {
      return res.status(500).json({ error: "Kon inwonerdata niet anonimiseren in de kluis." });
    }

    // Refresh in-memory state
    const refreshedDb = getDb();
    const updated = (refreshedDb.belafspraken || []).find((b: any) => b.id === req.params.id);

    res.json({
      success: true,
      message: "Inwonergegevens succesvol geanonimiseerd conform AVG Artikel 17 (Recht op vergetelheid).",
      data: updated || result.data
    });
  });

  // AVG Data-Retentie: Bulk anonymize appointments older than retention period (default 30 days)
  app.post("/api/admin/belafspraken/bulk-anonymize", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const days = parseInt(req.body.days || "30", 10);
    const result = bulkAnonymizeOldBelafsprakenInVault(days);
    res.json({
      success: true,
      message: `${result.anonymizedCount} afgehandelde belafspraken ouder dan ${days} dagen zijn geanonimiseerd conform AVG.`,
      anonymizedCount: result.anonymizedCount
    });
  });

  // System & Security: Audit vault segregation and encryption health
  app.get("/api/admin/system/vault-status", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const vaultPath = getVaultFilePath();
    const vaultExists = fs.existsSync(vaultPath);
    let vaultSize = 0;
    if (vaultExists) {
      try {
        vaultSize = fs.statSync(vaultPath).size;
      } catch (_e) {
        // ignore
      }
    }

    res.json({
      success: true,
      vaultActive: vaultExists,
      encryptionAlgorithm: "AES-256-GCM (Hardware Authenticated)",
      physicalSeparation: true,
      vaultFilePath: "vault_crm_sensitive.sqlite",
      publicFilePath: "database.sqlite",
      vaultSizeBytes: vaultSize,
      avgCompliant: true,
      crmEntitiesProtected: {
        belafspraken: (db.belafspraken || []).length,
        contactMessages: (db.contactMessages || []).length,
        stellingSubmissions: (db.stellingSubmissions || []).length,
        newsletterSubscribers: (db.newsletterSubscribers || []).length,
        eventTickets: (db.eventTickets || []).length,
        users: (db.users || []).length,
        auditLogs: (db.auditLogs || []).length
      }
    });
  });

  // ==========================================
  // WIJKEN EN KERNEN API
  // ==========================================

  // Public: Get all wijken en kernen (Steenwijkerland) from In-Memory Snapshot
  app.get("/api/wijken", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=600, stale-while-revalidate=3600");
    res.json(snap.wijken || []);
  });

  // Public: Get single wijk by slug
  app.get("/api/wijken/:slug", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    const rawSlug = req.params.slug.toLowerCase();
    const slug = LEGACY_SLUG_MAP[rawSlug] || rawSlug;
    const wijk = (snap.wijken || []).find((w: any) => w.slug.toLowerCase() === slug || w.slug.toLowerCase() === rawSlug);
    if (!wijk) {
      return res.status(404).json({ error: "Wijk of kern niet gevonden" });
    }
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=600, stale-while-revalidate=3600");
    res.json(wijk);
  });

  // Admin: Force reset / synchronize with official 42 Buurtkaart units
  app.post("/api/admin/wijken/sync-buurtkaart", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.wijken = syncWijkenWithBuurtkaart(db.wijken || []);
    saveDb(db);
    res.json({
      message: "Wijken en kernen succesvol gesynchroniseerd met de 42 Buurtkaart-gebieden",
      count: db.wijken.length,
      data: db.wijken,
    });
  });

  // Admin: Upload photo (banner or vertegenwoordiger foto) for a wijk/kern
  app.post("/api/admin/wijken/upload", requireAuth, requireAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen bestand geüpload" });
    }
    syncFileAcrossUploadDirs(req.file.path);
    try {
      fs.chmodSync(req.file.path, 0o644);
    } catch (_e) {
      // chmod negeren indien bestandssysteem permissiewijzigingen blokkeert
    }
    const url = `/uploads/wijken/${req.file.filename}`;
    res.json({ url });
  });

  // Admin: Update wijk/kern (achtergrondfoto, beschrijving, vertegenwoordiger)
  app.put("/api/admin/wijken/:slug", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const rawSlug = req.params.slug.toLowerCase();
    const slug = LEGACY_SLUG_MAP[rawSlug] || rawSlug;
    const wijkIndex = (db.wijken || []).findIndex(
      (w: any) => w.slug.toLowerCase() === slug || w.slug.toLowerCase() === rawSlug
    );

    if (wijkIndex === -1) {
      return res.status(404).json({ error: "Wijk of kern niet gevonden" });
    }

    const {
      bannerUrl,
      heroBannerUrl,
      beschrijving,
      vertegenwoordiger,
      naam,
      type,
      gemeente,
    } = req.body;

    const wijk = db.wijken[wijkIndex];

    if (bannerUrl !== undefined) {
      const cleanBanner = String(bannerUrl).trim();
      wijk.bannerUrl = cleanBanner;
      // If heroBannerUrl was empty or default aerial, keep them in sync
      if (!wijk.heroBannerUrl || wijk.heroBannerUrl === "/assets/steenwijk-aerial.webp" || wijk.heroBannerUrl === "/assets/hero-banner.webp") {
        wijk.heroBannerUrl = cleanBanner;
      }
    }
    if (heroBannerUrl !== undefined) {
      const cleanHero = String(heroBannerUrl).trim();
      wijk.heroBannerUrl = cleanHero;
      // If bannerUrl was empty or default aerial, keep them in sync
      if (!wijk.bannerUrl || wijk.bannerUrl === "/assets/steenwijk-aerial.webp" || wijk.bannerUrl === "/assets/hero-banner.webp") {
        wijk.bannerUrl = cleanHero;
      }
    }
    if (beschrijving !== undefined) wijk.beschrijving = String(beschrijving).trim();
    if (naam !== undefined && naam) wijk.naam = String(naam).trim();
    if (type !== undefined && (type === "Wijk" || type === "Kern")) wijk.type = type;
    if (gemeente !== undefined && gemeente) wijk.gemeente = String(gemeente).trim();

    if (vertegenwoordiger === null || req.body.removeVertegenwoordiger) {
      wijk.vertegenwoordiger = null;
    } else if (vertegenwoordiger && typeof vertegenwoordiger === "object") {
      const socials = vertegenwoordiger.socials || {};
      wijk.vertegenwoordiger = {
        voornaam: String(vertegenwoordiger.voornaam || "").trim(),
        achternaam: String(vertegenwoordiger.achternaam || "").trim(),
        fotoUrl: String(vertegenwoordiger.fotoUrl || "").trim(),
        beschrijving: String(vertegenwoordiger.beschrijving || "").trim(),
        email: String(vertegenwoordiger.email || "").trim(),
        rol: String(vertegenwoordiger.rol || (wijk.type === "Wijk" ? "Wijkvertegenwoordiger" : "Kernvertegenwoordiger")).trim(),
        socials: {
          facebook: String(socials.facebook || "").trim(),
          instagram: String(socials.instagram || "").trim(),
          linkedin: String(socials.linkedin || "").trim(),
          twitter: String(socials.twitter || socials.x || "").trim(),
          telegram: String(socials.telegram || "").trim(),
          tiktok: String(socials.tiktok || "").trim(),
        },
      };
    }

    wijk.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Wijk succesvol bijgewerkt", data: wijk });
  });

  // Admin: Add custom wijk/kern
  app.post("/api/admin/wijken", requireAuth, requireAdmin, (req: any, res: any) => {
    const { naam, type, gemeente, bannerUrl, heroBannerUrl, beschrijving, vertegenwoordiger } = req.body;
    if (!naam || !type) {
      return res.status(400).json({ error: "Naam en type zijn verplicht" });
    }

    const slug = naam
      .toLowerCase()
      .replace(/[,]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

    const db = getDb();
    if (!db.wijken) db.wijken = [];

    const exists = db.wijken.some((w: any) => w.slug === slug);
    if (exists) {
      return res.status(400).json({ error: "Een wijk of kern met deze naam bestaat al" });
    }

    const newWijk = {
      slug,
      naam: String(naam).trim(),
      type: type === "Kern" ? "Kern" : "Wijk",
      gemeente: String(gemeente || (type === "Wijk" ? "Steenwijk" : "Steenwijkerland")).trim(),
      bannerUrl: String(bannerUrl || "/assets/hero-banner.jpg").trim(),
      heroBannerUrl: heroBannerUrl ? String(heroBannerUrl).trim() : "",
      beschrijving: String(beschrijving || "").trim(),
      vertegenwoordiger: vertegenwoordiger ? {
        voornaam: String(vertegenwoordiger.voornaam || "").trim(),
        achternaam: String(vertegenwoordiger.achternaam || "").trim(),
        fotoUrl: String(vertegenwoordiger.fotoUrl || "").trim(),
        beschrijving: String(vertegenwoordiger.beschrijving || "").trim(),
        email: String(vertegenwoordiger.email || "").trim(),
        rol: String(vertegenwoordiger.rol || (type === "Wijk" ? "Wijkvertegenwoordiger" : "Kernvertegenwoordiger")).trim(),
        socials: {
          facebook: String(vertegenwoordiger.socials?.facebook || "").trim(),
          instagram: String(vertegenwoordiger.socials?.instagram || "").trim(),
          linkedin: String(vertegenwoordiger.socials?.linkedin || "").trim(),
          twitter: String(vertegenwoordiger.socials?.twitter || "").trim(),
          telegram: String(vertegenwoordiger.socials?.telegram || "").trim(),
          tiktok: String(vertegenwoordiger.socials?.tiktok || "").trim(),
        },
      } : null,
      updatedAt: new Date().toISOString(),
    };

    db.wijken.push(newWijk);
    saveDb(db);
    res.status(201).json({ message: "Wijk of kern succesvol toegevoegd", data: newWijk });
  });

  // ==========================================
  // VACATURES & OPENSTAANDE FUNCTIES API
  // ==========================================

  // Public / Member: Get all open positions
  app.get("/api/vacancies", (req, res) => {
    const db = getDb();
    const positions: any[] = [];

    // 1. Wijken and Kernen without representative
    const openWijken = (db.wijken || []).filter((w: any) => !w.vertegenwoordiger || !w.vertegenwoordiger.voornaam);
    for (const w of openWijken) {
      const typeLabel = w.type === "Kern" ? "Kernvertegenwoordiger" : "Wijkvertegenwoordiger";
      positions.push({
        id: `wijk-${w.slug}`,
        type: "wijkvertegenwoordiger",
        title: `${typeLabel} ${w.naam}`,
        wijkNaam: w.naam,
        wijkSlug: w.slug,
        gemeente: w.gemeente || (w.type === "Wijk" ? "Steenwijk" : "Steenwijkerland"),
        category: w.type === "Kern" ? "Kernvertegenwoordiger" : "Wijkvertegenwoordiger",
        description: `Als vertegenwoordiger bent u de ogen en oren voor Onafhankelijk Steenwijkerland (OSL) in ${w.naam}. U spreekt met bewoners, signaleert knelpunten rond leefbaarheid, woningbouw of verkeer, en brengt lokale signalen direct in bij onze raadsfractie.`,
        isOpen: true,
        isWijk: true
      });
    }

    // 2. Custom administrative / general vacancies
    const customVacancies = (db.vacancies || []).filter((v: any) => v.isOpen !== false);
    for (const cv of customVacancies) {
      positions.push({
        id: cv.id,
        type: "custom",
        title: cv.title,
        wijkNaam: cv.wijkNaam || "Gemeente Steenwijkerland",
        wijkSlug: null,
        gemeente: "Steenwijkerland",
        category: cv.category || "Algemeen",
        description: cv.description || "Ondersteun onze partij en fractie in een actieve vrijwilligersrol.",
        isOpen: true,
        isWijk: false
      });
    }

    res.json(positions);
  });

  // Member apply for open position (requiresAuth)
  app.post("/api/vacancies/apply", requireAuth, (req: any, res: any) => {
    const { vacancyId, vacancyTitle, wijkNaam, motivation, applicantName, applicantEmail } = req.body;
    if (!motivation || typeof motivation !== "string" || motivation.trim().length < 5) {
      return res.status(400).json({ error: "Schrijf alstublieft een motiverende beschrijving van minimaal enkele zinnen." });
    }

    const db = getDb();
    if (!db.applications) db.applications = [];

    const user = req.user;
    const newApp = {
      id: "app-" + Date.now(),
      vacancyId: vacancyId || "onbekend",
      vacancyTitle: vacancyTitle || "Openstaande Functie",
      wijkNaam: wijkNaam || "Steenwijkerland",
      userId: user.id,
      applicantName: (applicantName && String(applicantName).trim()) || user.fullName || "Lid",
      applicantEmail: (applicantEmail && String(applicantEmail).trim()) || user.email || (user.username?.includes("@") ? user.username : `${user.username}@leden.onafhankelijksteenwijkerland.nl`),
      motivation: motivation.trim(),
      status: "nieuw", // nieuw | in_behandeling | gecontacteerd | afgerond
      adminNotes: "",
      createdAt: new Date().toISOString()
    };

    db.applications.unshift(newApp);
    saveDb(db);

    res.status(201).json({
      message: `Uw aanmelding voor '${newApp.vacancyTitle}' is succesvol verstuurd! We nemen spoedig contact met u op.`,
      application: newApp
    });
  });

  // Admin & Secretaris: Get all applications
  app.get("/api/admin/vacancies/applications", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    res.json(db.applications || []);
  });

  // Admin & Secretaris: Update application status or notes
  app.patch("/api/admin/vacancies/applications/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { status, adminNotes } = req.body;
    const db = getDb();
    const appItem = (db.applications || []).find((a: any) => a.id === req.params.id);
    if (!appItem) return res.status(404).json({ error: "Aanmelding niet gevonden" });

    if (status) appItem.status = status;
    if (adminNotes !== undefined) appItem.adminNotes = adminNotes;
    saveDb(db);

    res.json({ message: "Aanmelding bijgewerkt", application: appItem });
  });

  // Admin & Secretaris: Delete application
  app.delete("/api/admin/vacancies/applications/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.applications = (db.applications || []).filter((a: any) => a.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Aanmelding verwijderd" });
  });

  // Admin & Secretaris: Custom vacancies CRUD
  app.get("/api/admin/vacancies/custom", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    res.json(db.vacancies || []);
  });

  app.post("/api/admin/vacancies/custom", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, category, wijkNaam, description, isOpen } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: "Titel is verplicht" });
    const db = getDb();
    if (!db.vacancies) db.vacancies = [];
    const newVac = {
      id: "vac-" + Date.now(),
      title: title.trim(),
      category: category?.trim() || "Algemeen",
      wijkNaam: wijkNaam?.trim() || "Heel Steenwijkerland",
      description: description?.trim() || "",
      isOpen: isOpen !== undefined ? Boolean(isOpen) : true,
      createdAt: new Date().toISOString()
    };
    db.vacancies.push(newVac);
    saveDb(db);
    res.status(201).json({ message: "Vacature aangemaakt", vacancy: newVac });
  });

  app.put("/api/admin/vacancies/custom/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, category, wijkNaam, description, isOpen } = req.body;
    const db = getDb();
    const vac = (db.vacancies || []).find((v: any) => v.id === req.params.id);
    if (!vac) return res.status(404).json({ error: "Vacature niet gevonden" });

    if (title) vac.title = title.trim();
    if (category !== undefined) vac.category = category.trim();
    if (wijkNaam !== undefined) vac.wijkNaam = wijkNaam.trim();
    if (description !== undefined) vac.description = description.trim();
    if (isOpen !== undefined) vac.isOpen = Boolean(isOpen);
    saveDb(db);
    res.json({ message: "Vacature bijgewerkt", vacancy: vac });
  });

  app.delete("/api/admin/vacancies/custom/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.vacancies = (db.vacancies || []).filter((v: any) => v.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Vacature verwijderd" });
  });

  // ==================== EXCLUSIEVE LEDEN DOCUMENTEN ====================
  // Get all documents for authenticated members
  app.get("/api/member-documents", requireAuth, (req: any, res: any) => {
    try {
      const db = getDb();
      const documents = (db.documents || []).slice().sort((a: any, b: any) => {
        const timeA = a?.date || a?.createdAt ? new Date(a.date || a.createdAt).getTime() : 0;
        const timeB = b?.date || b?.createdAt ? new Date(b.date || b.createdAt).getTime() : 0;
        return (isNaN(timeB) ? 0 : timeB) - (isNaN(timeA) ? 0 : timeA);
      });
      res.json(documents);
    } catch (err: any) {
      console.error("[API MEMBER-DOCUMENTS ERROR]", err);
      res.status(500).json({ error: "Fout bij ophalen van documenten: " + (err?.message || err) });
    }
  });

  // Get single document by ID
  app.get("/api/member-documents/:id", requireAuth, (req: any, res: any) => {
    try {
      const db = getDb();
      const doc = (db.documents || []).find((d: any) => d.id === req.params.id);
      if (!doc) {
        return res.status(404).json({ error: "Document niet gevonden" });
      }
      res.json(doc);
    } catch (err: any) {
      console.error("[API MEMBER-DOCUMENTS/:id ERROR]", err);
      res.status(500).json({ error: "Fout bij ophalen van document: " + (err?.message || err) });
    }
  });

  // ==================== PUBLIEKE JURIDISCHE DOCUMENTEN ====================
  // Public access to legal documents (Privacyverklaring, Algemene Voorwaarden, Verwerkingsreglement)
  app.get(["/api/public/documents/legal", "/api/public/documents/legal/:type"], (req: any, res: any) => {
    try {
      const db = getDb();
      const type = (req.params.type || req.query.type || "").toString().toLowerCase().trim();
      const allDocs = Array.isArray(db.documents) ? db.documents : [];
      const legalDocs = allDocs.filter((d: any) => {
        const cat = (d.category || "").toLowerCase();
        return (
          cat.includes("juridisch") ||
          cat.includes("privacy") ||
          cat.includes("voorwaarden") ||
          cat.includes("reglement")
        );
      });

      if (type) {
        const match = legalDocs.find((d: any) => {
          const t = (d.title || "").toLowerCase();
          const id = (d.id || "").toLowerCase();
          if (type.includes("privacy")) return t.includes("privacy") || id.includes("privacy");
          if (type.includes("voorwaarden") || type.includes("algemeen")) return t.includes("voorwaarden") || id.includes("voorwaarden");
          if (type.includes("verwerking") || type.includes("reglement")) return t.includes("verwerking") || id.includes("verwerking");
          return t.includes(type) || id.includes(type);
        });

        if (match) return res.json(match);

        // Fallback to static legal document if not found in db
        const fallback = Object.values(LEGAL_DOCUMENTS).find((d) => {
          const t = d.title.toLowerCase();
          const id = d.id.toLowerCase();
          if (type.includes("privacy")) return t.includes("privacy") || id.includes("privacy");
          if (type.includes("voorwaarden") || type.includes("algemeen")) return t.includes("voorwaarden") || id.includes("voorwaarden");
          if (type.includes("verwerking") || type.includes("reglement")) return t.includes("verwerking") || id.includes("verwerking");
          return t.includes(type) || id.includes(type);
        });
        return res.json(fallback || null);
      }

      res.json(legalDocs.length > 0 ? legalDocs : Object.values(LEGAL_DOCUMENTS));
    } catch (err: any) {
      console.error("[API LEGAL-DOCUMENTS ERROR]", err);
      res.status(500).json({ error: "Fout bij ophalen van juridische documenten: " + (err?.message || err) });
    }
  });

  // Admin & Secretaris: Get all documents
  app.get("/api/admin/documents", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const documents = (db.documents || []).slice().sort((a: any, b: any) => {
      return new Date(b.date || b.createdAt).getTime() - new Date(a.date || a.createdAt).getTime();
    });
    res.json(documents);
  });

  // Admin & Secretaris: Upload a PDF or document file
  app.post("/api/admin/documents/upload", requireAuth, requireSecretaryOrAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen bestand geüpload" });
    }
    const url = `/uploads/documents/${req.file.filename}`;
    const sizeInMb = (req.file.size / (1024 * 1024)).toFixed(2);
    const fileSize = req.file.size > 1024 * 1024 ? `${sizeInMb} MB` : `${Math.round(req.file.size / 1024)} KB`;

    res.json({
      url,
      fileName: req.file.originalname,
      fileSize,
    });
  });

  // Admin & Secretaris: Create a new document
  app.post("/api/admin/documents", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, description, category, confidentiality, date, fileUrl, fileName, fileSize, pageCount, content, author } = req.body;
    if (!title || !title.trim()) {
      return res.status(400).json({ error: "Titel is verplicht" });
    }

    const db = getDb();
    if (!db.documents) db.documents = [];

    const newDoc = {
      id: "doc-" + Date.now() + "-" + Math.random().toString(36).substring(2, 7),
      title: title.trim(),
      description: (description || "").trim(),
      category: (category || "Algemeen").trim(),
      confidentiality: (confidentiality || "Vertrouwelijk - Alleen Leden").trim(),
      date: date || new Date().toISOString().split("T")[0],
      fileUrl: fileUrl || "",
      fileName: fileName || "",
      fileSize: fileSize || "1.0 MB",
      pageCount: Number(pageCount) || 1,
      content: content || "",
      author: author || req.user.fullName || req.user.username || "Secretaris",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    db.documents.unshift(newDoc);
    saveDb(db);

    res.status(201).json({
      message: "Document succesvol toegevoegd",
      document: newDoc,
    });
  });

  // Admin & Secretaris: Update existing document
  app.put("/api/admin/documents/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, description, category, confidentiality, date, fileUrl, fileName, fileSize, pageCount, content, author } = req.body;
    const db = getDb();
    if (!db.documents) db.documents = [];

    const docIndex = db.documents.findIndex((d: any) => d.id === req.params.id);
    if (docIndex === -1) {
      return res.status(404).json({ error: "Document niet gevonden" });
    }

    const existing = db.documents[docIndex];
    const updated = {
      ...existing,
      title: title !== undefined ? title.trim() : existing.title,
      description: description !== undefined ? description.trim() : existing.description,
      category: category !== undefined ? category.trim() : existing.category,
      confidentiality: confidentiality !== undefined ? confidentiality.trim() : existing.confidentiality,
      date: date !== undefined ? date : existing.date,
      fileUrl: fileUrl !== undefined ? fileUrl : existing.fileUrl,
      fileName: fileName !== undefined ? fileName : existing.fileName,
      fileSize: fileSize !== undefined ? fileSize : existing.fileSize,
      pageCount: pageCount !== undefined ? Number(pageCount) : existing.pageCount,
      content: content !== undefined ? content : existing.content,
      author: author !== undefined ? author.trim() : existing.author,
      updatedAt: new Date().toISOString(),
    };

    db.documents[docIndex] = updated;
    saveDb(db);

    res.json({
      message: "Document succesvol bijgewerkt",
      document: updated,
    });
  });

  // Admin & Secretaris: Delete document
  app.delete("/api/admin/documents/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const doc = (db.documents || []).find((d: any) => d.id === req.params.id);
    if (!doc) {
      return res.status(404).json({ error: "Document niet gevonden" });
    }

    db.documents = (db.documents || []).filter((d: any) => d.id !== req.params.id);
    saveDb(db);

    res.json({ message: "Document succesvol verwijderd" });
  });

  // ==========================================
  // STEMGEDRAG ROUTES
  // ==========================================
  app.get("/api/stemgedrag", (req, res) => {
    const db = getDb();
    let items = db.stemgedrag || [];

    // Herstel eventuele items die met resultaat 'Ingetrokken ... toezegging' zijn opgeslagen
    let normalizedChanged = false;
    items.forEach((m: any) => {
      if (!m) return;
      const rawRes = String(m.resultaat || "");
      const isIngetrokkenRes = /ingetrokken.*toezegging/i.test(rawRes);
      if (m.vote === "ingetrokken-door-toezegging" || isIngetrokkenRes) {
        if (m.vote !== "ingetrokken-toezegging") {
          m.vote = "ingetrokken-toezegging";
          normalizedChanged = true;
        }
        if (m.motionType !== "eigen") {
          m.motionType = "eigen";
          normalizedChanged = true;
        }
      }
      if (/ingetrokken\s+i\.?v\.?m\.?\s+toezegging/i.test(rawRes)) {
        m.resultaat = rawRes.replace(/Ingetrokken\s+i\.?v\.?m\.?\s+toezegging/gi, "Ingetrokken door toezegging");
        normalizedChanged = true;
      }
    });
    if (normalizedChanged) {
      saveDb(db);
    }

    const { type, vote, search, category } = req.query;

    if (category && typeof category === "string" && category !== "all") {
      items = items.filter((m: any) => (m.category || "motie") === category);
    }
    if (type && typeof type === "string" && type !== "all") {
      items = items.filter((m: any) => m.motionType === type);
    }
    if (vote && typeof vote === "string") {
      items = items.filter((m: any) => m.vote === vote);
    }
    if (search && typeof search === "string" && search.trim()) {
      const q = search.toLowerCase().trim();
      items = items.filter((m: any) =>
        (m.title && m.title.toLowerCase().includes(q)) ||
        (m.description && m.description.toLowerCase().includes(q)) ||
        (m.raadsvergadering && m.raadsvergadering.toLowerCase().includes(q)) ||
        (m.category && m.category.toLowerCase().includes(q))
      );
    }

    // Sort by date descending
    items = [...items].sort((a: any, b: any) => {
      const dateA = new Date(a.date || a.createdAt || 0).getTime();
      const dateB = new Date(b.date || b.createdAt || 0).getTime();
      return dateB - dateA;
    });

    res.json(items);
  });

  app.get("/api/stemgedrag/:id", (req, res) => {
    const db = getDb();
    const item = (db.stemgedrag || []).find((m: any) => m.id === req.params.id);
    if (!item) return res.status(404).json({ error: "Item niet gevonden" });
    res.json(item);
  });

  app.post("/api/admin/stemgedrag", requireAuth, requireAdmin, upload.fields([{ name: "image", maxCount: 1 }, { name: "pdf", maxCount: 1 }]), (req: any, res: any) => {
    const db = getDb();
    const { title, category, motionType, vote, description, date, raadsvergadering, resultaat } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: "Titel of onderwerp is verplicht." });
    }

    const cleanDesc = (description || "").trim();
    if (cleanDesc.length > 600) {
      return res.status(400).json({ error: `Toelichting mag maximaal 600 tekens bevatten (huidige lengte: ${cleanDesc.length}).` });
    }

    const validCategories = ["motie", "voorstel", "amendement"];
    const validTypes = ["eigen", "mede-indiener", "regulier"];
    const validVotes = ["voor", "tegen", "ingetrokken-toezegging"];

    const normalizedInputVote =
      vote === "ingetrokken-door-toezegging" || /ingetrokken.*toezegging/i.test(String(resultaat || ""))
        ? "ingetrokken-toezegging"
        : vote;
    const effectiveVote = validVotes.includes(normalizedInputVote) ? normalizedInputVote : "voor";
    const rawCategory = validCategories.includes(category) ? category : "motie";
    const effectiveCategory = effectiveVote === "ingetrokken-toezegging" && rawCategory === "voorstel" ? "motie" : rawCategory;
    const effectiveType = effectiveVote === "ingetrokken-toezegging" ? "eigen" : (validTypes.includes(motionType) ? motionType : "regulier");
    const cleanResultaat = (resultaat || "").trim().replace(/Ingetrokken\s+i\.?v\.?m\.?\s+toezegging/gi, "Ingetrokken door toezegging");
    const effectiveResultaat =
      effectiveVote === "ingetrokken-toezegging" && (!cleanResultaat || cleanResultaat === "Aangenomen" || cleanResultaat === "Verworpen")
        ? "Ingetrokken door toezegging"
        : cleanResultaat;

    const files = req.files as { [fieldname: string]: Express.Multer.File[] };
    let imageUrl = req.body.imageUrl || "";
    if (files?.["image"]?.[0]) {
      imageUrl = `/uploads/stemgedrag/${files["image"][0].filename}`;
      mirrorUploadToDist(`uploads/stemgedrag/${files["image"][0].filename}`);
    }

    let pdfUrl = req.body.pdfUrl || "";
    let pdfFileName = req.body.pdfFileName || "";
    if (files?.["pdf"]?.[0]) {
      pdfUrl = `/uploads/stemgedrag/${files["pdf"][0].filename}`;
      pdfFileName = files["pdf"][0].originalname;
      mirrorUploadToDist(`uploads/stemgedrag/${files["pdf"][0].filename}`);
    }

    const newItem = {
      id: "stem-" + Date.now() + "-" + Math.random().toString(36).substring(2, 6),
      title: title.trim(),
      category: effectiveCategory,
      motionType: effectiveType,
      vote: effectiveVote,
      description: cleanDesc,
      date: date || new Date().toISOString().split("T")[0],
      raadsvergadering: (raadsvergadering || "").trim(),
      resultaat: effectiveResultaat,
      imageUrl,
      pdfUrl,
      pdfFileName,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (!db.stemgedrag) db.stemgedrag = [];
    db.stemgedrag.unshift(newItem);
    saveDb(db);

    res.status(201).json({
      message: "Stemgedrag succesvol toegevoegd",
      item: newItem
    });
  });

  app.put("/api/admin/stemgedrag/:id", requireAuth, requireAdmin, upload.fields([{ name: "image", maxCount: 1 }, { name: "pdf", maxCount: 1 }]), (req: any, res: any) => {
    const db = getDb();
    if (!db.stemgedrag) db.stemgedrag = [];

    const index = db.stemgedrag.findIndex((m: any) => m.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: "Item niet gevonden" });
    }

    const current = db.stemgedrag[index];
    const { title, category, motionType, vote, description, date, raadsvergadering, resultaat, removeImage, removePdf } = req.body;

    const cleanDesc = description !== undefined ? description.trim() : current.description;
    if (cleanDesc && cleanDesc.length > 600) {
      return res.status(400).json({ error: `Toelichting mag maximaal 600 tekens bevatten (huidige lengte: ${cleanDesc.length}).` });
    }

    const files = req.files as { [fieldname: string]: Express.Multer.File[] };
    let imageUrl = current.imageUrl || "";
    if (removeImage === "true" || removeImage === true) {
      imageUrl = "";
    } else if (files?.["image"]?.[0]) {
      imageUrl = `/uploads/stemgedrag/${files["image"][0].filename}`;
      mirrorUploadToDist(`uploads/stemgedrag/${files["image"][0].filename}`);
    } else if (req.body.imageUrl !== undefined) {
      imageUrl = req.body.imageUrl;
    }

    let pdfUrl = current.pdfUrl || "";
    let pdfFileName = current.pdfFileName || "";
    if (removePdf === "true" || removePdf === true) {
      pdfUrl = "";
      pdfFileName = "";
    } else if (files?.["pdf"]?.[0]) {
      pdfUrl = `/uploads/stemgedrag/${files["pdf"][0].filename}`;
      pdfFileName = files["pdf"][0].originalname;
      mirrorUploadToDist(`uploads/stemgedrag/${files["pdf"][0].filename}`);
    } else if (req.body.pdfUrl !== undefined) {
      pdfUrl = req.body.pdfUrl;
      pdfFileName = req.body.pdfFileName || "";
    }

    const validCategories = ["motie", "voorstel", "amendement"];
    const validTypes = ["eigen", "mede-indiener", "regulier"];
    const validVotes = ["voor", "tegen", "ingetrokken-toezegging"];

    const normalizedUpdateVote =
      vote === "ingetrokken-door-toezegging" ? "ingetrokken-toezegging" : vote;
    const updatedVote = validVotes.includes(normalizedUpdateVote) ? normalizedUpdateVote : current.vote;
    const rawUpdatedCategory = validCategories.includes(category) ? category : (current.category || "motie");
    const updatedCategory = updatedVote === "ingetrokken-toezegging" && rawUpdatedCategory === "voorstel" ? "motie" : rawUpdatedCategory;
    const updatedMotionType = updatedVote === "ingetrokken-toezegging" ? "eigen" : (validTypes.includes(motionType) ? motionType : current.motionType);
    const rawUpdatedResultaat = resultaat !== undefined ? resultaat.trim() : (current.resultaat || "");
    const updatedResultaat = rawUpdatedResultaat.replace(/Ingetrokken\s+i\.?v\.?m\.?\s+toezegging/gi, "Ingetrokken door toezegging");

    db.stemgedrag[index] = {
      ...current,
      title: title !== undefined ? title.trim() : current.title,
      category: updatedCategory,
      motionType: updatedMotionType,
      vote: updatedVote,
      description: cleanDesc,
      date: date !== undefined ? date : current.date,
      raadsvergadering: raadsvergadering !== undefined ? raadsvergadering.trim() : current.raadsvergadering,
      resultaat: updatedResultaat,
      imageUrl,
      pdfUrl,
      pdfFileName,
      updatedAt: new Date().toISOString()
    };

    saveDb(db);

    res.json({
      message: "Stemgedrag succesvol bijgewerkt",
      item: db.stemgedrag[index]
    });
  });

  app.delete("/api/admin/stemgedrag/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const item = (db.stemgedrag || []).find((m: any) => m.id === req.params.id);
    if (!item) {
      return res.status(404).json({ error: "Motie niet gevonden" });
    }

    db.stemgedrag = (db.stemgedrag || []).filter((m: any) => m.id !== req.params.id);
    saveDb(db);

    res.json({ message: "Motie succesvol verwijderd" });
  });

  // --- ADMIN SYSTEM, CACHE & GITHUB UPDATE ENDPOINTS ---
  async function runCmd(cmd: string, timeout = 120000) {
    try {
      let res;
      try {
        const normalizedCmd = cmd.startsWith("git ")
          ? cmd.replace(/^git\s+/, "git -c safe.directory=* ")
          : cmd;
        res = await execPromise(normalizedCmd, {
          cwd: process.cwd(),
          timeout,
          maxBuffer: 10 * 1024 * 1024,
          env: {
            ...process.env,
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "safe.directory",
            GIT_CONFIG_VALUE_0: "*",
            GIT_TERMINAL_PROMPT: "0"
          }
        });
      } catch (firstErr: any) {
        // Fallback to plain command without -c safe.directory=* if git rejected options
        if (cmd.startsWith("git ")) {
          res = await execPromise(cmd, {
            cwd: process.cwd(),
            timeout,
            maxBuffer: 10 * 1024 * 1024,
            env: {
              ...process.env,
              GIT_TERMINAL_PROMPT: "0"
            }
          });
        } else {
          throw firstErr;
        }
      }
      return { stdout: (res?.stdout || "").toString().trim(), stderr: (res?.stderr || "").toString().trim(), success: true };
    } catch (err: any) {
      return {
        stdout: (err.stdout || "").toString().trim(),
        stderr: (err.stderr || err.message || "").toString().trim(),
        success: false,
        error: err
      };
    }
  }

  function parseGitHubRepoFromRemote(remoteUrl: string): string {
    if (!remoteUrl) return "Lijstvanandel/website";
    const match = remoteUrl.match(/github\.com[/:]([^/]+)\/([^/.]+)(\.git)?/i);
    if (match) return `${match[1]}/${match[2]}`;
    return "Lijstvanandel/website";
  }

  async function fetchGitHubCommitsApi(repo = "Lijstvanandel/website", branch = "main", perPage = 15) {
    try {
      const url = `https://api.github.com/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=${perPage}`;
      const res = await fetch(url, {
        headers: {
          "User-Agent": "OnafhankelijkSteenwijkerland-SystemUpdater",
          "Accept": "application/vnd.github.v3+json"
        }
      });
      if (!res.ok) {
        return { success: false, status: res.status, error: `GitHub API status ${res.status}` };
      }
      const data = await res.json();
      if (!Array.isArray(data)) {
        return { success: false, error: "Onverwacht GitHub API antwoordformaat" };
      }
      return {
        success: true,
        commits: data.map((c: any) => ({
          hash: c.sha ? c.sha.substring(0, 7) : "",
          fullHash: c.sha || "",
          message: c.commit?.message ? c.commit.message.split("\n")[0] : "",
          author: c.commit?.author?.name || c.author?.login || "GitHub",
          date: c.commit?.author?.date || "",
          url: c.html_url || `https://github.com/${repo}/commit/${c.sha}`
        }))
      };
    } catch (err: any) {
      return { success: false, error: err.message || "Netwerkfout bij aanroepen GitHub API" };
    }
  }

  function clearLocalTempCaches() {
    const cleared: string[] = [];
    const tempDirs = [
      path.join(process.cwd(), "node_modules/.vite-temp"),
      path.join(process.cwd(), "node_modules/.vite"),
      path.join(process.cwd(), ".vite-temp")
    ];
    for (const dir of tempDirs) {
      if (fs.existsSync(dir)) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
          cleared.push(path.basename(dir));
        } catch (e) {
          // ignore
        }
      }
    }
    lastCacheClearedTime = new Date().toISOString();
    return cleared;
  }

  // 1. Get system & Git status
  app.get("/api/admin/system/status", requireAuth, requireAdmin, async (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");

    const isGitRepo = fs.existsSync(path.join(process.cwd(), ".git"));
    let branch = "main";
    let currentCommit = {
      hash: "onbekend",
      fullHash: "",
      message: "Geen Git-repo gedetecteerd",
      author: "Systeem",
      date: new Date().toISOString(),
      branch: "main",
      commitUrl: ""
    };
    let hasRemote = false;

    // Check version.json first (created at build time)
    const versionFiles = [
      path.join(process.cwd(), "dist", "version.json"),
      path.join(process.cwd(), "public", "version.json"),
      path.join(process.cwd(), "version.json")
    ];
    for (const vf of versionFiles) {
      if (fs.existsSync(vf)) {
        try {
          const vData = JSON.parse(fs.readFileSync(vf, "utf-8"));
          if (vData.hash && vData.hash !== "onbekend") {
            currentCommit = {
              ...currentCommit,
              ...vData,
              commitUrl: vData.fullHash
                ? `https://github.com/Lijstvanandel/website/commit/${vData.fullHash}`
                : `https://github.com/Lijstvanandel/website/commit/${vData.hash}`
            };
            if (vData.branch) branch = vData.branch;
          }
        } catch (e) {
          // ignore
        }
      }
    }

    if (isGitRepo) {
      const bRes = await runCmd("git rev-parse --abbrev-ref HEAD");
      if (bRes.success && bRes.stdout && bRes.stdout !== "HEAD") branch = bRes.stdout;

      const logRes = await runCmd('git log -1 --format="%h||%H||%s||%an||%cd"');
      if (logRes.success && logRes.stdout) {
        const parts = logRes.stdout.split("||");
        if (parts.length >= 4) {
          currentCommit = {
            hash: parts[0],
            fullHash: parts[1] || parts[0],
            message: parts[2] || "",
            author: parts[3] || "",
            date: parts[4] || new Date().toISOString(),
            branch,
            commitUrl: `https://github.com/Lijstvanandel/website/commit/${parts[1] || parts[0]}`
          };
        }
      } else {
        // Direct read from .git directory as fallback
        try {
          const headPath = path.join(process.cwd(), ".git", "HEAD");
          if (fs.existsSync(headPath)) {
            const headContent = fs.readFileSync(headPath, "utf-8").trim();
            if (headContent.startsWith("ref: ")) {
              const refRel = headContent.replace("ref: ", "").trim();
              branch = refRel.split("/").pop() || "main";
              const refFull = path.join(process.cwd(), ".git", refRel);
              if (fs.existsSync(refFull)) {
                const h = fs.readFileSync(refFull, "utf-8").trim();
                currentCommit = {
                  hash: h.substring(0, 7),
                  fullHash: h,
                  message: "Actieve commit uit git ref",
                  author: "Git",
                  date: new Date().toISOString(),
                  branch,
                  commitUrl: `https://github.com/Lijstvanandel/website/commit/${h}`
                };
              } else {
                const packedPath = path.join(process.cwd(), ".git", "packed-refs");
                if (fs.existsSync(packedPath)) {
                  const packed = fs.readFileSync(packedPath, "utf-8");
                  for (const line of packed.split("\n")) {
                    const trimmed = line.trim();
                    if (trimmed && !trimmed.startsWith("#") && !trimmed.startsWith("^") && trimmed.includes(refRel)) {
                      const h = trimmed.split(/\s+/)[0];
                      if (h && h.length >= 7) {
                        currentCommit = {
                          hash: h.substring(0, 7),
                          fullHash: h,
                          message: "Actieve commit uit git packed-refs",
                          author: "Git",
                          date: new Date().toISOString(),
                          branch,
                          commitUrl: `https://github.com/Lijstvanandel/website/commit/${h}`
                        };
                        break;
                      }
                    }
                  }
                }
              }
            } else if (headContent.length >= 7) {
              currentCommit = {
                hash: headContent.substring(0, 7),
                fullHash: headContent,
                message: "Actieve detached commit",
                author: "Git",
                date: new Date().toISOString(),
                branch,
                commitUrl: `https://github.com/Lijstvanandel/website/commit/${headContent}`
              };
            }
          }
        } catch (e) {
          // ignore
        }
      }

      const remoteRes = await runCmd("git remote");
      hasRemote = Boolean(remoteRes.success && remoteRes.stdout.includes("origin"));
    }

    const mem = process.memoryUsage();
    const cacheDiagnostics = getServerCacheDiagnostics(getDb);
    res.json({
      isGitRepo,
      branch,
      hasRemote,
      currentCommit,
      environment: process.env.NODE_ENV || "development",
      nodeVersion: process.version,
      platform: `${os.type()} ${os.release()} (${os.arch()})`,
      uptimeSeconds: Math.floor(process.uptime()),
      memoryUsage: {
        rss: `${Math.round(mem.rss / 1024 / 1024)} MB`,
        heapUsed: `${Math.round(mem.heapUsed / 1024 / 1024)} MB`,
        heapTotal: `${Math.round(mem.heapTotal / 1024 / 1024)} MB`
      },
      lastCacheCleared: lastCacheClearedTime,
      lastSystemSync: lastSystemSyncTime,
      cacheDiagnostics,
    });
  });

  // Public endpoint to fetch complete pre-assembled Public Site Snapshot in a single request
  app.get("/api/public/snapshot", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    if (req.headers["if-none-match"] === snap.etag) {
      return res.status(304).end();
    }
    res.json({
      version: snap.version,
      generatedAt: snap.generatedAt,
      fractieleden: snap.fractieleden,
      videos: snap.videos,
      newsSummaries: snap.newsSummaries,
      events: snap.events,
      categories: snap.categories,
      faqs: snap.faqs,
      speerpunten: snap.speerpunten,
      podcasts: snap.podcasts,
      features: snap.features,
    });
  });

  // Admin: Get Server-Side Snapshot Cache & Thumbnail Diagnostics
  app.get("/api/admin/cache/status", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.json(getServerCacheDiagnostics(getDb));
  });

  // Admin: Force Complete Cache Purge, Snapshot Rebuild, Static Video Thumbnail Pre-bake & Cloudflare Purge
  app.post("/api/admin/cache/purge", requireAuth, requireBoardOrAdmin, async (req: any, res: any) => {
    try {
      const rebuildThumbnails = req.body?.rebuildThumbnails !== false;
      const clearedTemp = clearLocalTempCaches();
      invalidateSqliteMemoryCache();
      const freshDb = getDb();
      const purgeResult = await forcePurgeAllCaches(freshDb, { rebuildThumbnails });
      lastCacheClearedTime = purgeResult.generatedAt;
      res.json({
        ...purgeResult,
        clearedTemp,
        message: `Server-Side Snapshot (${purgeResult.snapshotVersion}), HTML-cache en ${purgeResult.thumbnailsRebuilt} statische videothumbnails succesvol vernieuwd!`,
      });
    } catch (err: any) {
      console.error("[CACHE PURGE ERROR]:", err);
      res.status(500).json({
        success: false,
        error: "Fout bij legen van server-cache: " + (err?.message || String(err)),
      });
    }
  });

  // 2. Clear cache (legacy & system button: now also purges Server-Side Snapshot, HTML cache, Thumbnails & Cloudflare)
  app.post("/api/admin/system/clear-cache", requireAuth, requireAdmin, async (req: any, res: any) => {
    try {
      const cleared = clearLocalTempCaches();
      invalidateSqliteMemoryCache();
      const freshDb = getDb();
      const purgeResult = await forcePurgeAllCaches(freshDb, { rebuildThumbnails: true });
      lastCacheClearedTime = purgeResult.generatedAt;
      res.json({
        success: true,
        message: `Server-Side Snapshot (${purgeResult.snapshotVersion}), HTML-cache en ${purgeResult.thumbnailsRebuilt} statische videothumbnails succesvol vernieuwd!`,
        cleared,
        purgeResult,
        timestamp: lastCacheClearedTime
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || "Fout bij wissen van cache",
      });
    }
  });

  // 3. Check for updates from GitHub
  app.post("/api/admin/system/check-updates", requireAuth, requireAdmin, async (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");

    const isGitRepo = fs.existsSync(path.join(process.cwd(), ".git"));
    let branch = "main";
    let repoName = "Lijstvanandel/website";
    let currentHash = "";
    let currentFullHash = "";

    // 1. Haal de lokale actieve branch, remote en commit hash op
    if (isGitRepo) {
      const branchRes = await runCmd("git rev-parse --abbrev-ref HEAD");
      if (branchRes.success && branchRes.stdout && branchRes.stdout !== "HEAD") {
        branch = branchRes.stdout;
      }
      const remoteRes = await runCmd("git config --get remote.origin.url");
      if (remoteRes.success && remoteRes.stdout) {
        repoName = parseGitHubRepoFromRemote(remoteRes.stdout);
      }
      const headRes = await runCmd("git rev-parse HEAD");
      if (headRes.success && headRes.stdout) {
        currentFullHash = headRes.stdout.trim();
        currentHash = currentFullHash.substring(0, 7);
      }
    }

    // Fallback naar version.json indien HEAD niet direct via git beschikbaar was
    if (!currentHash) {
      const versionFiles = [
        path.join(process.cwd(), "dist", "version.json"),
        path.join(process.cwd(), "public", "version.json"),
        path.join(process.cwd(), "version.json")
      ];
      for (const vf of versionFiles) {
        if (fs.existsSync(vf)) {
          try {
            const vData = JSON.parse(fs.readFileSync(vf, "utf-8"));
            if (vData.hash && vData.hash !== "onbekend") {
              currentHash = vData.hash;
              currentFullHash = vData.fullHash || vData.hash;
              if (vData.branch) branch = vData.branch;
              break;
            }
          } catch (e) {
            // ignore
          }
        }
      }
    }

    // 2. Lokale git fetch origin proberen om lokale refs te vernieuwen
    let fetchOutput = "";
    let localGitBehindCount: number | null = null;
    let localGitCommits: any[] = [];
    if (isGitRepo) {
      const fetchRes = await runCmd(`git fetch origin ${branch}`, 25000);
      fetchOutput = fetchRes.stdout || fetchRes.stderr;
      const countRes = await runCmd(`git rev-list --count HEAD..origin/${branch}`);
      if (countRes.success && countRes.stdout) {
        localGitBehindCount = parseInt(countRes.stdout, 10);
        if (isNaN(localGitBehindCount)) localGitBehindCount = null;
      }
      if (localGitBehindCount && localGitBehindCount > 0) {
        const commitsRes = await runCmd(`git log HEAD..origin/${branch} --pretty=format:"%h||%H||%s||%an||%cr" -n 15`);
        if (commitsRes.success && commitsRes.stdout) {
          localGitCommits = commitsRes.stdout.split("\n").filter(Boolean).map(line => {
            const [h, fh, msg, author, time] = line.split("||");
            return {
              hash: h || "",
              fullHash: fh || h,
              message: msg || "",
              author: author || "",
              time: time || "",
              url: `https://github.com/${repoName}/commit/${fh || h}`
            };
          });
        }
      }
    }

    // 3. Raadpleeg direct de officiële GitHub REST API (100% accuraat en onafhankelijk van lokale git authenticatie)
    const apiResult = await fetchGitHubCommitsApi(repoName, branch, 15);

    if (apiResult.success && apiResult.commits && apiResult.commits.length > 0) {
      const remoteCommits = apiResult.commits;
      const latestRemote = remoteCommits[0];

      // Vergelijk huidige lokale commit met de nieuwste commit op GitHub
      const isUpToDate = currentFullHash
        ? latestRemote.fullHash === currentFullHash || latestRemote.hash === currentHash
        : false;

      let behindCount = 0;
      let pendingCommits: any[] = [];

      if (!isUpToDate) {
        let foundIndex = -1;
        if (currentHash) {
          foundIndex = remoteCommits.findIndex((c: any) =>
            (currentFullHash && c.fullHash === currentFullHash) ||
            c.hash === currentHash ||
            (c.fullHash && currentHash && c.fullHash.startsWith(currentHash)) ||
            (currentFullHash && c.hash && currentFullHash.startsWith(c.hash))
          );
        }

        if (foundIndex > 0) {
          behindCount = foundIndex;
          pendingCommits = remoteCommits.slice(0, foundIndex);
        } else if (foundIndex === 0) {
          behindCount = 0;
          pendingCommits = [];
        } else {
          // Niet gevonden in de top 15 commits van GitHub -> server loopt voorop of minimaal 15 commits achter
          behindCount = Math.max(localGitBehindCount || 0, remoteCommits.length);
          pendingCommits = remoteCommits.slice(0, 10);
        }
      }

      if (localGitBehindCount && localGitBehindCount > behindCount) {
        behindCount = localGitBehindCount;
        if (localGitCommits.length > 0) pendingCommits = localGitCommits;
      }

      return res.json({
        success: true,
        isGitRepo,
        branch,
        repo: repoName,
        updatesAvailable: behindCount > 0,
        behindCount,
        currentCommitHash: currentHash || "onbekend",
        latestRemoteCommit: latestRemote,
        pendingCommits: pendingCommits.map((c: any) => ({
          hash: c.hash,
          message: c.message,
          author: c.author,
          time: c.date ? new Date(c.date).toLocaleString("nl-NL") : (c.time || "Recent"),
          url: c.url
        })),
        fetchOutput,
        checkMethod: "github_api",
        message: behindCount > 0
          ? `Er zijn ${behindCount} nieuwe commit(s) gevonden op GitHub (${repoName})!`
          : `De server is up-to-date. Actieve commit #${currentHash || "huidig"} is gelijk aan de nieuwste commit op GitHub (#${latestRemote.hash}).`
      });
    }

    // 4. Fallback op lokale Git als GitHub API tijdelijk onbereikbaar is
    const behindCount = localGitBehindCount || 0;
    return res.json({
      success: true,
      isGitRepo,
      branch,
      repo: repoName,
      updatesAvailable: behindCount > 0,
      behindCount,
      currentCommitHash: currentHash,
      pendingCommits: localGitCommits,
      fetchOutput,
      checkMethod: "git_cli",
      message: behindCount > 0
        ? `Er zijn ${behindCount} nieuwe commit(s) gevonden via Git!`
        : `De server is up-to-date met origin/${branch}.`
    });
  });

  // 4. Deploy update / Full Sync (Cache leegmaken, git pull, npm run build, pm2 reload)
  app.post("/api/admin/system/full-sync", requireAuth, requireAdmin, async (req: any, res: any) => {
    const logs: string[] = [];
    const log = (msg: string) => {
      const timestamp = new Date().toLocaleTimeString("nl-NL");
      logs.push(`[${timestamp}] ${msg}`);
    };

    const isGitRepo = fs.existsSync(path.join(process.cwd(), ".git"));
    log("Start automatische synchronisatie en onderhoud...");

    // Stap 1: Cache legen
    log("Stap 1: Server- en tijdelijke bouwcache opschonen...");
    clearLocalTempCaches();
    log("Tijdelijke cachebestanden zijn succesvol verwijderd.");

    // Stap 2: Git pull uitvoeren
    let updated = false;
    let branch = "main";

    if (isGitRepo) {
      const branchRes = await runCmd("git rev-parse --abbrev-ref HEAD");
      branch = (branchRes.success && branchRes.stdout && branchRes.stdout !== "HEAD") ? branchRes.stdout : "main";
      log(`Actieve branch op de server: ${branch}`);

      log(`Stap 2: Wijzigingen ophalen van GitHub (git pull origin ${branch})...`);
      // Ruim eventuele lokaal gewijzigde build-artefacten (zoals version.json) op zodat git pull nooit blokkeert
      await runCmd("git checkout -- public/version.json 2>/dev/null || true");
      await runCmd("git checkout -- version.json 2>/dev/null || true");

      let pullRes = await runCmd(`git pull origin ${branch}`, 45000);
      if (pullRes.stdout) log(pullRes.stdout);
      if (pullRes.stderr && !pullRes.success) {
        log(`Fout/Waarschuwing: ${pullRes.stderr}`);
        // Als git pull alsnog klaagt over lokale merge conflict op gegenereerde bestanden, voer veilige checkout/stash uit
        if (pullRes.stderr.includes("overwritten by merge") || pullRes.stderr.includes("Please commit your changes or stash")) {
          log("Lokale gegenereerde bestanden gedetecteerd. Veilige reset van lokale buildbestanden...");
          await runCmd("git stash --include-untracked 2>/dev/null || git checkout -- .");
          pullRes = await runCmd(`git pull origin ${branch}`, 45000);
          if (pullRes.stdout) log(pullRes.stdout);
        }
      }

      if (pullRes.stdout.includes("Already up to date") || pullRes.stdout.includes("Al up-to-date")) {
        log(`Lokale repository is reeds up-to-date met origin/${branch}.`);
      } else if (pullRes.success) {
        log("Nieuwste bestanden succesvol binnengehaald vanaf GitHub!");
        updated = true;
      }
    } else {
      log("Stap 2: Geen Git repository gevonden in deze cloud-preview container. Git-pull overgeslagen.");
    }

    // Stap 3: Build uitvoeren
    log("Stap 3: Productiebundel compileren (npm run build)...");
    const buildRes = await runCmd("npm run build", 180000);
    if (buildRes.stdout) {
      const filteredStdout = buildRes.stdout.split("\n").slice(-8).join("\n");
      log(filteredStdout);
    }
    if (buildRes.stderr && !buildRes.success) {
      log(`Foutbericht tijdens build: ${buildRes.stderr}`);
    }

    if (!buildRes.success) {
      log("LET OP: De build is niet voltooid met foutcode. Bekijk de logs.");
    } else {
      log("Productiebuild succesvol afgerond! Nieuwe bestanden staan klaar in dist/.");
    }

    // Stap 4: PM2 procescontrole
    const pm2Check = await runCmd("pm2 -v");
    if (pm2Check.success) {
      log("Stap 4: PM2 procesmanager gedetecteerd. Server herstart veilig nadat dit antwoord is verstuurd.");
    }

    lastSystemSyncTime = new Date().toISOString();
    log("Synchronisatie en onderhoudsprocedure succesvol afgerond!");

    // Stuur eerst de volledige JSON-respons met alle logs naar de browser
    res.json({
      success: buildRes.success,
      updated,
      branch,
      logs,
      message: updated
        ? "Nieuwste wijzigingen zijn succesvol van GitHub opgehaald en gecompileerd! De server herstart automatisch over enkele seconden."
        : "Cache is geleegd en de applicatie is up-to-date gecontroleerd."
    });

    // Herstart PM2 pas 1.5 seconde NADAT de HTTP-verbinding netjes is afgerond en naar de browser is verstuurd
    if (pm2Check.success && buildRes.success) {
      setTimeout(async () => {
        try {
          console.log("[System] Herladen van PM2 proces na voltooide update...");
          await runCmd("pm2 restart osl --update-env || pm2 restart lijst-van-andel --update-env || pm2 restart all || pm2 reload all --update-env");
        } catch (e) {
          console.error("Fout bij uitvoeren van pm2 reload:", e);
        }
      }, 1500);
    }
  });

  // =================================================================
  // DATABASE BACKUPS & EXPORTS (Voor veilige productie back-ups)
  // =================================================================

  // Download raw database.sqlite binary file
  app.get("/api/admin/system/backup/sqlite", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      persistSqlite();
      const sqlitePath = getSqliteFilePath();
      if (!fs.existsSync(sqlitePath)) {
        return res.status(404).json({ error: "database.sqlite bestand niet gevonden" });
      }
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Disposition", `attachment; filename="osl-db-${dateStr}.sqlite"`);
      res.setHeader("Content-Type", "application/x-sqlite3");
      const fileStream = fs.createReadStream(sqlitePath);
      fileStream.pipe(res);
    } catch (err: any) {
      console.error("Fout bij downloaden van sqlite backup:", err);
      res.status(500).json({ error: "Fout bij downloaden van SQLite back-up: " + err.message });
    }
  });

  // Download full JSON export of all database tables and content
  app.get("/api/admin/system/backup/json", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      const dateStr = new Date().toISOString().slice(0, 10);
      const jsonContent = JSON.stringify(db, null, 2);
      res.setHeader("Content-Disposition", `attachment; filename="osl-full-export-${dateStr}.json"`);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.send(jsonContent);
    } catch (err: any) {
      console.error("Fout bij exporteren van JSON backup:", err);
      res.status(500).json({ error: "Fout bij exporteren van JSON back-up: " + err.message });
    }
  });

  // Importeer en herstel een JSON database export (handig bij migratie naar productie)
  app.post("/api/admin/system/backup/restore-json", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const { backupData, mergeMode = "merge" } = req.body;
      if (!backupData || typeof backupData !== "object") {
        return res.status(400).json({ error: "Ongeldige JSON back-up data aangeleverd." });
      }

      const db = getDb();
      let importedTables = 0;

      for (const [key, val] of Object.entries(backupData)) {
        if (!Array.isArray(val) && (typeof val !== "object" || val === null)) continue;

        if (Array.isArray(val)) {
          if (mergeMode === "merge" && Array.isArray(db[key])) {
            const existingMap = new Map((db[key] as any[]).map((item: any) => [String(item?.id || item?.slug || item?.key), item]));
            for (const item of val) {
              const id = String(item?.id || item?.slug || item?.key);
              if (id) {
                existingMap.set(id, { ...(existingMap.get(id) || {}), ...item });
              }
            }
            db[key] = Array.from(existingMap.values());
          } else {
            db[key] = val;
          }
          importedTables++;
        } else if (typeof val === "object") {
          db[key] = mergeMode === "merge" && typeof db[key] === "object" ? { ...db[key], ...val } : val;
          importedTables++;
        }
      }

      saveDb(db);
      persistSqlite();

      res.json({
        success: true,
        message: `Back-up succesvol verwerkt! ${importedTables} tabellen gesynchroniseerd met de productiedatabase.`,
      });
    } catch (err: any) {
      console.error("Fout bij importeren van JSON backup:", err);
      res.status(500).json({ error: "Fout bij importeren van back-up: " + err.message });
    }
  });

  // Maak direct een lokale snapshot back-up op de server in ./backups/
  app.post("/api/admin/system/backup/snapshot", requireAuth, requireAdmin, async (req: any, res: any) => {
    try {
      persistSqlite();
      const sqlitePath = getSqliteFilePath();
      if (!fs.existsSync(sqlitePath)) {
        return res.status(404).json({ error: "database.sqlite niet gevonden op schijf" });
      }

      const backupDir = path.join(process.cwd(), "backups");
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }

      const now = new Date();
      const timestamp = now.toISOString().replace(/[:.]/g, "-");
      const backupFile = path.join(backupDir, `db_snapshot_${timestamp}.sqlite`);

      fs.copyFileSync(sqlitePath, backupFile);

      // Lijst van recente server-backups ophalen
      const existingFiles = fs.readdirSync(backupDir)
        .filter(f => f.endsWith(".sqlite") || f.endsWith(".json"))
        .map(f => {
          const stats = fs.statSync(path.join(backupDir, f));
          return {
            filename: f,
            sizeKb: Math.round(stats.size / 1024),
            createdAt: stats.birthtime.toISOString()
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({
        success: true,
        message: `Back-up succesvol op de server opgeslagen in ${backupFile}!`,
        backupFile: path.basename(backupFile),
        totalBackups: existingFiles.length,
        backups: existingFiles.slice(0, 10)
      });
    } catch (err: any) {
      console.error("Fout bij maken van server snapshot:", err);
      res.status(500).json({ error: "Fout bij maken van snapshot: " + err.message });
    }
  });

  // Haal lijst op van gemaakte server backups
  app.get("/api/admin/system/backup/list", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const backupDir = path.join(process.cwd(), "backups");
      if (!fs.existsSync(backupDir)) {
        return res.json({ backups: [] });
      }
      const files = fs.readdirSync(backupDir)
        .filter(f => f.endsWith(".sqlite") || f.endsWith(".json"))
        .map(f => {
          const stats = fs.statSync(path.join(backupDir, f));
          return {
            filename: f,
            sizeKb: Math.round(stats.size / 1024),
            createdAt: stats.birthtime.toISOString()
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({ backups: files.slice(0, 20) });
    } catch (err: any) {
      res.json({ backups: [] });
    }
  });

  // Dynamic Sitemap generator for Google and other search engines
  app.get("/sitemap.xml", (req, res) => {
    try {
      const primaryDomain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl")
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "")
        .toLowerCase();
      const rawHost = String(req.headers["x-forwarded-host"] || req.get("host") || primaryDomain).split(",")[0].trim().toLowerCase();
      const isLocal = rawHost.includes("localhost") || rawHost.includes("127.0.0.1");
      const isAlias = rawHost === `www.${primaryDomain}` || rawHost.includes("scientiarum.nl") || rawHost.includes("lijstvanandel.nl");
      const host = isAlias ? primaryDomain : rawHost;
      const protocol = isLocal ? "http" : "https";
      const baseUrl = `${protocol}://${host}`;
      const db = getDb();

      const staticRoutes = [
        { url: "/", priority: "1.0", changefreq: "daily" },
        { url: "/standpunten", priority: "0.9", changefreq: "weekly" },
        { url: "/nieuws", priority: "0.9", changefreq: "daily" },
        { url: "/wijken-en-kernen", priority: "0.9", changefreq: "weekly" },
        { url: "/peilingen", priority: "0.8", changefreq: "weekly" },
        { url: "/agenda", priority: "0.8", changefreq: "daily" },
        { url: "/fractie", priority: "0.8", changefreq: "monthly" },
        { url: "/bestuur", priority: "0.7", changefreq: "monthly" },
        { url: "/steunfractie", priority: "0.7", changefreq: "monthly" },
        { url: "/contact", priority: "0.8", changefreq: "monthly" }
      ];

      const newsRoutes = (db.news || []).map((n: any) => ({
        url: `/nieuws/${n.id}`,
        priority: "0.8",
        changefreq: "weekly",
        lastmod: n.updatedAt ? n.updatedAt.split("T")[0] : (n.createdAt ? n.createdAt.split("T")[0] : (n.date || new Date().toISOString().split("T")[0]))
      }));

      const allWijken = db.wijken?.length ? db.wijken : BUURTKAART_43_WIJKEN;
      const wijkRoutes = allWijken.map((w: any) => ({
        url: `/wijken-en-kernen/${w.slug}`,
        priority: "0.8",
        changefreq: "weekly",
        lastmod: w.updatedAt ? w.updatedAt.split("T")[0] : new Date().toISOString().split("T")[0]
      }));

      const eventRoutes = (db.events || []).filter((e: any) => e.isPublic && e.isPublished).map((e: any) => ({
        url: `/agenda/${e.id}`,
        priority: "0.7",
        changefreq: "weekly",
        lastmod: e.updatedAt ? e.updatedAt.split("T")[0] : (e.createdAt ? e.createdAt.split("T")[0] : new Date().toISOString().split("T")[0])
      }));

      const videoRoutes = (db.videos || [])
        .filter((v: any) => v && v.id && v.isHidden !== true && v.isHidden !== "true")
        .map((v: any) => ({
          url: `/video/${v.id}`,
          priority: "0.8",
          changefreq: "weekly",
          lastmod: v.updatedAt
            ? String(v.updatedAt).split("T")[0]
            : (v.date ? String(v.date).split("T")[0] : new Date().toISOString().split("T")[0])
        }));

      const fractieledenRoutes = (db.fractieleden || [])
        .filter((m: any) => m && m.id)
        .map((m: any) => ({
          url: `/raadsleden/${m.id}`,
          priority: "0.8",
          changefreq: "monthly",
          lastmod: m.updatedAt ? String(m.updatedAt).split("T")[0] : new Date().toISOString().split("T")[0]
        }));

      const allUrls = [...staticRoutes, ...newsRoutes, ...wijkRoutes, ...eventRoutes, ...videoRoutes, ...fractieledenRoutes];

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allUrls.map(u => `  <url>
    <loc>${baseUrl}${u.url}</loc>
    ${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join("\n")}
</urlset>`;

      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
      return res.send(xml);
    } catch (e: any) {
      console.error("Fout bij genereren van sitemap:", e);
      res.status(500).send("Fout bij genereren van sitemap");
    }
  });

  // Robots.txt generator
  app.get("/robots.txt", (req, res) => {
    const primaryDomain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl")
      .replace(/^https?:\/\//i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
    const rawHost = String(req.headers["x-forwarded-host"] || req.get("host") || primaryDomain).split(",")[0].trim().toLowerCase();
    const isLocal = rawHost.includes("localhost") || rawHost.includes("127.0.0.1");
    const isAlias = rawHost === `www.${primaryDomain}` || rawHost.includes("scientiarum.nl") || rawHost.includes("lijstvanandel.nl");
    const host = isAlias ? primaryDomain : rawHost;
    const protocol = isLocal ? "http" : "https";
    const baseUrl = `${protocol}://${host}`;

    const txt = `User-agent: *
Allow: /
Disallow: /admin
Disallow: /dashboard
Disallow: /raadspaneel
Disallow: /login
Disallow: /registreren
Disallow: /api/
Disallow: /*?*filter=
Disallow: /*?*sort=
Disallow: /*?*tab=

Sitemap: ${baseUrl}/sitemap.xml
`;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
    return res.send(txt);
  });

  // ==========================================
  // RAADSPANEEL API ROUTES
  // ==========================================

  // Helper to enrich council topic with fractielid profile image, role, and id
  function enrichTopicWithMemberData(t: any, db: any) {
    if (!t) return t;
    const fractieleden = Array.isArray(db.fractieleden) ? db.fractieleden : [];
    const users = Array.isArray(db.users) ? db.users : [];

    let assignedMemberAvatar: string | null = null;
    let assignedMemberRole: string | null = null;
    let assignedMemberId: string | null = null;

    if (t.assignedTo || t.assignedName) {
      const user = users.find((u: any) => u.username === t.assignedTo || u.id === t.assignedTo);
      const fullName = user?.fullName || t.assignedName || t.assignedTo;

      const f = fractieleden.find((item: any) =>
        (t.assignedTo && (item.linkedUserId === t.assignedTo || item.linkedUsername === t.assignedTo)) ||
        (user && (item.linkedUserId === user.id || item.linkedUsername === user.username)) ||
        (fullName && item.name && item.name.toLowerCase().trim() === fullName.toLowerCase().trim()) ||
        (t.assignedTo && item.name && item.name.toLowerCase().trim() === t.assignedTo.toLowerCase().trim()) ||
        (t.assignedName && item.name && item.name.toLowerCase().trim() === t.assignedName.toLowerCase().trim())
      );

      if (f) {
        assignedMemberAvatar = f.imgUrl || f.img || null;
        assignedMemberRole = f.role || (f.type === "burgerraadslid" ? "Burgerraadslid" : "Raadslid");
        assignedMemberId = f.id || null;
      } else if (user) {
        assignedMemberAvatar = user.avatarUrl || user.photo || (user.fullName?.toLowerCase().includes("sammy") ? "/assets/sammy.webp" : null);
        assignedMemberRole = user.role === "admin" ? "Fractievoorzitter" : user.role === "raadslid" ? "Raadslid" : "Fractielid";
      } else if (fullName?.toLowerCase().includes("sammy")) {
        assignedMemberAvatar = "/assets/sammy.webp";
        assignedMemberRole = "Fractievoorzitter";
      }
    }

    return {
      ...t,
      assignedMemberAvatar: assignedMemberAvatar || (t.assignedName?.toLowerCase().includes("sammy") ? "/assets/sammy.webp" : null),
      assignedMemberRole: assignedMemberRole || (t.assignedName?.toLowerCase().includes("sammy") ? "Fractievoorzitter" : (t.assignedTo ? "Fractielid" : null)),
      assignedMemberId: assignedMemberId || null
    };
  }

  // Helper to determine topic municipality strictly
  function getTopicMunicipality(_topic: any): "steenwijkerland" {
    return "steenwijkerland";
  }

  // Helper to determine active municipality from request context
  function resolveRequestMunicipality(_req: any): "steenwijkerland" {
    return "steenwijkerland";
  }

  // 1. Get all council agenda topics (and scraping status) - strictly isolated per municipality
  const topicsResponseCache = new Map<string, { timestamp: number; data: any }>();

  app.get("/api/council/topics", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const targetMunicipality = resolveRequestMunicipality(req);
    const rawTopics = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];
    
    // Always hydrate with vault contributions to guarantee git-immunity and resurrection of past contributions
    const hydratedTopics = hydrateTopicsWithContributions(rawTopics);

    // Filter agenda topics strictly by municipality
    const scopedRawTopics = hydratedTopics.filter((t: any) => {
      const topicMuni = getTopicMunicipality(t);
      return topicMuni === targetMunicipality;
    });

    const cacheKey = `${targetMunicipality}_${scopedRawTopics.length}_${(db.users || []).length}`;
    const cached = topicsResponseCache.get(cacheKey);
    const now = Date.now();
    if (cached && (now - cached.timestamp < 30000)) {
      return res.json(cached.data);
    }

    const topics = scopedRawTopics.map((t: any) => {
      const withMember = enrichTopicWithMemberData(t, db);
      const enriched = enrichTopicWithStandpunten(withMember);

      // Compact representation for overview list: trims redundant document justifications to reduce payload while preserving direct document URLs
      const lightDocs = (enriched.documents || []).map((d: any) => {
        let docUrl = d.url || (d as any).bestand_url || (d as any).fileUrl || "";
        if (docUrl && docUrl.startsWith("/")) {
          docUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl${docUrl}`;
        }
        if (!docUrl && d.id) {
          if (enriched.meetingId) {
            docUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl/Agenda/Document/${enriched.meetingId}?documentId=${d.id}&agendaItemId=${enriched.agendaItemId || ""}`;
          } else {
            docUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl/Document/LoadAgendaItemDocument/${d.id}`;
          }
        }
        return {
          id: String(d.id),
          title: d.title,
          url: docUrl,
          fileType: d.fileType || "PDF",
          isLateDump: Boolean(d.isLateDump),
          isNewAfterCompile: Boolean(d.isNewAfterCompile),
          firstDetectedAt: d.firstDetectedAt,
          viewedBy: (d.viewedBy || []).map((v: any) => ({ username: v.username, fullName: v.fullName })),
        };
      });

      return {
        id: enriched.id,
        municipality: "steenwijkerland",
        meetingId: enriched.meetingId,
        meetingDate: enriched.meetingDate,
        meetingDateDisplay: enriched.meetingDateDisplay,
        meetingTitle: enriched.meetingTitle,
        meetingType: enriched.meetingType,
        agendaItemNumber: enriched.agendaItemNumber,
        title: enriched.title,
        description: enriched.description || "",
        category: enriched.category,
        assignedTo: enriched.assignedTo,
        assignedName: enriched.assignedName,
        assignedAt: enriched.assignedAt,
        isArchived: Boolean(enriched.isArchived),
        archivedAt: enriched.archivedAt,
        sourceUrl: enriched.sourceUrl,
        scrapedAt: enriched.scrapedAt,
        isParked: Boolean(enriched.isParked),
        parkedAt: enriched.parkedAt,
        parkedBy: enriched.parkedBy,
        previousCategory: enriched.previousCategory,
        markAsHamerstuk: Boolean(enriched.markAsHamerstuk),
        hasRecentDump: Boolean(enriched.hasRecentDump),
        hasDocumentDiff: Boolean(enriched.hasDocumentDiff),
        lastDiffDetectedAt: enriched.lastDiffDetectedAt,
        diffAlerts: enriched.diffAlerts,
        hasNewDocumentsSinceCompile: Boolean(enriched.hasNewDocumentsSinceCompile),
        newDocumentsCountSinceCompile: enriched.newDocumentsCountSinceCompile || 0,
        standpuntSummary: enriched.standpuntSummary,
        notes: enriched.notes || [],
        documents: lightDocs,
        totalDocumentsCount: (enriched.documents || []).length,
      };
    });

    const summary = db.councilScrapeSummary || {
      lastScrapedAt: null,
      totalMeetingsScraped: 0,
      totalTopics: topics.length,
      bespreekstukkenCount: topics.filter((t: any) => t.category === "Oordeelvorming - bespreekstukken" && !t.isArchived).length,
      archivedCount: topics.filter((t: any) => t.isArchived).length,
      status: "idle",
      municipality: "steenwijkerland",
    };

    // Get list of council members / fractieleden for assignment dropdown
    const councilMembers = (db.users || [])
      .filter((u: any) => {
        const isCouncil =
          u.role === "raadslid" ||
          u.role === "burgerraadslid" ||
          u.role === "fractielid" ||
          u.role === "fractievolger" ||
          u.role === "commissielid" ||
          u.role === "admin";
        if (!isCouncil) return false;
        return true;
      })
      .map((u: any) => ({
        id: u.id,
        username: u.username,
        fullName: u.fullName || u.username,
        role: u.role,
        municipality: u.municipality || "steenwijkerland",
      }));

    const responseData = {
      municipality: targetMunicipality,
      topics,
      summary,
      councilMembers
    };
    topicsResponseCache.set(cacheKey, { timestamp: now, data: responseData });

    return res.json(responseData);
  });

  // 1a-2. Lightweight dedicated endpoint for council members (always available, ultra-fast)
  app.get("/api/council/members", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const targetMunicipality = resolveRequestMunicipality(req);
    const councilMembers = (db.users || [])
      .filter((u: any) => {
        const isCouncil =
          u.role === "raadslid" ||
          u.role === "burgerraadslid" ||
          u.role === "fractielid" ||
          u.role === "fractievolger" ||
          u.role === "commissielid" ||
          u.role === "admin";
        if (!isCouncil) return false;
        const userMuni = (u.municipality || "steenwijkerland").toLowerCase().trim();
        return userMuni === targetMunicipality || userMuni === "alle" || u.role === "admin";
      })
      .map((u: any) => ({
        id: u.id,
        username: u.username,
        fullName: u.fullName || u.username,
        role: u.role,
        municipality: u.municipality || "steenwijkerland",
      }));
    return res.json({ members: councilMembers });
  });

  // 1b. Lazy-load full topic details (complete documents with URLs, detailed standpunten, notes) on selection
  app.get("/api/council/topics/:topicId", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const { topicId } = req.params;
    const decodedTopicId = decodeURIComponent(String(topicId || ""));
    const rawTopics = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];
    const topic = rawTopics.find((t: any) => String(t.id) === String(topicId) || String(t.id) === decodedTopicId);

    if (!topic) {
      return res.status(404).json({ error: "Agendapunt niet gevonden." });
    }

    const withMember = enrichTopicWithMemberData(topic, db);
    const enriched = enrichTopicWithStandpunten(withMember);
    if (Array.isArray(enriched.documents)) {
      enriched.documents = enriched.documents.map((d: any) => {
        let docUrl = d.url || (d as any).bestand_url || (d as any).fileUrl || "";
        if (docUrl && docUrl.startsWith("/")) {
          docUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl${docUrl}`;
        }
        if (!docUrl && d.id) {
          if (enriched.meetingId) {
            docUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl/Agenda/Document/${enriched.meetingId}?documentId=${d.id}&agendaItemId=${enriched.agendaItemId || ""}`;
          } else {
            docUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl/Document/LoadAgendaItemDocument/${d.id}`;
          }
        }
        return {
          ...d,
          id: String(d.id),
          url: docUrl,
        };
      });
    }

    return res.json({ topic: enriched });
  });

  // 2. Trigger manual scrape on demand (Protected by Idempotent Background Job Queue)
  app.post("/api/council/scrape-now", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const syncType = "COUNCIL_IBABS_SYNC";
      const idempotencyKey = `ibabs-scrape-${new Date().toISOString().slice(0, 13)}`;

      const { job, isDuplicate } = globalBackgroundJobQueue.enqueue(
        syncType,
        idempotencyKey,
        async (bgJob) => {
          globalBackgroundJobQueue.updateProgress(bgJob.id, 25, "Ophalen vergaderingen van iBabs...");
          const summary = await scrapeCouncilAgendas(undefined, { isManual: true });
          globalBackgroundJobQueue.updateProgress(bgJob.id, 80, "Topic categorisatie & dossierverdeling...");
          try {
            await distributeSteenwijkerlandDossiers();
          } catch (dErr: any) {
            console.warn("[STEENWIJKERLAND DOSSIERVERDELING WARN]:", dErr?.message);
          }
          globalBackgroundJobQueue.updateProgress(bgJob.id, 100, "Scraping en verdeling succesvol afgerond");
          return summary;
        },
        { initiatedBy: req.user?.username || "raadslid", initialAction: "Starten iBabs synchronisatie..." }
      );

      if (req.query.async === "true") {
        return res.status(202).json({
          success: true,
          message: isDuplicate ? "Achtergrondtaak draait al (idempotent beschermd)" : "Achtergrondtaak gestart",
          jobId: job.id,
          isDuplicate,
          job,
        });
      }

      const summary = await scrapeCouncilAgendas(undefined, { isManual: true });
      try {
        await distributeSteenwijkerlandDossiers();
      } catch (dErr: any) {
        console.warn("[STEENWIJKERLAND AUTO-DISTRIBUTE]:", dErr?.message);
      }
      return res.json({ success: true, message: "Agenda's en documenten voor Steenwijkerland succesvol gescraped en verdeeld over dossiers!", summary, jobId: job.id });
    } catch (err: any) {
      console.error("[RAADSPANEEL SCRAPER FOUT]", err);
      return res.status(500).json({ error: "Fout bij scrapen van vergaderstukken: " + err.message });
    }
  });

  // Dedicated Unified Dossier Synchronizer Endpoint
  app.post("/api/council/sync-dossiers", requireAuth, requireCouncilOrAdmin, async (_req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const distResult = await distributeSteenwijkerlandDossiers();
      return res.json({
        success: true,
        message: `Succesvol gesynchroniseerd: ${distResult.topicsDistributedCount} agendapunten en ${distResult.documentsDistributedCount} bespreekstukken verdeeld over ${distResult.dossiersCount} Steenwijkerlandse dossiers en subdossiers!`,
        municipality: "steenwijkerland",
        result: distResult,
      });
    } catch (err: any) {
      console.error("[SYNC DOSSIERS ERROR]:", err);
      return res.status(500).json({ error: "Fout bij synchroniseren met dossiers: " + err.message });
    }
  });

  // ============================================================================
  // EVENT LOOP HEALTH & WORKER THREAD STATS ENDPOINT
  // Demonstrates 0ms event loop blocking and isolated background parsing
  // ============================================================================
  app.get("/api/admin/system/event-loop-health", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const eventLoop = getEventLoopLagMetrics();
    const workerPool = globalPdfWorkerPool.getStats();
    const queueStats = globalBackgroundJobQueue.getStats();
    const memory = process.memoryUsage();

    return res.json({
      success: true,
      eventLoop,
      workerPool,
      queueStats,
      memory: {
        rssMb: Math.round(memory.rss / (1024 * 1024)),
        heapUsedMb: Math.round(memory.heapUsed / (1024 * 1024)),
        heapTotalMb: Math.round(memory.heapTotal / (1024 * 1024)),
      },
      timestamp: new Date().toISOString(),
    });
  });

  // ============================================================================
  // SCRAPER HEALTH & CIRCUIT BREAKER ENDPOINTS
  // ============================================================================
  app.get("/api/admin/scraper-health", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const health = getAllScraperHealth();
    return res.json({ success: true, health });
  });

  app.post("/api/admin/scraper-health/reset-circuit-breaker", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const { provider } = req.body || {};
    const result = resetScraperCircuitBreaker(provider);
    return res.json(result);
  });

  // ============================================================================
  // BACKGROUND JOBS QUEUE ENDPOINTS
  // ============================================================================
  app.get("/api/admin/jobs", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const limit = parseInt(String(req.query.limit || "30"), 10);
    const jobs = globalBackgroundJobQueue.getAllJobs(limit);
    const stats = globalBackgroundJobQueue.getStats();
    return res.json({ success: true, stats, jobs });
  });

  app.get("/api/admin/jobs/:id", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const job = globalBackgroundJobQueue.getJob(req.params.id);
    if (!job) return res.status(404).json({ error: "Taak niet gevonden" });
    return res.json({ success: true, job });
  });

  app.post("/api/admin/jobs/:id/cancel", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const success = globalBackgroundJobQueue.cancel(req.params.id, "Geannuleerd door beheerder");
    return res.json({ success, message: success ? "Taak geannuleerd" : "Kon taak niet annuleren (mogelijk reeds voltooid)" });
  });

  // 2a-2. Manual Diff-Check trigger (Watchdog on demand)
  app.post("/api/council/diff-check-now", requireAuth, requireCouncilOrAdmin, async (_req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const summary = await scrapeCouncilAgendas(undefined, { isManual: true });
      const db = getDb();
      const allTopics = db.councilAgendaTopics || [];
      const topicsWithDumps = allTopics.filter((t: any) => t.hasRecentDump || t.hasDocumentDiff);
      
      return res.json({
        success: true,
        message: topicsWithDumps.length > 0
          ? `Diff-check voltooid! ${topicsWithDumps.length} agendapunt(en) met recente updates of 'vrijdagmiddag-dumps' gevonden.`
          : "Diff-check voltooid: Alle raadsstukken voor Steenwijkerland zijn 100% up-to-date. Geen nieuwe dumps gedetecteerd.",
        summary,
        topicsWithDumpsCount: topicsWithDumps.length,
        topics: allTopics,
      });
    } catch (err: any) {
      console.error("[RAADSPANEEL DIFF-CHECK FOUT]", err);
      return res.status(500).json({ error: "Fout bij uitvoeren van diff-check: " + err.message });
    }
  });

  // 2a-3. Dismiss diff alerts on a specific topic
  app.post("/api/council/topics/:topicId/dismiss-diff", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const { topicId } = req.params;
    const updated = dismissTopicDiffAlert(topicId, req.user?.username || req.user?.fullName);
    if (!updated) {
      return res.status(404).json({ error: "Onderwerp niet gevonden" });
    }
    const db = getDb();
    const enriched = enrichTopicWithStandpunten(enrichTopicWithMemberData(updated, db));
    return res.json({ success: true, topic: enriched });
  });

  // 2a-4. Dismiss all diff alerts (strictly scoped to municipality)
  app.post("/api/council/dismiss-all-diffs", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const targetMunicipality = resolveRequestMunicipality(req);
    const count = dismissAllDiffAlerts(req.user?.username || req.user?.fullName);
    const db = getDb();
    const rawTopics = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];
    const scopedTopics = rawTopics.filter((t: any) => getTopicMunicipality(t) === targetMunicipality);
    const topics = scopedTopics.map((t: any) => {
      const withMember = enrichTopicWithMemberData(t, db);
      return enrichTopicWithStandpunten(withMember);
    });
    return res.json({ success: true, updatedCount: count, topics });
  });

  // 2b. Clear unassigned scraper topics (preserves assigned topics & notes)
  app.post("/api/council/clear-unassigned", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const result = clearUnassignedCouncilTopics("steenwijkerland");
      const db = getDb();
      const allTopics = db.councilAgendaTopics || [];
      return res.json({
        success: true,
        removedCount: result.removedCount,
        remainingCount: result.remainingCount,
        topics: allTopics,
        summary: db.councilScrapeSummary,
        message: `${result.removedCount} onverdeelde onderwerpen van Steenwijkerland gewist. ${result.remainingCount} toegewezen/actieve onderwerpen behouden.`
      });
    } catch (err: any) {
      console.error("[RAADSPANEEL CLEAR FOUT]", err);
      return res.status(500).json({ error: "Fout bij leegmaken van onverdeelde stukken: " + err.message });
    }
  });

  // 3. Assign topic to council member (Strict municipality isolation)
  app.patch("/api/council/topics/:topicId/assign", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    const { topicId } = req.params;
    const { assignedTo } = req.body; // username or null
    const db = getDb();

    if (!Array.isArray(db.councilAgendaTopics)) {
      db.councilAgendaTopics = [];
    }

    const topic = db.councilAgendaTopics.find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Onderwerp niet gevonden" });
    }

    const topicMuni = getTopicMunicipality(topic);

    let assignedMemberName: string | null = null;
    let assignedUserObj: any = null;
    if (assignedTo && assignedTo !== "none") {
      const user = (db.users || []).find((u: any) => u.username === assignedTo || u.id === assignedTo);
      if (!user) {
        return res.status(404).json({ error: "Geselecteerd raadslid niet gevonden." });
      }

      assignedUserObj = user;
      assignedMemberName = user ? (user.fullName || user.username) : assignedTo;
      topic.assignedTo = user ? user.username : assignedTo;
      topic.assignedName = assignedMemberName;
      topic.assignedAt = new Date().toISOString();
    } else {
      topic.assignedTo = null;
      topic.assignedName = null;
      topic.assignedAt = null;
    }

    saveDb(db);
    recordCouncilContribution(topic);
    persistSqlite();
    topicsResponseCache.clear();

    // Send push notification to assigned user if assigned
    if (assignedUserObj) {
      try {
        await notifyTopicAssigned(db, topic, assignedUserObj, saveDb);
      } catch (pushErr: any) {
        console.warn("[PUSH NOTIFICATIE FOUT TOEPASSEN ONDERWERP]:", pushErr?.message);
      }
    }

    return res.json({
      success: true,
      topic,
      message: assignedTo ? `Onderwerp succesvol toegewezen aan ${assignedMemberName}.` : "Toewijzing verwijderd."
    });
  });

  // 3b. Park topic with mandatory reason
  app.post("/api/council/topics/:topicId/park", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    const { topicId } = req.params;
    const { reason } = req.body;

    if (!reason || !reason.trim()) {
      return res.status(400).json({ error: "Een reden voor het parkeren is verplicht." });
    }

    const db = getDb();
    if (!Array.isArray(db.councilAgendaTopics)) {
      db.councilAgendaTopics = [];
    }

    const topic = db.councilAgendaTopics.find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Onderwerp niet gevonden" });
    }

    const trimmedReason = reason.trim();
    const actorName = req.user?.fullName || req.user?.username || "Fractielid";

    topic.isParked = true;
    topic.parkedReason = trimmedReason;
    topic.parkedAt = new Date().toISOString();
    topic.parkedBy = actorName;
    topic.status = "geparkeerd";
    if (!topic.previousCategory) {
      topic.previousCategory = topic.category || "Oordeelvorming - bespreekstukken";
    }

    if (!Array.isArray(topic.notes)) {
      topic.notes = [];
    }
    topic.notes.push({
      id: "note-" + Date.now(),
      author: actorName,
      note: `📌 Onderwerp geparkeerd: "${trimmedReason}"`,
      source: "fractie",
      createdAt: new Date().toISOString()
    });

    saveDb(db);
    recordCouncilContribution(topic);

    const enriched = enrichTopicWithStandpunten(enrichTopicWithMemberData(topic, db));
    return res.json({
      success: true,
      topic: enriched,
      message: `Onderwerp '${topic.title}' is succesvol geparkeerd met als reden: "${trimmedReason}".`
    });
  });

  // 3c. Unpark topic and return it to 'Oordeelvorming - bespreekstukken'
  app.post("/api/council/topics/:topicId/unpark", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    const { topicId } = req.params;
    const db = getDb();
    if (!Array.isArray(db.councilAgendaTopics)) {
      db.councilAgendaTopics = [];
    }

    const topic = db.councilAgendaTopics.find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Onderwerp niet gevonden" });
    }

    const actorName = req.user?.fullName || req.user?.username || "Fractielid";
    const previousReason = topic.parkedReason || "";

    topic.isParked = false;
    topic.parkedReason = undefined;
    topic.parkedAt = null;
    topic.parkedBy = null;
    topic.status = "bespreekstuk";
    // Always return to "Oordeelvorming - bespreekstukken" as requested
    topic.category = "Oordeelvorming - bespreekstukken";

    if (!Array.isArray(topic.notes)) {
      topic.notes = [];
    }
    topic.notes.push({
      id: "note-" + Date.now(),
      author: actorName,
      note: `▶️ Parkering opgeheven${previousReason ? ` (voorheen geparkeerd met reden: "${previousReason}")` : ""}. Onderwerp teruggeplaatst naar Oordeelvorming - Bespreekstukken.`,
      source: "fractie",
      createdAt: new Date().toISOString()
    });

    saveDb(db);
    recordCouncilContribution(topic);

    const enriched = enrichTopicWithStandpunten(enrichTopicWithMemberData(topic, db));
    return res.json({
      success: true,
      topic: enriched,
      message: `Onderwerp '${topic.title}' is succesvol teruggeplaatst naar Oordeelvorming - Bespreekstukken.`
    });
  });

  // 4. Mark document as viewed (or toggle)
  app.post("/api/council/topics/:topicId/documents/:docId/view", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    const { topicId, docId } = req.params;
    const username = req.user.username;
    const fullName = req.user.fullName || username;
    const db = getDb();

    if (!Array.isArray(db.councilAgendaTopics)) {
      db.councilAgendaTopics = [];
    }

    const topic = db.councilAgendaTopics.find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Onderwerp niet gevonden" });
    }

    const doc = (topic.documents || []).find((d: any) => d.id === docId);
    if (!doc) {
      return res.status(404).json({ error: "Document niet gevonden in dit agendapunt" });
    }

    if (!Array.isArray(doc.viewedBy)) {
      doc.viewedBy = [];
    }

    const existingIdx = doc.viewedBy.findIndex((v: any) => v.username === username);
    if (existingIdx >= 0) {
      // Toggle off if already marked or update time
      if (req.body.toggleOff) {
        doc.viewedBy.splice(existingIdx, 1);
      } else {
        doc.viewedBy[existingIdx].viewedAt = new Date().toISOString();
      }
    } else {
      doc.viewedBy.push({
        username,
        fullName,
        viewedAt: new Date().toISOString()
      });
    }

    saveDb(db);

    // Check if ALL documents in this topic are now marked as viewed by this user or the assigned member
    const targetUsername = topic.assignedTo || username;
    const allDocs = Array.isArray(topic.documents) ? topic.documents : [];
    const allRead = allDocs.length > 0 && allDocs.every((d: any) =>
      Array.isArray(d.viewedBy) && d.viewedBy.some((v: any) => v.username === targetUsername || v.username === username)
    );

    if (allRead && !req.body.toggleOff) {
      try {
        await notifyAllDocumentsViewed(db, topic, { id: req.user.id, username, fullName }, saveDb);
      } catch (pushErr: any) {
        console.warn("[PUSH NOTIFICATIE FOUT DOCUMENTEN GELEZEN]:", pushErr?.message);
      }
    }

    return res.json({
      success: true,
      topic,
      document: doc,
      allRead
    });
  });

  // 4b. Update Topic Contributions (Bijdrage Politieke Markt, Bijdrage Raadsvergadering, Hamerstuk)
  app.patch("/api/council/topics/:topicId/contributions", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { topicId } = req.params;
    const {
      bijdragePolitiekeMarkt,
      bijdragePolitiekeMarktStructured,
      bijdrageRaadsvergadering,
      bijdrageRaadsvergaderingStructured,
      markAsHamerstuk,
    } = req.body;
    const db = getDb();

    const topic = (db.councilAgendaTopics || []).find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Onderwerp niet gevonden" });
    }

    if (bijdragePolitiekeMarkt !== undefined) {
      topic.bijdragePolitiekeMarkt = bijdragePolitiekeMarkt;
      if (bijdragePolitiekeMarktStructured !== undefined) {
        topic.bijdragePolitiekeMarktStructured = bijdragePolitiekeMarktStructured;
      }
      topic.bijdragePolitiekeMarktUpdatedBy = req.user.fullName || req.user.username;
      topic.bijdragePolitiekeMarktUpdatedAt = new Date().toISOString();
    } else if (bijdragePolitiekeMarktStructured !== undefined) {
      topic.bijdragePolitiekeMarktStructured = bijdragePolitiekeMarktStructured;
      topic.bijdragePolitiekeMarktUpdatedBy = req.user.fullName || req.user.username;
      topic.bijdragePolitiekeMarktUpdatedAt = new Date().toISOString();
    }

    if (bijdrageRaadsvergadering !== undefined) {
      topic.bijdrageRaadsvergadering = bijdrageRaadsvergadering;
      if (bijdrageRaadsvergaderingStructured !== undefined) {
        topic.bijdrageRaadsvergaderingStructured = bijdrageRaadsvergaderingStructured;
      }
      topic.bijdrageRaadsvergaderingUpdatedBy = req.user.fullName || req.user.username;
      topic.bijdrageRaadsvergaderingUpdatedAt = new Date().toISOString();
    } else if (bijdrageRaadsvergaderingStructured !== undefined) {
      topic.bijdrageRaadsvergaderingStructured = bijdrageRaadsvergaderingStructured;
      topic.bijdrageRaadsvergaderingUpdatedBy = req.user.fullName || req.user.username;
      topic.bijdrageRaadsvergaderingUpdatedAt = new Date().toISOString();
    }

    if (markAsHamerstuk === true) {
      topic.status = "hamerstuk_afgehandeld";
      topic.category = "Oordeelvorming - hamerstukken";
      topic.hamerstukAfgehandeldAt = new Date().toISOString();
      topic.hamerstukAfgehandeldBy = req.user.fullName || req.user.username;
    } else if (markAsHamerstuk === false) {
      topic.status = "in_behandeling";
      topic.hamerstukAfgehandeldAt = null;
      topic.hamerstukAfgehandeldBy = null;
    }

    saveDb(db);
    recordCouncilContribution(topic);
    persistSqlite();

    return res.json({
      success: true,
      topic,
      message: "Bijdragen en status succesvol opgeslagen en permanent beveiligd in de kluis."
    });
  });

  // 4b-1. Export all council contributions & parked pieces as a git-immune JSON payload
  app.get("/api/council/contributions/export", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const records = exportCouncilContributions();
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Disposition", `attachment; filename="raadspaneel-bijdragen-kluis-${dateStr}.json"`);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.send(JSON.stringify(records, null, 2));
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij exporteren: " + err.message });
    }
  });

  // 4b-2. Synchronize client-cached contributions to server (auto-heal / restore after git pull)
  app.post("/api/council/contributions/sync-from-client", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const { contributions } = req.body;
      if (!Array.isArray(contributions) || contributions.length === 0) {
        return res.json({ success: true, importedCount: 0, message: "Geen bijdragen aangeleverd om te synchroniseren." });
      }

      const { importedCount } = importCouncilContributions(contributions);
      const db = getDb();
      if (Array.isArray(db.councilAgendaTopics)) {
        db.councilAgendaTopics = hydrateTopicsWithContributions(db.councilAgendaTopics);
        saveDb(db);
        persistSqlite();
      }

      topicsResponseCache.clear();

      res.json({
        success: true,
        importedCount,
        message: `${importedCount} bijdrage(n) en geparkeerde stukken succesvol hersteld en gesynchroniseerd met de server.`,
      });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij synchroniseren: " + err.message });
    }
  });

  // 4c. Member Dashboard: Get Active Council Topics for Members
  app.get("/api/council/member-topics", requireAuth, (req: any, res: any) => {
    const user = req.user;
    const isPaidMember =
      user?.role === "admin" ||
      user?.role === "raadslid" ||
      user?.role === "bestuur" ||
      user?.role === "secretaris" ||
      user?.role === "penningmeester" ||
      user?.billingStatus === "paid" ||
      user?.billingStatus === "exempt";

    // If membership dues are not paid/exempt, do not expose the council topics
    if (!isPaidMember) {
      return res.json({
        topics: [],
        myContributions: [],
        requiresMembership: true,
        message: "Onderwerpen en stukken zijn exclusief toegankelijk voor leden van wie de contributie is voldaan."
      });
    }

    const db = getDb();
    const allTopics = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];

    // Filter active (non-archived) topics
    const memberTopics = allTopics
      .filter((t: any) => !t.isArchived)
      .map((t: any) => {
        const enriched = enrichTopicWithMemberData(t, db);
        const memberNotesCount = (t.notes || []).filter((n: any) => n.source === "ledenfeedback").length;
        const fractieNotesCount = (t.notes || []).filter((n: any) => n.source !== "ledenfeedback").length;
        
        return {
          id: enriched.id,
          title: enriched.title,
          description: enriched.description,
          meetingDate: enriched.meetingDate,
          meetingDateDisplay: enriched.meetingDateDisplay,
          meetingTitle: enriched.meetingTitle,
          category: enriched.category,
          status: enriched.status || "in_behandeling",
          assignedTo: enriched.assignedTo,
          assignedName: enriched.assignedName,
          assignedMemberAvatar: enriched.assignedMemberAvatar,
          assignedMemberRole: enriched.assignedMemberRole,
          assignedMemberId: enriched.assignedMemberId,
          documents: enriched.documents || [],
          memberNotesCount,
          fractieNotesCount,
          hamerstukAfgehandeldAt: enriched.hamerstukAfgehandeldAt,
          hamerstukAfgehandeldBy: enriched.hamerstukAfgehandeldBy,
          // Only show member's own submitted feedback notes
          myFeedback: (enriched.notes || []).filter((n: any) => n.authorUsername === req.user.username && n.source === "ledenfeedback")
        };
      });

    // Collect all contributions submitted by this member across both active and archived topics
    const myContributions = allTopics
      .flatMap((t: any) => {
        const enriched = enrichTopicWithMemberData(t, db);
        const ownNotes = (enriched.notes || []).filter(
          (n: any) => n.authorUsername === req.user.username && n.source === "ledenfeedback"
        );
        return ownNotes.map((n: any) => ({
          id: n.id,
          topicId: enriched.id,
          topicTitle: enriched.title,
          topicCategory: enriched.category || "Oordeelvorming",
          meetingDate: enriched.meetingDate || "",
          meetingDateDisplay: enriched.meetingDateDisplay || "",
          meetingTitle: enriched.meetingTitle || "",
          isArchived: Boolean(t.isArchived),
          assignedName: enriched.assignedName || null,
          documentId: n.documentId || null,
          documentTitle: n.documentTitle || null,
          note: n.note,
          createdAt: n.createdAt,
        }));
      })
      .sort((a: any, b: any) => {
        const ta = new Date(a.createdAt || 0).getTime();
        const tb = new Date(b.createdAt || 0).getTime();
        return tb - ta;
      });

    return res.json({
      topics: memberTopics,
      myContributions,
    });
  });

  // 4d. Member Dashboard: Post Feedback / Input on a Council Topic
  app.post("/api/council/topics/:topicId/member-feedback", requireAuth, async (req: any, res: any) => {
    const { topicId } = req.params;
    const { feedback, documentId, documentTitle } = req.body;

    if (!feedback || typeof feedback !== "string" || !feedback.trim()) {
      return res.status(400).json({ error: "Inbreng of feedback mag niet leeg zijn." });
    }

    const db = getDb();
    const topic = (db.councilAgendaTopics || []).find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Onderwerp niet gevonden" });
    }

    if (!Array.isArray(topic.notes)) {
      topic.notes = [];
    }

    const memberName = req.user.fullName || req.user.username;
    const newFeedbackNote = {
      id: "feedback_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
      authorUsername: req.user.username,
      authorName: memberName,
      memberEmail: req.user.email || null,
      documentId: documentId || null,
      documentTitle: documentTitle || null,
      note: feedback.trim(),
      source: "ledenfeedback",
      createdAt: new Date().toISOString()
    };

    topic.notes.push(newFeedbackNote);
    saveDb(db);
    recordCouncilContribution(topic);
    persistSqlite();

    // Send push notification to assigned council member & fractie admins
    try {
      await notifyMemberFeedbackSubmitted(db, topic, { id: req.user.id, username: req.user.username, fullName: memberName }, feedback.trim(), saveDb);
    } catch (pushErr: any) {
      console.warn("[PUSH NOTIFICATIE FOUT LEDENFEEDBACK]:", pushErr?.message);
    }

    return res.json({
      success: true,
      topic,
      feedback: newFeedbackNote,
      message: "Uw inbreng is direct doorgestuurd naar de fractie!"
    });
  });

  // 5. Add note to a topic or document
  app.post("/api/council/topics/:topicId/notes", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { topicId } = req.params;
    const { note, documentId, documentTitle } = req.body;

    if (!note || typeof note !== "string" || !note.trim()) {
      return res.status(400).json({ error: "Notitie mag niet leeg zijn." });
    }

    const db = getDb();
    if (!Array.isArray(db.councilAgendaTopics)) {
      db.councilAgendaTopics = [];
    }

    const topic = db.councilAgendaTopics.find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Onderwerp niet gevonden" });
    }

    if (!Array.isArray(topic.notes)) {
      topic.notes = [];
    }

    const newNote = {
      id: "note_" + Date.now() + "_" + Math.random().toString(36).substring(2, 7),
      authorUsername: req.user.username,
      authorName: req.user.fullName || req.user.username,
      documentId: documentId || null,
      documentTitle: documentTitle || null,
      note: note.trim(),
      source: "fractie",
      createdAt: new Date().toISOString()
    };

    topic.notes.push(newNote);
    saveDb(db);
    recordCouncilContribution(topic);
    persistSqlite();

    return res.json({
      success: true,
      topic,
      note: newNote,
      message: "Notitie succesvol toegevoegd."
    });
  });

  // 6. Delete note
  app.delete("/api/council/topics/:topicId/notes/:noteId", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { topicId, noteId } = req.params;
    const db = getDb();

    const topic = (db.councilAgendaTopics || []).find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Onderwerp niet gevonden" });
    }

    if (!Array.isArray(topic.notes)) {
      return res.status(404).json({ error: "Notitie niet gevonden" });
    }

    const noteIdx = topic.notes.findIndex((n: any) => n.id === noteId);
    if (noteIdx < 0) {
      return res.status(404).json({ error: "Notitie niet gevonden" });
    }

    const note = topic.notes[noteIdx];
    // Only note author or admin can delete
    if (note.authorUsername !== req.user.username && req.user.role !== "admin") {
      return res.status(403).json({ error: "U kunt alleen uw eigen notities verwijderen." });
    }

    topic.notes.splice(noteIdx, 1);
    saveDb(db);
    recordCouncilContribution(topic);
    persistSqlite();

    return res.json({
      success: true,
      topic,
      message: "Notitie succesvol verwijderd."
    });
  });

  // 6b. Compileer Ondersteuningsdossier per agendapunt met zero-hallucination & dossiersysteem-koppeling
  app.post("/api/council/topics/:topicId/compile-dossier", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    const { topicId } = req.params;
    try {
      const result = await compileSupportDossierForTopic(topicId, req.user);
      return res.json({
        success: true,
        topic: result.topic,
        compiledDossier: result.compiledDossier,
        linkedDossier: result.linkedDossier,
        message: "Ondersteuningsdossier succesvol gecompileerd en gekoppeld aan het dossiersysteem."
      });
    } catch (err: any) {
      console.error(`[SUPPORT DOSSIER ERROR for ${topicId}]:`, err);
      return res.status(500).json({
        error: err.message || "Fout bij compileren van ondersteuningsdossier."
      });
    }
  });

  // Get compiled support dossier for a topic
  app.get("/api/council/topics/:topicId/support-dossier", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { topicId } = req.params;
    const db = getDb();
    const topic = (db.councilAgendaTopics || []).find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Agendapunt niet gevonden" });
    }
    return res.json({
      success: true,
      compiledDossier: topic.compiledDossier || null,
      linkedDossierSlug: topic.linkedDossierSlug || null,
      linkedDossierId: topic.linkedDossierId || null
    });
  });

  // Reset / delete compiled support dossier for a topic
  app.delete("/api/council/topics/:topicId/support-dossier", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { topicId } = req.params;
    const db = getDb();
    const topicIdx = (db.councilAgendaTopics || []).findIndex((t: any) => t.id === topicId);
    if (topicIdx < 0) {
      return res.status(404).json({ error: "Agendapunt niet gevonden" });
    }
    const topic = db.councilAgendaTopics[topicIdx];
    topic.compiledDossier = null;
    saveDb(db);
    return res.json({
      success: true,
      topic,
      message: "Ondersteuningsdossier gereset."
    });
  });

  // 6b-2. Export all documents, steundossier files, and per-document standpoints overview for a topic as a single .ZIP archive
  app.get("/api/council/topics/:topicId/export-zip", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    const { topicId } = req.params;
    const db = getDb();
    const topic = (db.councilAgendaTopics || []).find((t: any) => t.id === topicId);
    if (!topic) {
      return res.status(404).json({ error: "Agendapunt niet gevonden" });
    }

    const docs = Array.isArray(topic.documents) ? topic.documents : [];
    const hasSupportDossier = Boolean(topic.compiledDossier);
    if (docs.length === 0 && !hasSupportDossier) {
      return res.status(400).json({ error: "Dit agendapunt bevat geen documenten of steundossier om te exporteren." });
    }

    try {
      const { zipBuffer, zipFilename, agendaDocCount, supportDocCount } = await buildCouncilTopicExportZip(topic, db);
      const safeHeaderFilename = zipFilename.replace(/["\r\n]/g, "");

      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${safeHeaderFilename}"`);
      res.setHeader("Content-Length", String(zipBuffer.length));
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Export-Agenda-Docs", String(agendaDocCount));
      res.setHeader("X-Export-Support-Docs", String(supportDocCount));
      return res.send(zipBuffer);
    } catch (zipErr: any) {
      console.error("[ZIP EXPORT ERROR]:", zipErr);
      return res.status(500).json({ error: "Fout bij samenstellen van ZIP-bestand: " + (zipErr.message || zipErr) });
    }
  });

  // 6c. Standpunten koppeling & handmatige fractie-aanpassingen
  app.patch("/api/council/topics/:topicId/standpunten", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { topicId } = req.params;
    const { matchedStandpunten, standpuntSummary } = req.body;
    const db = getDb();
    const topicIdx = (db.councilAgendaTopics || []).findIndex((t: any) => t.id === topicId);
    if (topicIdx < 0) {
      return res.status(404).json({ error: "Agendapunt niet gevonden" });
    }

    const topic = db.councilAgendaTopics[topicIdx];
    if (Array.isArray(matchedStandpunten)) {
      topic.matchedStandpunten = matchedStandpunten.map((m: any) => ({
        ...m,
        manuallyAdjusted: true,
        adjustedBy: req.user?.username || "raadslid",
        adjustedAt: new Date().toISOString(),
      }));
    }
    if (standpuntSummary) {
      topic.standpuntSummary = standpuntSummary;
    } else {
      const enriched = enrichTopicWithStandpunten(topic);
      topic.standpuntSummary = enriched.standpuntSummary;
    }

    saveDb(db);
    return res.json({
      success: true,
      topic: enrichTopicWithStandpunten(enrichTopicWithMemberData(topic, db)),
      message: "Standpunten succesvol opgeslagen."
    });
  });

  // 6d. Diepe AI-analyse en doorscannen van stukken met partijprogramma (Gemini 3.8 Flash)
  const handleScanTopicStandpunten = async (req: any, res: any) => {
    const { topicId } = req.params;
    const db = getDb();
    const topicIdx = (db.councilAgendaTopics || []).findIndex((t: any) => t.id === topicId);
    if (topicIdx < 0) {
      return res.status(404).json({ error: "Agendapunt niet gevonden" });
    }

    const topic = db.councilAgendaTopics[topicIdx];

    try {
      const result = await scanTopicDocumentsAndMatchStandpunten(topic, db);
      saveDb(db);

      return res.json({
        success: true,
        topic: enrichTopicWithMemberData(result.topic, db),
        matchedStandpunten: result.matchedStandpunten,
        summary: result.summary,
        message: result.message || `Stukken succesvol doorgescand: ${result.matchedStandpunten.length} partijstandpunt(en) gekoppeld.`,
      });
    } catch (err: any) {
      console.error("[AI STANDPUNTEN ERROR]", err);
      return res.status(500).json({ error: "Fout bij analyseren van standpunten: " + err.message });
    }
  };

  app.post("/api/council/topics/:topicId/standpunten/ai-analyze", requireAuth, requireCouncilOrAdmin, handleScanTopicStandpunten);
  app.post("/api/council/topics/:topicId/standpunten/scan-documents", requireAuth, requireCouncilOrAdmin, handleScanTopicStandpunten);

  // -------------------------------------------------------------
  // WRITTEN QUESTIONS & DOSSIER BUILDER (ART. 41 RvO)
  // -------------------------------------------------------------
  app.get("/api/council/written-questions", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const dossiers = Array.isArray(db.writtenQuestionDossiers) ? db.writtenQuestionDossiers : [];
    return res.json({ dossiers });
  });

  app.post("/api/council/written-questions", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!Array.isArray(db.writtenQuestionDossiers)) {
      db.writtenQuestionDossiers = [];
    }

    const payload = req.body;
    if (!payload || !payload.title) {
      return res.status(400).json({ error: "Titel is verplicht" });
    }

    const now = new Date().toISOString();
    const id = payload.id || `osl-sq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const existingIdx = db.writtenQuestionDossiers.findIndex((d: any) => d.id === id);

    const dossierRecord = {
      ...payload,
      id,
      authorId: payload.authorId || req.user?.id || req.user?.username,
      authorName: payload.authorName || req.user?.fullName || req.user?.username || "Fractielid",
      createdAt: existingIdx >= 0 ? db.writtenQuestionDossiers[existingIdx].createdAt : (payload.createdAt || now),
      updatedAt: now,
    };

    if (existingIdx >= 0) {
      db.writtenQuestionDossiers[existingIdx] = dossierRecord;
    } else {
      db.writtenQuestionDossiers.unshift(dossierRecord);
    }

    saveDb(db);
    return res.json({ success: true, dossier: dossierRecord });
  });

  app.delete("/api/council/written-questions/:id", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { id } = req.params;
    const db = getDb();
    if (!Array.isArray(db.writtenQuestionDossiers)) {
      db.writtenQuestionDossiers = [];
    }

    db.writtenQuestionDossiers = db.writtenQuestionDossiers.filter((d: any) => d.id !== id);
    saveDb(db);
    return res.json({ success: true, message: "Dossier verwijderd" });
  });

  app.post("/api/council/written-questions/upload-attachment", requireAuth, requireCouncilOrAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen bestand ontvangen" });
    }
    const publicUrl = `/uploads/documents/${req.file.filename}`;
    return res.json({
      success: true,
      attachment: {
        id: `att-${Date.now()}`,
        filename: req.file.originalname,
        fileUrl: publicUrl,
        fileSize: req.file.size,
        uploadedAt: new Date().toISOString(),
      },
    });
  });

  // -------------------------------------------------------------
  // LTA TOEZEGGINGEN (STEENWIJKERLAND & REGIO)
  // -------------------------------------------------------------
  app.get("/api/council/toezeggingen", optionalAuth, async (req: any, res: any) => {
    try {
      const municipality = resolveRequestMunicipality(req);
      const status = req.query.status as any;
      const portefeuillehouder = typeof req.query.portefeuillehouder === "string" ? req.query.portefeuillehouder : undefined;
      const year = typeof req.query.year === "string" ? req.query.year : undefined;
      const search = typeof req.query.search === "string" ? req.query.search : undefined;
      const page = req.query.page ? parseInt(String(req.query.page), 10) : 1;
      const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 25;
      const sort = req.query.sort as any;

      const result = queryToezeggingen({
        municipality,
        status,
        portefeuillehouder,
        year,
        search,
        page,
        limit,
        sort,
      });

      // If database has 0 items, kick off background sync without blocking the HTTP response
      if (result.totalCount === 0) {
        syncSteenwijkerlandToezeggingen({ fetchFullDetails: false }).catch((e) => console.warn("[AUTO-SYNC SWL ERR]:", e));
      }

      res.json(result);
    } catch (err: any) {
      console.error("[API TOEZEGGINGEN ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen toezeggingen: " + err.message });
    }
  });

  app.get("/api/council/toezeggingen/stats", optionalAuth, (_req: any, res: any) => {
    try {
      const stats = getToezeggingenStats("steenwijkerland");
      res.json(stats);
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen toezeggingen statistieken" });
    }
  });

  app.get("/api/council/toezeggingen/:rowId", optionalAuth, async (req: any, res: any) => {
    try {
      const item = await getSingleToezegging(req.params.rowId, "steenwijkerland");
      if (!item) {
        return res.status(404).json({ error: "Toezegging niet gevonden" });
      }
      res.json(item);
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen detail van toezegging" });
    }
  });

  app.post("/api/council/toezeggingen/sync", optionalAuth, async (_req: any, res: any) => {
    try {
      const syncResult = await syncSteenwijkerlandToezeggingen({ fetchFullDetails: true });
      const sourceName = "Steenwijkerland iBabs Portaal";

      res.json({
        success: true,
        message: `Toezeggingen succesvol gesynchroniseerd met ${sourceName} (${syncResult.totalFetched} toezeggingen).`,
        ...syncResult,
      });
    } catch (err: any) {
      console.error("[TOEZEGGINGEN SYNC ERROR]:", err);
      res.status(500).json({ error: "Fout bij synchroniseren toezeggingen: " + err.message });
    }
  });

  // -------------------------------------------------------------
  // COUNCIL RESEARCH & INVESTIGATIONS ("ONDERZOEKEN")
  // -------------------------------------------------------------
  app.get("/api/council/research", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const targetMunicipality = resolveRequestMunicipality(req);
    const rawItems = Array.isArray(db.councilResearchItems) ? db.councilResearchItems : [];
    const items = rawItems.filter((r: any) => {
      const muni = r.municipality || "steenwijkerland";
      return muni === targetMunicipality;
    });
    return res.json({ items, municipality: targetMunicipality });
  });

  app.post("/api/council/research", requireAuth, requireCouncilOrAdmin, uploadResearchFile.single("file"), (req: any, res: any) => {
    const db = getDb();
    if (!Array.isArray(db.councilResearchItems)) {
      db.councilResearchItems = [];
    }

    const { title, description, category, tags, date, authorName, fileUrl: customFileUrl } = req.body || {};

    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: "Titel is verplicht" });
    }

    let fileUrl = "";
    let fileName = "";
    let fileSize = 0;

    if (req.file) {
      fileUrl = `/uploads/research/${req.file.filename}`;
      fileName = req.file.originalname;
      fileSize = req.file.size;
    } else if (customFileUrl) {
      fileUrl = String(customFileUrl).trim();
      fileName = fileUrl.split("/").pop() || "Onderzoek.pdf";
    }

    let parsedTags: string[] = [];
    if (Array.isArray(tags)) {
      parsedTags = tags;
    } else if (typeof tags === "string" && tags.trim()) {
      parsedTags = tags.split(",").map((t: string) => t.trim()).filter(Boolean);
    }

    const newItem = {
      id: `res-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      title: String(title).trim(),
      description: description ? String(description).trim() : "",
      category: category ? String(category).trim() : "Overig",
      tags: parsedTags,
      date: date ? String(date).trim() : new Date().toISOString().split("T")[0],
      authorName: authorName ? String(authorName).trim() : "Gemeenteraad",
      createdByName: req.user?.fullName || req.user?.username || "Raadslid",
      createdByUsername: req.user?.username || "",
      fileUrl,
      fileName,
      fileSize,
      comments: [],
      createdAt: new Date().toISOString(),
    };

    db.councilResearchItems.unshift(newItem);
    saveDb(db);

    return res.json({ success: true, item: newItem });
  });

  app.put("/api/council/research/:id", requireAuth, requireCouncilOrAdmin, uploadResearchFile.single("file"), (req: any, res: any) => {
    const { id } = req.params;
    const db = getDb();
    if (!Array.isArray(db.councilResearchItems)) {
      db.councilResearchItems = [];
    }

    const index = db.councilResearchItems.findIndex((item: any) => item.id === id);
    if (index < 0) {
      return res.status(404).json({ error: "Onderzoek niet gevonden" });
    }

    const current = db.councilResearchItems[index];
    const { title, description, category, tags, date, authorName, fileUrl: customFileUrl } = req.body || {};

    if (title !== undefined && !String(title).trim()) {
      return res.status(400).json({ error: "Titel mag niet leeg zijn" });
    }

    let fileUrl = current.fileUrl || "";
    let fileName = current.fileName || "";
    let fileSize = current.fileSize || 0;

    if (req.file) {
      fileUrl = `/uploads/research/${req.file.filename}`;
      fileName = req.file.originalname;
      fileSize = req.file.size;
    } else if (customFileUrl) {
      fileUrl = String(customFileUrl).trim();
      fileName = fileUrl.split("/").pop() || "Onderzoek.pdf";
    }

    let parsedTags = current.tags || [];
    if (Array.isArray(tags)) {
      parsedTags = tags;
    } else if (typeof tags === "string" && tags.trim()) {
      parsedTags = tags.split(",").map((t: string) => t.trim()).filter(Boolean);
    }

    const updatedItem = {
      ...current,
      title: title !== undefined ? String(title).trim() : current.title,
      description: description !== undefined ? String(description).trim() : current.description,
      category: category !== undefined ? String(category).trim() : current.category,
      tags: parsedTags,
      date: date !== undefined ? String(date).trim() : current.date,
      authorName: authorName !== undefined ? String(authorName).trim() : current.authorName,
      fileUrl,
      fileName,
      fileSize,
      updatedAt: new Date().toISOString(),
    };

    db.councilResearchItems[index] = updatedItem;
    saveDb(db);

    return res.json({ success: true, item: updatedItem });
  });

  app.delete("/api/council/research/:id", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { id } = req.params;
    const db = getDb();
    if (!Array.isArray(db.councilResearchItems)) {
      db.councilResearchItems = [];
    }

    const itemToDelete = db.councilResearchItems.find((item: any) => item.id === id);
    if (itemToDelete?.fileUrl && typeof itemToDelete.fileUrl === "string" && itemToDelete.fileUrl.startsWith("/uploads/research/")) {
      try {
        const filePath = path.join(process.cwd(), "public", itemToDelete.fileUrl);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch (_e) {
        // Ignore file delete errors
      }
    }

    db.councilResearchItems = db.councilResearchItems.filter((item: any) => item.id !== id);
    saveDb(db);

    return res.json({ success: true, message: "Onderzoek verwijderd" });
  });

  app.post("/api/council/research/:id/comments", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { id } = req.params;
    const { note } = req.body || {};
    if (!note || !String(note).trim()) {
      return res.status(400).json({ error: "Opmerking mag niet leeg zijn" });
    }

    const db = getDb();
    if (!Array.isArray(db.councilResearchItems)) {
      db.councilResearchItems = [];
    }

    const index = db.councilResearchItems.findIndex((item: any) => item.id === id);
    if (index < 0) {
      return res.status(404).json({ error: "Onderzoek niet gevonden" });
    }

    const item = db.councilResearchItems[index];
    if (!Array.isArray(item.comments)) {
      item.comments = [];
    }

    const newComment = {
      id: `cm-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      authorUsername: req.user?.username || "raadslid",
      authorName: req.user?.fullName || req.user?.username || "Raadslid",
      note: String(note).trim(),
      createdAt: new Date().toISOString(),
    };

    item.comments.push(newComment);
    db.councilResearchItems[index] = item;
    saveDb(db);

    return res.json({ success: true, comment: newComment, item });
  });

  app.delete("/api/council/research/:id/comments/:commentId", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { id, commentId } = req.params;
    const db = getDb();
    if (!Array.isArray(db.councilResearchItems)) {
      db.councilResearchItems = [];
    }

    const index = db.councilResearchItems.findIndex((item: any) => item.id === id);
    if (index < 0) {
      return res.status(404).json({ error: "Onderzoek niet gevonden" });
    }

    const item = db.councilResearchItems[index];
    if (Array.isArray(item.comments)) {
      item.comments = item.comments.filter((c: any) => c.id !== commentId);
    }

    db.councilResearchItems[index] = item;
    saveDb(db);

    return res.json({ success: true, item });
  });


  // 7. Proxy document to avoid iframe/CORS issues and directly deliver pure PDF
  app.get("/api/council/document-proxy", optionalAuth, async (req: any, res: any) => {
    let rawDocUrl = req.query.url ? String(req.query.url).trim() : "";
    if (rawDocUrl === "undefined" || rawDocUrl === "null" || rawDocUrl === "[object Object]") {
      rawDocUrl = "";
    }

    const queryDocId = req.query.documentId ? String(req.query.documentId).trim() : null;
    const queryTitle = req.query.title ? String(req.query.title).trim() : null;
    const queryFilename = req.query.filename ? String(req.query.filename).trim() : null;

      // Resilient fallback: if url is missing, attempt lookup by documentId, title, or filename
      if (!rawDocUrl) {
        if (queryDocId || queryTitle || queryFilename) {
          const db = getDb();
          const allTopics = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];
          for (const t of allTopics) {
            const matched = (t.documents || []).find((d: any) =>
              (queryDocId && String(d.id) === queryDocId) ||
              (queryTitle && d.title?.toLowerCase().trim() === queryTitle.toLowerCase().trim()) ||
              (queryFilename && d.title?.toLowerCase().includes(queryFilename.toLowerCase().replace(/\.pdf$/i, "")))
            );
            if (matched && (matched.url || (matched as any).bestand_url || (matched as any).fileUrl)) {
              rawDocUrl = matched.url || (matched as any).bestand_url || (matched as any).fileUrl;
              break;
            }
          }
          // Check metadata catalog (master + tussentijds)
          if (!rawDocUrl && (queryFilename || queryTitle)) {
            const metaMatch = resolveCouncilDocumentUrlByName(queryFilename || queryTitle || "");
            if (metaMatch?.url) {
              rawDocUrl = metaMatch.url;
            }
          }
          // Also check db.documents
          if (!rawDocUrl) {
            const allDocs = Array.isArray(db.documents) ? db.documents : [];
            const matchedDoc = allDocs.find((d: any) =>
              (queryDocId && String(d.id) === queryDocId) ||
              (queryTitle && d.title?.toLowerCase().trim() === queryTitle.toLowerCase().trim()) ||
              (queryFilename && (d.fileName || d.title)?.toLowerCase().includes(queryFilename.toLowerCase().replace(/\.pdf$/i, "")))
            );
            if (matchedDoc && (matchedDoc.fileUrl || matchedDoc.url)) {
              rawDocUrl = matchedDoc.fileUrl || matchedDoc.url;
            }
          }
        }

        // If still no url found, but queryDocId exists: construct direct download endpoint
        if (!rawDocUrl && queryDocId && queryDocId !== "undefined" && queryDocId !== "null") {
          if (/^\d+$/.test(queryDocId)) {
            rawDocUrl = `https://api.notubiz.nl/document/${queryDocId}/1`;
          } else {
            rawDocUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl/Document/LoadAgendaItemDocument/${queryDocId}`;
          }
        }
      }

      if (!rawDocUrl || typeof rawDocUrl !== "string" || rawDocUrl === "undefined" || rawDocUrl === "null" || rawDocUrl.trim() === "") {
        return res.status(400).json({ error: "Geen geldige document URL opgegeven of gevonden voor dit raadstuk." });
      }

      try {
        let targetUrl = rawDocUrl.trim();
        const BASE_STEENWIJK = "https://steenwijkerland.bestuurlijkeinformatie.nl";

        // Prepend base URL for relative agenda/document links
        if (targetUrl.startsWith("/")) {
          if (!targetUrl.startsWith("/uploads/") && !targetUrl.startsWith("/public/")) {
            targetUrl = `${BASE_STEENWIJK}${targetUrl}`;
          }
        }

        // Record document view audit log
        const docTitle = req.query.title ? String(req.query.title) : undefined;
        const docFilename = req.query.filename ? String(req.query.filename) : (targetUrl.split("/").pop() || "Document");
        try {
          recordCouncilDocumentView({
            filename: docFilename,
            title: docTitle || docFilename,
            dossierName: req.query.dossier ? String(req.query.dossier) : "Raadsinformatie",
            documentId: req.query.documentId ? String(req.query.documentId) : null,
            userId: req.user?.id ? String(req.user.id) : null,
            userName: req.user?.fullName || req.user?.name || req.user?.username || "Anoniem",
            userEmail: req.user?.email || null,
            userRole: req.user?.role || "Gast / Bezoeker",
            isAnonymous: !req.user,
            source: "proxy_viewer",
            ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || req.ip || "Onbekend").split(",")[0].trim(),
            userAgent: req.headers["user-agent"] || "",
          });
        } catch (_e) {
          // Ignore audit logging error on proxy viewer
        }

        // Handle local uploaded files (e.g. /uploads/research/..., /uploads/documents/...) with strict containment
        if (
          targetUrl.startsWith("/uploads/") ||
          targetUrl.includes("/uploads/") ||
          targetUrl.startsWith("/public/uploads/")
        ) {
          const cleanPath = targetUrl.split("?")[0].split("#")[0];
          const normalized = cleanPath.replace(/^\/(public\/)?/, "");
          const localPath = path.join(process.cwd(), "public", normalized);
          const resolvedPath = path.resolve(localPath);
          const allowedPublicRoot = path.resolve(path.join(process.cwd(), "public"));

          // Strict containment check
          if (!resolvedPath.startsWith(allowedPublicRoot + path.sep)) {
            return res.status(403).json({ error: "Toegang geweigerd: Bestandspad valt buiten veilige public directory." });
          }

          // Prohibit sensitive system file patterns
          if (/\.(sqlite|db|json|env|key|ts|js|sh|config)$/i.test(resolvedPath)) {
            return res.status(403).json({ error: "Toegang geweigerd: Systeembestanden kunnen niet worden geopend via document-proxy." });
          }

          // Serve real non-fractiestukken local PDFs if present on disk
          if (!normalized.startsWith("uploads/fractiestukken/") && fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile() && fs.statSync(resolvedPath).size > 0) {
            const stats = fs.statSync(resolvedPath);
            const safeFilename = (docFilename || "document.pdf").replace(/["\r\n]/g, "");
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Length", stats.size);
            res.setHeader("Content-Disposition", `inline; filename="${safeFilename}"`);
            res.setHeader("X-Content-Type-Options", "nosniff");
            return fs.createReadStream(resolvedPath).pipe(res);
          }

          // If local file doesn't exist (or was a legacy fractiestukken link), resolve real remote council URL from metadata
          const metaFallback = resolveCouncilDocumentUrlByName(path.basename(cleanPath) || queryTitle || "");
          if (metaFallback?.url) {
            targetUrl = metaFallback.url;
          }
        }

        if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
          return res.status(404).json({ error: "Origineel PDF-document niet gevonden op schijf of in het raadsarchief." });
        }

        const isAllowedOfficialUrl = (candidateUrl: string): boolean => {
          try {
            const parsedCheck = new URL(candidateUrl);
            const host = parsedCheck.hostname.toLowerCase();
            const isPrivate =
              host === "localhost" ||
              host === "127.0.0.1" ||
              host === "0.0.0.0" ||
              host === "::1" ||
              host === "169.254.169.254" ||
              host.startsWith("10.") ||
              host.startsWith("192.168.") ||
              /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
              host.endsWith(".internal") ||
              host.endsWith(".local");
            if (isPrivate) return false;
            const allowedDomains = [
              "bestuurlijkeinformatie.nl",
              "raadsinformatie.nl",
              "notubiz.nl",
              "overijssel.nl",
              "overijsselsevechten.nl",
              "drents-overijsselse-delta.nl",
              "wdodelta.nl",
              "steenwijkerland.nl",
              "alphenaandenrijn.nl",
              "w3.org",
            ];
            return allowedDomains.some((d) => host === d || host.endsWith(`.${d}`));
          } catch {
            return false;
          }
        };

        if (!isAllowedOfficialUrl(targetUrl)) {
          console.warn(`[SSRF BLOCK] Niet-geautoriseerd extern domein aangevraagd: ${targetUrl}`);
          return res.status(403).json({
            error: "Toegang geweigerd: Domein behoort niet tot de goedgekeurde raadsinformatie- en overheidsportalen.",
          });
        }

        // Automatically transform iBabs Agenda/Document URLs with documentId & agendaItemId to direct LoadAgendaItemDocument PDF endpoint
        try {
          const parsed = new URL(targetUrl);
          const docId = parsed.searchParams.get("documentId");
          const agendaItemId = parsed.searchParams.get("agendaItemId");
          if (docId && agendaItemId && (parsed.pathname.includes("/Agenda/Document") || parsed.pathname.includes("/Document"))) {
            targetUrl = `${BASE_STEENWIJK}/Document/LoadAgendaItemDocument/${docId}?agendaItemId=${agendaItemId}`;
          }
        } catch (_e) {
          // Fallback to targetUrl as-is
        }

        const response = await fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) OnafhankelijkSteenwijkerland/1.0",
            "Accept": "application/pdf,text/html,application/xhtml+xml,*/*",
          },
        });

        if (!response.ok) {
          return res.status(response.status).send(`Fout bij ophalen document: ${response.statusText}`);
        }

        let contentType = response.headers.get("content-type") || "";
        let bufferToSend: Buffer;

        // If initial response returned HTML wrapper instead of direct PDF, extract the embedded document endpoint
        if (contentType.includes("text/html")) {
          const htmlText = await response.text();
          const cheerio = await import("cheerio");
          const $ = cheerio.load(htmlText);

          const directDocUrl =
            $("[data-document-url]").first().attr("data-document-url") ||
            $("a[href*='/Document/LoadAgendaItemDocument/']").first().attr("href");

          if (directDocUrl) {
            const resolvedPdfUrl = directDocUrl.startsWith("http")
              ? directDocUrl
              : `${BASE_STEENWIJK}${directDocUrl.startsWith("/") ? "" : "/"}${directDocUrl}`;

            if (!isAllowedOfficialUrl(resolvedPdfUrl)) {
              return res.status(403).json({ error: "Toegang geweigerd: Afgeleide document-URL valt buiten de goedgekeurde domeinen." });
            }

            const pdfResponse = await fetch(resolvedPdfUrl, {
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) OnafhankelijkSteenwijkerland/1.0",
                "Accept": "application/pdf,*/*",
              },
            });
            if (pdfResponse.ok) {
              contentType = pdfResponse.headers.get("content-type") || "application/pdf";
              const ab = await pdfResponse.arrayBuffer();
              bufferToSend = Buffer.from(ab);
            } else {
              return res.status(pdfResponse.status).send(`Fout bij ophalen document: ${pdfResponse.statusText}`);
            }
          } else {
            return res.status(404).send("Geen ingebed PDF-document gevonden op deze pagina");
          }
        } else {
          const ab = await response.arrayBuffer();
          bufferToSend = Buffer.from(ab);
        }

        const isPdfMagic = bufferToSend.length >= 5 && bufferToSend.subarray(0, 5).toString("ascii") === "%PDF-";
        if (!isPdfMagic && contentType.includes("text/html")) {
          return res.status(502).send("De bronserver retourneerde geen geldig PDF-bestand.");
        }

        const finalContentType = isPdfMagic || contentType.includes("pdf") ? "application/pdf" : (contentType || "application/pdf");
        const safeFilename = (docFilename || "raadstuk.pdf").replace(/["\r\n]/g, "");
        res.setHeader("Content-Type", finalContentType);
        res.setHeader("Content-Disposition", `inline; filename="${safeFilename}"`);
        res.setHeader("X-Content-Type-Options", "nosniff");

        return res.send(bufferToSend);
    } catch (err: any) {
      console.error("[DOCUMENT PROXY FOUT]:", err.message);
      return res.status(500).json({ error: "Kon document niet downloaden: " + err.message });
    }
  });

  // ==========================================
  // DOSSIERSYSTEEM RAADSPANEEL API ROUTES
  // ==========================================

  const dossierStatsCache = new Map<string, { timestamp: number; categories: string[]; stats: any }>();

  // 1. Get all dossiers (with search, category filter, pagination and statistics)
  app.get("/api/council/dossiers", optionalAuth, (req: any, res: any) => {
    try {
      const db = getDb();
      const targetMunicipality = resolveRequestMunicipality(req);
      const scopedCustomDossiers = (db.customDossiers || []).filter((d: any) => {
        const dMuni = d.municipality || "steenwijkerland";
        return dMuni === "steenwijkerland";
      });
      const allDossiers: any[] = getAllDossiers(scopedCustomDossiers, db.deletedDossierSlugs || [], db.customSubdossiers || {});

      const search = (req.query.search || "").toString().toLowerCase().trim();
      const category = (req.query.category || "").toString().trim();
      const wijkSlug = (req.query.wijkSlug || "").toString().toLowerCase().trim();
      const hasFilesOnly = req.query.hasFiles === "true";
      const page = Math.max(1, parseInt(req.query.page || "1", 10));
      const limit = Math.max(1, parseInt(req.query.limit || "12", 10));

      // Use cached dossier statistics to avoid expensive disk/metadata recalculations on every page/search request
      const statsCacheKey = `steenwijkerland_${allDossiers.length}_${getMetadataVersion()}`;
      let cachedStatsEntry = dossierStatsCache.get(statsCacheKey);
      const now = Date.now();

      if (!cachedStatsEntry || (now - cachedStatsEntry.timestamp > 30000)) {
        const diskStats = countPhysicalFilesOnDisk();
        const sourceBreakdown = getScraperSourceBreakdown();
        const masterMetadataList = getRawMetadata();
        const aiProcessedCount = masterMetadataList.filter(m => {
          if (!m) return false;
          return (
            m.ai_geclassificeerd === true || 
            (typeof m.ai_model === "string" && m.ai_model.toLowerCase().includes("gemini"))
          );
        }).length;
        const unclassifiedFailCount = masterMetadataList.filter(m => m.dossier === "ONGECLASSIFICEERD_FALEN" || m.subdossier === "Audit & Retry Vereist (DLQ)").length;

        const categoriesSet = new Set<string>();
        const uniqueDocsSet = new Set<string>();
        const uniqueUploadedSet = new Set<string>();
        let totalSubdossiers = 0;
        let totalDocumentLinks = 0;

        allDossiers.forEach((d) => {
          if (d.category) categoriesSet.add(d.category);
          totalDocumentLinks += d.documentCount;
          totalSubdossiers += (d.subdossiers ? d.subdossiers.length : 0);
          (d.documents || []).forEach((doc: any) => {
            const key = (doc.bestandsnaam || doc.titel || doc.id).toLowerCase().trim();
            uniqueDocsSet.add(key);
            if (doc.fileExists) {
              uniqueUploadedSet.add(key);
            }
          });
        });

        cachedStatsEntry = {
          timestamp: now,
          categories: Array.from(categoriesSet).sort(),
          stats: {
            totalDossiers: allDossiers.length,
            totalSubdossiers,
            totalDocuments: uniqueDocsSet.size,
            totalUploadedFiles: uniqueUploadedSet.size,
            physicalFilesOnDisk: diskStats.totalFiles,
            missingFilesCount: Math.max(0, uniqueDocsSet.size - uniqueUploadedSet.size),
            classifiedSuccessCount: aiProcessedCount,
            unclassifiedFailCount,
            totalDocumentLinks,
            sourceBreakdown,
          },
        };
        dossierStatsCache.set(statsCacheKey, cachedStatsEntry);
      }

      // Filter & Wijk tailor
      const filtered = allDossiers
        .map((d) => {
          if (wijkSlug) {
            const canonicalSlug = LEGACY_SLUG_MAP[wijkSlug] || wijkSlug;
            const wijkClean = canonicalSlug.replace(/-/g, " ").toLowerCase();
            const wijkEntry = WIJKEN_KERNEN_LIST.find(
              (w) => w.slug.toLowerCase() === canonicalSlug || w.slug.toLowerCase() === wijkSlug
            );
            const canonicalNameLower = wijkEntry ? wijkEntry.naam.toLowerCase() : wijkClean;
            const matchTerms = Array.from(
              new Set([
                wijkClean,
                canonicalNameLower,
                ...(wijkEntry ? wijkEntry.aliases : []),
              ])
            )
              .map((t) => t.toLowerCase().trim())
              .filter((t) => t.length >= 3 && t !== "nederland");
            const termRegexes = matchTerms.map(
              (t) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")
            );

            const matchingDocs = (d.documents || []).filter((doc) => {
              const docWijk = (doc.wijk_of_kern || "").toLowerCase();
              const docTitle = (doc.titel || "").toLowerCase();
              const docEnt = (doc.entiteiten || []).join(" ").toLowerCase();
              if (
                (d.wijkSlug && (d.wijkSlug.toLowerCase() === wijkSlug || d.wijkSlug.toLowerCase() === canonicalSlug)) ||
                (d.wijkNaam && d.wijkNaam.toLowerCase() === canonicalNameLower)
              ) {
                return true;
              }
              if (
                doc.wijken &&
                doc.wijken.some((w: string) => {
                  const wl = w.toLowerCase().trim();
                  return wl === canonicalNameLower || wl.includes(wijkClean) || wijkClean.includes(wl) || termRegexes.some((rx) => rx.test(wl));
                })
              ) {
                return true;
              }
              const combinedDocMeta = `${docWijk} ${docTitle} ${docEnt}`;
              return termRegexes.some((rx) => rx.test(combinedDocMeta));
            });

            if (matchingDocs.length === 0) {
              return null;
            }

            // Recalculate subdossiers specific to this wijk with canonical normalization
            const subMap = new Map<string, typeof matchingDocs>();
            const customSubsForDossier = (db.customSubdossiers || {})[d.title] || [];
            matchingDocs.forEach((doc) => {
              const st = normalizeSubdossier(
                d.title as any,
                doc.subdossier,
                doc.titel,
                (doc.entiteiten || []).join(", "),
                undefined,
                customSubsForDossier
              );
              if (!subMap.has(st)) subMap.set(st, []);
              subMap.get(st)!.push(doc);
            });

            const wijkSubdossiers = Array.from(subMap.entries()).map(([subTitle, subDocs]) => {
              const subDates = subDocs.map((sd) => sd.datum).filter(Boolean) as string[];
              subDates.sort();
              return {
                id: slugify(subTitle),
                title: subTitle,
                slug: slugify(subTitle),
                hoofddossier: d.title,
                documentCount: subDocs.length,
                uploadedCount: subDocs.filter((sd) => sd.fileExists).length,
                dateRange: {
                  start: subDates.length > 0 ? subDates[0] : null,
                  end: subDates.length > 0 ? subDates[subDates.length - 1] : null,
                },
                wijken: [wijkSlug],
                tags: Array.from(new Set(subDocs.flatMap((sd) => sd.entiteiten).slice(0, 5))),
                description: `${subDocs.length} raadsstukken binnen ${subTitle} voor dit gebied.`,
                thumbnail: getSubdossierThumbnail(subTitle, d.title),
              };
            });
            wijkSubdossiers.sort((a, b) => b.documentCount - a.documentCount);

            return {
              ...d,
              documentCount: matchingDocs.length,
              uploadedCount: matchingDocs.filter((sd) => sd.fileExists).length,
              documents: matchingDocs,
              subdossiers: wijkSubdossiers,
              subdossierCount: wijkSubdossiers.length,
              wijkSpecific: true,
            };
          }
          return d;
        })
        .filter((d): d is typeof allDossiers[0] => Boolean(d))
        .filter((d) => {
          if (category && d.category.toLowerCase() !== category.toLowerCase() && d.title.toLowerCase() !== category.toLowerCase()) {
            return false;
          }
          if (hasFilesOnly && d.uploadedCount === 0) {
            return false;
          }
          if (search) {
            const matchTitle = d.title.toLowerCase().includes(search);
            const matchDesc = d.description.toLowerCase().includes(search);
            const matchCat = d.title.toLowerCase().includes(search) || d.category.toLowerCase().includes(search);
            const matchWijk = (d.wijkNaam || "").toLowerCase().includes(search);
            const matchTag = d.tags.some((t) => t.toLowerCase().includes(search));
            const matchDoc = d.documents.some((doc) =>
              doc.titel.toLowerCase().includes(search) || doc.bestandsnaam.toLowerCase().includes(search)
            );
            if (!matchTitle && !matchDesc && !matchCat && !matchTag && !matchDoc && !matchWijk) {
              return false;
            }
          }
          return true;
        });

      // Sort dossiers based on requested sortBy parameter
      const sortBy = (req.query.sortBy || "az").toString();
      filtered.sort((a, b) => {
        if (sortBy === "za") {
          return b.title.localeCompare(a.title, "nl");
        } else if (sortBy === "date_desc") {
          const dateA = a.lastModified ? new Date(a.lastModified).getTime() : 0;
          const dateB = b.lastModified ? new Date(b.lastModified).getTime() : 0;
          return dateB - dateA;
        } else if (sortBy === "date_asc") {
          const dateA = a.lastModified ? new Date(a.lastModified).getTime() : 0;
          const dateB = b.lastModified ? new Date(b.lastModified).getTime() : 0;
          return dateA - dateB;
        } else {
          // Default A - Z
          return a.title.localeCompare(b.title, "nl");
        }
      });

      const total = filtered.length;
      const totalPages = Math.ceil(total / limit) || 1;
      const startIndex = (page - 1) * limit;
      const paginatedDossiers = filtered.slice(startIndex, startIndex + limit);

      if (search && search.length >= 1) {
        try {
          recordCouncilSearchLog({
            query: search,
            userId: req.user?.id ? String(req.user.id) : null,
            userName: req.user?.fullName || req.user?.name || req.user?.username || "Anoniem",
            userEmail: req.user?.email || null,
            userRole: req.user?.role || "Gast / Bezoeker",
            isAnonymous: !req.user,
            totalHits: total,
            documentsCount: 0,
            dossiersCount: total,
            tookMs: 1,
            filters: { category, wijkSlug, hasFilesOnly, sortBy },
            ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || req.ip || "Onbekend").split(",")[0].trim(),
            userAgent: req.headers["user-agent"] || "",
          });
        } catch (_err) {
          // Ignore audit logging error on search
        }
      }

      const includeDocs = req.query.includeDocuments === "true" || Boolean(wijkSlug);
      const outputDossiers = includeDocs
        ? paginatedDossiers
        : paginatedDossiers.map((d: any) => ({
            id: d.id,
            title: d.title,
            slug: d.slug,
            category: d.category,
            description: d.description,
            thumbnail: d.thumbnail,
            documentCount: d.documentCount,
            subdossierCount: d.subdossierCount || (d.subdossiers ? d.subdossiers.length : 0),
            uploadedCount: d.uploadedCount,
            dateRange: d.dateRange,
            tags: d.tags,
            isCustom: d.isCustom,
            wijkNaam: d.wijkNaam,
            wijkSlug: d.wijkSlug,
            lastModified: d.lastModified,
            subdossiers: (d.subdossiers || []).map((s: any) => ({
              id: s.id,
              title: s.title,
              slug: s.slug,
              documentCount: s.documentCount,
              uploadedCount: s.uploadedCount,
              thumbnail: s.thumbnail,
            })),
            documents: [], // Strip heavy document arrays on overview cards to keep payload under 20KB
          }));

      res.json({
        dossiers: outputDossiers,
        total,
        page,
        totalPages,
        limit,
        categories: cachedStatsEntry.categories,
        stats: cachedStatsEntry.stats,
      });
    } catch (err: any) {
      console.error("[COUNCIL DOSSIERS ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen dossiers: " + err.message });
    }
  });

  // Catalog of all unique documents across all dossiers for linking
  app.get("/api/council/catalog/all-documents", optionalAuth, (_req: any, res: any) => {
    try {
      const db = getDb();
      const docs = getAllCatalogDocuments(db);
      res.json({ documents: docs, total: docs.length });
    } catch (err: any) {
      console.error("[COUNCIL CATALOG ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen catalogus: " + err.message });
    }
  });

  // Audit and export missing council documents (linked in metadata/dossiers but missing physically)
  const handleMissingDocumentsRoute = (req: any, res: any) => {
    try {
      const db = getDb();
      const report = getMissingCouncilDocuments(db);
      const format = (req.query.format || "json").toString().toLowerCase().trim();
      const mode = (req.query.mode === "unique" ? "unique" : "detailed") as "detailed" | "unique";

      if (format === "csv") {
        const csvContent = generateMissingDocumentsCsv(report, mode);
        const timestamp = new Date().toISOString().slice(0, 10);
        const filename =
          mode === "unique"
            ? `ontbrekende_raadsstukken_uniek_${timestamp}.csv`
            : `ontbrekende_raadsstukken_koppelingen_${timestamp}.csv`;

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        return res.send(csvContent);
      }

      // JSON output
      res.json({
        success: true,
        stats: {
          totalDossiers: report.totalDossiers,
          totalDocuments: report.totalDocuments,
          totalUploadedFiles: report.totalUploadedFiles,
          totalMissingLinks: report.totalMissingLinks,
          uniqueMissingFilesCount: report.uniqueMissingFilesCount,
        },
        missingDocuments: report.missingDocuments,
        uniqueMissingFiles: report.uniqueMissingFiles,
      });
    } catch (err: any) {
      console.error("[COUNCIL MISSING DOCUMENTS ERROR]:", err);
      res.status(500).json({ error: "Fout bij controleren ontbrekende documenten: " + err.message });
    }
  };

  app.get("/api/council/dossiers/missing-files", optionalAuth, handleMissingDocumentsRoute);
  app.get("/api/council/missing-documents", optionalAuth, handleMissingDocumentsRoute);

  // Trigger automated scraper download for missing files
  app.post("/api/council/dossiers/repair-missing-files", optionalAuth, async (req: any, res: any) => {
    try {
      const { files } = req.body || {};
      const result = await startMissingFilesRepair(Array.isArray(files) ? files : undefined);
      res.json(result);
    } catch (err: any) {
      console.error("[REPAIR MISSING FILES START ERROR]:", err);
      res.status(500).json({ error: "Fout bij starten herstelproces: " + err.message });
    }
  });

  // Get current status of scraper missing files repair
  app.get("/api/council/dossiers/repair-missing-files/status", optionalAuth, (_req: any, res: any) => {
    try {
      const status = getMissingFilesRepairStatus();
      res.json(status);
    } catch (err: any) {
      console.error("[REPAIR MISSING FILES STATUS ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen herstelstatus: " + err.message });
    }
  });

  // Cancel running missing files repair
  app.post("/api/council/dossiers/repair-missing-files/cancel", optionalAuth, (_req: any, res: any) => {
    try {
      const cancelled = cancelMissingFilesRepair();
      res.json({ success: cancelled, message: cancelled ? "Proces geannuleerd" : "Geen actief proces" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij annuleren: " + err.message });
    }
  });

  // Repair single missing document on demand
  app.post("/api/council/dossiers/repair-single-file", optionalAuth, async (req: any, res: any) => {
    try {
      const { filename } = req.body || {};
      if (!filename) {
        return res.status(400).json({ error: "Bestandsnaam is verplicht" });
      }
      const result = await repairSingleMissingFile(filename);
      res.json(result);
    } catch (err: any) {
      console.error("[REPAIR SINGLE FILE ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen document: " + err.message });
    }
  });

  // 2. Get single dossier detail with documents and its network graph
  app.get("/api/council/dossiers/:slug", optionalAuth, (req: any, res: any) => {
    try {
      const rawSlug = decodeURIComponent(req.params.slug || "").trim();
      const db = getDb();
      const allDossiers = getAllDossiers(
        (db.customDossiers || []).filter((d: any) => (d.municipality || "steenwijkerland") === "steenwijkerland"),
        db.deletedDossierSlugs || [],
        db.customSubdossiers || {}
      );
      
      const searchSlug = rawSlug.toLowerCase();
      const normalizeClean = (str: string) => (str || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const cleanSearch = normalizeClean(rawSlug);

      let dossier = allDossiers.find(
        (d) =>
          d.slug?.toLowerCase() === searchSlug ||
          d.id?.toLowerCase() === searchSlug ||
          slugify(d.slug || "") === slugify(rawSlug) ||
          slugify(d.title || "") === slugify(rawSlug) ||
          (d.id && slugify(d.id) === slugify(rawSlug)) ||
          normalizeClean(d.slug || "") === cleanSearch ||
          normalizeClean(d.title || "") === cleanSearch ||
          (d.id && normalizeClean(d.id) === cleanSearch) ||
          (cleanSearch.includes("financ") && (d.slug?.includes("financ") || d.title?.toLowerCase().includes("financ"))) ||
          (cleanSearch.includes("wonen") && (d.slug?.includes("wonen") || d.title?.toLowerCase().includes("wonen"))) ||
          (cleanSearch.includes("natuur") && (d.slug?.includes("natuur") || d.title?.toLowerCase().includes("natuur"))) ||
          (cleanSearch.includes("zorg") && (d.slug?.includes("zorg") || d.title?.toLowerCase().includes("zorg"))) ||
          (cleanSearch.includes("jeugd") && (d.slug?.includes("jeugd") || d.title?.toLowerCase().includes("jeugd"))) ||
          (cleanSearch.includes("verkeer") && (d.slug?.includes("verkeer") || d.title?.toLowerCase().includes("verkeer"))) ||
          (cleanSearch.includes("cultuur") && (d.slug?.includes("cultuur") || d.title?.toLowerCase().includes("cultuur"))) ||
          (cleanSearch.includes("veilig") && (d.slug?.includes("veilig") || d.title?.toLowerCase().includes("veilig"))) ||
          (cleanSearch.includes("samenleving") && (d.slug?.includes("samenleving") || d.title?.toLowerCase().includes("samenleving"))) ||
          (cleanSearch.includes("economie") && (d.slug?.includes("economie") || d.title?.toLowerCase().includes("economie")))
      );

      // Fallback: If not found in standard/custom catalog, check if an agenda topic has this compiled support dossier
      if (!dossier) {
        const topics = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];
        const matchingTopic = topics.find((t: any) => {
          if (!t) return false;
          const topicMuni = getTopicMunicipality(t);
          if (topicMuni !== targetMunicipality) return false;
          const topicSlug = slugify(t.title || "");
          const expectedDossierSlug = `ondersteuningsdossier-${topicSlug}`;
          return (
            (t.linkedDossierSlug && t.linkedDossierSlug.toLowerCase() === searchSlug) ||
            (t.linkedDossierId && t.linkedDossierId.toLowerCase() === searchSlug) ||
            expectedDossierSlug === searchSlug ||
            slugify(t.linkedDossierSlug || "") === slugify(rawSlug) ||
            topicSlug === searchSlug ||
            t.id === rawSlug
          );
        });

        if (matchingTopic && (matchingTopic.compiledDossier || matchingTopic.linkedDossierSlug)) {
          const compiled = matchingTopic.compiledDossier;
          const topicSlug = slugify(matchingTopic.title || "");
          const recoveredSlug = matchingTopic.linkedDossierSlug || `ondersteuningsdossier-${topicSlug}`;

          const recoveredDossier: any = {
            id: compiled?.id || matchingTopic.linkedDossierId || `custom-${matchingTopic.id}`,
            title: `Ondersteuningsdossier: ${matchingTopic.title}`,
            slug: recoveredSlug,
            description: compiled?.managementsamenvatting
              ? compiled.managementsamenvatting.slice(0, 400)
              : `Officieel fractie-ondersteuningsdossier voor het agendapunt '${matchingTopic.title}' (${matchingTopic.meetingTitle} van ${matchingTopic.meetingDateDisplay || matchingTopic.meetingDate}).`,
            category: "Gemeenteraad & Beleid",
            thumbnail: "https://images.unsplash.com/photo-1450133064473-71024230f91b?w=800&auto=format&fit=crop&q=80",
            tags: ["Agenda", "Ondersteuningsdossier", matchingTopic.category],
            documentCount: (matchingTopic.documents || []).length + ((compiled?.bewijslast || []) as any[]).length,
            uploadedCount: (matchingTopic.documents || []).length,
            dateRange: { start: matchingTopic.meetingDate, end: matchingTopic.meetingDate },
            documents: [
              ...(matchingTopic.documents || []).map((d: any, idx: number) => ({
                id: d.id || `doc_${idx}`,
                bestandsnaam: d.filename || `${slugify(d.title || "document")}.pdf`,
                titel: d.title,
                dossier: `Ondersteuningsdossier: ${matchingTopic.title}`,
                datum: matchingTopic.meetingDate,
                entiteiten: ["Gemeenteraad Steenwijkerland", "Onafhankelijk Steenwijkerland (OSL)", "Lijst van Andel"],
                relaties: `Raadsstuk bij vergadering ${matchingTopic.meetingTitle}`,
                fileUrl: d.url,
                fileExists: true,
                fileSize: "Document",
              })),
              ...(((compiled?.bewijslast || []) as any[])).map((ev: any, idx: number) => ({
                id: `ev_doc_${idx}`,
                bestandsnaam: ev.sourceDocName,
                titel: `Bewijsstuk: ${ev.finding.slice(0, 60)}...`,
                dossier: `Ondersteuningsdossier: ${matchingTopic.title}`,
                datum: matchingTopic.meetingDate,
                entiteiten: ["Raadsarchief Steenwijkerland"],
                relaties: `Geciteerd op pagina ${ev.page}`,
                fileUrl: ev.sourceDocUrl || `/uploads/fractiestukken/${ev.sourceDocName}`,
                fileExists: true,
                fileSize: "PDF Bewijslast",
              })),
            ],
            isCustom: true,
            createdAt: compiled?.compiledAt || matchingTopic.scrapedAt || new Date().toISOString(),
            updatedAt: compiled?.compiledAt || new Date().toISOString(),
          };

          // Save into customDossiers so it permanently persists in the catalogue as well
          if (!db.customDossiers) db.customDossiers = [];
          const cIdx = db.customDossiers.findIndex((cd: any) => cd.slug === recoveredDossier.slug || cd.id === recoveredDossier.id);
          if (cIdx >= 0) {
            db.customDossiers[cIdx] = recoveredDossier;
          } else {
            db.customDossiers.unshift(recoveredDossier);
          }
          saveDb(db);

          dossier = recoveredDossier;
        }
      }

      if (!dossier) {
        for (const parent of allDossiers) {
          const matchedSub = (parent.subdossiers || []).find(
            (s) =>
              s.slug.toLowerCase() === searchSlug ||
              s.id.toLowerCase() === searchSlug ||
              slugify(s.title) === slugify(rawSlug)
          );
          if (matchedSub) {
            dossier = {
              ...parent,
              initialSubdossier: matchedSub.slug,
            };
            break;
          }
        }
      }

      if (!dossier) {
        return res.status(404).json({ error: `Dossier met kenmerk '${rawSlug}' niet gevonden` });
      }

      const subdossierFilter = (req.query.subdossier || "").toString().trim() || undefined;
      const graph = getDossierGraph(dossier.slug || dossier.id, db, subdossierFilter);

      res.json({
        dossier,
        graph,
      });
    } catch (err: any) {
      console.error("[COUNCIL DOSSIER DETAIL ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen dossier: " + err.message });
    }
  });

  // 3. Create a custom dossier
  app.post("/api/council/dossiers", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const { title, description, category, thumbnail, tags, wijkSlug, wijkNaam } = req.body;
      if (!title || !title.trim()) {
        return res.status(400).json({ error: "Titel is verplicht voor het aanmaken van een dossier" });
      }

      const db = getDb();
      const targetMunicipality = resolveRequestMunicipality(req);
      const created = createCustomDossier(
        {
          title,
          description,
          category,
          thumbnail,
          tags: Array.isArray(tags) ? tags : typeof tags === "string" ? tags.split(",").map((t: string) => t.trim()) : [],
          wijkSlug: wijkSlug || "",
          wijkNaam: wijkNaam || "",
          municipality: targetMunicipality,
        },
        db,
        saveDb
      );

      res.status(201).json({ success: true, dossier: created });
    } catch (err: any) {
      console.error("[COUNCIL DOSSIER CREATE ERROR]:", err);
      res.status(500).json({ error: "Fout bij aanmaken dossier: " + err.message });
    }
  });

  // 4. Update an existing dossier
  app.put("/api/council/dossiers/:slug", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const slug = req.params.slug;
      const db = getDb();
      const updated = updateDossier(slug, req.body, db, saveDb);

      if (!updated) {
        return res.status(404).json({ error: `Dossier '${slug}' niet gevonden` });
      }

      res.json({ success: true, dossier: updated });
    } catch (err: any) {
      console.error("[COUNCIL DOSSIER UPDATE ERROR]:", err);
      res.status(500).json({ error: "Fout bij bijwerken dossier: " + err.message });
    }
  });

  // 5. Delete a dossier
  app.delete("/api/council/dossiers/:slug", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const slug = req.params.slug;
      const db = getDb();
      const success = deleteDossier(slug, db, saveDb);

      if (!success) {
        return res.status(404).json({ error: `Dossier '${slug}' niet gevonden` });
      }

      res.json({ success: true, message: `Dossier '${slug}' is succesvol verwijderd` });
    } catch (err: any) {
      console.error("[COUNCIL DOSSIER DELETE ERROR]:", err);
      res.status(500).json({ error: "Fout bij verwijderen dossier: " + err.message });
    }
  });

  // 5A. Update subdossier metadata (custom thumbnail, description, tags)
  app.put("/api/council/dossiers/:slug/subdossiers/:subSlug", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const { slug, subSlug } = req.params;
      const { title, description, thumbnail, tags } = req.body;
      const db = getDb();
      if (!db.customSubdossiers) db.customSubdossiers = {};

      const key = `${slug}:${subSlug}`;
      db.customSubdossiers[key] = {
        ...(db.customSubdossiers[key] || {}),
        ...(title ? { title: title.trim() } : {}),
        ...(description !== undefined ? { description: description.trim() } : {}),
        ...(thumbnail ? { thumbnail: thumbnail.trim() } : {}),
        ...(Array.isArray(tags) ? { tags } : {}),
        updatedAt: new Date().toISOString(),
      };
      saveDb(db);

      res.json({
        success: true,
        message: "Subdossier bijgewerkt",
        subdossier: db.customSubdossiers[key],
      });
    } catch (err: any) {
      console.error("[SUBDOSSIER UPDATE ERROR]:", err);
      res.status(500).json({ error: "Fout bij bijwerken subdossier: " + err.message });
    }
  });

  // 5B. Create a new Subdossier within a Hoofddossier and optionally distribute initial documents
  app.post("/api/council/dossiers/:slug/subdossiers", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const { slug } = req.params;
      const { title, description, thumbnail, tags, documentIds } = req.body;
      const db = getDb();

      if (!title || !title.trim()) {
        return res.status(400).json({ error: "Subdossier titel is verplicht" });
      }

      const result = createSubdossier(
        slug,
        {
          title: title.trim(),
          description: description ? description.trim() : undefined,
          thumbnail: thumbnail ? thumbnail.trim() : undefined,
          tags: Array.isArray(tags) ? tags : [],
          documentIds: Array.isArray(documentIds) ? documentIds : [],
        },
        db,
        saveDb
      );

      if (!result) {
        return res.status(404).json({ error: `Hoofddossier '${slug}' niet gevonden` });
      }

      res.status(201).json({
        success: true,
        message: `Subdossier '${title}' succesvol aangemaakt`,
        subdossier: result.subdossier,
        dossier: result.dossier,
      });
    } catch (err: any) {
      console.error("[CREATE SUBDOSSIER ERROR]:", err);
      res.status(500).json({ error: "Fout bij aanmaken subdossier: " + err.message });
    }
  });

  // 5C. Distribute / move documents to a target Subdossier within a Hoofddossier
  app.post("/api/council/dossiers/:slug/distribute-documents", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const { slug } = req.params;
      const { targetSubdossier, documentIds } = req.body;
      const db = getDb();

      if (!targetSubdossier || !targetSubdossier.trim()) {
        return res.status(400).json({ error: "Doel-subdossier is verplicht" });
      }

      if (!Array.isArray(documentIds) || documentIds.length === 0) {
        return res.status(400).json({ error: "Geen documenten geselecteerd om te verdelen" });
      }

      const result = distributeDocumentsToSubdossier(
        slug,
        targetSubdossier.trim(),
        documentIds,
        db,
        saveDb
      );

      if (!result) {
        return res.status(404).json({ error: `Hoofddossier '${slug}' niet gevonden` });
      }

      res.json({
        success: true,
        message: `${result.distributedCount} document(en) succesvol verdeeld naar subdossier '${result.targetSubdossier}'`,
        distributedCount: result.distributedCount,
        targetSubdossier: result.targetSubdossier,
        dossier: result.dossier,
      });
    } catch (err: any) {
      console.error("[DISTRIBUTE DOCUMENTS ERROR]:", err);
      res.status(500).json({ error: "Fout bij verdelen van documenten: " + err.message });
    }
  });

  // 5D. Delete a Subdossier and safely reassign all its documents to the primary canonical subdossier
  app.delete("/api/council/dossiers/:slug/subdossiers/:subSlug", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const { slug, subSlug } = req.params;
      const db = getDb();

      const result = deleteSubdossier(slug, subSlug, db, saveDb);
      if (!result) {
        return res.status(404).json({ error: `Hoofddossier '${slug}' of subdossier niet gevonden` });
      }

      res.json({
        success: true,
        message: `Subdossier verwijderd. ${result.reassignedCount} document(en) veilig herverdeeld naar het primaire subdossier.`,
        reassignedCount: result.reassignedCount,
        dossier: result.dossier,
      });
    } catch (err: any) {
      console.error("[DELETE SUBDOSSIER ERROR]:", err);
      res.status(500).json({ error: "Fout bij verwijderen subdossier: " + err.message });
    }
  });

  // 5B. Bulk classify documents into dossiers according to PDFs' taxonomy principles (Background processing)
  app.post("/api/council/classify-bulk-documents", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    try {
      const { force, limit } = req.body || {};
      
      const currentStatus = getBulkClassificationStatus();
      if (currentStatus.isRunning) {
        return res.status(400).json({ error: "Er is al een bulk-classificatieproces actief." });
      }

      const parsedLimit = typeof limit === "number" && limit > 0 ? limit : (limit ? parseInt(limit, 10) : undefined);
      startBulkClassificationInBackground({ force: !!force, limit: parsedLimit && parsedLimit > 0 ? parsedLimit : undefined });
      
      res.json({
        success: true,
        message: parsedLimit ? `Bulk-classificatie gestart voor maximaal ${parsedLimit} documenten in de achtergrond` : "Bulk-classificatie gestart in de achtergrond"
      });
    } catch (err: any) {
      console.error("[COUNCIL BULK CLASSIFY ERROR]:", err);
      res.status(500).json({ error: "Fout tijdens starten bulk-classificatie: " + err.message });
    }
  });

  app.get("/api/council/classify-bulk-status", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    try {
      const status = getBulkClassificationStatus();
      res.json(status);
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen status: " + err.message });
    }
  });

  app.post("/api/council/classify-bulk-cancel", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    try {
      cancelBulkClassification();
      res.json({ success: true, message: "Proces geannuleerd" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij annuleren: " + err.message });
    }
  });

  // Dead Letter Queue (DLQ) endpoints for audit and triage of failed classifications
  app.get("/api/council/classify-dlq", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const items = getDeadLetterQueue();
      const totalCount = getTotalDeadLetterCount();
      res.json({ success: true, count: totalCount, inMemoryCount: items.length, items });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen DLQ: " + err.message });
    }
  });

  app.post("/api/council/classify-dlq/clear", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      clearDeadLetterQueue();
      res.json({ success: true, message: "Dead Letter Queue succesvol gewist" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij wissen DLQ: " + err.message });
    }
  });

  // 5C. Import & Sync external execution log (e.g. herstructurering_uitvoeringslog_*.txt)
  app.post(
    "/api/council/import-execution-log",
    requireAuth,
    requireCouncilOrAdmin,
    upload.single("logFile"),
    (req: any, res: any) => {
      try {
        let textToImport = "";
        if (req.file && req.file.path) {
          textToImport = fs.readFileSync(req.file.path, "utf-8");
          try {
            fs.unlinkSync(req.file.path);
          } catch (_e) {
            /* ignore cleanup error */
          }
        } else if (req.body && req.body.logText) {
          textToImport = req.body.logText;
        }

        if (!textToImport || typeof textToImport !== "string" || !textToImport.trim()) {
          return res.status(400).json({ error: "Geen logbestand of logtekst aangeleverd om te importeren." });
        }

        const result = importExecutionLogText(textToImport);
        res.json({
          success: true,
          message: `Uitvoeringslog succesvol gesynchroniseerd: ${result.totalInLog} documenten gevonden (${result.imported} nieuw geïmporteerd, ${result.updated} bijgewerkt). Alle wijk- en subdossiertoewijzingen zijn hersteld.`,
          ...result
        });
      } catch (err: any) {
        console.error("[IMPORT EXECUTION LOG ERROR]:", err);
        res.status(500).json({ error: "Fout bij importeren uitvoeringslog: " + err.message });
      }
    }
  );

  // 6. Add a document manually to a dossier (with optional file upload)
  app.post(
    "/api/council/dossiers/:slug/documents",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any, next: any) => {
      uploadDossierDocs.single("file")(req, res, (err: any) => {
        if (err) {
          return res.status(400).json({ error: "Fout bij uploaden document: " + err.message });
        }
        next();
      });
    },
    (req: any, res: any) => {
      try {
        const slug = req.params.slug;
        const db = getDb();
        const { titel, datum, entiteiten, relaties, subdossier, wijk_of_kern } = req.body;
        let bestandsnaam = req.body.bestandsnaam;

        if (req.file) {
          bestandsnaam = req.file.originalname;
          syncFileAcrossUploadDirs(req.file.path);
        }

        if (!titel || !titel.trim()) {
          return res.status(400).json({ error: "Documenttitel is verplicht" });
        }
        if (!bestandsnaam || !bestandsnaam.trim()) {
          bestandsnaam = `${titel.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}.pdf`;
        }

        const result = addDocumentToDossier(
          slug,
          {
            titel: titel.trim(),
            bestandsnaam: bestandsnaam.trim(),
            datum: datum || new Date().toISOString().split("T")[0],
            entiteiten,
            relaties,
            subdossier: subdossier ? subdossier.trim() : undefined,
            wijk_of_kern: wijk_of_kern ? wijk_of_kern.trim() : undefined,
          },
          db,
          saveDb
        );

        if (!result) {
          return res.status(404).json({ error: `Dossier '${slug}' niet gevonden` });
        }

        res.status(201).json({
          success: true,
          dossier: result.dossier,
          document: result.document,
          message: `Document '${titel}' succesvol toegevoegd aan dossier`,
        });
      } catch (err: any) {
        console.error("[COUNCIL ADD DOCUMENT ERROR]:", err);
        res.status(500).json({ error: "Fout bij toevoegen document: " + err.message });
      }
    }
  );

  // 7. Update an existing document in a dossier (with optional replacement file)
  app.put(
    "/api/council/dossiers/:slug/documents/:docId",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any, next: any) => {
      uploadDossierDocs.single("file")(req, res, (err: any) => {
        if (err) {
          return res.status(400).json({ error: "Fout bij uploaden vervangend bestand: " + err.message });
        }
        next();
      });
    },
    (req: any, res: any) => {
      try {
        const { slug, docId } = req.params;
        const db = getDb();
        const updates: any = { ...req.body };

        if (req.file) {
          updates.bestandsnaam = req.file.originalname;
          syncFileAcrossUploadDirs(req.file.path);
        }

        const result = updateDocumentInDossier(slug, docId, updates, db, saveDb);
        if (!result) {
          return res.status(404).json({ error: `Document of dossier niet gevonden` });
        }

        res.json({
          success: true,
          dossier: result.dossier,
          document: result.document,
          message: "Document succesvol bijgewerkt",
        });
      } catch (err: any) {
        console.error("[COUNCIL UPDATE DOCUMENT ERROR]:", err);
        res.status(500).json({ error: "Fout bij bijwerken document: " + err.message });
      }
    }
  );

  // 8. Delete / unlink document from a dossier
  app.delete(
    "/api/council/dossiers/:slug/documents/:docId",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any) => {
      try {
        const { slug, docId } = req.params;
        const db = getDb();
        const updatedDossier = removeDocumentFromDossier(slug, docId, db, saveDb);

        if (!updatedDossier) {
          return res.status(404).json({ error: `Dossier '${slug}' of document niet gevonden` });
        }

        res.json({
          success: true,
          dossier: updatedDossier,
          message: "Document succesvol ontkoppeld uit dossier",
        });
      } catch (err: any) {
        console.error("[COUNCIL DELETE DOCUMENT ERROR]:", err);
        res.status(500).json({ error: "Fout bij verwijderen document: " + err.message });
      }
    }
  );

  // 9. Link existing documents into a dossier
  app.post(
    "/api/council/dossiers/:slug/link-documents",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any) => {
      try {
        const slug = req.params.slug;
        const db = getDb();
        const { documents } = req.body;

        if (!Array.isArray(documents) || documents.length === 0) {
          return res.status(400).json({ error: "Geen documenten aangeleverd om te koppelen" });
        }

        const updatedDossier = linkDocumentsToDossier(slug, documents, db, saveDb);
        if (!updatedDossier) {
          return res.status(404).json({ error: `Dossier '${slug}' niet gevonden` });
        }

        res.json({
          success: true,
          dossier: updatedDossier,
          message: `${documents.length} document(en) succesvol in relatie gebracht met dit dossier`,
        });
      } catch (err: any) {
        console.error("[COUNCIL LINK DOCUMENTS ERROR]:", err);
        res.status(500).json({ error: "Fout bij koppelen documenten: " + err.message });
      }
    }
  );

  // 10. Upload custom thumbnail image for dossiers
  app.post(
    "/api/council/upload-thumbnail",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any, next: any) => {
      uploadDossierThumbnail.single("thumbnail")(req, res, (err: any) => {
        if (err) {
          return res.status(400).json({ error: "Fout bij uploaden thumbnail: " + err.message });
        }
        next();
      });
    },
    (req: any, res: any) => {
      try {
        if (!req.file) {
          return res.status(400).json({ error: "Geen afbeeldingsbestand ontvangen" });
        }

        syncFileAcrossUploadDirs(req.file.path);
        const relativeUrl = `/uploads/thumbnails/${req.file.filename}`;
        res.json({
          success: true,
          url: relativeUrl,
          filename: req.file.filename,
        });
      } catch (err: any) {
        console.error("[COUNCIL THUMBNAIL UPLOAD ERROR]:", err);
        res.status(500).json({ error: "Fout bij verwerken thumbnail: " + err.message });
      }
    }
  );

  // 5. Bulk upload council documents (preserves exact filenames matching metadata)
  app.post(
    "/api/council/dossiers/bulk-upload",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any, next: any) => {
      uploadDossierDocs.any()(req, res, (err: any) => {
        if (err) {
          console.error("[COUNCIL DOSSIER MULTER ERROR]:", err);
          if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({ error: "Eén of meer bestanden overschrijden de maximale bestandsgrootte van 600 MB." });
          }
          return res.status(400).json({ error: "Fout bij inlezen van upload: " + (err.message || String(err)) });
        }
        next();
      });
    },
    async (req: any, res: any) => {
      try {
        let files: Express.Multer.File[] = [];
        if (Array.isArray(req.files)) {
          files = req.files;
        } else if (req.files && typeof req.files === "object") {
          files = Object.values(req.files).flat() as Express.Multer.File[];
        } else if (req.file) {
          files = [req.file];
        }

        if (!files || files.length === 0) {
          return res.status(400).json({ error: "Geen bestanden ontvangen voor upload" });
        }

        const result = await processUploadedCouncilDocuments(files, syncFileAcrossUploadDirs);

        // Background extract and index text for instant full-text search
        if (Array.isArray((result as any).allSavedFiles) && (result as any).allSavedFiles.length > 0) {
          for (const item of (result as any).allSavedFiles) {
            indexUploadedFile(item.filename, item.path).catch((idxErr) => {
              console.warn("[BACKGROUND INDEX ERR]:", idxErr);
            });
          }
        } else {
          for (const file of files) {
            indexUploadedFile(file.originalname || file.filename, file.path).catch((idxErr) => {
              console.warn("[BACKGROUND INDEX ERR]:", idxErr);
            });
          }
        }

        res.json({
          success: true,
          ...result,
          message: `${result.matchedCount} van de ${result.totalUploaded} geüploade bestanden zijn direct herkend en gekoppeld aan de raadsdossiers!`,
        });
      } catch (err: any) {
        console.error("[COUNCIL DOSSIER BULK UPLOAD ERROR]:", err);
        res.status(500).json({ error: "Fout bij bulk upload: " + err.message });
      }
    }
  );

  // In-flight chunk merge job tracker (prevents race conditions from HTTP retries on the final chunk)
  const inFlightChunkMerges = new Map<
    string,
    {
      status: "processing" | "completed" | "failed";
      result?: any;
      error?: string;
      promise: Promise<any>;
      timestamp: number;
    }
  >();

  // Cleanup old jobs after 15 minutes
  setInterval(() => {
    const now = Date.now();
    for (const [id, job] of inFlightChunkMerges.entries()) {
      if (now - job.timestamp > 15 * 60 * 1000) {
        inFlightChunkMerges.delete(id);
      }
    }
  }, 5 * 60 * 1000);

  // 5b. Chunked upload for large council files and multi-100MB ZIP archives
  app.post(
    "/api/council/dossiers/chunk-upload",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any, next: any) => {
      uploadChunkMulter.single("chunk")(req, res, (err: any) => {
        if (err) {
          console.error("[CHUNK MULTER ERROR]:", err);
          return res.status(400).json({ error: "Fout bij uploaden chunk: " + (err.message || String(err)) });
        }
        next();
      });
    },
    async (req: any, res: any) => {
      try {
        const uploadId = req.body.uploadId || (req.headers["x-upload-id"] as string);
        const chunkIndex = parseInt(req.body.chunkIndex || (req.headers["x-chunk-index"] as string) || "0", 10);
        const totalChunks = parseInt(req.body.totalChunks || (req.headers["x-total-chunks"] as string) || "1", 10);
        const rawHeaderName = (req.headers["x-file-name"] as string) || req.body.fileName || "uploaded_file.zip";
        let fileName = rawHeaderName;
        try {
          fileName = decodeURIComponent(rawHeaderName);
        } catch (_e) {
          try {
            const fixed = Buffer.from(rawHeaderName, "latin1").toString("utf8");
            if (fixed && !fixed.includes("\ufffd")) {
              fileName = fixed;
            }
          } catch (_err) {
            // ignore fallback decoding error
          }
        }

        if (!uploadId) {
          return res.status(400).json({ error: "uploadId is verplicht" });
        }

        const cleanId = String(uploadId).replace(/[^a-zA-Z0-9_-]/g, "_");

        // If this uploadId is already being processed or has finished processing, return that result
        if (inFlightChunkMerges.has(cleanId)) {
          const existingJob = inFlightChunkMerges.get(cleanId)!;
          if (existingJob.status === "completed") {
            return res.json({
              success: true,
              isComplete: true,
              ...existingJob.result,
              message: `${existingJob.result.matchedCount} van de ${existingJob.result.totalUploaded} geüploade documenten zijn direct herkend en gekoppeld aan de raadsdossiers!`,
            });
          } else if (existingJob.status === "failed") {
            return res.status(500).json({ error: existingJob.error || "Fout bij eerdere verwerking van chunks" });
          } else {
            // Wait for in-flight processing to finish
            const finalResult = await existingJob.promise;
            return res.json({
              success: true,
              isComplete: true,
              ...finalResult,
              message: `${finalResult.matchedCount} van de ${finalResult.totalUploaded} geüploade documenten zijn direct herkend en gekoppeld aan de raadsdossiers!`,
            });
          }
        }

        const tempDir = path.join(process.cwd(), "data/temp_chunks", cleanId);

        if (!fs.existsSync(tempDir)) {
          return res.status(400).json({ error: "Chunk directory not found" });
        }

        // Check how many chunks are present
        const chunkFiles = fs.readdirSync(tempDir).filter((f) => f.startsWith("chunk_") && f.endsWith(".part"));

        if (chunkFiles.length < totalChunks) {
          return res.json({
            success: true,
            isComplete: false,
            receivedChunks: chunkFiles.length,
            totalChunks,
            chunkIndex,
          });
        }

        // Verify all chunks from 0 to totalChunks - 1 are present
        let allPresent = true;
        for (let i = 0; i < totalChunks; i++) {
          const expectedFile = path.join(tempDir, `chunk_${String(i).padStart(6, "0")}.part`);
          if (!fs.existsSync(expectedFile)) {
            allPresent = false;
            break;
          }
        }

        if (!allPresent) {
          return res.json({
            success: true,
            isComplete: false,
            receivedChunks: chunkFiles.length,
            totalChunks,
            chunkIndex,
          });
        }

        // All chunks are present! Start the merge process in-flight promise
        const mergePromise = (async () => {
          const documentsDir = path.join(process.cwd(), "public/uploads/documents");
          if (!fs.existsSync(documentsDir)) {
            fs.mkdirSync(documentsDir, { recursive: true });
          }

          const cleanFileName = path.basename(fileName);
          const mergedFilePath = path.join(documentsDir, cleanFileName);

          const writeStream = fs.createWriteStream(mergedFilePath);

          for (let i = 0; i < totalChunks; i++) {
            const partFile = path.join(tempDir, `chunk_${String(i).padStart(6, "0")}.part`);
            const data = fs.readFileSync(partFile);
            writeStream.write(data);
          }
          writeStream.end();

          await new Promise((resolve) => writeStream.on("finish", resolve));

          // Clean up temporary chunk files
          try {
            fs.rmSync(tempDir, { recursive: true, force: true });
          } catch (_e) {
            // ignore temp cleanup error
          }

          // Process the merged file through dossier manager
          const mockMulterFile: Express.Multer.File = {
            fieldname: "file",
            originalname: cleanFileName,
            encoding: "7bit",
            mimetype: cleanFileName.toLowerCase().endsWith(".zip") ? "application/zip" : "application/pdf",
            size: fs.statSync(mergedFilePath).size,
            destination: documentsDir,
            filename: cleanFileName,
            path: mergedFilePath,
            buffer: Buffer.alloc(0),
          };

          const result = await processUploadedCouncilDocuments([mockMulterFile], syncFileAcrossUploadDirs);

          // Background indexing
          if (Array.isArray((result as any).allSavedFiles) && (result as any).allSavedFiles.length > 0) {
            for (const item of (result as any).allSavedFiles) {
              indexUploadedFile(item.filename, item.path).catch((idxErr) => {
                console.warn("[BACKGROUND INDEX ERR]:", idxErr);
              });
            }
          } else {
            indexUploadedFile(cleanFileName, mergedFilePath).catch((idxErr) => {
              console.warn("[BACKGROUND INDEX ERR]:", idxErr);
            });
          }

          return result;
        })();

        inFlightChunkMerges.set(cleanId, {
          status: "processing",
          promise: mergePromise,
          timestamp: Date.now(),
        });

        try {
          const result = await mergePromise;
          const job = inFlightChunkMerges.get(cleanId);
          if (job) {
            job.status = "completed";
            job.result = result;
          }

          res.json({
            success: true,
            isComplete: true,
            ...result,
            message: `${result.matchedCount} van de ${result.totalUploaded} geüploade documenten zijn direct herkend en gekoppeld aan de raadsdossiers!`,
          });
        } catch (mergeErr: any) {
          const job = inFlightChunkMerges.get(cleanId);
          if (job) {
            job.status = "failed";
            job.error = mergeErr.message;
          }
          throw mergeErr;
        }
      } catch (err: any) {
        console.error("[CHUNK MERGE/PROCESS ERROR]:", err);
        res.status(500).json({ error: "Fout bij samenvoegen/verwerken van chunks: " + err.message });
      }
    }
  );

  // 6. Get overall network graph
  app.get("/api/council/network-graph", optionalAuth, (req: any, res: any) => {
    try {
      const graph = getRawNetworkGraph();
      res.json(graph);
    } catch (err: any) {
      console.error("[COUNCIL NETWORK GRAPH ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen netwerkgrafiek: " + err.message });
    }
  });

  // 7. Upload & update metadata CSV/JSON or network_graph.json
  app.post(
    "/api/council/metadata/upload",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any, next: any) => {
      uploadDossierDocs.any()(req, res, (err: any) => {
        if (err) {
          return res.status(400).json({ error: "Fout bij inlezen van metadata bestand: " + (err.message || String(err)) });
        }
        next();
      });
    },
    (req: any, res: any) => {
      try {
        let content = "";
        let filename = "raadsstukken_metadata_tussentijds.csv";

        let files: Express.Multer.File[] = [];
        if (Array.isArray(req.files)) {
          files = req.files;
        } else if (req.files && typeof req.files === "object") {
          files = Object.values(req.files).flat() as Express.Multer.File[];
        } else if (req.file) {
          files = [req.file];
        }

        if (files && files.length > 0) {
          const file = files[0];
          filename = file.originalname || file.filename || "upload.csv";
          if (file.path && fs.existsSync(file.path)) {
            content = fs.readFileSync(file.path, "utf-8");
            try {
              fs.unlinkSync(file.path);
            } catch (unlinkErr) {
              console.warn("Could not remove temp upload file:", unlinkErr);
            }
          } else if (file.buffer) {
            content = file.buffer.toString("utf-8");
          }
        } else if (req.body && req.body.content) {
          content = req.body.content;
          filename = req.body.filename || "raadsstukken_metadata_tussentijds.csv";
        }

        if (!content || !content.trim()) {
          return res.status(400).json({ error: "Geen geldige bestandsinhoud ontvangen." });
        }

        const result = processMetadataOrGraphUpload(content, filename);
        res.json(result);
      } catch (err: any) {
        console.error("[COUNCIL METADATA UPLOAD ERROR]:", err);
        res.status(500).json({ error: "Fout bij verwerken metadata: " + err.message });
      }
    }
  );

  // Trigger scan of physical filesystem (public/uploads/documents) and sync all 5000+ documents
  app.post(
    "/api/council/sync-filesystem-documents",
    requireAuth,
    requireCouncilOrAdmin,
    async (req: any, res: any) => {
      try {
        const syncResult = await syncPhysicalFilesystemDocuments();
        res.json(syncResult);
      } catch (err: any) {
        console.error("[FILESYSTEM SYNC ERROR]:", err);
        res.status(500).json({ error: "Fout bij synchroniseren van bestanden op de server: " + err.message });
      }
    }
  );

  // Status of physical filesystem vs metadata catalog
  app.get("/api/council/filesystem-scan-status", optionalAuth, (req: any, res: any) => {
    try {
      const diskStats = countPhysicalFilesOnDisk();
      const metadata = getRawMetadata();
      const sourceBreakdown = getScraperSourceBreakdown();
      res.json({
        success: true,
        diskStats,
        sourceBreakdown,
        metadataCount: metadata.length,
        needsSync: diskStats.totalFiles > metadata.length,
      });
    } catch (err: any) {
      console.error("[FILESYSTEM SCAN STATUS ERROR]:", err);
      res.status(500).json({ error: "Fout bij controleren serverbestanden: " + err.message });
    }
  });

  // Download complete master metadata CSV containing all documents
  app.get(["/api/council/metadata.csv", "/api/council/metadata/download"], optionalAuth, (_req: any, res: any) => {
    try {
      const dateStr = new Date().toISOString().slice(0, 10);
      const metadata = getRawMetadata();
      const csv = generateMasterMetadataCsv(metadata);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="raadsstukken_metadata_compleet_${dateStr}.csv"`);
      res.send(csv);
    } catch (err: any) {
      console.error("[METADATA CSV DOWNLOAD ERROR]:", err);
      res.status(500).json({ error: "Fout bij genereren van CSV: " + err.message });
    }
  });

  // Download CSV of ONLY unprocessed / DLQ files
  app.get(["/api/council/metadata/unprocessed.csv"], optionalAuth, (_req: any, res: any) => {
    try {
      const dateStr = new Date().toISOString().slice(0, 10);
      const metadata = getRawMetadata();
      const unprocessedItems = metadata.filter((item) => {
        const isGoedVerwerkt = (
          (item.ai_geclassificeerd === true ||
           (typeof item.ai_model === "string" && item.ai_model.trim().length > 0)) &&
          item.dossier !== "ONGECLASSIFICEERD_FALEN"
        );
        return !isGoedVerwerkt;
      });
      const csv = generateMasterMetadataCsv(unprocessedItems);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="onverwerkte_bestanden_${dateStr}.csv"`);
      res.send(csv);
    } catch (err: any) {
      console.error("[UNPROCESSED CSV DOWNLOAD ERROR]:", err);
      res.status(500).json({ error: "Fout bij genereren van CSV: " + err.message });
    }
  });

  // Download CSV of ONLY successfully AI-processed files
  app.get(["/api/council/metadata/processed.csv"], optionalAuth, (_req: any, res: any) => {
    try {
      const dateStr = new Date().toISOString().slice(0, 10);
      const metadata = getRawMetadata();
      const processedItems = metadata.filter((item) => {
        return (
          (item.ai_geclassificeerd === true ||
           (typeof item.ai_model === "string" && item.ai_model.trim().length > 0)) &&
          item.dossier !== "ONGECLASSIFICEERD_FALEN"
        );
      });
      const csv = generateMasterMetadataCsv(processedItems);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="verwerkte_bestanden_goed_${dateStr}.csv"`);
      res.send(csv);
    } catch (err: any) {
      console.error("[PROCESSED CSV DOWNLOAD ERROR]:", err);
      res.status(500).json({ error: "Fout bij genereren van CSV: " + err.message });
    }
  });

  // Download complete restructuring execution log
  app.get(["/api/council/classification-log/download", "/api/council/classification-log.txt"], optionalAuth, (_req: any, res: any) => {
    try {
      const logPath = path.join(process.cwd(), "public", "data", "last_restructuring_execution.log");

      if (!fs.existsSync(logPath)) {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        return res.send("Nog geen herstructureringslog beschikbaar. Druk op 'Vergaderstukken Nu Ophalen' of 'Dossiers Verdelen' om een sessie te starten.");
      }
      const content = fs.readFileSync(logPath, "utf-8");
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="steenwijkerland_herstructurering_uitvoeringslog_${dateStr}.txt"`);
      res.send(content);
    } catch (err: any) {
      console.error("[LOG DOWNLOAD ERROR]:", err);
      res.status(500).json({ error: "Fout bij downloaden van uitvoeringslog: " + err.message });
    }
  });

  // 8. Get favorited documents for logged-in user
  app.get("/api/council/documents/favorites", requireAuth, (req: any, res: any) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ error: "Niet ingelogd" });
      }
      const favorites = getUserDocumentFavorites(userId);
      res.json({ success: true, favorites });
    } catch (err: any) {
      console.error("[COUNCIL FAVORITES ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen favorieten: " + err.message });
    }
  });

  // 9. Toggle document favorite for logged-in user
  app.post("/api/council/documents/favorites/toggle", requireAuth, (req: any, res: any) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ error: "Niet ingelogd" });
      }
      const { filename, title, dossier, date, fileExists, fileUrl, fileSize } = req.body || {};
      if (!filename || typeof filename !== "string") {
        return res.status(400).json({ error: "Bestandsnaam ontbreekt" });
      }

      const outcome = toggleUserDocumentFavorite(userId, {
        filename,
        title,
        dossier,
        date,
        fileExists,
        fileUrl,
        fileSize,
      });

      res.json({
        success: true,
        isFavorite: outcome.isFavorite,
        favorites: outcome.favorites,
        message: outcome.isFavorite
          ? "Document toegevoegd aan favorieten"
          : "Document verwijderd uit favorieten",
      });
    } catch (err: any) {
      console.error("[COUNCIL FAVORITES TOGGLE ERROR]:", err);
      res.status(500).json({ error: "Fout bij wijzigen favoriet: " + err.message });
    }
  });

  // 10. High-speed exact full-text Meilisearch across dossiers and documents
  app.get("/api/council/search", optionalAuth, async (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    try {
      const query = typeof req.query.q === "string" ? req.query.q : "";
      const exactPhrase = req.query.exact !== "false";
      const startDate = typeof req.query.startDate === "string" ? req.query.startDate : undefined;
      const endDate = typeof req.query.endDate === "string" ? req.query.endDate : undefined;
      const minFiles = req.query.minFiles !== undefined ? parseInt(String(req.query.minFiles), 10) : undefined;
      const maxFiles = req.query.maxFiles !== undefined ? parseInt(String(req.query.maxFiles), 10) : undefined;
      const category = typeof req.query.category === "string" ? req.query.category : undefined;
      const hasFiles = req.query.hasFiles === "true";
      const type = (req.query.type as "all" | "dossiers" | "documents") || "all";
      const userId = req.user?.id;
      const targetMunicipality = resolveRequestMunicipality(req);

      const result = await executeCouncilSearch({
        query,
        exactPhrase,
        startDate,
        endDate,
        minFiles: isNaN(minFiles as any) ? undefined : minFiles,
        maxFiles: isNaN(maxFiles as any) ? undefined : maxFiles,
        category,
        hasFiles,
        type,
        userId,
        municipality: targetMunicipality,
      });

      // Audit log: record council search queries
      const trimmedQ = (query || "").trim();
      const hasActiveFilters = category || startDate || endDate || (minFiles && minFiles > 0) || (maxFiles && maxFiles < 35);
      if (trimmedQ.length >= 1 || hasActiveFilters) {
        try {
          recordCouncilSearchLog({
            query: trimmedQ || (category ? `[Categorie: ${category}]` : "[Gefilterd zoeken]"),
            userId: req.user?.id ? String(req.user.id) : null,
            userName: req.user?.fullName || req.user?.name || req.user?.username || "Anoniem",
            userEmail: req.user?.email || null,
            userRole: req.user?.role || "Gast / Bezoeker",
            isAnonymous: !req.user,
            totalHits: result.totalHits,
            documentsCount: result.totalDocuments,
            dossiersCount: result.totalDossiers,
            tookMs: result.tookMs,
            filters: {
              exactPhrase,
              startDate,
              endDate,
              category,
              minFiles,
              maxFiles,
              hasFiles,
              type,
            },
            ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || req.ip || "Onbekend").split(",")[0].trim(),
            userAgent: req.headers["user-agent"] || "",
          });
        } catch (logErr) {
          console.error("Fout bij loggen zoekopdracht:", logErr);
        }
      }

      res.json(result);
    } catch (err: any) {
      console.error("[COUNCIL MEILISEARCH ERROR]:", err);
      res.status(500).json({ error: "Fout bij doorzoeken dossiers: " + err.message });
    }
  });

  // 10b. Explicitly record council search query (audit log)
  app.post("/api/council/audit/search", optionalAuth, (req: any, res: any) => {
    try {
      if (!getFeatureFlags().councilAuditLogs) {
        return res.json({ success: true, skipped: true });
      }
      const { query, resultsCount, totalHits, tookMs, filters } = req.body || {};
      const trimmedQ = String(query || "").trim();
      if (!trimmedQ) {
        return res.status(400).json({ error: "Zoekopdracht ontbreekt" });
      }
      const user = req.user;
      const entry = recordCouncilSearchLog({
        query: trimmedQ,
        userId: user?.id ? String(user.id) : null,
        userName: user?.fullName || user?.name || user?.username || "Anoniem",
        userEmail: user?.email || null,
        userRole: user?.role || "Gast / Bezoeker",
        isAnonymous: !user,
        totalHits: Number(totalHits ?? resultsCount ?? 0),
        documentsCount: 0,
        dossiersCount: 0,
        tookMs: Number(tookMs || 0),
        filters: filters || {},
        ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || req.ip || "Onbekend").split(",")[0].trim(),
        userAgent: req.headers["user-agent"] || "",
      });
      res.json({ success: true, entry });
    } catch (err: any) {
      console.error("[COUNCIL SEARCH LOG ERROR]:", err);
      res.status(500).json({ error: "Kon zoekopdracht niet registreren" });
    }
  });

  // 10c. Record global navbar search query (news, standpunten, agenda audit log)
  app.post("/api/navbar/audit/search", optionalAuth, (req: any, res: any) => {
    try {
      if (!getFeatureFlags().councilAuditLogs) {
        return res.json({ success: true, skipped: true });
      }
      const { query, resultsCount, countsBreakdown, activeTab, source } = req.body || {};
      const trimmedQ = String(query || "").trim();
      if (!trimmedQ) {
        return res.status(400).json({ error: "Zoekopdracht ontbreekt" });
      }
      const user = req.user;
      const entry = recordNavbarSearchLog({
        query: trimmedQ,
        userId: user?.id ? String(user.id) : null,
        userName: user?.fullName || user?.name || user?.username || "Anonieme Bezoeker",
        userEmail: user?.email || null,
        userRole: user?.role || "Bezoeker (Niet ingelogd)",
        isAnonymous: !user,
        resultsCount: Number(resultsCount ?? 0),
        countsBreakdown: countsBreakdown || null,
        activeTab: String(activeTab || "all"),
        source: String(source || "navbar"),
        ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || req.ip || "Onbekend").split(",")[0].trim(),
        userAgent: req.headers["user-agent"] || "",
      });
      res.json({ success: true, entry });
    } catch (err: any) {
      console.error("[NAVBAR SEARCH LOG ERROR]:", err);
      res.status(500).json({ error: "Kon navbar zoekopdracht niet registreren" });
    }
  });

  // 11. Record council document view (audit log)
  app.post("/api/council/audit/document-view", optionalAuth, (req: any, res: any) => {
    try {
      if (!getFeatureFlags().councilAuditLogs) {
        return res.json({ success: true, skipped: true });
      }
      const { filename, title, documentTitle, dossierName, documentId, source } = req.body || {};
      const finalFilename = String(filename || "").trim();
      if (!finalFilename) {
        return res.status(400).json({ error: "Bestandsnaam ontbreekt" });
      }
      const user = req.user;
      const entry = recordCouncilDocumentView({
        filename: finalFilename,
        title: String(title || documentTitle || finalFilename).trim(),
        dossierName: dossierName ? String(dossierName).trim() : undefined,
        documentId: documentId ? String(documentId) : null,
        userId: user?.id ? String(user.id) : null,
        userName: user?.fullName || user?.name || user?.username || "Anoniem",
        userEmail: user?.email || null,
        userRole: user?.role || "Gast / Bezoeker",
        isAnonymous: !user,
        source: source ? String(source) : "viewer",
        ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || req.ip || "Onbekend").split(",")[0].trim(),
        userAgent: req.headers["user-agent"] || "",
      });
      res.json({ success: true, entry });
    } catch (err: any) {
      console.error("[COUNCIL DOCUMENT VIEW LOG ERROR]:", err);
      res.status(500).json({ error: "Kon documentweergave niet registreren" });
    }
  });

  // 12. Council preferences: get and persist personal pagination and sorting preferences
  app.get("/api/council/preferences", optionalAuth, (req: any, res: any) => {
    try {
      const defaultPrefs = { pageSize: 10, sortBy: "relevance" };
      if (!req.user) {
        return res.json(defaultPrefs);
      }
      const db = getDb();
      const user = db.users?.find((u: any) => String(u.id) === String(req.user.id));
      res.json(user?.councilPreferences || defaultPrefs);
    } catch (err: any) {
      res.status(500).json({ error: "Kon voorkeuren niet ophalen" });
    }
  });

  app.post("/api/council/preferences", optionalAuth, (req: any, res: any) => {
    try {
      const { pageSize, sortBy } = req.body || {};
      const validSizes = [10, 20, 50];
      const validSorts = ["relevance", "az", "za", "date_desc", "date_asc"];

      const cleanPageSize = validSizes.includes(Number(pageSize)) ? Number(pageSize) : 10;
      const cleanSortBy = validSorts.includes(String(sortBy)) ? String(sortBy) : "relevance";

      const preferences = { pageSize: cleanPageSize, sortBy: cleanSortBy };

      if (req.user) {
        const db = getDb();
        const userIndex = db.users?.findIndex((u: any) => String(u.id) === String(req.user.id));
        if (userIndex !== undefined && userIndex >= 0) {
          db.users[userIndex].councilPreferences = preferences;
          saveDb(db);
        }
      }

      res.json({ success: true, preferences });
    } catch (err: any) {
      res.status(500).json({ error: "Kon voorkeuren niet opslaan" });
    }
  });

  // ==========================================
  // 12B. Provincie Overijssel NotuBiz Scraper
  // ==========================================
  app.post("/api/council/overijssel/start-sync", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    try {
      const { years, forceRescan } = req.body || {};
      const status = await startOverijsselNotubizSync({ years, forceRescan });
      res.json({
        success: true,
        message: "Synchronisatie Provincie Overijssel NotuBiz gestart",
        status
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij starten synchronisatie" });
    }
  });

  app.post("/api/council/overijssel/cancel-sync", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const cancelled = cancelOverijsselSync();
      res.json({ success: true, cancelled, message: "Synchronisatie geannuleerd" });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij annuleren" });
    }
  });

  app.get("/api/council/overijssel/sync-status", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const status = getOverijsselSyncStatus();
      res.json({ success: true, status });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij ophalen status" });
    }
  });

  app.get("/api/council/overijssel/metadata.csv", optionalAuth, (req: any, res: any) => {
    try {
      const csvPath = path.join(process.cwd(), "public", "uploads", "documents", "raadsstukken_metadata_overijssel.csv");
      const rootCsvPath = path.join(process.cwd(), "raadsstukken_metadata_overijssel.csv");

      let targetPath = fs.existsSync(csvPath) ? csvPath : (fs.existsSync(rootCsvPath) ? rootCsvPath : null);

      if (!targetPath) {
        // Generate on the fly from stored json if available
        const items = getSavedOverijsselDocuments();
        if (items.length > 0) {
          saveOverijsselMetadata(items);
          targetPath = csvPath;
        }
      }

      if (!targetPath || !fs.existsSync(targetPath)) {
        return res.status(404).json({ error: "CSV-bestand nog niet gegenereerd. Start eerst de synchronisatie." });
      }

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="raadsstukken_metadata_overijssel.csv"');
      const stream = fs.createReadStream(targetPath);
      stream.pipe(res);
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij downloaden CSV: " + err.message });
    }
  });

  app.get("/api/council/overijssel/documents", optionalAuth, (req: any, res: any) => {
    try {
      const docs = getSavedOverijsselDocuments();
      const { scope, query, year } = req.query;

      let filtered = docs;
      if (scope && scope !== "all") {
        filtered = filtered.filter((d) => d.scope === scope);
      }
      if (year) {
        filtered = filtered.filter((d) => d.datum && d.datum.startsWith(String(year)));
      }
      if (query && typeof query === "string") {
        const qLower = query.toLowerCase();
        filtered = filtered.filter(
          (d) =>
            d.titel.toLowerCase().includes(qLower) ||
            d.meeting_titel.toLowerCase().includes(qLower) ||
            d.gremium_naam.toLowerCase().includes(qLower) ||
            d.reden.toLowerCase().includes(qLower)
        );
      }

      res.json({
        total: filtered.length,
        allTotal: docs.length,
        documents: filtered,
      });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen documenten: " + err.message });
    }
  });

  // Waterschap Drents Overijsselse Delta Scraper API Endpoints
  app.post("/api/council/waterschap/start-sync", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    try {
      startWaterschapSync().catch((err) => console.error("Background Waterschap sync error:", err));
      res.json({
        success: true,
        message: "Synchronisatie Waterschap Drents Overijsselse Delta gestart",
        status: getWaterschapSyncStatus(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij starten Waterschap synchronisatie" });
    }
  });

  app.post("/api/council/waterschap/cancel-sync", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      cancelWaterschapSync();
      res.json({ success: true, message: "Waterschap synchronisatie geannuleerd" });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij annuleren" });
    }
  });

  app.get("/api/council/waterschap/sync-status", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const status = getWaterschapSyncStatus();
      res.json(status);
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij ophalen status" });
    }
  });

  app.get("/api/council/waterschap/metadata.csv", optionalAuth, (req: any, res: any) => {
    try {
      const csvPath = path.join(process.cwd(), "public", "uploads", "documents", "raadsstukken_metadata_waterschap.csv");
      const rootCsvPath = path.join(process.cwd(), "raadsstukken_metadata_waterschap.csv");

      let targetPath = fs.existsSync(csvPath) ? csvPath : fs.existsSync(rootCsvPath) ? rootCsvPath : null;

      if (!targetPath) {
        const items = getSavedWaterschapDocuments();
        if (items.length > 0) {
          saveWaterschapMetadata(items);
          targetPath = csvPath;
        }
      }

      if (!targetPath || !fs.existsSync(targetPath)) {
        return res.status(404).json({ error: "CSV-bestand nog niet gegenereerd. Start eerst de synchronisatie." });
      }

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="raadsstukken_metadata_waterschap.csv"');
      const stream = fs.createReadStream(targetPath);
      stream.pipe(res);
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij downloaden Waterschap CSV: " + err.message });
    }
  });

  app.get("/api/council/waterschap/documents", optionalAuth, (req: any, res: any) => {
    try {
      const docs = getSavedWaterschapDocuments();
      const { scope, q, query, year } = req.query;
      const searchTerm = (q || query || "").toString().toLowerCase();

      let filtered = docs;
      if (scope && scope !== "all") {
        filtered = filtered.filter((d) => d.scope === scope);
      }
      if (year && year !== "all") {
        filtered = filtered.filter((d) => d.datum && d.datum.startsWith(String(year)));
      }
      if (searchTerm) {
        filtered = filtered.filter(
          (d) =>
            d.titel.toLowerCase().includes(searchTerm) ||
            d.meeting_titel.toLowerCase().includes(searchTerm) ||
            d.gremium_naam.toLowerCase().includes(searchTerm) ||
            d.reden.toLowerCase().includes(searchTerm)
        );
      }

      res.json({
        total: filtered.length,
        allTotal: docs.length,
        documents: filtered,
      });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen Waterschap documenten: " + err.message });
    }
  });

  // 13. Admin Audit: Search logs (supports /search-logs and /searches)
  const handleGetCouncilSearchLogs = (req: any, res: any) => {
    try {
      const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit || "500", 10)));
      const rawLogs = getCouncilSearchLogs(limit);
      const mappedLogs = rawLogs.map((item: any) => ({
        ...item,
        username: item.userName || item.username || "Anoniem",
        userName: item.userName || item.username || "Anoniem",
        resultsCount: item.totalHits ?? item.resultsCount ?? 0,
        totalHits: item.totalHits ?? item.resultsCount ?? 0,
        createdAt: item.timestamp || item.createdAt || new Date().toISOString(),
        timestamp: item.timestamp || item.createdAt || new Date().toISOString(),
        ipAddress: item.ip || item.ipAddress || "—",
        ip: item.ip || item.ipAddress || "—",
        filtersJson: typeof item.filters === "string" ? item.filters : JSON.stringify(item.filters || {}),
      }));
      res.json({ logs: mappedLogs, searches: mappedLogs, total: mappedLogs.length });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen zoeklogs: " + err.message });
    }
  };

  app.get("/api/admin/council-audit/search-logs", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetCouncilSearchLogs);
  app.get("/api/admin/council-audit/searches", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetCouncilSearchLogs);

  const handleDeleteCouncilSearchLogs = (req: any, res: any) => {
    try {
      clearCouncilSearchLogs();
      res.json({ success: true, message: "Zoeklogs succesvol gewist" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij wissen zoeklogs: " + err.message });
    }
  };

  app.delete("/api/admin/council-audit/search-logs", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilSearchLogs);
  app.delete("/api/admin/council-audit/search-logs/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilSearchLogs);
  app.delete("/api/admin/council-audit/searches", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilSearchLogs);
  app.delete("/api/admin/council-audit/searches/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilSearchLogs);

  // 13b. Admin Audit: Navbar search logs (news, standpunten, agenda)
  const handleGetNavbarSearchLogs = (req: any, res: any) => {
    try {
      const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit || "500", 10)));
      const rawLogs = getNavbarSearchLogs(limit);
      const mappedLogs = rawLogs.map((item: any) => ({
        ...item,
        username: item.userName || item.username || "Anonieme Bezoeker",
        userName: item.userName || item.username || "Anonieme Bezoeker",
        resultsCount: item.resultsCount ?? 0,
        createdAt: item.timestamp || item.createdAt || new Date().toISOString(),
        timestamp: item.timestamp || item.createdAt || new Date().toISOString(),
        ipAddress: item.ip || item.ipAddress || "—",
        ip: item.ip || item.ipAddress || "—",
      }));
      res.json({ logs: mappedLogs, searches: mappedLogs, total: mappedLogs.length });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen navbar zoeklogs: " + err.message });
    }
  };

  app.get("/api/admin/council-audit/navbar-search-logs", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetNavbarSearchLogs);
  app.get("/api/admin/council-audit/navbar-searches", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetNavbarSearchLogs);

  const handleDeleteNavbarSearchLogs = (req: any, res: any) => {
    try {
      clearNavbarSearchLogs();
      res.json({ success: true, message: "Navbar zoeklogs succesvol gewist" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij wissen navbar zoeklogs: " + err.message });
    }
  };

  app.delete("/api/admin/council-audit/navbar-search-logs", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteNavbarSearchLogs);
  app.delete("/api/admin/council-audit/navbar-search-logs/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteNavbarSearchLogs);
  app.delete("/api/admin/council-audit/navbar-searches", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteNavbarSearchLogs);
  app.delete("/api/admin/council-audit/navbar-searches/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteNavbarSearchLogs);

  // 14. Admin Audit: Document view logs (supports /document-views and /views)
  const handleGetCouncilDocumentViews = (req: any, res: any) => {
    try {
      const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit || "500", 10)));
      const rawViews = getCouncilDocumentViews(limit);
      const mappedViews = rawViews.map((item: any) => ({
        ...item,
        username: item.userName || item.username || "Anoniem",
        userName: item.userName || item.username || "Anoniem",
        documentTitle: item.title || item.documentTitle || item.filename,
        title: item.title || item.documentTitle || item.filename,
        createdAt: item.timestamp || item.createdAt || new Date().toISOString(),
        timestamp: item.timestamp || item.createdAt || new Date().toISOString(),
        ipAddress: item.ip || item.ipAddress || "—",
        ip: item.ip || item.ipAddress || "—",
      }));
      res.json({ logs: mappedViews, views: mappedViews, total: mappedViews.length });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen documentlogs: " + err.message });
    }
  };

  app.get("/api/admin/council-audit/document-views", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetCouncilDocumentViews);
  app.get("/api/admin/council-audit/views", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetCouncilDocumentViews);

  const handleDeleteCouncilDocumentViews = (req: any, res: any) => {
    try {
      clearCouncilDocumentViews();
      res.json({ success: true, message: "Documentweergavelogs succesvol gewist" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij wissen documentlogs: " + err.message });
    }
  };

  app.delete("/api/admin/council-audit/document-views", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilDocumentViews);
  app.delete("/api/admin/council-audit/document-views/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilDocumentViews);
  app.delete("/api/admin/council-audit/views", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilDocumentViews);
  app.delete("/api/admin/council-audit/views/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilDocumentViews);

  // 15. Admin Audit: Aggregated statistics
  app.get("/api/admin/council-audit/stats", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const searchLogs = getCouncilSearchLogs(1000);
      const docViews = getCouncilDocumentViews(1000);
      const navbarLogs = getNavbarSearchLogs(1000);

      const todayStr = new Date().toISOString().slice(0, 10);

      const searchesToday = searchLogs.filter((s) => s.timestamp?.startsWith(todayStr)).length;
      const viewsToday = docViews.filter((v) => v.timestamp?.startsWith(todayStr)).length;
      const navbarSearchesToday = navbarLogs.filter((n) => n.timestamp?.startsWith(todayStr)).length;

      const anonSearches = searchLogs.filter((s) => s.isAnonymous).length;
      const userSearches = searchLogs.length - anonSearches;

      const anonViews = docViews.filter((v) => v.isAnonymous).length;
      const userViews = docViews.length - anonViews;

      const anonNavbarSearches = navbarLogs.filter((n) => n.isAnonymous).length;
      const userNavbarSearches = navbarLogs.length - anonNavbarSearches;

      // Count top search terms
      const queryCountMap: Record<string, number> = {};
      searchLogs.forEach((s) => {
        const q = (s.query || "").trim().toLowerCase();
        if (q && q.length > 1 && !q.startsWith("[")) {
          queryCountMap[q] = (queryCountMap[q] || 0) + 1;
        }
      });
      const topQueries = Object.entries(queryCountMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([query, count]) => ({ query, count }));

      // Count top viewed documents
      const docCountMap: Record<string, { title: string; filename: string; dossierName?: string; count: number }> = {};
      docViews.forEach((v) => {
        const key = v.filename || v.title;
        if (key) {
          if (!docCountMap[key]) {
            docCountMap[key] = {
              title: v.title || v.filename,
              filename: v.filename,
              dossierName: v.dossierName,
              count: 0,
            };
          }
          docCountMap[key].count += 1;
        }
      });
      const topDocuments = Object.values(docCountMap)
        .sort((a, b) => b.count - a.count)
        .slice(0, 8);

      res.json({
        totalSearches: searchLogs.length,
        searchesToday,
        anonSearches,
        userSearches,
        totalViews: docViews.length,
        viewsToday,
        anonViews,
        userViews,
        totalNavbarSearches: navbarLogs.length,
        navbarSearchesToday,
        anonNavbarSearches,
        userNavbarSearches,
        topQueries,
        topDocuments,
      });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij berekenen audit statistieken: " + err.message });
    }
  });

  // ---------------------------------------------------------
  // 16. Visitor Performance & Page Transition Diagnostics APIs
  // ---------------------------------------------------------

  // Public endpoint for browser telemetry & client-side transition monitoring
  app.post("/api/telemetry/performance-logs", (req: any, res: any) => {
    try {
      const rawIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "—";
      const ip = String(rawIp).split(",")[0].trim();
      const userAgent = String(req.headers["user-agent"] || "");
      const body = req.body;

      if (!body) {
        return res.status(400).json({ error: "Geen logdata ontvangen" });
      }

      const items = Array.isArray(body) ? body : [body];
      let recordedCount = 0;

      for (const item of items) {
        if (item && typeof item === "object") {
          recordPerformanceLog({
            ...item,
            ip,
            userAgent,
          });
          recordedCount++;
        }
      }

      res.status(200).json({ success: true, recordedCount });
    } catch (err: any) {
      console.error("[TELEMETRY] Fout bij verwerken prestatielogs:", err);
      res.status(500).json({ error: "Fout bij opslaan prestatielog" });
    }
  });

  // Admin endpoint: retrieve filtered logs & aggregate performance metrics
  app.get("/api/admin/performance-logs", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit || "500", 10)));
      const visitorId = req.query.visitorId ? String(req.query.visitorId).trim() : undefined;
      const status = req.query.status ? String(req.query.status).trim() : undefined;
      const path = req.query.path ? String(req.query.path).trim() : undefined;
      const hasErrorsOnly = req.query.hasErrorsOnly === "true" || req.query.hasErrorsOnly === "1";

      const logs = getPerformanceLogs({
        limit,
        visitorId,
        status,
        path,
        hasErrorsOnly,
      });

      const stats = getPerformanceStats();

      res.json({
        logs,
        stats,
        total: logs.length,
      });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen prestatielogs: " + err.message });
    }
  });

  // Admin endpoint: Export logs as CSV or JSON file download
  app.get("/api/admin/performance-logs/export", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const format = req.query.format === "json" ? "json" : "csv";
      const dateStr = new Date().toISOString().split("T")[0];
      const exportedData = exportPerformanceLogs(format);

      if (format === "json") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="bezoekers_laadtijden_logs_${dateStr}.json"`);
      } else {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="bezoekers_laadtijden_logs_${dateStr}.csv"`);
      }

      return res.send(exportedData);
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij exporteren prestatielogs: " + err.message });
    }
  });

  // Admin endpoint: Clear all stored performance logs
  app.delete("/api/admin/performance-logs", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const success = clearPerformanceLogs();
      res.json({ success, message: "Alle bezoeker prestatielogs zijn succesvol gewist." });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij wissen prestatielogs: " + err.message });
    }
  });

  // ---------------------------------------------------------
  // 16b. AVG-Compliant Video & Article Reach / Dwell Analytics
  // (Zero cookies, zero stored IPs, daily rotating RAM-only HMAC salt)
  // ---------------------------------------------------------
  const analyticsPingLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: realIpKeyGenerator,
    message: { error: "Te veel verzoeken" },
  });

  app.post(
    "/api/analytics/engagement",
    analyticsPingLimiter,
    express.text({ type: ["text/plain"], limit: "8kb" }),
    (req: any, res: any) => {
      try {
        let payload = req.body;
        if (typeof payload === "string") {
          try {
            payload = JSON.parse(payload);
          } catch {
            return res.status(400).json({ recorded: false, reason: "invalid_json" });
          }
        }
        if (!payload || typeof payload !== "object") {
          return res.status(400).json({ recorded: false, reason: "invalid_payload" });
        }

        const result = recordPrivacySafeEngagement(
          {
            contentType: payload.contentType,
            contentId: payload.contentId,
            visitToken: payload.visitToken,
            title: payload.title,
            memberId: payload.memberId,
            dwellSeconds: payload.dwellSeconds,
            watchSeconds: payload.watchSeconds,
            durationSeconds: payload.durationSeconds,
            progressPct: payload.progressPct,
          },
          {
            clientIp: getClientIp(req),
            userAgent: String(req.headers["user-agent"] || ""),
            dntHeader: String(req.headers["dnt"] || ""),
            gpcHeader: String(req.headers["sec-gpc"] || ""),
          }
        );

        res.setHeader("Cache-Control", "no-store");
        return res.status(200).json(result);
      } catch {
        return res.status(200).json({ recorded: false });
      }
    }
  );

  app.get("/api/admin/analytics/content", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const rawDays = String(req.query.days || "30").toLowerCase().trim();
      let rangeDays: number | "all" = 30;
      if (rawDays === "all") {
        rangeDays = "all";
      } else {
        const parsed = parseInt(rawDays, 10);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 3650) {
          rangeDays = parsed;
        }
      }

      const db = getDb();
      const report = getAdminContentAnalyticsReport(db, rangeDays);
      res.setHeader("Cache-Control", "no-store");
      return res.json(report);
    } catch (err: any) {
      return res.status(500).json({ error: "Kon bereikstatistieken niet laden: " + (err?.message || err) });
    }
  });

  app.get("/api/admin/analytics/content/export", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const rawDays = String(req.query.days || "30").toLowerCase().trim();
      const rangeDays: number | "all" =
        rawDays === "all" ? "all" : Math.max(1, Math.min(3650, parseInt(rawDays, 10) || 30));
      const db = getDb();
      const csv = exportAdminContentAnalyticsCsv(db, rangeDays);
      const dateStr = new Date().toISOString().split("T")[0];

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="bereik_videos_artikelen_${rangeDays}d_${dateStr}.csv"`
      );
      res.setHeader("Cache-Control", "no-store");
      return res.send(csv);
    } catch (err: any) {
      return res.status(500).json({ error: "Fout bij exporteren statistieken: " + (err?.message || err) });
    }
  });

  app.delete("/api/admin/analytics/content", requireAuth, requireAdmin, (_req: any, res: any) => {
    try {
      const success = clearAllContentAnalytics();
      return res.json({
        success,
        message: "Alle anonieme video- en artikelstatistieken zijn gewist.",
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Fout bij wissen statistieken: " + (err?.message || err) });
    }
  });

  // ---------------------------------------------------------
  // 17. Login Page (/login) Benefits Carousel & Image Management APIs
  // ---------------------------------------------------------
  const getNormalizedLoginPayload = (db: any) => {
    const rawBenefits =
      Array.isArray(db.loginBenefits) && db.loginBenefits.length > 0
        ? db.loginBenefits
        : DEFAULT_LOGIN_BENEFITS;
    const benefits = [...rawBenefits]
      .sort((a: any, b: any) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map((item: any, idx: number) => ({
        id: String(item.id || `benefit-${idx + 1}`),
        text: String(item.text || ""),
        icon: String(item.icon || "CheckCircle2"),
        imageUrl: String(item.imageUrl || "/assets/markt-steenwijk.jpg"),
        imageAlt: String(item.imageAlt || item.text || "Voordeel Onafhankelijk Steenwijkerland"),
        order: idx + 1,
      }));

    const customImages = Array.isArray(db.loginImages) ? db.loginImages : [];
    const settings = {
      ...DEFAULT_LOGIN_SETTINGS,
      ...(db.loginSettings && typeof db.loginSettings === "object" ? db.loginSettings : {}),
    };

    return {
      benefits,
      customImages,
      presetImages: PRESET_LOGIN_IMAGES,
      allImages: [...customImages, ...PRESET_LOGIN_IMAGES],
      settings,
    };
  };

  app.get("/api/login-benefits", (_req: any, res: any) => {
    try {
      const db = getDb();
      return res.json(getNormalizedLoginPayload(db));
    } catch (err: any) {
      return res.status(500).json({ error: "Kon login-voordelen niet ophalen: " + err.message });
    }
  });

  app.get("/api/admin/login-benefits", requireAuth, requireAdmin, (_req: any, res: any) => {
    try {
      const db = getDb();
      return res.json(getNormalizedLoginPayload(db));
    } catch (err: any) {
      return res.status(500).json({ error: "Kon login-beheerdata niet ophalen: " + err.message });
    }
  });

  // Upload a new image to the /login image library
  app.post(
    "/api/admin/login-benefits/upload-image",
    requireAuth,
    requireAdmin,
    upload.single("loginImage"),
    (req: any, res: any) => {
      try {
        if (!req.file) {
          return res.status(400).json({ error: "Geen afbeeldingsbestand ontvangen." });
        }
        const relUrl = `/uploads/login/${req.file.filename}`;
        mirrorUploadToDist(relUrl);

        const db = getDb();
        if (!Array.isArray(db.loginImages)) {
          db.loginImages = [];
        }

        const rawLabel =
          (req.body && req.body.label && String(req.body.label).trim()) ||
          path.basename(req.file.originalname, path.extname(req.file.originalname)).replace(/[-_]+/g, " ");

        const newImage = {
          id: `login-img-${Date.now()}-${Math.round(Math.random() * 1000)}`,
          url: relUrl,
          label: rawLabel || "Eigen geüploade afbeelding",
          isPreset: false,
          uploadedAt: new Date().toISOString(),
        };

        db.loginImages.unshift(newImage);
        saveDb(db);

        return res.json({
          success: true,
          image: newImage,
          ...getNormalizedLoginPayload(db),
        });
      } catch (err: any) {
        return res.status(500).json({ error: "Fout bij uploaden afbeelding: " + err.message });
      }
    }
  );

  // Delete a custom uploaded image from the /login image library
  const handleDeleteLoginImage = (req: any, res: any) => {
    try {
      const imageId = String(req.params.id || "").trim();
      const db = getDb();
      if (!Array.isArray(db.loginImages)) {
        db.loginImages = [];
      }
      db.loginImages = db.loginImages.filter((img: any) => String(img.id) !== imageId);
      saveDb(db);
      return res.json({
        success: true,
        ...getNormalizedLoginPayload(db),
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Kon afbeelding niet verwijderen: " + err.message });
    }
  };
  app.delete("/api/admin/login-benefits/images/:id", requireAuth, requireAdmin, handleDeleteLoginImage);
  app.post("/api/admin/login-benefits/images/:id/delete", requireAuth, requireAdmin, handleDeleteLoginImage);

  // Save/update full benefits list, single benefit item, or carousel settings
  const handleSaveLoginBenefits = (req: any, res: any) => {
    try {
      const db = getDb();
      const body = req.body || {};

      if (Array.isArray(body.benefits)) {
        db.loginBenefits = body.benefits.map((b: any, index: number) => ({
          id: String(b.id || `benefit-${Date.now()}-${index}`),
          text: String(b.text || "").trim(),
          icon: String(b.icon || "CheckCircle2").trim(),
          imageUrl: String(b.imageUrl || "/assets/markt-steenwijk.jpg").trim(),
          imageAlt: String(b.imageAlt || b.text || "Voordeel Onafhankelijk Steenwijkerland").trim(),
          order: typeof b.order === "number" ? b.order : index + 1,
        }));
        db.loginBenefits.sort((a: any, b: any) => (Number(a.order) || 0) - (Number(b.order) || 0));
        db.loginBenefits.forEach((b: any, idx: number) => {
          b.order = idx + 1;
        });
      }

      if (body.settings && typeof body.settings === "object") {
        db.loginSettings = {
          ...DEFAULT_LOGIN_SETTINGS,
          ...(db.loginSettings || {}),
          sectionTitle:
            body.settings.sectionTitle !== undefined
              ? String(body.settings.sectionTitle)
              : db.loginSettings?.sectionTitle || DEFAULT_LOGIN_SETTINGS.sectionTitle,
          sectionSubtitle:
            body.settings.sectionSubtitle !== undefined
              ? String(body.settings.sectionSubtitle)
              : db.loginSettings?.sectionSubtitle || DEFAULT_LOGIN_SETTINGS.sectionSubtitle,
          footerText:
            body.settings.footerText !== undefined
              ? String(body.settings.footerText)
              : db.loginSettings?.footerText || DEFAULT_LOGIN_SETTINGS.footerText,
          ctaButtonText:
            body.settings.ctaButtonText !== undefined
              ? String(body.settings.ctaButtonText)
              : db.loginSettings?.ctaButtonText || DEFAULT_LOGIN_SETTINGS.ctaButtonText,
          autoPlay:
            body.settings.autoPlay !== undefined
              ? Boolean(body.settings.autoPlay)
              : db.loginSettings?.autoPlay !== false,
          autoPlayIntervalMs: Math.max(
            2000,
            Math.min(30000, Number(body.settings.autoPlayIntervalMs) || 5000)
          ),
        };
      }

      saveDb(db);
      return res.json({
        success: true,
        ...getNormalizedLoginPayload(db),
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Kon login-instellingen niet opslaan: " + err.message });
    }
  };
  app.post("/api/admin/login-benefits", requireAuth, requireAdmin, handleSaveLoginBenefits);
  app.put("/api/admin/login-benefits", requireAuth, requireAdmin, handleSaveLoginBenefits);
  app.patch("/api/admin/login-benefits", requireAuth, requireAdmin, handleSaveLoginBenefits);

  // Reorder carousel items directly
  const handleReorderLoginBenefits = (req: any, res: any) => {
    try {
      const db = getDb();
      const { orderedIds } = req.body || {};
      if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
        return res.status(400).json({ error: "Geen geldige volgorde opgegeven." });
      }
      const current =
        Array.isArray(db.loginBenefits) && db.loginBenefits.length > 0
          ? [...db.loginBenefits]
          : [...DEFAULT_LOGIN_BENEFITS];

      const mapById = new Map(current.map((item: any) => [String(item.id), item]));
      const reordered: any[] = [];
      orderedIds.forEach((id: string) => {
        const found = mapById.get(String(id));
        if (found) {
          reordered.push(found);
          mapById.delete(String(id));
        }
      });
      // Append any remaining items that weren't in orderedIds
      for (const rem of mapById.values()) {
        reordered.push(rem);
      }

      db.loginBenefits = reordered.map((item: any, idx: number) => ({
        ...item,
        order: idx + 1,
      }));
      saveDb(db);

      return res.json({
        success: true,
        ...getNormalizedLoginPayload(db),
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Kon volgorde niet wijzigen: " + err.message });
    }
  };
  app.post("/api/admin/login-benefits/reorder", requireAuth, requireAdmin, handleReorderLoginBenefits);
  app.put("/api/admin/login-benefits/reorder", requireAuth, requireAdmin, handleReorderLoginBenefits);

  // Reset login benefits & settings to factory defaults if desired
  app.post("/api/admin/login-benefits/reset", requireAuth, requireAdmin, (_req: any, res: any) => {
    try {
      const db = getDb();
      db.loginBenefits = JSON.parse(JSON.stringify(DEFAULT_LOGIN_BENEFITS));
      db.loginSettings = JSON.parse(JSON.stringify(DEFAULT_LOGIN_SETTINGS));
      saveDb(db);
      return res.json({
        success: true,
        ...getNormalizedLoginPayload(db),
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Kon standaardwaarden niet herstellen: " + err.message });
    }
  });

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

      // Serve directly from Server-Side HTML Snapshot Cache if already rendered for this URL & snapshot version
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

      // Inject Public Site Snapshot into <head> so the first page render has 0ms data without API waterfalls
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

  // Vite middleware for development vs static production serving with SSR meta tags
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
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

    // Development SSR HTML injection for index.html
    app.get('*all', async (req, res, next) => {
      try {
        const url = req.originalUrl;
        const pathname = (req.path || url.split("?")[0] || "").toLowerCase();

        // Let actual static assets and API routes pass through to express/vite handlers
        const isStaticAsset = /\.(js|mjs|cjs|css|png|jpg|jpeg|gif|svg|ico|webp|woff2?|map|json|txt|pdf|mp4)$/i.test(pathname);
        if (pathname.startsWith("/api") || pathname.startsWith("/uploads") || pathname.startsWith("/assets") || isStaticAsset) {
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
    // Robust directory resolution that works whether running via tsx server.ts, node dist/server.cjs, or PM2/systemd from any working directory
    const possibleDistDirs = [
      path.join(process.cwd(), "dist"),
      path.resolve(__dirname), // In case server.cjs is executing from inside dist/
      path.resolve(__dirname, "dist"),
      path.resolve(__dirname, "..", "dist"),
    ];
    const distPath = possibleDistDirs.find((dir) => fs.existsSync(path.join(dir, "index.html"))) || path.join(process.cwd(), "dist");
    const indexHtmlPath = path.join(distPath, "index.html");
    let cachedIndexHtml = "";
    let cachedIndexMtime = 0;
    if (fs.existsSync(indexHtmlPath)) {
      cachedIndexHtml = fs.readFileSync(indexHtmlPath, "utf-8");
      cachedIndexMtime = fs.statSync(indexHtmlPath).mtimeMs;
      console.log(`[PRODUCTION STATIC] Statische bestanden worden geserveerd vanuit: ${distPath}`);
    } else {
      console.warn(`[PRODUCTION STATIC WAARSCHUWING] Geen index.html gevonden in ${distPath}! Voer 'npm run build' uit.`);
    }

    // Serve static assets first (js, css, images) with aggressive caching for fast Core Web Vitals & Cloudflare CDN
    app.use(express.static(distPath, {
      index: false,
      maxAge: '365d',
      setHeaders: (res, filePath) => {
        const lower = filePath.toLowerCase();
        if (lower.endsWith('sw.js') || lower.endsWith('registersw.js') || lower.endsWith('manifest.webmanifest') || lower.endsWith('manifest.json')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        } else if (filePath.includes('/assets/') || filePath.includes('/thumbnails/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
        } else if (/\.(jpg|jpeg|png|webp|svg|ico|woff2?)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=2592000, s-maxage=31536000, stale-while-revalidate=86400');
        }
      }
    }));

    // All page routes get dynamic server-side OpenGraph / SEO + Public Snapshot injection from memory
    app.get('*all', (req, res) => {
      const pathname = (req.path || req.originalUrl.split("?")[0] || "").toLowerCase();
      const isStaticAsset = /\.(js|mjs|cjs|css|png|jpg|jpeg|gif|svg|ico|webp|woff2?|map|json|txt|pdf|mp4)$/i.test(pathname);
      if (pathname.startsWith("/api") || pathname.startsWith("/uploads") || pathname.startsWith("/assets") || isStaticAsset) {
        return res.status(404).send("Bestand niet gevonden");
      }

      // Refresh cachedIndexHtml only if index.html on disk was rebuilt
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
        console.error(`[SERVER FOUT] dist/index.html niet gevonden op ${indexHtmlPath}. Heb je 'npm run build' uitgevoerd?`);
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
              <h1>⚠️ Frontend nog niet gebouwd (Geen dist/index.html)</h1>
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

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);

    // Warm up In-Memory Public Site Snapshot & pre-bake all static video thumbnails (.webp + .jpg) on disk
    (async () => {
      try {
        const bootDb = getDb();
        const snap = buildPublicSiteSnapshot(bootDb, false);
        console.log(`[SNAPSHOT CACHE] ✅ In-memory PublicSiteSnapshot (${snap.version}) gereed met ${snap.fractieleden.length} fractieleden, ${snap.videos.length} video's en ${snap.newsSummaries.length} nieuwsberichten.`);
        const bakeRes = await prebakeAllVideoThumbnails(bootDb, false);
        console.log(`[THUMBNAIL PREBAKE] ✅ ${bakeRes.count} statische videothumbnails (.webp + .jpg) gecontroleerd/vooraf gegenereerd op schijf in ${bakeRes.durationMs}ms.`);
      } catch (warmErr) {
        console.warn("[SNAPSHOT WARMUP WARNING]:", warmErr);
      }
    })();

    // Start automated 24-hour council agenda scraper for Steenwijkerland
    startDailyCouncilScraper();

    // Partner Federation initial sync + periodic 5-minute background sync
    if (getConfiguredPartners().length > 0) {
      setTimeout(() => {
        pullAllPartnerEvents()
          .then((resSync) => {
            if (resSync.totalSynced > 0) invalidatePublicSiteSnapshot();
            console.log(`[FEDERATION] Initiële sync voltooid: ${resSync.totalSynced} partner-evenementen gesynchroniseerd.`);
          })
          .catch((err) => console.warn("[FEDERATION] Initiële sync waarschuwing:", err));
      }, 4000);

      setInterval(() => {
        pullAllPartnerEvents()
          .then((resSync) => {
            if (resSync.totalSynced > 0) invalidatePublicSiteSnapshot();
          })
          .catch(() => {});
      }, 5 * 60 * 1000);
    }

    // Auto-verify and sync server documents if disk contains unindexed files asynchronously
    (async () => {
      try {
        const diskStats = countPhysicalFilesOnDisk();
        const currentMeta = getRawMetadata();
        const knownBaseNames = new Set(currentMeta.map((m) => path.basename(m.bestandsnaam).toLowerCase().trim()));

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
          console.log(`[DOCUMENTS AUTO-SYNC] Server heeft ongeïndexeerde fysieke documenten op schijf (${diskStats.totalFiles} bestanden). Automatische synchronisatie wordt gestart...`);
          const syncRes = await syncPhysicalFilesystemDocuments();
          console.log(`[DOCUMENTS AUTO-SYNC VOLTOOID]: ${syncRes.message}`);
        } else {
          console.log(`[DOCUMENTS STATUS] ${diskStats.totalFiles} bestanden op schijf, ${currentMeta.length} documenten in actieve metadata catalogus.`);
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
  });
}

startServer();
