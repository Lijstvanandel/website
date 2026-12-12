import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { persistSqlite } from "../../sqliteDatabase.js";
import {
  recordCouncilContribution,
  exportCouncilContributions,
  importCouncilContributions,
  hydrateTopicsWithContributions,
} from "../../councilContributionVault.js";
import {
  scrapeCouncilAgendas,
  clearUnassignedCouncilTopics,
  dismissTopicDiffAlert,
  dismissAllDiffAlerts,
} from "../../councilScraperService.js";
import {
  slugify,
  distributeSteenwijkerlandDossiers,
  invalidateDossierCache,
} from "../../dossierManager.js";
import { compileSupportDossierForTopic } from "../../supportDossierService.js";
import { buildCouncilTopicExportZip } from "../../topicZipExportService.js";
import { enrichTopicWithStandpunten } from "../../../lib/standpuntMatcher.js";
import { scanTopicDocumentsAndMatchStandpunten } from "../../standpuntScannerService.js";
import {
  notifyTopicAssigned,
  notifyAllDocumentsViewed,
  notifyMemberFeedbackSubmitted,
} from "../../pushService.js";
import { globalBackgroundJobQueue } from "../../backgroundJobQueue.js";
import type { ServerRouteContext } from "../../serverContext.js";
import {
  enrichTopicWithMemberData,
  getTopicMunicipality,
  resolveRequestMunicipality,
} from "./councilSharedHelpers.js";
import {
  getEffectivePartySettings,
  getStandpuntBrandingContext,
  getEffectiveOtherPartiesManifestos,
  getOtherPartiesManifestosMeta,
} from "../../partySettingsService.js";
import { scrapeNotubizCouncilAgendas } from "../../notubizCouncilAdapter.js";
import { redistributeCouncilTopicsToWijken } from "../../wijkDistributionService.js";
import { syncNotubizAgendaToDossiers } from "../../agendaDossierSyncService.js";

