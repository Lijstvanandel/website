import express from "express";
import path from "path";
import { LEGAL_DOCUMENTS } from "../../data/legalDocuments.js";
import { resolveConfinedFile } from "./dataproductRoutes.js";

export const PUBLIC_GOVERNANCE_FILENAMES = new Set<string>([
  "statuten_osl.pdf",
  "statuten_lijstvanandel.pdf",
  "statuten.pdf",
  "huishoudelijk_reglement.pdf",
  "huishoudelijk.pdf",
  "integriteitscode_osl.pdf",
  "integriteitscode_lijstvanandel.pdf",
  "integriteit.pdf",
  "bestuursreglement.pdf",
  "kandidaatstellingsreglement.pdf",
]);

const PRIVILEGED_DOC_ROLES = new Set<string>([
  "admin",
  "superadmin",
  "voorzitter",
  "secretaris",
  "penningmeester",
  "bestuurslid",
  "bestuur",
  "fractievoorzitter",
  "raadslid",
  "fractie",
  "fractielid",
  "commissielid",
  "key-user",
  "vrijwilliger",
  "campagne",
  "redactie",
]);

const ALLOWED_DOC_FILE_EXTS = new Set<string>([
  ".pdf",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".doc",
  ".docx",
  ".xlsx",
  ".csv",
]);

export function getPrivateDocumentsDir(): string {
  return path.join(process.cwd(), "data", "private-uploads", "documents");
}

export function getPrivateFractiestukkenDir(): string {
  return path.join(process.cwd(), "data", "private-uploads", "fractiestukken");
}

/**
 * Determines whether a document record in db.documents is public / legal
 * (accessible to all authenticated users and public governance views) vs. confidential.
 */
export function isPublicOrLegalDocument(doc: any): boolean {
  if (!doc || typeof doc !== "object") return false;
  if (doc.isPublic === true) return true;

  const conf = String(doc.confidentiality || "").toLowerCase().trim();
  const cat = String(doc.category || "").toLowerCase().trim();

  const explicitlyConfidential =
    conf.includes("vertrouwelijk") ||
    conf.includes("alleen leden") ||
    conf.includes("intern") ||
    conf.includes("geheim");

  if (!explicitlyConfidential && (conf.includes("openbaar") || conf.includes("publiek"))) {
    return true;
  }

  if (
    !explicitlyConfidential &&
    (cat.includes("juridisch") ||
      cat.includes("privacy") ||
      cat.includes("voorwaarden") ||
      cat.includes("reglement"))
  ) {
    return true;
  }

  return false;
}

/**
 * Checks if an authenticated user is authorized to view confidential member/party documents.
 * Requires active account, no GDPR processing restriction, and either a privileged party role
 * or active membership (isFullMember / isLid).
 */
export function canAccessConfidentialDocuments(user: any, safeUser?: any): boolean {
  if (!user || user.isActive === false || user.processingRestricted === true) {
    return false;
  }
  const role = String(user.role || "").toLowerCase().trim();
  if (PRIVILEGED_DOC_ROLES.has(role)) {
    return true;
  }
  const target = safeUser || user;
  return Boolean(target.isFullMember || target.isLid || user.isFullMember || user.isLid);
}

/**
 * Validates document `fileUrl` to block XSS schemes (javascript:, data:, vbscript:)
 * and traversal paths while allowing internal document endpoints and HTTPS URLs.
 */
