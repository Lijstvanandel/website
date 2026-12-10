import express from "express";
import path from "path";
import fs from "fs";
import {
  syncSteenwijkerlandToezeggingen,
  queryToezeggingen,
  getSingleToezegging,
  getToezeggingenStats,
} from "../../toezeggingenService.js";
import { validateUploadedFileOnDisk } from "../../uploadValidation.js";
import { resolveRequestMunicipality } from "./councilSharedHelpers.js";
import type { ServerRouteContext } from "../../serverContext.js";

function isSafeResearchFileUrl(raw: string): boolean {
  const val = String(raw || "").trim();
  if (!val) return true;
  if (val.startsWith("/uploads/")) return !val.includes("..") && !val.includes("\0");
  try {
    const parsed = new URL(val);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function createCouncilResearchToezeggingenRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    upload,
    uploadResearchFile,
    syncFileAcrossUploadDirs,
    requireAuth,
    requireCouncilOrAdmin,
    optionalAuth,
  } = ctx;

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
    const check = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "any-safe", true);
    if (!check.valid) {
      return res.status(400).json({ error: check.reason || "Bestandstype of -inhoud is niet toegestaan." });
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
      const check = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "any-safe", true);
      if (!check.valid) {
        return res.status(400).json({ error: check.reason || "Bestandstype of -inhoud is niet toegestaan." });
      }
      fileUrl = `/uploads/research/${req.file.filename}`;
      fileName = req.file.originalname;
      fileSize = req.file.size;
    } else if (customFileUrl) {
      const candidateUrl = String(customFileUrl).trim();
      if (!isSafeResearchFileUrl(candidateUrl)) {
        return res.status(400).json({ error: "Ongeldige bestands-URL. Gebruik een https://-link of veilig uploadpad." });
      }
      fileUrl = candidateUrl;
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
      const check = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "any-safe", true);
      if (!check.valid) {
        return res.status(400).json({ error: check.reason || "Bestandstype of -inhoud is niet toegestaan." });
      }
      fileUrl = `/uploads/research/${req.file.filename}`;
      fileName = req.file.originalname;
      fileSize = req.file.size;
    } else if (customFileUrl) {
      const candidateUrl = String(customFileUrl).trim();
      if (!isSafeResearchFileUrl(candidateUrl)) {
        return res.status(400).json({ error: "Ongeldige bestands-URL. Gebruik een https://-link of veilig uploadpad." });
      }
      fileUrl = candidateUrl;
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


  return router;
}
