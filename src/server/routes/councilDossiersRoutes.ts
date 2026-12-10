import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import AdmZip from "adm-zip";
import { getClientIp } from "../antiSpamService.js";
import {
  persistSqlite,
  getUserDocumentFavorites,
  toggleUserDocumentFavorite,
  recordCouncilDocumentView,
} from "../sqliteDatabase.js";
import {
  recordCouncilContribution,
  exportCouncilContributions,
  importCouncilContributions,
} from "../councilContributionVault.js";
import { normalizeSubdossier, WIJKEN_KERNEN_LIST } from "../taxonomyClassifier.js";
import { indexUploadedFile } from "../documentTextExtractor.js";
import {
  scrapeCouncilAgendas,
  clearUnassignedCouncilTopics,
  dismissTopicDiffAlert,
  dismissAllDiffAlerts,
} from "../councilScraperService.js";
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
} from "../dossierManager.js";
import {
  compileSupportDossierForTopic,
  resolveCouncilDocumentUrlByName,
} from "../supportDossierService.js";
import { buildCouncilTopicExportZip } from "../topicZipExportService.js";
import {
  runBulkClassification,
  startBulkClassificationInBackground,
  getBulkClassificationStatus,
  cancelBulkClassification,
  getDeadLetterQueue,
  getTotalDeadLetterCount,
  clearDeadLetterQueue,
  importExecutionLogText,
} from "../bulkClassificationService.js";
import { enrichTopicWithStandpunten } from "../../lib/standpuntMatcher.js";
import { scanTopicDocumentsAndMatchStandpunten } from "../standpuntScannerService.js";
import {
  notifyTopicAssigned,
  notifyAllDocumentsViewed,
  notifyMemberFeedbackSubmitted,
} from "../pushService.js";
import {
  startMissingFilesRepair,
  cancelMissingFilesRepair,
  getMissingFilesRepairStatus,
  repairSingleMissingFile,
} from "../missingFilesRepairService.js";
import {
  syncSteenwijkerlandToezeggingen,
  queryToezeggingen,
  getSingleToezegging,
  getToezeggingenStats,
} from "../toezeggingenService.js";
import { globalBackgroundJobQueue } from "../backgroundJobQueue.js";
import { getFeatureFlags } from "../featureFlags.js";
import { getConfidentialDocumentFilenames, canAccessConfidentialDocuments } from "./documentRoutes.js";
import type { ServerRouteContext } from "../serverContext.js";

