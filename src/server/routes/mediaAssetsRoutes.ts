import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { getFeatureFlags } from "../featureFlags.js";
import { getClientIp, getPublicCaptchaConfig, issueBuiltinChallenge } from "../antiSpamService.js";
import {
  canAccessConfidentialDocuments,
  getConfidentialDocumentFilenames,
  getPrivateDocumentsDir,
  getPrivateFractiestukkenDir,
} from "./documentRoutes.js";
import { recordCouncilDocumentView } from "../sqliteDatabase.js";
import type { ServerRouteContext } from "../serverContext.js";

export function createMediaAssetsRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    getSafeSharp,
    uploadsPath,
    distUploadsPath,
    staticUploadsOptions,
    dataproductSandboxCsp: DATAPRODUCT_SANDBOX_CSP,
    optionalAuth,
    captchaChallengeLimiter,
    getSafeUserWithMembership,
  } = ctx;

  // Dedicated route for interactive .html dataproducts (Folium maps, Plotly graphs, etc.)
  router.get("/uploads/dataproducts/:filename", (req, res, next) => {
    const rawName = String(req.params.filename || "");
    if (!/^[a-zA-Z0-9._-]+\.html?$/i.test(rawName)) {
      return res.status(403).json({ error: "Toegang geweigerd: Alleen veilige HTML dataproducten zijn toegestaan." });
    }
    const safeFilename = path.basename(rawName);
    const allowedDirs = [
      path.resolve(uploadsPath, "dataproducts"),
      path.resolve(process.cwd(), "dist", "uploads", "dataproducts"),
      path.resolve(uploadsPath),
    ];
    for (const baseDir of allowedDirs) {
      const resolved = path.resolve(baseDir, safeFilename);
      if (!resolved.startsWith(baseDir + path.sep)) continue;
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Frame-Options", "SAMEORIGIN");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy", DATAPRODUCT_SANDBOX_CSP);
        return res.sendFile(resolved);
      }
    }
    next();
  });

  // Dedicated routes with cross-folder fallback for uploaded documents/PDFs
  router.get("/uploads/stemgedrag/:filename", (req, res, next) => {
    const safeFilename = path.basename(req.params.filename);
    const filePath = path.join(uploadsPath, "stemgedrag", safeFilename);
    if (fs.existsSync(filePath)) {
      if (filePath.endsWith('.pdf')) {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'inline');
      }
      return res.sendFile(filePath);
    }
    const fallbackPath = path.join(uploadsPath, "documents", safeFilename);
    if (fs.existsSync(fallbackPath)) {
      if (fallbackPath.endsWith('.pdf')) {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'inline');
      }
      return res.sendFile(fallbackPath);
    }
    next();
  });

  router.get("/uploads/documents/:filename", async (req, res, next) => {
    const safeFilename = path.basename(req.params.filename.trim());
    let decodedFilename = safeFilename;
    try {
      decodedFilename = path.basename(decodeURIComponent(req.params.filename.trim()));
    } catch {
      decodedFilename = safeFilename;
    }

    // Never serve confidential member documents through unauthenticated static /uploads/documents/:filename
    const confidentialNames = getConfidentialDocumentFilenames(getDb());
    if (
      confidentialNames.has(safeFilename.toLowerCase()) ||
      confidentialNames.has(decodedFilename.toLowerCase())
    ) {
      return res.status(403).json({
        error: "Toegang geweigerd: Dit vertrouwelijke document is alleen toegankelijk na inloggen via het ledenportaal.",
      });
    }

    const candidatePaths = [
      path.join(uploadsPath, "documents", safeFilename),
      path.join(distUploadsPath, "documents", safeFilename),
      path.join(uploadsPath, safeFilename),
      path.join(distUploadsPath, safeFilename),
      path.join(uploadsPath, "stemgedrag", safeFilename),
      path.join(process.cwd(), "public", "uploads", "documents", safeFilename),
      path.join(process.cwd(), "dist", "uploads", "documents", safeFilename),
      path.join(process.cwd(), "public", "uploads", safeFilename)
    ];

    for (const filePath of candidatePaths) {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        if (filePath.endsWith('.pdf')) {
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
        }
        try {
          recordCouncilDocumentView({
            filename: safeFilename,
            title: safeFilename,
            dossierName: "Bestuurs- en Organisatie Documenten",
            documentId: null,
            userId: null,
            userName: "Anoniem",
            userEmail: null,
            userRole: "Gast / Bezoeker",
            isAnonymous: true,
            source: "direct_access",
            ip: getClientIp(req),
            userAgent: req.headers["user-agent"] || "",
          });
        } catch (_e) {
          // Ignore audit logging error on direct file access
        }
        return res.sendFile(filePath);
      }
    }

    // Try resolving real municipal archive URL from metadata / councilAgendaTopics before returning 404
    if (safeFilename.toLowerCase().endsWith(".pdf")) {
      const resolvedCouncil = resolveCouncilDocumentUrlByName(safeFilename);
      if (resolvedCouncil?.url) {
        const params = new URLSearchParams({
          url: resolvedCouncil.url,
          title: resolvedCouncil.title,
          filename: resolvedCouncil.filename,
        });
        return res.redirect(302, `/api/council/document-proxy?${params.toString()}`);
      }

      // Only generate party governance PDFs for recognized organization/board filenames (never random council files)
      const lower = safeFilename.toLowerCase();
      const orgFiles = new Set([
        "statuten_osl.pdf",
        "statuten_lijstvanandel.pdf",
        "statuten.pdf",
        "huishoudelijk_reglement.pdf",
        "huishoudelijk.pdf",
        "integriteitscode_osl.pdf",
        "integriteitscode_lijstvanandel.pdf",
        "integriteitscode.pdf",
        "integriteit.pdf",
        "bestuursreglement.pdf",
        "kandidaatstellingsreglement.pdf",
      ]);
      const dbOrgDocs = Array.isArray(getDb().organizationDocs) ? getDb().organizationDocs : [];
      const isKnownOrgDoc = orgFiles.has(lower) || dbOrgDocs.some((d: any) => String(d.fileName || "").toLowerCase() === lower);

      if (isKnownOrgDoc) {
        try {
          const genPath = await ensureBestuurDocumentPdf(safeFilename);
          if (genPath && fs.existsSync(genPath)) {
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Disposition", `inline; filename="${safeFilename}"`);
            return res.sendFile(genPath);
          }
        } catch (err) {
          console.warn(`[DOC VIEW] Kon bestuursdocument niet on-demand genereren voor ${safeFilename}:`, err);
        }
      }
    }

    next();
  });

  // Confidential fractiestukken endpoint — strictly requires authenticated authorized membership
  router.get(
    "/uploads/fractiestukken/:filename",
    (req: any, res: any, next: any) => optionalAuth(req, res, next),
    async (req: any, res: any) => {
      if (!req.user) {
        return res.status(401).json({
          error: "Inloggen is vereist om vertrouwelijke fractiestukken te bekijken.",
        });
      }
      const safeUser = getSafeUserWithMembership(req.user);
      if (!canAccessConfidentialDocuments(req.user, safeUser)) {
        return res.status(403).json({
          error: "Toegang geweigerd: Vertrouwelijke fractiestukken zijn alleen toegankelijk voor bevoegde leden.",
        });
      }

      const safeFilename = path.basename(req.params.filename.trim());
      const candidates = [
        path.join(getPrivateFractiestukkenDir(), safeFilename),
        path.join(getPrivateDocumentsDir(), safeFilename),
        path.join(uploadsPath, "fractiestukken", safeFilename),
        path.join(distUploadsPath, "fractiestukken", safeFilename),
        path.join(uploadsPath, "documents", safeFilename),
        path.join(distUploadsPath, "documents", safeFilename),
      ];

      for (const cand of candidates) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile() && fs.statSync(cand).size > 0) {
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Cache-Control", "private, no-store");
          if (cand.endsWith(".pdf")) {
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Disposition", `inline; filename="${safeFilename}"`);
          }
          return res.sendFile(cand);
        }
      }

      return res.status(404).json({ error: "Fractiestuk kon niet worden gevonden." });
    }
  );

  // Health and Version Check Endpoints for Platform and Dev Server Watchdog
  router.get("/api/health", (_req: any, res: any) => {
    res.status(200).json({ status: "healthy", timestamp: new Date().toISOString() });
  });

  router.get("/api/version", (_req: any, res: any) => {
    let versionData: any = { status: "ok", version: "1.0.0", timestamp: new Date().toISOString() };
    try {
      const verPath = path.join(process.cwd(), "dist", "version.json");
      if (fs.existsSync(verPath)) {
        versionData = { ...versionData, ...JSON.parse(fs.readFileSync(verPath, "utf-8")) };
      }
    } catch (_e) {
      // ignore version read error
    }
    res.status(200).json(versionData);
  });

  // Public feature-flag endpoint (dynamic per-request check of .env toggles)
  router.get("/api/features", (_req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json(getFeatureFlags());
  });

  const ALLOWED_IMAGE_WIDTHS = [128, 256, 320, 400, 480, 640, 768, 960, 1280, 1600];
  const snapImageWidth = (rawW: unknown): number | null => {
    const parsed = Number(rawW);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    for (const w of ALLOWED_IMAGE_WIDTHS) {
      if (parsed <= w) return w;
    }
    return 1600;
  };

  const imageCacheDir = path.join(uploadsPath, "image-cache");
  const getOrCreateOptimizedWebp = async (
    sourcePath: string,
    targetWidth: number | null
  ): Promise<string | null> => {
    const sharp = await getSafeSharp();
    if (!sharp) return null;
    try {
      const stat = fs.statSync(sourcePath);
      const effectiveW = targetWidth || 1600;
      const cacheKey = crypto
        .createHash("sha1")
        .update(`${sourcePath}|${stat.mtimeMs}|${stat.size}|${effectiveW}|webp78`)
        .digest("hex");
      if (!fs.existsSync(imageCacheDir)) {
        fs.mkdirSync(imageCacheDir, { recursive: true });
      }
      const cachedFile = path.join(imageCacheDir, `${cacheKey}.webp`);
      if (fs.existsSync(cachedFile) && fs.statSync(cachedFile).size > 0) {
        return cachedFile;
      }
      const tmpFile = `${cachedFile}.${process.pid}.${Date.now()}.tmp`;
      await sharp(sourcePath)
        .rotate()
        .resize({ width: effectiveW, withoutEnlargement: true })
        .webp({ quality: 78, alphaQuality: 90, effort: 4 })
        .toFile(tmpFile);
      fs.renameSync(tmpFile, cachedFile);
      return cachedFile;
    } catch {
      return null;
    }
  };

  // Guaranteed endpoint for viewing images (supports responsive width ?w= & WebP ?fmt=webp with disk cache)
  router.get("/api/image/view", async (req: any, res: any) => {
    const rawFile = req.query.file || req.query.path || "";
    if (!rawFile || typeof rawFile !== "string") {
      return res.status(400).json({ error: "Geen bestandspad opgegeven" });
    }

    let decodedFile = rawFile;
    try {
      decodedFile = decodeURIComponent(rawFile);
    } catch {
      decodedFile = rawFile;
    }

    const cleanPath = decodedFile.split("?")[0].replace(/^\/+/, "").replace(/\.\./g, "");
    const baseName = path.basename(cleanPath);
    const subdirs = ["news", "fractieleden", "stemgedrag", "wijken", "events", "videos", "documents", "dataproducts"];

    const candidatePaths = [
      path.join(process.cwd(), "public", cleanPath),
      path.join(process.cwd(), "dist", cleanPath),
      path.join(process.cwd(), "public", "uploads", baseName),
      path.join(process.cwd(), "dist", "uploads", baseName)
    ];

    for (const sub of subdirs) {
      candidatePaths.push(path.join(process.cwd(), "public", "uploads", sub, baseName));
      candidatePaths.push(path.join(process.cwd(), "dist", "uploads", sub, baseName));
    }

    const sendOriginal = (filePath: string) => {
      const ext = path.extname(filePath).toLowerCase();
      if (ext === ".png") res.setHeader("Content-Type", "image/png");
      else if (ext === ".jpg" || ext === ".jpeg") res.setHeader("Content-Type", "image/jpeg");
      else if (ext === ".webp") res.setHeader("Content-Type", "image/webp");
      else if (ext === ".svg") res.setHeader("Content-Type", "image/svg+xml");
      else if (ext === ".gif") res.setHeader("Content-Type", "image/gif");
      return res.sendFile(filePath, { dotfiles: "allow" }, (err: any) => {
        if (err && !res.headersSent) {
          res.status(404).json({ error: `Afbeelding '${baseName}' kon niet worden gelezen.` });
        }
      });
    };

    for (const p of candidatePaths) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
        const ext = path.extname(p).toLowerCase();
        const reqWidth = snapImageWidth(req.query.w);
        const wantsWebp =
          req.query.fmt === "webp" ||
          (req.query.fmt !== "raw" &&
            (reqWidth !== null || (req.headers.accept || "").includes("image/webp")));

        if (wantsWebp && /\.(png|jpe?g|webp)$/i.test(ext)) {
          const optimizedPath = await getOrCreateOptimizedWebp(p, reqWidth);
          if (optimizedPath) {
            if (req.query.fmt !== "webp") {
              res.setHeader("Vary", "Accept");
            }
            res.setHeader("Content-Type", "image/webp");
            return res.sendFile(optimizedPath, { dotfiles: "allow" }, (err: any) => {
              if (err && !res.headersSent) {
                sendOriginal(p);
              }
            });
          }
        }

        return sendOriginal(p);
      }
    }

    return res.status(404).json({ error: `Afbeelding '${baseName}' kon niet worden gevonden op de server.` });
  });

  // Dedicated high-performance Open Graph & WhatsApp Link Preview image optimizer (< 150KB, 1200x630 JPEG)
  const ogImageCache = new Map<string, { buffer: Buffer; timestamp: number }>();

  router.get("/api/og-image", async (req: any, res: any) => {
    try {
      const rawUrl = req.query.url || req.query.path || "";
      const targetStr = typeof rawUrl === "string" ? rawUrl.trim() : "";
      const cacheKey = targetStr || "default";

      // 1. Serve from in-memory cache if available (< 5ms response time)
      const cached = ogImageCache.get(cacheKey);
      if (cached && (Date.now() - cached.timestamp < 3600 * 1000 * 24)) {
        res.setHeader("Content-Type", "image/jpeg");
        res.setHeader("Content-Length", cached.buffer.length);
        res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400");
        res.setHeader("Access-Control-Allow-Origin", "*");
        return res.send(cached.buffer);
      }

      let inputBuffer: Buffer | null = null;

      // 2. Fetch external image URL (e.g. Cloudflare R2, Unsplash, YouTube)
      if (targetStr.startsWith("http://") || targetStr.startsWith("https://")) {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 4000);
          const response = await fetch(targetStr, {
            signal: controller.signal,
            headers: { "User-Agent": "OnafhankelijkSteenwijkerland-OGBot/1.0" }
          });
          clearTimeout(timeout);
          if (response.ok) {
            const arr = await response.arrayBuffer();
            inputBuffer = Buffer.from(arr);
          }
        } catch (fetchErr) {
          console.warn("[OG IMAGE] Kon externe afbeelding niet downloaden:", targetStr, fetchErr);
        }
      }

      // 3. Search local filesystem for the file if not loaded from URL
      if (!inputBuffer && targetStr) {
        const cleanPath = targetStr.split("?")[0].replace(/^\/+/, "").replace(/\.\./g, "");
        const baseName = path.basename(cleanPath);
        const subdirs = ["news", "events", "fractieleden", "wijken", "videos", "documents", "dataproducts"];

        const candidatePaths = [
          path.join(process.cwd(), "public", cleanPath),
          path.join(process.cwd(), "dist", cleanPath),
          path.join(process.cwd(), cleanPath),
          path.join(process.cwd(), "public", "assets", baseName),
          path.join(process.cwd(), "dist", "assets", baseName),
          path.join(process.cwd(), "public", "uploads", baseName),
          path.join(process.cwd(), "dist", "uploads", baseName),
        ];

        for (const sub of subdirs) {
          candidatePaths.push(path.join(process.cwd(), "public", "uploads", sub, baseName));
          candidatePaths.push(path.join(process.cwd(), "dist", "uploads", sub, baseName));
        }

        for (const p of candidatePaths) {
          if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            inputBuffer = fs.readFileSync(p);
            break;
          }
        }
      }

      // 4. Default fallback image if target was missing or unreadable
      if (!inputBuffer) {
        const defaultCandidates = [
          path.join(process.cwd(), "public", "assets", "markt-steenwijk.jpg"),
          path.join(process.cwd(), "dist", "assets", "markt-steenwijk.jpg"),
          path.join(process.cwd(), "public", "assets", "hero-banner.jpg"),
          path.join(process.cwd(), "public", "apple-touch-icon.png"),
        ];
        for (const p of defaultCandidates) {
          if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            inputBuffer = fs.readFileSync(p);
            break;
          }
        }
      }

      let finalBuffer: Buffer;
      const sharpLib = await getSafeSharp();

      if (inputBuffer) {
        if (sharpLib) {
          try {
            finalBuffer = await sharpLib(inputBuffer)
              .resize(1200, 630, {
                fit: "cover",
                position: "center",
              })
              .flatten({ background: { r: 15, g: 23, b: 42 } })
              .jpeg({
                quality: 82,
                progressive: true,
                mozjpeg: true,
              })
              .toBuffer();
          } catch {
            finalBuffer = inputBuffer;
          }
        } else {
          finalBuffer = inputBuffer;
        }
      } else {
        if (sharpLib) {
          try {
            finalBuffer = await sharpLib({
              create: {
                width: 1200,
                height: 630,
                channels: 3,
                background: { r: 15, g: 23, b: 42 },
              }
            })
              .jpeg({ quality: 82 })
              .toBuffer();
          } catch {
            finalBuffer = Buffer.from("");
          }
        } else {
          finalBuffer = Buffer.from("");
        }
      }

      // Cache eviction policy (keep max 200 entries in RAM)
      if (ogImageCache.size > 200) {
        const firstKey = ogImageCache.keys().next().value;
        if (firstKey) ogImageCache.delete(firstKey);
      }
      ogImageCache.set(cacheKey, { buffer: finalBuffer, timestamp: Date.now() });

      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Content-Length", finalBuffer.length);
      res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400");
      res.setHeader("Access-Control-Allow-Origin", "*");
      return res.send(finalBuffer);
    } catch (err) {
      console.error("[OG IMAGE FOUT]:", err);
      res.status(500).send("Fout bij genereren van preview afbeelding");
    }
  });

  // Automatic WebP + responsive width negotiation for direct /uploads/*.png|jpg requests
  const negotiateUploadedWebp = async (req: any, res: any, next: any) => {
    if (req.method !== "GET" || req.query.raw === "1" || req.query.download === "1") {
      return next();
    }
    let decodedPath = req.path || "";
    try {
      decodedPath = decodeURIComponent(decodedPath);
    } catch {
      decodedPath = req.path || "";
    }
    const reqPath = decodedPath.replace(/^\/+/, "").replace(/\.\./g, "");
    if (!/\.(png|jpe?g)$/i.test(reqPath)) {
      return next();
    }
    const reqWidth = snapImageWidth(req.query.w);
    const acceptsWebp = (req.headers.accept || "").includes("image/webp") || req.query.fmt === "webp";
    if (!acceptsWebp && !reqWidth) {
      return next();
    }
    const candidates = [
      path.join(uploadsPath, reqPath),
      path.join(distUploadsPath, reqPath),
    ];
    for (const cand of candidates) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        if (fs.statSync(cand).size <= 4096 && !reqWidth) {
          return next();
        }
        const optimized = await getOrCreateOptimizedWebp(cand, reqWidth);
        if (optimized) {
          res.setHeader("Access-Control-Allow-Origin", "*");
          res.setHeader("Vary", "Accept");
          res.setHeader("Content-Type", "image/webp");
          res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
          return res.sendFile(optimized, { dotfiles: "allow" }, (err: any) => {
            if (err && !res.headersSent) {
              next();
            }
          });
        }
        break;
      }
    }
    return next();
  };

  // Block internal metadata dumps, SQLite databases, env/key files, fractiestukken, and confidential member documents from direct static /uploads access
  const blockInternalUploads = (req: any, res: any, next: any) => {
    const rawPath = String(req.path || "");
    const p = rawPath.toLowerCase();
    if (
      p.includes("metadata_master") ||
      p.includes("raadsstukken_metadata") ||
      p.includes("network_graph.json") ||
      /\.(sqlite|sqlite-wal|sqlite-shm|db|env|key)$/i.test(p)
    ) {
      return res.status(404).json({ error: "Niet gevonden" });
    }
    if (p.includes("/fractiestukken/") || p.startsWith("/fractiestukken")) {
      return res.status(403).json({
        error: "Toegang geweigerd: Vertrouwelijke fractiestukken zijn alleen toegankelijk via het ledenportaal.",
      });
    }
    if (p.includes("/documents/")) {
      const base = path.basename(rawPath).toLowerCase();
      let decoded = base;
      try {
        decoded = path.basename(decodeURIComponent(rawPath)).toLowerCase();
      } catch {
        decoded = base;
      }
      const confidentialNames = getConfidentialDocumentFilenames(getDb());
      if (confidentialNames.has(base) || confidentialNames.has(decoded)) {
        return res.status(403).json({
          error: "Toegang geweigerd: Dit vertrouwelijke document is alleen toegankelijk na inloggen.",
        });
      }
    }
    return next();
  };

  // Serve static uploads from BOTH public/uploads AND dist/uploads
  router.use("/uploads", blockInternalUploads, negotiateUploadedWebp);
  router.use("/public/uploads", blockInternalUploads, negotiateUploadedWebp);
  router.use("/api/uploads", blockInternalUploads, negotiateUploadedWebp);
  router.use("/uploads", express.static(uploadsPath, staticUploadsOptions));
  router.use("/uploads", express.static(distUploadsPath, staticUploadsOptions));
  router.use("/public/uploads", express.static(uploadsPath, staticUploadsOptions));
  router.use("/public/uploads", express.static(distUploadsPath, staticUploadsOptions));
  router.use("/api/uploads", express.static(uploadsPath, staticUploadsOptions));
  router.use("/api/uploads", express.static(distUploadsPath, staticUploadsOptions));

  // Serve static public assets (/assets, /maps, and public root) with fallback
  const publicDir = path.join(process.cwd(), "public");
  const publicAssetsDir = path.join(publicDir, "assets");
  const distAssetsDir = path.join(process.cwd(), "dist", "assets");
  const staticAssetsOptions = {
    maxAge: "365d",
    setHeaders: (res: any, filePath: string) => {
      if (/\.(jpg|jpeg|png|webp|avif|svg|ico|woff2?)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
        res.setHeader("Access-Control-Allow-Origin", "*");
      }
    }
  };

  router.use("/assets", express.static(publicAssetsDir, staticAssetsOptions));
  router.use("/assets", express.static(distAssetsDir, staticAssetsOptions));
  router.use("/public/assets", express.static(publicAssetsDir, staticAssetsOptions));
  router.use("/public/assets", express.static(distAssetsDir, staticAssetsOptions));
  router.use("/maps", express.static(path.join(publicDir, "maps"), staticAssetsOptions));
  router.use("/maps", express.static(path.join(process.cwd(), "dist", "maps"), staticAssetsOptions));

  // Explicit OpenGraph root asset handler pointing to canonical osl-source-logo.webp (no duplicate asset file needed)
  router.get("/8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp", (_req: any, res: any, next: any) => {
    const candidates = [
      path.join(publicDir, "assets", "osl-source-logo.webp"),
      path.join(process.cwd(), "dist", "assets", "osl-source-logo.webp"),
      path.join(publicDir, "8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp"),
      path.join(process.cwd(), "dist", "8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp"),
    ];
    for (const file of candidates) {
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.setHeader("Content-Type", "image/webp");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cache-Control", "public, max-age=2592000, s-maxage=31536000, stale-while-revalidate=86400");
        return res.sendFile(file);
      }
    }
    next();
  });

  // Legacy portrait fallback: serve optimized nathan.webp if any stored record still points to /assets/nathan.png
  router.get("/assets/nathan.png", (_req: any, res: any, next: any) => {
    const candidates = [
      path.join(publicDir, "assets", "nathan.webp"),
      path.join(process.cwd(), "dist", "assets", "nathan.webp"),
    ];
    for (const file of candidates) {
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.setHeader("Content-Type", "image/webp");
        res.setHeader("Cache-Control", "public, max-age=2592000, s-maxage=31536000, stale-while-revalidate=86400");
        return res.sendFile(file);
      }
    }
    next();
  });

  // Fallback handler for /assets when direct static match didn't find the file
  router.use(["/assets", "/public/assets"], (req: any, res: any, next: any) => {
    const rawPath = req.path || "";
    const cleanPath = rawPath.replace(/^\/+/, "").replace(/\.\./g, "");
    const baseName = path.basename(cleanPath);

    const candidatePaths = [
      path.join(publicAssetsDir, cleanPath),
      path.join(distAssetsDir, cleanPath),
      path.join(publicAssetsDir, baseName),
      path.join(distAssetsDir, baseName),
      path.join(publicDir, cleanPath),
      path.join(process.cwd(), "dist", cleanPath),
    ];

    for (const p of candidatePaths) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cache-Control", "public, max-age=2592000, immutable");
        const ext = path.extname(p).toLowerCase();
        if (ext === ".png") res.setHeader("Content-Type", "image/png");
        else if (ext === ".jpg" || ext === ".jpeg") res.setHeader("Content-Type", "image/jpeg");
        else if (ext === ".webp") res.setHeader("Content-Type", "image/webp");
        else if (ext === ".svg") res.setHeader("Content-Type", "image/svg+xml");
        else if (ext === ".ico") res.setHeader("Content-Type", "image/x-icon");
        return res.sendFile(p);
      }
    }
    next();
  });

  // Fallback handler for /uploads when direct static match didn't find the file
  router.use("/uploads", async (req: any, res: any) => {
    const rawPath = req.path || "";
    const cleanPath = rawPath.replace(/^\/+/, "").replace(/\.\./g, "");
    const baseName = path.basename(cleanPath);
    const subdirs = ["thumbnails", "news", "dataproducts", "fractieleden", "stemgedrag", "documents", "videos", "events", "wijken"];

    const candidatePaths = [
      path.join(uploadsPath, cleanPath),
      path.join(distUploadsPath, cleanPath),
      path.join(uploadsPath, baseName),
      path.join(distUploadsPath, baseName)
    ];

    for (const sub of subdirs) {
      candidatePaths.push(path.join(uploadsPath, sub, baseName));
      candidatePaths.push(path.join(distUploadsPath, sub, baseName));
    }

    for (const p of candidatePaths) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        const lowerP = p.toLowerCase();
        if (lowerP.endsWith(".html") || lowerP.endsWith(".htm")) {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("X-Frame-Options", "SAMEORIGIN");
          res.setHeader("Referrer-Policy", "no-referrer");
          res.setHeader("Content-Security-Policy", DATAPRODUCT_SANDBOX_CSP);
          return res.sendFile(p);
        }
        res.setHeader("Access-Control-Allow-Origin", "*");
        if (lowerP.endsWith(".pdf")) {
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", "inline");
        } else if (/\.(jpg|jpeg|png|webp|svg|gif)$/i.test(lowerP)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable");
          const ext = path.extname(p).toLowerCase();
          if (ext === ".png") res.setHeader("Content-Type", "image/png");
          else if (ext === ".jpg" || ext === ".jpeg") res.setHeader("Content-Type", "image/jpeg");
          else if (ext === ".webp") res.setHeader("Content-Type", "image/webp");
          else if (ext === ".svg") res.setHeader("Content-Type", "image/svg+xml");
        }
        return res.sendFile(p);
      }
    }

    // Dynamic on-demand pre-bake if a static video thumbnail (/uploads/thumbnails/video-{id}.webp or .jpg) was requested before boot warm-up finished
    const thumbMatch = baseName.match(/^video-([a-zA-Z0-9_-]+)\.(webp|jpg|jpeg)$/i);
    if (thumbMatch) {
      try {
        const requestedVidId = thumbMatch[1];
        const requestedExt = thumbMatch[2].toLowerCase();
        const db = getDb();
        const video = (db.videos || []).find((v: any) => String(v.id) === String(requestedVidId)) || {
          id: requestedVidId,
          title: "het raadsvoorstel",
          category: "Raadsdebat",
        };
        const format = requestedExt === "webp" ? "webp" : "jpeg";
        const buf = await generateVideoThumbnailBuffer(video, db, format);
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Content-Type", format === "webp" ? "image/webp" : "image/jpeg");
        res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable");
        return res.send(buf);
      } catch (thumbErr) {
        console.warn("[UPLOADS THUMBNAIL FALLBACK ERROR]:", thumbErr);
      }
    }

    return res.status(404).json({ error: `Upload '${baseName}' niet gevonden op server.` });
  });


  // Publiek endpoint om actieve CAPTCHA provider (Cloudflare Turnstile / Google reCAPTCHA / Built-in PoW) op te halen
  router.get("/api/security/captcha-config", captchaChallengeLimiter, (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    return res.json(getPublicCaptchaConfig(req));
  });

  router.post("/api/security/challenge", captchaChallengeLimiter, (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    const cfg = getPublicCaptchaConfig(req);
    return res.json({
      provider: cfg.provider,
      powDifficulty: cfg.powDifficulty,
      challengeToken: cfg.provider === "builtin" ? issueBuiltinChallenge(getClientIp(req)) : null,
    });
  });

  return router;
}