export function createCouncilTopicsRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    requireAuth,
    requireCouncilOrAdmin,
  } = ctx;

  // 1. Get all council agenda topics (and scraping status) - strictly isolated per municipality
  const topicsResponseCache = new Map<string, { timestamp: number; data: any }>();

  const isTopicMatchingProvider = (topic: any, provider: "ibabs" | "notubiz") => {
    const isNotubizTopic =
      topic?.source === "notubiz" || String(topic?.id || "").startsWith("notubiz-");
    return provider === "notubiz" ? isNotubizTopic : !isNotubizTopic;
  };

  const resolveCouncilDocUrl = (
    d: any,
    topic: any,
    provider: "ibabs" | "notubiz"
  ): string => {
    const isNotubizTopic =
      provider === "notubiz" ||
      topic?.source === "notubiz" ||
      String(topic?.id || "").startsWith("notubiz-");
    let docUrl = String(d?.url || d?.bestand_url || d?.fileUrl || "").trim();

    if (docUrl.startsWith("/")) {
      // Preserve locally cached files under /uploads/ or /public/ without prepending any external host
      if (docUrl.startsWith("/uploads/") || docUrl.startsWith("/public/")) {
        return docUrl;
      }
      if (!isNotubizTopic) {
        docUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl${docUrl}`;
      }
    }

    if (!docUrl && d?.id) {
      const idStr = String(d.id);
      if (isNotubizTopic || idStr.startsWith("nbdoc-")) {
        const numericId = idStr.replace(/^nbdoc-/, "");
        if (/^\d+$/.test(numericId)) {
          docUrl = `https://api.notubiz.nl/document/${numericId}/1`;
        }
      } else if (topic?.meetingId) {
        docUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl/Agenda/Document/${topic.meetingId}?documentId=${idStr}&agendaItemId=${topic.agendaItemId || ""}`;
      } else {
        docUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl/Document/LoadAgendaItemDocument/${idStr}`;
      }
    }
    return docUrl;
  };

  const getEnrichOptions = () => {
    const partySettings = getEffectivePartySettings();
    return {
      branding: getStandpuntBrandingContext(partySettings),
      otherPartiesManifestos: getEffectiveOtherPartiesManifestos(),
    };
  };

  router.get("/api/council/topics", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const partySettings = getEffectivePartySettings();
    const activeProvider = partySettings.councilProvider === "notubiz" ? "notubiz" : "ibabs";
    const activeMunicipalityName =
      activeProvider === "notubiz"
        ? partySettings.notubizMunicipalityName || partySettings.municipalityName || "Gemeente Hoogeveen"
        : partySettings.municipalityName || "Steenwijkerland";
    const rawTopics = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];

    // Always hydrate with vault contributions to guarantee git-immunity and resurrection of past contributions
    const hydratedTopics = hydrateTopicsWithContributions(rawTopics);

    // Filter agenda topics strictly by active council provider (prevents Steenwijkerland iBabs leaking into Hoogeveen NotuBiz and vice-versa)
    const scopedRawTopics = hydratedTopics.filter((t: any) => isTopicMatchingProvider(t, activeProvider));

    const otherMeta = getOtherPartiesManifestosMeta();
    const cacheKey = `${activeProvider}_${partySettings.notubizOrganisationId || "ibabs"}_${partySettings.partyName}_${partySettings.updatedAt || ""}_${otherMeta.count}_${otherMeta.updatedAt || ""}_${scopedRawTopics.length}_${(db.users || []).length}_${db.councilScrapeSummary?.lastScrapedAt || ""}`;
    const cached = topicsResponseCache.get(cacheKey);
    const now = Date.now();
    if (cached && now - cached.timestamp < 30000) {
      return res.json(cached.data);
    }

    const enrichOptions = {
      branding: getStandpuntBrandingContext(partySettings),
      otherPartiesManifestos: getEffectiveOtherPartiesManifestos(),
    };

    const topics = scopedRawTopics.map((t: any) => {
      const withMember = enrichTopicWithMemberData(t, db);
      const enriched = enrichTopicWithStandpunten(withMember, enrichOptions);

      const lightDocs = (enriched.documents || []).map((d: any) => ({
        id: String(d.id),
        title: d.title,
        url: resolveCouncilDocUrl(d, enriched, activeProvider),
        fileType: d.fileType || "PDF",
        isLateDump: Boolean(d.isLateDump),
        isNewAfterCompile: Boolean(d.isNewAfterCompile),
        firstDetectedAt: d.firstDetectedAt,
        viewedBy: (d.viewedBy || []).map((v: any) => ({ username: v.username, fullName: v.fullName })),
      }));

      return {
        id: enriched.id,
        source: enriched.source || activeProvider,
        municipality: enriched.municipality || activeMunicipalityName,
        meetingId: enriched.meetingId,
        meetingDate: enriched.meetingDate,
        meetingDateDisplay: enriched.meetingDateDisplay,
        meetingTitle: enriched.meetingTitle,
        meetingType: enriched.meetingType,
        meetingUrl: enriched.meetingUrl || enriched.sourceUrl,
        agendaItemNumber: enriched.agendaItemNumber,
        title: enriched.title,
        description: enriched.description || "",
        category: enriched.category,
        assignedTo: enriched.assignedTo,
        assignedName: enriched.assignedName,
        assignedAt: enriched.assignedAt,
        isArchived: Boolean(enriched.isArchived),
        archivedAt: enriched.archivedAt,
        sourceUrl: enriched.sourceUrl || enriched.meetingUrl,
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

    const summary = {
      ...(db.councilScrapeSummary || {
        lastScrapedAt: null,
        totalMeetingsScraped: 0,
        status: "idle",
      }),
      totalTopics: topics.length,
      bespreekstukkenCount: topics.filter((t: any) => t.category === "Oordeelvorming - bespreekstukken" && !t.isArchived).length,
      archivedCount: topics.filter((t: any) => t.isArchived).length,
      municipality: activeMunicipalityName,
      provider: activeProvider,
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
        return isCouncil;
      })
      .map((u: any) => ({
        id: u.id,
        username: u.username,
        fullName: u.fullName || u.username,
        role: u.role,
        municipality: u.municipality || activeMunicipalityName,
      }));

    const responseData = {
      provider: activeProvider,
      municipality: activeMunicipalityName,
      portalUrl:
        activeProvider === "notubiz"
          ? partySettings.notubizPortalUrl || "https://hoogeveen.raadsinformatie.nl"
          : "https://steenwijkerland.bestuurlijkeinformatie.nl",
      topics,
      summary,
      councilMembers,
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

    const partySettings = getEffectivePartySettings();
    const activeProvider = partySettings.councilProvider === "notubiz" ? "notubiz" : "ibabs";
    const withMember = enrichTopicWithMemberData(topic, db);
    const enriched = enrichTopicWithStandpunten(withMember, {
      branding: getStandpuntBrandingContext(partySettings),
      otherPartiesManifestos: getEffectiveOtherPartiesManifestos(),
    });
    if (Array.isArray(enriched.documents)) {
      enriched.documents = enriched.documents.map((d: any) => ({
        ...d,
        id: String(d.id),
        url: resolveCouncilDocUrl(d, enriched, activeProvider),
      }));
    }

    return res.json({ topic: enriched });
  });

  // 2. Trigger manual scrape on demand (Protected by Idempotent Background Job Queue)
  // Automatically routes to NotuBiz (e.g. Gemeente Hoogeveen) or iBabs (Steenwijkerland) based on Party Settings.
  router.post("/api/council/scrape-now", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const partySettings = getEffectivePartySettings();
      const useNotubiz = partySettings.councilProvider === "notubiz";
      const syncType = useNotubiz ? "COUNCIL_NOTUBIZ_SYNC" : "COUNCIL_IBABS_SYNC";
      const idempotencyKey = `${useNotubiz ? "notubiz" : "ibabs"}-scrape-${new Date().toISOString().slice(0, 13)}`;

      const runActiveSync = async (bgJobId?: string) => {
        if (useNotubiz) {
          if (bgJobId) globalBackgroundJobQueue.updateProgress(bgJobId, 25, `Ophalen vergaderingen van NotuBiz (${partySettings.notubizMunicipalityName})...`);
          const summary = await scrapeNotubizCouncilAgendas();
          topicsResponseCache.clear();
          if (bgJobId) globalBackgroundJobQueue.updateProgress(bgJobId, 100, "NotuBiz synchronisatie & wijkverdeling afgerond");
          return summary;
        }
        if (bgJobId) globalBackgroundJobQueue.updateProgress(bgJobId, 25, "Ophalen vergaderingen van iBabs...");
        const summary = await scrapeCouncilAgendas(undefined, { isManual: true });
        if (bgJobId) globalBackgroundJobQueue.updateProgress(bgJobId, 80, "Topic categorisatie & dossierverdeling...");
        try {
          await distributeSteenwijkerlandDossiers();
        } catch (dErr: any) {
          console.warn("[STEENWIJKERLAND DOSSIERVERDELING WARN]:", dErr?.message);
        }
        try {
          const db = getDb();
          redistributeCouncilTopicsToWijken(db);
          saveDb(db);
        } catch {
          // non-fatal
        }
        topicsResponseCache.clear();
        if (bgJobId) globalBackgroundJobQueue.updateProgress(bgJobId, 100, "Scraping en verdeling succesvol afgerond");
        return summary;
      };

      const { job, isDuplicate } = globalBackgroundJobQueue.enqueue(
        syncType,
        idempotencyKey,
        async (bgJob) => runActiveSync(bgJob.id),
        {
          initiatedBy: req.user?.username || "raadslid",
          initialAction: useNotubiz
            ? `Starten NotuBiz synchronisatie (${partySettings.notubizMunicipalityName})...`
            : "Starten iBabs synchronisatie...",
        }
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

      const summary = await runActiveSync();
      return res.json({
        success: true,
        message: useNotubiz
          ? `NotuBiz vergaderstukken voor ${partySettings.notubizMunicipalityName} succesvol opgehaald en over wijken/dorpen verdeeld!`
          : "Agenda's en documenten voor Steenwijkerland succesvol gescraped en verdeeld over dossiers!",
        provider: partySettings.councilProvider,
        summary,
        jobId: job.id,
      });
    } catch (err: any) {
      console.error("[RAADSPANEEL SCRAPER FOUT]", err);
      return res.status(500).json({ error: "Fout bij scrapen van vergaderstukken: " + err.message });
    }
  });

  // Dedicated Unified Dossier Synchronizer Endpoint
  router.post("/api/council/sync-dossiers", requireAuth, requireCouncilOrAdmin, async (_req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const partySettings = getEffectivePartySettings();
      if (partySettings.councilProvider === "notubiz") {
        const db = getDb();
        const wijkRes = redistributeCouncilTopicsToWijken(db, { activeProvider: "notubiz" });
        saveDb(db);
        const dossierRes = await syncNotubizAgendaToDossiers({ pdfExtractBudget: 8 });
        return res.json({
          success: true,
          message: `Succesvol gesynchroniseerd: ${wijkRes.topicsMatched} van ${wijkRes.topicsProcessed} raadsonderwerpen (${wijkRes.totalLinksCreated} wijkkoppelingen, +${dossierRes.newDocsAdded} dossierstukken) verdeeld over wijken en dorpen van ${partySettings.municipalityName}!`,
          municipality: partySettings.municipalityName,
          result: { ...wijkRes, dossierSync: dossierRes },
        });
      }
      const distResult = await distributeSteenwijkerlandDossiers();
      const db = getDb();
      redistributeCouncilTopicsToWijken(db);
      saveDb(db);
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
      const partySettings = getEffectivePartySettings();
      const activeProvider = partySettings.councilProvider === "notubiz" ? "notubiz" : "ibabs";
      const summary =
        activeProvider === "notubiz"
          ? await scrapeNotubizCouncilAgendas()
          : await scrapeCouncilAgendas(undefined, { isManual: true });
      topicsResponseCache.clear();
      const db = getDb();
      const scopedTopics = (Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : []).filter(
        (t: any) => isTopicMatchingProvider(t, activeProvider)
      );
      const topicsWithDumps = scopedTopics.filter((t: any) => t.hasRecentDump || t.hasDocumentDiff);

      return res.json({
        success: true,
        message:
          topicsWithDumps.length > 0
            ? `Diff-check voltooid! ${topicsWithDumps.length} agendapunt(en) met recente updates of 'vrijdagmiddag-dumps' gevonden.`
            : `Diff-check voltooid: Alle raadsstukken voor ${partySettings.municipalityName} zijn 100% up-to-date. Geen nieuwe dumps gedetecteerd.`,
        summary,
        topicsWithDumpsCount: topicsWithDumps.length,
        topics: scopedTopics,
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
    topicsResponseCache.clear();
    const db = getDb();
    const enriched = enrichTopicWithStandpunten(enrichTopicWithMemberData(updated, db), getEnrichOptions());
    return res.json({ success: true, topic: enriched });
  });

  // 2a-4. Dismiss all diff alerts (strictly scoped to active provider)
  router.post("/api/council/dismiss-all-diffs", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const partySettings = getEffectivePartySettings();
    const activeProvider = partySettings.councilProvider === "notubiz" ? "notubiz" : "ibabs";
    const count = dismissAllDiffAlerts(req.user?.username || req.user?.fullName);
    topicsResponseCache.clear();
    const db = getDb();
    const rawTopics = Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : [];
    const scopedTopics = rawTopics.filter((t: any) => isTopicMatchingProvider(t, activeProvider));
    const enrichOptions = getEnrichOptions();
    const topics = scopedTopics.map((t: any) => {
      const withMember = enrichTopicWithMemberData(t, db);
      return enrichTopicWithStandpunten(withMember, enrichOptions);
    });
    return res.json({ success: true, updatedCount: count, topics });
  });

  // 2b. Clear unassigned scraper topics for the active council provider (preserves assigned topics, notes & other provider)
  router.post("/api/council/clear-unassigned", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const partySettings = getEffectivePartySettings();
      const activeProvider = partySettings.councilProvider === "notubiz" ? "notubiz" : "ibabs";
      const result = clearUnassignedCouncilTopics(activeProvider);
      topicsResponseCache.clear();
      const db = getDb();
      const scopedTopics = (Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : []).filter(
        (t: any) => isTopicMatchingProvider(t, activeProvider)
      );
      return res.json({
        success: true,
        removedCount: result.removedCount,
        remainingCount: result.remainingCount,
        topics: scopedTopics,
        summary: db.councilScrapeSummary,
        message: `${result.removedCount} onverdeelde onderwerpen van ${partySettings.municipalityName} gewist. ${result.remainingCount} toegewezen/actieve onderwerpen behouden.`,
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
    topicsResponseCache.clear();

    const enriched = enrichTopicWithStandpunten(enrichTopicWithMemberData(topic, db), getEnrichOptions());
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
    topicsResponseCache.clear();

    const enriched = enrichTopicWithStandpunten(enrichTopicWithMemberData(topic, db), getEnrichOptions());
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
    const partySettings = getEffectivePartySettings();
    const activeProvider = partySettings.councilProvider === "notubiz" ? "notubiz" : "ibabs";
    const allTopics = (Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics : []).filter(
      (t: any) => isTopicMatchingProvider(t, activeProvider)
    );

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
    const enrichOptions = getEnrichOptions();
    if (standpuntSummary) {
      topic.standpuntSummary = standpuntSummary;
    } else {
      const enriched = enrichTopicWithStandpunten(topic, enrichOptions);
      topic.standpuntSummary = enriched.standpuntSummary;
    }

    saveDb(db);
    topicsResponseCache.clear();
    return res.json({
      success: true,
      topic: enrichTopicWithStandpunten(enrichTopicWithMemberData(topic, db), enrichOptions),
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


  return router;
}
