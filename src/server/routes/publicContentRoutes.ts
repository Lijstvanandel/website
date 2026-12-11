import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import {
  verifyAntiSpamSubmission,
  countUrlsInText,
  isValidEmailStrict,
  isValidPhoneStrict,
  getClientIp,
  checkDuplicateSubmissionFlood,
} from "../antiSpamService.js";
import {
  invalidateVideoThumbnailCache,
  prebakeAllVideoThumbnails,
} from "../videoThumbnailService.js";
import { DEFAULT_FRACTIELEDEN } from "../../data/fractieleden.js";
import { syncWijkenWithBuurtkaart, LEGACY_SLUG_MAP } from "../../data/defaultWijken.js";
import { HOOGEVEEN_LEGACY_SLUG_MAP } from "../../data/hoogeveenMapData.js";
import { DEFAULT_SPEERPUNTEN } from "../../data/defaultSpeerpunten.js";
import { hoofdstukken } from "../../data/partijprogramma.js";
import { getPublicSiteSnapshot, invalidatePublicSiteSnapshot } from "../siteSnapshotCache.js";
import type { ServerRouteContext } from "../serverContext.js";

export function createPublicContentRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    jwtSecret: JWT_SECRET,
    getSafeSharp,
    upload,
    syncFileAcrossUploadDirs,
    mirrorUploadToDist,
    requireAuth,
    requireAdmin,
    requireSecretaryOrAdmin,
    optionalAuth,
    contactLimiter,
    articleErrorLimiter,
    computeMembershipDetails,
  } = ctx;

  // Helper to sanitize internal asset photos to modern lightweight WebP format and resolve cutout photo
  const sanitizeFractielidPhoto = (m: any) => {
    if (!m) return m;
    let img = m.imgUrl || m.img || "";
    if (img.startsWith("/assets/") && (img.endsWith(".png") || img.endsWith(".jpg"))) {
      img = img.replace(/\.(png|jpg)$/i, ".webp");
    }
    let cutout = m.cutoutImageUrl || m.photoNoBgUrl || "";
    if (!cutout) {
      const matchDefault = DEFAULT_FRACTIELEDEN.find(
        (df) =>
          String(df.id) === String(m.id) ||
          df.name.toLowerCase() === (m.name || "").toLowerCase()
      );
      if (matchDefault?.cutoutImageUrl) {
        cutout = matchDefault.cutoutImageUrl;
      }
    }
    let beloftes = m.beloftes;
    if (beloftes === undefined) {
      const matchDefault = DEFAULT_FRACTIELEDEN.find(
        (df) =>
          String(df.id) === String(m.id) ||
          df.name.toLowerCase() === (m.name || "").toLowerCase()
      );
      if (matchDefault?.beloftes) {
        beloftes = matchDefault.beloftes;
      }
    }
    return { ...m, imgUrl: img, img: img, cutoutImageUrl: cutout, beloftes };
  };

  // Public & Admin Routes - Fractieleden (Served from In-Memory Snapshot with CDN ETag & Cache-Control)
  router.get("/api/fractieleden", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    if (req.headers["if-none-match"] === snap.etag) {
      return res.status(304).end();
    }
    res.json(snap.fractieleden);
  });

  router.get("/api/fractieleden/:id", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    const lid = (snap.fractieleden || []).find((f: any) => String(f.id) === String(req.params.id));
    if (!lid) return res.status(404).json({ error: "Fractielid niet gevonden" });
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    res.json(lid);
  });

  // Helper to convert newly uploaded fractielid images to optimized WebP (max 1200px)
  const optimizeFractielidUploadToWebp = async (file?: Express.Multer.File): Promise<string | null> => {
    if (!file?.path) return null;
    const ext = path.extname(file.filename).toLowerCase();
    if (!/\.(png|jpe?g|webp)$/i.test(ext)) {
      syncFileAcrossUploadDirs(file.path);
      return `/uploads/fractieleden/${file.filename}`;
    }
    const sharp = await getSafeSharp();
    if (!sharp) {
      syncFileAcrossUploadDirs(file.path);
      return `/uploads/fractieleden/${file.filename}`;
    }
    try {
      const webpFilename = file.filename.replace(/\.(png|jpe?g|webp)$/i, ".webp");
      const targetPath = path.join(path.dirname(file.path), webpFilename);
      const tmpPath = `${targetPath}.tmp`;
      await sharp(file.path)
        .rotate()
        .resize({ width: 1200, withoutEnlargement: true })
        .webp({ quality: 82, alphaQuality: 92, effort: 5 })
        .toFile(tmpPath);
      if (targetPath !== file.path && fs.existsSync(file.path)) {
        try {
          fs.unlinkSync(file.path);
        } catch (_unlinkErr) {
          // Ignore cleanup error
        }
      }
      fs.renameSync(tmpPath, targetPath);
      syncFileAcrossUploadDirs(targetPath);
      return `/uploads/fractieleden/${webpFilename}`;
    } catch {
      syncFileAcrossUploadDirs(file.path);
      return `/uploads/fractieleden/${file.filename}`;
    }
  };

  const parseSafeJsonArray = (raw: any): any[] => {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === "string" && raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  };

  const sanitizeSafeVideoUrl = (raw?: any): string => {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed.slice(0, 500);
    if (/^https?:\/\//i.test(trimmed)) return trimmed.slice(0, 500);
    return "";
  };

  const sanitizeBeloftes = (raw: any) => {
    return parseSafeJsonArray(raw)
      .map((item: any) => ({
        title: typeof item?.title === "string" ? item.title.trim().slice(0, 200) : "",
        detail: typeof item?.detail === "string" ? item.detail.trim().slice(0, 400) : "",
      }))
      .filter((item) => item.title.length > 0)
      .slice(0, 3);
  };

  const sanitizeMonthlyResults = (raw: any) => {
    return parseSafeJsonArray(raw)
      .map((item: any, idx: number) => ({
        id:
          typeof item?.id === "string" && item.id.trim()
            ? item.id.trim().slice(0, 64)
            : `mr-${Date.now()}-${idx}`,
        title: typeof item?.title === "string" ? item.title.trim().slice(0, 220) : "",
        result: typeof item?.result === "string" ? item.result.trim().slice(0, 500) : "",
        videoId: typeof item?.videoId === "string" ? item.videoId.trim().slice(0, 64) : "",
        videoUrl: sanitizeSafeVideoUrl(item?.videoUrl),
        durationLabel:
          typeof item?.durationLabel === "string" && item.durationLabel.trim()
            ? item.durationLabel.trim().slice(0, 20)
            : "0:45",
      }))
      .filter((item) => item.title.length > 0)
      .slice(0, 12);
  };

  router.post(
    "/api/admin/fractieleden",
    requireAuth,
    requireAdmin,
    upload.fields([{ name: "img", maxCount: 1 }, { name: "cutout", maxCount: 1 }]),
    async (req: any, res: any) => {
      const db = getDb();
      const { name, firstName, role, type, bio, speerpunten, beloftes, monthlyResultsMonth, monthlyResults, email, facebook, instagram, linkedin } = req.body;
      const imgFile = req.files?.["img"]?.[0];
      const cutoutFile = req.files?.["cutout"]?.[0];
      const optimizedImgUrl = await optimizeFractielidUploadToWebp(imgFile);
      const optimizedCutoutUrl = await optimizeFractielidUploadToWebp(cutoutFile);
      const imgUrl = optimizedImgUrl || (req.body.imgUrl || "");
      const cutoutImageUrl = optimizedCutoutUrl || (req.body.cutoutImageUrl || "");
      const newLid = {
        id: Date.now().toString(),
        name,
        firstName,
        role,
        type,
        bio,
        speerpunten: speerpunten ? parseSafeJsonArray(speerpunten) : [],
        beloftes: beloftes !== undefined ? sanitizeBeloftes(beloftes) : [],
        monthlyResultsMonth:
          typeof monthlyResultsMonth === "string" ? monthlyResultsMonth.trim().slice(0, 80) : "",
        monthlyResults: monthlyResults !== undefined ? sanitizeMonthlyResults(monthlyResults) : [],
        email,
        socials: { facebook, instagram, linkedin },
        imgUrl,
        cutoutImageUrl,
      };
      if (!db.fractieleden) db.fractieleden = [];
      db.fractieleden.push(newLid);
      invalidateVideoThumbnailCache();
      saveDb(db);
      prebakeAllVideoThumbnails(db, true).catch(() => {});
      res.status(201).json(sanitizeFractielidPhoto(newLid));
    }
  );

  router.put(
    "/api/admin/fractieleden/:id",
    requireAuth,
    requireAdmin,
    upload.fields([{ name: "img", maxCount: 1 }, { name: "cutout", maxCount: 1 }]),
    async (req: any, res: any) => {
      const db = getDb();
      const idx = (db.fractieleden || []).findIndex((f: any) => String(f.id) === String(req.params.id));
      if (idx === -1) return res.status(404).json({ error: "Fractielid niet gevonden" });
      const current = db.fractieleden[idx];
      const { name, firstName, role, type, bio, speerpunten, beloftes, monthlyResultsMonth, monthlyResults, email, facebook, instagram, linkedin } = req.body;
      const imgFile = req.files?.["img"]?.[0];
      const cutoutFile = req.files?.["cutout"]?.[0];
      const optimizedImgUrl = await optimizeFractielidUploadToWebp(imgFile);
      const optimizedCutoutUrl = await optimizeFractielidUploadToWebp(cutoutFile);

      const imgUrl = optimizedImgUrl || (req.body.imgUrl !== undefined ? req.body.imgUrl : current.imgUrl);
      const cutoutImageUrl = optimizedCutoutUrl || (req.body.cutoutImageUrl !== undefined ? req.body.cutoutImageUrl : current.cutoutImageUrl);

      const updatedLid = {
        ...current,
        name: name !== undefined ? name : current.name,
        firstName: firstName !== undefined ? firstName : current.firstName,
        role: role !== undefined ? role : current.role,
        type: type !== undefined ? type : current.type,
        bio: bio !== undefined ? bio : current.bio,
        speerpunten: speerpunten !== undefined ? parseSafeJsonArray(speerpunten) : current.speerpunten,
        beloftes: beloftes !== undefined ? sanitizeBeloftes(beloftes) : current.beloftes,
        monthlyResultsMonth:
          monthlyResultsMonth !== undefined
            ? String(monthlyResultsMonth || "").trim().slice(0, 80)
            : current.monthlyResultsMonth,
        monthlyResults:
          monthlyResults !== undefined ? sanitizeMonthlyResults(monthlyResults) : current.monthlyResults,
        email: email !== undefined ? email : current.email,
        socials: {
          facebook: facebook !== undefined ? facebook : current.socials?.facebook,
          instagram: instagram !== undefined ? instagram : current.socials?.instagram,
          linkedin: linkedin !== undefined ? linkedin : current.socials?.linkedin,
        },
        imgUrl,
        cutoutImageUrl,
      };
      db.fractieleden[idx] = updatedLid;
      invalidateVideoThumbnailCache();
      saveDb(db);
      prebakeAllVideoThumbnails(db, true).catch(() => {});
      res.json(sanitizeFractielidPhoto(updatedLid));
    }
  );

  router.delete("/api/admin/fractieleden/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.fractieleden = db.fractieleden.filter((f: any) => f.id !== req.params.id);
    invalidateVideoThumbnailCache();
    saveDb(db);
    prebakeAllVideoThumbnails(db, true).catch(() => {});
    res.json({ message: "Verwijderd" });
  });

  // Admin: Link a registered user to a fractielid / burgerraadslid
  router.post("/api/admin/fractieleden/:id/link-user", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const lid = (db.fractieleden || []).find((f: any) => String(f.id) === String(req.params.id));
    if (!lid) return res.status(404).json({ error: "Fractielid niet gevonden" });

    // Safely parse body if sent as string or if body parser was bypassed
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }
    const { userId } = body || {};

    if (userId && userId !== "none") {
      const targetUser = (db.users || []).find((u: any) => String(u.id) === String(userId));
      if (!targetUser) return res.status(404).json({ error: "Gekozen gebruiker niet gevonden" });
      lid.linkedUserId = targetUser.id;
      lid.linkedUsername = targetUser.username;
    } else {
      lid.linkedUserId = null;
      lid.linkedUsername = null;
    }

    // Synchronize existing belafspraken for this fractielid
    if (db.belafspraken && Array.isArray(db.belafspraken)) {
      db.belafspraken.forEach((b: any) => {
        if (String(b.fractielidId) === String(lid.id)) {
          b.linkedUserId = lid.linkedUserId;
          b.linkedUsername = lid.linkedUsername;
        }
      });
    }

    saveDb(db);
    res.json({ success: true, message: "Koppeling succesvol opgeslagen", fractielid: lid });
  });

  // =================================================================
  // QR LOCATIES & STICKER BEHEER (Voor stellingen via QR-codes)
  // =================================================================

  // GET /api/qr-locations/public/:slug - Get public QR location info (no auth required)
  router.get("/api/qr-locations/public/:slug", (req: any, res: any) => {
    const db = getDb();
    const qrLocations = db.qrLocations || [];
    const location = qrLocations.find((l: any) => l.slug === req.params.slug || l.id === req.params.slug);
    if (!location) {
      return res.status(404).json({ error: "QR-locatie niet gevonden" });
    }
    res.json(location);
  });

  // GET /api/admin/qr-locations - List all QR locations
  router.get("/api/admin/qr-locations", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const qrLocations = db.qrLocations || [];
    const submissions = db.stellingSubmissions || [];

    // Calculate submissions count per location
    const listWithStats = qrLocations.map((loc: any) => {
      const locationSubmissions = submissions.filter((s: any) => s.qrLocationId === loc.id || s.qrLocationId === loc.slug);
      return {
        ...loc,
        submissionCount: locationSubmissions.length
      };
    });

    res.json(listWithStats);
  });

  // POST /api/admin/qr-locations - Create a new QR location
  router.post("/api/admin/qr-locations", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.qrLocations) db.qrLocations = [];

    const { name, stickerText, description, address, customSlug } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Naam van de locatie is verplicht." });
    }

    const baseSlug = (customSlug || name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

    let finalSlug = baseSlug || `loc-${Date.now()}`;
    // Check if slug exists
    let counter = 1;
    while (db.qrLocations.some((l: any) => l.slug === finalSlug)) {
      finalSlug = `${baseSlug}-${counter++}`;
    }

    const newLocation = {
      id: `qr_${Date.now()}`,
      name: name.trim(),
      slug: finalSlug,
      stickerText: (stickerText || "Scan en geef direct je mening").trim(),
      description: (description || "").trim(),
      address: (address || "").trim(),
      createdAt: new Date().toISOString()
    };

    db.qrLocations.push(newLocation);
    saveDb(db);

    res.status(201).json({ success: true, location: newLocation });
  });

  // PUT /api/admin/qr-locations/:id - Update QR location
  router.put("/api/admin/qr-locations/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.qrLocations) db.qrLocations = [];

    const index = db.qrLocations.findIndex((l: any) => l.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: "Locatie niet gevonden." });
    }

    const current = db.qrLocations[index];
    const { name, stickerText, description, address } = req.body;

    const updated = {
      ...current,
      name: name ? name.trim() : current.name,
      stickerText: stickerText !== undefined ? stickerText.trim() : current.stickerText,
      description: description !== undefined ? description.trim() : current.description,
      address: address !== undefined ? address.trim() : current.address,
      updatedAt: new Date().toISOString()
    };

    db.qrLocations[index] = updated;
    saveDb(db);

    res.json({ success: true, location: updated });
  });

  // DELETE /api/admin/qr-locations/:id - Delete QR location
  router.delete("/api/admin/qr-locations/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.qrLocations) db.qrLocations = [];

    db.qrLocations = db.qrLocations.filter((l: any) => l.id !== req.params.id);
    saveDb(db);

    res.json({ success: true, message: "QR Locatie verwijderd." });
  });

  // =================================================================
  // STELLINGEN & PEILINGEN (PWA & Anonieme QR-code Peilingen)
  // =================================================================

  // GET /api/stellingen - Get active stellingen for paid members OR anonymous QR location visitors
  router.get("/api/stellingen", (req: any, res: any) => {
    const db = getDb();
    const qrSlug = req.query.location as string | undefined;

    let user: any = null;
    let isAnonymousQr = false;
    let activeQrLocation: any = null;

    // Check if accessing via QR location
    if (qrSlug) {
      const qrLocations = db.qrLocations || [];
      activeQrLocation = qrLocations.find((l: any) => l.slug === qrSlug || l.id === qrSlug);
      if (activeQrLocation) {
        isAnonymousQr = true;
      }
    }

    // If not valid QR location, require authentication with paid dues
    if (!isAnonymousQr) {
      // Check auth manually from session/token since route is public-accessible with QR
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
          error: "Inloggen vereist",
          code: "AUTH_REQUIRED",
          message: "Log in met een account van Onafhankelijk Steenwijkerland (OSL) om mee te doen aan peilingen, of scan een QR-code op locatie."
        });
      }

      const token = authHeader.split(" ")[1];
      try {
        const decoded: any = jwt.verify(token, JWT_SECRET);
        user = (db.users || []).find((u: any) => u.id === decoded.id);
        if (!user) {
          return res.status(401).json({ error: "Gebruiker niet gevonden" });
        }
      } catch (err) {
        return res.status(401).json({ error: "Ongeldig of verlopen token" });
      }

      const memDetails = computeMembershipDetails(user);
      if (!memDetails.isFullMember) {
        if (memDetails.membershipState === 'pending_24h') {
          return res.status(403).json({
            error: "Lidmaatschap in verwerking (24-uurs verificatieperiode)",
            code: "MEMBERSHIP_PENDING_24H",
            message: `Conform partijreglement is een account pas 24 uur na registratie/afrekenen volwaardig lid met stemrecht. Uw toegang wordt over ${memDetails.hoursRemaining24h} uur automatisch actief.`,
            hoursRemaining: memDetails.hoursRemaining24h,
            activatedAt: memDetails.activatedAt
          });
        }
        return res.status(403).json({
          error: "Exclusief voor contributiebetalende leden",
          code: "MEMBERSHIP_DUES_REQUIRED",
          message: "Deze peilingen zijn exclusief voor leden van Onafhankelijk Steenwijkerland (OSL) waarvan de contributie is voldaan."
        });
      }
    }

    const allStellingen = db.stellingen || [];
    const submissions = db.stellingSubmissions || [];
    const now = new Date();
    const todayStr = now.toISOString().split("T")[0];

    // Filter stellingen according to access mode (PWA/Login vs QR Location) and date window
    const formattedList = allStellingen
      .filter((s: any) => {
        if (s.active === false) return false;

        // Check start date (vanaf wanneer)
        if (s.startDate && s.startDate > todayStr) {
          return false; // Not yet started
        }

        // Check deadline date (tot wanneer)
        if (s.deadlineDate && s.deadlineDate < todayStr) {
          return false; // Expired
        }

        // Location filtering
        if (isAnonymousQr && activeQrLocation) {
          // If targeted to specific locations, must match this location
          if (Array.isArray(s.targetLocations) && s.targetLocations.length > 0) {
            const matchesLocation = s.targetLocations.includes(activeQrLocation.id) || s.targetLocations.includes(activeQrLocation.slug);
            if (!matchesLocation) return false;
          }
        } else {
          // Member PWA / Web login: Show if showInPwaAndApp is true or targetLocations is empty
          if (s.showInPwaAndApp === false && Array.isArray(s.targetLocations) && s.targetLocations.length > 0) {
            return false;
          }
        }

        return true;
      })
      .map((s: any) => {
        const totalAnswers = submissions.filter((sub: any) =>
          sub.answers && sub.answers.some((a: any) => a.stellingId === s.id)
        ).length;

        const isDeadlinePassed = s.deadlineDate ? s.deadlineDate < todayStr : false;
        const isMaxReached = s.maxParticipants && s.maxParticipants > 0 ? totalAnswers >= s.maxParticipants : false;
        const isNotStarted = s.startDate ? s.startDate > todayStr : false;
        const isOpen = !isDeadlinePassed && !isMaxReached && !isNotStarted;

        return {
          ...s,
          totalAnswers,
          isDeadlinePassed,
          isMaxReached,
          isOpen
        };
      })
      // Only keep open ones for active polling (or if max reached, hide them from active deck)
      .filter((s: any) => s.isOpen);

    // Check if user already submitted and calculate unvoted stellingen
    let userSubmission = null;
    let unvotedStellingen = formattedList;
    let hasSubmittedAllActive = false;

    if (user) {
      userSubmission = submissions.find((sub: any) => sub.userId === user.id);
      if (userSubmission && Array.isArray(userSubmission.answers)) {
        const answeredIds = new Set(userSubmission.answers.map((a: any) => a.stellingId));
        unvotedStellingen = formattedList.filter((s: any) => !answeredIds.has(s.id));
        hasSubmittedAllActive = formattedList.length > 0 && unvotedStellingen.length === 0;
      }
    }

    res.json({
      stellingen: user ? unvotedStellingen : formattedList,
      totalActiveStellingenCount: formattedList.length,
      isAnonymousQr,
      activeQrLocation: activeQrLocation || null,
      hasSubmitted: !!userSubmission,
      hasSubmittedAllActive,
      userSubmission: userSubmission || null
    });
  });

  // GET /api/admin/stellingen/export-csv - Export stelling(en) results to CSV format
  router.get("/api/admin/stellingen/export-csv", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const stellingen = db.stellingen || [];
    const submissions = db.stellingSubmissions || [];
    const stellingId = req.query.stellingId as string | undefined;

    let targetStellingen = stellingen;
    if (stellingId) {
      targetStellingen = stellingen.filter((s: any) => s.id === stellingId);
      if (targetStellingen.length === 0) {
        return res.status(404).json({ error: "Stelling niet gevonden." });
      }
    }

    // Prepare CSV rows
    const csvRows: string[] = [];
    // Header
    csvRows.push([
      "Inzending ID",
      "Datum & Tijd",
      "Type Deelnemer",
      "QR Locatie / Kanaal",
      "Gebruikersnaam / Deelnemer",
      "Woonplaats",
      "Stelling ID",
      "Stelling Titel",
      "Categorie",
      "Type Vraag",
      "Gegeven Antwoord / Score",
      "Algemene Opmerking Fractie"
    ].map(col => `"${String(col).replace(/"/g, '""')}"`).join(";"));

    submissions.forEach((sub: any) => {
      const isAnon = !!sub.isAnonymous;
      const channel = sub.qrLocationName || (sub.isPWA ? "PWA App (Leden)" : "Website (Leden)");
      const participant = isAnon ? `Anoniem (${sub.qrLocationName || "QR"})` : (sub.fullName || sub.username || "Lid");
      const city = sub.city || "Steenwijkerland";
      const dateStr = sub.submittedAt ? new Date(sub.submittedAt).toLocaleString("nl-NL") : "";
      const feedback = sub.generalFeedback || "";

      if (Array.isArray(sub.answers)) {
        sub.answers.forEach((ans: any) => {
          const stellingObj = targetStellingen.find((s: any) => s.id === ans.stellingId);
          if (!stellingObj) return;

          let displayVal = "";
          if (ans.value === "eens" || ans.value === true) displayVal = "Eens";
          else if (ans.value === "oneens" || ans.value === false) displayVal = "Oneens";
          else displayVal = String(ans.value);

          csvRows.push([
            sub.id || "",
            dateStr,
            isAnon ? "QR Locatie (Anoniem)" : "Partijlid",
            channel,
            participant,
            city,
            stellingObj.id,
            stellingObj.title,
            stellingObj.category || "Algemeen",
            stellingObj.type === "scale" ? "Schaal 1-10" : "Tinder Swipe",
            displayVal,
            feedback
          ].map(col => `"${String(col).replace(/"/g, '""')}"`).join(";"));
        });
      }
    });

    const csvContent = "\uFEFF" + csvRows.join("\r\n"); // UTF-8 BOM for proper Excel rendering in Dutch
    const filename = stellingId 
      ? `stelling_${stellingId}_export_${new Date().toISOString().split("T")[0]}.csv`
      : `alle_stellingen_export_${new Date().toISOString().split("T")[0]}.csv`;

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    return res.send(csvContent);
  });

  // POST /api/stellingen/submit - Submit answers and optional fractie feedback (Supports member or anonymous QR)
  router.post("/api/stellingen/submit", (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingSubmissions) db.stellingSubmissions = [];

    const { answers, generalFeedback, isPWA, qrLocationSlug, qrLocationId } = req.body;

    if (!Array.isArray(answers) || answers.length === 0) {
      return res.status(400).json({ error: "Er zijn geen antwoorden verzonden." });
    }

    let user: any = null;
    let isAnonymous = false;
    let matchedLocation: any = null;

    // Check if submitted via a valid QR location
    const qrSlug = qrLocationSlug || qrLocationId;
    if (qrSlug) {
      const qrLocations = db.qrLocations || [];
      matchedLocation = qrLocations.find((l: any) => l.slug === qrSlug || l.id === qrSlug);
      if (matchedLocation) {
        isAnonymous = true;
      }
    }

    // If not anonymous QR submission, authenticate user & check paid dues
    if (!isAnonymous) {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
          error: "Inloggen vereist",
          code: "AUTH_REQUIRED",
          message: "Log in om uw stem uit te brengen of scan een QR-code op locatie."
        });
      }

      const token = authHeader.split(" ")[1];
      try {
        const decoded: any = jwt.verify(token, JWT_SECRET);
        user = (db.users || []).find((u: any) => u.id === decoded.id);
        if (!user) {
          return res.status(401).json({ error: "Gebruiker niet gevonden" });
        }
      } catch (err) {
        return res.status(401).json({ error: "Ongeldig of verlopen token" });
      }

      const memDetails = computeMembershipDetails(user);
      if (!memDetails.isFullMember) {
        if (memDetails.membershipState === 'pending_24h') {
          return res.status(403).json({
            error: "Lidmaatschap in verwerking (24-uurs verificatieperiode)",
            code: "MEMBERSHIP_PENDING_24H",
            message: `Conform partijreglement is een account pas 24 uur na registratie/afrekenen volwaardig lid met stemrecht. Uw toegang wordt over ${memDetails.hoursRemaining24h} uur automatisch actief.`,
            hoursRemaining: memDetails.hoursRemaining24h,
            activatedAt: memDetails.activatedAt
          });
        }
        return res.status(403).json({
          error: "Exclusief voor contributiebetalende leden",
          code: "MEMBERSHIP_DUES_REQUIRED",
          message: "Stemmen op fractiestellingen is exclusief voor volwaardige leden."
        });
      }
    }

    // Check max participants limit per stelling
    const submissions = db.stellingSubmissions;
    const stellingen = db.stellingen || [];
    answers.forEach((ans: any) => {
      const stellingObj = stellingen.find((s: any) => s.id === ans.stellingId);
      if (stellingObj && stellingObj.maxParticipants && stellingObj.maxParticipants > 0) {
        const currentCount = submissions.filter((sub: any) =>
          sub.answers && sub.answers.some((a: any) => a.stellingId === ans.stellingId)
        ).length;
        if (currentCount >= stellingObj.maxParticipants) {
          // Max reached, stelling is now closed
          stellingObj.isMaxReached = true;
        }
      }
    });

    let submissionRecord: any;

    if (isAnonymous) {
      submissionRecord = {
        id: `sub_qr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        isAnonymous: true,
        qrLocationId: matchedLocation.id,
        qrLocationName: matchedLocation.name,
        qrLocationSlug: matchedLocation.slug,
        fullName: `Anonieme bezoeker (${matchedLocation.name})`,
        city: "Steenwijkerland",
        answers: answers.map((a: any) => ({
          stellingId: a.stellingId,
          type: a.type || "swipe",
          value: a.value,
          answeredAt: a.answeredAt || new Date().toISOString()
        })),
        generalFeedback: (generalFeedback || "").trim(),
        submittedAt: new Date().toISOString(),
        isPWA: !!isPWA
      };
      db.stellingSubmissions.push(submissionRecord);
    } else {
      // Member submission - merge answers with previous submissions if any
      const existingIdx = db.stellingSubmissions.findIndex((s: any) => s.userId === user.id);
      let mergedAnswers = answers.map((a: any) => ({
        stellingId: a.stellingId,
        type: a.type || "swipe",
        value: a.value,
        answeredAt: a.answeredAt || new Date().toISOString()
      }));

      if (existingIdx >= 0) {
        const oldAnswers = db.stellingSubmissions[existingIdx].answers || [];
        const newIds = new Set(mergedAnswers.map((a: any) => a.stellingId));
        // Keep old answers for previous stellingen and add / update new ones
        mergedAnswers = [...oldAnswers.filter((a: any) => !newIds.has(a.stellingId)), ...mergedAnswers];
      }

      submissionRecord = {
        id: existingIdx >= 0 ? db.stellingSubmissions[existingIdx].id : `sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        userId: user.id,
        username: user.username,
        fullName: user.fullName || user.username,
        city: user.city || "Steenwijkerland",
        isAnonymous: false,
        answers: mergedAnswers,
        generalFeedback: (generalFeedback || (existingIdx >= 0 ? db.stellingSubmissions[existingIdx].generalFeedback : "") || "").trim(),
        submittedAt: new Date().toISOString(),
        isPWA: !!isPWA
      };

      if (existingIdx >= 0) {
        db.stellingSubmissions[existingIdx] = submissionRecord;
      } else {
        db.stellingSubmissions.push(submissionRecord);
      }
    }

    saveDb(db);

    res.json({
      success: true,
      message: "Hartelijk dank voor uw mening! Uw reactie en eventuele opmerkingen worden meegenomen in de voorbereiding van onze fractievergadering.",
      submission: submissionRecord
    });
  });

  // GET /api/admin/stellingen - Admin overview of all stellingen + submissions & detailed statistics
  router.get("/api/admin/stellingen", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const stellingen = db.stellingen || [];
    const submissions = db.stellingSubmissions || [];
    const qrLocations = db.qrLocations || [];

    const now = new Date();
    const todayStr = now.toISOString().split("T")[0];

    const perStelling: Record<string, any> = {};
    const perLocationCount: Record<string, number> = {};

    submissions.forEach((sub: any) => {
      if (sub.qrLocationName) {
        perLocationCount[sub.qrLocationName] = (perLocationCount[sub.qrLocationName] || 0) + 1;
      } else if (sub.isPWA) {
        perLocationCount["PWA App (Leden)"] = (perLocationCount["PWA App (Leden)"] || 0) + 1;
      } else {
        perLocationCount["Website Portaal (Leden)"] = (perLocationCount["Website Portaal (Leden)"] || 0) + 1;
      }
    });

    stellingen.forEach((s: any) => {
      const answersForThis = submissions
        .map((sub: any) => {
          const ans = sub.answers?.find((a: any) => a.stellingId === s.id);
          if (!ans) return null;
          return {
            ...ans,
            location: sub.qrLocationName || (sub.isPWA ? "PWA Leden" : "Website Leden")
          };
        })
        .filter(Boolean);

      const totalResponses = answersForThis.length;
      let eensCount = 0;
      let oneensCount = 0;
      const scaleDistribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 };
      let scaleSum = 0;
      let scaleCount = 0;

      const locationBreakdown: Record<string, { total: number; eens: number; oneens: number; avgScale: number; scaleSum: number; scaleCount: number }> = {};

      answersForThis.forEach((ans: any) => {
        const loc = ans.location || "Onbekend";
        if (!locationBreakdown[loc]) {
          locationBreakdown[loc] = { total: 0, eens: 0, oneens: 0, avgScale: 0, scaleSum: 0, scaleCount: 0 };
        }
        locationBreakdown[loc].total++;

        if (ans.value === "eens" || ans.value === true) {
          eensCount++;
          locationBreakdown[loc].eens++;
        } else if (ans.value === "oneens" || ans.value === false) {
          oneensCount++;
          locationBreakdown[loc].oneens++;
        } else if (typeof ans.value === "number") {
          const num = Math.min(10, Math.max(1, Math.round(ans.value)));
          scaleDistribution[num] = (scaleDistribution[num] || 0) + 1;
          scaleSum += num;
          scaleCount++;
          locationBreakdown[loc].scaleSum += num;
          locationBreakdown[loc].scaleCount++;
        }
      });

      // Calculate averages for location breakdown
      Object.keys(locationBreakdown).forEach((loc) => {
        const item = locationBreakdown[loc];
        item.avgScale = item.scaleCount > 0 ? Math.round((item.scaleSum / item.scaleCount) * 10) / 10 : 0;
      });

      const isNotStartedYet = s.startDate ? s.startDate > todayStr : false;
      const isDeadlinePassed = s.deadlineDate ? s.deadlineDate < todayStr : false;
      const isMaxReached = s.maxParticipants && s.maxParticipants > 0 ? totalResponses >= s.maxParticipants : false;

      perStelling[s.id] = {
        title: s.title,
        type: s.type,
        totalResponses,
        eensCount,
        oneensCount,
        eensPercentage: totalResponses > 0 && (eensCount + oneensCount > 0) ? Math.round((eensCount / (eensCount + oneensCount)) * 100) : 0,
        oneensPercentage: totalResponses > 0 && (eensCount + oneensCount > 0) ? Math.round((oneensCount / (eensCount + oneensCount)) * 100) : 0,
        scaleDistribution,
        scaleAverage: scaleCount > 0 ? Math.round((scaleSum / scaleCount) * 10) / 10 : 0,
        isNotStartedYet,
        isDeadlinePassed,
        isMaxReached,
        isOpen: !isDeadlinePassed && !isMaxReached && !isNotStartedYet && s.active !== false,
        locationBreakdown
      };
    });

    // Remarks collected from members & QR locations
    const remarks = submissions
      .filter((sub: any) => sub.generalFeedback && sub.generalFeedback.trim().length > 0)
      .map((sub: any) => ({
        id: sub.id,
        userId: sub.userId,
        fullName: sub.fullName,
        city: sub.city,
        isAnonymous: !!sub.isAnonymous,
        qrLocationName: sub.qrLocationName,
        generalFeedback: sub.generalFeedback,
        submittedAt: sub.submittedAt,
        isPWA: sub.isPWA
      }));

    res.json({
      stellingen,
      qrLocations,
      submissions,
      stats: {
        totalSubmissions: submissions.length,
        totalParticipants: new Set(submissions.filter((s: any) => !s.isAnonymous).map((s: any) => s.userId)).size,
        totalAnonymous: submissions.filter((s: any) => s.isAnonymous).length,
        perLocationCount,
        perStelling,
        remarks
      }
    });
  });

  // POST /api/admin/stellingen - Create a new stelling
  router.post("/api/admin/stellingen", requireAuth, requireAdmin, upload.single("stellingImage"), (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingen) db.stellingen = [];

    const {
      title,
      category,
      description,
      type,
      scaleMinLabel,
      scaleMaxLabel,
      startDate,
      deadlineDate,
      maxParticipants,
      targetLocations,
      showInPwaAndApp,
      active
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: "Titel van de stelling is verplicht." });
    }

    const imageUrl = req.file ? `/uploads/stellingen/${req.file.filename}` : (req.body.imageUrl || "/assets/stemmen.jpg");

    let parsedLocations: string[] = [];
    if (Array.isArray(targetLocations)) {
      parsedLocations = targetLocations;
    } else if (typeof targetLocations === "string") {
      try {
        parsedLocations = JSON.parse(targetLocations);
      } catch {
        parsedLocations = targetLocations.split(",").map((s) => s.trim()).filter(Boolean);
      }
    }

    const newStelling = {
      id: `stelling_${Date.now()}`,
      title: title.trim(),
      category: (category || "Algemeen").trim(),
      description: (description || "").trim(),
      imageUrl,
      type: type === "scale" ? "scale" : "swipe",
      scaleMinLabel: (scaleMinLabel || "1 - Helemaal oneens").trim(),
      scaleMaxLabel: (scaleMaxLabel || "10 - Volledig mee eens").trim(),
      startDate: startDate || "",
      deadlineDate: deadlineDate || "",
      maxParticipants: maxParticipants ? parseInt(maxParticipants, 10) : undefined,
      targetLocations: parsedLocations,
      showInPwaAndApp: showInPwaAndApp === "false" || showInPwaAndApp === false ? false : true,
      active: active === "false" || active === false ? false : true,
      createdAt: new Date().toISOString(),
      createdBy: req.user.username || "Admin"
    };

    db.stellingen.unshift(newStelling);
    saveDb(db);

    res.status(201).json({ success: true, stelling: newStelling });
  });

  // PUT /api/admin/stellingen/:id - Update an existing stelling
  router.put("/api/admin/stellingen/:id", requireAuth, requireAdmin, upload.single("stellingImage"), (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingen) db.stellingen = [];

    const index = db.stellingen.findIndex((s: any) => s.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: "Stelling niet gevonden." });
    }

    const current = db.stellingen[index];
    const {
      title,
      category,
      description,
      type,
      scaleMinLabel,
      scaleMaxLabel,
      startDate,
      deadlineDate,
      maxParticipants,
      targetLocations,
      showInPwaAndApp,
      active
    } = req.body;

    const imageUrl = req.file ? `/uploads/stellingen/${req.file.filename}` : (req.body.imageUrl || current.imageUrl);

    let parsedLocations: string[] = current.targetLocations || [];
    if (targetLocations !== undefined) {
      if (Array.isArray(targetLocations)) {
        parsedLocations = targetLocations;
      } else if (typeof targetLocations === "string") {
        try {
          parsedLocations = JSON.parse(targetLocations);
        } catch {
          parsedLocations = targetLocations.split(",").map((s) => s.trim()).filter(Boolean);
        }
      }
    }

    const updated = {
      ...current,
      title: title ? title.trim() : current.title,
      category: category ? category.trim() : current.category,
      description: description !== undefined ? description.trim() : current.description,
      imageUrl,
      type: type === "scale" ? "scale" : "swipe",
      scaleMinLabel: scaleMinLabel !== undefined ? scaleMinLabel.trim() : current.scaleMinLabel,
      scaleMaxLabel: scaleMaxLabel !== undefined ? scaleMaxLabel.trim() : current.scaleMaxLabel,
      startDate: startDate !== undefined ? startDate : current.startDate,
      deadlineDate: deadlineDate !== undefined ? deadlineDate : current.deadlineDate,
      maxParticipants: maxParticipants !== undefined && maxParticipants !== "" ? parseInt(maxParticipants, 10) : undefined,
      targetLocations: parsedLocations,
      showInPwaAndApp: showInPwaAndApp !== undefined ? (showInPwaAndApp === "true" || showInPwaAndApp === true) : current.showInPwaAndApp !== false,
      active: active === "false" || active === false ? false : true,
      updatedAt: new Date().toISOString()
    };

    db.stellingen[index] = updated;
    saveDb(db);

    res.json({ success: true, stelling: updated });
  });

  // DELETE /api/admin/stellingen/:id - Delete a stelling
  router.delete("/api/admin/stellingen/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingen) db.stellingen = [];

    db.stellingen = db.stellingen.filter((s: any) => s.id !== req.params.id);
    saveDb(db);

    res.json({ success: true, message: "Stelling verwijderd." });
  });

  // DELETE /api/admin/stellingen/submissions/:id - Delete a single submission (if needed)
  router.delete("/api/admin/stellingen/submissions/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    if (!db.stellingSubmissions) db.stellingSubmissions = [];

    db.stellingSubmissions = db.stellingSubmissions.filter((s: any) => s.id !== req.params.id);
    saveDb(db);

    res.json({ success: true, message: "Inzending verwijderd." });
  });

  // Default standpunt-koppelingen voor de standaard seed-video's wanneer nog niet handmatig ingesteld of ontkoppeld
  const DEFAULT_VIDEO_STANDPUNTEN: Record<string, { hoofdstukNr: number; standpuntNr: number; standpuntTitel: string }> = {
    "1001": { hoofdstukNr: 5, standpuntNr: 3, standpuntTitel: "Meer betaalbare koopwoningen" },
    "1002": { hoofdstukNr: 6, standpuntNr: 1, standpuntTitel: "Betere bereikbaarheid en doorstroming" },
    "1003": { hoofdstukNr: 6, standpuntNr: 4, standpuntTitel: "Geen betaald parkeren Weerribben-Wieden" },
    "1004": { hoofdstukNr: 7, standpuntNr: 1, standpuntTitel: "Lagere lokale lasten voor inwoners en ondernemers" },
    "1005": { hoofdstukNr: 1, standpuntNr: 6, standpuntTitel: "Lokale autonomie herstellen" },
    "1006": { hoofdstukNr: 8, standpuntNr: 11, standpuntTitel: "Sterke lokale sportverenigingen" },
    "1007": { hoofdstukNr: 6, standpuntNr: 13, standpuntTitel: "Lokale knelpunten oplossen" },
    "1008": { hoofdstukNr: 1, standpuntNr: 12, standpuntTitel: "Verantwoordelijke financiën" },
    "1009": { hoofdstukNr: 4, standpuntNr: 7, standpuntTitel: "Ondersteuning van lokale verenigingen" },
    "1010": { hoofdstukNr: 8, standpuntNr: 5, standpuntTitel: "Regie terug in de jeugdzorg" },
  };

  // Contact Messages Routes
  // Public endpoint for submitting contact form (met rate limiter & anti-spam)
  router.post("/api/contact", contactLimiter, async (req, res) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { name, email, phone, subject, message } = req.body || {};
    if (typeof name !== "string" || typeof email !== "string" || typeof message !== "string") {
      return res.status(400).json({ error: "Ongeldig formulierformaat." });
    }

    const cleanName = name.trim();
    const cleanEmail = email.trim();
    const cleanPhone = typeof phone === "string" ? phone.trim() : "";
    const cleanSubject = typeof subject === "string" && subject.trim() ? subject.trim() : "Bericht via contactformulier";
    const cleanMessage = message.trim();

    if (cleanName.length < 2 || cleanName.length > 120) {
      return res.status(400).json({ error: "Vul een geldige naam in (2 tot 120 tekens)." });
    }
    if (!isValidEmailStrict(cleanEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }
    if (cleanPhone && !isValidPhoneStrict(cleanPhone)) {
      return res.status(400).json({ error: "Vul een geldig telefoonnummer in." });
    }
    if (cleanSubject.length > 150) {
      return res.status(400).json({ error: "Onderwerp mag maximaal 150 tekens bevatten." });
    }
    if (cleanMessage.length < 5 || cleanMessage.length > 4000) {
      return res.status(400).json({ error: "Bericht moet tussen de 5 en 4000 tekens bevatten." });
    }
    if (countUrlsInText(cleanMessage) > 2 || countUrlsInText(cleanSubject) > 1) {
      return res.status(400).json({ error: "Berichten mogen maximaal 2 weblinks bevatten ter voorkoming van spam." });
    }

    const dupGuard = checkDuplicateSubmissionFlood(
      "contact",
      `${cleanEmail.toLowerCase()}:${cleanMessage.slice(0, 120)}`,
      10 * 60 * 1000,
      2
    );
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const db = getDb();
    if (!db.contactMessages) db.contactMessages = [];

    const newMessage = {
      id: Date.now().toString(),
      name: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      subject: cleanSubject,
      message: cleanMessage,
      status: "moet nog beantwoord worden",
      createdAt: new Date().toISOString(),
      handledAt: null,
      handledBy: null,
      notes: ""
    };

    db.contactMessages.unshift(newMessage);
    saveDb(db);

    res.status(201).json({
      success: true,
      message: "Uw bericht is succesvol verzonden. We nemen zo snel mogelijk contact met u op.",
      data: newMessage
    });
  });

  // Public endpoint for reporting an error in a news article (anti-spam + 300 char limit -> lands in contactMessages)
  router.post("/api/nieuws/report-error", articleErrorLimiter, optionalAuth, async (req: any, res: any) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { articleId, articleTitle, message } = req.body || {};
    if (typeof message !== "string") {
      return res.status(400).json({ error: "Ongeldig formulierformaat." });
    }

    const cleanMessage = message.trim();
    if (cleanMessage.length < 5 || cleanMessage.length > 300) {
      return res.status(400).json({ error: "Uw foutmelding moet tussen de 5 en 300 tekens bevatten." });
    }

    if (countUrlsInText(cleanMessage) > 1) {
      return res.status(400).json({ error: "Een foutmelding mag maximaal 1 weblink bevatten ter voorkoming van spam." });
    }

    const safeArticleId = typeof articleId === "string" ? articleId.trim().slice(0, 120) : "";
    const db = getDb();
    if (!db.contactMessages) db.contactMessages = [];

    const matchedArticle = safeArticleId && Array.isArray(db.news)
      ? db.news.find((n: any) => String(n.id) === safeArticleId || String(n.slug || "") === safeArticleId)
      : null;

    const fallbackTitle = typeof articleTitle === "string" && articleTitle.trim()
      ? articleTitle.trim().slice(0, 180)
      : "Nieuwsartikel";
    const resolvedTitle = matchedArticle?.title ? String(matchedArticle.title).trim().slice(0, 180) : fallbackTitle;

    const clientIp = getClientIp(req);
    const dupGuard = checkDuplicateSubmissionFlood(
      "article_error",
      `${clientIp}:${safeArticleId || resolvedTitle}:${cleanMessage.slice(0, 80)}`,
      15 * 60 * 1000,
      2
    );
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const reporterName = req.user?.fullName || req.user?.username || "Bezoeker (artikel-foutmelding)";
    const reporterEmail = (req.user?.email && isValidEmailStrict(String(req.user.email)))
      ? String(req.user.email).trim()
      : (req.user?.username && isValidEmailStrict(String(req.user.username)) ? String(req.user.username).trim() : "");

    const newMessage = {
      id: Date.now().toString(),
      name: String(reporterName).slice(0, 120),
      email: reporterEmail,
      phone: "",
      subject: `Foutmelding artikel: ${resolvedTitle}`.slice(0, 150),
      message: `[Foutmelding bij nieuwsartikel]\nArtikel: ${resolvedTitle}${safeArticleId ? `\nLink: /nieuws/${safeArticleId}` : ""}\n\nMelding:\n${cleanMessage}`,
      source: "article_error_report",
      articleId: safeArticleId || null,
      status: "moet nog beantwoord worden",
      createdAt: new Date().toISOString(),
      handledAt: null,
      handledBy: null,
      notes: ""
    };

    db.contactMessages.unshift(newMessage);
    saveDb(db);

    return res.status(201).json({
      success: true,
      message: "Bedankt voor uw melding! Deze is doorgestuurd naar ons contactformulier."
    });
  });

  // Admin & Secretaris: Get all contact messages
  router.get("/api/admin/contact-messages", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const messages = (db.contactMessages || []).slice().sort((a: any, b: any) => {
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    res.json(messages);
  });

  // Admin & Secretaris: Update status / notes of contact message
  router.put("/api/admin/contact-messages/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const msg = (db.contactMessages || []).find((m: any) => m.id === req.params.id);
    if (!msg) return res.status(404).json({ error: "Bericht niet gevonden" });

    const { status, notes } = req.body;
    if (status !== undefined) {
      if (status === "afgehandeld") {
        msg.status = "afgehandeld";
        msg.handledAt = new Date().toISOString();
        msg.handledBy = req.user?.fullName || req.user?.username || "Secretaris";
      } else {
        msg.status = "moet nog beantwoord worden";
        msg.handledAt = null;
        msg.handledBy = null;
      }
    }

    if (notes !== undefined) {
      msg.notes = String(notes);
    }

    saveDb(db);
    res.json({ message: "Status succesvol bijgewerkt", data: msg });
  });

  // Admin & Secretaris: Delete contact message
  router.delete("/api/admin/contact-messages/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.contactMessages = (db.contactMessages || []).filter((m: any) => m.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Bericht verwijderd" });
  });

  // Public: Get published FAQs
  router.get("/api/faqs", (req: any, res: any) => {
    const db = getDb();
    const faqs = (db.faqs || [])
      .filter((f: any) => f.published !== false)
      .sort((a: any, b: any) => (a.order ?? 99) - (b.order ?? 99));
    res.json(faqs);
  });

  // Admin: Get all FAQs (including unpublished)
  router.get("/api/admin/faqs", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const faqs = (db.faqs || []).sort((a: any, b: any) => (a.order ?? 99) - (b.order ?? 99));
    res.json(faqs);
  });

  // Admin: Create new FAQ
  router.post("/api/admin/faqs", requireAuth, requireAdmin, (req: any, res: any) => {
    const { question, answer, category, order, published } = req.body;
    if (!question || !String(question).trim() || !answer || !String(answer).trim()) {
      return res.status(400).json({ error: "Vraag en antwoord zijn verplicht" });
    }

    const db = getDb();
    if (!db.faqs) db.faqs = [];

    const maxOrder = db.faqs.reduce((max: number, f: any) => Math.max(max, f.order || 0), 0);
    const newFaq = {
      id: "faq-" + Date.now(),
      question: String(question).trim(),
      answer: String(answer).trim(),
      category: category ? String(category).trim() : "Algemeen",
      order: typeof order === "number" ? order : maxOrder + 1,
      published: published !== false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    db.faqs.push(newFaq);
    saveDb(db);
    res.status(201).json({ message: "FAQ succesvol aangemaakt", data: newFaq });
  });

  // Admin: Update FAQ
  router.put("/api/admin/faqs/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const { question, answer, category, order, published } = req.body;
    const db = getDb();
    if (!db.faqs) db.faqs = [];

    const faqIndex = db.faqs.findIndex((f: any) => f.id === req.params.id);
    if (faqIndex === -1) {
      return res.status(404).json({ error: "FAQ niet gevonden" });
    }

    const faq = db.faqs[faqIndex];
    if (question !== undefined) faq.question = String(question).trim();
    if (answer !== undefined) faq.answer = String(answer).trim();
    if (category !== undefined) faq.category = String(category).trim();
    if (order !== undefined) faq.order = Number(order);
    if (published !== undefined) faq.published = Boolean(published);
    faq.updatedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "FAQ succesvol bijgewerkt", data: faq });
  });

  // Admin: Reorder FAQs
  router.put("/api/admin/faqs-reorder", requireAuth, requireAdmin, (req: any, res: any) => {
    const { ids } = req.body;
    if (!Array.isArray(ids)) {
      return res.status(400).json({ error: "Array met IDs is vereist" });
    }

    const db = getDb();
    if (!db.faqs) db.faqs = [];

    ids.forEach((id: string, index: number) => {
      const item = db.faqs.find((f: any) => f.id === id);
      if (item) {
        item.order = index + 1;
      }
    });

    saveDb(db);
    res.json({ message: "Volgorde bijgewerkt", data: db.faqs });
  });

  // Admin: Delete FAQ
  router.delete("/api/admin/faqs/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.faqs = (db.faqs || []).filter((f: any) => f.id !== req.params.id);
    saveDb(db);
    res.json({ message: "FAQ verwijderd" });
  });

  // ==========================================
  // SPEERPUNTEN BEHEER & KOPPELING STANDPUNTEN
  // ==========================================

  const sanitizeSpeerpuntLink = (rawHoofdstukNr: any, rawStandpuntNrs: any) => {
    const hNr = Number(rawHoofdstukNr);
    const chapter = hoofdstukken.find((h) => h.nr === hNr);
    if (!chapter) {
      return null;
    }
    const validSet = new Set(chapter.standpunten.map((s) => s.nr));
    const arr = Array.isArray(rawStandpuntNrs) ? rawStandpuntNrs : [];
    const cleaned = Array.from(
      new Set(
        arr
          .map((n: any) => Number(n))
          .filter((n: number) => Number.isInteger(n) && validSet.has(n))
      )
    ).sort((a, b) => a - b);
    return { hoofdstukNr: hNr, standpuntNrs: cleaned };
  };

  // Public: Get published speerpunten
  router.get("/api/speerpunten", (_req: any, res: any) => {
    const db = getDb();
    const list = (Array.isArray(db.speerpunten) && db.speerpunten.length > 0 ? db.speerpunten : DEFAULT_SPEERPUNTEN)
      .filter((s: any) => s && s.published !== false)
      .sort((a: any, b: any) => Number(a.order ?? 99) - Number(b.order ?? 99));
    res.json(list);
  });

  // Admin: Get all speerpunten
  router.get("/api/admin/speerpunten", requireAuth, requireAdmin, (_req: any, res: any) => {
    const db = getDb();
    const list = (Array.isArray(db.speerpunten) && db.speerpunten.length > 0 ? db.speerpunten : DEFAULT_SPEERPUNTEN)
      .slice()
      .sort((a: any, b: any) => Number(a.order ?? 99) - Number(b.order ?? 99));
    res.json(list);
  });

  // Admin: Upload image for a speerpunt
  router.post("/api/admin/speerpunten/upload", requireAuth, requireAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen bestand geüpload" });
    }
    syncFileAcrossUploadDirs(req.file.path);
    try {
      fs.chmodSync(req.file.path, 0o644);
    } catch (_e) {
      // ignore chmod errors
    }
    res.json({ url: `/uploads/speerpunten/${req.file.filename}` });
  });

  // Admin: Create speerpunt
  router.post("/api/admin/speerpunten", requireAuth, requireAdmin, (req: any, res: any) => {
    const { title, description, imageUrl, hoofdstukNr, standpuntNrs, order, published } = req.body || {};
    if (!title || !String(title).trim() || !description || !String(description).trim()) {
      return res.status(400).json({ error: "Titel en omschrijving zijn verplicht." });
    }
    const linkData = sanitizeSpeerpuntLink(hoofdstukNr, standpuntNrs);
    if (!linkData) {
      return res.status(400).json({ error: "Selecteer een geldig hoofdstuk (1–10)." });
    }
    if (linkData.standpuntNrs.length === 0) {
      return res.status(400).json({ error: "Koppel minimaal één standpunt aan dit speerpunt." });
    }

    const db = getDb();
    if (!Array.isArray(db.speerpunten)) db.speerpunten = [];

    const maxOrder = db.speerpunten.reduce((max: number, s: any) => Math.max(max, Number(s.order) || 0), 0);
    const cleanImg = String(imageUrl || "").trim() || "/assets/speerpunt-voorrang.webp";
    const newItem = {
      id: "sp-" + Date.now(),
      title: String(title).trim(),
      description: String(description).trim(),
      imageUrl: cleanImg,
      hoofdstukNr: linkData.hoofdstukNr,
      standpuntNrs: linkData.standpuntNrs,
      order: typeof order === "number" && Number.isFinite(order) ? order : maxOrder + 1,
      published: published !== false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    db.speerpunten.push(newItem);
    saveDb(db);
    res.status(201).json({ message: "Speerpunt succesvol aangemaakt", data: newItem });
  });

  // Admin: Update speerpunt
  router.put("/api/admin/speerpunten/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const { title, description, imageUrl, hoofdstukNr, standpuntNrs, order, published } = req.body || {};
    const db = getDb();
    if (!Array.isArray(db.speerpunten)) db.speerpunten = [];

    const idx = db.speerpunten.findIndex((s: any) => String(s.id) === String(req.params.id));
    if (idx === -1) {
      return res.status(404).json({ error: "Speerpunt niet gevonden" });
    }

    const current = db.speerpunten[idx];
    if (title !== undefined) {
      if (!String(title).trim()) return res.status(400).json({ error: "Titel mag niet leeg zijn." });
      current.title = String(title).trim();
    }
    if (description !== undefined) {
      if (!String(description).trim()) return res.status(400).json({ error: "Omschrijving mag niet leeg zijn." });
      current.description = String(description).trim();
    }
    if (imageUrl !== undefined) {
      current.imageUrl = String(imageUrl).trim() || current.imageUrl;
    }
    if (hoofdstukNr !== undefined || standpuntNrs !== undefined) {
      const targetH = hoofdstukNr !== undefined ? hoofdstukNr : current.hoofdstukNr;
      const targetS = standpuntNrs !== undefined ? standpuntNrs : current.standpuntNrs;
      const linkData = sanitizeSpeerpuntLink(targetH, targetS);
      if (!linkData) {
        return res.status(400).json({ error: "Ongeldig hoofdstuk geselecteerd." });
      }
      if (linkData.standpuntNrs.length === 0) {
        return res.status(400).json({ error: "Koppel minimaal één standpunt uit dit hoofdstuk." });
      }
      current.hoofdstukNr = linkData.hoofdstukNr;
      current.standpuntNrs = linkData.standpuntNrs;
    }
    if (order !== undefined && Number.isFinite(Number(order))) {
      current.order = Number(order);
    }
    if (published !== undefined) {
      current.published = Boolean(published);
    }
    current.updatedAt = new Date().toISOString();

    saveDb(db);
    res.json({ message: "Speerpunt succesvol bijgewerkt", data: current });
  });

  // Admin: Reorder speerpunten
  router.put("/api/admin/speerpunten-reorder", requireAuth, requireAdmin, (req: any, res: any) => {
    const { ids } = req.body || {};
    if (!Array.isArray(ids)) {
      return res.status(400).json({ error: "Array met IDs is vereist" });
    }

    const db = getDb();
    if (!Array.isArray(db.speerpunten)) db.speerpunten = [];

    ids.forEach((id: string, index: number) => {
      const item = db.speerpunten.find((s: any) => String(s.id) === String(id));
      if (item) {
        item.order = index + 1;
        item.updatedAt = new Date().toISOString();
      }
    });

    saveDb(db);
    res.json({ message: "Volgorde bijgewerkt", data: db.speerpunten });
  });

  // Admin: Delete speerpunt
  router.delete("/api/admin/speerpunten/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.speerpunten = (db.speerpunten || []).filter((s: any) => String(s.id) !== String(req.params.id));
    saveDb(db);
    res.json({ message: "Speerpunt verwijderd" });
  });


  // WIJKEN EN KERNEN API
  // ==========================================

  // Public: Get all wijken en kernen (Steenwijkerland) from In-Memory Snapshot
  router.get("/api/wijken", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=600, stale-while-revalidate=3600");
    res.json(snap.wijken || []);
  });

  // Public: Get single wijk by slug
  router.get("/api/wijken/:slug", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    const rawSlug = req.params.slug.toLowerCase();
    const slug = LEGACY_SLUG_MAP[rawSlug] || HOOGEVEEN_LEGACY_SLUG_MAP[rawSlug] || rawSlug;
    const wijk = (snap.wijken || []).find((w: any) => {
      const wSlug = String(w.slug || "").toLowerCase();
      const mappedWSlug = HOOGEVEEN_LEGACY_SLUG_MAP[wSlug] || wSlug;
      return wSlug === slug || wSlug === rawSlug || mappedWSlug === slug;
    });
    if (!wijk) {
      return res.status(404).json({ error: "Wijk of kern niet gevonden" });
    }
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=600, stale-while-revalidate=3600");
    res.json(wijk);
  });

  // Admin: Force reset / synchronize with official 42 Buurtkaart units
  router.post("/api/admin/wijken/sync-buurtkaart", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    db.wijken = syncWijkenWithBuurtkaart(db.wijken || []);
    saveDb(db);
    res.json({
      message: "Wijken en kernen succesvol gesynchroniseerd met de 42 Buurtkaart-gebieden",
      count: db.wijken.length,
      data: db.wijken,
    });
  });

  // Admin: Upload photo (banner or vertegenwoordiger foto) for a wijk/kern
  router.post("/api/admin/wijken/upload", requireAuth, requireAdmin, upload.single("file"), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ error: "Geen bestand geüpload" });
    }
    syncFileAcrossUploadDirs(req.file.path);
    try {
      fs.chmodSync(req.file.path, 0o644);
    } catch (_e) {
      // chmod negeren indien bestandssysteem permissiewijzigingen blokkeert
    }
    const url = `/uploads/wijken/${req.file.filename}`;
    res.json({ url });
  });

  // Admin: Update wijk/kern (achtergrondfoto, beschrijving, vertegenwoordiger)
  router.put("/api/admin/wijken/:slug", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const rawSlug = req.params.slug.toLowerCase();
    const slug = LEGACY_SLUG_MAP[rawSlug] || HOOGEVEEN_LEGACY_SLUG_MAP[rawSlug] || rawSlug;
    const wijkIndex = (db.wijken || []).findIndex((w: any) => {
      const wSlug = String(w.slug || "").toLowerCase();
      const mappedWSlug = HOOGEVEEN_LEGACY_SLUG_MAP[wSlug] || wSlug;
      return wSlug === slug || wSlug === rawSlug || mappedWSlug === slug;
    });

    if (wijkIndex === -1) {
      return res.status(404).json({ error: "Wijk of kern niet gevonden" });
    }

    const {
      bannerUrl,
      heroBannerUrl,
      beschrijving,
      vertegenwoordiger,
      naam,
      type,
      gemeente,
    } = req.body;

    const wijk = db.wijken[wijkIndex];

    if (bannerUrl !== undefined) {
      const cleanBanner = String(bannerUrl).trim();
      wijk.bannerUrl = cleanBanner;
      // If heroBannerUrl was empty or default aerial, keep them in sync
      if (!wijk.heroBannerUrl || wijk.heroBannerUrl === "/assets/steenwijk-aerial.webp" || wijk.heroBannerUrl === "/assets/hero-banner.webp") {
        wijk.heroBannerUrl = cleanBanner;
      }
    }
    if (heroBannerUrl !== undefined) {
      const cleanHero = String(heroBannerUrl).trim();
      wijk.heroBannerUrl = cleanHero;
      // If bannerUrl was empty or default aerial, keep them in sync
      if (!wijk.bannerUrl || wijk.bannerUrl === "/assets/steenwijk-aerial.webp" || wijk.bannerUrl === "/assets/hero-banner.webp") {
        wijk.bannerUrl = cleanHero;
      }
    }
    if (beschrijving !== undefined) wijk.beschrijving = String(beschrijving).trim();
    if (naam !== undefined && naam) wijk.naam = String(naam).trim();
    if (type !== undefined && (type === "Wijk" || type === "Kern")) wijk.type = type;
    if (gemeente !== undefined && gemeente) wijk.gemeente = String(gemeente).trim();

    if (vertegenwoordiger === null || req.body.removeVertegenwoordiger) {
      wijk.vertegenwoordiger = null;
    } else if (vertegenwoordiger && typeof vertegenwoordiger === "object") {
      const socials = vertegenwoordiger.socials || {};
      wijk.vertegenwoordiger = {
        voornaam: String(vertegenwoordiger.voornaam || "").trim(),
        achternaam: String(vertegenwoordiger.achternaam || "").trim(),
        fotoUrl: String(vertegenwoordiger.fotoUrl || "").trim(),
        beschrijving: String(vertegenwoordiger.beschrijving || "").trim(),
        email: String(vertegenwoordiger.email || "").trim(),
        rol: String(vertegenwoordiger.rol || (wijk.type === "Wijk" ? "Wijkvertegenwoordiger" : "Kernvertegenwoordiger")).trim(),
        socials: {
          facebook: String(socials.facebook || "").trim(),
          instagram: String(socials.instagram || "").trim(),
          linkedin: String(socials.linkedin || "").trim(),
          twitter: String(socials.twitter || socials.x || "").trim(),
          telegram: String(socials.telegram || "").trim(),
          tiktok: String(socials.tiktok || "").trim(),
        },
      };
    }

    wijk.updatedAt = new Date().toISOString();
    saveDb(db);
    res.json({ message: "Wijk succesvol bijgewerkt", data: wijk });
  });

  // Admin: Add custom wijk/kern
  router.post("/api/admin/wijken", requireAuth, requireAdmin, (req: any, res: any) => {
    const { naam, type, gemeente, bannerUrl, heroBannerUrl, beschrijving, vertegenwoordiger } = req.body;
    if (!naam || !type) {
      return res.status(400).json({ error: "Naam en type zijn verplicht" });
    }

    const slug = naam
      .toLowerCase()
      .replace(/[,]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

    const db = getDb();
    if (!db.wijken) db.wijken = [];

    const exists = db.wijken.some((w: any) => w.slug === slug);
    if (exists) {
      return res.status(400).json({ error: "Een wijk of kern met deze naam bestaat al" });
    }

    const newWijk = {
      slug,
      naam: String(naam).trim(),
      type: type === "Kern" ? "Kern" : "Wijk",
      gemeente: String(gemeente || (type === "Wijk" ? "Steenwijk" : "Steenwijkerland")).trim(),
      bannerUrl: String(bannerUrl || "/assets/hero-banner.jpg").trim(),
      heroBannerUrl: heroBannerUrl ? String(heroBannerUrl).trim() : "",
      beschrijving: String(beschrijving || "").trim(),
      vertegenwoordiger: vertegenwoordiger ? {
        voornaam: String(vertegenwoordiger.voornaam || "").trim(),
        achternaam: String(vertegenwoordiger.achternaam || "").trim(),
        fotoUrl: String(vertegenwoordiger.fotoUrl || "").trim(),
        beschrijving: String(vertegenwoordiger.beschrijving || "").trim(),
        email: String(vertegenwoordiger.email || "").trim(),
        rol: String(vertegenwoordiger.rol || (type === "Wijk" ? "Wijkvertegenwoordiger" : "Kernvertegenwoordiger")).trim(),
        socials: {
          facebook: String(vertegenwoordiger.socials?.facebook || "").trim(),
          instagram: String(vertegenwoordiger.socials?.instagram || "").trim(),
          linkedin: String(vertegenwoordiger.socials?.linkedin || "").trim(),
          twitter: String(vertegenwoordiger.socials?.twitter || "").trim(),
          telegram: String(vertegenwoordiger.socials?.telegram || "").trim(),
          tiktok: String(vertegenwoordiger.socials?.tiktok || "").trim(),
        },
      } : null,
      updatedAt: new Date().toISOString(),
    };

    db.wijken.push(newWijk);
    saveDb(db);
    res.status(201).json({ message: "Wijk of kern succesvol toegevoegd", data: newWijk });
  });

  // ==========================================
  // VACATURES & OPENSTAANDE FUNCTIES API
  // ==========================================

  // Public / Member: Get all open positions
  router.get("/api/vacancies", (req, res) => {
    const db = getDb();
    const positions: any[] = [];

    // 1. Wijken and Kernen without representative
    const openWijken = (db.wijken || []).filter((w: any) => !w.vertegenwoordiger || !w.vertegenwoordiger.voornaam);
    for (const w of openWijken) {
      const typeLabel = w.type === "Kern" ? "Kernvertegenwoordiger" : "Wijkvertegenwoordiger";
      positions.push({
        id: `wijk-${w.slug}`,
        type: "wijkvertegenwoordiger",
        title: `${typeLabel} ${w.naam}`,
        wijkNaam: w.naam,
        wijkSlug: w.slug,
        gemeente: w.gemeente || (w.type === "Wijk" ? "Steenwijk" : "Steenwijkerland"),
        category: w.type === "Kern" ? "Kernvertegenwoordiger" : "Wijkvertegenwoordiger",
        description: `Als vertegenwoordiger bent u de ogen en oren voor Onafhankelijk Steenwijkerland (OSL) in ${w.naam}. U spreekt met bewoners, signaleert knelpunten rond leefbaarheid, woningbouw of verkeer, en brengt lokale signalen direct in bij onze raadsfractie.`,
        isOpen: true,
        isWijk: true
      });
    }

    // 2. Custom administrative / general vacancies
    const customVacancies = (db.vacancies || []).filter((v: any) => v.isOpen !== false);
    for (const cv of customVacancies) {
      positions.push({
        id: cv.id,
        type: "custom",
        title: cv.title,
        wijkNaam: cv.wijkNaam || "Gemeente Steenwijkerland",
        wijkSlug: null,
        gemeente: "Steenwijkerland",
        category: cv.category || "Algemeen",
        description: cv.description || "Ondersteun onze partij en fractie in een actieve vrijwilligersrol.",
        isOpen: true,
        isWijk: false
      });
    }

    res.json(positions);
  });

  // Member apply for open position (requiresAuth)
  router.post("/api/vacancies/apply", requireAuth, (req: any, res: any) => {
    const { vacancyId, vacancyTitle, wijkNaam, motivation, applicantName, applicantEmail } = req.body;
    if (!motivation || typeof motivation !== "string" || motivation.trim().length < 5) {
      return res.status(400).json({ error: "Schrijf alstublieft een motiverende beschrijving van minimaal enkele zinnen." });
    }

    const db = getDb();
    if (!db.applications) db.applications = [];

    const user = req.user;
    const newApp = {
      id: "app-" + Date.now(),
      vacancyId: vacancyId || "onbekend",
      vacancyTitle: vacancyTitle || "Openstaande Functie",
      wijkNaam: wijkNaam || "Steenwijkerland",
      userId: user.id,
      applicantName: (applicantName && String(applicantName).trim()) || user.fullName || "Lid",
      applicantEmail: (applicantEmail && String(applicantEmail).trim()) || user.email || (user.username?.includes("@") ? user.username : `${user.username}@leden.onafhankelijksteenwijkerland.nl`),
      motivation: motivation.trim(),
      status: "nieuw", // nieuw | in_behandeling | gecontacteerd | afgerond
      adminNotes: "",
      createdAt: new Date().toISOString()
    };

    db.applications.unshift(newApp);
    saveDb(db);

    res.status(201).json({
      message: `Uw aanmelding voor '${newApp.vacancyTitle}' is succesvol verstuurd! We nemen spoedig contact met u op.`,
      application: newApp
    });
  });

  // Admin & Secretaris: Get all applications
  router.get("/api/admin/vacancies/applications", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    res.json(db.applications || []);
  });

  // Admin & Secretaris: Update application status or notes
  router.patch("/api/admin/vacancies/applications/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { status, adminNotes } = req.body;
    const db = getDb();
    const appItem = (db.applications || []).find((a: any) => a.id === req.params.id);
    if (!appItem) return res.status(404).json({ error: "Aanmelding niet gevonden" });

    if (status) appItem.status = status;
    if (adminNotes !== undefined) appItem.adminNotes = adminNotes;
    saveDb(db);

    res.json({ message: "Aanmelding bijgewerkt", application: appItem });
  });

  // Admin & Secretaris: Delete application
  router.delete("/api/admin/vacancies/applications/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.applications = (db.applications || []).filter((a: any) => a.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Aanmelding verwijderd" });
  });

  // Admin & Secretaris: Custom vacancies CRUD
  router.get("/api/admin/vacancies/custom", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    res.json(db.vacancies || []);
  });

  router.post("/api/admin/vacancies/custom", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, category, wijkNaam, description, isOpen } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: "Titel is verplicht" });
    const db = getDb();
    if (!db.vacancies) db.vacancies = [];
    const newVac = {
      id: "vac-" + Date.now(),
      title: title.trim(),
      category: category?.trim() || "Algemeen",
      wijkNaam: wijkNaam?.trim() || "Heel Steenwijkerland",
      description: description?.trim() || "",
      isOpen: isOpen !== undefined ? Boolean(isOpen) : true,
      createdAt: new Date().toISOString()
    };
    db.vacancies.push(newVac);
    saveDb(db);
    res.status(201).json({ message: "Vacature aangemaakt", vacancy: newVac });
  });

  router.put("/api/admin/vacancies/custom/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { title, category, wijkNaam, description, isOpen } = req.body;
    const db = getDb();
    const vac = (db.vacancies || []).find((v: any) => v.id === req.params.id);
    if (!vac) return res.status(404).json({ error: "Vacature niet gevonden" });

    if (title) vac.title = title.trim();
    if (category !== undefined) vac.category = category.trim();
    if (wijkNaam !== undefined) vac.wijkNaam = wijkNaam.trim();
    if (description !== undefined) vac.description = description.trim();
    if (isOpen !== undefined) vac.isOpen = Boolean(isOpen);
    saveDb(db);
    res.json({ message: "Vacature bijgewerkt", vacancy: vac });
  });

  router.delete("/api/admin/vacancies/custom/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.vacancies = (db.vacancies || []).filter((v: any) => v.id !== req.params.id);
    saveDb(db);
    res.json({ message: "Vacature verwijderd" });
  });


  // ==========================================
  // STEMGEDRAG ROUTES
  // ==========================================
  router.get("/api/stemgedrag", (req, res) => {
    const db = getDb();
    let items = db.stemgedrag || [];

    // Herstel eventuele items die met resultaat 'Ingetrokken ... toezegging' zijn opgeslagen
    let normalizedChanged = false;
    items.forEach((m: any) => {
      if (!m) return;
      const rawRes = String(m.resultaat || "");
      const isIngetrokkenRes = /ingetrokken.*toezegging/i.test(rawRes);
      if (m.vote === "ingetrokken-door-toezegging" || isIngetrokkenRes) {
        if (m.vote !== "ingetrokken-toezegging") {
          m.vote = "ingetrokken-toezegging";
          normalizedChanged = true;
        }
        if (m.motionType !== "eigen") {
          m.motionType = "eigen";
          normalizedChanged = true;
        }
      }
      if (/ingetrokken\s+i\.?v\.?m\.?\s+toezegging/i.test(rawRes)) {
        m.resultaat = rawRes.replace(/Ingetrokken\s+i\.?v\.?m\.?\s+toezegging/gi, "Ingetrokken door toezegging");
        normalizedChanged = true;
      }
    });
    if (normalizedChanged) {
      saveDb(db);
    }

    const { type, vote, search, category } = req.query;

    if (category && typeof category === "string" && category !== "all") {
      items = items.filter((m: any) => (m.category || "motie") === category);
    }
    if (type && typeof type === "string" && type !== "all") {
      items = items.filter((m: any) => m.motionType === type);
    }
    if (vote && typeof vote === "string") {
      items = items.filter((m: any) => m.vote === vote);
    }
    if (search && typeof search === "string" && search.trim()) {
      const q = search.toLowerCase().trim();
      items = items.filter((m: any) =>
        (m.title && m.title.toLowerCase().includes(q)) ||
        (m.description && m.description.toLowerCase().includes(q)) ||
        (m.raadsvergadering && m.raadsvergadering.toLowerCase().includes(q)) ||
        (m.category && m.category.toLowerCase().includes(q))
      );
    }

    // Sort by date descending
    items = [...items].sort((a: any, b: any) => {
      const dateA = new Date(a.date || a.createdAt || 0).getTime();
      const dateB = new Date(b.date || b.createdAt || 0).getTime();
      return dateB - dateA;
    });

    res.json(items);
  });

  router.get("/api/stemgedrag/:id", (req, res) => {
    const db = getDb();
    const item = (db.stemgedrag || []).find((m: any) => m.id === req.params.id);
    if (!item) return res.status(404).json({ error: "Item niet gevonden" });
    res.json(item);
  });

  router.post("/api/admin/stemgedrag", requireAuth, requireAdmin, upload.fields([{ name: "image", maxCount: 1 }, { name: "pdf", maxCount: 1 }]), (req: any, res: any) => {
    const db = getDb();
    const { title, category, motionType, vote, description, date, raadsvergadering, resultaat } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: "Titel of onderwerp is verplicht." });
    }

    const cleanDesc = (description || "").trim();
    if (cleanDesc.length > 600) {
      return res.status(400).json({ error: `Toelichting mag maximaal 600 tekens bevatten (huidige lengte: ${cleanDesc.length}).` });
    }

    const validCategories = ["motie", "voorstel", "amendement"];
    const validTypes = ["eigen", "mede-indiener", "regulier"];
    const validVotes = ["voor", "tegen", "ingetrokken-toezegging"];

    const normalizedInputVote =
      vote === "ingetrokken-door-toezegging" || /ingetrokken.*toezegging/i.test(String(resultaat || ""))
        ? "ingetrokken-toezegging"
        : vote;
    const effectiveVote = validVotes.includes(normalizedInputVote) ? normalizedInputVote : "voor";
    const rawCategory = validCategories.includes(category) ? category : "motie";
    const effectiveCategory = effectiveVote === "ingetrokken-toezegging" && rawCategory === "voorstel" ? "motie" : rawCategory;
    const effectiveType = effectiveVote === "ingetrokken-toezegging" ? "eigen" : (validTypes.includes(motionType) ? motionType : "regulier");
    const cleanResultaat = (resultaat || "").trim().replace(/Ingetrokken\s+i\.?v\.?m\.?\s+toezegging/gi, "Ingetrokken door toezegging");
    const effectiveResultaat =
      effectiveVote === "ingetrokken-toezegging" && (!cleanResultaat || cleanResultaat === "Aangenomen" || cleanResultaat === "Verworpen")
        ? "Ingetrokken door toezegging"
        : cleanResultaat;

    const files = req.files as { [fieldname: string]: Express.Multer.File[] };
    let imageUrl = req.body.imageUrl || "";
    if (files?.["image"]?.[0]) {
      imageUrl = `/uploads/stemgedrag/${files["image"][0].filename}`;
      mirrorUploadToDist(`uploads/stemgedrag/${files["image"][0].filename}`);
    }

    let pdfUrl = req.body.pdfUrl || "";
    let pdfFileName = req.body.pdfFileName || "";
    if (files?.["pdf"]?.[0]) {
      pdfUrl = `/uploads/stemgedrag/${files["pdf"][0].filename}`;
      pdfFileName = files["pdf"][0].originalname;
      mirrorUploadToDist(`uploads/stemgedrag/${files["pdf"][0].filename}`);
    }

    const newItem = {
      id: "stem-" + Date.now() + "-" + Math.random().toString(36).substring(2, 6),
      title: title.trim(),
      category: effectiveCategory,
      motionType: effectiveType,
      vote: effectiveVote,
      description: cleanDesc,
      date: date || new Date().toISOString().split("T")[0],
      raadsvergadering: (raadsvergadering || "").trim(),
      resultaat: effectiveResultaat,
      imageUrl,
      pdfUrl,
      pdfFileName,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    if (!db.stemgedrag) db.stemgedrag = [];
    db.stemgedrag.unshift(newItem);
    saveDb(db);

    res.status(201).json({
      message: "Stemgedrag succesvol toegevoegd",
      item: newItem
    });
  });

  router.put("/api/admin/stemgedrag/:id", requireAuth, requireAdmin, upload.fields([{ name: "image", maxCount: 1 }, { name: "pdf", maxCount: 1 }]), (req: any, res: any) => {
    const db = getDb();
    if (!db.stemgedrag) db.stemgedrag = [];

    const index = db.stemgedrag.findIndex((m: any) => m.id === req.params.id);
    if (index === -1) {
      return res.status(404).json({ error: "Item niet gevonden" });
    }

    const current = db.stemgedrag[index];
    const { title, category, motionType, vote, description, date, raadsvergadering, resultaat, removeImage, removePdf } = req.body;

    const cleanDesc = description !== undefined ? description.trim() : current.description;
    if (cleanDesc && cleanDesc.length > 600) {
      return res.status(400).json({ error: `Toelichting mag maximaal 600 tekens bevatten (huidige lengte: ${cleanDesc.length}).` });
    }

    const files = req.files as { [fieldname: string]: Express.Multer.File[] };
    let imageUrl = current.imageUrl || "";
    if (removeImage === "true" || removeImage === true) {
      imageUrl = "";
    } else if (files?.["image"]?.[0]) {
      imageUrl = `/uploads/stemgedrag/${files["image"][0].filename}`;
      mirrorUploadToDist(`uploads/stemgedrag/${files["image"][0].filename}`);
    } else if (req.body.imageUrl !== undefined) {
      imageUrl = req.body.imageUrl;
    }

    let pdfUrl = current.pdfUrl || "";
    let pdfFileName = current.pdfFileName || "";
    if (removePdf === "true" || removePdf === true) {
      pdfUrl = "";
      pdfFileName = "";
    } else if (files?.["pdf"]?.[0]) {
      pdfUrl = `/uploads/stemgedrag/${files["pdf"][0].filename}`;
      pdfFileName = files["pdf"][0].originalname;
      mirrorUploadToDist(`uploads/stemgedrag/${files["pdf"][0].filename}`);
    } else if (req.body.pdfUrl !== undefined) {
      pdfUrl = req.body.pdfUrl;
      pdfFileName = req.body.pdfFileName || "";
    }

    const validCategories = ["motie", "voorstel", "amendement"];
    const validTypes = ["eigen", "mede-indiener", "regulier"];
    const validVotes = ["voor", "tegen", "ingetrokken-toezegging"];

    const normalizedUpdateVote =
      vote === "ingetrokken-door-toezegging" ? "ingetrokken-toezegging" : vote;
    const updatedVote = validVotes.includes(normalizedUpdateVote) ? normalizedUpdateVote : current.vote;
    const rawUpdatedCategory = validCategories.includes(category) ? category : (current.category || "motie");
    const updatedCategory = updatedVote === "ingetrokken-toezegging" && rawUpdatedCategory === "voorstel" ? "motie" : rawUpdatedCategory;
    const updatedMotionType = updatedVote === "ingetrokken-toezegging" ? "eigen" : (validTypes.includes(motionType) ? motionType : current.motionType);
    const rawUpdatedResultaat = resultaat !== undefined ? resultaat.trim() : (current.resultaat || "");
    const updatedResultaat = rawUpdatedResultaat.replace(/Ingetrokken\s+i\.?v\.?m\.?\s+toezegging/gi, "Ingetrokken door toezegging");

    db.stemgedrag[index] = {
      ...current,
      title: title !== undefined ? title.trim() : current.title,
      category: updatedCategory,
      motionType: updatedMotionType,
      vote: updatedVote,
      description: cleanDesc,
      date: date !== undefined ? date : current.date,
      raadsvergadering: raadsvergadering !== undefined ? raadsvergadering.trim() : current.raadsvergadering,
      resultaat: updatedResultaat,
      imageUrl,
      pdfUrl,
      pdfFileName,
      updatedAt: new Date().toISOString()
    };

    saveDb(db);

    res.json({
      message: "Stemgedrag succesvol bijgewerkt",
      item: db.stemgedrag[index]
    });
  });

  router.delete("/api/admin/stemgedrag/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const item = (db.stemgedrag || []).find((m: any) => m.id === req.params.id);
    if (!item) {
      return res.status(404).json({ error: "Motie niet gevonden" });
    }

    db.stemgedrag = (db.stemgedrag || []).filter((m: any) => m.id !== req.params.id);
    saveDb(db);

    res.json({ message: "Motie succesvol verwijderd" });
  });

  return router;
}
