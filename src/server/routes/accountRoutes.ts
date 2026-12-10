import express from "express";
import bcrypt from "bcryptjs";
import { signSessionToken } from "../middleware/authMiddleware.js";
import {
  isTwoFactorActiveForUser,
  decryptTotpSecret,
  verifyTotpCode,
} from "../twoFactorService.js";

const STRICT_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SAFE_USERNAME_REGEX = /^[a-zA-Z0-9._@-]{3,60}$/;

function isValidEmailFormat(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  return trimmed.length > 3 && trimmed.length <= 254 && STRICT_EMAIL_REGEX.test(trimmed);
}

export interface AccountRouterDeps {
  getDb: () => any;
  saveDb: (db: any) => void;
  saveVaultItem?: (collection: "users", item: any) => void;
  deleteVaultItem?: (collection: "users", id: string) => void;
  getSafeUserWithMembership: (user: any) => any;
  requireAuth: express.RequestHandler;
  loginLimiter?: express.RequestHandler;
  jwtSecret: string;
  setSessionCookie: (res: any, req: any, token: string, rememberMe?: boolean, user?: any) => void;
  clearSessionCookie?: (res: any, req: any) => void;
}

/**
 * Modular Express Router for authenticated member profile management,
 * re-authenticated credential updates (email/password + 2FA), and AVG/GDPR
 * self-service rights (Art. 15, 16, 17, 18, 20 AVG).
 */