export function isSafeDocumentFileUrl(rawUrl: unknown): boolean {
  if (rawUrl === undefined || rawUrl === null || rawUrl === "") return true;
  if (typeof rawUrl !== "string") return false;

  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  if (trimmed.length > 1024 || Array.from(trimmed).some((ch) => ch.charCodeAt(0) < 32)) {
    return false;
  }

  // Strip whitespace before scheme inspection
  const normalizedSchemeCheck = trimmed.replace(/\s+/g, "").toLowerCase();
  if (
    normalizedSchemeCheck.startsWith("javascript:") ||
    normalizedSchemeCheck.startsWith("vbscript:") ||
    normalizedSchemeCheck.startsWith("data:") ||
    normalizedSchemeCheck.startsWith("file:") ||
    normalizedSchemeCheck.startsWith("blob:")
  ) {
    return false;
  }

  if (trimmed.startsWith("/")) {
    if (trimmed.includes("..") || trimmed.startsWith("//")) return false;
    return (
      trimmed.startsWith("/api/member-documents/file/") ||
      trimmed.startsWith("/api/document/view") ||
      trimmed.startsWith("/uploads/documents/") ||
      trimmed.startsWith("/uploads/party-programs/") ||
      trimmed.startsWith("/uploads/stemgedrag/") ||
      trimmed.startsWith("/assets/")
    );
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Extracts normalized lowercase basenames from a document's fileUrl / fileName.
 */
export function extractDocumentBasenames(doc: any): string[] {
  const names: string[] = [];
  const addCandidate = (raw: string) => {
    if (!raw) return;
    const base = path.basename(raw.split("?")[0].replace(/\\/g, "/")).trim();
    if (base) {
      names.push(base.toLowerCase());
      try {
        const decoded = path.basename(decodeURIComponent(base)).trim();
        if (decoded) names.push(decoded.toLowerCase());
      } catch {
        // Ignore malformed URI encoding
      }
    }
  };

  if (typeof doc?.fileUrl === "string" && doc.fileUrl.trim()) {
    const urlStr = doc.fileUrl.trim();
    if (urlStr.includes("file=")) {
      try {
        const parsed = new URL(urlStr, "https://local.invalid");
        const qFile = parsed.searchParams.get("file") || parsed.searchParams.get("path");
        if (qFile) addCandidate(qFile);
      } catch {
        addCandidate(urlStr);
      }
    } else {
      addCandidate(urlStr);
    }
  }

  if (typeof doc?.fileName === "string" && doc.fileName.trim()) {
    addCandidate(doc.fileName.trim());
  }

  return Array.from(new Set(names));
}

/**
 * Returns a lowercase Set of all filenames referenced by confidential (non-public)
 * documents in `db.documents`, excluding core public party governance PDFs.
 */
export function getConfidentialDocumentFilenames(db: any): Set<string> {
  const confidential = new Set<string>();
  const docs = Array.isArray(db?.documents) ? db.documents : [];
  for (const doc of docs) {
    if (isPublicOrLegalDocument(doc)) continue;
    for (const name of extractDocumentBasenames(doc)) {
      if (!PUBLIC_GOVERNANCE_FILENAMES.has(name)) {
        confidential.add(name);
      }
    }
  }
  return confidential;
}

export interface DocumentRouterDeps {
  getDb: () => any;
  saveDb: (db: any) => void;
  requireAuth: express.RequestHandler;
  requireSecretaryOrAdmin: express.RequestHandler;
  uploadSingleFile: express.RequestHandler;
  getSafeUserWithMembership?: (user: any) => any;
}

/**
 * Modular Express Router for exclusive member documents, private document streaming,
 * public legal documents, and secretary/admin document library CRUD.
 */
export function createDocumentRouter(deps: DocumentRouterDeps): express.Router {
  const {
    getDb,
    saveDb,
    requireAuth,
    requireSecretaryOrAdmin,
    uploadSingleFile,
    getSafeUserWithMembership,
  } = deps;
  const router = express.Router();

  // Authenticated streaming endpoint for member/confidential documents stored outside public/
  router.get("/api/member-documents/file/:filename", requireAuth, (req: any, res: any) => {
    const rawName = typeof req.params.filename === "string" ? req.params.filename : "";
    if (!rawName || rawName.length > 255 || rawName.includes("..") || rawName.includes("\0") || /[\r\n/\\]/.test(rawName)) {
      return res.status(403).json({ error: "Toegang geweigerd: Ongeldige bestandsnaam." });
    }

    const baseName = path.basename(rawName);
    let decodedName = baseName;
    try {
      decodedName = path.basename(decodeURIComponent(baseName));
    } catch {
      decodedName = baseName;
    }

    if (decodedName.includes("..") || decodedName.includes("\0") || /[\r\n/\\]/.test(decodedName)) {
      return res.status(403).json({ error: "Toegang geweigerd: Ongeldige bestandsnaam." });
    }

    const ext = path.extname(decodedName).toLowerCase();
    if (!ext || !ALLOWED_DOC_FILE_EXTS.has(ext)) {
      return res.status(403).json({ error: "Toegang geweigerd: Bestandsextensie niet toegestaan." });
    }

    const db = getDb();
    const lowerCandidates = new Set([baseName.toLowerCase(), decodedName.toLowerCase()]);
    const isGovernancePublic = Array.from(lowerCandidates).some((n) => PUBLIC_GOVERNANCE_FILENAMES.has(n));
    const matchingDocs = (db.documents || []).filter((d: any) =>
      extractDocumentBasenames(d).some((n) => lowerCandidates.has(n))
    );
    const isExplicitlyPublic =
      isGovernancePublic || (matchingDocs.length > 0 && matchingDocs.every((d: any) => isPublicOrLegalDocument(d)));

    const safeUser = getSafeUserWithMembership ? getSafeUserWithMembership(req.user) : req.user;
    if (!isExplicitlyPublic && !canAccessConfidentialDocuments(req.user, safeUser)) {
      return res.status(403).json({
        error: "Dit vertrouwelijke document is alleen toegankelijk voor bevoegde leden.",
      });
    }

    const cwd = process.cwd();
    const allowedDirs = [
      getPrivateDocumentsDir(),
      getPrivateFractiestukkenDir(),
      path.join(cwd, "public", "uploads", "documents"),
      path.join(cwd, "dist", "uploads", "documents"),
      path.join(cwd, "public", "uploads", "fractiestukken"),
      path.join(cwd, "dist", "uploads", "fractiestukken"),
    ];

    const resolved =
      resolveConfinedFile(allowedDirs, baseName) || resolveConfinedFile(allowedDirs, decodedName);
    if (!resolved) {
      return res.status(404).json({ error: `Document '${baseName}' kon niet worden gevonden.` });
    }

    const safeHeaderName = path.basename(resolved).replace(/["\r\n]/g, "");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", isExplicitlyPublic ? "public, max-age=3600" : "private, no-store");
    if (ext === ".pdf") {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${safeHeaderName}"`);
    } else if (ext === ".jpg" || ext === ".jpeg") {
      res.setHeader("Content-Type", "image/jpeg");
    } else if (ext === ".png") {
      res.setHeader("Content-Type", "image/png");
    } else if (ext === ".webp") {
      res.setHeader("Content-Type", "image/webp");
    } else {
      res.setHeader("Content-Disposition", `attachment; filename="${safeHeaderName}"`);
    }
    return res.sendFile(resolved);
  });

  // Get all documents for authenticated members (filtered by membership/role)
  router.get("/api/member-documents", requireAuth, (req: any, res: any) => {
    try {
      const db = getDb();
      const safeUser = getSafeUserWithMembership ? getSafeUserWithMembership(req.user) : req.user;
      const allowConfidential = canAccessConfidentialDocuments(req.user, safeUser);

      const documents = (db.documents || [])
        .filter((doc: any) => allowConfidential || isPublicOrLegalDocument(doc))
        .slice()
        .sort((a: any, b: any) => {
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

  // Get single document by ID (enforces membership/role check on confidential documents)
  router.get("/api/member-documents/:id", requireAuth, (req: any, res: any) => {
    try {
      const db = getDb();
      const doc = (db.documents || []).find((d: any) => d.id === req.params.id);
      if (!doc) {
        return res.status(404).json({ error: "Document niet gevonden" });
      }
      const safeUser = getSafeUserWithMembership ? getSafeUserWithMembership(req.user) : req.user;
      if (!isPublicOrLegalDocument(doc) && !canAccessConfidentialDocuments(req.user, safeUser)) {
        return res.status(403).json({
          error: "Dit vertrouwelijke document is alleen toegankelijk voor bevoegde leden.",
        });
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

  // Admin & Secretaris: Upload a confidential PDF or document file to private storage (outside public/ & dist/)
  router.post(
    "/api/admin/documents/upload",
    requireAuth,
    requireSecretaryOrAdmin,
    uploadSingleFile,
    (req: any, res: any) => {
      if (!req.file) {
        return res.status(400).json({ error: "Geen bestand geüpload" });
      }
      const url = `/api/member-documents/file/${encodeURIComponent(req.file.filename)}`;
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
    } = req.body || {};

    if (typeof title !== "string" || !title.trim() || title.trim().length > 240) {
      return res.status(400).json({ error: "Titel is verplicht (maximaal 240 tekens)." });
    }

    if (!isSafeDocumentFileUrl(fileUrl)) {
      return res.status(400).json({
        error: "Ongeldige bestands-URL. Gebruik uitsluitend een geüpload documentpad of een veilige HTTPS-link.",
      });
    }

    const db = getDb();
    if (!db.documents) db.documents = [];

    const newDoc = {
      id: "doc-" + Date.now() + "-" + Math.random().toString(36).substring(2, 7),
      title: title.trim(),
      description: typeof description === "string" ? description.trim().slice(0, 4000) : "",
      category: typeof category === "string" && category.trim() ? category.trim().slice(0, 120) : "Algemeen",
      confidentiality:
        typeof confidentiality === "string" && confidentiality.trim()
          ? confidentiality.trim().slice(0, 120)
          : "Vertrouwelijk - Alleen Leden",
      date: typeof date === "string" && date.trim() ? date.trim().slice(0, 32) : new Date().toISOString().split("T")[0],
      fileUrl: typeof fileUrl === "string" ? fileUrl.trim() : "",
      fileName: typeof fileName === "string" ? fileName.trim().slice(0, 255) : "",
      fileSize: typeof fileSize === "string" && fileSize.trim() ? fileSize.trim().slice(0, 40) : "1.0 MB",
      pageCount: Number(pageCount) || 1,
      content: typeof content === "string" ? content : "",
      author:
        typeof author === "string" && author.trim()
          ? author.trim().slice(0, 120)
          : req.user.fullName || req.user.username || "Secretaris",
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
    } = req.body || {};

    if (fileUrl !== undefined && !isSafeDocumentFileUrl(fileUrl)) {
      return res.status(400).json({
        error: "Ongeldige bestands-URL. Gebruik uitsluitend een geüpload documentpad of een veilige HTTPS-link.",
      });
    }

    if (title !== undefined && (typeof title !== "string" || !title.trim() || title.trim().length > 240)) {
      return res.status(400).json({ error: "Titel is ongeldig (maximaal 240 tekens)." });
    }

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
      description:
        description !== undefined && typeof description === "string"
          ? description.trim().slice(0, 4000)
          : existing.description,
      category:
        category !== undefined && typeof category === "string"
          ? category.trim().slice(0, 120)
          : existing.category,
      confidentiality:
        confidentiality !== undefined && typeof confidentiality === "string"
          ? confidentiality.trim().slice(0, 120)
          : existing.confidentiality,
      date: date !== undefined && typeof date === "string" ? date.trim().slice(0, 32) : existing.date,
      fileUrl: fileUrl !== undefined && typeof fileUrl === "string" ? fileUrl.trim() : existing.fileUrl,
      fileName:
        fileName !== undefined && typeof fileName === "string"
          ? fileName.trim().slice(0, 255)
          : existing.fileName,
      fileSize:
        fileSize !== undefined && typeof fileSize === "string"
          ? fileSize.trim().slice(0, 40)
          : existing.fileSize,
      pageCount: pageCount !== undefined ? Number(pageCount) : existing.pageCount,
      content: content !== undefined && typeof content === "string" ? content : existing.content,
      author:
        author !== undefined && typeof author === "string"
          ? author.trim().slice(0, 120)
          : existing.author,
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
