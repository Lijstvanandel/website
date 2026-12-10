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
import { resolveCouncilDocumentUrlByName } from "../supportDossierService.js";
import { ensureBestuurDocumentPdf } from "../organizationDocService.js";
import { generateVideoThumbnailBuffer } from "../videoThumbnailService.js";
import { safeOutboundFetch } from "../safeOutboundFetch.js";
import { isPathStrictlyInsideDir, looksLikeSvgOrHtml } from "../uploadValidation.js";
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

    const cleanPath = decodedFile.split("?")[0].split("#")[0].replace(/^\/+/, "");
    if (!cleanPath || cleanPath.includes("\0") || cleanPath.includes("..")) {
      return res.status(400).json({ error: "Ongeldig bestandspad" });
    }
    const baseName = path.basename(cleanPath);
    const allowedRasterExts = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"]);
    const requestedExt = path.extname(baseName).toLowerCase();
    if (!allowedRasterExts.has(requestedExt)) {
      return res.status(403).json({ error: "Alleen ondersteunde afbeeldingstypen (PNG, JPG, WebP, GIF, AVIF) zijn toegestaan." });
    }

    const publicRoot = path.resolve(process.cwd(), "public");
    const distRoot = path.resolve(process.cwd(), "dist");
    const allowedRoots = [
      path.resolve(publicRoot, "uploads"),
      path.resolve(distRoot, "uploads"),
      path.resolve(publicRoot, "assets"),
      path.resolve(distRoot, "assets"),
    ];
    const subdirs = ["news", "fractieleden", "stemgedrag", "wijken", "events", "videos", "thumbnails", "speerpunten", "stellingen", "login"];

    const rawCandidates = [
      path.resolve(publicRoot, cleanPath),
      path.resolve(distRoot, cleanPath),
      path.resolve(publicRoot, "uploads", baseName),
      path.resolve(distRoot, "uploads", baseName),
    ];
    for (const sub of subdirs) {
      rawCandidates.push(path.resolve(publicRoot, "uploads", sub, baseName));
      rawCandidates.push(path.resolve(distRoot, "uploads", sub, baseName));
    }
    const candidatePaths = rawCandidates.filter((cand) =>
      allowedRoots.some((root) => isPathStrictlyInsideDir(cand, root))
    );

    const sendOriginal = (filePath: string) => {
      const ext = path.extname(filePath).toLowerCase();
      if (!allowedRasterExts.has(ext)) {
        return res.status(403).json({ error: "Bestandstype niet toegestaan." });
      }
      if (ext === ".png") res.setHeader("Content-Type", "image/png");
      else if (ext === ".jpg" || ext === ".jpeg") res.setHeader("Content-Type", "image/jpeg");
      else if (ext === ".webp") res.setHeader("Content-Type", "image/webp");
      else if (ext === ".gif") res.setHeader("Content-Type", "image/gif");
      else if (ext === ".avif") res.setHeader("Content-Type", "image/avif");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.sendFile(filePath, (err: any) => {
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
            res.setHeader("X-Content-Type-Options", "nosniff");
            return res.sendFile(optimizedPath, (err: any) => {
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
  const OG_ALLOWED_RASTER_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"]);
  const OG_ALLOWED_REMOTE_HOSTS = [
    "onafhankelijksteenwijkerland.nl",
    "www.onafhankelijksteenwijkerland.nl",
    "i.ytimg.com",
    "img.youtube.com",
    "images.unsplash.com",
    "r2.cloudflarestorage.com",
  ];

  const loadDefaultOgFallbackBuffer = (): Buffer | null => {
    const defaultCandidates = [
      path.join(process.cwd(), "public", "assets", "markt-steenwijk.jpg"),
      path.join(process.cwd(), "dist", "assets", "markt-steenwijk.jpg"),
      path.join(process.cwd(), "public", "assets", "hero-banner.jpg"),
      path.join(process.cwd(), "public", "apple-touch-icon.png"),
    ];
    for (const p of defaultCandidates) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        return fs.readFileSync(p);
      }
    }
    return null;
  };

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
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Access-Control-Allow-Origin", "*");
        return res.send(cached.buffer);
      }

      let inputBuffer: Buffer | null = null;

      // 2. Fetch external image URL ONLY through SSRF-hardened safeOutboundFetch with strict host & content checks
      if (targetStr.startsWith("http://") || targetStr.startsWith("https://")) {
        try {
          const parsedTarget = new URL(targetStr);
          const host = parsedTarget.hostname.toLowerCase();
          const hostAllowed =
            OG_ALLOWED_REMOTE_HOSTS.includes(host) ||
            host.endsWith(".onafhankelijksteenwijkerland.nl") ||
            host.endsWith(".r2.dev") ||
            host.endsWith(".ytimg.com");

          if (hostAllowed && (parsedTarget.protocol === "https:" || parsedTarget.protocol === "http:")) {
            const response = await safeOutboundFetch(targetStr, {
              headers: { "User-Agent": "OnafhankelijkSteenwijkerland-OGBot/1.0" },
              timeoutMs: 4000,
              maxRedirects: 2,
              allowedHosts: [host, "onafhankelijksteenwijkerland.nl", "ytimg.com", "youtube.com", "unsplash.com", "r2.dev"],
            });
            if (response.ok) {
              const contentType = String(response.headers.get("content-type") || "").toLowerCase();
              const contentLen = Number(response.headers.get("content-length") || 0);
              if (
                contentType.startsWith("image/") &&
                !contentType.includes("svg") &&
                contentLen <= 10 * 1024 * 1024
              ) {
                const arr = await response.arrayBuffer();
                const buf = Buffer.from(arr);
                if (buf.length > 0 && buf.length <= 10 * 1024 * 1024 && !looksLikeSvgOrHtml(buf)) {
                  inputBuffer = buf;
                }
              }
            }
          }
        } catch (fetchErr) {
          console.warn("[OG IMAGE] Geblokkeerde of mislukte externe afbeelding:", fetchErr instanceof Error ? fetchErr.message : fetchErr);
        }
      }

      // 3. Search local filesystem strictly confined to public/dist uploads & assets raster images ONLY
      if (!inputBuffer && targetStr && !targetStr.includes("\0") && !targetStr.includes("..")) {
        const cleanPath = targetStr.split("?")[0].split("#")[0].replace(/^\/+/, "");
        const baseName = path.basename(cleanPath);
        const ext = path.extname(baseName).toLowerCase();
        if (OG_ALLOWED_RASTER_EXTS.has(ext)) {
          const publicRoot = path.resolve(process.cwd(), "public");
          const distRoot = path.resolve(process.cwd(), "dist");
          const allowedRoots = [
            path.resolve(publicRoot, "uploads"),
            path.resolve(distRoot, "uploads"),
            path.resolve(publicRoot, "assets"),
            path.resolve(distRoot, "assets"),
          ];
          const subdirs = ["news", "events", "fractieleden", "wijken", "videos", "thumbnails", "speerpunten", "stellingen", "login"];

          const rawCandidates = [
            path.resolve(publicRoot, cleanPath),
            path.resolve(distRoot, cleanPath),
            path.resolve(publicRoot, "assets", baseName),
            path.resolve(distRoot, "assets", baseName),
            path.resolve(publicRoot, "uploads", baseName),
            path.resolve(distRoot, "uploads", baseName),
          ];

          for (const sub of subdirs) {
            rawCandidates.push(path.resolve(publicRoot, "uploads", sub, baseName));
            rawCandidates.push(path.resolve(distRoot, "uploads", sub, baseName));
          }

          for (const p of rawCandidates) {
            if (!allowedRoots.some((root) => isPathStrictlyInsideDir(p, root))) continue;
            if (fs.existsSync(p) && fs.statSync(p).isFile()) {
              const candidateBuf = fs.readFileSync(p);
              if (!looksLikeSvgOrHtml(candidateBuf)) {
                inputBuffer = candidateBuf;
              }
              break;
            }
          }
        }
      }

      // 4. Default fallback image if target was missing, disallowed, or unreadable
      if (!inputBuffer) {
        inputBuffer = loadDefaultOgFallbackBuffer();
      }

      let finalBuffer: Buffer | null = null;
      const sharpLib = await getSafeSharp();

      if (inputBuffer && sharpLib) {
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
          // Never return raw unparsed inputBuffer on sharp decode failure — fall back to safe default
          const fallbackBuf = loadDefaultOgFallbackBuffer();
          if (fallbackBuf) {
            try {
              finalBuffer = await sharpLib(fallbackBuf)
                .resize(1200, 630, { fit: "cover", position: "center" })
                .flatten({ background: { r: 15, g: 23, b: 42 } })
                .jpeg({ quality: 82, progressive: true, mozjpeg: true })
                .toBuffer();
            } catch {
              finalBuffer = null;
            }
          }
        }
      }

      if (!finalBuffer) {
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
          finalBuffer = loadDefaultOgFallbackBuffer() || Buffer.from("");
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
      res.setHeader("X-Content-Type-Options", "nosniff");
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

  // Block internal metadata dumps, SQLite databases, env/key files, fractiestukken, council research, SVG/HTML outside dataproducts, and confidential documents
  const blockInternalUploads = (req: any, res: any, next: any) => {
    const rawPath = String(req.path || "");
    let decodedPath = rawPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      decodedPath = rawPath;
    }
    const p = decodedPath.toLowerCase();
    if (
      p.includes("..") ||
      p.includes("\0") ||
      p.includes("metadata_master") ||
      p.includes("raadsstukken_metadata") ||
      p.includes("network_graph.json") ||
      /\.(sqlite|sqlite-wal|sqlite-shm|db|env|key|svg|svgz|xhtml|shtml|xml|js|mjs|cjs|php)$/i.test(p)
    ) {
      return res.status(404).json({ error: "Niet gevonden" });
    }
    // Block .html/.htm everywhere under /uploads EXCEPT /dataproducts/ (which runs behind DATAPRODUCT_SANDBOX_CSP)
    if (/\.(html|htm)$/i.test(p) && !p.startsWith("/dataproducts/")) {
      return res.status(403).json({ error: "HTML-bestanden zijn uitsluitend toegestaan via de gesandboxte dataproduct-omgeving." });
    }
    if (p.includes("/fractiestukken/") || p.startsWith("/fractiestukken")) {
      return res.status(403).json({
        error: "Toegang geweigerd: Vertrouwelijke fractiestukken zijn alleen toegankelijk via het ledenportaal.",
      });
    }
    if (p.includes("/research/") || p.startsWith("/research")) {
      return res.status(403).json({
        error: "Toegang geweigerd: Fractie-onderzoeksbestanden zijn uitsluitend toegankelijk via het raadspaneel.",
      });
    }
    if (p.includes("/documents/")) {
      const base = path.basename(rawPath).toLowerCase();
      const decoded = path.basename(decodedPath).toLowerCase();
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
    const rawPath = String(req.path || "");
    if (rawPath.includes("..") || rawPath.includes("\0")) return next();
    const cleanPath = rawPath.replace(/^\/+/, "");
    const baseName = path.basename(cleanPath);

    const allowedAssetRoots = [path.resolve(publicAssetsDir), path.resolve(distAssetsDir)];
    const candidatePaths = [
      path.resolve(publicAssetsDir, cleanPath),
      path.resolve(distAssetsDir, cleanPath),
      path.resolve(publicAssetsDir, baseName),
      path.resolve(distAssetsDir, baseName),
    ].filter((cand) => allowedAssetRoots.some((root) => isPathStrictlyInsideDir(cand, root)));

    for (const p of candidatePaths) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cache-Control", "public, max-age=2592000, immutable");
        res.setHeader("X-Content-Type-Options", "nosniff");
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
    const rawPath = String(req.path || "");
    if (rawPath.includes("..") || rawPath.includes("\0")) {
      return res.status(400).json({ error: "Ongeldig bestandspad." });
    }
    const cleanPath = rawPath.replace(/^\/+/, "");
    const baseName = path.basename(cleanPath);
    const ext = path.extname(baseName).toLowerCase();
    // Never serve SVG/XML/scripts from /uploads fallback; HTML is ONLY allowed in /dataproducts/
    if (/\.(svg|svgz|xml|xhtml|shtml|js|mjs|cjs|php|sqlite|db|env|key)$/i.test(ext)) {
      return res.status(403).json({ error: "Dit bestandstype mag niet via publieke uploads worden geserveerd." });
    }
    const isHtml = ext === ".html" || ext === ".htm";
    if (isHtml && !cleanPath.toLowerCase().startsWith("dataproducts/")) {
      return res.status(403).json({ error: "HTML-bestanden mogen uitsluitend via de dataproduct-sandbox worden geopend." });
    }

    const subdirs = isHtml
      ? ["dataproducts"]
      : ["thumbnails", "news", "fractieleden", "stemgedrag", "documents", "videos", "events", "wijken", "speerpunten", "stellingen", "login", "podcasts"];

    const resolvedUploadsRoot = path.resolve(uploadsPath);
    const resolvedDistUploadsRoot = path.resolve(distUploadsPath);
    const rawCandidates = [
      path.resolve(resolvedUploadsRoot, cleanPath),
      path.resolve(resolvedDistUploadsRoot, cleanPath),
      ...(isHtml ? [] : [path.resolve(resolvedUploadsRoot, baseName), path.resolve(resolvedDistUploadsRoot, baseName)]),
    ];

    for (const sub of subdirs) {
      rawCandidates.push(path.resolve(resolvedUploadsRoot, sub, baseName));
      rawCandidates.push(path.resolve(resolvedDistUploadsRoot, sub, baseName));
    }

    const candidatePaths = rawCandidates.filter(
      (cand) =>
        isPathStrictlyInsideDir(cand, resolvedUploadsRoot) ||
        isPathStrictlyInsideDir(cand, resolvedDistUploadsRoot)
    );

    for (const p of candidatePaths) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        const lowerP = p.toLowerCase();
        if (isHtml) {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("X-Frame-Options", "SAMEORIGIN");
          res.setHeader("Referrer-Policy", "no-referrer");
          res.setHeader("Content-Security-Policy", DATAPRODUCT_SANDBOX_CSP);
          return res.sendFile(p);
        }
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("X-Content-Type-Options", "nosniff");
        if (lowerP.endsWith(".pdf")) {
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", "inline");
        } else if (/\.(jpg|jpeg|png|webp|gif|avif)$/i.test(lowerP)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable");
          if (ext === ".png") res.setHeader("Content-Type", "image/png");
          else if (ext === ".jpg" || ext === ".jpeg") res.setHeader("Content-Type", "image/jpeg");
          else if (ext === ".webp") res.setHeader("Content-Type", "image/webp");
          else if (ext === ".gif") res.setHeader("Content-Type", "image/gif");
          else if (ext === ".avif") res.setHeader("Content-Type", "image/avif");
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
