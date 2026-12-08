import express from "express";
import fs from "fs";
import path from "path";
import {
  PUBLIC_GOVERNANCE_FILENAMES,
  canAccessConfidentialDocuments,
  getConfidentialDocumentFilenames,
  getPrivateDocumentsDir,
  getPrivateFractiestukkenDir,
} from "./documentRoutes.js";

export interface DataproductRouterDeps {
  ensureBestuurDocumentPdf: (filename: string) => Promise<string | null>;
  optionalAuth?: express.RequestHandler;
  getDb?: () => any;
  getSafeUserWithMembership?: (user: any) => any;
}

/**
 * Resolves a filename inside one of the explicitly allowed base directories with
 * strict path traversal & symlink confinement (`resolved.startsWith(baseDir + path.sep)`
 * followed by `realpathSync` verification).
 */
export function resolveConfinedFile(allowedDirs: string[], targetSubPath: string): string | null {
  for (const rawBase of allowedDirs) {
    const baseDir = path.resolve(rawBase);
    const resolved = path.resolve(baseDir, targetSubPath);
    if (!resolved.startsWith(baseDir + path.sep)) {
      continue;
    }
    if (!fs.existsSync(resolved)) {
      continue;
    }
    try {
      if (!fs.statSync(resolved).isFile()) continue;
      const realResolved = fs.realpathSync(resolved);
      const realBase = fs.realpathSync(baseDir);
      if (!realResolved.startsWith(realBase + path.sep)) {
        continue;
      }
      return realResolved;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Modular Express Router for confined document streaming, interactive HTML dataproducts,
 * official party PDFs, and external party election program PDFs stored in persistent uploads.
 */
export function createDataproductRouter(deps: DataproductRouterDeps): express.Router {
  const { ensureBestuurDocumentPdf, optionalAuth, getDb, getSafeUserWithMembership } = deps;
  const router = express.Router();
  const maybeAuth: express.RequestHandler =
    optionalAuth || ((_req: any, _res: any, next: any) => next());

  // Guaranteed document streaming endpoint that Nginx static regex will NEVER intercept.
  // Public governance PDFs, public raadsstukken, stemgedrag & party programs remain public;
  // confidential member documents and fractiestukken require authenticated authorized membership.
  router.get("/api/document/view", maybeAuth, async (req: any, res: any) => {
    const rawFile = req.query.file || req.query.path || "";
    if (!rawFile || typeof rawFile !== "string" || rawFile.length > 512) {
      return res.status(400).json({ error: "Geen geldig bestandspad opgegeven" });
    }

    if (rawFile.includes("\0") || rawFile.includes("..") || /[\r\n]/.test(rawFile)) {
      return res.status(403).json({ error: "Toegang geweigerd: Ongeldig bestandspad." });
    }

    const forbiddenPatterns = [
      /\.sqlite/i,
      /\.db/i,
      /\.json/i,
      /\.env/i,
      /\.key/i,
      /\.ts$/i,
      /\.js$/i,
      /\.cjs$/i,
      /\.mjs$/i,
      /\.lock$/i,
      /\.sh$/i,
      /\.yml$/i,
      /\.yaml$/i,
      /\.config/i,
      /\.git/i,
      /node_modules/i,
      /vault/i,
      /database/i,
      /scripts\//i,
    ];

    if (forbiddenPatterns.some((rx) => rx.test(rawFile))) {
      console.warn(`[SECURITY JAIL] Poging tot toegang van verboden bestand geblokkeerd in /api/document/view: ${rawFile}`);
      return res.status(403).json({ error: "Toegang geweigerd: Onbevoegd bestandstype of systeembestand." });
    }

    const cleanPath = rawFile.replace(/\\/g, "/").replace(/^\/+/, "");
    const baseName = path.basename(cleanPath);
    let decodedName = baseName;
    try {
      decodedName = path.basename(decodeURIComponent(baseName));
    } catch {
      decodedName = baseName;
    }

    if (decodedName.includes("..") || decodedName.includes("\0") || /[\r\n]/.test(decodedName)) {
      return res.status(403).json({ error: "Toegang geweigerd: Ongeldige bestandsnaam." });
    }

    const ALLOWED_EXTS = new Set([".pdf", ".jpg", ".jpeg", ".png", ".webp", ".doc", ".docx", ".xlsx", ".csv"]);
    const requestedExt = path.extname(decodedName).toLowerCase();
    if (!requestedExt || !ALLOWED_EXTS.has(requestedExt)) {
      return res.status(403).json({ error: "Toegang geweigerd: Bestandsextensie niet toegestaan." });
    }

    const cwd = process.cwd();
    const relClean = cleanPath.replace(/^public\//, "").replace(/^dist\//, "");
    const safeSanitizedName = decodedName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const lowerCleanPath = cleanPath.toLowerCase();
    const lowerNames = new Set([
      baseName.toLowerCase(),
      decodedName.toLowerCase(),
      safeSanitizedName.toLowerCase(),
    ]);
    const isGovernancePdf = Array.from(lowerNames).some((n) => PUBLIC_GOVERNANCE_FILENAMES.has(n));

    // Check whether the requested file is confidential (fractiestuk, private-upload, or confidential db.documents entry)
    const privateDirs = [getPrivateDocumentsDir(), getPrivateFractiestukkenDir()];
    const existsInPrivateStorage =
      !isGovernancePdf &&
      Boolean(
        resolveConfinedFile(privateDirs, baseName) ||
          resolveConfinedFile(privateDirs, decodedName) ||
          resolveConfinedFile(privateDirs, safeSanitizedName)
      );
    const existsInLegacyFractie =
      !isGovernancePdf &&
      Boolean(
        resolveConfinedFile(
          [
            path.join(cwd, "public", "uploads", "fractiestukken"),
            path.join(cwd, "dist", "uploads", "fractiestukken"),
          ],
          baseName
        ) ||
          resolveConfinedFile(
            [
              path.join(cwd, "public", "uploads", "fractiestukken"),
              path.join(cwd, "dist", "uploads", "fractiestukken"),
            ],
            decodedName
          )
      );
    const confidentialNames = getDb ? getConfidentialDocumentFilenames(getDb()) : new Set<string>();
    const matchesConfidentialRecord =
      !isGovernancePdf && Array.from(lowerNames).some((n) => confidentialNames.has(n));
    const targetsConfidentialPath =
      !isGovernancePdf &&
      (lowerCleanPath.includes("fractiestukken/") || lowerCleanPath.includes("private-uploads/"));

    const requiresMemberAuthorization =
      existsInPrivateStorage ||
      existsInLegacyFractie ||
      matchesConfidentialRecord ||
      targetsConfidentialPath;

    if (requiresMemberAuthorization) {
      if (!req.user) {
        return res.status(401).json({
          error: "Inloggen is vereist om dit vertrouwelijke document te openen.",
        });
      }
      const safeUser = getSafeUserWithMembership ? getSafeUserWithMembership(req.user) : req.user;
      if (!canAccessConfidentialDocuments(req.user, safeUser)) {
        return res.status(403).json({
          error: "Dit vertrouwelijke document is alleen toegankelijk voor bevoegde leden.",
        });
      }
    }

    const candidatePairs: Array<{ base: string; target: string }> = [];

    if (requiresMemberAuthorization) {
      candidatePairs.push(
        { base: getPrivateDocumentsDir(), target: baseName },
        { base: getPrivateDocumentsDir(), target: decodedName },
        { base: getPrivateDocumentsDir(), target: safeSanitizedName },
        { base: getPrivateFractiestukkenDir(), target: baseName },
        { base: getPrivateFractiestukkenDir(), target: decodedName },
        { base: path.join(cwd, "public", "uploads", "fractiestukken"), target: baseName },
        { base: path.join(cwd, "dist", "uploads", "fractiestukken"), target: baseName },
        { base: path.join(cwd, "public", "uploads", "fractiestukken"), target: decodedName },
        { base: path.join(cwd, "dist", "uploads", "fractiestukken"), target: decodedName }
      );
    }

    candidatePairs.push(
      { base: path.join(cwd, "public"), target: relClean },
      { base: path.join(cwd, "dist"), target: relClean },
      { base: path.join(cwd, "public", "uploads", "documents"), target: baseName },
      { base: path.join(cwd, "dist", "uploads", "documents"), target: baseName },
      { base: path.join(cwd, "public", "uploads", "documents"), target: decodedName },
      { base: path.join(cwd, "dist", "uploads", "documents"), target: decodedName },
      { base: path.join(cwd, "public", "uploads", "party-programs"), target: baseName },
      { base: path.join(cwd, "public", "uploads", "party-programs"), target: decodedName },
      { base: path.join(cwd, "public", "uploads"), target: baseName },
      { base: path.join(cwd, "dist", "uploads"), target: baseName },
      { base: path.join(cwd, "public", "uploads"), target: decodedName },
      { base: path.join(cwd, "dist", "uploads"), target: decodedName },
      { base: path.join(cwd, "public", "uploads", "documents"), target: safeSanitizedName },
      { base: path.join(cwd, "dist", "uploads", "documents"), target: safeSanitizedName },
      { base: path.join(cwd, "public", "uploads", "stemgedrag"), target: baseName },
      { base: path.join(cwd, "dist", "uploads", "stemgedrag"), target: baseName }
    );

    for (const candidate of candidatePairs) {
      const realResolved = resolveConfinedFile([candidate.base], candidate.target);
      if (realResolved) {
        const ext = path.extname(realResolved).toLowerCase();
        const safeHeaderName = path.basename(realResolved).replace(/["\r\n]/g, "");
        res.setHeader("X-Content-Type-Options", "nosniff");
        if (requiresMemberAuthorization) {
          res.setHeader("Cache-Control", "private, no-store");
        }
        if (ext === ".pdf") {
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", `inline; filename="${safeHeaderName}"`);
        } else if (ext === ".jpg" || ext === ".jpeg") {
          res.setHeader("Content-Type", "image/jpeg");
        } else if (ext === ".png") {
          res.setHeader("Content-Type", "image/png");
        } else if (ext === ".webp") {
          res.setHeader("Content-Type", "image/webp");
        }
        return res.sendFile(realResolved);
      }
    }

    // Only synthesize official default PDF on-demand if requested file matches known party governance PDFs
    let targetPdfName = "";
    if (baseName === "statuten_osl.pdf" || baseName === "statuten_lijstvanandel.pdf" || baseName === "statuten.pdf") {
      targetPdfName = baseName === "statuten_lijstvanandel.pdf" ? "statuten_lijstvanandel.pdf" : "statuten_osl.pdf";
    } else if (baseName === "huishoudelijk_reglement.pdf" || baseName === "huishoudelijk.pdf") {
      targetPdfName = "huishoudelijk_reglement.pdf";
    } else if (baseName === "integriteitscode_osl.pdf" || baseName === "integriteitscode_lijstvanandel.pdf" || baseName === "integriteit.pdf") {
      targetPdfName = baseName === "integriteitscode_lijstvanandel.pdf" ? "integriteitscode_lijstvanandel.pdf" : "integriteitscode_osl.pdf";
    } else if (baseName === "bestuursreglement.pdf") {
      targetPdfName = "bestuursreglement.pdf";
    } else if (baseName === "kandidaatstellingsreglement.pdf") {
      targetPdfName = "kandidaatstellingsreglement.pdf";
    }

    if (targetPdfName) {
      try {
        const genPath = await ensureBestuurDocumentPdf(targetPdfName);
        if (genPath && fs.existsSync(genPath)) {
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", `inline; filename="${targetPdfName}"`);
          return res.sendFile(genPath);
        }
      } catch (genErr) {
        console.warn(`[DOC VIEW] Kon PDF niet on-demand genereren voor ${targetPdfName}:`, genErr);
      }
    }

    return res.status(404).json({ error: `Document '${baseName}' kon niet worden gevonden op de server.` });
  });

  // Dedicated direct routes for core party documents
  const partyDocShortcuts: Array<{ routes: string[]; filename: string }> = [
    { routes: ["/statuten", "/statuten.pdf", "/api/statuten"], filename: "statuten_osl.pdf" },
    { routes: ["/huishoudelijk-reglement", "/huishoudelijk-reglement.pdf", "/api/huishoudelijk-reglement"], filename: "huishoudelijk_reglement.pdf" },
    { routes: ["/integriteitscode", "/integriteitscode.pdf", "/api/integriteitscode"], filename: "integriteitscode_osl.pdf" },
    { routes: ["/bestuursreglement", "/bestuursreglement.pdf", "/api/bestuursreglement"], filename: "bestuursreglement.pdf" },
    { routes: ["/kandidaatstellingsreglement", "/kandidaatstellingsreglement.pdf", "/api/kandidaatstellingsreglement"], filename: "kandidaatstellingsreglement.pdf" },
  ];

  for (const docShortcut of partyDocShortcuts) {
    router.get(docShortcut.routes, async (_req: any, res: any) => {
      try {
        const genPath = await ensureBestuurDocumentPdf(docShortcut.filename);
        if (genPath && fs.existsSync(genPath)) {
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", `inline; filename="${docShortcut.filename}"`);
          return res.sendFile(genPath);
        }
      } catch {
        // Fallback to /api/document/view
      }
      res.redirect(`/api/document/view?file=${encodeURIComponent(docShortcut.filename)}`);
    });
  }

  // Dedicated alias for organization docs
  router.get("/api/organization-docs/view", (req: any, res: any) => {
    const file = typeof req.query.file === "string" ? req.query.file : typeof req.query.path === "string" ? req.query.path : "";
    res.redirect(`/api/document/view?file=${encodeURIComponent(file)}`);
  });

  // Serve party election program PDFs from persistent upload storage (keeps /assets/aistudio/*.pdf links working without storing 40+ MB in Git)
  router.get(["/assets/aistudio/:filename", "/uploads/party-programs/:filename"], (req: any, res: any) => {
    const rawName = typeof req.params.filename === "string" ? req.params.filename : "";
    if (!rawName || rawName.includes("..") || rawName.includes("\0") || /[\r\n/\\]/.test(rawName)) {
      return res.status(403).json({ error: "Toegang geweigerd: Ongeldige bestandsnaam." });
    }
    const baseName = path.basename(rawName);
    if (!/^[a-zA-Z0-9._-]+\.pdf$/i.test(baseName)) {
      return res.status(403).json({ error: "Toegang geweigerd: Alleen PDF-verkiezingsprogramma's zijn toegestaan." });
    }

    const cwd = process.cwd();
    const realResolved = resolveConfinedFile(
      [
        path.join(cwd, "public", "uploads", "party-programs"),
        path.join(cwd, "dist", "uploads", "party-programs"),
        path.join(cwd, "data", "party-programs"),
        path.join(cwd, "public", "assets", "aistudio"),
      ],
      baseName
    );

    if (!realResolved) {
      return res.status(404).json({ error: `Verkiezingsprogramma '${baseName}' niet gevonden.` });
    }

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${baseName}"`);
    res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
    return res.sendFile(realResolved);
  });

  // Guaranteed endpoint for viewing and embedding interactive .html dataproducts (Folium kaarten, Plotly etc.)
  // Strict path confinement (path.resolve + trailing path.sep + realpathSync) & opaque-origin CSP sandbox (no allow-same-origin)
  router.get("/api/dataproduct/view", (req: any, res: any) => {
    const rawFile = req.query.file || req.query.path || "";
    if (!rawFile || typeof rawFile !== "string" || rawFile.length > 512) {
      return res.status(400).json({ error: "Geen geldig bestandspad opgegeven." });
    }

    if (rawFile.includes("\0") || rawFile.includes("..") || /[\r\n]/.test(rawFile)) {
      return res.status(403).json({ error: "Toegang geweigerd: Ongeldig bestandspad." });
    }

    const normalizedInput = rawFile.replace(/\\/g, "/").replace(/^\/+/, "");
    const baseName = path.basename(normalizedInput);
    if (!/^[a-zA-Z0-9._-]+\.html?$/i.test(baseName)) {
      return res.status(403).json({ error: "Toegang geweigerd: Alleen veilige interactieve HTML dataproducten zijn toegestaan." });
    }

    const cwd = process.cwd();
    const allowedDirs = [
      path.resolve(cwd, "public", "uploads", "dataproducts"),
      path.resolve(cwd, "dist", "uploads", "dataproducts"),
      path.resolve(cwd, "public", "uploads"),
      path.resolve(cwd, "dist", "uploads"),
    ];

    const realResolved = resolveConfinedFile(allowedDirs, baseName);
    if (!realResolved) {
      return res.status(404).json({ error: `Dataproduct '${baseName}' kon niet worden gevonden op de server.` });
    }

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "no-referrer");
    // Opaque-origin sandbox CSP: allows interactive visualizations (scripts/forms/popups)
    // while strictly blocking same-origin access to admin cookies, localStorage, or parent DOM.
    res.setHeader(
      "Content-Security-Policy",
      "sandbox allow-scripts allow-forms allow-popups; default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'"
    );

    try {
      let htmlContent = fs.readFileSync(realResolved, "utf-8");
      const responsiveStyle = `<style>html,body{max-width:100%!important;overflow-x:hidden!important;}iframe,canvas,svg,img,table{max-width:100%!important;}</style>`;
      const resizeScript = `<script>
        (function() {
          function sendHeight() {
            try {
              var body = document.body, html = document.documentElement;
              var h = Math.max(
                body ? body.scrollHeight : 0,
                body ? body.offsetHeight : 0,
                html ? html.clientHeight : 0,
                html ? html.scrollHeight : 0,
                html ? html.offsetHeight : 0
              );
              if (h > 100) {
                window.parent.postMessage({ type: 'dataproduct-resize', height: h }, '*');
              }
            } catch(e) {}
          }
          window.addEventListener('load', sendHeight);
          window.addEventListener('resize', sendHeight);
          if (window.ResizeObserver && document.body) {
            try { new ResizeObserver(sendHeight).observe(document.body); } catch(e) {}
          }
          setInterval(sendHeight, 800);
          sendHeight();
        })();
      </script>`;
      if (htmlContent.includes("</head>")) {
        htmlContent = htmlContent.replace("</head>", `${responsiveStyle}</head>`);
      } else {
        htmlContent = `${responsiveStyle}${htmlContent}`;
      }
      if (htmlContent.includes("</body>")) {
        htmlContent = htmlContent.replace("</body>", `${resizeScript}</body>`);
      } else {
        htmlContent += resizeScript;
      }
      return res.send(htmlContent);
    } catch {
      return res.sendFile(realResolved);
    }
  });

  return router;
}