export function createCouncilDossiersRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    upload,
    uploadDossierDocs,
    uploadDossierThumbnail,
    uploadResearchFile,
    uploadChunkMulter,
    syncFileAcrossUploadDirs,
    requireAuth,
    requireCouncilOrAdmin,
    optionalAuth,
  } = ctx;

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

  router.get("/api/council/topics", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.get("/api/council/members", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.get("/api/council/topics/:topicId", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.post("/api/council/scrape-now", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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
  router.post("/api/council/sync-dossiers", requireAuth, requireCouncilOrAdmin, async (_req: any, res: any) => {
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


  // 2a-2. Manual Diff-Check trigger (Watchdog on demand)
  router.post("/api/council/diff-check-now", requireAuth, requireCouncilOrAdmin, async (_req: any, res: any) => {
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
  router.post("/api/council/topics/:topicId/dismiss-diff", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.post("/api/council/dismiss-all-diffs", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.post("/api/council/clear-unassigned", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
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
  router.patch("/api/council/topics/:topicId/assign", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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
  router.post("/api/council/topics/:topicId/park", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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
  router.post("/api/council/topics/:topicId/unpark", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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
  router.post("/api/council/topics/:topicId/documents/:docId/view", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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
  router.patch("/api/council/topics/:topicId/contributions", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.get("/api/council/contributions/export", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.post("/api/council/contributions/sync-from-client", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.get("/api/council/member-topics", requireAuth, (req: any, res: any) => {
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
          // Only show member's own submitted feedback notes (immutable userId check with legacy username fallback)
          myFeedback: (enriched.notes || []).filter((n: any) =>
            n.source === "ledenfeedback" &&
            (n.authorUserId ? String(n.authorUserId) === String(req.user.id) : n.authorUsername === req.user.username)
          )
        };
      });

    // Collect all contributions submitted by this member across both active and archived topics
    const myContributions = allTopics
      .flatMap((t: any) => {
        const enriched = enrichTopicWithMemberData(t, db);
        const ownNotes = (enriched.notes || []).filter(
          (n: any) =>
            n.source === "ledenfeedback" &&
            (n.authorUserId ? String(n.authorUserId) === String(req.user.id) : n.authorUsername === req.user.username)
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

  // 4d. Member Dashboard: Post Feedback / Input on a Council Topic (paid members only, sanitized response)
  router.post("/api/council/topics/:topicId/member-feedback", requireAuth, async (req: any, res: any) => {
    const user = req.user;
    const isPaidMember =
      user?.role === "admin" ||
      user?.role === "raadslid" ||
      user?.role === "bestuur" ||
      user?.role === "secretaris" ||
      user?.role === "penningmeester" ||
      user?.billingStatus === "paid" ||
      user?.billingStatus === "exempt";

    if (!isPaidMember) {
      return res.status(403).json({
        error: "Inbreng op raadstukken is uitsluitend beschikbaar voor actieve leden met voldane contributie.",
      });
    }

    const { topicId } = req.params;
    const { feedback, documentId, documentTitle } = req.body || {};

    if (!feedback || typeof feedback !== "string" || !feedback.trim()) {
      return res.status(400).json({ error: "Inbreng of feedback mag niet leeg zijn." });
    }
    if (feedback.trim().length > 4000) {
      return res.status(400).json({ error: "Inbreng mag maximaal 4000 tekens bevatten." });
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
      authorUserId: String(req.user.id),
      authorUsername: req.user.username,
      authorName: memberName,
      memberEmail: req.user.email || null,
      documentId: documentId || null,
      documentTitle: documentTitle || null,
      note: feedback.trim(),
      source: "ledenfeedback",
      createdAt: new Date().toISOString(),
    };

    topic.notes.push(newFeedbackNote);
    saveDb(db);
    recordCouncilContribution(topic);
    persistSqlite();

    // Send push notification to assigned council member & fractie admins
    try {
      await notifyMemberFeedbackSubmitted(
        db,
        topic,
        { id: req.user.id, username: req.user.username, fullName: memberName },
        feedback.trim(),
        saveDb
      );
    } catch (pushErr: any) {
      console.warn("[PUSH NOTIFICATIE FOUT LEDENFEEDBACK]:", pushErr?.message);
    }

    // Never return raw topic.notes containing other members' email addresses or internal fractie strategy notes
    return res.json({
      success: true,
      topic: {
        id: topic.id,
        title: topic.title,
        myFeedback: topic.notes.filter(
          (n: any) =>
            n.source === "ledenfeedback" &&
            (n.authorUserId ? String(n.authorUserId) === String(req.user.id) : n.authorUsername === req.user.username)
        ),
      },
      feedback: newFeedbackNote,
      message: "Uw inbreng is direct doorgestuurd naar de fractie!",
    });
  });

  // 5. Add note to a topic or document
  router.post("/api/council/topics/:topicId/notes", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
      authorUserId: String(req.user.id),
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
  router.delete("/api/council/topics/:topicId/notes/:noteId", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
    // Only note author (by immutable ID or legacy username) or admin can delete
    const isNoteOwner = note.authorUserId
      ? String(note.authorUserId) === String(req.user.id)
      : note.authorUsername === req.user.username;
    if (!isNoteOwner && req.user.role !== "admin") {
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
  router.post("/api/council/topics/:topicId/compile-dossier", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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
  router.get("/api/council/topics/:topicId/support-dossier", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.delete("/api/council/topics/:topicId/support-dossier", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.get("/api/council/topics/:topicId/export-zip", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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
  router.patch("/api/council/topics/:topicId/standpunten", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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

  router.post("/api/council/topics/:topicId/standpunten/ai-analyze", requireAuth, requireCouncilOrAdmin, handleScanTopicStandpunten);
  router.post("/api/council/topics/:topicId/standpunten/scan-documents", requireAuth, requireCouncilOrAdmin, handleScanTopicStandpunten);

  // -------------------------------------------------------------
  // WRITTEN QUESTIONS & DOSSIER BUILDER (ART. 41 RvO)
  // -------------------------------------------------------------
  router.get("/api/council/written-questions", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const dossiers = Array.isArray(db.writtenQuestionDossiers) ? db.writtenQuestionDossiers : [];
    return res.json({ dossiers });
  });

  router.post("/api/council/written-questions", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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

  router.delete("/api/council/written-questions/:id", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const { id } = req.params;
    const db = getDb();
    if (!Array.isArray(db.writtenQuestionDossiers)) {
      db.writtenQuestionDossiers = [];
    }

    db.writtenQuestionDossiers = db.writtenQuestionDossiers.filter((d: any) => d.id !== id);
    saveDb(db);
    return res.json({ success: true, message: "Dossier verwijderd" });
  });

  router.post("/api/council/written-questions/upload-attachment", requireAuth, requireCouncilOrAdmin, upload.single("file"), (req: any, res: any) => {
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
  router.get("/api/council/toezeggingen", optionalAuth, async (req: any, res: any) => {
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

  router.get("/api/council/toezeggingen/stats", optionalAuth, (_req: any, res: any) => {
    try {
      const stats = getToezeggingenStats("steenwijkerland");
      res.json(stats);
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen toezeggingen statistieken" });
    }
  });

  router.get("/api/council/toezeggingen/:rowId", optionalAuth, async (req: any, res: any) => {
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

  router.post("/api/council/toezeggingen/sync", requireAuth, requireCouncilOrAdmin, async (_req: any, res: any) => {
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
  router.get("/api/council/research", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const targetMunicipality = resolveRequestMunicipality(req);
    const rawItems = Array.isArray(db.councilResearchItems) ? db.councilResearchItems : [];
    const items = rawItems.filter((r: any) => {
      const muni = r.municipality || "steenwijkerland";
      return muni === targetMunicipality;
    });
    return res.json({ items, municipality: targetMunicipality });
  });

  router.post("/api/council/research", requireAuth, requireCouncilOrAdmin, uploadResearchFile.single("file"), (req: any, res: any) => {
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

  router.put("/api/council/research/:id", requireAuth, requireCouncilOrAdmin, uploadResearchFile.single("file"), (req: any, res: any) => {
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

  router.delete("/api/council/research/:id", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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

  router.post("/api/council/research/:id/comments", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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

  router.delete("/api/council/research/:id/comments/:commentId", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.get("/api/council/document-proxy", optionalAuth, async (req: any, res: any) => {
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
            ip: getClientIp(req),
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
  router.get("/api/council/dossiers", optionalAuth, (req: any, res: any) => {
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
            ip: getClientIp(req),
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
  router.get("/api/council/catalog/all-documents", optionalAuth, (_req: any, res: any) => {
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

  router.get("/api/council/dossiers/missing-files", requireAuth, requireCouncilOrAdmin, handleMissingDocumentsRoute);
  router.get("/api/council/missing-documents", requireAuth, requireCouncilOrAdmin, handleMissingDocumentsRoute);

  // Trigger automated scraper download for missing files (strictly council/admin)
  router.post("/api/council/dossiers/repair-missing-files", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    try {
      const { files } = req.body || {};
      const result = await startMissingFilesRepair(Array.isArray(files) ? files : undefined);
      res.json(result);
    } catch (err: any) {
      console.error("[REPAIR MISSING FILES START ERROR]:", err);
      res.status(500).json({ error: "Fout bij starten herstelproces: " + err.message });
    }
  });

  // Get current status of scraper missing files repair (strictly council/admin)
  router.get("/api/council/dossiers/repair-missing-files/status", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    try {
      const status = getMissingFilesRepairStatus();
      res.json(status);
    } catch (err: any) {
      console.error("[REPAIR MISSING FILES STATUS ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen herstelstatus: " + err.message });
    }
  });

  // Cancel running missing files repair (strictly council/admin)
  router.post("/api/council/dossiers/repair-missing-files/cancel", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    try {
      const cancelled = cancelMissingFilesRepair();
      res.json({ success: cancelled, message: cancelled ? "Proces geannuleerd" : "Geen actief proces" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij annuleren: " + err.message });
    }
  });

  // Repair single missing document on demand (strictly council/admin)
  router.post("/api/council/dossiers/repair-single-file", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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
  router.get("/api/council/dossiers/:slug", optionalAuth, (req: any, res: any) => {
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
  router.post("/api/council/dossiers", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.put("/api/council/dossiers/:slug", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.delete("/api/council/dossiers/:slug", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.put("/api/council/dossiers/:slug/subdossiers/:subSlug", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.post("/api/council/dossiers/:slug/subdossiers", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.post("/api/council/dossiers/:slug/distribute-documents", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.delete("/api/council/dossiers/:slug/subdossiers/:subSlug", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.post("/api/council/classify-bulk-documents", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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

  router.get("/api/council/classify-bulk-status", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    try {
      const status = getBulkClassificationStatus();
      res.json(status);
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen status: " + err.message });
    }
  });

  router.post("/api/council/classify-bulk-cancel", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    try {
      cancelBulkClassification();
      res.json({ success: true, message: "Proces geannuleerd" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij annuleren: " + err.message });
    }
  });

  // Dead Letter Queue (DLQ) endpoints for audit and triage of failed classifications
  router.get("/api/council/classify-dlq", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const items = getDeadLetterQueue();
      const totalCount = getTotalDeadLetterCount();
      res.json({ success: true, count: totalCount, inMemoryCount: items.length, items });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen DLQ: " + err.message });
    }
  });

  router.post("/api/council/classify-dlq/clear", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      clearDeadLetterQueue();
      res.json({ success: true, message: "Dead Letter Queue succesvol gewist" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij wissen DLQ: " + err.message });
    }
  });

  // 5C. Import & Sync external execution log (e.g. herstructurering_uitvoeringslog_*.txt)
  router.post(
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
  router.post(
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
  router.put(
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
  router.delete(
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
  router.post(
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
  router.post(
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
  router.post(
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
  router.post(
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
  router.get("/api/council/network-graph", optionalAuth, (req: any, res: any) => {
    try {
      const graph = getRawNetworkGraph();
      res.json(graph);
    } catch (err: any) {
      console.error("[COUNCIL NETWORK GRAPH ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen netwerkgrafiek: " + err.message });
    }
  });

  // 7. Upload & update metadata CSV/JSON or network_graph.json
  router.post(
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
  router.post(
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
  router.get("/api/council/filesystem-scan-status", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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
  router.get(["/api/council/metadata.csv", "/api/council/metadata/download"], optionalAuth, (_req: any, res: any) => {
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

  // Download CSV of ONLY unprocessed / DLQ files (restricted to council/admin)
  router.get(["/api/council/metadata/unprocessed.csv"], requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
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

  // Download CSV of ONLY successfully AI-processed files (restricted to council/admin)
  router.get(["/api/council/metadata/processed.csv"], requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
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

  // Download complete restructuring execution log (restricted to council/admin)
  router.get(["/api/council/classification-log/download", "/api/council/classification-log.txt"], requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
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
  router.get("/api/council/documents/favorites", requireAuth, (req: any, res: any) => {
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
  router.post("/api/council/documents/favorites/toggle", requireAuth, (req: any, res: any) => {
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

  return router;
}
