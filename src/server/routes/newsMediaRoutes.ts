import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import {
  generateVideoThumbnailBuffer,
  invalidateVideoThumbnailCache,
  prebakeVideoThumbnailToDisk,
} from "../videoThumbnailService.js";
import {
  getPublicSiteSnapshot,
  getCachedNewsArticleById,
  invalidatePublicSiteSnapshot,
} from "../siteSnapshotCache.js";
import { getFeatureFlags } from "../featureFlags.js";
import { slugify } from "../dossierManager.js";
import { safeOutboundFetch } from "../safeOutboundFetch.js";
import { isExtensionAllowedForKind, validateUploadedFileOnDisk } from "../uploadValidation.js";
import type { ServerRouteContext } from "../serverContext.js";

export function createNewsMediaRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    upload,
    uploadChunkMulter,
    syncFileAcrossUploadDirs,
    mirrorUploadToDist,
    requireAuth,
    requireAdmin,
    requireBoardOrAdmin,
    optionalAuth,
    requirePodcastsEnabled,
  } = ctx;

  // Public & Admin Routes - Videos (Served from In-Memory Snapshot with Static Pre-Baked Thumbnails)
  router.get("/api/videos", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    let videos = snap.videos || [];

    if (req.query.memberId) {
      const mId = String(req.query.memberId).toLowerCase();
      videos = videos.filter((v: any) =>
        (v.fractieledenIds && v.fractieledenIds.some((id: any) => String(id).toLowerCase() === mId)) ||
        (v.personId && String(v.personId).toLowerCase() === mId)
      );
    }
    if (req.query.wijkSlug) videos = videos.filter((v: any) => v.wijkSlug === req.query.wijkSlug);
    if (req.query.hoofdstukNr) videos = videos.filter((v: any) => Number(v.hoofdstukNr) === Number(req.query.hoofdstukNr));
    if (req.query.standpuntNr) videos = videos.filter((v: any) => Number(v.standpuntNr) === Number(req.query.standpuntNr));

    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    res.json(videos);
  });

  // Pre-baked & cached thumbnail endpoint for saved videos (supports WebP & JPEG with Cloudflare Edge caching)
  router.get([
    "/api/videos/:id/thumbnail.jpg",
    "/api/videos/:id/thumbnail.webp",
    "/api/videos/:id/thumbnail.png",
    "/api/videos/:id/thumbnail",
    "/api/videos/:id/poster.jpg",
    "/api/videos/:id/poster"
  ], async (req, res) => {
    try {
      const db = getDb();
      const video = (db.videos || []).find((v: any) => String(v.id) === String(req.params.id));
      const queryPersonId = (req.query.personId || req.query.memberId) as string;
      const queryTitle = req.query.title as string;
      const queryWijk = req.query.wijk as string;
      const wantsWebp = req.path.endsWith(".webp") || (req.headers.accept && req.headers.accept.includes("image/webp") && !req.path.endsWith(".jpg"));
      const format: "webp" | "jpeg" = wantsWebp ? "webp" : "jpeg";

      const queryIsExplainer =
        req.query.isExplainer === "1" ||
        req.query.isExplainer === "true" ||
        req.query.type === "explainer";

      if (!video) {
        const fallbackBuf = await generateVideoThumbnailBuffer(
          {
            title: queryTitle || (queryIsExplainer ? "Explainer" : "het raadsvoorstel"),
            category: queryIsExplainer ? "Explainer" : "Raadsdebat",
            personId: queryIsExplainer ? "" : queryPersonId,
            wijkSlug: queryWijk,
            isExplainer: queryIsExplainer,
          },
          db,
          format
        );
        res.setHeader("Content-Type", format === "webp" ? "image/webp" : "image/jpeg");
        res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400");
        return res.send(fallbackBuf);
      }

      const isExplainerVideo = Boolean(video.isExplainer);
      const targetVideo = {
        ...video,
        personId: isExplainerVideo ? "" : (queryPersonId || video.personId),
        title: queryTitle || video.title,
        wijkSlug: queryWijk || video.wijkSlug,
        isExplainer: isExplainerVideo,
      };

      const buffer = await generateVideoThumbnailBuffer(targetVideo, db, format);
      res.setHeader("Content-Type", format === "webp" ? "image/webp" : "image/jpeg");
      res.setHeader(
        "Cache-Control",
        req.query.v
          ? "public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400, immutable"
          : "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400"
      );
      return res.send(buffer);
    } catch (err: any) {
      console.error("[VIDEO THUMBNAIL GET ERROR]:", err);
      res.status(500).send("Fout bij genereren van video thumbnail");
    }
  });

  // Dynamisch gegenereerde preview thumbnail op basis van query params (voor admin live preview & 45s korte video's)
  router.get("/api/thumbnail/video/compose", async (req, res) => {
    try {
      const db = getDb();
      const isExplainer =
        req.query.isExplainer === "1" ||
        req.query.isExplainer === "true" ||
        req.query.type === "explainer";
      const title = (req.query.title as string) || (isExplainer ? "Explainer" : "het raadsvoorstel");
      const wijkSlug = (req.query.wijk as string) || "";
      const personId = isExplainer ? "" : ((req.query.personId || req.query.memberId as string) || "");
      const category = (req.query.category as string) || (isExplainer ? "Explainer" : "Raadsdebat");
      const format = req.query.format === "webp" ? "webp" : "jpeg";
      const allowCache = req.query.cache === "1" || Boolean(req.query.v);

      const buffer = await generateVideoThumbnailBuffer(
        {
          title,
          category,
          wijkSlug,
          personId,
          isExplainer,
        },
        db,
        format
      );

      res.setHeader("Content-Type", format === "webp" ? "image/webp" : "image/jpeg");
      if (allowCache) {
        res.setHeader("Cache-Control", "public, max-age=3600");
      } else {
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        res.setHeader("Pragma", "no-cache");
      }
      return res.send(buffer);
    } catch (err: any) {
      console.error("[VIDEO THUMBNAIL COMPOSE ERROR]:", err);
      res.status(500).send("Fout bij samenstellen van thumbnail preview");
    }
  });

  // Chunked upload for large video files (supports up to 600 MB reliably across Cloud Run / proxies)
  router.post(
    "/api/admin/videos/chunk-upload",
    requireAuth,
    requireBoardOrAdmin,
    (req: any, res: any, next: any) => {
      uploadChunkMulter.single("chunk")(req, res, (err: any) => {
        if (err) {
          console.error("[VIDEO CHUNK MULTER ERROR]:", err);
          return res.status(400).json({ error: "Fout bij uploaden videodeel: " + (err.message || String(err)) });
        }
        next();
      });
    },
    async (req: any, res: any) => {
      try {
        const uploadId = req.body.uploadId || (req.headers["x-upload-id"] as string);
        const chunkIndex = parseInt(req.body.chunkIndex || (req.headers["x-chunk-index"] as string) || "0", 10);
        const totalChunks = parseInt(req.body.totalChunks || (req.headers["x-total-chunks"] as string) || "1", 10);
        const rawFileName = req.body.fileName || (req.headers["x-file-name"] as string) || "video.mp4";

        if (!uploadId) {
          return res.status(400).json({ error: "uploadId is verplicht" });
        }

        const cleanId = String(uploadId).replace(/[^a-zA-Z0-9_-]/g, "_");
        const tempDir = path.join(process.cwd(), "data/temp_chunks", cleanId);

        if (!fs.existsSync(tempDir)) {
          return res.status(400).json({ error: "Chunk directory niet gevonden" });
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

        // Verify all parts from 0 to totalChunks - 1 are present
        for (let i = 0; i < totalChunks; i++) {
          const expectedFile = path.join(tempDir, `chunk_${String(i).padStart(6, "0")}.part`);
          if (!fs.existsSync(expectedFile)) {
            return res.json({
              success: true,
              isComplete: false,
              receivedChunks: chunkFiles.length,
              totalChunks,
              chunkIndex,
            });
          }
        }

        // All chunks are present! Merge them into the videos upload directory
        const videosDir = path.join(process.cwd(), "public/uploads/videos");
        if (!fs.existsSync(videosDir)) {
          fs.mkdirSync(videosDir, { recursive: true, mode: 0o755 });
        }

        let cleanExt = path.extname(rawFileName).toLowerCase() || ".mp4";
        try {
          cleanExt = path.extname(decodeURIComponent(rawFileName)).toLowerCase() || cleanExt;
        } catch (_decodeErr) {
          // ignore decode error and keep fallback cleanExt
        }
        if (!cleanExt.startsWith(".")) cleanExt = `.${cleanExt}`;
        if (!isExtensionAllowedForKind(`video${cleanExt}`, "video")) {
          try {
            fs.rmSync(tempDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
          return res.status(400).json({ error: "Alleen .mp4, .webm, .mov, .m4v en .ogv videobestanden zijn toegestaan." });
        }

        const uniqueFilename = `video-${Date.now()}-${Math.round(Math.random() * 1e6)}${cleanExt}`;
        const finalFilePath = path.join(videosDir, uniqueFilename);
        const writeStream = fs.createWriteStream(finalFilePath);

        for (let i = 0; i < totalChunks; i++) {
          const partPath = path.join(tempDir, `chunk_${String(i).padStart(6, "0")}.part`);
          await new Promise<void>((resolve, reject) => {
            const readStream = fs.createReadStream(partPath);
            readStream.pipe(writeStream, { end: false });
            readStream.on("end", resolve);
            readStream.on("error", reject);
          });
        }
        await new Promise<void>((resolve, reject) => {
          writeStream.end();
          writeStream.on("finish", resolve);
          writeStream.on("error", reject);
        });

        // Validate merged video magic bytes and delete immediately on mismatch
        const videoValidation = validateUploadedFileOnDisk(finalFilePath, uniqueFilename, "video", true);
        if (!videoValidation.valid) {
          try {
            fs.rmSync(tempDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
          return res.status(400).json({ error: videoValidation.reason || "Ongeldig videobestand." });
        }

        // Mirror to dist and enforce permissions
        syncFileAcrossUploadDirs(`public/uploads/videos/${uniqueFilename}`);

        // Cleanup temp directory
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (_cleanupErr) {
          // ignore cleanup error
        }

        const videoUrl = `/uploads/videos/${uniqueFilename}`;
        return res.json({
          success: true,
          isComplete: true,
          videoUrl,
          filename: uniqueFilename,
        });
      } catch (error: any) {
        console.error("[VIDEO CHUNK MERGE ERROR]:", error);
        return res.status(500).json({ error: "Fout bij samenvoegen van videobestand: " + (error?.message || String(error)) });
      }
    }
  );

  const sanitizeAutoPlayNextVideoId = (
    raw: unknown,
    currentVideoId: string,
    existingVideos: any[]
  ): string | null => {
    if (raw === undefined || raw === null) return null;
    const trimmed = String(raw).trim();
    if (!trimmed || trimmed.length > 128 || trimmed === String(currentVideoId)) {
      return null;
    }
    const validIds = new Set((existingVideos || []).map((v: any) => String(v.id)));
    return validIds.has(trimmed) ? trimmed : null;
  };

  const sanitizeRelatedVideoIds = (
    raw: unknown,
    currentVideoId: string,
    existingVideos: any[]
  ): string[] => {
    if (raw === undefined || raw === null || raw === "") return [];
    let list: unknown[] = [];
    if (Array.isArray(raw)) {
      list = raw;
    } else if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        list = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        list = raw.split(",").map((s) => s.trim());
      }
    } else {
      list = [raw];
    }

    const validIds = new Set((existingVideos || []).map((v: any) => String(v.id)));
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of list) {
      const idStr = String(item ?? "").trim();
      if (
        !idStr ||
        idStr.length > 128 ||
        idStr === String(currentVideoId) ||
        seen.has(idStr) ||
        !validIds.has(idStr)
      ) {
        continue;
      }
      seen.add(idStr);
      result.push(idStr);
      if (result.length >= 6) break;
    }
    return result;
  };

  router.post(
    "/api/admin/videos",
    requireAuth,
    requireBoardOrAdmin,
    (req: any, res: any, next: any) => {
      upload.fields([{ name: 'video', maxCount: 1 }, { name: 'thumbnail', maxCount: 1 }])(req, res, (err: any) => {
        if (err) {
          console.error("[VIDEO UPLOAD MULTER ERROR]", err);
          if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({
              error: "Het geüploade bestand is te groot (limiet van 600 MB). Gebruik voor grotere video's een YouTube of Vimeo link."
            });
          }
          return res.status(400).json({ error: `Uploadfout: ${err.message || 'Onbekende fout bij verwerken van bestand'}` });
        }
        next();
      });
    },
    (req: any, res: any) => {
      try {
        const db = getDb();
        if (!db.videos) db.videos = [];
        const {
          title,
          category,
          date,
          fractieledenIds,
          wijkSlug,
          burgerraadslidTitle,
          description,
          hoofdstukNr,
          standpuntNr,
          standpuntTitel,
          autoPlayNextVideoId,
          relatedVideoIds,
          isExplainer: rawIsExplainer,
        } = req.body;
        const isExplainer =
          rawIsExplainer === true ||
          rawIsExplainer === "true" ||
          rawIsExplainer === "1";

        let parsedIds: string[] = [];
        if (!isExplainer && fractieledenIds) {
          try {
            parsedIds = typeof fractieledenIds === "string" ? JSON.parse(fractieledenIds) : fractieledenIds;
          } catch {
            parsedIds = Array.isArray(fractieledenIds) ? fractieledenIds : [fractieledenIds];
          }
        }
        if (!Array.isArray(parsedIds)) {
          parsedIds = [parsedIds].filter(Boolean);
        }
        if (isExplainer) {
          parsedIds = [];
        }

        // Controleer of de video aan een burgerraadslid is gekoppeld
        const linkedMembers = isExplainer
          ? []
          : (db.fractieleden || []).filter((f: any) => parsedIds.map(String).includes(String(f.id)));
        const hasBurgerraadslid = linkedMembers.some((f: any) =>
          f.type?.toLowerCase() === "burgerraadslid" || f.role?.toLowerCase().includes("burgerraadslid")
        );

        const effectiveTitle = (isExplainer ? (title || "") : (title || burgerraadslidTitle || "")).trim();
        if (hasBurgerraadslid && !effectiveTitle) {
          return res.status(400).json({
            error: "Een titel is verplicht wanneer de video aan een burgerraadslid is gekoppeld."
          });
        }

        const videoFile = req.files?.video?.[0];
        const thumbFile = req.files?.thumbnail?.[0];

        const videoUrl = videoFile ? `/uploads/videos/${videoFile.filename}` : (req.body.videoUrl ? String(req.body.videoUrl).trim() : "");
        let thumbnailUrl = thumbFile ? `/uploads/videos/${thumbFile.filename}` : (req.body.thumbnailUrl ? String(req.body.thumbnailUrl).trim() : null);

        if (!videoUrl) {
          return res.status(400).json({
            error: "Een video URL (YouTube, Vimeo, directe MP4 link) of een geüpload videobestand is verplicht."
          });
        }

        const videoId = Date.now().toString();
        // Als er geen expliciete thumbnail is meegegeven, stel automatisch de dynamische thumbnail in
        if (!thumbnailUrl) {
          thumbnailUrl = `/api/videos/${videoId}/thumbnail.jpg`;
        }

        const sanitizedAutoPlayNextId = sanitizeAutoPlayNextVideoId(
          autoPlayNextVideoId,
          videoId,
          db.videos
        );
        const sanitizedRelatedVideoIds = sanitizeRelatedVideoIds(
          relatedVideoIds,
          videoId,
          db.videos
        );

        const newVideo = {
          id: videoId,
          title: effectiveTitle || (isExplainer ? "Explainer" : "Videobijdrage"),
          burgerraadslidTitle: isExplainer ? "" : (burgerraadslidTitle?.trim() || effectiveTitle || ""),
          description: description ? String(description).trim() : "",
          category: category || (isExplainer ? "Explainer" : "Algemeen"),
          date: date || new Date().toISOString().slice(0, 10),
          videoUrl,
          ...(req.body.subtitleUrl ? { subtitleUrl: String(req.body.subtitleUrl).trim() } : {}),
          thumbnailUrl,
          fractieledenIds: parsedIds,
          wijkSlug: wijkSlug || null,
          hoofdstukNr: (hoofdstukNr !== undefined && hoofdstukNr !== null && hoofdstukNr !== "") ? parseInt(hoofdstukNr, 10) : null,
          standpuntNr: (standpuntNr !== undefined && standpuntNr !== null && standpuntNr !== "") ? parseInt(standpuntNr, 10) : null,
          standpuntTitel: standpuntTitel ? String(standpuntTitel).trim() : null,
          isExplainer,
          autoPlayNextVideoId: sanitizedAutoPlayNextId,
          relatedVideoIds: sanitizedRelatedVideoIds,
        };
        db.videos.push(newVideo);
        invalidateVideoThumbnailCache(videoId);
        saveDb(db);
        invalidatePublicSiteSnapshot();
        prebakeVideoThumbnailToDisk(newVideo, db, true).catch(() => {});
        return res.status(201).json(newVideo);
      } catch (err: any) {
        console.error("[POST /api/admin/videos ERROR]", err);
        return res.status(500).json({ error: "Fout bij opslaan van video: " + (err?.message || "Serverfout") });
      }
    }
  );

  router.put(
    "/api/admin/videos/:id",
    requireAuth,
    requireBoardOrAdmin,
    (req: any, res: any, next: any) => {
      upload.fields([{ name: "video", maxCount: 1 }, { name: "thumbnail", maxCount: 1 }])(req, res, (err: any) => {
        if (err) {
          console.error("[VIDEO UPDATE MULTER ERROR]", err);
          if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({
              error: "Het geüploade bestand is te groot (limiet van 600 MB). Gebruik voor grotere video\x27s een YouTube of Vimeo link."
            });
          }
          return res.status(400).json({ error: `Uploadfout: ${err.message || "Onbekende fout bij verwerken van bestand"}` });
        }
        next();
      });
    },
    (req: any, res: any) => {
      try {
        const db = getDb();
        if (!db.videos) db.videos = [];
        const index = db.videos.findIndex((v: any) => String(v.id) === String(req.params.id));
        if (index === -1) {
          return res.status(404).json({ error: "Video niet gevonden" });
        }

        const existingVideo = db.videos[index];
        const {
          title,
          category,
          date,
          fractieledenIds,
          wijkSlug,
          burgerraadslidTitle,
          description,
          hoofdstukNr,
          standpuntNr,
          standpuntTitel,
          autoPlayNextVideoId,
          relatedVideoIds,
          isExplainer: rawIsExplainer,
        } = req.body;

        const nextIsExplainer =
          rawIsExplainer !== undefined
            ? rawIsExplainer === true || rawIsExplainer === "true" || rawIsExplainer === "1"
            : Boolean(existingVideo.isExplainer);

        let parsedIds: string[] = existingVideo.fractieledenIds || [];
        if (nextIsExplainer) {
          parsedIds = [];
        } else if (fractieledenIds !== undefined) {
          try {
            parsedIds = typeof fractieledenIds === "string" ? JSON.parse(fractieledenIds) : fractieledenIds;
          } catch {
            parsedIds = Array.isArray(fractieledenIds) ? fractieledenIds : [fractieledenIds];
          }
        }
        if (!Array.isArray(parsedIds)) {
          parsedIds = [parsedIds].filter(Boolean);
        }

        const videoFile = req.files?.video?.[0];
        const thumbFile = req.files?.thumbnail?.[0];

        const videoUrl = videoFile ? `/uploads/videos/${videoFile.filename}` : (req.body.videoUrl !== undefined ? String(req.body.videoUrl).trim() : existingVideo.videoUrl);
        let thumbnailUrl = thumbFile ? `/uploads/videos/${thumbFile.filename}` : (req.body.thumbnailUrl !== undefined ? String(req.body.thumbnailUrl).trim() : existingVideo.thumbnailUrl);

        if (!thumbnailUrl || thumbnailUrl.includes("/thumbnail.jpg") || thumbnailUrl.includes("/uploads/thumbnails/video-") || thumbnailUrl.includes("ytimg")) {
          thumbnailUrl = `/uploads/thumbnails/video-${req.params.id}.webp`;
        }

        const nextAutoPlayNextVideoId =
          autoPlayNextVideoId !== undefined
            ? sanitizeAutoPlayNextVideoId(autoPlayNextVideoId, String(req.params.id), db.videos)
            : existingVideo.autoPlayNextVideoId ?? null;

        const nextRelatedVideoIds =
          relatedVideoIds !== undefined
            ? sanitizeRelatedVideoIds(relatedVideoIds, String(req.params.id), db.videos)
            : Array.isArray(existingVideo.relatedVideoIds)
              ? existingVideo.relatedVideoIds
              : [];

        const updatedVideo = {
          ...existingVideo,
          title: title !== undefined ? String(title).trim() : existingVideo.title,
          burgerraadslidTitle: nextIsExplainer
            ? ""
            : burgerraadslidTitle !== undefined
              ? String(burgerraadslidTitle).trim()
              : existingVideo.burgerraadslidTitle,
          description: description !== undefined ? String(description).trim() : existingVideo.description,
          category: category !== undefined ? category : existingVideo.category,
          date: date !== undefined ? date : existingVideo.date,
          videoUrl,
          subtitleUrl:
            req.body.subtitleUrl !== undefined
              ? String(req.body.subtitleUrl).trim() || undefined
              : existingVideo.subtitleUrl,
          thumbnailUrl,
          fractieledenIds: parsedIds,
          wijkSlug: wijkSlug !== undefined ? (wijkSlug || null) : existingVideo.wijkSlug,
          hoofdstukNr: (hoofdstukNr !== undefined && hoofdstukNr !== null && hoofdstukNr !== "") ? parseInt(hoofdstukNr, 10) : (hoofdstukNr === "" ? null : existingVideo.hoofdstukNr),
          standpuntNr: (standpuntNr !== undefined && standpuntNr !== null && standpuntNr !== "") ? parseInt(standpuntNr, 10) : (standpuntNr === "" ? null : existingVideo.standpuntNr),
          standpuntTitel: standpuntTitel !== undefined ? (standpuntTitel ? String(standpuntTitel).trim() : null) : existingVideo.standpuntTitel,
          isExplainer: nextIsExplainer,
          autoPlayNextVideoId: nextAutoPlayNextVideoId,
          relatedVideoIds: nextRelatedVideoIds,
        };

        db.videos[index] = updatedVideo;
        invalidateVideoThumbnailCache(req.params.id);
        saveDb(db);
        invalidatePublicSiteSnapshot();
        prebakeVideoThumbnailToDisk(updatedVideo, db, true).catch(() => {});
        return res.json(updatedVideo);
      } catch (err: any) {
        console.error("[PUT /api/admin/videos ERROR]", err);
        return res.status(500).json({ error: "Fout bij bijwerken van video: " + (err?.message || "Serverfout") });
      }
    }
  );

  router.delete("/api/admin/videos/:id", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.videos) db.videos = [];
      const deletedId = String(req.params.id);
      db.videos = db.videos
        .filter((v: any) => String(v.id) !== deletedId)
        .map((v: any) => {
          const needsAutoPlayCleanup = String(v.autoPlayNextVideoId || "") === deletedId;
          const needsRelatedCleanup =
            Array.isArray(v.relatedVideoIds) &&
            v.relatedVideoIds.some((rid: any) => String(rid) === deletedId);
          if (!needsAutoPlayCleanup && !needsRelatedCleanup) return v;
          return {
            ...v,
            ...(needsAutoPlayCleanup ? { autoPlayNextVideoId: null } : {}),
            ...(needsRelatedCleanup
              ? {
                  relatedVideoIds: v.relatedVideoIds.filter(
                    (rid: any) => String(rid) !== deletedId
                  ),
                }
              : {}),
          };
        });
      invalidateVideoThumbnailCache(req.params.id);
      saveDb(db);
      invalidatePublicSiteSnapshot();
      res.json({ message: "Verwijderd" });
    } catch (err: any) {
      console.error("[DELETE /api/admin/videos ERROR]", err);
      res.status(500).json({ error: "Fout bij verwijderen: " + (err?.message || "Serverfout") });
    }
  });

  // News Routes (Served from In-Memory Snapshot for Public Lists & O(1) Article Cache)
  router.get("/api/news", optionalAuth, (req: any, res: any) => {
    const { wijkSlug, category, includeAll, includeHidden, memberId, authorId, summary } = req.query;
    const snap = getPublicSiteSnapshot(getDb);
    const userRole = String(req.user?.role || "").toLowerCase();
    const isAuthorizedEditor = Boolean(
      req.user && ["admin", "bestuur", "secretaris", "voorzitter", "raadslid"].includes(userRole)
    );
    const wantsHiddenOrFullAdmin =
      isAuthorizedEditor && (includeHidden === "true" || includeAll === "true");

    let newsList: any[] = wantsHiddenOrFullAdmin
      ? [...(getDb().news || [])]
      : [...(snap.newsSummaries || [])];

    if (!wantsHiddenOrFullAdmin) {
      newsList = newsList.filter((n: any) => !n.isHidden && n.isHidden !== "true");
    }

    if (memberId || authorId) {
      const targetId = String(memberId || authorId).trim();
      const targetMember = (snap.fractieleden || []).find((f: any) => String(f.id) === targetId);
      const targetName = targetMember ? targetMember.name.toLowerCase().trim() : "";

      newsList = newsList.filter((n: any) => {
        if (n.authorId && String(n.authorId).trim() === targetId) {
          return true;
        }
        if (!n.authorId && targetName) {
          const aName = (n.authorName || n.author || "").toLowerCase().trim();
          const genericUnlinkedAuthors = [
            "",
            "onafhankelijk steenwijkerland",
            "fractie onafhankelijk steenwijkerland",
            "redactie onafhankelijk steenwijkerland",
            "osl",
            "fractie osl",
            "lijst van andel",
            "fractie lijst van andel",
            "fractie",
            "redactie",
            "redactie lijst van andel",
            "algemeen",
            "beheerder",
            "admin",
            "onbekend",
            "gemeente steenwijkerland",
          ];
          if (!genericUnlinkedAuthors.includes(aName) && aName === targetName) {
            return true;
          }
        }
        return false;
      });
    } else if (wijkSlug) {
      const ws = String(wijkSlug).toLowerCase().trim();
      newsList = newsList.filter(
        (n: any) =>
          (n.wijkSlug && n.wijkSlug.toLowerCase() === ws) ||
          (n.wijkNaam && n.wijkNaam.toLowerCase() === ws)
      );
    }

    if (category) {
      newsList = newsList.filter((n: any) => n.category?.toLowerCase() === String(category).toLowerCase());
    }

    // If summary=true is passed even with includeAll, strip heavy content HTML for fast list rendering
    if (summary === "true") {
      newsList = newsList.map((n: any) => {
        const { content: _c, ...rest } = n;
        return rest;
      });
    }

    newsList = [...newsList].sort((a: any, b: any) => {
      const timeA = new Date(a.createdAt || a.date || 0).getTime();
      const timeB = new Date(b.createdAt || b.date || 0).getTime();
      if (isNaN(timeA) || isNaN(timeB) || timeA === timeB) {
        return (Number(b.id) || 0) - (Number(a.id) || 0);
      }
      return timeB - timeA;
    });

    if (!wantsHiddenOrFullAdmin) {
      res.setHeader("ETag", snap.etag);
      res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    }
    res.json(newsList);
  });

  router.get("/api/news/:id", optionalAuth, (req: any, res: any) => {
    const snap = getPublicSiteSnapshot(getDb);
    const paramLower = String(req.params.id || "").toLowerCase();
    const article =
      getCachedNewsArticleById(req.params.id, getDb) ||
      (getDb().news || []).find(
        (n: any) =>
          String(n.id).toLowerCase() === paramLower ||
          (n.slug && String(n.slug).toLowerCase() === paramLower) ||
          slugify(n.title || "") === paramLower
      );
    if (!article) return res.status(404).json({ error: "Nieuws niet gevonden" });
    const userRole = String(req.user?.role || "").toLowerCase();
    const isAuthorizedEditor = Boolean(
      req.user && ["admin", "bestuur", "secretaris", "voorzitter", "raadslid"].includes(userRole)
    );
    if (
      (article.isHidden || article.isHidden === "true") &&
      !(isAuthorizedEditor && req.query.includeHidden === "true")
    ) {
      return res.status(404).json({ error: "Nieuwsbericht is onzichtbaar of niet gevonden" });
    }
    const {
      createdBy: _cb,
      createdByUsername: _cbu,
      updatedBy: _ub,
      updatedByUsername: _ubu,
      editedBy: _eb,
      authorUsername: _au,
      ...publicArticle
    } = article;
    if (typeof publicArticle.author === "string" && publicArticle.author.toLowerCase().startsWith("tempadmin")) {
      publicArticle.author = "Onafhankelijk Steenwijkerland";
    }
    if (typeof publicArticle.authorName === "string" && publicArticle.authorName.toLowerCase().startsWith("tempadmin")) {
      publicArticle.authorName = "Onafhankelijk Steenwijkerland";
    }
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    res.json(publicArticle);
  });

  function validateAndFormatUploadedSourcePdf(file: Express.Multer.File): {
    valid: boolean;
    error?: string;
    sizeLabel: string;
    safeOriginalName: string;
  } {
    const allowedDocsRoot = path.resolve(path.join(process.cwd(), "public", "uploads", "documents"));
    const resolvedFilePath = path.resolve(file.path || "");
    const safeRemoveIfInside = () => {
      try {
        if (resolvedFilePath.startsWith(allowedDocsRoot + path.sep) && fs.existsSync(resolvedFilePath)) {
          fs.unlinkSync(resolvedFilePath);
        }
      } catch {
        // Ignore cleanup failure
      }
    };

    const ext = path.extname(file.originalname || "").toLowerCase();
    if (ext !== ".pdf") {
      safeRemoveIfInside();
      return {
        valid: false,
        error: "Alleen PDF-bestanden (.pdf) zijn toegestaan als verdiepend brondocument.",
        sizeLabel: "",
        safeOriginalName: "",
      };
    }

    if (!resolvedFilePath.startsWith(allowedDocsRoot + path.sep) || !fs.existsSync(resolvedFilePath)) {
      return {
        valid: false,
        error: "Geüpload brondocument kon niet veilig worden opgeslagen.",
        sizeLabel: "",
        safeOriginalName: "",
      };
    }

    try {
      const fd = fs.openSync(resolvedFilePath, "r");
      const headerBuf = Buffer.alloc(5);
      const bytesRead = fs.readSync(fd, headerBuf, 0, 5, 0);
      fs.closeSync(fd);
      if (bytesRead < 5 || headerBuf.toString("ascii") !== "%PDF-") {
        safeRemoveIfInside();
        return {
          valid: false,
          error: "Het geüploade bestand is geen geldig PDF-document.",
          sizeLabel: "",
          safeOriginalName: "",
        };
      }
    } catch {
      safeRemoveIfInside();
      return {
        valid: false,
        error: "Kon het geüploade PDF-bestand niet verifiëren.",
        sizeLabel: "",
        safeOriginalName: "",
      };
    }

    const bytes = Number(file.size) || 0;
    const sizeLabel =
      bytes >= 1024 * 1024
        ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
        : `${Math.max(1, Math.round(bytes / 1024))} KB`;
    const safeOriginalName = path.basename(file.originalname || file.filename);
    return { valid: true, sizeLabel, safeOriginalName };
  }

  const newsUploadMiddleware = upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'header', maxCount: 1 },
    { name: 'video', maxCount: 1 },
    { name: 'podcastAudio', maxCount: 1 },
    { name: 'sourceDocuments', maxCount: 25 },
    { name: 'sourceDocument', maxCount: 25 },
  ]);

  const handleNewsUpload = (req: any, res: any, next: any) => {
    newsUploadMiddleware(req, res, (err: any) => {
      if (!err) return next();
      console.error("[NEWS UPLOAD ERROR]", err?.code || err?.name, err?.field || "", err?.message);
      if (err.code === "LIMIT_UNEXPECTED_FILE") {
        return res.status(400).json({
          error: `Onverwacht bestandsveld bij uploaden (${err.field || "onbekend"}). Maximaal 25 PDF-brondocumenten toegestaan.`,
        });
      }
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          error: "Een van de geüploade bestanden overschrijdt de maximale bestandsgrootte.",
        });
      }
      return res.status(400).json({
        error: err?.message || "Fout bij verwerken van geüploade bestanden.",
      });
    });
  };

  function normalizeExistingArticleDocs(article: any): Array<{
    id: string;
    url: string;
    name: string;
    title: string;
    size: string;
    uploadedAt?: string;
  }> {
    if (!article) return [];
    if (Array.isArray(article.sourceDocuments) && article.sourceDocuments.length > 0) {
      return article.sourceDocuments
        .filter((d: any) => d && typeof d.url === "string" && d.url.trim())
        .map((d: any, idx: number) => ({
          id: String(d.id || `doc-${idx}-${Date.now()}`),
          url: String(d.url).trim(),
          name: String(d.name || path.basename(String(d.url)) || "Brondocument.pdf"),
          title: String(d.title || d.name || "Verdiepend brondocument"),
          size: String(d.size || ""),
          ...(d.uploadedAt ? { uploadedAt: String(d.uploadedAt) } : {}),
        }));
    }
    if (typeof article.sourceDocumentUrl === "string" && article.sourceDocumentUrl.trim()) {
      const url = article.sourceDocumentUrl.trim();
      const name = String(article.sourceDocumentName || path.basename(url) || "Brondocument.pdf");
      return [
        {
          id: "primary-source-doc",
          url,
          name,
          title: String(article.sourceDocumentTitle || name.replace(/\.pdf$/i, "")),
          size: String(article.sourceDocumentSize || ""),
        },
      ];
    }
    return [];
  }

  function processUploadedSourceDocuments(
    files: { [fieldname: string]: Express.Multer.File[] } | undefined,
    body: any
  ): {
    error?: string;
    docs: Array<{
      id: string;
      url: string;
      name: string;
      title: string;
      size: string;
      uploadedAt: string;
    }>;
  } {
    const uploadedFiles: Express.Multer.File[] = [
      ...(files?.['sourceDocuments'] || []),
      ...(files?.['sourceDocument'] || []),
    ];
    if (uploadedFiles.length === 0) {
      return { docs: [] };
    }

    let parsedTitles: string[] = [];
    if (body?.newSourceDocumentTitles) {
      if (typeof body.newSourceDocumentTitles === "string") {
        try {
          const parsed = JSON.parse(body.newSourceDocumentTitles);
          if (Array.isArray(parsed)) parsedTitles = parsed.map((t) => String(t || ""));
        } catch {
          parsedTitles = [];
        }
      } else if (Array.isArray(body.newSourceDocumentTitles)) {
        parsedTitles = body.newSourceDocumentTitles.map((t: any) => String(t || ""));
      }
    }

    const docs: Array<{
      id: string;
      url: string;
      name: string;
      title: string;
      size: string;
      uploadedAt: string;
    }> = [];
    const allowedDocsRoot = path.resolve(path.join(process.cwd(), "public", "uploads", "documents"));

    for (let i = 0; i < uploadedFiles.length; i++) {
      const f = uploadedFiles[i];
      const check = validateAndFormatUploadedSourcePdf(f);
      if (!check.valid) {
        // Clean up any other files uploaded in this failed batch
        for (let j = i + 1; j < uploadedFiles.length; j++) {
          try {
            const p = path.resolve(uploadedFiles[j].path || "");
            if (p.startsWith(allowedDocsRoot + path.sep) && fs.existsSync(p)) {
              fs.unlinkSync(p);
            }
          } catch {
            // ignore
          }
        }
        return { error: check.error, docs: [] };
      }
      mirrorUploadToDist(path.join("uploads", "documents", f.filename));
      const customTitle =
        (parsedTitles[i] && parsedTitles[i].trim()) ||
        (uploadedFiles.length === 1 && typeof body?.sourceDocumentTitle === "string"
          ? body.sourceDocumentTitle.trim()
          : "");
      docs.push({
        id: `doc_${Date.now()}_${i}_${Math.round(Math.random() * 1e6)}`,
        url: `/uploads/documents/${f.filename}`,
        name: check.safeOriginalName,
        title: customTitle
          ? customTitle.slice(0, 180)
          : check.safeOriginalName.replace(/\.pdf$/i, ""),
        size: check.sizeLabel,
        uploadedAt: new Date().toISOString(),
      });
    }

    return { docs };
  }

  router.post("/api/admin/news", requireAuth, requireAdmin, handleNewsUpload, (req: any, res: any) => {
    const db = getDb();
    const {
      title,
      category,
      description,
      content,
      wijkSlug,
      wijkNaam,
      authorId,
      authorName,
      authorRole,
      authorAvatar,
      isHidden,
      videoTitle,
      videoUrl: bodyVideoUrl,
      isPodcast,
      podcastAudioUrl: bodyPodcastAudioUrl,
      podcastTitle,
      podcastDuration,
      podcastSpotifyUrl,
      podcastAppleUrl,
      podcastViews,
      membersOnly,
      isMembersOnly,
    } = req.body;
    const files = req.files as { [fieldname: string]: Express.Multer.File[] };
    const thumbnailUrl = files?.['thumbnail']?.[0] ? `/uploads/news/${files['thumbnail'][0].filename}` : '';
    const headerUrl = files?.['header']?.[0] ? `/uploads/news/${files['header'][0].filename}` : '';

    const videoFile = files?.['video']?.[0];
    const podcastAudioFile = files?.['podcastAudio']?.[0];
    if (videoFile) mirrorUploadToDist(path.join("uploads", "videos", videoFile.filename));
    if (podcastAudioFile) mirrorUploadToDist(path.join("uploads", "podcasts", podcastAudioFile.filename));

    const uploadedDocsResult = processUploadedSourceDocuments(files, req.body);
    if (uploadedDocsResult.error) {
      return res.status(400).json({ error: uploadedDocsResult.error });
    }
    const sourceDocuments = uploadedDocsResult.docs;
    const primaryDoc = sourceDocuments[0];

    const finalVideoUrl = videoFile ? `/uploads/videos/${videoFile.filename}` : (bodyVideoUrl || '');
    const finalPodcastAudioUrl = podcastAudioFile ? `/uploads/podcasts/${podcastAudioFile.filename}` : (bodyPodcastAudioUrl || '');
    const finalIsPodcast = isPodcast === "true" || isPodcast === true || Boolean(finalPodcastAudioUrl);
    const finalMembersOnly = membersOnly === "true" || membersOnly === true || isMembersOnly === "true" || isMembersOnly === true;

    // Gekoppelde standpunten (/standpunten als verdieping of als bron)
    const rawLinkedStandpunten = req.body.linkedStandpunten;
    let linkedStandpunten: any[] = [];
    if (rawLinkedStandpunten) {
      if (typeof rawLinkedStandpunten === "string") {
        try {
          linkedStandpunten = JSON.parse(rawLinkedStandpunten);
        } catch (_e) {
          linkedStandpunten = [];
        }
      } else if (Array.isArray(rawLinkedStandpunten)) {
        linkedStandpunten = rawLinkedStandpunten;
      }
    }

    const rawPubDate = req.body.publishedAt || req.body.createdAt || req.body.date;
    let resolvedCreatedAt = new Date().toISOString();
    if (rawPubDate && typeof rawPubDate === "string" && rawPubDate.trim()) {
      const trimmed = rawPubDate.trim();
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? new Date(`${trimmed}T12:00:00.000Z`)
        : new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        resolvedCreatedAt = parsed.toISOString();
      }
    }
    const resolvedDateOnly =
      typeof req.body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
        ? req.body.date.trim()
        : resolvedCreatedAt.slice(0, 10);

    const newArticle = {
      id: Date.now().toString(),
      title,
      category: category || (finalIsPodcast ? "Podcast" : "Algemeen"),
      description: description || "",
      content: content || "",
      wijkSlug: wijkSlug || "",
      wijkNaam: wijkNaam || "",
      author: authorName || req.body.author || "",
      authorId: authorId || "",
      authorName: authorName || "",
      authorRole: authorRole || "",
      authorAvatar: authorAvatar || "",
      thumbnailUrl,
      headerUrl,
      // Video fields
      videoUrl: finalVideoUrl,
      videoTitle: videoTitle || "",
      // Podcast fields
      isPodcast: finalIsPodcast,
      podcastAudioUrl: finalPodcastAudioUrl,
      podcastTitle: podcastTitle || "",
      podcastDuration: podcastDuration || "",
      podcastSpotifyUrl: podcastSpotifyUrl || "",
      podcastAppleUrl: podcastAppleUrl || "",
      podcastViews: Number(podcastViews) || 0,
      // Verdiepende brondocumenten (.PDF)
      sourceDocuments,
      sourceDocumentUrl: primaryDoc?.url || "",
      sourceDocumentName: primaryDoc?.name || "",
      sourceDocumentTitle: primaryDoc?.title || "",
      sourceDocumentSize: primaryDoc?.size || "",
      isHidden: isHidden === "true" || isHidden === true,
      membersOnly: finalMembersOnly,
      isMembersOnly: finalMembersOnly,
      linkedStandpunten,
      date: resolvedDateOnly,
      createdAt: resolvedCreatedAt
    };
    db.news.push(newArticle);
    saveDb(db);
    res.status(201).json(newArticle);
  });

  router.put("/api/admin/news/:id", requireAuth, requireAdmin, handleNewsUpload, (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const {
      title,
      category,
      description,
      content,
      wijkSlug,
      wijkNaam,
      authorId,
      authorName,
      authorRole,
      authorAvatar,
      isHidden,
      videoTitle,
      videoUrl: bodyVideoUrl,
      isPodcast,
      podcastAudioUrl: bodyPodcastAudioUrl,
      podcastTitle,
      podcastDuration,
      podcastSpotifyUrl,
      podcastAppleUrl,
      podcastViews,
      membersOnly,
      isMembersOnly,
      sourceDocumentTitle,
      removeSourceDocument,
      existingSourceDocuments,
    } = req.body;
    const files = req.files as { [fieldname: string]: Express.Multer.File[] };
    const current = db.news[index];

    const thumbnailUrl = files?.['thumbnail']?.[0] ? `/uploads/news/${files['thumbnail'][0].filename}` : current.thumbnailUrl;
    const headerUrl = files?.['header']?.[0] ? `/uploads/news/${files['header'][0].filename}` : current.headerUrl;

    const videoFile = files?.['video']?.[0];
    const podcastAudioFile = files?.['podcastAudio']?.[0];
    if (videoFile) mirrorUploadToDist(path.join("uploads", "videos", videoFile.filename));
    if (podcastAudioFile) mirrorUploadToDist(path.join("uploads", "podcasts", podcastAudioFile.filename));

    const uploadedDocsResult = processUploadedSourceDocuments(files, req.body);
    if (uploadedDocsResult.error) {
      return res.status(400).json({ error: uploadedDocsResult.error });
    }

    const currentExistingDocs = normalizeExistingArticleDocs(current);
    let keptExistingDocs = currentExistingDocs;

    if (existingSourceDocuments !== undefined) {
      let requestedKept: any[] = [];
      if (typeof existingSourceDocuments === "string") {
        try {
          const parsed = JSON.parse(existingSourceDocuments);
          if (Array.isArray(parsed)) requestedKept = parsed;
        } catch {
          requestedKept = [];
        }
      } else if (Array.isArray(existingSourceDocuments)) {
        requestedKept = existingSourceDocuments;
      }
      // Allowlist: only retain documents that actually belong to the existing article
      const currentByUrl = new Map(currentExistingDocs.map((d) => [d.url, d]));
      const currentById = new Map(currentExistingDocs.map((d) => [d.id, d]));
      keptExistingDocs = [];
      const seenUrls = new Set<string>();
      for (const reqDoc of requestedKept) {
        if (!reqDoc || typeof reqDoc !== "object") continue;
        const matched =
          (typeof reqDoc.url === "string" && currentByUrl.get(reqDoc.url.trim())) ||
          (typeof reqDoc.id === "string" && currentById.get(reqDoc.id.trim()));
        if (!matched || seenUrls.has(matched.url)) continue;
        seenUrls.add(matched.url);
        keptExistingDocs.push({
          ...matched,
          title:
            typeof reqDoc.title === "string" && reqDoc.title.trim()
              ? reqDoc.title.trim().slice(0, 180)
              : matched.title,
        });
      }
    } else if (removeSourceDocument === "true" || removeSourceDocument === true) {
      keptExistingDocs = [];
    } else if (sourceDocumentTitle !== undefined && keptExistingDocs.length === 1) {
      keptExistingDocs = [
        {
          ...keptExistingDocs[0],
          title:
            typeof sourceDocumentTitle === "string" && sourceDocumentTitle.trim()
              ? sourceDocumentTitle.trim().slice(0, 180)
              : keptExistingDocs[0].name.replace(/\.pdf$/i, ""),
        },
      ];
    }

    const sourceDocuments = [...keptExistingDocs, ...uploadedDocsResult.docs];
    const primaryDoc = sourceDocuments[0];

    const finalVideoUrl = videoFile
      ? `/uploads/videos/${videoFile.filename}`
      : bodyVideoUrl !== undefined
      ? bodyVideoUrl
      : current.videoUrl || '';

    const finalPodcastAudioUrl = podcastAudioFile
      ? `/uploads/podcasts/${podcastAudioFile.filename}`
      : bodyPodcastAudioUrl !== undefined
      ? bodyPodcastAudioUrl
      : current.podcastAudioUrl || '';

    const finalIsPodcast =
      isPodcast !== undefined
        ? isPodcast === "true" || isPodcast === true
        : Boolean(current.isPodcast || finalPodcastAudioUrl);

    const parsedIsHidden = isHidden !== undefined ? (isHidden === "true" || isHidden === true) : Boolean(current.isHidden);

    const parsedMembersOnly =
      membersOnly !== undefined
        ? (membersOnly === "true" || membersOnly === true)
        : isMembersOnly !== undefined
        ? (isMembersOnly === "true" || isMembersOnly === true)
        : Boolean(current.membersOnly || current.isMembersOnly);

    // Gekoppelde standpunten (/standpunten als verdieping of als bron)
    const rawLinkedStandpunten = req.body.linkedStandpunten;
    let parsedLinkedStandpunten = current.linkedStandpunten || [];
    if (rawLinkedStandpunten !== undefined) {
      if (typeof rawLinkedStandpunten === "string") {
        try {
          parsedLinkedStandpunten = JSON.parse(rawLinkedStandpunten);
        } catch (_e) {
          parsedLinkedStandpunten = [];
        }
      } else if (Array.isArray(rawLinkedStandpunten)) {
        parsedLinkedStandpunten = rawLinkedStandpunten;
      }
    }

    const rawPubDate = req.body.publishedAt || req.body.createdAt || req.body.date;
    let updatedCreatedAt = current.createdAt || current.date || new Date().toISOString();
    let updatedDateOnly = current.date || (typeof updatedCreatedAt === "string" ? updatedCreatedAt.slice(0, 10) : new Date().toISOString().slice(0, 10));
    if (rawPubDate && typeof rawPubDate === "string" && rawPubDate.trim()) {
      const trimmed = rawPubDate.trim();
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? new Date(`${trimmed}T12:00:00.000Z`)
        : new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        updatedCreatedAt = parsed.toISOString();
        updatedDateOnly =
          typeof req.body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
            ? req.body.date.trim()
            : updatedCreatedAt.slice(0, 10);
      }
    }

    db.news[index] = {
      ...current,
      title: title !== undefined ? title : current.title,
      category: category !== undefined ? category : current.category,
      description: description !== undefined ? description : current.description,
      content: content !== undefined ? content : current.content,
      wijkSlug: wijkSlug !== undefined ? wijkSlug : current.wijkSlug,
      wijkNaam: wijkNaam !== undefined ? wijkNaam : current.wijkNaam,
      author: authorName !== undefined ? authorName : current.author,
      authorId: authorId !== undefined ? authorId : current.authorId,
      authorName: authorName !== undefined ? authorName : current.authorName,
      authorRole: authorRole !== undefined ? authorRole : current.authorRole,
      authorAvatar: authorAvatar !== undefined ? authorAvatar : current.authorAvatar,
      thumbnailUrl,
      headerUrl,
      // Video fields
      videoUrl: finalVideoUrl,
      videoTitle: videoTitle !== undefined ? videoTitle : (current.videoTitle || ''),
      // Podcast fields
      isPodcast: finalIsPodcast,
      podcastAudioUrl: finalPodcastAudioUrl,
      podcastTitle: podcastTitle !== undefined ? podcastTitle : (current.podcastTitle || ''),
      podcastDuration: podcastDuration !== undefined ? podcastDuration : (current.podcastDuration || ''),
      podcastSpotifyUrl: podcastSpotifyUrl !== undefined ? podcastSpotifyUrl : (current.podcastSpotifyUrl || ''),
      podcastAppleUrl: podcastAppleUrl !== undefined ? podcastAppleUrl : (current.podcastAppleUrl || ''),
      podcastViews: podcastViews !== undefined ? Number(podcastViews) : (current.podcastViews || 0),
      // Verdiepende brondocumenten (.PDF)
      sourceDocuments,
      sourceDocumentUrl: primaryDoc?.url || "",
      sourceDocumentName: primaryDoc?.name || "",
      sourceDocumentTitle: primaryDoc?.title || "",
      sourceDocumentSize: primaryDoc?.size || "",
      isHidden: parsedIsHidden,
      membersOnly: parsedMembersOnly,
      isMembersOnly: parsedMembersOnly,
      linkedStandpunten: parsedLinkedStandpunten,
      date: updatedDateOnly,
      createdAt: updatedCreatedAt,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json(db.news[index]);
  });

  router.delete("/api/admin/news/:id/source-documents/:docId", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const current = db.news[index];
    const targetDocId = decodeURIComponent(String(req.params.docId || "")).trim();
    const existingDocs = normalizeExistingArticleDocs(current);
    const remainingDocs = existingDocs.filter((d) => d.id !== targetDocId && d.url !== targetDocId);

    if (remainingDocs.length === existingDocs.length) {
      return res.status(404).json({ error: "Brondocument niet gevonden bij dit artikel" });
    }

    const primaryDoc = remainingDocs[0];
    db.news[index] = {
      ...current,
      sourceDocuments: remainingDocs,
      sourceDocumentUrl: primaryDoc?.url || "",
      sourceDocumentName: primaryDoc?.name || "",
      sourceDocumentTitle: primaryDoc?.title || "",
      sourceDocumentSize: primaryDoc?.size || "",
      updatedAt: new Date().toISOString(),
    };
    saveDb(db);
    res.json({ success: true, sourceDocuments: remainingDocs, article: db.news[index] });
  });

  // Generate & download spoken accessibility audio (.mp3) for a news article (strictly 'admin' role only)
  router.post("/api/admin/news/:id/speech-audio", requireAuth, requireAdmin, async (req: any, res: any) => {
    try {
      const role = String(req.user?.role || "").toLowerCase().trim();
      if (role !== "admin") {
        return res.status(403).json({
          error: "Toegang geweigerd: het downloaden van het voorleesbestand is uitsluitend beschikbaar voor de rol 'admin'.",
        });
      }

      const db = getDb();
      const targetId = decodeURIComponent(String(req.params.id || "")).trim();
      const article = (db.news || []).find(
        (n: any) =>
          String(n.id) === targetId ||
          String(n.slug || "") === targetId ||
          slugify(String(n.title || "")) === targetId
      );

      if (!article) {
        return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });
      }

      const stripBalancedTagBlocks = (
        html: string,
        tagName: string,
        matcher: (openTag: string) => boolean
      ): string => {
        if (!html) return "";
        const tokenRegex = new RegExp(`<\\/?${tagName}\\b[^>]*>`, "gi");
        let out = "";
        let cursor = 0;
        let depth = 0;
        let m: RegExpExecArray | null;
        while ((m = tokenRegex.exec(html)) !== null) {
          const token = m[0];
          const isClosing = token.startsWith("</");
          const isSelfClosing = token.endsWith("/>");
          if (depth === 0) {
            if (!isClosing && matcher(token)) {
              out += html.slice(cursor, m.index) + " ";
              cursor = m.index + token.length;
              if (!isSelfClosing) depth = 1;
            }
          } else if (isClosing) {
            depth--;
            if (depth === 0) cursor = m.index + token.length;
          } else if (!isSelfClosing) {
            depth++;
          }
        }
        if (depth === 0) out += html.slice(cursor);
        return out;
      };

      const cleanHtmlForSpeech = (rawHtml: string): string => {
        let s = stripBalancedTagBlocks(rawHtml, "div", (t) =>
          /data-dataproduct\s*=|data-product-container|dataproduct-embed|interactive-dataproduct|token-source__card|sidenote-card|infocard-card|infocard-content|\bhidden\b/i.test(
            t
          )
        );
        s = stripBalancedTagBlocks(s, "span", (t) =>
          /token-source__card|sidenote-card|infocard-card|infocard-content|\bhidden\b/i.test(t)
        );
        return s
          .replace(/<iframe[\s\S]*?<\/iframe>/gi, " ")
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
          .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
          .replace(/<button[\s\S]*?<\/button>/gi, " ")
          .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
          .replace(/<details[\s\S]*?<\/details>/gi, " ")
          .replace(/<sup[^>]*class=["'][^"']*token-source__star[^"']*["'][^>]*>[\s\S]*?<\/sup>/gi, "")
          .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, "$1. ")
          .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "$1. ")
          .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "$1. ")
          .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, "$1. ")
          .replace(/<[^>]*>/g, " ")
          .replace(/&nbsp;/gi, " ")
          .replace(/&amp;/gi, "en")
          .replace(/&rsquo;|&lsquo;|&#8217;|&#39;/gi, "'")
          .replace(/&ldquo;|&rdquo;|&quot;/gi, '"')
          .replace(/&mdash;|&ndash;/gi, " — ")
          .replace(/&euro;/gi, "€")
          .replace(/&hellip;/gi, "...")
          .replace(/[↗↘▲▼▴▾✕✖★☆]/g, " ")
          .replace(/\[dataproduct:[^\]]*\]/gi, " ")
          .replace(/\s+([.,!?;:])/g, "$1")
          .replace(/([.!?])\s*\./g, "$1")
          .replace(/\s+/g, " ")
          .trim();
      };

      const providedText = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      let fullText = providedText;

      if (!fullText) {
        const titleText = `Nieuwsbericht van Onafhankelijk Steenwijkerland: ${article.title || ""}. `;
        const rawAuthor = String(article.authorName || "").trim();
        const authorText =
          rawAuthor && !rawAuthor.toLowerCase().startsWith("tempadmin")
            ? `Geschreven door ${rawAuthor}. `
            : "";
        const leadText = cleanHtmlForSpeech(String(article.description || article.excerpt || ""));
        const bodyText = cleanHtmlForSpeech(String(article.content || ""));
        const normLead = leadText.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 60);
        const normBody = bodyText.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 80);
        const includeLead = leadText && (!normLead || !normBody.startsWith(normLead));
        fullText = `${titleText}${authorText}${includeLead ? `${leadText} ` : ""}${bodyText}`.trim();
      }

      // Cap length for safety while accommodating long articles
      fullText = fullText.replace(/\s+/g, " ").trim().slice(0, 50000);
      if (!fullText) {
        return res.status(400).json({ error: "Geen voorleestekst beschikbaar voor dit artikel." });
      }

      // Split text into natural sentence/clause/word chunks of <= 180 characters
      const MAX_CHUNK_LEN = 180;
      const chunks: string[] = [];
      const sentences = fullText.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [fullText];
      let currentChunk = "";

      const pushWords = (segment: string) => {
        const words = segment.trim().split(/\s+/);
        for (const word of words) {
          if (!word) continue;
          if (word.length > MAX_CHUNK_LEN) {
            if (currentChunk) {
              chunks.push(currentChunk.trim());
              currentChunk = "";
            }
            for (let i = 0; i < word.length; i += MAX_CHUNK_LEN) {
              chunks.push(word.slice(i, i + MAX_CHUNK_LEN));
            }
            continue;
          }
          if ((currentChunk + " " + word).trim().length <= MAX_CHUNK_LEN) {
            currentChunk = (currentChunk + " " + word).trim();
          } else {
            if (currentChunk) chunks.push(currentChunk.trim());
            currentChunk = word;
          }
        }
      };

      for (const sentence of sentences) {
        const trimmed = sentence.trim();
        if (!trimmed) continue;
        if (trimmed.length <= MAX_CHUNK_LEN) {
          if ((currentChunk + " " + trimmed).trim().length <= MAX_CHUNK_LEN) {
            currentChunk = (currentChunk + " " + trimmed).trim();
          } else {
            if (currentChunk) chunks.push(currentChunk.trim());
            currentChunk = trimmed;
          }
        } else {
          // Split long sentences on clauses first
          const clauses = trimmed.match(/[^,;—–:]+[,;—–:]+|[^,;—–:]+$/g) || [trimmed];
          for (const clause of clauses) {
            const cTrimmed = clause.trim();
            if (!cTrimmed) continue;
            if (cTrimmed.length <= MAX_CHUNK_LEN) {
              if ((currentChunk + " " + cTrimmed).trim().length <= MAX_CHUNK_LEN) {
                currentChunk = (currentChunk + " " + cTrimmed).trim();
              } else {
                if (currentChunk) chunks.push(currentChunk.trim());
                currentChunk = cTrimmed;
              }
            } else {
              pushWords(cTrimmed);
            }
          }
        }
      }
      if (currentChunk.trim()) {
        chunks.push(currentChunk.trim());
      }

      const audioBuffers: Buffer[] = new Array(chunks.length);
      const BATCH_SIZE = 4;

      for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
        const batch = chunks.slice(i, i + BATCH_SIZE);
        await Promise.all(
          batch.map(async (chunkText, batchIdx) => {
            const ttsUrl = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=nl&client=gtx&q=${encodeURIComponent(
              chunkText
            )}`;
            const ttsRes = await safeOutboundFetch(ttsUrl, {
              allowedHosts: ["translate.googleapis.com"],
              timeoutMs: 8000,
              maxRedirects: 0,
              headers: {
                "User-Agent":
                  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
              },
            });
            if (!ttsRes.ok) {
              throw new Error(`TTS segment ${i + batchIdx + 1} mislukt (HTTP ${ttsRes.status})`);
            }
            const arrBuf = await ttsRes.arrayBuffer();
            audioBuffers[i + batchIdx] = Buffer.from(arrBuf);
          })
        );
      }

      const combinedMp3 = Buffer.concat(audioBuffers.filter(Boolean));
      const safeSlug =
        slugify(String(article.title || article.id || "nieuwsbericht"))
          .replace(/[^a-z0-9-_]/gi, "-")
          .replace(/-+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 80) || "nieuwsbericht";

      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Content-Length", String(combinedMp3.length));
      res.setHeader("Content-Disposition", `attachment; filename="voorlezen-${safeSlug}.mp3"`);
      res.setHeader("Cache-Control", "no-store");
      return res.send(combinedMp3);
    } catch (err: any) {
      console.error("Fout bij genereren van voorlees-audiobestand:", err);
      return res.status(500).json({
        error: "Het voorleesbestand kon momenteel niet worden gegenereerd. Probeer het opnieuw.",
      });
    }
  });

  // Track / increment podcast view/play count
  router.post("/api/news/:id/podcast-view", (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => n.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: "Nieuws niet gevonden" });

    const current = db.news[index];
    const newViews = (Number(current.podcastViews) || 0) + 1;
    const stats = current.mediaStats || {
      video: { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 },
      podcast: { starts: newViews, p25: 0, p50: 0, p75: 0, p100: 0 }
    };
    if (!stats.podcast) {
      stats.podcast = { starts: newViews, p25: 0, p50: 0, p75: 0, p100: 0 };
    } else {
      stats.podcast.starts = newViews;
    }

    db.news[index] = {
      ...current,
      podcastViews: newViews,
      mediaStats: stats,
    };
    saveDb(db);
    res.json({ success: true, podcastViews: newViews, mediaStats: stats });
  });

  // Track media playback progress / depth milestones (start, 25%, 50%, 75%, 100% ThruPlay)
  router.post("/api/news/:id/media-progress", (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => n.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: "Nieuws niet gevonden" });

    const { mediaType = "podcast", milestone = "start" } = req.body;
    const current = db.news[index];

    // Ensure mediaStats structure
    const stats = current.mediaStats || {
      video: { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 },
      podcast: { starts: Number(current.podcastViews) || 0, p25: 0, p50: 0, p75: 0, p100: 0 }
    };

    const targetType: "video" | "podcast" = mediaType === "video" ? "video" : "podcast";
    if (!stats[targetType]) {
      stats[targetType] = { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 };
    }

    if (milestone === "start") {
      stats[targetType].starts = (Number(stats[targetType].starts) || 0) + 1;
      if (targetType === "podcast") {
        current.podcastViews = stats.podcast.starts;
      }
    } else if (milestone === "p25") {
      stats[targetType].p25 = (Number(stats[targetType].p25) || 0) + 1;
    } else if (milestone === "p50") {
      stats[targetType].p50 = (Number(stats[targetType].p50) || 0) + 1;
    } else if (milestone === "p75") {
      stats[targetType].p75 = (Number(stats[targetType].p75) || 0) + 1;
    } else if (milestone === "p100") {
      stats[targetType].p100 = (Number(stats[targetType].p100) || 0) + 1;
    }

    current.mediaStats = stats;
    db.news[index] = current;
    saveDb(db);

    res.json({
      success: true,
      mediaStats: stats,
      podcastViews: current.podcastViews || stats.podcast?.starts || 0
    });
  });

  const handleToggleVisibility = (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const current = db.news[index];
    const newIsHidden = req.body.isHidden !== undefined
      ? (req.body.isHidden === "true" || req.body.isHidden === true)
      : !current.isHidden;

    db.news[index] = {
      ...current,
      isHidden: newIsHidden,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json(db.news[index]);
  };

  router.patch("/api/admin/news/:id/toggle-visibility", requireAuth, requireAdmin, handleToggleVisibility);
  router.post("/api/admin/news/:id/toggle-visibility", requireAuth, requireAdmin, handleToggleVisibility);

  const handleToggleMembersOnly = (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const current = db.news[index];
    const newMembersOnly = req.body.membersOnly !== undefined
      ? (req.body.membersOnly === "true" || req.body.membersOnly === true)
      : !(current.membersOnly || current.isMembersOnly);

    db.news[index] = {
      ...current,
      membersOnly: newMembersOnly,
      isMembersOnly: newMembersOnly,
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
    res.json(db.news[index]);
  };

  router.patch("/api/admin/news/:id/toggle-members-only", requireAuth, requireAdmin, handleToggleMembersOnly);
  router.post("/api/admin/news/:id/toggle-members-only", requireAuth, requireAdmin, handleToggleMembersOnly);

  const handleUpdateNewsPublishedAt = (req: any, res: any) => {
    const db = getDb();
    const index = db.news.findIndex((n: any) => String(n.id) === String(req.params.id));
    if (index === -1) return res.status(404).json({ error: "Nieuwsbericht niet gevonden" });

    const rawPubDate = req.body.publishedAt || req.body.createdAt || req.body.date;
    if (!rawPubDate || typeof rawPubDate !== "string" || !rawPubDate.trim()) {
      return res.status(400).json({ error: "Geen geldige publicatiedatum opgegeven" });
    }

    const trimmed = rawPubDate.trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
      ? new Date(`${trimmed}T12:00:00.000Z`)
      : new Date(trimmed);
    if (isNaN(parsed.getTime())) {
      return res.status(400).json({ error: "Ongeldig datumformaat" });
    }

    const updatedCreatedAt = parsed.toISOString();
    const updatedDateOnly =
      typeof req.body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
        ? req.body.date.trim()
        : updatedCreatedAt.slice(0, 10);

    const current = db.news[index];
    db.news[index] = {
      ...current,
      date: updatedDateOnly,
      createdAt: updatedCreatedAt,
      updatedAt: new Date().toISOString(),
    };
    saveDb(db);
    res.json(db.news[index]);
  };

  router.patch("/api/admin/news/:id/published-at", requireAuth, requireAdmin, handleUpdateNewsPublishedAt);
  router.post("/api/admin/news/:id/published-at", requireAuth, requireAdmin, handleUpdateNewsPublishedAt);

  router.delete("/api/admin/news/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.news = db.news.filter((n: any) => String(n.id) !== String(req.params.id));
    saveDb(db);
    res.json({ message: "Nieuws verwijderd" });
  });

  // Admin: Upload news article image (for insertion in article content)
  router.post("/api/admin/news/upload-image", requireAuth, requireAdmin, upload.single("image"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen afbeeldingsbestand ontvangen" });
    }
    const validation = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "image", true);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason || "Ongeldige afbeelding" });
    }
    mirrorUploadToDist(path.join("uploads", "news", req.file.filename));
    const url = `/uploads/news/${req.file.filename}`;
    res.json({
      success: true,
      url,
      filename: req.file.originalname,
      size: req.file.size
    });
  });

  // --- PODCASTS API (Losgekoppeld van nieuws, geserveerd met caching) ---
  router.get("/api/podcasts", (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    if (!getFeatureFlags().podcasts) {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      return res.json([]);
    }
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=600");

    const snap = getPublicSiteSnapshot(getDb);
    const db = getDb();
    const sourcePodcasts = (snap.podcasts && Array.isArray(snap.podcasts)) ? snap.podcasts : (db.podcasts || []);
    
    const { wijkSlug, category, search } = req.query;
    let list = [...sourcePodcasts];

    if (wijkSlug && typeof wijkSlug === "string" && wijkSlug.trim()) {
      const slugLower = wijkSlug.trim().toLowerCase();
      list = list.filter((p: any) => (p.wijkSlug || "").toLowerCase() === slugLower);
    }

    if (category && typeof category === "string" && category.trim() && category !== "all") {
      const catLower = category.trim().toLowerCase();
      list = list.filter((p: any) => (p.category || "").toLowerCase() === catLower);
    }

    if (search && typeof search === "string" && search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((p: any) =>
        (p.title || "").toLowerCase().includes(q) ||
        (p.description || "").toLowerCase().includes(q) ||
        (p.category || "").toLowerCase().includes(q) ||
        (p.wijkNaam || "").toLowerCase().includes(q)
      );
    }

    list.sort((a: any, b: any) => {
      const dA = new Date(a.date || a.createdAt || 0).getTime();
      const dB = new Date(b.date || b.createdAt || 0).getTime();
      return dB - dA;
    });

    res.json(list);
  });

  router.get("/api/podcasts/:id", (req: any, res: any) => {
    if (!getFeatureFlags().podcasts) {
      return res.status(404).json({ error: "Podcastmodule is uitgeschakeld." });
    }
    const db = getDb();
    if (!db.podcasts) db.podcasts = [];
    const item = db.podcasts.find((p: any) => p.id === req.params.id);
    if (!item) return res.status(404).json({ error: "Podcast aflevering niet gevonden" });
    res.json(item);
  });

  router.post("/api/admin/podcasts", requirePodcastsEnabled, requireAuth, requireAdmin, upload.fields([
    { name: "thumbnail", maxCount: 1 },
    { name: "audio", maxCount: 1 }
  ]), (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.podcasts) db.podcasts = [];
      const {
        title,
        description,
        category,
        wijkSlug,
        wijkNaam,
        duration,
        date,
        author,
        authorId,
        spotifyUrl,
        appleUrl,
        thumbnailUrl: bodyThumbnailUrl,
        audioUrl: bodyAudioUrl
      } = req.body;

      if (!title || !title.trim()) {
        return res.status(400).json({ error: "Titel is verplicht" });
      }

      const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      const thumbFile = files?.["thumbnail"]?.[0];
      const audioFile = files?.["audio"]?.[0];

      if (thumbFile) mirrorUploadToDist(path.join("uploads", "podcasts", thumbFile.filename));
      if (audioFile) mirrorUploadToDist(path.join("uploads", "podcasts", audioFile.filename));

      const finalThumb = thumbFile ? `/uploads/podcasts/${thumbFile.filename}` : (bodyThumbnailUrl || "");
      const finalAudio = audioFile ? `/uploads/podcasts/${audioFile.filename}` : (bodyAudioUrl || "");

      const newPodcast = {
        id: "pod-" + Date.now() + "-" + Math.random().toString(36).substr(2, 4),
        title: title.trim(),
        description: (description || "").trim(),
        category: (category || "Algemeen").trim(),
        wijkSlug: (wijkSlug || "").trim(),
        wijkNaam: (wijkNaam || "").trim(),
        thumbnailUrl: finalThumb,
        audioUrl: finalAudio,
        duration: (duration || "").trim(),
        date: date || new Date().toISOString().split("T")[0],
        author: (author || "Onafhankelijk Steenwijkerland").trim(),
        authorId: (authorId || "").trim(),
        spotifyUrl: (spotifyUrl || "").trim(),
        appleUrl: (appleUrl || "").trim(),
        views: 0,
        mediaStats: { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 },
        createdAt: new Date().toISOString()
      };

      db.podcasts.unshift(newPodcast);
      saveDb(db);
      res.json(newPodcast);
    } catch (err: any) {
      console.error("[POST /api/admin/podcasts ERROR]", err);
      res.status(500).json({ error: "Fout bij aanmaken podcast: " + (err?.message || "Serverfout") });
    }
  });

  router.put("/api/admin/podcasts/:id", requirePodcastsEnabled, requireAuth, requireAdmin, upload.fields([
    { name: "thumbnail", maxCount: 1 },
    { name: "audio", maxCount: 1 }
  ]), (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.podcasts) db.podcasts = [];
      const idx = db.podcasts.findIndex((p: any) => p.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: "Podcast aflevering niet gevonden" });

      const current = db.podcasts[idx];
      const {
        title,
        description,
        category,
        wijkSlug,
        wijkNaam,
        duration,
        date,
        author,
        authorId,
        spotifyUrl,
        appleUrl,
        thumbnailUrl: bodyThumbnailUrl,
        audioUrl: bodyAudioUrl
      } = req.body;

      const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      const thumbFile = files?.["thumbnail"]?.[0];
      const audioFile = files?.["audio"]?.[0];

      if (thumbFile) mirrorUploadToDist(path.join("uploads", "podcasts", thumbFile.filename));
      if (audioFile) mirrorUploadToDist(path.join("uploads", "podcasts", audioFile.filename));

      const finalThumb = thumbFile
        ? `/uploads/podcasts/${thumbFile.filename}`
        : (bodyThumbnailUrl !== undefined ? bodyThumbnailUrl : current.thumbnailUrl);

      const finalAudio = audioFile
        ? `/uploads/podcasts/${audioFile.filename}`
        : (bodyAudioUrl !== undefined ? bodyAudioUrl : current.audioUrl);

      const updated = {
        ...current,
        title: title !== undefined ? title.trim() : current.title,
        description: description !== undefined ? description.trim() : current.description,
        category: category !== undefined ? category.trim() : current.category,
        wijkSlug: wijkSlug !== undefined ? wijkSlug.trim() : current.wijkSlug,
        wijkNaam: wijkNaam !== undefined ? wijkNaam.trim() : current.wijkNaam,
        thumbnailUrl: finalThumb,
        audioUrl: finalAudio,
        duration: duration !== undefined ? duration.trim() : current.duration,
        date: date !== undefined ? date : current.date,
        author: author !== undefined ? author.trim() : current.author,
        authorId: authorId !== undefined ? authorId.trim() : current.authorId,
        spotifyUrl: spotifyUrl !== undefined ? spotifyUrl.trim() : current.spotifyUrl,
        appleUrl: appleUrl !== undefined ? appleUrl.trim() : current.appleUrl,
        updatedAt: new Date().toISOString()
      };

      db.podcasts[idx] = updated;
      saveDb(db);
      res.json(updated);
    } catch (err: any) {
      console.error("[PUT /api/admin/podcasts/:id ERROR]", err);
      res.status(500).json({ error: "Fout bij bijwerken podcast: " + (err?.message || "Serverfout") });
    }
  });

  router.delete("/api/admin/podcasts/:id", requirePodcastsEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.podcasts) db.podcasts = [];
      const countBefore = db.podcasts.length;
      db.podcasts = db.podcasts.filter((p: any) => p.id !== req.params.id);
      if (db.podcasts.length === countBefore) {
        return res.status(404).json({ error: "Podcast niet gevonden" });
      }
      saveDb(db);
      res.json({ success: true, message: "Podcast aflevering succesvol verwijderd" });
    } catch (err: any) {
      console.error("[DELETE /api/admin/podcasts/:id ERROR]", err);
      res.status(500).json({ error: "Fout bij verwijderen podcast" });
    }
  });

  router.post("/api/podcasts/:id/view", (req: any, res: any) => {
    if (!getFeatureFlags().podcasts) {
      return res.status(404).json({ error: "Podcastmodule is uitgeschakeld." });
    }
    const db = getDb();
    if (!db.podcasts) db.podcasts = [];
    const idx = db.podcasts.findIndex((p: any) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: "Podcast niet gevonden" });

    const current = db.podcasts[idx];
    const { milestone = "start" } = req.body || {};
    const stats = current.mediaStats || { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 };

    if (milestone === "start") {
      stats.starts = (Number(stats.starts) || 0) + 1;
      current.views = stats.starts;
    } else if (milestone === "p25") {
      stats.p25 = (Number(stats.p25) || 0) + 1;
    } else if (milestone === "p50") {
      stats.p50 = (Number(stats.p50) || 0) + 1;
    } else if (milestone === "p75") {
      stats.p75 = (Number(stats.p75) || 0) + 1;
    } else if (milestone === "p100") {
      stats.p100 = (Number(stats.p100) || 0) + 1;
    }

    current.mediaStats = stats;
    db.podcasts[idx] = current;
    saveDb(db);
    res.json({ success: true, views: current.views || stats.starts, mediaStats: stats });
  });

  // External News ("In de media") Routes
  router.get("/api/external-news", (req: any, res: any) => {
    const db = getDb();
    if (!db.externalNews || db.externalNews.length === 0) {
      db.externalNews = [
        {
          id: "ext-1",
          title: "Onafhankelijk Steenwijkerland pleit voor meer betaalbare starterswoningen in Steenwijk",
          sourceName: "Steenwijker Courant",
          sourceLogo: "newspaper",
          url: "https://www.steenwijkercourant.nl",
          publishedAt: "2026-10-12",
          summary: "In de raadsvergadering vroeg de fractie aandacht voor de krapte op de woningmarkt voor jongeren."
        },
        {
          id: "ext-2",
          title: "Debat over verduurzaming gemeentelijke gebouwen verhit gemoederen",
          sourceName: "De Stentor",
          sourceLogo: "newspaper",
          url: "https://www.destentor.nl",
          publishedAt: "2026-10-08",
          summary: "Raadslid Sammy van Andel diende een amendement in voor energiebesparing bij sportaccommodaties."
        },
        {
          id: "ext-3",
          title: "Verkeersveiligheid rondom scholen Giethoorn hoog op de agenda",
          sourceName: "RTV Oost",
          sourceLogo: "tv",
          url: "https://www.rtvoost.nl",
          publishedAt: "2026-09-28",
          summary: "Nieuwe verkeersmaatregelen voorgesteld na petitie van verontruste ouders."
        }
      ];
      saveDb(db);
    }
    const sorted = [...db.externalNews].sort((a: any, b: any) => {
      const dA = new Date(a.publishedAt || 0).getTime();
      const dB = new Date(b.publishedAt || 0).getTime();
      return dB - dA;
    });
    res.json(sorted);
  });

  const isSafeHttpUrl = (raw: unknown): boolean => {
    if (typeof raw !== "string") return false;
    try {
      const parsed = new URL(raw.trim());
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  };

  router.post("/api/admin/external-news", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.externalNews) db.externalNews = [];
      const { title, sourceName, sourceLogo, url, publishedAt, summary } = req.body;
      if (!title || !sourceName || !url) {
        return res.status(400).json({ error: "Titel, bronnaam en link zijn verplicht." });
      }
      if (!isSafeHttpUrl(url)) {
        return res.status(400).json({ error: "Alleen geldige https:// of http:// links zijn toegestaan." });
      }
      const newItem = {
        id: "ext-" + Date.now() + "-" + Math.random().toString(36).substr(2, 4),
        title: title.trim(),
        sourceName: sourceName.trim(),
        sourceLogo: (sourceLogo || "newspaper").trim(),
        url: url.trim(),
        publishedAt: publishedAt || new Date().toISOString().split("T")[0],
        summary: (summary || "").trim(),
        createdAt: new Date().toISOString()
      };
      db.externalNews.unshift(newItem);
      saveDb(db);
      res.json(newItem);
    } catch (err: any) {
      console.error("[POST /api/admin/external-news ERROR]", err);
      res.status(500).json({ error: "Fout bij aanmaken extern nieuws: " + (err?.message || "Serverfout") });
    }
  });

  router.put("/api/admin/external-news/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.externalNews) db.externalNews = [];
      const idx = db.externalNews.findIndex((item: any) => item.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: "Extern nieuws niet gevonden" });

      const { title, sourceName, sourceLogo, url, publishedAt, summary } = req.body;
      if (url !== undefined && !isSafeHttpUrl(url)) {
        return res.status(400).json({ error: "Alleen geldige https:// of http:// links zijn toegestaan." });
      }
      db.externalNews[idx] = {
        ...db.externalNews[idx],
        title: title !== undefined ? title.trim() : db.externalNews[idx].title,
        sourceName: sourceName !== undefined ? sourceName.trim() : db.externalNews[idx].sourceName,
        sourceLogo: sourceLogo !== undefined ? sourceLogo.trim() : db.externalNews[idx].sourceLogo,
        url: url !== undefined ? url.trim() : db.externalNews[idx].url,
        publishedAt: publishedAt !== undefined ? publishedAt : db.externalNews[idx].publishedAt,
        summary: summary !== undefined ? summary.trim() : db.externalNews[idx].summary,
        updatedAt: new Date().toISOString()
      };
      saveDb(db);
      res.json(db.externalNews[idx]);
    } catch (err: any) {
      console.error("[PUT /api/admin/external-news ERROR]", err);
      res.status(500).json({ error: "Fout bij bewerken extern nieuws: " + (err?.message || "Serverfout") });
    }
  });

  router.delete("/api/admin/external-news/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      if (!db.externalNews) db.externalNews = [];
      db.externalNews = db.externalNews.filter((item: any) => item.id !== req.params.id);
      saveDb(db);
      res.json({ message: "Extern nieuwsbericht verwijderd" });
    } catch (err: any) {
      console.error("[DELETE /api/admin/external-news ERROR]", err);
      res.status(500).json({ error: "Fout bij verwijderen extern nieuws: " + (err?.message || "Serverfout") });
    }
  });

  // Admin: Upload news article video (.mp4, .webm, .mov)
  router.post("/api/admin/news/upload-video", requireAuth, requireAdmin, upload.single("video"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen videobestand ontvangen" });
    }
    const validation = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "video", true);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason || "Ongeldig videobestand" });
    }
    mirrorUploadToDist(path.join("uploads", "videos", req.file.filename));
    const url = `/uploads/videos/${req.file.filename}`;
    res.json({
      success: true,
      url,
      filename: req.file.originalname,
      size: req.file.size
    });
  });

  // Admin: Upload news podcast audio (.mp3, .m4a, .wav, .aac, .ogg)
  router.post("/api/admin/news/upload-audio", requireAuth, requireAdmin, upload.single("audio"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen audiobestand ontvangen" });
    }
    const validation = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "audio", true);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason || "Ongeldig audiobestand" });
    }
    mirrorUploadToDist(path.join("uploads", "podcasts", req.file.filename));
    const url = `/uploads/podcasts/${req.file.filename}`;
    res.json({
      success: true,
      url,
      filename: req.file.originalname,
      size: req.file.size
    });
  });

  // Admin: Upload interactive .html dataproduct (Python Folium maps, Plotly charts, Altair, etc.)
  router.post("/api/admin/news/upload-dataproduct", requireAuth, requireAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen .html bestand ontvangen" });
    }
    const validation = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "dataproduct", true);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.reason || "Alleen .html of .htm bestanden zijn toegestaan voor interactieve dataproducten" });
    }
    mirrorUploadToDist(path.join("uploads", "dataproducts", req.file.filename));
    const url = `/uploads/dataproducts/${req.file.filename}`;
    res.json({
      success: true,
      url,
      filename: req.file.originalname,
      size: req.file.size
    });
  });

  // Category Management Routes
  router.get("/api/categories", (req, res) => {
    const db = getDb();
    res.json(db.categories || []);
  });

  router.post("/api/admin/categories", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const { name, description, color, slug } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Categorienaam is verplicht" });
    }

    const trimmedName = name.trim();
    const cleanSlug = (slug && slug.trim() ? slug : trimmedName)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

    const exists = db.categories.some(
      (c: any) => c.name.toLowerCase() === trimmedName.toLowerCase() || c.slug === cleanSlug
    );
    if (exists) {
      return res.status(400).json({ error: "Een categorie met deze naam of slug bestaat al" });
    }

    const newCategory = {
      id: Date.now().toString(),
      name: trimmedName,
      slug: cleanSlug || `cat-${Date.now()}`,
      description: description ? description.trim() : "",
      color: color || "#EAB308",
      createdAt: new Date().toISOString()
    };

    db.categories.push(newCategory);
    saveDb(db);
    res.status(201).json(newCategory);
  });

  router.put("/api/admin/categories/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const index = db.categories.findIndex((c: any) => c.id === req.params.id);
    if (index === -1) return res.status(404).json({ error: "Categorie niet gevonden" });

    const { name, description, color, slug } = req.body;
    const current = db.categories[index];

    let cleanSlug = current.slug;
    if (slug && slug.trim()) {
      cleanSlug = slug
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    }

    db.categories[index] = {
      ...current,
      name: name && name.trim() ? name.trim() : current.name,
      slug: cleanSlug,
      description: description !== undefined ? description.trim() : current.description,
      color: color || current.color || "#EAB308",
      updatedAt: new Date().toISOString()
    };

    saveDb(db);
    res.json(db.categories[index]);
  });

  router.delete("/api/admin/categories/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const cat = db.categories.find((c: any) => c.id === req.params.id);
    if (!cat) return res.status(404).json({ error: "Categorie niet gevonden" });

    db.categories = db.categories.filter((c: any) => c.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Categorie verwijderd" });
  });

  return router;
}
