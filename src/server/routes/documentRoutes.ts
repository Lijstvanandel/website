import express from "express";
import { LEGAL_DOCUMENTS } from "../../data/legalDocuments.js";

export interface DocumentRouterDeps {
  getDb: () => any;
  saveDb: (db: any) => void;
  requireAuth: express.RequestHandler;
  requireSecretaryOrAdmin: express.RequestHandler;
  uploadSingleFile: express.RequestHandler;
}

/**
 * Modular Express Router for exclusive member documents, public legal documents,
 * and secretary/admin document library CRUD.
 */
export function createDocumentRouter(deps: DocumentRouterDeps): express.Router {
  const { getDb, saveDb, requireAuth, requireSecretaryOrAdmin, uploadSingleFile } = deps;
  const router = express.Router();

  // Get all documents for authenticated members
  router.get("/api/member-documents", requireAuth, (_req: any, res: any) => {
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
  router.get("/api/member-documents/:id", requireAuth, (req: any, res: any) => {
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

  // Public access to legal documents (Privacyverklaring, Algemene Voorwaarden, Verwerkingsreglement)
  router.get(["/api/public/documents/legal", "/api/public/documents/legal/:type"], (req: any, res: any) => {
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
          if (type.includes("voorwaarden") || type.includes("algemeen"))
            return t.includes("voorwaarden") || id.includes("voorwaarden");
          if (type.includes("verwerking") || type.includes("reglement"))
            return t.includes("verwerking") || id.includes("verwerking");
          return t.includes(type) || id.includes(type);
        });

        if (match) return res.json(match);

        // Fallback to static legal document if not found in db
        const fallback = Object.values(LEGAL_DOCUMENTS).find((d) => {
          const t = d.title.toLowerCase();
          const id = d.id.toLowerCase();
          if (type.includes("privacy")) return t.includes("privacy") || id.includes("privacy");
          if (type.includes("voorwaarden") || type.includes("algemeen"))
            return t.includes("voorwaarden") || id.includes("voorwaarden");
          if (type.includes("verwerking") || type.includes("reglement"))
            return t.includes("verwerking") || id.includes("verwerking");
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
  router.get("/api/admin/documents", requireAuth, requireSecretaryOrAdmin, (_req: any, res: any) => {
    const db = getDb();
    const documents = (db.documents || []).slice().sort((a: any, b: any) => {
      return new Date(b.date || b.createdAt).getTime() - new Date(a.date || a.createdAt).getTime();
    });
    res.json(documents);
  });

  // Admin & Secretaris: Upload a PDF or document file
  router.post(
    "/api/admin/documents/upload",
    requireAuth,
    requireSecretaryOrAdmin,
    uploadSingleFile,
    (req: any, res: any) => {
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
    }
  );

  // Admin & Secretaris: Create a new document
  router.post("/api/admin/documents", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const {
      title,
      description,
      category,
      confidentiality,
      date,
      fileUrl,
      fileName,
      fileSize,
      pageCount,
      content,
      author,
    } = req.body;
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
  router.put("/api/admin/documents/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const {
      title,
      description,
      category,
      confidentiality,
      date,
      fileUrl,
      fileName,
      fileSize,
      pageCount,
      content,
      author,
    } = req.body;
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
  router.delete("/api/admin/documents/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const doc = (db.documents || []).find((d: any) => d.id === req.params.id);
    if (!doc) {
      return res.status(404).json({ error: "Document niet gevonden" });
    }

    db.documents = (db.documents || []).filter((d: any) => d.id !== req.params.id);
    saveDb(db);

    res.json({ message: "Document succesvol verwijderd" });
  });

  return router;
}
