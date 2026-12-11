import express from "express";
import path from "path";
import fs from "fs";
import { getClientIp } from "../../antiSpamService.js";
import { recordCouncilSearchLog } from "../../sqliteDatabase.js";
import { normalizeSubdossier, WIJKEN_KERNEN_LIST } from "../../taxonomyClassifier.js";
import { indexUploadedFile } from "../../documentTextExtractor.js";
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
  processUploadedCouncilDocuments,
  getMissingCouncilDocuments,
  generateMissingDocumentsCsv,
  getSubdossierThumbnail,
  getMetadataVersion,
  countPhysicalFilesOnDisk,
  getRawMetadata,
  getScraperSourceBreakdown,
} from "../../dossierManager.js";
import {
  startBulkClassificationInBackground,
  getBulkClassificationStatus,
  cancelBulkClassification,
  getDeadLetterQueue,
  getTotalDeadLetterCount,
  clearDeadLetterQueue,
  importExecutionLogText,
} from "../../bulkClassificationService.js";
import {
  startMissingFilesRepair,
  cancelMissingFilesRepair,
  getMissingFilesRepairStatus,
  repairSingleMissingFile,
} from "../../missingFilesRepairService.js";
import { LEGACY_SLUG_MAP } from "../../../data/defaultWijken.js";
import { HOOGEVEEN_WIJKEN_PRESET, HOOGEVEEN_LEGACY_SLUG_MAP } from "../../../data/hoogeveenMapData.js";
import { getEffectiveWijkKeywords } from "../../wijkDistributionService.js";
import { getEffectivePartySettings } from "../../partySettingsService.js";
import { validateUploadedFileOnDisk, looksLikeSvgOrHtml } from "../../uploadValidation.js";
import type { ServerRouteContext } from "../../serverContext.js";
import {
  getTopicMunicipality,
  resolveRequestMunicipality,
} from "./councilSharedHelpers.js";

function validateCouncilBulkFile(filePath: string, originalName: string): { valid: boolean; reason?: string } {
  const ext = path.extname(originalName || filePath || "").toLowerCase();
  if (ext === ".zip") {
    try {
      const fd = fs.openSync(filePath, "r");
      const header = Buffer.alloc(4);
      const bytesRead = fs.readSync(fd, header, 0, 4, 0);
      fs.closeSync(fd);
      const isZip =
        bytesRead >= 4 &&
        header[0] === 0x50 &&
        header[1] === 0x4b &&
        (header[2] === 0x03 || header[2] === 0x05 || header[2] === 0x07);
      if (!isZip) {
        try { fs.unlinkSync(filePath); } catch { /* ignore cleanup */ }
        return { valid: false, reason: "Bestandsinhoud is geen geldig ZIP-archief." };
      }
      return { valid: true };
    } catch {
      try { fs.unlinkSync(filePath); } catch { /* ignore cleanup */ }
      return { valid: false, reason: "Kon ZIP-bestand niet valideren." };
    }
  }
  if (ext === ".json") {
    try {
      const fd = fs.openSync(filePath, "r");
      const head = Buffer.alloc(512);
      const bytesRead = fs.readSync(fd, head, 0, 512, 0);
      fs.closeSync(fd);
      const slice = head.subarray(0, bytesRead);
      if (slice.includes(0x00) || looksLikeSvgOrHtml(slice)) {
        try { fs.unlinkSync(filePath); } catch { /* ignore cleanup */ }
        return { valid: false, reason: "Ongeldige JSON-metadata inhoud." };
      }
      return { valid: true };
    } catch {
      try { fs.unlinkSync(filePath); } catch { /* ignore cleanup */ }
      return { valid: false, reason: "Kon JSON-bestand niet valideren." };
    }
  }
  return validateUploadedFileOnDisk(filePath, originalName, "document", true);
}