export function createAccountRouter(deps: AccountRouterDeps): express.Router {
  const {
    getDb,
    saveDb,
    saveVaultItem,
    deleteVaultItem,
    getSafeUserWithMembership,
    requireAuth,
    loginLimiter,
    jwtSecret,
    setSessionCookie,
    clearSessionCookie,
  } = deps;

  const router = express.Router();
  const rateLimitMiddleware: express.RequestHandler =
    loginLimiter || ((_req: any, _res: any, next: any) => next());

  const persistUser = (db: any, user: any) => {
    if (saveVaultItem) {
      saveVaultItem("users", user);
    } else {
      saveDb(db);
    }
  };

  /**
   * Verifies currentPassword (+ TOTP code when 2FA is active) before allowing
   * sensitive account changes (email/password change or account deletion).
   */
  const verifyCurrentCredentials = async (
    user: any,
    currentPassword: unknown,
    totpCode: unknown
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> => {
    if (typeof currentPassword !== "string" || !currentPassword) {
      return {
        ok: false,
        status: 400,
        error: "Vul uw huidige wachtwoord in om deze beveiligingsactie te bevestigen.",
      };
    }

    const passwordMatches = await bcrypt.compare(currentPassword, String(user.password || ""));
    if (!passwordMatches) {
      return {
        ok: false,
        status: 401,
        error: "Het opgegeven huidige wachtwoord is onjuist.",
      };
    }

    if (isTwoFactorActiveForUser(user)) {
      if (typeof totpCode !== "string" || !totpCode.trim()) {
        return {
          ok: false,
          status: 400,
          error: "Voer uw actuele 6-cijferige Google Authenticator code in ter bevestiging.",
        };
      }
      let secret = "";
      try {
        secret = decryptTotpSecret(user.twoFactorSecret);
      } catch {
        return {
          ok: false,
          status: 500,
          error: "Kon 2FA-configuratie niet valideren. Neem contact op met een beheerder.",
        };
      }
      const totpCheck = verifyTotpCode(secret, totpCode, {
        lastUsedStep: typeof user.twoFactorLastUsedStep === "number" ? user.twoFactorLastUsedStep : undefined,
      });
      if (!totpCheck.valid || typeof totpCheck.matchedStep !== "number") {
        return {
          ok: false,
          status: 401,
          error: totpCheck.replayed
            ? "Deze 6-cijferige code is zojuist al gebruikt. Wacht op de volgende code."
            : "Ongeldige Google Authenticator code.",
        };
      }
      user.twoFactorLastUsedStep = totpCheck.matchedStep;
    }

    return { ok: true };
  };

  router.get("/api/me", requireAuth, (req: any, res: any) => {
    const safeUser = getSafeUserWithMembership(req.user);
    res.status(200).json({ user: safeUser });
  });

  // Member Newsletter Preferences Toggle (never leaks 2FA fields; email changes require /api/me/security/credentials)
  router.patch("/api/me/newsletter", requireAuth, (req: any, res: any) => {
    const { newsletterSubscribed, email } = req.body || {};
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    // Prevent unconfirmed account email changes via the newsletter endpoint
    if (email !== undefined) {
      if (typeof email !== "string") {
        return res.status(400).json({ error: "Ongeldig e-mailadres." });
      }
      const trimmedEmail = email.trim();
      const currentEmail = String(user.email || "").trim();
      if (trimmedEmail.toLowerCase() !== currentEmail.toLowerCase()) {
        return res.status(400).json({
          error:
            "Het wijzigen van uw account-e-mailadres vereist herbevestiging met uw wachtwoord via /api/me/security/credentials.",
          code: "REAUTH_REQUIRED",
        });
      }
    }

    if (typeof newsletterSubscribed === "boolean") {
      user.newsletterSubscribed = newsletterSubscribed;
    }
    persistUser(db, user);

    res.status(200).json({
      message: user.newsletterSubscribed
        ? "U ontvangt voortaan onze nieuwsbrief."
        : "U bent afgemeld voor de nieuwsbrief.",
      user: getSafeUserWithMembership(user),
    });
  });

  // Member Registration Profile Update (strictly validated; email/password changes blocked here -> use /api/me/security/credentials)
  router.put("/api/me/profile", requireAuth, async (req: any, res: any) => {
    const { salutation, fullName, email, address, city, username, password, remarks, directDebit } = req.body || {};
    const db = getDb();
    const userIndex = db.users.findIndex((u: any) => u.id === req.user.id);
    if (userIndex === -1) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    const existingUser = db.users[userIndex];

    // Block silent account-takeover mutations on /api/me/profile
    if (password !== undefined && password !== null && String(password).trim().length > 0) {
      return res.status(400).json({
        error:
          "Wachtwoord wijzigen vereist herbevestiging met uw huidige wachtwoord (en 2FA indien actief) via /api/me/security/credentials.",
        code: "REAUTH_REQUIRED",
      });
    }

    if (email !== undefined) {
      if (typeof email !== "string") {
        return res.status(400).json({ error: "Ongeldig e-mailadres." });
      }
      const trimmedEmail = email.trim();
      const currentEmail = String(existingUser.email || "").trim();
      if (trimmedEmail.toLowerCase() !== currentEmail.toLowerCase()) {
        return res.status(400).json({
          error:
            "E-mailadres wijzigen vereist herbevestiging met uw huidige wachtwoord (en 2FA indien actief) via /api/me/security/credentials.",
          code: "REAUTH_REQUIRED",
        });
      }
    }

    // Strict input type and length validation
    if (salutation !== undefined) {
      if (typeof salutation !== "string" || salutation.trim().length > 32) {
        return res.status(400).json({ error: "Aanhef is ongeldig (maximaal 32 tekens)." });
      }
    }
    if (fullName !== undefined) {
      if (typeof fullName !== "string" || !fullName.trim() || fullName.trim().length > 120) {
        return res.status(400).json({ error: "Volledige naam is verplicht (maximaal 120 tekens)." });
      }
    }
    if (address !== undefined) {
      if (typeof address !== "string" || address.trim().length > 160) {
        return res.status(400).json({ error: "Adres mag maximaal 160 tekens bevatten." });
      }
    }
    if (city !== undefined) {
      if (typeof city !== "string" || city.trim().length > 80) {
        return res.status(400).json({ error: "Woonplaats mag maximaal 80 tekens bevatten." });
      }
    }
    if (remarks !== undefined) {
      if (typeof remarks !== "string" || remarks.length > 1000) {
        return res.status(400).json({ error: "Opmerkingen mogen maximaal 1000 tekens bevatten." });
      }
    }

    // Check if username changed, validate format & uniqueness
    if (username !== undefined) {
      if (typeof username !== "string") {
        return res.status(400).json({ error: "Ongeldige gebruikersnaam." });
      }
      const trimmedUsername = username.trim();
      if (!SAFE_USERNAME_REGEX.test(trimmedUsername)) {
        return res.status(400).json({
          error: "Gebruikersnaam moet 3 tot 60 tekens lang zijn (alleen letters, cijfers, ., _, @ en -).",
        });
      }
      if (trimmedUsername !== existingUser.username) {
        const conflict = db.users.find(
          (u: any) =>
            String(u.username || "").toLowerCase() === trimmedUsername.toLowerCase() &&
            u.id !== existingUser.id
        );
        if (conflict) {
          return res.status(400).json({ error: "Deze gebruikersnaam is al in gebruik door een ander lid." });
        }
        existingUser.username = trimmedUsername;
      }
    }

    if (salutation !== undefined) existingUser.salutation = salutation.trim();
    if (fullName !== undefined) existingUser.fullName = fullName.trim();
    if (address !== undefined) existingUser.address = address.trim();
    if (city !== undefined) existingUser.city = city.trim();
    if (remarks !== undefined) existingUser.remarks = remarks.trim();
    if (directDebit !== undefined) existingUser.directDebit = Boolean(directDebit);

    persistUser(db, existingUser);

    const token = signSessionToken(existingUser, jwtSecret, false);
    const safeUser = getSafeUserWithMembership(existingUser);
    setSessionCookie(res, req, token, false, existingUser);

    res.status(200).json({
      message: "Uw gegevens zijn succesvol bijgewerkt!",
      user: safeUser,
      token,
    });
  });

  // Dedicated Re-Authenticated Security Credentials Endpoint (Email & Password change + tokenVersion rotation)
  router.post("/api/me/security/credentials", rateLimitMiddleware, requireAuth, async (req: any, res: any) => {
    const { currentPassword, totpCode, newEmail, newPassword } = req.body || {};
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const wantsEmailChange =
      typeof newEmail === "string" &&
      newEmail.trim().length > 0 &&
      newEmail.trim().toLowerCase() !== String(user.email || "").trim().toLowerCase();
    const wantsPasswordChange = typeof newPassword === "string" && newPassword.trim().length > 0;

    if (!wantsEmailChange && !wantsPasswordChange) {
      return res.status(400).json({
        error: "Geef een nieuw e-mailadres of een nieuw wachtwoord op om te wijzigen.",
      });
    }

    if (wantsEmailChange) {
      if (!isValidEmailFormat(newEmail)) {
        return res.status(400).json({ error: "Voer een geldig nieuw e-mailadres in." });
      }
      const normalizedNewEmail = newEmail.trim().toLowerCase();
      const duplicateEmail = db.users.find(
        (u: any) =>
          u.id !== user.id &&
          (String(u.email || "").trim().toLowerCase() === normalizedNewEmail ||
            String(u.username || "").trim().toLowerCase() === normalizedNewEmail)
      );
      if (duplicateEmail) {
        return res.status(400).json({ error: "Dit e-mailadres is al gekoppeld aan een ander account." });
      }
    }

    if (wantsPasswordChange) {
      const trimmedNewPassword = newPassword.trim();
      if (trimmedNewPassword.length < 12) {
        return res.status(400).json({
          error: "Het nieuwe wachtwoord moet minimaal 12 tekens lang zijn.",
        });
      }
      if (trimmedNewPassword.length > 128) {
        return res.status(400).json({
          error: "Het nieuwe wachtwoord mag maximaal 128 tekens lang zijn.",
        });
      }
    }

    const authCheck = await verifyCurrentCredentials(user, currentPassword, totpCode);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({ error: authCheck.error });
    }

    if (wantsEmailChange) {
      user.email = newEmail.trim();
    }
    if (wantsPasswordChange) {
      user.password = await bcrypt.hash(newPassword.trim(), 12);
    }

    // Invalidate all older sessions across other devices
    user.tokenVersion = Number(user.tokenVersion || 1) + 1;
    persistUser(db, user);

    const token = signSessionToken(user, jwtSecret, false);
    const safeUser = getSafeUserWithMembership(user);
    setSessionCookie(res, req, token, false, user);

    return res.status(200).json({
      success: true,
      message:
        wantsPasswordChange && wantsEmailChange
          ? "Uw e-mailadres en wachtwoord zijn gewijzigd. Alle eerdere sessies op andere apparaten zijn direct beëindigd."
          : wantsPasswordChange
            ? "Uw wachtwoord is gewijzigd. Alle eerdere sessies op andere apparaten zijn direct beëindigd."
            : "Uw e-mailadres is veilig bijgewerkt.",
      user: safeUser,
      token,
    });
  });

  // Member Self-Deletion of Account (requires currentPassword + 2FA if enabled, and clears HttpOnly session cookie)
  router.delete("/api/me/account", rateLimitMiddleware, requireAuth, async (req: any, res: any) => {
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.user.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    // Protect primary root admin account
    if (user.username === "admin") {
      return res.status(403).json({ error: "Het hoofdbeheerdersaccount 'admin' kan niet worden verwijderd." });
    }

    const { currentPassword, totpCode } = req.body || {};
    const authCheck = await verifyCurrentCredentials(user, currentPassword, totpCode);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({ error: authCheck.error });
    }

    // Remove from db.users
    db.users = db.users.filter((u: any) => u.id !== req.user.id);

    // Remove user ID from all event attendees
    let eventsChanged = false;
    if (Array.isArray(db.events)) {
      db.events.forEach((ev: any) => {
        if (Array.isArray(ev.attendees)) {
          const before = ev.attendees.length;
          ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(req.user.id));
          if (ev.attendees.length !== before) eventsChanged = true;
        }
      });
    }

    if (deleteVaultItem) {
      deleteVaultItem("users", user.id);
      if (eventsChanged) saveDb(db);
    } else {
      saveDb(db);
    }

    clearSessionCookie?.(res, req);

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
        accessibleDocumentsCount: accessibleDocsCount,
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
    const { restricted, reason } = req.body || {};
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

    persistUser(db, user);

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
    const { clearRemarks, clearEventHistory, unsubscribeNewsletter } = req.body || {};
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

    let eventsChanged = false;
    if (clearEventHistory && Array.isArray(db.events)) {
      let removedCount = 0;
      db.events.forEach((ev: any) => {
        if (Array.isArray(ev.attendees) && ev.attendees.map(String).includes(String(user.id))) {
          ev.attendees = ev.attendees.filter((uid: string) => String(uid) !== String(user.id));
          removedCount++;
          eventsChanged = true;
        }
      });
      clearedItems.push(`${removedCount} bijeenkomst-aanmelding(en)`);
    }

    persistUser(db, user);
    if (eventsChanged) saveDb(db);

    const safeUser = getSafeUserWithMembership(user);
    res.status(200).json({
      success: true,
      message: `Niet-essentiële gegevens succesvol gewist: ${clearedItems.join(", ") || "geen wijzigingen"}.`,
      user: safeUser,
    });
  });

  return router;
}
