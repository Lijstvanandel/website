import crypto from "node:crypto";
import express from "express";
import fs from "fs";
import path from "path";
import multer from "multer";
import type { ServerRouteContext } from "../serverContext.js";
import { getOwnSiteIdentity, verifyFederationSignature } from "../partnerFederation.js";
import { saveVaultItem } from "../vaultDatabase.js";
import {
  addDeelpuntComment,
  addSharedMotionComment,
  applyIncomingFederatedMotionSync,
  applyIncomingPartnerDeelpuntSync,
  commitDeelpuntVersion,
  createBlankDeelpuntDocx,
  createDeelpuntDocumentFromUpload,
  createSharedMotionDiscussion,
  deleteDeelpuntComment,
  deleteDeelpuntDocument,
  ensureDeelpuntStorageDir,
  ensureLocalBinaryForDocument,
  exportSharedMotionText,
  generateDocxBufferFromHtml,
  generatePdfBufferFromHtml,
  getDeelpuntDocument,
  getDeelpuntPartnerStatus,
  getSharedMotionDiscussionForActor,
  listDeelpuntDocuments,
  listSharedMotionDiscussionsForActor,
  listSharedMotionRevisions,
  normalizePartySlug,
  pullAllPartnerDeelpuntDocuments,
  resolveDeelpuntFilePath,
  resolveSharedMotionActorFromUser,
  restoreDeelpuntVersion,
  setSharedMotionCommentResolved,
  updateSharedMotionDiscussion,
  uploadNewDeelpuntVersion,
  upsertSharedMotionPoll,
  type DeelpuntAuthor,
  type DeelpuntCategory,
  type SharedMotionActor,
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

function recordSharedWorkspaceAudit(
  req: any,
  action: string,
  details: Record<string, unknown> = {}
): void {
  try {
    const actor = resolveSharedMotionActorFromUser(req?.user || {});
    saveVaultItem("auditLogs", {
      id: `gomg-${crypto.randomUUID()}`,
      type: "gedeelde_omgeving",
      action,
      actor: String(req?.user?.username || req?.user?.name || actor.name || "onbekend"),
      actorId: String(req?.user?.id || actor.userId || ""),
      actorParty: actor.partyId,
      role: String(req?.user?.role || ""),
      details,
      ip: String(req?.ip || req?.socket?.remoteAddress || ""),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.warn("[GEDEELDE-OMGEVING AUDIT WARN]:", err);
  }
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
        return cb(new Error("Alleen .docx- en .pdf-bestanden zijn toegestaan in de Gedeelde omgeving."));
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
  // PARTNER FEDERATION ENDPOINTS (/api/federation/deelpunt/* & /api/federation/gedeelde-omgeving/*)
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

  // Federated shared motion discussions (strict privacy boundary: isInternal = false, sourceClusterId = null)
  router.get("/api/federation/gedeelde-omgeving/motions", requireFederationAuth, (req: any, res: any) => {
    const own = getOwnSiteIdentity();
    const senderId = String(req.headers["x-partner-id"] || "").trim();
    const senderSlug = normalizePartySlug(senderId);
    if (!senderSlug) {
      return res.status(400).json({ error: "Ontbrekende X-Partner-Id header." });
    }
    const partnerActor: SharedMotionActor = {
      userId: `federation:${senderSlug}`,
      name: String(req.headers["x-partner-name"] || senderId),
      partyId: senderSlug,
      partyName: String(req.headers["x-partner-name"] || senderId),
      isInternal: false,
      isAdmin: false,
    };
    const motions = listSharedMotionDiscussionsForActor(partnerActor);
    return res.json({
      site: {
        id: own.siteId,
        name: own.siteName,
        baseUrl: own.baseUrl || ctx.resolveRequestOrigin(req),
      },
      motions,
    });
  });

  router.post("/api/federation/gedeelde-omgeving/motions/sync", requireFederationAuth, (req: any, res: any) => {
    const senderSiteId = String(req.headers["x-partner-id"] || "").trim();
    if (!senderSiteId) {
      return res.status(400).json({ error: "Ontbrekende X-Partner-Id header." });
    }
    const result = applyIncomingFederatedMotionSync(req.body || {}, senderSiteId);
    if (!result.ok) {
      return res.status(400).json({ error: result.error || "Ongeldige motie-overleg synchronisatie-payload." });
    }
    return res.json({ success: true, discussionId: result.discussionId });
  });

  // ==========================================================================
  // SHARED WORKSPACE SUB-ROUTER
  // Mounted under BOTH /api/deelpunt/* (100% backward compatible)
  // AND /api/gedeelde-omgeving/* (clean alias)
  // ==========================================================================

  const workspaceRouter = express.Router();

  // --- EXISTING DOCUMENT LIBRARY ROUTES ---

  workspaceRouter.get("/documents", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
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

  workspaceRouter.get("/partners/status", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    res.json(getDeelpuntPartnerStatus());
  });

  workspaceRouter.post("/partners/sync", requireAuth, requireCouncilOrAdmin, async (_req: any, res: any) => {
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

  workspaceRouter.get("/documents/:docUid", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const doc = getDeelpuntDocument(req.params.docUid);
    if (!doc) {
      return res.status(404).json({ error: "Document niet gevonden." });
    }
    res.json({ document: doc });
  });

  workspaceRouter.post(
    "/documents/upload",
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

  workspaceRouter.post("/documents/create", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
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

  workspaceRouter.post(
    "/documents/:docUid/versions",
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

  workspaceRouter.post(
    "/documents/:docUid/versions/upload",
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

  workspaceRouter.post(
    "/documents/:docUid/versions/:versionNumber/restore",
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
  workspaceRouter.get(
    "/documents/:docUid/file",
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

  workspaceRouter.post(
    "/documents/:docUid/comments",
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

  workspaceRouter.delete(
    "/documents/:docUid/comments/:commentId",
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

  workspaceRouter.delete(
    "/documents/:docUid",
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

  // --- PARTNERFRACTIE MOTIE-OVERLEG ROUTES ---

  workspaceRouter.get("/motions", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    try {
      const actor = resolveSharedMotionActorFromUser(req.user);
      const motions = listSharedMotionDiscussionsForActor(actor, {
        status: req.query?.status ? String(req.query.status) : undefined,
        q: req.query?.q ? String(req.query.q) : undefined,
      });
      return res.json({
        motions,
        actor: {
          partyId: actor.partyId,
          partyName: actor.partyName,
          isInternal: actor.isInternal,
        },
        partnerStatus: getDeelpuntPartnerStatus(),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Ophalen van motie-overleggen mislukt." });
    }
  });

  workspaceRouter.post("/motions", requireAuth, requireCouncilOrAdmin, async (req: any, res: any) => {
    try {
      const actor = resolveSharedMotionActorFromUser(req.user);
      const discussion = await createSharedMotionDiscussion(
        {
          sourceClusterId: req.body?.sourceClusterId ?? null,
          title: req.body?.title,
          status: req.body?.status,
          partnerIds: Array.isArray(req.body?.partnerIds) ? req.body.partnerIds : [],
          draftConstaterende: req.body?.draftConstaterende,
          draftOverwegende: req.body?.draftOverwegende,
          draftVerzoekt: req.body?.draftVerzoekt,
          draftToelichting: req.body?.draftToelichting,
        },
        actor
      );
      recordSharedWorkspaceAudit(req, "motion_created", {
        discussionId: discussion.id,
        title: discussion.title,
        status: discussion.status,
        fromRadar: Boolean(req.body?.sourceClusterId),
        sharedWithPartners: discussion.sharedWithPartners.map((p) => p.partnerId),
      });
      return res.status(201).json({ motion: discussion });
    } catch (err: any) {
      const msg = err?.message || "Starten van motie-overleg mislukt.";
      const status = msg.includes("Alleen interne") ? 403 : msg.includes("niet gevonden") ? 404 : 400;
      return res.status(status).json({ error: msg });
    }
  });

  workspaceRouter.get("/motions/:id", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const actor = resolveSharedMotionActorFromUser(req.user);
    const result = getSharedMotionDiscussionForActor(req.params.id, actor);
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({
      motion: result.discussion,
      actor: {
        partyId: actor.partyId,
        partyName: actor.partyName,
        isInternal: actor.isInternal,
      },
    });
  });

  workspaceRouter.patch("/motions/:id", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const actor = resolveSharedMotionActorFromUser(req.user);
    const result = updateSharedMotionDiscussion(
      req.params.id,
      {
        title: req.body?.title,
        status: req.body?.status,
        draftConstaterende: req.body?.draftConstaterende,
        draftOverwegende: req.body?.draftOverwegende,
        draftVerzoekt: req.body?.draftVerzoekt,
        draftToelichting: req.body?.draftToelichting,
        partnerIds: req.body?.partnerIds,
        changeSummary: req.body?.changeSummary,
      },
      actor
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    if (result.previousStatus !== result.discussion.status) {
      recordSharedWorkspaceAudit(req, "motion_status_changed", {
        discussionId: result.discussion.id,
        fromStatus: result.previousStatus,
        toStatus: result.discussion.status,
      });
    }
    if (result.partnersChanged) {
      recordSharedWorkspaceAudit(req, "motion_partners_updated", {
        discussionId: result.discussion.id,
        sharedWithPartners: result.discussion.sharedWithPartners.map((p) => p.partnerId),
      });
    }
    if (result.previousStatus === result.discussion.status && !result.partnersChanged) {
      recordSharedWorkspaceAudit(req, "motion_updated", {
        discussionId: result.discussion.id,
        revisionId: result.revision.id,
        changeSummary: result.revision.changeSummary,
      });
    }

    return res.json({ motion: result.discussion, revision: result.revision });
  });

  workspaceRouter.get("/motions/:id/revisions", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const actor = resolveSharedMotionActorFromUser(req.user);
    const result = listSharedMotionRevisions(req.params.id, actor);
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({ revisions: result.revisions });
  });

  workspaceRouter.get("/motions/:id/export", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const actor = resolveSharedMotionActorFromUser(req.user);
    const access = getSharedMotionDiscussionForActor(req.params.id, actor);
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }
    const rawFormat = String(req.query?.format || "markdown").toLowerCase().trim();
    const format: "markdown" | "txt" = rawFormat === "txt" ? "txt" : "markdown";
    const exported = exportSharedMotionText(access.discussion, format);
    res.setHeader("Content-Type", exported.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    return res.send(exported.content);
  });

  workspaceRouter.put("/motions/:id/poll", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const actor = resolveSharedMotionActorFromUser(req.user);
    const result = upsertSharedMotionPoll(
      req.params.id,
      {
        partyId: req.body?.partyId,
        partyName: req.body?.partyName,
        stance: req.body?.stance,
        note: req.body?.note,
      },
      actor
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    recordSharedWorkspaceAudit(req, "motion_poll_updated", {
      discussionId: req.params.id,
      partyId: result.poll.partyId,
      partyName: result.poll.partyName,
      stance: result.poll.stance,
    });
    return res.json({
      poll: result.poll,
      polls: result.polls,
      pollSummary: result.pollSummary,
    });
  });

  workspaceRouter.post("/motions/:id/comments", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    const actor = resolveSharedMotionActorFromUser(req.user);
    const result = addSharedMotionComment(
      req.params.id,
      {
        section: req.body?.section,
        body: req.body?.body,
      },
      actor
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    recordSharedWorkspaceAudit(req, "motion_comment_added", {
      discussionId: req.params.id,
      commentId: result.comment.id,
      section: result.comment.section,
    });
    return res.status(201).json({ comment: result.comment });
  });

  workspaceRouter.patch(
    "/motions/:id/comments/:commentId",
    requireAuth,
    requireCouncilOrAdmin,
    (req: any, res: any) => {
      const actor = resolveSharedMotionActorFromUser(req.user);
      const resolved = Boolean(req.body?.resolved);
      const result = setSharedMotionCommentResolved(
        req.params.id,
        req.params.commentId,
        resolved,
        actor
      );
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
      recordSharedWorkspaceAudit(req, "motion_comment_resolved", {
        discussionId: req.params.id,
        commentId: result.comment.id,
        resolved: result.comment.resolved,
      });
      return res.json({ comment: result.comment });
    }
  );

  // Mount workspaceRouter on BOTH /api/deelpunt (legacy/compatible) and /api/gedeelde-omgeving (clean alias)
  router.use("/api/deelpunt", workspaceRouter);
  router.use("/api/gedeelde-omgeving", workspaceRouter);

  return router;
}

