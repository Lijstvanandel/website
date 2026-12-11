import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { getClientIp, verifyAntiSpamSubmission, isValidEmailStrict } from "../antiSpamService.js";
import { invalidatePublicSiteSnapshot } from "../siteSnapshotCache.js";
import { getEffectivePartySettings } from "../partySettingsService.js";
import {
  getOwnSiteIdentity,
  getConfiguredPartners,
  verifyFederationSignature,
  getMergedEvents,
  findMergedEventById,
  toPartnerEventExportPayload,
  upsertSyncedPartnerEvent,
  removeSyncedPartnerEvent,
  pullAllPartnerEvents,
  pushEventToAllPartners,
  upsertFederatedRemoteTicket,
  getFederatedRemoteTicketsForEvent,
  findFederatedRemoteTicketByCode,
  updateFederatedRemoteTicketCancellation,
  updateFederatedRemoteTicketScan,
  lookupTicketOnPartners,
  forwardScanDecisionToPartners,
  syncTicketUpsertToPartners,
  syncTicketCancelToPartners,
  getFederationStatusSummary,
  validatePartnerUrl,
} from "../partnerFederation.js";
import {
  evaluateLocationRelease,
  generateTicketQRCodeBuffer,
  generateTicketQRCodeDataUrl,
  buildTicketEmailHtml,
} from "../ticketService.js";
import {
  createTicketAccessToken,
  evaluateTicketAuthorization,
  maskEmailForPublicTicket,
  maskPhoneForPublicTicket,
  generateCryptoTicketCode,
  buildSignedTicketQrUrl,
  verifyTicketQrSignature,
} from "../ticketSecurity.js";
import { safeOutboundFetch } from "../safeOutboundFetch.js";
import type { ServerRouteContext } from "../serverContext.js";

