import express from "express";
import path from "path";
import fs from "fs";
import rateLimit from "express-rate-limit";
import { getClientIp } from "../antiSpamService.js";
import { resolveRequestMunicipality } from "./council/councilSharedHelpers.js";
import { getFeatureFlags } from "../featureFlags.js";
import {
  recordCouncilSearchLog,
  recordNavbarSearchLog,
  recordCouncilDocumentView,
  getCouncilSearchLogs,
  getNavbarSearchLogs,
  getCouncilDocumentViews,
  clearCouncilSearchLogs,
  clearNavbarSearchLogs,
  clearCouncilDocumentViews,
} from "../sqliteDatabase.js";
import { executeCouncilSearch } from "../councilSearchService.js";
import {
  startActiveProvinceSync,
  cancelActiveProvinceSync,
  getActiveProvinceSyncStatus,
  getSavedActiveProvinceDocuments,
  getActiveProvinceCsvPath,
  redistributeActiveProvincialDocumentsToWijken,
} from "../provincialScraperService.js";
import { getEffectivePartySettings } from "../partySettingsService.js";
import {
  startWaterschapSync,
  cancelWaterschapSync,
  getWaterschapSyncStatus,
  getSavedWaterschapDocuments,
  saveWaterschapMetadata,
} from "../waterschapService.js";
import type { ServerRouteContext } from "../serverContext.js";

export function createCouncilArchiveAuditRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    requireAuth,
    requireAdmin,
    requireCouncilOrAdmin,
    optionalAuth,
    requireCouncilAuditEnabled,
    realIpKeyGenerator,
  } = ctx;

  const auditLogLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Te veel audit-verzoeken in korte tijd.", code: "RATE_LIMIT_EXCEEDED" },
  });

  // 10. High-speed exact full-text Meilisearch across dossiers and documents
  router.get("/api/council/search", optionalAuth, async (req: any, res: any) => {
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
            ip: getClientIp(req),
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
  router.post("/api/council/audit/search", auditLogLimiter, optionalAuth, (req: any, res: any) => {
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
      recordCouncilSearchLog({
        query: trimmedQ.slice(0, 300),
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
        ip: getClientIp(req),
        userAgent: req.headers["user-agent"] || "",
      });
      res.json({ success: true });
    } catch (err: any) {
      console.error("[COUNCIL SEARCH LOG ERROR]:", err);
      res.status(500).json({ error: "Kon zoekopdracht niet registreren" });
    }
  });

  // 10c. Record global navbar search query (news, standpunten, agenda audit log)
  router.post("/api/navbar/audit/search", auditLogLimiter, optionalAuth, (req: any, res: any) => {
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
      recordNavbarSearchLog({
        query: trimmedQ.slice(0, 300),
        userId: user?.id ? String(user.id) : null,
        userName: user?.fullName || user?.name || user?.username || "Anonieme Bezoeker",
        userEmail: user?.email || null,
        userRole: user?.role || "Bezoeker (Niet ingelogd)",
        isAnonymous: !user,
        resultsCount: Number(resultsCount ?? 0),
        countsBreakdown: countsBreakdown || null,
        activeTab: String(activeTab || "all"),
        source: String(source || "navbar"),
        ip: getClientIp(req),
        userAgent: req.headers["user-agent"] || "",
      });
      res.json({ success: true });
    } catch (err: any) {
      console.error("[NAVBAR SEARCH LOG ERROR]:", err);
      res.status(500).json({ error: "Kon navbar zoekopdracht niet registreren" });
    }
  });

  // 11. Record council document view (audit log)
  router.post("/api/council/audit/document-view", auditLogLimiter, optionalAuth, (req: any, res: any) => {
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
      recordCouncilDocumentView({
        filename: finalFilename.slice(0, 300),
        title: String(title || documentTitle || finalFilename).trim().slice(0, 300),
        dossierName: dossierName ? String(dossierName).trim().slice(0, 200) : undefined,
        documentId: documentId ? String(documentId).slice(0, 120) : null,
        userId: user?.id ? String(user.id) : null,
        userName: user?.fullName || user?.name || user?.username || "Anoniem",
        userEmail: user?.email || null,
        userRole: user?.role || "Gast / Bezoeker",
        isAnonymous: !user,
        source: source ? String(source) : "viewer",
        ip: getClientIp(req),
        userAgent: req.headers["user-agent"] || "",
      });
      res.json({ success: true });
    } catch (err: any) {
      console.error("[COUNCIL DOCUMENT VIEW LOG ERROR]:", err);
      res.status(500).json({ error: "Kon documentweergave niet registreren" });
    }
  });

  // 12. Council preferences: get and persist personal pagination and sorting preferences
  router.get("/api/council/preferences", optionalAuth, (req: any, res: any) => {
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

  router.post("/api/council/preferences", optionalAuth, (req: any, res: any) => {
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
  // 12B. Provinciale Scraper (Drents Parlement GO. vergaderen / Overijssel NotuBiz)
  // Both /api/council/province/* and backward-compatible /api/council/overijssel/* are supported.
  // ==========================================
  const handleStartProvinceSync = async (req: any, res: any) => {
    try {
      const { years, forceRescan } = req.body || {};
      const settings = getEffectivePartySettings();
      const status = await startActiveProvinceSync({ years, forceRescan });
      res.json({
        success: true,
        message: `Synchronisatie Provincie ${settings.provinceName} gestart`,
        status,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij starten provinciale synchronisatie" });
    }
  };

  const handleCancelProvinceSync = (_req: any, res: any) => {
    try {
      const cancelled = cancelActiveProvinceSync();
      res.json({ success: true, cancelled, message: "Provinciale synchronisatie geannuleerd" });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij annuleren" });
    }
  };

  const handleGetProvinceSyncStatus = (_req: any, res: any) => {
    try {
      const status = getActiveProvinceSyncStatus();
      res.json({ success: true, status });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij ophalen status" });
    }
  };

  const handleGetProvinceCsv = (_req: any, res: any) => {
    try {
      const { path: targetPath, filename } = getActiveProvinceCsvPath();
      if (!targetPath || !fs.existsSync(targetPath)) {
        return res.status(404).json({ error: "CSV-bestand nog niet gegenereerd. Start eerst de synchronisatie." });
      }
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      const stream = fs.createReadStream(targetPath);
      stream.pipe(res);
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij downloaden CSV: " + err.message });
    }
  };

  const handleGetProvinceDocuments = (req: any, res: any) => {
    try {
      const settings = getEffectivePartySettings();
      const docs = getSavedActiveProvinceDocuments();
      const { scope, query, year, wijk } = req.query;

      let filtered = docs;
      if (scope && scope !== "all") {
        const sStr = String(scope);
        if (sStr === "local") {
          filtered = filtered.filter((d) => d.scope.startsWith("Lokaal -") && !d.scope.includes("Externe"));
        } else if (sStr === "extern") {
          filtered = filtered.filter((d) => !d.opslaan || d.scope.includes("Externe"));
        } else {
          filtered = filtered.filter((d) => d.scope === sStr);
        }
      }
      if (year && year !== "all") {
        filtered = filtered.filter((d) => d.datum && d.datum.startsWith(String(year)));
      }
      if (wijk && wijk !== "all") {
        const wLower = String(wijk).toLowerCase();
        filtered = filtered.filter(
          (d) =>
            (Array.isArray(d.wijkSlugs) && d.wijkSlugs.some((s) => s.toLowerCase() === wLower)) ||
            String(d.wijk_of_kern || "").toLowerCase().includes(wLower)
        );
      }
      if (query && typeof query === "string") {
        const qLower = query.toLowerCase();
        filtered = filtered.filter(
          (d) =>
            (d.titel || "").toLowerCase().includes(qLower) ||
            (d.meeting_titel || "").toLowerCase().includes(qLower) ||
            (d.gremium_naam || "").toLowerCase().includes(qLower) ||
            (d.reden || "").toLowerCase().includes(qLower) ||
            (d.wijk_of_kern || "").toLowerCase().includes(qLower)
        );
      }

      res.json({
        provinceName: settings.provinceName,
        provinceProvider: settings.provinceProvider,
        municipalityName: settings.municipalityName,
        total: filtered.length,
        allTotal: docs.length,
        documents: filtered,
      });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij ophalen provinciale documenten: " + err.message });
    }
  };

  const handleRedistributeProvinceWijken = async (_req: any, res: any) => {
    try {
      const result = await redistributeActiveProvincialDocumentsToWijken();
      res.json({
        success: true,
        message: `${result.documentsMatched} van ${result.documentsProcessed} provinciale stukken (${result.provinceName}) gekoppeld aan wijken en kernen (${result.totalLinksCreated} koppelingen).`,
        result,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij verdelen provinciale stukken over wijken" });
    }
  };

  router.post("/api/council/province/start-sync", requireAuth, requireCouncilOrAdmin, handleStartProvinceSync);
  router.post("/api/council/province/cancel-sync", requireAuth, requireCouncilOrAdmin, handleCancelProvinceSync);
  router.get("/api/council/province/sync-status", requireAuth, requireCouncilOrAdmin, handleGetProvinceSyncStatus);
  router.get("/api/council/province/metadata.csv", optionalAuth, handleGetProvinceCsv);
  router.get("/api/council/province/documents", optionalAuth, handleGetProvinceDocuments);
  router.post("/api/council/province/redistribute-wijken", requireAuth, requireCouncilOrAdmin, handleRedistributeProvinceWijken);

  // Backward-compatible Overijssel aliases
  router.post("/api/council/overijssel/start-sync", requireAuth, requireCouncilOrAdmin, handleStartProvinceSync);
  router.post("/api/council/overijssel/cancel-sync", requireAuth, requireCouncilOrAdmin, handleCancelProvinceSync);
  router.get("/api/council/overijssel/sync-status", requireAuth, requireCouncilOrAdmin, handleGetProvinceSyncStatus);
  router.get("/api/council/overijssel/metadata.csv", optionalAuth, handleGetProvinceCsv);
  router.get("/api/council/overijssel/documents", optionalAuth, handleGetProvinceDocuments);

  // Waterschap Drents Overijsselse Delta Scraper API Endpoints
  router.post("/api/council/waterschap/start-sync", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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

  router.post("/api/council/waterschap/cancel-sync", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      cancelWaterschapSync();
      res.json({ success: true, message: "Waterschap synchronisatie geannuleerd" });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij annuleren" });
    }
  });

  router.get("/api/council/waterschap/sync-status", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const status = getWaterschapSyncStatus();
      res.json(status);
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Fout bij ophalen status" });
    }
  });

  router.get("/api/council/waterschap/metadata.csv", optionalAuth, (req: any, res: any) => {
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

  router.get("/api/council/waterschap/documents", optionalAuth, (req: any, res: any) => {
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

  router.get("/api/admin/council-audit/search-logs", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetCouncilSearchLogs);
  router.get("/api/admin/council-audit/searches", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetCouncilSearchLogs);

  const handleDeleteCouncilSearchLogs = (req: any, res: any) => {
    try {
      clearCouncilSearchLogs();
      res.json({ success: true, message: "Zoeklogs succesvol gewist" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij wissen zoeklogs: " + err.message });
    }
  };

  router.delete("/api/admin/council-audit/search-logs", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilSearchLogs);
  router.delete("/api/admin/council-audit/search-logs/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilSearchLogs);
  router.delete("/api/admin/council-audit/searches", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilSearchLogs);
  router.delete("/api/admin/council-audit/searches/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilSearchLogs);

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

  router.get("/api/admin/council-audit/navbar-search-logs", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetNavbarSearchLogs);
  router.get("/api/admin/council-audit/navbar-searches", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetNavbarSearchLogs);

  const handleDeleteNavbarSearchLogs = (req: any, res: any) => {
    try {
      clearNavbarSearchLogs();
      res.json({ success: true, message: "Navbar zoeklogs succesvol gewist" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij wissen navbar zoeklogs: " + err.message });
    }
  };

  router.delete("/api/admin/council-audit/navbar-search-logs", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteNavbarSearchLogs);
  router.delete("/api/admin/council-audit/navbar-search-logs/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteNavbarSearchLogs);
  router.delete("/api/admin/council-audit/navbar-searches", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteNavbarSearchLogs);
  router.delete("/api/admin/council-audit/navbar-searches/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteNavbarSearchLogs);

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

  router.get("/api/admin/council-audit/document-views", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetCouncilDocumentViews);
  router.get("/api/admin/council-audit/views", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, handleGetCouncilDocumentViews);

  const handleDeleteCouncilDocumentViews = (req: any, res: any) => {
    try {
      clearCouncilDocumentViews();
      res.json({ success: true, message: "Documentweergavelogs succesvol gewist" });
    } catch (err: any) {
      res.status(500).json({ error: "Fout bij wissen documentlogs: " + err.message });
    }
  };

  router.delete("/api/admin/council-audit/document-views", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilDocumentViews);
  router.delete("/api/admin/council-audit/document-views/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilDocumentViews);
  router.delete("/api/admin/council-audit/views", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilDocumentViews);
  router.delete("/api/admin/council-audit/views/clear", requireCouncilAuditEnabled, requireAuth, requireAdmin, handleDeleteCouncilDocumentViews);

  // 15. Admin Audit: Aggregated statistics
  router.get("/api/admin/council-audit/stats", requireCouncilAuditEnabled, requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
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

  return router;
}
