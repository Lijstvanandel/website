import express from "express";
import crypto from "crypto";
import {
  verifyAntiSpamSubmission,
  isValidPhoneStrict,
  isValidEmailStrict,
  countUrlsInText,
  checkDuplicateSubmissionFlood,
  getClientIp,
} from "../antiSpamService.js";

export interface BelafspraakRouterDeps {
  getDb: () => any;
  saveDb: (db: any) => void;
  requireAuth: express.RequestHandler;
  requireSecretaryOrAdmin: express.RequestHandler;
  requireCouncilOrAdmin?: express.RequestHandler;
  belafspraakLimiter: express.RequestHandler;
  checkAndUpdateExpiredBelafspraken: (db: any) => boolean;
  notifyRaadslidForBelafspraak: (db: any, appointment: any, saveDb: (db: any) => void) => Promise<any>;
  anonymizeBelafspraakInVault: (appointmentId: string) => { success: boolean; data?: any };
  bulkAnonymizeOldBelafsprakenInVault: (retentionDays?: number) => { anonymizedCount: number };
}

function isPrivilegedForBelafspraken(user: any): boolean {
  const role = String(user?.role || "").toLowerCase().trim();
  return role === "admin" || role === "bestuur" || role === "secretaris";
}

function isAssignedToBelafspraak(db: any, user: any, appt: any): boolean {
  if (!user || !appt) return false;
  if (appt.linkedUserId && String(appt.linkedUserId) === String(user.id)) return true;
  if (
    appt.linkedUsername &&
    user.username &&
    String(appt.linkedUsername).toLowerCase() === String(user.username).toLowerCase()
  ) {
    return true;
  }

  const linkedFractielid = (db.fractieleden || []).find(
    (f: any) =>
      (f.linkedUserId && String(f.linkedUserId) === String(user.id)) ||
      (f.linkedUsername &&
        user.username &&
        String(f.linkedUsername).toLowerCase() === String(user.username).toLowerCase())
  );
  if (linkedFractielid && String(appt.fractielidId) === String(linkedFractielid.id)) {
    return true;
  }

  return false;
}