export function createEventsTicketsRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    jwtSecret: JWT_SECRET,
    getSafeSharp,
    getStripe,
    resolveRequestOrigin,
    sendEmailViaSMTP,
    upload,
    mirrorUploadToDist,
    requireAuth,
    requireAdmin,
    requireVolunteerOrAdmin,
    optionalAuth,
    extractCity,
    realIpKeyGenerator,
  } = ctx;

  const ticketPublicLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 45,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Te veel ticketverzoeken vanaf dit IP-adres. Probeer het later opnieuw.", code: "RATE_LIMIT_EXCEEDED" },
  });

  const ticketCancelLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    keyGenerator: realIpKeyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Te veel annuleringspogingen vanaf dit IP-adres. Wacht enkele minuten.", code: "RATE_LIMIT_EXCEEDED" },
  });

  function isEventExpired(item: any): boolean {
    if (!item || !item.date) return false;
    try {
      const rawDate = String(item.date).trim();
      const datePart = rawDate.split("T")[0];
      const parts = datePart.split("-").map(Number);
      if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
        const [year, month, day] = parts;
        let hours = 23;
        let minutes = 59;
        let seconds = 59;

        if (item.endTime) {
          const cleanTime = String(item.endTime).replace(".", ":").trim();
          const tParts = cleanTime.split(":");
          if (tParts.length >= 2 && !isNaN(Number(tParts[0])) && !isNaN(Number(tParts[1]))) {
            hours = Number(tParts[0]);
            minutes = Number(tParts[1]);
            seconds = 0;
          }
        }

        const eventDate = new Date(year, month - 1, day, hours, minutes, seconds);
        return eventDate.getTime() < Date.now();
      }

      const parsed = new Date(rawDate);
      if (!isNaN(parsed.getTime())) {
        if (!rawDate.includes(":") && !rawDate.includes("T")) {
          parsed.setHours(23, 59, 59, 999);
        }
        return parsed.getTime() < Date.now();
      }
    } catch {
      return false;
    }
    return false;
  }

  // ============================================================================
  // PARTNERPARTIJ FEDERATIE ROUTES (HMAC-SHA256 Server-to-Server)
  // ============================================================================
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

  router.get("/api/federation/events", requireFederationAuth, (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ownOrigin = own.baseUrl || resolveRequestOrigin(req);
    const sharedEvents = (db.events || [])
      .filter((e: any) => e && e.shareWithPartners && e.isPublished !== false)
      .map((e: any) => toPartnerEventExportPayload(e, ownOrigin));

    res.json({
      site: {
        id: own.siteId,
        name: own.siteName,
        baseUrl: ownOrigin,
      },
      events: sharedEvents,
    });
  });

  router.post("/api/federation/events/sync", requireFederationAuth, (req: any, res: any) => {
    const { action, event, federationUid, originSiteId, remoteEventId } = req.body || {};
    if (action === "delete") {
      const targetUid = federationUid || (originSiteId && remoteEventId ? `${originSiteId}:${remoteEventId}` : "");
      const removed = removeSyncedPartnerEvent(targetUid);
      invalidatePublicSiteSnapshot();
      return res.json({ success: true, action: "delete", removed });
    }

    if (!event || typeof event !== "object") {
      return res.status(400).json({ error: "Geen geldig evenement in sync-payload." });
    }

    const saved = upsertSyncedPartnerEvent(event);
    invalidatePublicSiteSnapshot();
    res.json({ success: true, action: "upsert", event: saved });
  });

  router.get("/api/federation/tickets/scan/:ticketCode", requireFederationAuth, (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();

    const localTicket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (localTicket) {
      const ev = findMergedEventById(db, localTicket.eventId);
      const isSharedOrPartner = Boolean(ev?.shareWithPartners || ev?.isPartnerEvent || localTicket.isSharedEvent);
      if (!isSharedOrPartner) {
        return res.status(404).json({ error: "Ticket behoort niet tot een gedeeld partner-evenement." });
      }
      return res.json({
        success: true,
        ticket: {
          id: localTicket.id,
          ticketCode: localTicket.ticketCode,
          eventId: localTicket.eventId,
          federationUid: ev?.federationUid || `${own.siteId}:${localTicket.eventId}`,
          eventTitle: ev?.title || localTicket.eventTitle || "Evenement",
          eventDate: ev?.date || localTicket.eventDate || "",
          eventTime: ev?.startTime || localTicket.eventTime || "19:30",
          eventCity: extractCity(ev?.address),
          eventAddress: ev?.address || "",
          fullName: localTicket.fullName,
          email: localTicket.email,
          phone: localTicket.phone || "",
          isMember: Boolean(localTicket.isMember),
          price: localTicket.price || 0,
          paid: localTicket.paid !== false,
          status: localTicket.status || "active",
          checkedIn: Boolean(localTicket.checkedIn),
          checkedInAt: localTicket.checkedInAt || null,
          checkInStatus: localTicket.checkInStatus || (localTicket.checkedIn ? "accepted" : "pending"),
          scannedBy: localTicket.scannedBy || null,
          rejectionReason: localTicket.rejectionReason || "",
          originSiteId: localTicket.originSiteId || own.siteId,
          originSiteName: localTicket.originSiteName || own.siteName,
        },
      });
    }

    const remoteTicket = findFederatedRemoteTicketByCode(code);
    if (remoteTicket) {
      const ev = findMergedEventById(db, remoteTicket.eventId) || findMergedEventById(db, remoteTicket.federationUid);
      return res.json({
        success: true,
        ticket: {
          ...remoteTicket,
          eventTitle: ev?.title || "Gezamenlijk evenement",
          eventDate: ev?.date || "",
          eventTime: ev?.startTime || "19:30",
          eventCity: extractCity(ev?.address),
          eventAddress: ev?.address || "",
        },
      });
    }

    return res.status(404).json({ error: "Geen ticket gevonden met deze code." });
  });

  router.post("/api/federation/tickets/:ticketCode/scan-decision", requireFederationAuth, (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const { decision = "accepted", reason = "", scannedBy = null } = req.body || {};

    let updatedPayload: any = null;
    const localTicket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (localTicket) {
      const ev = findMergedEventById(db, localTicket.eventId);
      const isSharedOrPartner = Boolean(ev?.shareWithPartners || ev?.isPartnerEvent || localTicket.isSharedEvent);
      if (!isSharedOrPartner) {
        return res.status(404).json({ error: "Ticket behoort niet tot een gedeeld partner-evenement." });
      }
      if (decision === "accepted") {
        localTicket.checkedIn = true;
        localTicket.checkInStatus = "accepted";
        localTicket.checkedInAt = new Date().toISOString();
        localTicket.scannedBy = scannedBy || { id: "partner", name: "Partner Scanner", role: "partner" };
        localTicket.rejectionReason = "";
      } else if (decision === "rejected") {
        localTicket.checkedIn = false;
        localTicket.checkInStatus = "rejected";
        localTicket.checkedInAt = new Date().toISOString();
        localTicket.scannedBy = scannedBy || { id: "partner", name: "Partner Scanner", role: "partner" };
        localTicket.rejectionReason = String(reason || "Toegang geweigerd door partner").trim();
      } else {
        localTicket.checkedIn = false;
        localTicket.checkInStatus = "pending";
        localTicket.checkedInAt = null;
        localTicket.scannedBy = null;
        localTicket.rejectionReason = "";
      }
      saveDb(db);
      updatedPayload = {
        ...localTicket,
        eventTitle: ev?.title || localTicket.eventTitle,
        eventDate: ev?.date || localTicket.eventDate,
        eventTime: ev?.startTime || localTicket.eventTime,
        eventCity: extractCity(ev?.address),
        eventAddress: ev?.address || "",
        originSiteId: localTicket.originSiteId || own.siteId,
        originSiteName: localTicket.originSiteName || own.siteName,
      };
    }

    const remoteUpdated = updateFederatedRemoteTicketScan(
      code,
      decision,
      scannedBy || { id: "partner", name: "Partner Scanner", role: "partner" },
      reason
    );

    if (!updatedPayload && remoteUpdated) {
      const ev = findMergedEventById(db, remoteUpdated.eventId) || findMergedEventById(db, remoteUpdated.federationUid);
      updatedPayload = {
        ...remoteUpdated,
        eventTitle: ev?.title || "Gezamenlijk evenement",
        eventDate: ev?.date || "",
        eventTime: ev?.startTime || "19:30",
        eventCity: extractCity(ev?.address),
        eventAddress: ev?.address || "",
      };
    }

    if (!updatedPayload) {
      return res.status(404).json({ error: "Ticket niet gevonden op deze server." });
    }

    res.json({ success: true, ticket: updatedPayload });
  });

  router.post("/api/federation/tickets/upsert", requireFederationAuth, (req: any, res: any) => {
    const { ticket } = req.body || {};
    if (!ticket || typeof ticket !== "object" || !ticket.ticketCode) {
      return res.status(400).json({ error: "Ongeldig ticket-object." });
    }
    const db = getDb();
    const matchedEv =
      findMergedEventById(db, ticket.federationUid) ||
      findMergedEventById(db, ticket.remoteEventId) ||
      findMergedEventById(db, ticket.eventId);

    upsertFederatedRemoteTicket({
      ...ticket,
      eventId: matchedEv ? matchedEv.id : ticket.eventId,
      syncedAt: new Date().toISOString(),
    });
    res.json({ success: true });
  });

  router.post("/api/federation/tickets/cancel", requireFederationAuth, (req: any, res: any) => {
    const { ticketCode, reason } = req.body || {};
    if (!ticketCode) return res.status(400).json({ error: "Ticketcode ontbreekt." });

    const code = String(ticketCode).trim().toLowerCase();
    const db = getDb();
    const localTicket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );
    if (localTicket && localTicket.status !== "cancelled") {
      const ev = findMergedEventById(db, localTicket.eventId);
      const isSharedOrPartner = Boolean(ev?.shareWithPartners || ev?.isPartnerEvent || localTicket.isSharedEvent);
      if (!isSharedOrPartner) {
        return res.status(404).json({ error: "Ticket behoort niet tot een gedeeld partner-evenement." });
      }
      localTicket.status = "cancelled";
      localTicket.cancelledAt = new Date().toISOString();
      localTicket.cancelReason = reason || "Geannuleerd via partnerwebsite";
      saveDb(db);
    }
    updateFederatedRemoteTicketCancellation(code, reason);
    res.json({ success: true });
  });

  router.get("/api/admin/federation/status", requireAuth, requireAdmin, (_req: any, res: any) => {
    res.json(getFederationStatusSummary());
  });

  router.post("/api/admin/events/sync-partners", requireAuth, requireAdmin, async (_req: any, res: any) => {
    try {
      const result = await pullAllPartnerEvents();
      invalidatePublicSiteSnapshot();
      res.json({
        success: true,
        ...result,
        status: getFederationStatusSummary(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Synchronisatie mislukt" });
    }
  });

  // Events/Agenda Routes
  router.get("/api/events", optionalAuth, (req: any, res: any) => {
    const db = getDb();
    const isMember = Boolean(req.user);
    const currentUserId: string | null = req.user ? String(req.user.id) : null;
    const isAdmin = req.user?.role === "admin";

    let events = getMergedEvents(db).filter((e: any) => e && e.isPublished);
    if (!isMember) {
      events = events.filter((e: any) => e.isPublic);
    }

    const includeExpired = req.query.includeExpired === "true" || req.query.all === "true";
    if (!includeExpired) {
      events = events.filter((e: any) => !isEventExpired(e));
    }

    events.sort((a: any, b: any) => {
      const dateA = new Date(a.date).getTime();
      const dateB = new Date(b.date).getTime();
      return dateA - dateB;
    });

    // Sanitize event payload: strip PII (cancellations, attendees IDs, admin usernames) & hide exact address unless attending/admin
    const sanitizedEvents = events.map((e: any) => {
      const hasTicket = Boolean(
        currentUserId &&
          (db.eventTickets || []).some(
            (t: any) => t.eventId === e.id && t.userId === currentUserId && t.status === "active"
          )
      );
      const isAttending = Boolean((currentUserId && e.attendees?.includes(currentUserId)) || hasTicket);
      const canSeeFullAddress = Boolean(isAttending || isAdmin);
      const city = extractCity(e.address);
      const {
        cancellations: _canc,
        attendees: _att,
        tickets: _tkt,
        guestRegistrations: _gr,
        createdBy: _cb,
        createdByUsername: _cbu,
        updatedBy: _ub,
        updatedByUsername: _ubu,
        ...safeEvent
      } = e;

      const remoteCount = getFederatedRemoteTicketsForEvent(e).length;
      const baseCount = Array.isArray(e.attendees) ? e.attendees.length : Number(e.attendeesCount) || 0;

      return {
        ...safeEvent,
        city,
        address: canSeeFullAddress ? e.address : city,
        fullAddress: canSeeFullAddress ? e.address : undefined,
        attendeesCount: e.isPartnerEvent ? baseCount : baseCount + remoteCount,
        isAttending,
      };
    });

    res.json(sanitizedEvents);
  });

  const eventOgImageCache = new Map<string, { buffer: Buffer; cacheKey: string; timestamp: number }>();

  router.get(["/api/events/:id/og-image.jpg", "/api/events/:id/og-image"], async (req: any, res: any) => {
    try {
      const db = getDb();
      const targetId = String(req.params.id || "").toLowerCase();
      const ev = getMergedEvents(db).find(
        (e: any) => String(e.id).toLowerCase() === targetId || (e.slug && String(e.slug).toLowerCase() === targetId)
      );

      const rawTarget = (
        ev?.thumbnailUrl ||
        ev?.backgroundUrl ||
        ev?.headerUrl ||
        ev?.image ||
        ev?.imageUrl ||
        ev?.bannerUrl ||
        ev?.fotoUrl ||
        "/assets/markt-steenwijk.jpg"
      ).trim();

      const cacheKey = `${ev?.id || targetId}::${rawTarget}`;
      const cached = eventOgImageCache.get(String(ev?.id || targetId));
      if (cached && cached.cacheKey === cacheKey && Date.now() - cached.timestamp < 3600 * 1000 * 24) {
        res.setHeader("Content-Type", "image/jpeg");
        res.setHeader("Content-Length", cached.buffer.length);
        res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400");
        res.setHeader("Access-Control-Allow-Origin", "*");
        return res.send(cached.buffer);
      }

      let inputBuffer: Buffer | null = null;

      if (rawTarget.startsWith("http://") || rawTarget.startsWith("https://")) {
        const urlCheck = validatePartnerUrl(rawTarget);
        if (urlCheck.valid) {
          try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 4000);
            const response = await fetch(rawTarget, {
              signal: controller.signal,
              headers: { "User-Agent": "OnafhankelijkSteenwijkerland-OGBot/1.0" },
            });
            clearTimeout(timeout);
            if (response.ok) {
              const arr = await response.arrayBuffer();
              inputBuffer = Buffer.from(arr);
            }
          } catch (fetchErr) {
            console.warn("[EVENT OG IMAGE] Kon externe afbeelding niet downloaden:", rawTarget, fetchErr);
          }
        }
      }

      if (!inputBuffer && rawTarget) {
        const cleanPath = rawTarget.split("?")[0].replace(/^\/+/, "").replace(/\.\./g, "");
        const baseName = path.basename(cleanPath);
        const subdirs = ["events", "news", "wijken", "fractieleden", "videos", "documents"];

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
      } else if (sharpLib) {
        finalBuffer = await sharpLib({
          create: {
            width: 1200,
            height: 630,
            channels: 3,
            background: { r: 15, g: 23, b: 42 },
          },
        })
          .jpeg({ quality: 82 })
          .toBuffer();
      } else {
        finalBuffer = Buffer.from("");
      }

      if (eventOgImageCache.size > 200) {
        const firstKey = eventOgImageCache.keys().next().value;
        if (firstKey) eventOgImageCache.delete(firstKey);
      }
      eventOgImageCache.set(String(ev?.id || targetId), {
        buffer: finalBuffer,
        cacheKey,
        timestamp: Date.now(),
      });

      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Content-Length", finalBuffer.length);
      res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400");
      res.setHeader("Access-Control-Allow-Origin", "*");
      return res.send(finalBuffer);
    } catch (err) {
      console.error("[EVENT OG IMAGE FOUT]:", err);
      res.status(500).send("Fout bij genereren van evenement preview afbeelding");
    }
  });

  router.get("/api/events/:id", optionalAuth, (req: any, res: any) => {
    const db = getDb();
    const isMember = Boolean(req.user);
    const currentUserId: string | null = req.user ? String(req.user.id) : null;
    const isAdmin = req.user?.role === "admin";

    const ev = findMergedEventById(db, req.params.id);
    if (!ev) {
      return res.status(404).json({ error: "Evenement niet gevonden" });
    }

    if (!ev.isPublished && !isMember) {
      return res.status(404).json({ error: "Evenement niet gevonden" });
    }

    const userTicket = currentUserId
      ? db.eventTickets?.find((t: any) => t.eventId === ev.id && t.userId === currentUserId && t.status === "active")
      : null;
    const isAttending = Boolean((currentUserId && ev.attendees?.includes(currentUserId)) || userTicket);

    const regDate = userTicket?.registeredAt || ev.createdAt || new Date().toISOString();
    const locationEval = evaluateLocationRelease(
      regDate,
      ev.date,
      ev.startTime,
      ev.locationHiddenUntil12h !== false
    );

    const canSeeFullAddress = Boolean(isAdmin || (isAttending && locationEval.isReleased));
    const city = extractCity(ev.address);

    const {
      cancellations: _canc,
      attendees: _att,
      tickets: _tkt,
      guestRegistrations: _gr,
      createdBy: _cb,
      createdByUsername: _cbu,
      updatedBy: _ub,
      updatedByUsername: _ubu,
      ...safeEvent
    } = ev;
    const remoteCount = getFederatedRemoteTicketsForEvent(ev).length;
    const baseCount = Array.isArray(ev.attendees) ? ev.attendees.length : Number(ev.attendeesCount) || 0;
    const attendeesCount = ev.isPartnerEvent ? baseCount : baseCount + remoteCount;

    if (!ev.isPublic && !isMember) {
      return res.json({
        ...safeEvent,
        city,
        address: "Locatie zichtbaar voor leden na inloggen",
        fullAddress: undefined,
        attendeesCount,
        isPrivateForUser: true,
        isAttending: false,
        locationStatus: { isReleased: false, message: "Besloten evenement" },
      });
    }

    res.json({
      ...safeEvent,
      city,
      address: canSeeFullAddress ? ev.address : city,
      fullAddress: canSeeFullAddress ? ev.address : undefined,
      attendeesCount,
      isAttending,
      ticketCode: userTicket?.ticketCode,
      locationStatus: locationEval,
    });
  });

  router.get("/api/admin/events", requireAuth, requireAdmin, (_req: any, res: any) => {
    const db = getDb();
    const merged = getMergedEvents(db).map((ev: any) => {
      const remoteCount = ev.isPartnerEvent ? 0 : getFederatedRemoteTicketsForEvent(ev).length;
      const localCount = Array.isArray(ev.attendees) ? ev.attendees.length : Number(ev.attendeesCount) || 0;
      return {
        ...ev,
        attendeesCount: ev.isPartnerEvent ? localCount : localCount + remoteCount,
      };
    });
    res.json(merged);
  });

  const uploadEventMedia = upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'backgroundImage', maxCount: 1 },
    { name: 'background', maxCount: 1 },
    { name: 'header', maxCount: 1 },
  ]);

  router.post("/api/admin/events", requireAuth, requireAdmin, (req: any, res: any, next: any) => {
    uploadEventMedia(req, res, (err: any) => {
      if (err) {
        return res.status(400).json({ error: `Fout bij uploaden van evenement-afbeelding: ${err.message}` });
      }
      next();
    });
  }, (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const {
      title,
      date,
      address,
      startTime,
      endTime,
      shortDescription,
      description,
      isPublic,
      isPublished,
      lat,
      lng,
      nonMemberPrice,
      ticketNotes,
      locationHiddenUntil12h,
      shareWithPartners,
    } = req.body;
    const files = (req.files as { [fieldname: string]: Express.Multer.File[] }) || {};
    const thumbFile = files?.['thumbnail']?.[0] || req.file;
    const bgFile = files?.['backgroundImage']?.[0] || files?.['background']?.[0] || files?.['header']?.[0];
    if (thumbFile) mirrorUploadToDist(path.join("uploads", "events", thumbFile.filename));
    if (bgFile) mirrorUploadToDist(path.join("uploads", "events", bgFile.filename));

    const thumbnailUrl = thumbFile ? `/uploads/events/${thumbFile.filename}` : '';
    const backgroundUrl = bgFile ? `/uploads/events/${bgFile.filename}` : '';

    const parsedPrice = nonMemberPrice !== undefined && nonMemberPrice !== "" ? Math.max(0, parseFloat(nonMemberPrice) || 0) : 0;
    const eventId = Date.now().toString();
    const shouldShareWithPartners = shareWithPartners === "true" || shareWithPartners === true;

    const newEvent: any = {
      id: eventId,
      federationUid: `${own.siteId}:${eventId}`,
      title: title || "",
      date: date || "",
      address: address || "",
      startTime: startTime || "",
      endTime: endTime || "",
      shortDescription: shortDescription || (description ? description.replace(/<[^>]*>/g, '').substring(0, 160) : ""),
      description: description || "",
      isPublic: isPublic === 'true' || isPublic === true,
      isPublished: isPublished === 'true' || isPublished === true,
      isCancelled: false,
      shareWithPartners: shouldShareWithPartners,
      nonMemberPrice: parsedPrice,
      ticketNotes: ticketNotes || "",
      locationHiddenUntil12h: locationHiddenUntil12h === undefined ? true : (locationHiddenUntil12h === 'true' || locationHiddenUntil12h === true),
      lat: lat ? parseFloat(lat) : undefined,
      lng: lng ? parseFloat(lng) : undefined,
      thumbnailUrl,
      backgroundUrl,
      attendees: [],
      createdAt: new Date().toISOString()
    };
    db.events.push(newEvent);
    saveDb(db);
    invalidatePublicSiteSnapshot();

    if (newEvent.shareWithPartners && newEvent.isPublished) {
      pushEventToAllPartners(newEvent, "upsert", resolveRequestOrigin(req)).catch((err) =>
        console.warn("[FEDERATION] Push nieuw evenement mislukt:", err)
      );
    }

    res.status(201).json(newEvent);
  });

  const geocodeLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: realIpKeyGenerator,
    message: { error: "Te veel adreszoekopdrachten. Probeer het later opnieuw." },
  });

  // Geocoding Proxy Route with dynamic Municipality Context (rate-limited + SSRF-safe)
  router.get("/api/geocode", geocodeLimiter, async (req, res) => {
    const query = ((req.query.q as string) || "").trim();
    if (!query || query.length > 200) return res.status(400).json({ error: "Geen geldig adres opgegeven" });

    const party = getEffectivePartySettings();
    const municipality = party.municipalityName || "Steenwijkerland";
    const fallbackLat = Number.isFinite(party.mapCenterLat) ? party.mapCenterLat : 52.7885;
    const fallbackLng = Number.isFinite(party.mapCenterLng) ? party.mapCenterLng : 6.1172;

    try {
      let searchQuery = query;
      const lower = searchQuery.toLowerCase();
      const muniLower = municipality.toLowerCase();
      if (
        !lower.includes(muniLower) &&
        !lower.includes("nederland")
      ) {
        searchQuery += `, ${municipality}, Nederland`;
      }

      const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(
        searchQuery
      )}&limit=1&addressdetails=1`;

      const safeUaParty = party.partyName.replace(/[^A-Za-z0-9_-]/g, "") || "LokalePartij";
      const geoRes = await safeOutboundFetch(nominatimUrl, {
        allowedHosts: ["nominatim.openstreetmap.org"],
        timeoutMs: 5000,
        maxRedirects: 0,
        headers: {
          "User-Agent": `${safeUaParty}-Portal/1.0 (${party.contactEmail})`,
          "Accept-Language": "nl",
        },
      });

      if (geoRes.ok) {
        const data: any = await geoRes.json();
        if (Array.isArray(data) && data.length > 0) {
          return res.json({
            lat: parseFloat(data[0].lat),
            lng: parseFloat(data[0].lon),
            displayName: data[0].display_name,
          });
        }
      }

      // Fallback: Known locations for both Steenwijkerland and Hoogeveen
      const knownLocations: Record<string, [number, number]> = {
        // Gemeente Hoogeveen
        hoogeveen: [52.725, 6.476],
        "de tamboer": [52.7239, 6.4776],
        raadhuisplein: [52.7248, 6.4771],
        hollandscheveld: [52.7072, 6.5335],
        elim: [52.6819, 6.5789],
        noordscheschut: [52.7219, 6.5297],
        nieuwlande: [52.7003, 6.6094],
        nieuweroord: [52.7425, 6.5664],
        tiendeveen: [52.7689, 6.5442],
        stuifzand: [52.7656, 6.4778],
        pesse: [52.7731, 6.4533],
        fluitenberg: [52.7436, 6.4369],
        "nieuw moscou": [52.6719, 6.5469],
        krakeel: [52.7347, 6.4947],
        wolfsbos: [52.7169, 6.4867],
        "de weide": [52.7117, 6.4714],
        erflanden: [52.7128, 6.4539],
        schoonvelde: [52.7131, 6.4792],
        schutlanden: [52.7153, 6.4936],
        venesluis: [52.7206, 6.4722],
        bentinckspark: [52.7364, 6.4744],
        // Gemeente Steenwijkerland
        steenwijk: [52.7885, 6.1172],
        markt: [52.7901, 6.1186],
        "de meenthe": [52.7887, 6.113],
        meenthe: [52.7887, 6.113],
        oostermeenthe: [52.7932, 6.136],
        woldmeenthe: [52.7925, 6.104],
        tuk: [52.8022, 6.0965],
        oldemarkt: [52.8206, 5.9739],
        vollenhove: [52.6797, 5.9525],
        giethoorn: [52.7408, 6.0792],
        blokzijl: [52.7267, 5.9611],
        kuinre: [52.788, 5.841],
        "sint jansklooster": [52.6775, 6.0028],
        wanneperveen: [52.7058, 6.1264],
        willemsoord: [52.8258, 6.0667],
        "de blesse": [52.839, 6.046],
        scheerwolde: [52.7975, 5.9928],
        "belt-schutsloot": [52.6739, 6.0642],
        eesveen: [52.8122, 6.1369],
        onna: [52.7761, 6.1492],
        zuidveen: [52.7753, 6.1175],
        steenwijkerwold: [52.8078, 6.0658],
      };

      for (const [key, coords] of Object.entries(knownLocations)) {
        if (lower.includes(key)) {
          return res.json({
            lat: coords[0],
            lng: coords[1],
            displayName: `${query} (in de buurt van ${key}, ${municipality})`,
          });
        }
      }

      // Default to configured municipality center
      return res.json({
        lat: fallbackLat,
        lng: fallbackLng,
        displayName: query,
        fallback: true,
      });
    } catch (err) {
      return res.json({
        lat: fallbackLat,
        lng: fallbackLng,
        displayName: query,
        fallback: true,
      });
    }
  });

  router.put("/api/admin/events/:id", requireAuth, requireAdmin, (req: any, res: any, next: any) => {
    uploadEventMedia(req, res, (err: any) => {
      if (err) {
        return res.status(400).json({ error: `Fout bij uploaden van evenement-afbeelding: ${err.message}` });
      }
      next();
    });
  }, (req: any, res: any) => {
    if (String(req.params.id || "").startsWith("partner_")) {
      return res.status(403).json({
        error: "Dit is een partner-evenement en kan alleen bij de organiserende partij worden bewerkt.",
      });
    }
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ev = db.events.find((e: any) => e.id === req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });

    const wasSharedAndPublished = Boolean(ev.shareWithPartners && ev.isPublished);

    const {
      title,
      date,
      address,
      startTime,
      endTime,
      shortDescription,
      description,
      isPublic,
      isPublished,
      isCancelled,
      lat,
      lng,
      nonMemberPrice,
      ticketNotes,
      locationHiddenUntil12h,
      shareWithPartners,
      removeThumbnail,
      removeBackgroundImage
    } = req.body;

    if (title !== undefined) ev.title = title;
    if (date !== undefined) ev.date = date;
    if (address !== undefined) ev.address = address;
    if (startTime !== undefined) ev.startTime = startTime;
    if (endTime !== undefined) ev.endTime = endTime;
    if (shortDescription !== undefined) ev.shortDescription = shortDescription;
    if (description !== undefined) ev.description = description;
    if (isPublic !== undefined) ev.isPublic = isPublic === 'true' || isPublic === true;
    if (isPublished !== undefined) ev.isPublished = isPublished === 'true' || isPublished === true;
    if (isCancelled !== undefined) ev.isCancelled = isCancelled === 'true' || isCancelled === true;
    if (shareWithPartners !== undefined) ev.shareWithPartners = shareWithPartners === 'true' || shareWithPartners === true;
    if (!ev.federationUid) ev.federationUid = `${own.siteId}:${ev.id}`;
    if (nonMemberPrice !== undefined && nonMemberPrice !== "") ev.nonMemberPrice = Math.max(0, parseFloat(nonMemberPrice) || 0);
    if (ticketNotes !== undefined) ev.ticketNotes = ticketNotes;
    if (locationHiddenUntil12h !== undefined) ev.locationHiddenUntil12h = locationHiddenUntil12h === 'true' || locationHiddenUntil12h === true;
    if (lat !== undefined && lat !== "") ev.lat = parseFloat(lat);
    if (lng !== undefined && lng !== "") ev.lng = parseFloat(lng);

    const files = (req.files as { [fieldname: string]: Express.Multer.File[] }) || {};
    const thumbFile = files?.['thumbnail']?.[0] || req.file;
    const bgFile = files?.['backgroundImage']?.[0] || files?.['background']?.[0] || files?.['header']?.[0];

    if (thumbFile) {
      mirrorUploadToDist(path.join("uploads", "events", thumbFile.filename));
      ev.thumbnailUrl = `/uploads/events/${thumbFile.filename}`;
    } else if (removeThumbnail === 'true' || removeThumbnail === true) {
      ev.thumbnailUrl = '';
    }

    if (bgFile) {
      mirrorUploadToDist(path.join("uploads", "events", bgFile.filename));
      ev.backgroundUrl = `/uploads/events/${bgFile.filename}`;
    } else if (removeBackgroundImage === 'true' || removeBackgroundImage === true) {
      ev.backgroundUrl = '';
    }

    ev.updatedAt = new Date().toISOString();
    eventOgImageCache.delete(String(ev.id));
    saveDb(db);
    invalidatePublicSiteSnapshot();

    const origin = resolveRequestOrigin(req);
    if (ev.shareWithPartners && ev.isPublished) {
      pushEventToAllPartners(ev, "upsert", origin).catch((err) =>
        console.warn("[FEDERATION] Push bijgewerkt evenement mislukt:", err)
      );
    } else if (wasSharedAndPublished) {
      pushEventToAllPartners(ev, "delete", origin).catch((err) =>
        console.warn("[FEDERATION] Verwijderen gedeeld evenement bij partners mislukt:", err)
      );
    }

    res.json(ev);
  });

  router.delete("/api/admin/events/:id", requireAuth, requireAdmin, (req: any, res: any) => {
    if (String(req.params.id || "").startsWith("partner_")) {
      return res.status(403).json({
        error: "Dit is een partner-evenement en kan alleen bij de organiserende partij worden verwijderd.",
      });
    }
    const db = getDb();
    const targetEv = db.events.find((e: any) => e.id === req.params.id);
    eventOgImageCache.delete(String(req.params.id));
    db.events = db.events.filter((e: any) => e.id !== req.params.id);
    saveDb(db);
    invalidatePublicSiteSnapshot();

    if (targetEv?.shareWithPartners) {
      pushEventToAllPartners(targetEv, "delete", resolveRequestOrigin(req)).catch((err) =>
        console.warn("[FEDERATION] Verwijderen evenement bij partners mislukt:", err)
      );
    }

    res.json({ message: "Evenement verwijderd" });
  });

  function calculateCancellationMetrics(
    registeredAtStr: string,
    cancelledAtStr: string,
    eventDateStr: string,
    eventStartTimeStr?: string
  ) {
    const regTime = new Date(registeredAtStr).getTime();
    const cancelTime = new Date(cancelledAtStr).getTime();
    const timeStr = eventStartTimeStr && eventStartTimeStr.trim() ? eventStartTimeStr.trim() : "19:00";
    const [h, m] = timeStr.split(":").map((n) => parseInt(n, 10) || 0);
    const evStart = new Date(eventDateStr);
    evStart.setHours(h, m, 0, 0);

    const hoursBeforeEvent = Math.max(0, Math.round(((evStart.getTime() - cancelTime) / (1000 * 60 * 60)) * 10) / 10);
    const hoursAfterRegistration = Math.max(0, Math.round(((cancelTime - regTime) / (1000 * 60 * 60)) * 10) / 10);

    return { hoursBeforeEvent, hoursAfterRegistration };
  }

  // Admin: Get all attendees (members, guests & federated partner registrations) for an event
  router.get("/api/admin/events/:id/attendees", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });

    const activeTickets = (db.eventTickets || []).filter(
      (t: any) => t.eventId === ev.id && t.status !== "cancelled"
    );

    const ticketUserIds = new Set(activeTickets.map((t: any) => t.userId).filter(Boolean));
    const legacyMemberAttendees = (ev.attendees || [])
      .filter((uid: string) => !ticketUserIds.has(uid))
      .map((uid: string) => {
        const u = db.users.find((user: any) => user.id === uid);
        if (!u) return null;
        return {
          id: `legacy_${u.id}`,
          ticketCode: "LID-" + u.id.slice(-4),
          eventId: ev.id,
          userId: u.id,
          fullName: u.fullName || u.username,
          email: u.username,
          phone: u.phone || "",
          isMember: true,
          registeredAt: ev.createdAt || new Date().toISOString(),
          price: 0,
          paid: true,
          status: "active",
          checkedIn: false,
        };
      })
      .filter(Boolean);

    const seenTicketCodes = new Set(
      activeTickets.map((t: any) => String(t.ticketCode || "").toLowerCase()).filter(Boolean)
    );
    const remoteTickets = getFederatedRemoteTicketsForEvent(ev)
      .filter((rt) => !seenTicketCodes.has(String(rt.ticketCode || "").toLowerCase()))
      .map((rt) => ({
        ...rt,
        isPartnerTicket: true,
      }));

    const allAttendees = [...activeTickets, ...legacyMemberAttendees, ...remoteTickets];
    res.json(allAttendees);
  });

  // Admin: Get cancellations for a specific event
  router.get("/api/admin/events/:id/cancellations", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const cancellations = (db.eventCancellations || []).filter(
      (c: any) => c.eventId === req.params.id
    );
    res.json(cancellations);
  });

  // Admin: Comprehensive Cancellation & Attendee Analytics
  router.get("/api/admin/events/cancellations/analytics", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const cancellations = db.eventCancellations || [];
    const tickets = db.eventTickets || [];

    const totalCancellations = cancellations.length;
    const activeTickets = tickets.filter((t: any) => t.status === "active").length;

    const sumHoursBefore = cancellations.reduce((acc: number, c: any) => acc + (c.hoursBeforeEvent || 0), 0);
    const avgHoursBeforeEvent = totalCancellations > 0 ? Math.round((sumHoursBefore / totalCancellations) * 10) / 10 : 0;

    const sumHoursAfterReg = cancellations.reduce((acc: number, c: any) => acc + (c.hoursAfterRegistration || 0), 0);
    const avgHoursAfterRegistration = totalCancellations > 0 ? Math.round((sumHoursAfterReg / totalCancellations) * 10) / 10 : 0;

    const reasonsMap: Record<string, number> = {};
    for (const c of cancellations) {
      const reason = (c.reason || "Niet opgegeven").trim();
      reasonsMap[reason] = (reasonsMap[reason] || 0) + 1;
    }

    const totalInteractions = activeTickets + totalCancellations;
    const cancellationRate = totalInteractions > 0 ? Math.round((totalCancellations / totalInteractions) * 1000) / 10 : 0;

    res.json({
      summary: {
        totalRegistrations: totalInteractions,
        activeAttendees: activeTickets,
        totalCancellations,
        cancellationRate,
        avgHoursBeforeEvent,
        avgHoursAfterRegistration,
      },
      reasonsBreakdown: reasonsMap,
      allCancellations: cancellations.sort(
        (a: any, b: any) => new Date(b.cancelledAt).getTime() - new Date(a.cancelledAt).getTime()
      ),
    });
  });

  // Volunteer & Admin: Lookup scanned ticket (Local + Cross-Site Partner Federation)
  router.get("/api/tickets/scan/:ticketCode", requireAuth, requireVolunteerOrAdmin, async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const localTicket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (localTicket) {
      const ev = findMergedEventById(db, localTicket.eventId);
      const isFederated = Boolean(ev?.shareWithPartners || ev?.isPartnerEvent || localTicket.isSharedEvent);

      // If shared event, query partner for potentially fresher scan status without blocking if offline
      let partnerFreshTicket: any = null;
      if (isFederated) {
        const partnerLookup = await lookupTicketOnPartners(code).catch(() => null);
        if (partnerLookup?.ticket) {
          partnerFreshTicket = partnerLookup.ticket;
          if (
            partnerFreshTicket.checkedInAt &&
            (!localTicket.checkedInAt || new Date(partnerFreshTicket.checkedInAt).getTime() > new Date(localTicket.checkedInAt).getTime())
          ) {
            localTicket.checkedIn = Boolean(partnerFreshTicket.checkedIn);
            localTicket.checkInStatus = partnerFreshTicket.checkInStatus || "pending";
            localTicket.checkedInAt = partnerFreshTicket.checkedInAt;
            localTicket.scannedBy = partnerFreshTicket.scannedBy || null;
            localTicket.rejectionReason = partnerFreshTicket.rejectionReason || "";
            saveDb(db);
          }
        }
      }

      const providedQrToken = req.query?.token || req.query?.sig || "";
      const signatureVerified = Boolean(
        providedQrToken && verifyTicketQrSignature(localTicket, String(providedQrToken), JWT_SECRET)
      );

      return res.json({
        success: true,
        signatureVerified,
        ticket: {
          id: localTicket.id,
          ticketCode: localTicket.ticketCode,
          eventId: localTicket.eventId,
          eventTitle: ev?.title || localTicket.eventTitle || "Evenement",
          eventDate: ev?.date || localTicket.eventDate || "",
          eventTime: ev?.startTime || localTicket.eventTime || "19:30",
          eventCity: ev?.city || extractCity(ev?.address) || "Steenwijkerland",
          eventAddress: ev?.fullAddress || ev?.address || "",
          fullName: localTicket.fullName,
          email: localTicket.email,
          phone: localTicket.phone || "",
          isMember: Boolean(localTicket.isMember),
          price: localTicket.price || 0,
          paid: localTicket.paid !== false,
          status: localTicket.status || "active",
          checkedIn: Boolean(localTicket.checkedIn),
          checkedInAt: localTicket.checkedInAt || null,
          checkInStatus: localTicket.checkInStatus || (localTicket.checkedIn ? "accepted" : "pending"),
          scannedBy: localTicket.scannedBy || null,
          rejectionReason: localTicket.rejectionReason || "",
          isPartnerTicket: Boolean(ev?.isPartnerEvent),
          originSiteId: localTicket.originSiteId || own.siteId,
          originSiteName: localTicket.originSiteName || own.siteName,
          signatureVerified,
        },
      });
    }

    // Not in local DB: ask configured partners directly and check remote cache
    const partnerLookup = await lookupTicketOnPartners(code);
    if (partnerLookup?.ticket) {
      const pt = partnerLookup.ticket;
      return res.json({
        success: true,
        ticket: {
          ...pt,
          isPartnerTicket: true,
          originSiteId: pt.originSiteId || partnerLookup.partner.siteId,
          originSiteName: pt.originSiteName || partnerLookup.partner.siteName,
        },
      });
    }

    const cachedRemote = findFederatedRemoteTicketByCode(code);
    if (cachedRemote) {
      const ev = findMergedEventById(db, cachedRemote.eventId) || findMergedEventById(db, cachedRemote.federationUid);
      return res.json({
        success: true,
        ticket: {
          ...cachedRemote,
          eventTitle: ev?.title || "Gezamenlijk evenement",
          eventDate: ev?.date || "",
          eventTime: ev?.startTime || "19:30",
          eventCity: extractCity(ev?.address),
          eventAddress: ev?.address || "",
          isPartnerTicket: true,
        },
      });
    }

    return res.status(404).json({ error: "Geen ticket gevonden met deze code." });
  });

  // Volunteer & Admin: Process door scan decision (accept or reject) across local & partner sites
  router.post("/api/tickets/:ticketCode/scan-decision", requireAuth, requireVolunteerOrAdmin, async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const { decision, reason } = req.body; // 'accepted' | 'rejected' | 'reset'

    if (decision !== "accepted" && decision !== "rejected" && decision !== "reset" && decision !== "pending") {
      return res.status(400).json({ error: "Ongeldige beslissing. Gebruik 'accepted', 'rejected' of 'reset'." });
    }

    const scannedBy = {
      id: req.user.id,
      name: req.user.fullName || req.user.username,
      role: req.user.role || "vrijwilliger",
    };

    const ticket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (ticket) {
      if (decision === "accepted") {
        ticket.checkedIn = true;
        ticket.checkInStatus = "accepted";
        ticket.checkedInAt = new Date().toISOString();
        ticket.scannedBy = scannedBy;
        ticket.rejectionReason = "";
      } else if (decision === "rejected") {
        ticket.checkedIn = false;
        ticket.checkInStatus = "rejected";
        ticket.checkedInAt = new Date().toISOString();
        ticket.scannedBy = scannedBy;
        ticket.rejectionReason = String(reason || "Toegang geweigerd").trim();
      } else {
        ticket.checkedIn = false;
        ticket.checkInStatus = "pending";
        ticket.checkedInAt = null;
        ticket.scannedBy = null;
        ticket.rejectionReason = "";
      }

      saveDb(db);

      const ev = findMergedEventById(db, ticket.eventId);
      if (ev?.shareWithPartners || ev?.isPartnerEvent || ticket.isSharedEvent) {
        await forwardScanDecisionToPartners({
          ticketCode: ticket.ticketCode,
          decision,
          reason,
          scannedBy,
          targetOriginSiteId: ev?.partnerSource?.siteId,
        }).catch((err) => console.warn("[FEDERATION] Forward scan-decision mislukt:", err));
      }

      return res.json({
        success: true,
        message:
          decision === "accepted"
            ? `Toegang geaccepteerd voor ${ticket.fullName}`
            : decision === "rejected"
            ? `Toegang geweigerd voor ${ticket.fullName}`
            : `Status gereset voor ${ticket.fullName}`,
        ticket: {
          id: ticket.id,
          ticketCode: ticket.ticketCode,
          eventId: ticket.eventId,
          eventTitle: ev?.title || ticket.eventTitle,
          eventDate: ev?.date || ticket.eventDate,
          eventTime: ev?.startTime || ticket.eventTime,
          eventCity: ev?.city || extractCity(ev?.address),
          eventAddress: ev?.fullAddress || ev?.address,
          fullName: ticket.fullName,
          email: ticket.email,
          phone: ticket.phone,
          isMember: ticket.isMember,
          price: ticket.price,
          paid: ticket.paid,
          status: ticket.status,
          checkedIn: ticket.checkedIn,
          checkedInAt: ticket.checkedInAt,
          checkInStatus: ticket.checkInStatus,
          scannedBy: ticket.scannedBy,
          rejectionReason: ticket.rejectionReason,
          isPartnerTicket: Boolean(ev?.isPartnerEvent),
          originSiteId: ticket.originSiteId || own.siteId,
          originSiteName: ticket.originSiteName || own.siteName,
        },
      });
    }

    // Remote partner ticket: update cache + forward to partners
    const remoteUpdated = updateFederatedRemoteTicketScan(code, decision, scannedBy, reason);
    const forwarded = await forwardScanDecisionToPartners({
      ticketCode: code,
      decision,
      reason,
      scannedBy,
      targetOriginSiteId: remoteUpdated?.originSiteId,
    });

    const resultingTicket = forwarded.ticket || remoteUpdated;
    if (!resultingTicket) {
      return res.status(404).json({ error: "Ticket niet gevonden (ook niet bij verbonden partnerpartijen)." });
    }

    const ev = findMergedEventById(db, resultingTicket.eventId) || findMergedEventById(db, resultingTicket.federationUid);
    res.json({
      success: true,
      message:
        decision === "accepted"
          ? `Toegang geaccepteerd voor ${resultingTicket.fullName}`
          : decision === "rejected"
          ? `Toegang geweigerd voor ${resultingTicket.fullName}`
          : `Status gereset voor ${resultingTicket.fullName}`,
      ticket: {
        ...resultingTicket,
        eventTitle: resultingTicket.eventTitle || ev?.title || "Gezamenlijk evenement",
        eventDate: resultingTicket.eventDate || ev?.date || "",
        eventTime: resultingTicket.eventTime || ev?.startTime || "19:30",
        eventCity: resultingTicket.eventCity || extractCity(ev?.address),
        eventAddress: resultingTicket.eventAddress || ev?.address || "",
        isPartnerTicket: true,
      },
    });
  });

  // Admin & Volunteer: Check-in / status update ticket at the door from Agendabeheer
  router.post("/api/admin/events/tickets/:ticketCode/checkin", requireAuth, requireVolunteerOrAdmin, async (req: any, res: any) => {
    const db = getDb();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const { decision = "accepted", reason = "" } = req.body || {};

    const scannedBy = {
      id: req.user.id,
      name: req.user.fullName || req.user.username,
      role: req.user.role,
    };

    const ticket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    );

    if (ticket) {
      if (decision === "rejected") {
        ticket.checkedIn = false;
        ticket.checkInStatus = "rejected";
        ticket.checkedInAt = new Date().toISOString();
        ticket.scannedBy = scannedBy;
        ticket.rejectionReason = String(reason || "Geweigerd door beheerder").trim();
      } else if (decision === "reset" || decision === "pending") {
        ticket.checkedIn = false;
        ticket.checkInStatus = "pending";
        ticket.checkedInAt = null;
        ticket.scannedBy = null;
        ticket.rejectionReason = "";
      } else {
        ticket.checkedIn = true;
        ticket.checkInStatus = "accepted";
        ticket.checkedInAt = new Date().toISOString();
        ticket.scannedBy = scannedBy;
        ticket.rejectionReason = "";
      }

      saveDb(db);
      const ev = findMergedEventById(db, ticket.eventId);
      if (ev?.shareWithPartners || ev?.isPartnerEvent || ticket.isSharedEvent) {
        await forwardScanDecisionToPartners({
          ticketCode: ticket.ticketCode,
          decision,
          reason,
          scannedBy,
          targetOriginSiteId: ev?.partnerSource?.siteId,
        }).catch(() => {});
      }

      return res.json({
        success: true,
        message:
          decision === "rejected"
            ? `Ticket #${ticket.ticketCode} voor ${ticket.fullName} gemarkeerd als geweigerd.`
            : decision === "reset"
            ? `Ticket #${ticket.ticketCode} voor ${ticket.fullName} gereset.`
            : `Ticket #${ticket.ticketCode} voor ${ticket.fullName} succesvol ingecheckt!`,
        ticket,
      });
    }

    const remoteUpdated = updateFederatedRemoteTicketScan(code, decision, scannedBy, reason);
    const forwarded = await forwardScanDecisionToPartners({
      ticketCode: code,
      decision,
      reason,
      scannedBy,
      targetOriginSiteId: remoteUpdated?.originSiteId,
    });
    const finalTicket = forwarded.ticket || remoteUpdated;
    if (!finalTicket) return res.status(404).json({ error: "Ticket niet gevonden" });

    res.json({
      success: true,
      message:
        decision === "rejected"
          ? `Ticket #${finalTicket.ticketCode} voor ${finalTicket.fullName} gemarkeerd als geweigerd.`
          : decision === "reset"
          ? `Ticket #${finalTicket.ticketCode} voor ${finalTicket.fullName} gereset.`
          : `Ticket #${finalTicket.ticketCode} voor ${finalTicket.fullName} succesvol ingecheckt!`,
      ticket: finalTicket,
    });
  });

  // Member Registration: Ingelogd lid meldt zich aan
  router.post("/api/events/:id/attend", requireAuth, async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });
    if (ev.isCancelled) return res.status(400).json({ error: "Evenement is geannuleerd" });

    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    if (!ev.isPartnerEvent) {
      if (!Array.isArray(ev.attendees)) ev.attendees = [];
      if (!ev.attendees.includes(req.user.id)) {
        ev.attendees.push(req.user.id);
      }
    }

    if (!db.eventTickets) db.eventTickets = [];
    let ticket = db.eventTickets.find(
      (t: any) => t.eventId === ev.id && t.userId === req.user.id && t.status === "active"
    );

    const origin = resolveRequestOrigin(req);

    if (!ticket) {
      const ticketCode = generateCryptoTicketCode();
      ticket = {
        id: "tkt_" + Date.now() + "_" + crypto.randomBytes(4).toString("hex"),
        ticketCode,
        eventId: ev.id,
        federationUid: ev.federationUid || `${own.siteId}:${ev.id}`,
        remoteEventId: ev.remoteEventId,
        isSharedEvent: Boolean(ev.shareWithPartners || ev.isPartnerEvent),
        originSiteId: own.siteId,
        originSiteName: own.siteName,
        eventTitle: ev.title,
        eventDate: ev.date,
        eventTime: ev.startTime || "19:30",
        userId: user.id,
        fullName: user.fullName || user.username,
        email: user.username,
        phone: user.phone || "",
        isMember: true,
        registeredAt: new Date().toISOString(),
        price: 0,
        paid: true,
        status: "active",
        checkedIn: false,
      };
      db.eventTickets.push(ticket);
      saveDb(db);

      if (ev.shareWithPartners || ev.isPartnerEvent) {
        syncTicketUpsertToPartners(
          {
            id: ticket.id,
            ticketCode: ticket.ticketCode,
            eventId: ev.remoteEventId || ev.id,
            remoteEventId: ev.remoteEventId || ev.id,
            federationUid: ticket.federationUid,
            originSiteId: own.siteId,
            originSiteName: own.siteName,
            fullName: ticket.fullName,
            email: ticket.email,
            phone: ticket.phone,
            isMember: true,
            price: 0,
            paid: true,
            status: "active",
            registeredAt: ticket.registeredAt,
            checkedIn: false,
            checkedInAt: null,
            checkInStatus: "pending",
            syncedAt: new Date().toISOString(),
          },
          ev.partnerSource?.siteId
        ).catch((err) => console.warn("[FEDERATION] Sync lid-ticket mislukt:", err));
      }

      // Verzend e-mail met unieke QR-code en locatie status
      try {
        const locationEval = evaluateLocationRelease(
          ticket.registeredAt,
          ev.date,
          ev.startTime,
          ev.locationHiddenUntil12h !== false
        );

        const ticketAccessToken = createTicketAccessToken(ticket, JWT_SECRET);
        const signedQrUrl = buildSignedTicketQrUrl(origin, ticket, JWT_SECRET);
        const qrBuffer = await generateTicketQRCodeBuffer(signedQrUrl);
        const emailHtml = buildTicketEmailHtml({
          ticket,
          event: ev,
          isLocationReleased: locationEval.isReleased,
          releaseDate: locationEval.releaseDate,
          origin,
          qrCodeCidOrDataUrl: "cid:ticket_qr",
          accessToken: ticketAccessToken,
        });

        await sendEmailViaSMTP(
          ticket.email,
          `Ticket: ${ev.title} #${ticket.ticketCode}`,
          emailHtml,
          `Uw toegangscode voor ${ev.title} is #${ticket.ticketCode}. Bekijk uw ticket online: ${origin}/ticket/${ticket.ticketCode}?token=${encodeURIComponent(ticketAccessToken)}`,
          undefined,
          [
            {
              filename: `ticket-${ticket.ticketCode}.png`,
              content: qrBuffer,
              cid: "ticket_qr",
            },
          ]
        );
      } catch (err: any) {
        console.error("Error sending member ticket email:", err);
      }
    } else {
      saveDb(db);
    }

    const locationEval = evaluateLocationRelease(
      ticket.registeredAt,
      ev.date,
      ev.startTime,
      ev.locationHiddenUntil12h !== false
    );
    const ticketAccessToken = createTicketAccessToken(ticket, JWT_SECRET);

    res.json({
      message: "Succesvol aangemeld",
      ticketCode: ticket.ticketCode,
      accessToken: ticketAccessToken,
      ticketUrl: `${origin}/ticket/${ticket.ticketCode}?token=${encodeURIComponent(ticketAccessToken)}`,
      address: locationEval.isReleased ? ev.address : extractCity(ev.address),
      fullAddress: locationEval.isReleased ? ev.address : undefined,
      city: extractCity(ev.address),
      locationStatus: locationEval,
    });
  });

  // Anonymous / Guest Registration (for public events with price 0)
  router.post("/api/events/:id/guest-register", async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });
    if (ev.isCancelled) return res.status(400).json({ error: "Evenement is geannuleerd" });
    if (!ev.isPublic) {
      return res.status(403).json({ error: "Dit evenement is besloten en uitsluitend toegankelijk voor leden." });
    }

    const { fullName, email, phone } = req.body || {};
    if (!fullName || typeof fullName !== "string" || !fullName.trim()) {
      return res.status(400).json({ error: "Vul alstublieft uw naam in." });
    }
    const cleanEmail = String(email || "").trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in om uw ticket te kunnen ontvangen." });
    }

    if (ev.nonMemberPrice && ev.nonMemberPrice > 0) {
      return res.status(400).json({
        error: `Voor niet-leden geldt een toegangsprijs van €${ev.nonMemberPrice.toFixed(2)}. Gebruik de betaalknop om uw ticket te boeken.`,
        requiresPayment: true,
        price: ev.nonMemberPrice,
      });
    }

    if (!db.eventTickets) db.eventTickets = [];
    const existingTicket = db.eventTickets.find(
      (t: any) => t.eventId === ev.id && t.email.toLowerCase() === cleanEmail && t.status === "active"
    );
    if (existingTicket) {
      const origin = resolveRequestOrigin(req);
      const existingToken = createTicketAccessToken(existingTicket, JWT_SECRET);
      return res.json({
        success: true,
        alreadyRegistered: true,
        message: "U bent al aangemeld voor dit evenement!",
        ticketCode: existingTicket.ticketCode,
        accessToken: existingToken,
        ticketUrl: `${origin}/ticket/${existingTicket.ticketCode}?token=${encodeURIComponent(existingToken)}`,
      });
    }

    const ticketCode = crypto.randomBytes(4).toString("hex").toUpperCase();
    const newTicket: any = {
      id: "tkt_" + Date.now() + "_" + crypto.randomBytes(4).toString("hex"),
      ticketCode,
      eventId: ev.id,
      federationUid: ev.federationUid || `${own.siteId}:${ev.id}`,
      remoteEventId: ev.remoteEventId,
      isSharedEvent: Boolean(ev.shareWithPartners || ev.isPartnerEvent),
      originSiteId: own.siteId,
      originSiteName: own.siteName,
      eventTitle: ev.title,
      eventDate: ev.date,
      eventTime: ev.startTime || "19:30",
      userId: null,
      fullName: fullName.trim(),
      email: cleanEmail,
      phone: phone ? String(phone).trim() : "",
      isMember: false,
      registeredAt: new Date().toISOString(),
      price: 0,
      paid: true,
      status: "active",
      checkedIn: false,
    };

    db.eventTickets.push(newTicket);
    if (!ev.isPartnerEvent) {
      if (!Array.isArray(ev.attendees)) ev.attendees = [];
      ev.attendees.push(newTicket.id);
    }
    saveDb(db);

    if (ev.shareWithPartners || ev.isPartnerEvent) {
      syncTicketUpsertToPartners(
        {
          id: newTicket.id,
          ticketCode: newTicket.ticketCode,
          eventId: ev.remoteEventId || ev.id,
          remoteEventId: ev.remoteEventId || ev.id,
          federationUid: newTicket.federationUid,
          originSiteId: own.siteId,
          originSiteName: own.siteName,
          fullName: newTicket.fullName,
          email: newTicket.email,
          phone: newTicket.phone,
          isMember: false,
          price: 0,
          paid: true,
          status: "active",
          registeredAt: newTicket.registeredAt,
          checkedIn: false,
          checkedInAt: null,
          checkInStatus: "pending",
          syncedAt: new Date().toISOString(),
        },
        ev.partnerSource?.siteId
      ).catch((err) => console.warn("[FEDERATION] Sync gast-ticket mislukt:", err));
    }

    const origin = resolveRequestOrigin(req);
    const locationEval = evaluateLocationRelease(
      newTicket.registeredAt,
      ev.date,
      ev.startTime,
      ev.locationHiddenUntil12h !== false
    );
    const ticketAccessToken = createTicketAccessToken(newTicket, JWT_SECRET);
    const signedGuestQrUrl = buildSignedTicketQrUrl(origin, newTicket, JWT_SECRET);

    try {
      const qrBuffer = await generateTicketQRCodeBuffer(signedGuestQrUrl);
      const emailHtml = buildTicketEmailHtml({
        ticket: newTicket,
        event: ev,
        isLocationReleased: locationEval.isReleased,
        releaseDate: locationEval.releaseDate,
        origin,
        qrCodeCidOrDataUrl: "cid:ticket_qr",
        accessToken: ticketAccessToken,
      });

      await sendEmailViaSMTP(
        newTicket.email,
        `Ticket: ${ev.title} #${newTicket.ticketCode}`,
        emailHtml,
        `Uw toegangscode voor ${ev.title} is #${newTicket.ticketCode}. Bekijk uw digitale ticket via: ${origin}/ticket/${newTicket.ticketCode}?token=${encodeURIComponent(ticketAccessToken)}`,
        undefined,
        [
          {
            filename: `ticket-${newTicket.ticketCode}.png`,
            content: qrBuffer,
            cid: "ticket_qr",
          },
        ]
      );
    } catch (err: any) {
      console.error("Error sending guest ticket email:", err);
    }

    res.status(201).json({
      success: true,
      message: "Aanmelding succesvol! Uw ticket met QR-code is verzonden naar uw e-mailadres.",
      ticketCode: newTicket.ticketCode,
      accessToken: ticketAccessToken,
      ticketUrl: `${origin}/ticket/${newTicket.ticketCode}?token=${encodeURIComponent(ticketAccessToken)}`,
      locationStatus: locationEval,
    });
  });

  // Anonymous / Guest Checkout for paid non-member tickets (no cashback)
  router.post("/api/events/:id/guest-checkout", async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });
    if (ev.isCancelled) return res.status(400).json({ error: "Evenement is geannuleerd" });
    if (!ev.isPublic) {
      return res.status(403).json({ error: "Dit evenement is besloten en uitsluitend toegankelijk voor leden." });
    }

    const { fullName, email, phone } = req.body || {};
    if (!fullName || typeof fullName !== "string" || !fullName.trim()) {
      return res.status(400).json({ error: "Vul alstublieft uw naam in." });
    }
    const cleanEmail = String(email || "").trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const price = ev.nonMemberPrice && ev.nonMemberPrice > 0 ? ev.nonMemberPrice : 0;
    if (price <= 0) {
      return res.status(400).json({ error: "Dit evenement is gratis. Gebruik de gratis aanmeldoptie." });
    }

    const origin = resolveRequestOrigin(req);
    const ticketCode = crypto.randomBytes(4).toString("hex").toUpperCase();

    if (!db.eventTickets) db.eventTickets = [];
    const pendingTicket: any = {
      id: "tkt_" + Date.now() + "_" + crypto.randomBytes(4).toString("hex"),
      ticketCode,
      eventId: ev.id,
      federationUid: ev.federationUid || `${own.siteId}:${ev.id}`,
      remoteEventId: ev.remoteEventId,
      isSharedEvent: Boolean(ev.shareWithPartners || ev.isPartnerEvent),
      originSiteId: own.siteId,
      originSiteName: own.siteName,
      eventTitle: ev.title,
      eventDate: ev.date,
      eventTime: ev.startTime || "19:30",
      userId: null,
      fullName: fullName.trim(),
      email: cleanEmail,
      phone: phone ? String(phone).trim() : "",
      isMember: false,
      registeredAt: new Date().toISOString(),
      price,
      paid: false,
      status: "pending_payment",
      checkedIn: false,
    };
    const pendingTicketToken = createTicketAccessToken(pendingTicket, JWT_SECRET);

    const stripe = getStripe();
    if (!stripe) {
      if (process.env.NODE_ENV === "production") {
        return res.status(503).json({
          error: "Online ticketbetalingen zijn tijdelijk niet beschikbaar. Neem contact op met de organisatie.",
        });
      }
      db.eventTickets.push(pendingTicket);
      console.warn("[STRIPE] Geen Stripe secret key geconfigureerd. Ticket direct geactiveerd in testmodus.");
      pendingTicket.paid = true;
      pendingTicket.status = "active";
      pendingTicket.paymentMethod = "demo_no_stripe_key";
      if (!ev.isPartnerEvent) {
        if (!Array.isArray(ev.attendees)) ev.attendees = [];
        ev.attendees.push(pendingTicket.id);
      }
      saveDb(db);

      if (ev.shareWithPartners || ev.isPartnerEvent) {
        syncTicketUpsertToPartners(
          {
            id: pendingTicket.id,
            ticketCode: pendingTicket.ticketCode,
            eventId: ev.remoteEventId || ev.id,
            remoteEventId: ev.remoteEventId || ev.id,
            federationUid: pendingTicket.federationUid,
            originSiteId: own.siteId,
            originSiteName: own.siteName,
            fullName: pendingTicket.fullName,
            email: pendingTicket.email,
            phone: pendingTicket.phone,
            isMember: false,
            price,
            paid: true,
            status: "active",
            registeredAt: pendingTicket.registeredAt,
            checkedIn: false,
            checkedInAt: null,
            checkInStatus: "pending",
            syncedAt: new Date().toISOString(),
          },
          ev.partnerSource?.siteId
        ).catch(() => {});
      }

      try {
        const locationEval = evaluateLocationRelease(
          pendingTicket.registeredAt,
          ev.date,
          ev.startTime,
          ev.locationHiddenUntil12h !== false
        );
        const qrBuffer = await generateTicketQRCodeBuffer(`${origin}/ticket/${pendingTicket.ticketCode}`);
        const emailHtml = buildTicketEmailHtml({
          ticket: pendingTicket,
          event: ev,
          isLocationReleased: locationEval.isReleased,
          releaseDate: locationEval.releaseDate,
          origin,
          qrCodeCidOrDataUrl: "cid:ticket_qr",
          accessToken: pendingTicketToken,
        });
        await sendEmailViaSMTP(
          pendingTicket.email,
          `Ticket: ${ev.title} #${pendingTicket.ticketCode}`,
          emailHtml,
          `Uw toegangscode voor ${ev.title} is #${pendingTicket.ticketCode}.`
        );
      } catch (mailErr: any) {
        console.warn("Failed sending initial ticket email:", mailErr?.message || mailErr);
      }

      return res.json({
        success: true,
        accessToken: pendingTicketToken,
        checkoutUrl: `${origin}/ticket/${pendingTicket.ticketCode}?payment=success&token=${encodeURIComponent(pendingTicketToken)}`,
      });
    }

    db.eventTickets.push(pendingTicket);
    saveDb(db);

    try {
      const session = await stripe.checkout.sessions.create({
        payment_method_types: ["card", "ideal", "bancontact"],
        line_items: [
          {
            price_data: {
              currency: "eur",
              product_data: {
                name: `Toegangsticket: ${ev.title}`,
                description: `${ev.ticketNotes || "Toegangsbewijs"} (Definitieve inschrijving, geen cashback bij afmelding)`,
              },
              unit_amount: Math.round(price * 100),
            },
            quantity: 1,
          },
        ],
        mode: "payment",
        customer_email: cleanEmail,
        client_reference_id: pendingTicket.id,
        metadata: {
          type: "event_ticket",
          ticketId: pendingTicket.id,
          ticketCode: pendingTicket.ticketCode,
          eventId: ev.id,
          email: cleanEmail,
          fullName: pendingTicket.fullName,
        },
        success_url: `${origin}/ticket/${pendingTicket.ticketCode}?payment=success&token=${encodeURIComponent(pendingTicketToken)}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/agenda/${ev.id}?payment=cancelled`,
      });

      pendingTicket.stripeSessionId = session.id;
      saveDb(db);

      res.json({
        success: true,
        checkoutUrl: session.url,
      });
    } catch (err: any) {
      console.error("Stripe error creating ticket checkout session:", err.message);
      res.status(500).json({ error: "Fout bij aanmaken betaalpagina: " + err.message });
    }
  });

  // Public/Verified: View Ticket by Code (used by /ticket/:code)
  router.get("/api/tickets/:ticketCode", ticketPublicLimiter, optionalAuth, async (req: any, res: any) => {
    const db = getDb();
    const own = getOwnSiteIdentity();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    // Match strictly by ticketCode (never expose lookup via internal ticket.id)
    const ticket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code
    );
    if (!ticket) return res.status(404).json({ error: "Ticket niet gevonden" });

    // Handle return from Stripe checkout
    if (ticket.status === "pending_payment" && req.query.session_id) {
      const stripe = getStripe();
      if (stripe) {
        try {
          const session = await stripe.checkout.sessions.retrieve(String(req.query.session_id));
          const sessionMatchesTicket =
            (ticket.stripeSessionId && session.id === ticket.stripeSessionId) ||
            String(session.client_reference_id || "") === String(ticket.id) ||
            String(session.metadata?.ticketId || "") === String(ticket.id) ||
            String(session.metadata?.ticketCode || "").toLowerCase() === String(ticket.ticketCode || "").toLowerCase();
          if (session.payment_status === "paid" && sessionMatchesTicket) {
            ticket.paid = true;
            ticket.status = "active";
            ticket.paymentMethod = "stripe";

            const ev = findMergedEventById(db, ticket.eventId);
            if (ev && !ev.isPartnerEvent) {
              if (!Array.isArray(ev.attendees)) ev.attendees = [];
              if (!ev.attendees.includes(ticket.id)) ev.attendees.push(ticket.id);
            }
            saveDb(db);

            if (ev && (ev.shareWithPartners || ev.isPartnerEvent)) {
              syncTicketUpsertToPartners(
                {
                  id: ticket.id,
                  ticketCode: ticket.ticketCode,
                  eventId: ev.remoteEventId || ev.id,
                  remoteEventId: ev.remoteEventId || ev.id,
                  federationUid: ticket.federationUid || ev.federationUid || `${own.siteId}:${ev.id}`,
                  originSiteId: own.siteId,
                  originSiteName: own.siteName,
                  fullName: ticket.fullName,
                  email: ticket.email,
                  phone: ticket.phone || "",
                  isMember: Boolean(ticket.isMember),
                  price: ticket.price || 0,
                  paid: true,
                  status: "active",
                  registeredAt: ticket.registeredAt,
                  checkedIn: false,
                  checkedInAt: null,
                  checkInStatus: "pending",
                  syncedAt: new Date().toISOString(),
                },
                ev.partnerSource?.siteId
              ).catch(() => {});
            }

            try {
              const origin = resolveRequestOrigin(req);
              const locationEval = evaluateLocationRelease(
                ticket.registeredAt,
                ev?.date || new Date().toISOString().split("T")[0],
                ev?.startTime,
                ev?.locationHiddenUntil12h !== false
              );
              const paidTicketToken = createTicketAccessToken(ticket, JWT_SECRET);
              const signedPaidQrUrl = buildSignedTicketQrUrl(origin, ticket, JWT_SECRET);
              const qrBuffer = await generateTicketQRCodeBuffer(signedPaidQrUrl);
              const emailHtml = buildTicketEmailHtml({
                ticket,
                event: ev,
                isLocationReleased: locationEval.isReleased,
                releaseDate: locationEval.releaseDate,
                origin,
                qrCodeCidOrDataUrl: "cid:ticket_qr",
                accessToken: paidTicketToken,
              });
              await sendEmailViaSMTP(
                ticket.email,
                `Ticket: ${ev?.title} #${ticket.ticketCode}`,
                emailHtml,
                `Uw toegangscode voor ${ev?.title} is #${ticket.ticketCode}.`,
                undefined,
                [
                  {
                    filename: `ticket-${ticket.ticketCode}.png`,
                    content: qrBuffer,
                    cid: "ticket_qr",
                  },
                ]
              );
            } catch (mailErr: any) {
              console.warn("Failed sending paid ticket email:", mailErr?.message || mailErr);
            }
          }
        } catch (err: any) {
          console.error("Error verifying Stripe session:", err.message);
        }
      }
    }

    const ev = findMergedEventById(db, ticket.eventId);
    if (!ev) return res.status(404).json({ error: "Bijbehorend evenement niet gevonden" });

    const authCheck = evaluateTicketAuthorization({
      ticket,
      reqUser: req.user,
      token: req.query?.token,
      secret: JWT_SECRET,
      allowEmailConfirmation: false,
    });

    // Block another logged-in member from viewing a private member-owned ticket
    if (
      req.user &&
      ticket.userId &&
      !authCheck.authorized
    ) {
      return res.status(403).json({
        error: "U heeft geen toegang tot het ticket van een ander lid.",
      });
    }

    const locationEval = evaluateLocationRelease(
      ticket.registeredAt,
      ev.date,
      ev.startTime,
      ev.locationHiddenUntil12h !== false
    );

    const origin = resolveRequestOrigin(req);
    const qrCodeDataUrl = authCheck.authorized
      ? await generateTicketQRCodeDataUrl(buildSignedTicketQrUrl(origin, ticket, JWT_SECRET))
      : null;

    // Sanitize internal secrets & mask PII when accessed anonymously via bare ticket code without signed token
    const safeTicketResponse = {
      ticketCode: ticket.ticketCode,
      eventId: ticket.eventId,
      fullName: authCheck.authorized ? ticket.fullName : String(ticket.fullName || "Tickethouder").split(" ")[0],
      email: authCheck.authorized ? ticket.email : maskEmailForPublicTicket(ticket.email),
      phone: authCheck.authorized ? (ticket.phone || "") : maskPhoneForPublicTicket(ticket.phone),
      isMember: Boolean(ticket.isMember),
      registeredAt: ticket.registeredAt,
      price: ticket.price || 0,
      paid: ticket.paid !== false,
      status: ticket.status || "active",
      cancelledAt: ticket.cancelledAt || undefined,
      cancelReason: authCheck.authorized ? ticket.cancelReason : undefined,
      checkedIn: Boolean(ticket.checkedIn),
      checkedInAt: ticket.checkedInAt || undefined,
      isAuthorizedHolder: authCheck.authorized,
      requiresEmailVerificationForCancel: !authCheck.authorized,
      qrCodeDataUrl,
      event: {
        id: ev.id,
        title: ev.title,
        date: ev.date,
        startTime: ev.startTime,
        endTime: ev.endTime,
        city: extractCity(ev.address),
        address: authCheck.authorized && locationEval.isReleased ? ev.address : extractCity(ev.address),
        fullAddress: authCheck.authorized && locationEval.isReleased ? ev.address : undefined,
        ticketNotes: ev.ticketNotes,
        thumbnailUrl: ev.thumbnailUrl,
        isCancelled: ev.isCancelled,
        isPartnerEvent: Boolean(ev.isPartnerEvent),
        partnerSource: ev.partnerSource,
      },
      locationStatus: locationEval,
    };

    res.json(safeTicketResponse);
  });

  // Ticket Cancellation (Afmelden) via ticket code — requires owner session, staff role, signed token, or matching email confirmation
  router.post("/api/tickets/:ticketCode/cancel", ticketCancelLimiter, optionalAuth, async (req: any, res: any) => {
    const db = getDb();
    const code = String(req.params.ticketCode || "").trim().toLowerCase();
    const ticket = (db.eventTickets || []).find(
      (t: any) => String(t.ticketCode || "").toLowerCase() === code
    );
    if (!ticket) return res.status(404).json({ error: "Ticket niet gevonden" });
    if (ticket.status === "cancelled") {
      return res.status(400).json({ error: "Dit ticket is al geannuleerd." });
    }

    const authCheck = evaluateTicketAuthorization({
      ticket,
      reqUser: req.user,
      token: req.body?.token || req.query?.token,
      confirmEmail: req.body?.confirmEmail || req.body?.email,
      secret: JWT_SECRET,
      allowEmailConfirmation: true,
    });

    if (!authCheck.authorized) {
      return res.status(403).json({
        error: ticket.userId
          ? "Log in met het gekoppelde ledenaccount of gebruik de persoonlijke link uit uw bevestigingsmail om dit ticket te annuleren."
          : "Bevestig het e-mailadres waarmee dit ticket is geboekt (of gebruik de persoonlijke link uit uw bevestigingsmail) om te annuleren.",
        requiresVerification: true,
      });
    }

    const ev = findMergedEventById(db, ticket.eventId);
    const cancelReason = req.body?.reason ? String(req.body.reason).trim().slice(0, 500) : "Niet opgegeven";
    const cancelledAt = new Date().toISOString();

    ticket.status = "cancelled";
    ticket.cancelledAt = cancelledAt;
    ticket.cancelReason = cancelReason;

    if (ev && !ev.isPartnerEvent && Array.isArray(ev.attendees)) {
      ev.attendees = ev.attendees.filter(
        (idOrUid: string) => idOrUid !== ticket.id && idOrUid !== ticket.userId
      );
    }

    const { hoursBeforeEvent, hoursAfterRegistration } = calculateCancellationMetrics(
      ticket.registeredAt,
      cancelledAt,
      ev ? ev.date : new Date().toISOString().split("T")[0],
      ev ? ev.startTime : "19:00"
    );

    const cancelRecord: any = {
      id: "canc_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
      ticketId: ticket.id,
      ticketCode: ticket.ticketCode,
      eventId: ev ? ev.id : ticket.eventId,
      eventTitle: ev ? ev.title : ticket.eventTitle,
      userId: ticket.userId || null,
      fullName: ticket.fullName,
      email: ticket.email,
      isMember: ticket.isMember,
      registeredAt: ticket.registeredAt,
      cancelledAt,
      hoursBeforeEvent,
      hoursAfterRegistration,
      price: ticket.price || 0,
      paid: ticket.paid,
      reason: cancelReason,
    };

    if (!db.eventCancellations) db.eventCancellations = [];
    db.eventCancellations.unshift(cancelRecord);

    if (ev && !ev.isPartnerEvent) {
      if (!ev.cancellations) ev.cancellations = [];
      ev.cancellations.unshift(cancelRecord);
    }

    saveDb(db);

    if (ev?.shareWithPartners || ev?.isPartnerEvent || ticket.isSharedEvent) {
      syncTicketCancelToPartners({
        ticketCode: ticket.ticketCode,
        federationUid: ticket.federationUid || ev?.federationUid,
        reason: cancelReason,
        targetOriginSiteId: ev?.partnerSource?.siteId,
      }).catch(() => {});
    }

    try {
      const escEmailHtml = (s: unknown) =>
        String(s ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;");
      const safeFullName = escEmailHtml(ticket.fullName);
      const safeEventTitle = escEmailHtml(ev ? ev.title : ticket.eventTitle);
      const safeTicketCode = escEmailHtml(ticket.ticketCode);
      const safeCancelReason = escEmailHtml(cancelReason);
      const cancelHtml = `
        <div style="font-family: verdana, sans-serif; max-width: 500px; margin: 0 auto; background: #ffffff; padding: 24px; border-radius: 8px; border: 1px solid #e2e8f0; color: #0f172a;">
          <h2 style="color: #0f172a; margin-top: 0;">Afmelding Bevestigd</h2>
          <p>Beste ${safeFullName},</p>
          <p>Uw afmelding voor de bijeenkomst <strong>${safeEventTitle}</strong> (Ticket #${safeTicketCode}) is succesvol verwerkt.</p>
          <p><strong>Tijdstip van afmelding:</strong> ${new Date(cancelledAt).toLocaleString("nl-NL")}</p>
          ${cancelReason && cancelReason !== "Niet opgegeven" ? `<p><strong>Opgegeven reden:</strong> ${safeCancelReason}</p>` : ""}
          ${ticket.price > 0 ? `<p style="color: #64748b; font-size: 12px; margin-top: 10px;"><em>Let op: conform de reserveringsvoorwaarden voor niet-leden geldt er geen cashback of restitutie.</em></p>` : ""}
          <p style="margin-top: 20px;">Dank voor het tijdig doorgeven. Wij hopen u bij een volgende bijeenkomst te mogen ontmoeten!</p>
          <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
          <p style="font-size: 11px; color: #94a3b8;">${escEmailHtml(getEffectivePartySettings().partyName)} &bull; ${escEmailHtml(getEffectivePartySettings().contactEmail)}</p>
        </div>
      `;

      sendEmailViaSMTP(
        ticket.email,
        `Afmelding bevestigd: ${ev ? ev.title : ticket.eventTitle} #${ticket.ticketCode}`,
        cancelHtml,
        `Uw afmelding voor ${ev ? ev.title : ticket.eventTitle} is succesvol verwerkt.`
      ).catch((e: any) => console.error("Error sending cancel email:", e));
    } catch (cancelMailErr: any) {
      console.warn("Failed sending cancellation email:", cancelMailErr?.message || cancelMailErr);
    }

    res.json({
      success: true,
      message: "U bent succesvol afgemeld voor dit evenement.",
    });
  });

  // Member Un-attend / Afmelden for event (with cancellation tracking)
  router.delete("/api/events/:id/attend", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });

    const user = db.users.find((u: any) => u.id === req.user.id);
    const cancelReason = req.body?.reason ? String(req.body.reason).trim() : "Niet opgegeven";
    const cancelledAt = new Date().toISOString();

    const ticket = (db.eventTickets || []).find(
      (t: any) => t.eventId === ev.id && t.userId === req.user.id && t.status === "active"
    );
    if (ticket) {
      ticket.status = "cancelled";
      ticket.cancelledAt = cancelledAt;
      ticket.cancelReason = cancelReason;
    }

    if (!ev.isPartnerEvent && Array.isArray(ev.attendees)) {
      ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(req.user.id));
    }

    const { hoursBeforeEvent, hoursAfterRegistration } = calculateCancellationMetrics(
      ticket?.registeredAt || ev.createdAt || cancelledAt,
      cancelledAt,
      ev.date,
      ev.startTime
    );

    const cancelRecord: any = {
      id: "canc_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
      ticketId: ticket?.id || null,
      ticketCode: ticket?.ticketCode || "LID",
      eventId: ev.id,
      eventTitle: ev.title,
      userId: req.user.id,
      fullName: user ? (user.fullName || user.username) : "Lid",
      email: user ? user.username : "",
      isMember: true,
      registeredAt: ticket?.registeredAt || ev.createdAt || cancelledAt,
      cancelledAt,
      hoursBeforeEvent,
      hoursAfterRegistration,
      price: 0,
      paid: true,
      reason: cancelReason,
    };

    if (!db.eventCancellations) db.eventCancellations = [];
    db.eventCancellations.unshift(cancelRecord);

    if (!ev.isPartnerEvent) {
      if (!ev.cancellations) ev.cancellations = [];
      ev.cancellations.unshift(cancelRecord);
    }

    saveDb(db);

    if (ticket && (ev.shareWithPartners || ev.isPartnerEvent || ticket.isSharedEvent)) {
      syncTicketCancelToPartners({
        ticketCode: ticket.ticketCode,
        federationUid: ticket.federationUid || ev.federationUid,
        reason: cancelReason,
        targetOriginSiteId: ev.partnerSource?.siteId,
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: "U bent succesvol afgemeld voor dit evenement.",
      isAttending: false,
    });
  });

  router.post("/api/events/:id/unattend", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const ev = findMergedEventById(db, req.params.id);
    if (!ev) return res.status(404).json({ error: "Evenement niet gevonden" });

    const user = db.users.find((u: any) => u.id === req.user.id);
    const cancelReason = req.body?.reason ? String(req.body.reason).trim() : "Niet opgegeven";
    const cancelledAt = new Date().toISOString();

    const ticket = (db.eventTickets || []).find(
      (t: any) => t.eventId === ev.id && t.userId === req.user.id && t.status === "active"
    );
    if (ticket) {
      ticket.status = "cancelled";
      ticket.cancelledAt = cancelledAt;
      ticket.cancelReason = cancelReason;
    }

    if (!ev.isPartnerEvent && Array.isArray(ev.attendees)) {
      ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(req.user.id));
    }

    const { hoursBeforeEvent, hoursAfterRegistration } = calculateCancellationMetrics(
      ticket?.registeredAt || ev.createdAt || cancelledAt,
      cancelledAt,
      ev.date,
      ev.startTime
    );

    const cancelRecord: any = {
      id: "canc_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
      ticketId: ticket?.id || null,
      ticketCode: ticket?.ticketCode || "LID",
      eventId: ev.id,
      eventTitle: ev.title,
      userId: req.user.id,
      fullName: user ? (user.fullName || user.username) : "Lid",
      email: user ? user.username : "",
      isMember: true,
      registeredAt: ticket?.registeredAt || ev.createdAt || cancelledAt,
      cancelledAt,
      hoursBeforeEvent,
      hoursAfterRegistration,
      price: 0,
      paid: true,
      reason: cancelReason,
    };

    if (!db.eventCancellations) db.eventCancellations = [];
    db.eventCancellations.unshift(cancelRecord);

    if (!ev.isPartnerEvent) {
      if (!ev.cancellations) ev.cancellations = [];
      ev.cancellations.unshift(cancelRecord);
    }

    saveDb(db);

    if (ticket && (ev.shareWithPartners || ev.isPartnerEvent || ticket.isSharedEvent)) {
      syncTicketCancelToPartners({
        ticketCode: ticket.ticketCode,
        federationUid: ticket.federationUid || ev.federationUid,
        reason: cancelReason,
        targetOriginSiteId: ev.partnerSource?.siteId,
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: "U bent succesvol afgemeld voor dit evenement.",
      isAttending: false,
    });
  });

  router.get("/api/me/events", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const now = new Date().toISOString().split('T')[0];
    const allEvents = getMergedEvents(db);
    const activeTicketEventIds = new Set(
      (db.eventTickets || [])
        .filter((t: any) => t.userId === req.user.id && t.status === "active")
        .map((t: any) => t.eventId)
    );

    const attending = allEvents
      .filter((e: any) => (e.attendees?.includes(req.user.id) || activeTicketEventIds.has(e.id)) && e.date >= now && !e.isCancelled)
      .map((e: any) => ({
        ...e,
        city: extractCity(e.address),
        fullAddress: e.address,
        isAttending: true,
      }));
    const cancelled = allEvents
      .filter((e: any) => e.isCancelled && e.date >= now)
      .map((e: any) => {
        const isAtt = Boolean(e.attendees?.includes(req.user.id) || activeTicketEventIds.has(e.id));
        return {
          ...e,
          city: extractCity(e.address),
          fullAddress: isAtt ? e.address : undefined,
          isAttending: isAtt,
        };
      });

    res.json({ attending, cancelled });
  });

  return router;
}
