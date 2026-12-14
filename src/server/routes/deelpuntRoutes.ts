import express from "express";
import fs from "fs";
import path from "path";
import multer from "multer";
import type { ServerRouteContext } from "../serverContext.js";
import { getOwnSiteIdentity, verifyFederationSignature } from "../partnerFederation.js";
import {
  addDeelpuntComment,
  applyIncomingPartnerDeelpuntSync,
  commitDeelpuntVersion,
  createBlankDeelpuntDocx,
  createDeelpuntDocumentFromUpload,
  deleteDeelpuntComment,
  deleteDeelpuntDocument,
  ensureDeelpuntStorageDir,
  ensureLocalBinaryForDocument,
  generateDocxBufferFromHtml,
  generatePdfBufferFromHtml,
  getDeelpuntDocument,
  getDeelpuntPartnerStatus,
  listDeelpuntDocuments,
  pullAllPartnerDeelpuntDocuments,
  resolveDeelpuntFilePath,
  restoreDeelpuntVersion,
  uploadNewDeelpuntVersion,
  type DeelpuntAuthor,
  type DeelpuntCategory,
} from "../deelpuntService.js";

function getAuthorFromReq(req: any): DeelpuntAuthor {
  const own = getOwnSiteIdentity();
  return {
    id: String(req.user?.id || "unknown"),
    name: String(req.user?.name || req.user?.username || "Raadslid"),
    siteId: own.siteId,
    siteName: own.siteName,
    siteUrl: own.baseUrl,
  };
}

function isUserAdmin(user: any): boolean {
  const role = String(user?.role || "").toLowerCase().trim();
  return role === "admin" || role === "superadmin" || role === "voorzitter" || role === "secretaris" || role === "key-user";
}

function safeDownloadFilename(base: string, ext: ".docx" | ".pdf"): string {
  const clean = String(base || "document")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_{2,}/g, "_")
    .slice(0, 100);
  const withoutExt = clean.replace(/\.(docx|pdf)$/i, "") || "document";
  return `${withoutExt}${ext}`;
}