export function createBelafspraakRouter(deps: BelafspraakRouterDeps): express.Router {
  const {
    getDb,
    saveDb,
    requireAuth,
    requireSecretaryOrAdmin,
    requireCouncilOrAdmin,
    belafspraakLimiter,
    checkAndUpdateExpiredBelafspraken,
    notifyRaadslidForBelafspraak,
    anonymizeBelafspraakInVault,
    bulkAnonymizeOldBelafsprakenInVault,
  } = deps;

  const requireBelafspraakHandlerRole: express.RequestHandler =
    requireCouncilOrAdmin ||
    ((req: any, res: any, next: any) => {
      const role = String(req.user?.role || "").toLowerCase().trim();
      if (
        !["admin", "key-user", "raadslid", "fractielid", "voorzitter", "bestuur", "secretaris", "penningmeester"].includes(
          role
        )
      ) {
        return res.status(403).json({ error: "Onvoldoende rechten om deze inwonergegevens te anonimiseren." });
      }
      return next();
    });

  const router = express.Router();

  // Public: Get list of raadsleden & burgerraadsleden for booking a call (no internal account usernames exposed)
  router.get("/api/belafspraken/personen", (_req, res) => {
    const db = getDb();
    const personen = (db.fractieleden || []).map((f: any) => ({
      id: f.id,
      name: f.name,
      role: f.role,
      type: f.type || "Raadslid",
      imgUrl: f.imgUrl || "",
    }));
    res.json(personen);
  });

  // Public: Book a new call appointment (met rate limiter & anti-spam tegen spam/abuse)
  router.post("/api/belafspraken", belafspraakLimiter, async (req, res) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const body = req.body || {};
    const { email, fractielidId, fractielidNaam, datum, startTijd, eindTijd, onderwerp } = body;
    const rawName = body.name ?? body.naam;
    const rawPhone = body.phone ?? body.telefoon;

    if (typeof rawName !== "string" || rawName.trim().length < 2 || rawName.trim().length > 120) {
      return res.status(400).json({ error: "Vul een geldige naam in (2 tot 120 tekens)." });
    }
    if (typeof rawPhone !== "string" || !isValidPhoneStrict(rawPhone)) {
      return res.status(400).json({ error: "Vul een geldig telefoonnummer in." });
    }

    const cleanEmail = typeof email === "string" ? email.trim() : "";
    if (cleanEmail && !isValidEmailStrict(cleanEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const cleanOnderwerp = typeof onderwerp === "string" ? onderwerp.trim() : "";
    if (cleanOnderwerp.length > 1000) {
      return res.status(400).json({ error: "Onderwerp mag maximaal 1000 tekens bevatten." });
    }
    if (countUrlsInText(cleanOnderwerp) > 2) {
      return res.status(400).json({ error: "Toelichting mag maximaal 2 weblinks bevatten." });
    }

    const resolvedDate =
      typeof datum === "string" && /^\d{4}-\d{2}-\d{2}$/.test(datum.trim())
        ? datum.trim()
        : new Date().toISOString().split("T")[0];
    const resolvedStart =
      typeof startTijd === "string" && /^\d{2}:\d{2}$/.test(startTijd.trim())
        ? startTijd.trim()
        : "19:00";
    const resolvedEnd =
      typeof eindTijd === "string" && /^\d{2}:\d{2}$/.test(eindTijd.trim())
        ? eindTijd.trim()
        : "19:30";

    const parsedStart = new Date(`${resolvedDate}T${resolvedStart}:00`);
    const parsedEnd = new Date(`${resolvedDate}T${resolvedEnd}:00`);
    if (Number.isNaN(parsedStart.getTime()) || Number.isNaN(parsedEnd.getTime())) {
      return res.status(400).json({ error: "Ongeldige datum of tijdslot." });
    }

    const dupGuard = checkDuplicateSubmissionFlood(
      "belafspraak",
      `${getClientIp(req)}:${rawPhone.replace(/\D/g, "")}:${resolvedDate}`,
      15 * 60 * 1000,
      2
    );
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const db = getDb();
    if (!db.belafspraken) db.belafspraken = [];

    let chosenFractielid = null;
    if (fractielidId) {
      chosenFractielid = (db.fractieleden || []).find((f: any) => String(f.id) === String(fractielidId));
    }
    if (!chosenFractielid && fractielidNaam) {
      const q = String(fractielidNaam).toLowerCase();
      chosenFractielid = (db.fractieleden || []).find(
        (f: any) => q.includes(f.name.toLowerCase()) || f.name.toLowerCase().includes(q)
      );
    }
    if (!chosenFractielid && db.fractieleden && db.fractieleden.length > 0) {
      chosenFractielid = db.fractieleden[0];
    }

    const newBelafspraak = {
      id: `bel-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
      name: rawName.trim(),
      email: cleanEmail,
      phone: rawPhone.trim(),
      fractielidId: chosenFractielid?.id || "1",
      fractielidNaam: chosenFractielid ? `${chosenFractielid.name} — ${chosenFractielid.role}` : "Raadslid",
      linkedUserId: chosenFractielid?.linkedUserId || null,
      linkedUsername: chosenFractielid?.linkedUsername || null,
      datum: resolvedDate,
      startTijd: resolvedStart,
      eindTijd: resolvedEnd,
      startDateTime: parsedStart.toISOString(),
      endDateTime: parsedEnd.toISOString(),
      onderwerp: cleanOnderwerp,
      status: "ingepland",
      notitie: "",
      handledAt: null,
      handledBy: null,
      createdAt: new Date().toISOString(),
    };

    db.belafspraken.unshift(newBelafspraak);
    saveDb(db);

    try {
      notifyRaadslidForBelafspraak(db, newBelafspraak, saveDb).catch((err: any) => {
        console.warn("Fout bij versturen push notificatie voor belafspraak:", err);
      });
    } catch (err: any) {
      console.warn("Fout bij triggeren push notificatie:", err);
    }

    // Return sanitized booking confirmation without internal account references
    const { linkedUserId: _lu, linkedUsername: _lun, ...publicConfirmation } = newBelafspraak;
    res.status(201).json({
      success: true,
      message: "Belafspraak succesvol ingepland! We nemen contact met u op.",
      data: publicConfirmation,
    });
  });

  // Authenticated: Get belafspraken for current logged-in user (or all if admin/secretaris)
  router.get("/api/belafspraken", requireAuth, (req: any, res: any) => {
    try {
      const db = getDb();
      if (checkAndUpdateExpiredBelafspraken(db)) {
        saveDb(db);
      }

      const currentUser = req.user;
      const all = db.belafspraken || [];

      if (isPrivilegedForBelafspraken(currentUser)) {
        return res.json(all);
      }

      const myAppointments = all.filter((b: any) => isAssignedToBelafspraak(db, currentUser, b));
      res.json(myAppointments);
    } catch (err: any) {
      console.error("[API BELAFSPRAKEN ERROR]", err);
      res.status(500).json({ error: "Fout bij ophalen van belafspraken." });
    }
  });

  // Authenticated: Update appointment status — STRICT ownership/RBAC enforcement (prevents IDOR)
  router.patch("/api/belafspraken/:id/status", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const appt = (db.belafspraken || []).find((b: any) => String(b.id) === String(req.params.id));
    if (!appt) return res.status(404).json({ error: "Belafspraak niet gevonden" });

    if (!isPrivilegedForBelafspraken(req.user) && !isAssignedToBelafspraak(db, req.user, appt)) {
      return res.status(403).json({
        error: "Toegang geweigerd: u kunt uitsluitend uw eigen toegewezen belafspraken bijwerken.",
      });
    }

    const { status, notitie } = req.body || {};
    const validStatuses = ["ingepland", "afgehandeld", "nam niet op", "niet afgehandeld"];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({
        error: "Ongeldige status. Kies uit: afgehandeld, nam niet op, niet afgehandeld of ingepland",
      });
    }

    appt.status = status;
    appt.handledAt = new Date().toISOString();
    appt.handledBy = req.user.fullName || req.user.username || "Raadslid";

    if (notitie !== undefined) {
      appt.notitie = String(notitie).slice(0, 2000);
    }

    saveDb(db);
    res.json({
      success: true,
      message: `Status bijgewerkt naar '${status}'`,
      data: appt,
    });
  });

  // Admin & Secretaris: Get all belafspraken with vertical column counts
  router.get("/api/admin/belafspraken", requireAuth, requireSecretaryOrAdmin, (_req: any, res: any) => {
    const db = getDb();
    if (checkAndUpdateExpiredBelafspraken(db)) {
      saveDb(db);
    }

    const all = (db.belafspraken || []).slice().sort((a: any, b: any) => {
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    const counts = {
      total: all.length,
      ingepland: all.filter((b: any) => b.status === "ingepland").length,
      afgehandeld: all.filter((b: any) => b.status === "afgehandeld").length,
      namNietOp: all.filter((b: any) => b.status === "nam niet op").length,
      nietAfgehandeld: all.filter((b: any) => b.status === "niet afgehandeld").length,
    };

    res.json({
      appointments: all,
      counts,
    });
  });

  // Admin & Secretaris: Update any appointment field
  router.patch("/api/admin/belafspraken/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const appt = (db.belafspraken || []).find((b: any) => String(b.id) === String(req.params.id));
    if (!appt) return res.status(404).json({ error: "Belafspraak niet gevonden" });

    const { status, notitie, fractielidId, datum, startTijd, eindTijd } = req.body || {};

    if (status !== undefined) {
      const validStatuses = ["ingepland", "afgehandeld", "nam niet op", "niet afgehandeld"];
      if (!validStatuses.includes(status)) {
        return res.status(400).json({ error: "Ongeldige status opgegeven." });
      }
      appt.status = status;
      appt.handledAt = new Date().toISOString();
      appt.handledBy = req.user.fullName || req.user.username || "Secretaris";
    }
    if (notitie !== undefined) appt.notitie = String(notitie).slice(0, 2000);
    if (fractielidId !== undefined) {
      const fl = (db.fractieleden || []).find((f: any) => String(f.id) === String(fractielidId));
      if (fl) {
        appt.fractielidId = fl.id;
        appt.fractielidNaam = `${fl.name} — ${fl.role}`;
        appt.linkedUserId = fl.linkedUserId || null;
        appt.linkedUsername = fl.linkedUsername || null;
      }
    }
    if (datum !== undefined) {
      if (typeof datum !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(datum.trim())) {
        return res.status(400).json({ error: "Ongeldig datumformaat. Gebruik JJJJ-MM-DD." });
      }
    }
    if (startTijd !== undefined) {
      if (typeof startTijd !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTijd.trim())) {
        return res.status(400).json({ error: "Ongeldige starttijd. Gebruik UU:MM." });
      }
    }
    if (eindTijd !== undefined) {
      if (typeof eindTijd !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(eindTijd.trim())) {
        return res.status(400).json({ error: "Ongeldige eindtijd. Gebruik UU:MM." });
      }
    }

    const nextDatum = datum !== undefined ? datum.trim() : appt.datum;
    const nextStart = startTijd !== undefined ? startTijd.trim() : appt.startTijd;
    const nextEnd = eindTijd !== undefined ? eindTijd.trim() : appt.eindTijd;

    let nextStartIso: string | undefined;
    let nextEndIso: string | undefined;
    if (nextDatum && nextStart) {
      const parsedStart = new Date(`${nextDatum}T${nextStart}:00`);
      if (Number.isNaN(parsedStart.getTime())) {
        return res.status(400).json({ error: "Ongeldige combinatie van datum en starttijd." });
      }
      nextStartIso = parsedStart.toISOString();
    }
    if (nextDatum && nextEnd) {
      const parsedEnd = new Date(`${nextDatum}T${nextEnd}:00`);
      if (Number.isNaN(parsedEnd.getTime())) {
        return res.status(400).json({ error: "Ongeldige combinatie van datum en eindtijd." });
      }
      nextEndIso = parsedEnd.toISOString();
    }

    if (datum !== undefined) appt.datum = nextDatum;
    if (startTijd !== undefined) appt.startTijd = nextStart;
    if (eindTijd !== undefined) appt.eindTijd = nextEnd;
    if (nextStartIso) appt.startDateTime = nextStartIso;
    if (nextEndIso) appt.endDateTime = nextEndIso;

    saveDb(db);
    res.json({ success: true, message: "Belafspraak bijgewerkt", data: appt });
  });

  // Admin & Secretaris: Delete appointment
  router.delete("/api/admin/belafspraken/:id", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const db = getDb();
    db.belafspraken = (db.belafspraken || []).filter((b: any) => String(b.id) !== String(req.params.id));
    saveDb(db);
    res.json({ success: true, message: "Belafspraak verwijderd" });
  });

  // AVG Artikel 17 / Recht op Vergetelheid: Anonymize citizen contact data after completion
  router.post(
    "/api/admin/belafspraken/:id/anonymize",
    requireAuth,
    requireBelafspraakHandlerRole,
    (req: any, res: any) => {
    const currentUser = req.user;
    const db = getDb();
    const appt = (db.belafspraken || []).find((b: any) => String(b.id) === String(req.params.id));
    if (!appt) return res.status(404).json({ error: "Belafspraak niet gevonden" });

    if (!isPrivilegedForBelafspraken(currentUser) && !isAssignedToBelafspraak(db, currentUser, appt)) {
      return res.status(403).json({
        error: "Onvoldoende rechten om deze inwonergegevens te anonimiseren.",
      });
    }

    const result = anonymizeBelafspraakInVault(req.params.id);
    if (!result.success) {
      return res.status(500).json({ error: "Kon inwonerdata niet anonimiseren in de kluis." });
    }

    const refreshedDb = getDb();
    const updated = (refreshedDb.belafspraken || []).find((b: any) => String(b.id) === String(req.params.id));

    res.json({
      success: true,
      message: "Inwonergegevens succesvol geanonimiseerd conform AVG Artikel 17 (Recht op vergetelheid).",
      data: updated || result.data,
    });
  });

  // AVG Data-Retentie: Bulk anonymize appointments older than retention period (default 30 days)
  router.post("/api/admin/belafspraken/bulk-anonymize", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const parsedDays = parseInt(String(req.body?.days ?? "30"), 10);
    const days = Number.isFinite(parsedDays) ? Math.max(1, Math.min(3650, parsedDays)) : 30;
    const result = bulkAnonymizeOldBelafsprakenInVault(days);
    res.json({
      success: true,
      message: `${result.anonymizedCount} afgehandelde belafspraken ouder dan ${days} dagen zijn geanonimiseerd conform AVG.`,
      anonymizedCount: result.anonymizedCount,
    });
  });

  return router;
}
