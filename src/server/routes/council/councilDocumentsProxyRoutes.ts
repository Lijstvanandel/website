import express from "express";
import path from "path";
import fs from "fs";
import { getClientIp } from "../../antiSpamService.js";
import {
  getUserDocumentFavorites,
  toggleUserDocumentFavorite,
  recordCouncilDocumentView,
} from "../../sqliteDatabase.js";
import {
  getAllCatalogDocuments,
  getRawNetworkGraph,
  processMetadataOrGraphUpload,
  countPhysicalFilesOnDisk,
  syncPhysicalFilesystemDocuments,
  generateMasterMetadataCsv,
  getRawMetadata,
  getScraperSourceBreakdown,
} from "../../dossierManager.js";
import { resolveCouncilDocumentUrlByName } from "../../supportDossierService.js";
import { safeOutboundFetch } from "../../safeOutboundFetch.js";
import { getConfidentialDocumentFilenames, canAccessConfidentialDocuments } from "../documentRoutes.js";
import { hasCouncilOrBoardPrivileges } from "./councilSharedHelpers.js";
import type { ServerRouteContext } from "../../serverContext.js";

export function createCouncilDocumentsProxyRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    uploadDossierDocs,
    requireAuth,
    requireCouncilOrAdmin,
    optionalAuth,
  } = ctx;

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
          const cleanNotubizId = queryDocId.replace(/^nbdoc-/, "");
          if (/^\d+$/.test(cleanNotubizId)) {
            rawDocUrl = `https://api.notubiz.nl/document/${cleanNotubizId}/1`;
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
          if (cleanPath.includes("\0") || cleanPath.includes("..")) {
            return res.status(403).json({ error: "Toegang geweigerd: Ongeldig bestandspad." });
          }
          const normalized = cleanPath.replace(/^\/(public\/)?/, "");
          const normalizedLower = normalized.toLowerCase();

          // Internal research files require council/board/admin privileges
          if (normalizedLower.startsWith("uploads/research/") && !hasCouncilOrBoardPrivileges(req.user)) {
            return res.status(403).json({ error: "Toegang geweigerd: Alleen fractie-, bestuursleden en beheerders mogen interne onderzoeken openen." });
          }

          // Block confidential documents for unauthorized users
          const confidentialSet = getConfidentialDocumentFilenames(getDb());
          const requestedBaseName = path.basename(normalized).toLowerCase();
          if (confidentialSet.has(requestedBaseName) && !canAccessConfidentialDocuments(req.user)) {
            return res.status(403).json({ error: "Toegang geweigerd: Dit document is vertrouwelijk." });
          }

          const localPath = path.join(process.cwd(), "public", normalized);
          const resolvedPath = path.resolve(localPath);
          const allowedUploadsRoot = path.resolve(path.join(process.cwd(), "public", "uploads"));

          // Strict containment check inside public/uploads
          if (!resolvedPath.startsWith(allowedUploadsRoot + path.sep)) {
            return res.status(403).json({ error: "Toegang geweigerd: Bestandspad valt buiten de beveiligde uploads-directory." });
          }

          // Restrict local proxy strictly to safe document extensions (blocks .svg, .html, .sqlite, .env, scripts)
          const SAFE_LOCAL_DOC_EXT = /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|txt|csv)$/i;
          if (!SAFE_LOCAL_DOC_EXT.test(resolvedPath)) {
            return res.status(403).json({ error: "Toegang geweigerd: Alleen veilige documenttypen kunnen via document-proxy worden geopend." });
          }

          // Serve real non-fractiestukken local documents if present on disk
          if (!normalizedLower.startsWith("uploads/fractiestukken/") && fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile() && fs.statSync(resolvedPath).size > 0) {
            const stats = fs.statSync(resolvedPath);
            const safeFilename = (docFilename || path.basename(resolvedPath) || "document.pdf").replace(/["\r\n]/g, "");
            const isPdfFile = resolvedPath.toLowerCase().endsWith(".pdf");
            res.setHeader("Content-Type", isPdfFile ? "application/pdf" : "application/octet-stream");
            res.setHeader("Content-Length", stats.size);
            res.setHeader("Content-Disposition", `${isPdfFile ? "inline" : "attachment"}; filename="${safeFilename}"`);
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

        const ALLOWED_COUNCIL_DOMAINS = [
          "bestuurlijkeinformatie.nl",
          "raadsinformatie.nl",
          "openraadsinformatie.nl",
          "notubiz.nl",
          "ibabs.eu",
          "overijssel.nl",
          "drentsparlement.nl",
          "drenthe.nl",
          "overijsselsevechten.nl",
          "drents-overijsselse-delta.nl",
          "wdodelta.nl",
          "steenwijkerland.nl",
          "hoogeveen.nl",
          "alphenaandenrijn.nl",
          "officielebekendmakingen.nl",
          "overheid.nl",
        ];

        const isAllowedOfficialUrl = (candidateUrl: string): boolean => {
          try {
            const parsedCheck = new URL(candidateUrl);
            if (parsedCheck.protocol !== "https:" && parsedCheck.protocol !== "http:") return false;
            const host = parsedCheck.hostname.toLowerCase();
            return ALLOWED_COUNCIL_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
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

        const response = await safeOutboundFetch(targetUrl, {
          allowedHosts: ALLOWED_COUNCIL_DOMAINS,
          allowHttp: true,
          timeoutMs: 12000,
          maxRedirects: 3,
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

            const pdfResponse = await safeOutboundFetch(resolvedPdfUrl, {
              allowedHosts: ALLOWED_COUNCIL_DOMAINS,
              allowHttp: true,
              timeoutMs: 12000,
              maxRedirects: 3,
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) OnafhankelijkSteenwijkerland/1.0",
                "Accept": "application/pdf,*/*",
              },
            });
            if (pdfResponse.ok) {
              contentType = pdfResponse.headers.get("content-type") || "application/pdf";
              bufferToSend = pdfResponse.buffer;
            } else {
              return res.status(pdfResponse.status).send(`Fout bij ophalen document: ${pdfResponse.statusText}`);
            }
          } else {
            return res.status(404).send("Geen ingebed PDF-document gevonden op deze pagina");
          }
        } else {
          bufferToSend = response.buffer;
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

  // Catalog of all unique documents across all dossiers for linking (restricted to council/admin)
  router.get("/api/council/catalog/all-documents", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    try {
      const db = getDb();
      const docs = getAllCatalogDocuments(db);
      res.json({ documents: docs, total: docs.length });
    } catch (err: any) {
      console.error("[COUNCIL CATALOG ERROR]:", err);
      res.status(500).json({ error: "Fout bij ophalen catalogus: " + err.message });
    }
  });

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

  // Download complete master metadata CSV containing all documents (restricted to council/admin)
  router.get(["/api/council/metadata.csv", "/api/council/metadata/download"], requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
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