export function createDeelpuntRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const { requireAuth, requireCouncilOrAdmin } = ctx;

  // Dedicated private Multer upload confined to data/private-uploads/deelpunt (never public/uploads)
  const deelpuntUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        cb(null, ensureDeelpuntStorageDir());
      },
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname || "").toLowerCase();
        const safeExt = ext === ".pdf" ? ".pdf" : ext === ".docx" ? ".docx" : ".tmp";
        cb(null, `upload_${Date.now()}_${Math.round(Math.random() * 1e9)}${safeExt}`);
      },
    }),
    limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB max
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || "").toLowerCase();
      if (ext !== ".docx" && ext !== ".pdf") {
        return cb(new Error("Alleen .docx- en .pdf-bestanden zijn toegestaan in het Deelpunt."));
      }
      cb(null, true);
    },
  });

  const handleUploadMiddleware = (req: any, res: any, next: any) => {
    deelpuntUpload.single("file")(req, res, (err: any) => {
      if (err) {
        const status = err?.code === "LIMIT_FILE_SIZE" ? 413 : 400;
        const msg =
          err?.code === "LIMIT_FILE_SIZE"
            ? "Bestand is groter dan het maximum van 25 MB."
            : err?.message || "Upload mislukt.";
        return res.status(status).json({ error: msg });
      }
      next();
    });
  };

  // HMAC-SHA256 Server-to-Server Federation Guard (same contract as events federation)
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

  // ==========================================================================
  // PARTNER FEDERATION ENDPOINTS (/api/federation/deelpunt/*)
  // ==========================================================================

  router.get("/api/federation/deelpunt/documents", requireFederationAuth, (req: any, res: any) => {
    const own = getOwnSiteIdentity();
    const sharedDocs = listDeelpuntDocuments().filter((d) => d.shareWithPartners !== false);
    res.json({
      site: {
        id: own.siteId,
        name: own.siteName,
        baseUrl: own.baseUrl || ctx.resolveRequestOrigin(req),
      },
      documents: sharedDocs,
    });
  });

  router.get("/api/federation/deelpunt/documents/:docUid/file", requireFederationAuth, (req: any, res: any) => {
    const doc = getDeelpuntDocument(req.params.docUid);
    if (!doc || !doc.shareWithPartners) {
      return res.status(404).json({ error: "Document niet gevonden of niet gedeeld." });
    }
    const verParam = req.query.version ? parseInt(String(req.query.version), 10) : undefined;
    const targetVer = Number.isFinite(verParam)
      ? (doc.versions || []).find((v) => v.versionNumber === verParam)
      : null;
    const relPath = targetVer ? targetVer.fileRelPath : doc.currentFileRelPath;
    const fileType = targetVer ? targetVer.fileType : doc.fileType;
    const fullPath = resolveDeelpuntFilePath(relPath);
    if (!fullPath || !fs.existsSync(fullPath)) {
      return res.status(404).json({ error: "Bestand niet beschikbaar op bronserver." });
    }
    res.setHeader(
      "Content-Type",
      fileType === "pdf"
        ? "application/pdf"
        : "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.sendFile(fullPath);
  });

  router.post("/api/federation/deelpunt/sync", requireFederationAuth, (req: any, res: any) => {
    const result = applyIncomingPartnerDeelpuntSync(req.body || {}, {
      siteId: String(req.headers["x-partner-id"] || ""),
      siteName: String(req.headers["x-partner-name"] || ""),
      baseUrl: String(req.headers["x-partner-base-url"] || ""),
    });
    if (!result.ok) {
      return res.status(400).json({ error: "Ongeldige synchronisatie-payload" });
    }
    return res.json({ success: true, docUid: result.docUid });
  });

  // ==========================================================================
  // COUNCIL / BOARD DEELPUNT LIBRARY API (/api/deelpunt/*)
  // ==========================================================================

  router.get("/api/deelpunt/documents", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    const docs = listDeelpuntDocuments().map((d) => ({
      docUid: d.docUid,
      title: d.title,
      description: d.description,
      category: d.category,
      fileType: d.fileType,
      originalFilename: d.originalFilename,
      uploadedByName: d.uploadedByName,
      uploadedById: d.uploadedById,
      originSiteId: d.originSiteId,
      originSiteName: d.originSiteName,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      lastEditedByName: d.lastEditedByName,
      lastEditedBySite: d.lastEditedBySite,
      currentVersion: d.currentVersion,
      revision: d.revision,
      currentFileSize: d.currentFileSize,
      shareWithPartners: d.shareWithPartners,
      commentsCount: (d.comments || []).length,
      versionsCount: (d.versions || []).length,
      excerpt: (d.plainText || "").slice(0, 220),
    }));
    res.json({
      documents: docs,
      partnerStatus: getDeelpuntPartnerStatus(),
    });
  });

  router.get("/api/deelpunt/partners/status", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    res.json(getDeelpuntPartnerStatus());
  });

  router.post("/api/deelpunt/partners/sync", requireAuth, requireCouncilOrAdmin, async (_req: any, res: any) => {
    try {
      const result = await pullAllPartnerDeelpuntDocuments();
      res.json({
        success: true,
        ...result,
        partnerStatus: getDeelpuntPartnerStatus(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Synchronisatie met partnerpartijen mislukt." });
    }
  });

  router.get("/api/deelpunt/documents/:docUid", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const doc = getDeelpuntDocument(req.params.docUid);
    if (!doc) {
      return res.status(404).json({ error: "Document niet gevonden." });
    }
    res.json({ document: doc });
  });

  router.post(
    "/api/deelpunt/documents/upload",
    requireAuth,
    requireCouncilOrAdmin,
    handleUploadMiddleware,
    async (req: any, res: any) => {
      if (!req.file) {
        return res.status(400).json({ error: "Selecteer een .docx- of .pdf-bestand om te uploaden." });
      }
      try {
        const doc = await createDeelpuntDocumentFromUpload({
          tempFilePath: req.file.path,
          originalFilename: req.file.originalname,
          title: req.body?.title,
          description: req.body?.description,
          category: req.body?.category as DeelpuntCategory,
          shareWithPartners: req.body?.shareWithPartners !== "false" && req.body?.shareWithPartners !== false,
          author: getAuthorFromReq(req),
        });
        return res.status(201).json({ document: doc });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || "Uploaden van document mislukt." });
      }
    }
  );

  router.post("/api/deelpunt/documents/create", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    try {
      const doc = await createBlankDeelpuntDocx({
        title: req.body?.title,
        description: req.body?.description,
        category: req.body?.category as DeelpuntCategory,
        initialHtml: req.body?.initialHtml,
        shareWithPartners: req.body?.shareWithPartners !== false,
        author: getAuthorFromReq(req),
      });
      return res.status(201).json({ document: doc });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || "Aanmaken van document mislukt." });
    }
  });

  router.post(
    "/api/deelpunt/documents/:docUid/versions",
    requireAuth,
    requireCouncilOrAdmin,
    async (req: any, res: any) => {
      try {
        const doc = await commitDeelpuntVersion({
          docUid: req.params.docUid,
          contentHtml: String(req.body?.contentHtml ?? ""),
          changeSummary: req.body?.changeSummary,
          title: req.body?.title,
          description: req.body?.description,
          category: req.body?.category,
          shareWithPartners: req.body?.shareWithPartners,
          author: getAuthorFromReq(req),
        });
        if (!doc) return res.status(404).json({ error: "Document niet gevonden." });
        return res.json({ document: doc });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || "Opslaan van nieuwe versie mislukt." });
      }
    }
  );

  router.post(
    "/api/deelpunt/documents/:docUid/versions/upload",
    requireAuth,
    requireCouncilOrAdmin,
    handleUploadMiddleware,
    async (req: any, res: any) => {
      if (!req.file) {
        return res.status(400).json({ error: "Selecteer een .docx- of .pdf-bestand voor de nieuwe versie." });
      }
      try {
        const doc = await uploadNewDeelpuntVersion({
          docUid: req.params.docUid,
          tempFilePath: req.file.path,
          originalFilename: req.file.originalname,
          changeSummary: req.body?.changeSummary,
          author: getAuthorFromReq(req),
        });
        if (!doc) return res.status(404).json({ error: "Document niet gevonden." });
        return res.json({ document: doc });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || "Uploaden van nieuwe versie mislukt." });
      }
    }
  );

  router.post(
    "/api/deelpunt/documents/:docUid/versions/:versionNumber/restore",
    requireAuth,
    requireCouncilOrAdmin,
    async (req: any, res: any) => {
      const versionNumber = parseInt(String(req.params.versionNumber), 10);
      if (!Number.isFinite(versionNumber) || versionNumber < 1) {
        return res.status(400).json({ error: "Ongeldig versienummer." });
      }
      try {
        const doc = await restoreDeelpuntVersion({
          docUid: req.params.docUid,
          versionNumber,
          author: getAuthorFromReq(req),
        });
        if (!doc) return res.status(404).json({ error: "Document of versie niet gevonden." });
        return res.json({ document: doc });
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || "Herstellen van versie mislukt." });
      }
    }
  );

  // Serve original binary inline (for PDF viewer) or as download, or on-the-fly export to .docx/.pdf
  router.get(
    "/api/deelpunt/documents/:docUid/file",
    requireAuth,
    requireCouncilOrAdmin,
    async (req: any, res: any) => {
      const doc = getDeelpuntDocument(req.params.docUid);
      if (!doc) return res.status(404).json({ error: "Document niet gevonden." });

      const format = String(req.query.format || "").toLowerCase();
      const verParam = req.query.version ? parseInt(String(req.query.version), 10) : undefined;
      const versionNumber = Number.isFinite(verParam) ? verParam : undefined;
      const targetVer =
        versionNumber !== undefined
          ? (doc.versions || []).find((v) => v.versionNumber === versionNumber)
          : null;

      const htmlSource = targetVer ? targetVer.contentHtml : doc.contentHtml;
      const vNum = targetVer ? targetVer.versionNumber : doc.currentVersion;
      const download = req.query.download === "1" || req.query.download === "true";

      if (format === "docx") {
        const buf = await generateDocxBufferFromHtml(doc.title, htmlSource, {
          authorName: targetVer?.authorName || doc.lastEditedByName,
          originSiteName: targetVer?.originSiteName || doc.originSiteName,
          versionNumber: vNum,
        });
        const fname = safeDownloadFilename(`${doc.title}_v${vNum}`, ".docx");
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
        res.setHeader("Content-Disposition", `attachment; filename="${fname}"`);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "no-store");
        return res.send(buf);
      }

      if (format === "pdf") {
        const buf = await generatePdfBufferFromHtml(doc.title, htmlSource, {
          authorName: targetVer?.authorName || doc.lastEditedByName,
          originSiteName: targetVer?.originSiteName || doc.originSiteName,
          versionNumber: vNum,
        });
        const fname = safeDownloadFilename(`${doc.title}_v${vNum}`, ".pdf");
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${fname}"`);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "no-store");
        return res.send(buf);
      }

      // Serve stored original binary (fetching from partner site on demand if synced remotely)
      const localPath = await ensureLocalBinaryForDocument(doc, versionNumber);
      const effectiveType = targetVer ? targetVer.fileType : doc.fileType;

      if (localPath && fs.existsSync(localPath)) {
        const ext = effectiveType === "pdf" ? ".pdf" : ".docx";
        const fname = safeDownloadFilename(targetVer?.filename || doc.originalFilename || doc.title, ext);
        res.setHeader(
          "Content-Type",
          effectiveType === "pdf"
            ? "application/pdf"
            : "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        );
        res.setHeader(
          "Content-Disposition",
          `${download || effectiveType === "docx" ? "attachment" : "inline"}; filename="${fname}"`
        );
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "no-store");
        return res.sendFile(localPath);
      }

      // Fallback: generate from HTML if remote partner is temporarily unreachable
      const fallbackBuf =
        effectiveType === "pdf"
          ? await generatePdfBufferFromHtml(doc.title, htmlSource, {
              authorName: doc.lastEditedByName,
              originSiteName: doc.originSiteName,
              versionNumber: vNum,
            })
          : await generateDocxBufferFromHtml(doc.title, htmlSource, {
              authorName: doc.lastEditedByName,
              originSiteName: doc.originSiteName,
              versionNumber: vNum,
            });
      const fname = safeDownloadFilename(doc.title, effectiveType === "pdf" ? ".pdf" : ".docx");
      res.setHeader(
        "Content-Type",
        effectiveType === "pdf"
          ? "application/pdf"
          : "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      );
      res.setHeader("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${fname}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      return res.send(fallbackBuf);
    }
  );

  router.post(
    "/api/deelpunt/documents/:docUid/comments",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any) => {
      try {
        const result = addDeelpuntComment({
          docUid: req.params.docUid,
          text: req.body?.text,
          sectionQuote: req.body?.sectionQuote,
          author: getAuthorFromReq(req),
        });
        if (!result) return res.status(404).json({ error: "Document niet gevonden." });
        return res.status(201).json(result);
      } catch (err: any) {
        return res.status(400).json({ error: err?.message || "Plaatsen van reactie mislukt." });
      }
    }
  );

  router.delete(
    "/api/deelpunt/documents/:docUid/comments/:commentId",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any) => {
      const result = deleteDeelpuntComment(req.params.docUid, req.params.commentId, {
        id: String(req.user?.id || ""),
        isAdmin: isUserAdmin(req.user),
      });
      if (!result.ok) {
        return res.status(result.status || 400).json({ error: result.error });
      }
      return res.json({ success: true });
    }
  );

  router.delete(
    "/api/deelpunt/documents/:docUid",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any) => {
      const result = deleteDeelpuntDocument(req.params.docUid, {
        id: String(req.user?.id || ""),
        isAdmin: isUserAdmin(req.user),
      });
      if (!result.ok) {
        return res.status(result.status || 400).json({ error: result.error });
      }
      return res.json({ success: true });
    }
  );

  return router;
}
