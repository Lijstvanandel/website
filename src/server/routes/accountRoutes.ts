import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

export interface AccountRouterDeps {
  getDb: () => any;
  saveDb: (db: any) => void;
  getSafeUserWithMembership: (user: any) => any;
  requireAuth: express.RequestHandler;
  jwtSecret: string;
  setSessionCookie: (res: any, req: any, token: string, rememberMe?: boolean) => void;
}

/**
 * Modular Express Router for authenticated member profile management & AVG/GDPR
 * self-service rights (Art. 15, 16, 17, 18, 20 AVG).
 */
export function createAccountRouter(deps: AccountRouterDeps): express.Router {
  const {
    getDb,
    saveDb,
    getSafeUserWithMembership,
    requireAuth,
    jwtSecret,
    setSessionCookie,
  } = deps;

  const router = express.Router();

  router.get("/api/me", requireAuth, (req: any, res: any) => {
    const safeUser = getSafeUserWithMembership(req.user);
    res.status(200).json({ user: safeUser });
  });

  // Member Newsletter Preferences Toggle & Email update
  router.patch("/api/me/newsletter", requireAuth, (req: any, res: any) => {
    const { newsletterSubscribed, email } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    if (typeof newsletterSubscribed === "boolean") {
      user.newsletterSubscribed = newsletterSubscribed;
    }
    if (typeof email === "string") {
      user.email = email.trim();
    }
    saveDb(db);
    const { password: _password, ...userProfile } = user;
    res.status(200).json({
      message: user.newsletterSubscribed
        ? "U ontvangt voortaan onze nieuwsbrief."
        : "U bent afgemeld voor de nieuwsbrief.",
      user: userProfile,
    });
  });

  // Member Registration Profile Update (Edit profile data)
  router.put("/api/me/profile", requireAuth, async (req: any, res: any) => {
    const { salutation, fullName, email, address, city, username, password, remarks, directDebit } = req.body;
    const db = getDb();
    const userIndex = db.users.findIndex((u: any) => u.id === req.user.id);
    if (userIndex === -1) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    const existingUser = db.users[userIndex];

    // Check if username changed and is already taken
    if (username && username.trim() !== existingUser.username) {
      const trimmedUsername = username.trim();
      const conflict = db.users.find(
        (u: any) => u.username.toLowerCase() === trimmedUsername.toLowerCase() && u.id !== existingUser.id
      );
      if (conflict) {
        return res.status(400).json({ error: "Deze gebruikersnaam is al in gebruik door een ander lid." });
      }
      existingUser.username = trimmedUsername;
    }

    if (salutation !== undefined) existingUser.salutation = salutation;
    if (fullName !== undefined && fullName.trim()) existingUser.fullName = fullName.trim();
    if (email !== undefined) existingUser.email = email.trim();
    if (address !== undefined) existingUser.address = address.trim();
    if (city !== undefined) existingUser.city = city.trim();
    if (remarks !== undefined) existingUser.remarks = remarks;
    if (directDebit !== undefined) existingUser.directDebit = Boolean(directDebit);

    if (password && typeof password === "string" && password.trim().length > 0) {
      if (password.trim().length < 6) {
        return res.status(400).json({ error: "Het nieuwe wachtwoord moet minimaal 6 tekens bevatten." });
      }
      existingUser.password = await bcrypt.hash(password.trim(), 10);
    }

    saveDb(db);

    const token = jwt.sign({ id: existingUser.id, username: existingUser.username }, jwtSecret, { expiresIn: "30d" });
    const safeUser = getSafeUserWithMembership(existingUser);
    setSessionCookie(res, req, token, true);

    res.status(200).json({
      message: "Uw gegevens zijn succesvol bijgewerkt!",
      user: safeUser,
      token,
    });
  });

  // Member Self-Deletion of Account
  router.delete("/api/me/account", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    // Protect primary root admin account
    if (user.username === "admin") {
      return res.status(403).json({ error: "Het hoofdbeheerdersaccount 'admin' kan niet worden verwijderd." });
    }

    // Remove from db.users
    db.users = db.users.filter((u: any) => u.id !== req.user.id);

    // Remove user ID from all event attendees
    if (Array.isArray(db.events)) {
      db.events.forEach((ev: any) => {
        if (Array.isArray(ev.attendees)) {
          ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(req.user.id));
        }
      });
    }

    saveDb(db);

    res.json({
      success: true,
      message: "Uw account is definitief verwijderd. Al uw gegevens zijn gewist.",
    });
  });

  // =========================================================================
  // AVG / GDPR DYNAMISCHE ZELFSERVICE ENDPOINTS (ART. 15, 16, 17, 18, 20 AVG)
  // =========================================================================

  // 1 & 5. Recht op Inzage & Dataportabiliteit (Dynamische Export in JSON of CSV)
  router.get("/api/me/gdpr/export", requireAuth, (req: any, res: any) => {
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const safeUser = getSafeUserWithMembership(user);

    // Attending events for this member
    const userEvents = (db.events || [])
      .filter((ev: any) => Array.isArray(ev.attendees) && ev.attendees.map(String).includes(String(user.id)))
      .map((ev: any) => ({
        id: ev.id,
        title: ev.title,
        date: ev.date,
        time: ev.time || "Niet gespecificeerd",
        location: ev.location || ev.address || "Steenwijkerland",
        status: ev.isCancelled ? "Geannuleerd" : "Aangemeld",
      }));

    // Member documents accessible
    const accessibleDocsCount = (db.documents || []).filter((d: any) => {
      if (d.category === "Juridisch & Privacy" || d.isPublic) return true;
      if (safeUser.isFullMember || safeUser.isLid) return true;
      return false;
    }).length;

    const exportPayload = {
      meta: {
        exportTitle: "Persoonsgegevens Dossier (AVG / GDPR)",
        exportTimestamp: new Date().toISOString(),
        formatVersion: "AVG-GDPR-Art15-Art20-v1",
        legalBasis: "Algemene Verordening Gegevensbescherming (EU) 2016/679",
        dataController: {
          name: "Onafhankelijk Steenwijkerland (OSL)",
          legalForm: "Politieke partij / kiesvereniging Gemeente Steenwijkerland",
          contactEmail: "privacy@onafhankelijksteenwijkerland.nl",
          website: "https://onafhankelijksteenwijkerland.nl",
          dpoOfficer: "Functionaris Gegevensbescherming Onafhankelijk Steenwijkerland",
        },
      },
      dataSubject: {
        id: user.id,
        username: user.username,
        salutation: user.salutation || "Niet opgegeven",
        fullName: user.fullName || "",
        email: safeUser.email,
        address: user.address || "Niet opgegeven",
        city: user.city || "Steenwijkerland",
        role: user.role || "lid",
        createdAt: user.createdAt || "2024-01-01T00:00:00.000Z",
        remarks: user.remarks || "",
      },
      membershipAndFinance: {
        isLid: Boolean(safeUser.isLid),
        isFullMember: Boolean(safeUser.isFullMember),
        membershipState: safeUser.membershipState,
        billingStatus: safeUser.billingStatus,
        directDebitConsent: Boolean(user.directDebit),
        paidAmount: user.paidAmount || 0,
        paidUntil: user.paidUntil || null,
        statutoryRetentionNotice:
          "Financiële bijdragen vallen onder de wettelijke fiscale bewaarplicht van 7 jaar conform de Algemene wet inzake rijksbelastingen.",
      },
      preferencesAndConsents: {
        newsletterSubscribed: Boolean(safeUser.newsletterSubscribed),
        processingRestricted: Boolean(user.processingRestricted),
        processingRestrictedAt: user.processingRestrictedAt || null,
        restrictionReason: user.restrictionReason || null,
        agreedToPrivacyPolicy: true,
        agreedToTerms: true,
        agreedToProcessingRegulations: true,
      },
      securityAndAccount: {
        authenticationMethod: "Wachtwoord beveiligd (bcrypt gezouten hash, niet leesbaar voor beheerders)",
        twoFactorConfigured: Boolean(user.twoFactorEnabled),
        accountStatus: user.isActive !== false ? "Actief" : "Inactief",
      },
      activityAndEvents: {
        totalEventsRegistered: userEvents.length,
        events: userEvents,
        accessibleDocumentsCount,
      },
    };

    // Check if CSV format requested
    if (req.query.format === "csv") {
      const csvRows = [
        ["Categorie", "Veld", "Waarde"],
        ["Identificatie", "Gebruikers-ID", user.id],
        ["Identificatie", "Gebruikersnaam", user.username],
        ["Identificatie", "Aanhef", user.salutation || ""],
        ["Identificatie", "Volledige naam", user.fullName || ""],
        ["Identificatie", "E-mailadres", safeUser.email],
        ["Identificatie", "Adres", user.address || ""],
        ["Identificatie", "Woonplaats", user.city || ""],
        ["Identificatie", "Rol", user.role || "lid"],
        ["Identificatie", "Account aangemaakt op", user.createdAt || ""],
        ["Lidmaatschap", "Is volwaardig lid", safeUser.isFullMember ? "Ja" : "Nee"],
        ["Lidmaatschap", "Lidmaatschapsstatus", safeUser.membershipState || "active"],
        ["Lidmaatschap", "Facturatiestatus", safeUser.billingStatus || "paid"],
        ["Lidmaatschap", "Automatische incasso", user.directDebit ? "Toegestaan" : "Nee"],
        ["Voorkeuren", "Nieuwsbrief actief", safeUser.newsletterSubscribed ? "Ja" : "Nee"],
        ["Voorkeuren", "Verwerking beperkt (opschorting)", user.processingRestricted ? "Ja" : "Nee"],
        ["Voorkeuren", "Reden opschorting", user.restrictionReason || "Geen"],
        ["Voorkeuren", "Datum opschorting", user.processingRestrictedAt || ""],
        ["Activiteit", "Aantal geregistreerde evenementen", String(userEvents.length)],
        ...userEvents.map((e: any, idx: number) => ["Evenement " + (idx + 1), `${e.title} (${e.date})`, e.location]),
      ];

      const csvContent =
        "\uFEFF" +
        csvRows
          .map((row) => row.map((val) => `"${String(val).replace(/"/g, '""')}"`).join(";"))
          .join("\r\n");

      const safeFilename = String(user.username || "lid").replace(/[^a-zA-Z0-9._-]/g, "_");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="osl-avg-export-${safeFilename}.csv"`);
      return res.status(200).send(csvContent);
    }

    res.status(200).json(exportPayload);
  });

  // 4. Recht op Beperking van de Verwerking (Tijdelijk opschorten van verwerking)
  router.patch("/api/me/gdpr/restriction", requireAuth, (req: any, res: any) => {
    const { restricted, reason } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const isRestricted = Boolean(restricted);
    user.processingRestricted = isRestricted;
    user.processingRestrictedAt = isRestricted ? new Date().toISOString() : null;
    user.restrictionReason = isRestricted
      ? reason
        ? String(reason).trim().slice(0, 500)
        : "Verzoek lid tot tijdelijke beperking verwerking"
      : null;

    if (isRestricted) {
      // Direct halt newsletter mailings during restriction
      user.newsletterSubscribed = false;
    }

    saveDb(db);

    const safeUser = getSafeUserWithMembership(user);
    res.status(200).json({
      success: true,
      message: isRestricted
        ? "De verwerking van uw gegevens is tijdelijk opgeschort conform art. 18 AVG. Automatische communicatie is gepauzeerd."
        : "De beperking van de verwerking is opgeheven. Uw gegevens worden weer normaal verwerkt.",
      user: safeUser,
    });
  });

  // 3. Recht op Gegevenswissing - Selectieve opschoning van niet-essentiële gegevens
  router.post("/api/me/gdpr/erasure/selective", requireAuth, (req: any, res: any) => {
    const { clearRemarks, clearEventHistory, unsubscribeNewsletter } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const clearedItems: string[] = [];

    if (clearRemarks) {
      user.remarks = "";
      clearedItems.push("persoonlijke opmerkingen/interesses");
    }

    if (unsubscribeNewsletter) {
      user.newsletterSubscribed = false;
      clearedItems.push("nieuwsbriefinschrijving");
    }

    if (clearEventHistory && Array.isArray(db.events)) {
      let removedCount = 0;
      db.events.forEach((ev: any) => {
        if (Array.isArray(ev.attendees) && ev.attendees.map(String).includes(String(user.id))) {
          ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(user.id));
          removedCount++;
        }
      });
      clearedItems.push(`${removedCount} bijeenkomst-aanmelding(en)`);
    }

    saveDb(db);

    const safeUser = getSafeUserWithMembership(user);
    res.status(200).json({
      success: true,
      message: `Niet-essentiële gegevens succesvol gewist: ${clearedItems.join(", ") || "geen wijzigingen"}.`,
      user: safeUser,
    });
  });

  return router;
}