export function createCouncilDossierManagementRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    upload,
    uploadDossierDocs,
    uploadDossierThumbnail,
    uploadChunkMulter,
    syncFileAcrossUploadDirs,
    requireAuth,
    requireCouncilOrAdmin,
    optionalAuth,
  } = ctx;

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

      // Filter & Wijk tailor (supports both Steenwijkerland and dynamic Hoogeveen / db.wijken keywords)
      const activePartySettings = getEffectivePartySettings();
      const isNotubizMode = activePartySettings.councilProvider === "notubiz";
      const dbWijken: any[] = Array.isArray(db.wijken) ? db.wijken : [];

      const filtered = allDossiers
        .map((d) => {
          if (wijkSlug) {
            const canonicalSlug =
              LEGACY_SLUG_MAP[wijkSlug] || HOOGEVEEN_LEGACY_SLUG_MAP[wijkSlug] || wijkSlug;
            const wijkClean = canonicalSlug.replace(/-/g, " ").toLowerCase();

            const dbWijkEntry = dbWijken.find((w) => {
              const s = String(w?.slug || "").toLowerCase();
              const mappedS = HOOGEVEEN_LEGACY_SLUG_MAP[s] || LEGACY_SLUG_MAP[s] || s;
              return s === wijkSlug || s === canonicalSlug || mappedS === canonicalSlug;
            });
            const hoogeveenEntry = HOOGEVEEN_WIJKEN_PRESET.find(
              (w) => w.slug.toLowerCase() === canonicalSlug || w.slug.toLowerCase() === wijkSlug
            );
            const swlEntry = WIJKEN_KERNEN_LIST.find(
              (w) => w.slug.toLowerCase() === canonicalSlug || w.slug.toLowerCase() === wijkSlug
            );

            const canonicalNameLower = (
              dbWijkEntry?.naam ||
              (isNotubizMode && hoogeveenEntry ? hoogeveenEntry.naam : "") ||
              swlEntry?.naam ||
              hoogeveenEntry?.naam ||
              wijkClean
            ).toLowerCase();

            const dynamicKeywords = dbWijkEntry
              ? getEffectiveWijkKeywords(dbWijkEntry)
              : isNotubizMode && hoogeveenEntry
                ? hoogeveenEntry.keywords
                : swlEntry
                  ? swlEntry.aliases
                  : hoogeveenEntry
                    ? hoogeveenEntry.keywords
                    : [];

            const ambiguousSingle = new Set(["noord", "oost", "zuid", "west", "centrum"]);
            const baseTerms = [
              ...(ambiguousSingle.has(wijkClean) && dynamicKeywords.length > 0 ? [] : [wijkClean]),
              ...(ambiguousSingle.has(canonicalNameLower) && dynamicKeywords.length > 0 ? [] : [canonicalNameLower]),
              ...dynamicKeywords,
            ];
            const matchTerms = Array.from(new Set(baseTerms))
              .map((t) => String(t || "").toLowerCase().trim())
              .filter((t) => t.length >= 3 && t !== "nederland");
            const termRegexes = matchTerms.map(
              (t) => new RegExp(`(?:^|\\s|-|\\b)${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|\\s|-|\\b)`, "i")
            );

            const matchingDocs = (d.documents || []).filter((doc) => {
              const docIdLower = String(doc?.id || "").toLowerCase();
              if (isNotubizMode && docIdLower.startsWith("swl_")) {
                return false;
              }
              if (!isNotubizMode && docIdLower.startsWith("nb_")) {
                return false;
              }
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
                  return (
                    wl === canonicalNameLower ||
                    (!ambiguousSingle.has(wijkClean) && (wl.includes(wijkClean) || wijkClean.includes(wl))) ||
                    termRegexes.some((rx) => rx.test(wl))
                  );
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
      const targetMunicipality = resolveRequestMunicipality(req);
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
          const check = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "document", true);
          if (!check.valid) {
            return res.status(400).json({ error: check.reason || "Bestandstype of -inhoud is niet toegestaan." });
          }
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
          const check = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "document", true);
          if (!check.valid) {
            return res.status(400).json({ error: check.reason || "Bestandstype of -inhoud is niet toegestaan." });
          }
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

        const check = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "image", true);
        if (!check.valid) {
          return res.status(400).json({ error: check.reason || "Alleen geldige rasterafbeeldingen (PNG/JPG/WebP/GIF) zijn toegestaan." });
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

        const validFiles: Express.Multer.File[] = [];
        for (const f of files) {
          const check = validateCouncilBulkFile(f.path, f.originalname || f.filename);
          if (check.valid) {
            validFiles.push(f);
          }
        }
        if (validFiles.length === 0) {
          return res.status(400).json({ error: "Geen geldige documenten ontvangen. SVG-, HTML- en uitvoerbare bestanden worden geweigerd." });
        }

        const result = await processUploadedCouncilDocuments(validFiles, syncFileAcrossUploadDirs);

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

          // Validate merged file content before processing
          const mergedCheck = validateCouncilBulkFile(mergedFilePath, cleanFileName);
          if (!mergedCheck.valid) {
            throw new Error(mergedCheck.reason || "Bestandstype of -inhoud is niet toegestaan.");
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


  return router;
}
