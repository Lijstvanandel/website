import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import {
  getClientIp,
  countUrlsInText,
  verifyAntiSpamSubmission,
  isValidEmailStrict,
  isValidPhoneStrict,
  checkDuplicateSubmissionFlood,
} from "../antiSpamService.js";
import {
  setSessionCookie,
  clearSessionCookie,
  signSessionToken,
} from "../middleware/authMiddleware.js";
import {
  isRoleEligibleForTwoFactor,
  isTwoFactorActiveForUser,
  createLoginTwoFactorChallenge,
} from "../twoFactorService.js";
import {
  DEFAULT_LOGIN_BENEFITS,
  DEFAULT_LOGIN_SETTINGS,
  PRESET_LOGIN_IMAGES,
} from "../../data/loginBenefits.js";
import { saveVaultItem, deleteVaultItem } from "../sqliteDatabase.js";
import { validateUploadedFileOnDisk, resolveSafePublicUploadPath } from "../uploadValidation.js";
import type { ServerRouteContext } from "../serverContext.js";
import { getEffectivePartySettings } from "../partySettingsService.js";
import { isPubliclyKnownPassword } from "../publicPasswords.js";

const ALLOWED_USER_ROLES = new Set([
  "member",
  "lid",
  "vrijwilliger",
  "fractielid",
  "raadslid",
  "secretaris",
  "penningmeester",
  "voorzitter",
  "bestuur",
  "key-user",
  "admin",
]);

function escapeHtmlBasic(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createAuthUsersRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    jwtSecret: JWT_SECRET,
    getStripe,
    getEmailTransporter,
    resolveRequestOrigin,
    sendTransactionalEmail,
    upload,
    mirrorUploadToDist,
    requireAuth,
    requireAdmin,
    requireTreasurerOrAdmin,
    requireSecretaryOrAdmin,
    requireBoardOrAdmin,
    requireKeyUserOrAdmin,
    requireNewsletterEnabled,
    loginLimiter,
    forgotPasswordLimiter,
    registerLimiter,
    getSafeUserWithMembership,
  } = ctx;

  // Auth Routes
  router.post("/api/register", registerLimiter, async (req, res) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const {
      salutation,
      fullName,
      address,
      city,
      username,
      email,
      password,
      remarks,
      directDebit,
      newsletterSubscribed,
      portalMode,
    } = req.body || {};

    if (typeof username !== "string" || username.trim().length < 2 || username.trim().length > 100) {
      return res.status(400).json({ error: "Gebruikersnaam moet tussen de 2 en 100 tekens zijn." });
    }
    if (typeof password !== "string" || password.trim().length < 12 || password.length > 128) {
      return res.status(400).json({ error: "Wachtwoord moet tussen de 12 en 128 tekens zijn." });
    }
    if (typeof fullName !== "string" || fullName.trim().length < 2 || fullName.trim().length > 150) {
      return res.status(400).json({ error: "Vul een geldige volledige naam in (2 tot 150 tekens)." });
    }

    const cleanUsername = username.trim();
    const cleanFullName = fullName.trim();
    const resolvedEmail = (email && typeof email === "string")
      ? email.trim()
      : (cleanUsername.includes("@") ? cleanUsername : "");

    if (resolvedEmail && !isValidEmailStrict(resolvedEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const cleanRemarks = typeof remarks === "string" ? remarks.trim().slice(0, 2000) : "";
    if (countUrlsInText(cleanRemarks) > 2) {
      return res.status(400).json({ error: "Opmerkingen mogen maximaal 2 weblinks bevatten." });
    }

    const dupGuard = checkDuplicateSubmissionFlood("register", `${getClientIp(req)}:${cleanUsername}`, 10 * 60 * 1000, 3);
    if (!dupGuard.ok) {
      return res.status(429).json({ error: dupGuard.error, code: "DUPLICATE_FLOOD" });
    }

    const isPortalReg = Boolean(portalMode);
    const db = getDb();
    if (db.users.find((u: any) => (u.username || "").toLowerCase() === cleanUsername.toLowerCase())) {
      return res.status(400).json({ error: "Gebruikersnaam is al in gebruik." });
    }
    const hashedPassword = await bcrypt.hash(password, 12);
    const isFirstUser = db.users.length === 0;
    const configuredBootstrapSecret = (process.env.ADMIN_BOOTSTRAP_SECRET || "").trim();
    const suppliedBootstrapSecret =
      typeof req.body?.adminBootstrapSecret === "string"
        ? req.body.adminBootstrapSecret.trim()
        : typeof req.headers["x-admin-bootstrap-secret"] === "string"
          ? req.headers["x-admin-bootstrap-secret"].trim()
          : "";
    // Never auto-escalate the first user to admin on an empty DB without an explicit ADMIN_BOOTSTRAP_SECRET
    const isAdminUser =
      isFirstUser &&
      configuredBootstrapSecret.length >= 16 &&
      suppliedBootstrapSecret.length > 0 &&
      timingSafeStringEqual(configuredBootstrapSecret, suppliedBootstrapSecret);

    const activeParty = getEffectivePartySettings();
    const activePartyLabel = activeParty.partyShortName
      ? `${activeParty.partyName} (${activeParty.partyShortName})`
      : activeParty.partyName;
    const assignedMunicipality = (activeParty.municipalityName || "gemeente").toLowerCase().trim();

    const settings = db.membershipSettings || {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      interval: "year",
      productName: `Lidmaatschap ${activeParty.partyName} (1 jaar)`,
      description: `Jaarlijkse partijcontributie voor leden van ${activePartyLabel}`,
      requirePaymentAtRegistration: true,
    };

    const initialBillingStatus = isAdminUser
      ? 'exempt'
      : (settings.enabled && settings.requirePaymentAtRegistration ? 'pending' : 'paid');

    const newUser: any = {
      id: crypto.randomUUID(),
      salutation: typeof salutation === "string" ? salutation.trim().slice(0, 30) : "",
      fullName: cleanFullName,
      address: typeof address === "string" ? address.trim().slice(0, 200) : "",
      city: typeof city === "string" ? city.trim().slice(0, 100) : "",
      username: cleanUsername,
      email: resolvedEmail,
      password: hashedPassword,
      remarks: cleanRemarks,
      directDebit: Boolean(directDebit),
      newsletterSubscribed: newsletterSubscribed !== undefined ? Boolean(newsletterSubscribed) : true,
      role: isAdminUser ? 'admin' : 'member',
      isActive: isPortalReg ? false : true,
      portalApproved: isPortalReg ? false : true,
      isPortalUser: isPortalReg,
      municipality: assignedMunicipality,
      billingStatus: initialBillingStatus,
      paidAmount: initialBillingStatus === 'paid' ? Number(settings.amount) || 12 : 0,
      paidAt: initialBillingStatus === 'paid' ? new Date().toISOString() : null,
      paidUntil: initialBillingStatus === 'paid' ? new Date(Date.now() + 365*24*60*60*1000).toISOString() : null,
      stripeCustomerId: null,
      stripeSessionId: null,
      createdAt: new Date().toISOString()
    };

    let checkoutUrl: string | null = null;
    let sessionId: string | null = null;

    if (!isPortalReg && settings.enabled && settings.requirePaymentAtRegistration && !isAdminUser) {
      const stripe = getStripe();
      const origin = resolveRequestOrigin(req);

      if (stripe) {
        try {
          const session = await stripe.checkout.sessions.create({
            line_items: [
              {
                price_data: {
                  currency: (settings.currency || "eur").toLowerCase(),
                  product_data: {
                    name: settings.productName || `Lidmaatschap ${activeParty.partyName} (1 jaar)`,
                    description: settings.description || `Jaarlijkse lidmaatschapscontributie voor ${fullName || username}`,
                  },
                  unit_amount: Math.round((Number(settings.amount) || 12) * 100),
                },
                quantity: 1,
              },
            ],
            mode: "payment",
            customer_email: resolvedEmail && resolvedEmail.includes("@") ? resolvedEmail : undefined,
            client_reference_id: newUser.id,
            metadata: {
              userId: newUser.id,
              username: newUser.username,
              type: "membership_registration",
            },
            success_url: `${origin}/registreren?payment_success=true&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}/registreren?payment_cancelled=true`,
          });

          checkoutUrl = session.url;
          sessionId = session.id;
          newUser.stripeSessionId = session.id;
        } catch (stripeErr: any) {
          console.error("Fout bij aanmaken Stripe checkout sessie:", stripeErr?.message || stripeErr);
          // Never auto-approve unpaid registrations on Stripe failure; account remains pending_payment
          checkoutUrl = null;
          sessionId = null;
        }
      } else if (process.env.NODE_ENV !== "production") {
        // Development-only simulation fallback with unguessable random token when STRIPE_SECRET_KEY is not set
        sessionId = `sim_session_${crypto.randomBytes(16).toString("hex")}`;
        newUser.stripeSessionId = sessionId;
        checkoutUrl = `/registreren?payment_success=true&session_id=${sessionId}&simulated=true`;
      }
    }

    db.users.push(newUser);
    saveVaultItem("users", newUser);

    const safeUser = getSafeUserWithMembership(newUser);

    if (isPortalReg) {
      return res.status(201).json({
        message: "in afwachting van goedkeuring. De beheerder is op de hoogte.",
        pendingApproval: true,
        user: safeUser
      });
    }

    res.status(201).json({ 
      message: "Registratie succesvol", 
      user: safeUser,
      checkoutUrl,
      sessionId
    });
  });

  const handleLoginLogic = async (req: any, res: any) => {
    // Anti-spam / CAPTCHA / PoW verificatie VOOR bcrypt.compare zodat aanvallers geen CPU kunnen uitputten
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { username, password, rememberMe } = req.body || {};
    if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
      return res.status(400).json({ error: "Gebruikersnaam of e-mailadres en wachtwoord zijn verplicht." });
    }
    if (username.length > 150 || password.length > 200) {
      return res.status(400).json({ error: "Ongeldige lengte van inloggegevens." });
    }

    const identifier = username.trim().toLowerCase();
    const db = getDb();
    const user = db.users.find((u: any) => {
      const uName = (u.username || "").toLowerCase();
      const uEmail = (u.email || "").toLowerCase();
      return uName === identifier || uEmail === identifier;
    });

    // Check of het account tijdelijk vergrendeld is wegens te veel mislukte inlogpogingen
    if (user && user.lockoutUntil && Date.now() < user.lockoutUntil) {
      const remainingMinutes = Math.max(1, Math.ceil((user.lockoutUntil - Date.now()) / 60000));
      return res.status(429).json({
        error: `Dit account is tijdelijk vergrendeld vanwege te veel opeenvolgende mislukte inlogpogingen. Probeer het over ${remainingMinutes} minuten opnieuw.`,
        code: "ACCOUNT_LOCKED"
      });
    }

    if (!user) {
      // Dummy bcrypt vergelijking om timing attacks (user enumeration) te neutraliseren
      await bcrypt.compare(String(password), "$2a$10$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuu").catch(() => {});
      return res.status(401).json({ error: "Ongeldige inloggegevens" });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      const MAX_ATTEMPTS = 5;
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      
      if (user.failedLoginAttempts >= MAX_ATTEMPTS) {
        user.lockoutUntil = Date.now() + 15 * 60 * 1000; // 15 minuten blokkade
        saveVaultItem("users", user);
        return res.status(429).json({
          error: "Dit account is voor 15 minuten vergrendeld wegens 5 opeenvolgende onjuiste inlogpogingen.",
          code: "ACCOUNT_LOCKED"
        });
      }

      saveVaultItem("users", user);
      const remainingAttempts = MAX_ATTEMPTS - user.failedLoginAttempts;
      return res.status(401).json({ 
        error: `Ongeldige inloggegevens. Let op: na nog ${remainingAttempts} mislukte ${remainingAttempts === 1 ? "poging" : "pogingen"} wordt dit account tijdelijk vergrendeld.` 
      });
    }

    // Succesvolle inlog: reset eventuele eerdere gefaalde pogingen en lockout
    if (user.failedLoginAttempts || user.lockoutUntil) {
      user.failedLoginAttempts = 0;
      delete user.lockoutUntil;
      saveVaultItem("users", user);
    }

    // Approval & active status check for accounts awaiting activation or deactivated
    const isPrivileged = user.role === "admin" || user.role === "key-user" || user.role === "voorzitter";
    if (user.portalApproved === false && !isPrivileged) {
      return res.status(403).json({
        error: "in afwachting van goedkeuring. De beheerder is op de hoogte.",
        pendingApproval: true
      });
    }
    if (user.isActive === false) {
      return res.status(403).json({
        error: "Dit account is gedeactiveerd. Neem contact op met het bestuur.",
        code: "ACCOUNT_DISABLED"
      });
    }

    // Standaardwachtwoorden uit de openbare broncode geven nooit toegang, ook niet bij bestaande accounts
    if (isPubliclyKnownPassword(password)) {
      console.warn(`[SECURITY] Inlog geweigerd voor ${user.username}: account gebruikt nog een openbaar standaardwachtwoord.`);
      return res.status(403).json({
        error: "Dit account gebruikt nog een standaardwachtwoord dat openbaar bekend is. Kies een nieuw wachtwoord via 'Wachtwoord vergeten' of vraag de beheerder om er een in te stellen.",
        code: "DEFAULT_PASSWORD_BLOCKED"
      });
    }

    // Optionele 2FA (Google Authenticator) controle voor niet-leden die 2FA hebben ingeschakeld
    if (isTwoFactorActiveForUser(user)) {
      const challenge = createLoginTwoFactorChallenge({
        userId: user.id,
        username: user.username,
        rememberMe: rememberMe !== false,
      });
      return res.status(200).json({
        requiresTwoFactor: true,
        challengeToken: challenge.challengeToken,
        twoFactorMethod: "totp",
        expiresInSeconds: 300,
        accountLabel: user.email || user.username,
        message: "Voer de 6-cijferige code uit Google Authenticator in om het inloggen af te ronden.",
      });
    }

    const token = signSessionToken(user, JWT_SECRET, rememberMe !== false);
    const safeUser = getSafeUserWithMembership(user);
    setSessionCookie(res, req, token, rememberMe !== false, user);
    res.status(200).json({ 
      message: "Succesvol ingelogd", 
      user: safeUser,
      token
    });
  };

  router.post("/api/login", loginLimiter, handleLoginLogic);
  router.post("/api/auth/login", loginLimiter, handleLoginLogic);
  router.post("/api/logout", (req: any, res: any) => {
    clearSessionCookie(res, req);
    return res.json({ success: true });
  });


  // User Approval Routes (Key-Users & Admins)
  router.get("/api/portal/pending-users", requireAuth, requireKeyUserOrAdmin, (_req: any, res: any) => {
    const db = getDb();

    const pending = db.users
      .filter((u: any) => {
        if (u.role === "admin" || u.role === "voorzitter" || u.role === "secretaris" || u.role === "penningmeester" || u.role === "key-user") return false;
        return u.portalApproved === false;
      })
      .map((u: any) => getSafeUserWithMembership(u));

    res.json(pending);
  });

  router.patch("/api/portal/users/:id/approve", requireAuth, requireKeyUserOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const user = db.users.find((u: any) => String(u.id) === String(req.params.id));
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    user.portalApproved = true;
    user.isActive = true;
    user.approvedAt = new Date().toISOString();
    user.approvedBy = req.user.username;
    if (!user.role || user.role === "member") {
      user.role = "raadslid"; // Default to raadslid/fractielid upon portal approval
    }

    saveVaultItem("users", user);
    res.json({
      message: `Gebruiker ${user.fullName || user.username} is succesvol geaccepteerd voor het raadsportaal.`,
      user: getSafeUserWithMembership(user)
    });
  });

  router.delete("/api/portal/users/:id/reject", requireAuth, requireKeyUserOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const userIndex = db.users.findIndex((u: any) => String(u.id) === String(req.params.id));
    if (userIndex === -1) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const [removedUser] = db.users.splice(userIndex, 1);
    deleteVaultItem("users", removedUser.id);
    res.json({
      message: `Aanmelding van ${removedUser.fullName || removedUser.username} is afgewezen.`
    });
  });

  // Forgot Password Request Endpoint
  router.post("/api/auth/forgot-password", forgotPasswordLimiter, async (req: any, res: any) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { email } = req.body || {};
    if (!email || typeof email !== "string" || !isValidEmailStrict(email)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in." });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const db = getDb();
    if (!Array.isArray(db.passwordResetTokens)) {
      db.passwordResetTokens = [];
    }

    // Clean up expired tokens (older than 1 hour)
    const now = Date.now();
    db.passwordResetTokens = db.passwordResetTokens.filter((t: any) => t.expiresAt > now);

    const user = db.users.find((u: any) => {
      const uEmail = (u.email || "").toLowerCase();
      const uName = (u.username || "").toLowerCase();
      return uEmail === normalizedEmail || (uName === normalizedEmail && uName.includes("@"));
    });

    const origin = resolveRequestOrigin(req);

    if (user) {
      const resetToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(resetToken).digest("hex");
      const expiresAt = now + 60 * 60 * 1000; // 1 hour

      db.passwordResetTokens.push({
        token: tokenHash, // Store SHA-256 hash in database to protect token at rest
        tokenHash,
        userId: user.id,
        email: user.email || normalizedEmail,
        expiresAt,
        createdAt: new Date().toISOString()
      });
      saveDb(db);

      const resetUrl = `${origin}/reset-wachtwoord?token=${resetToken}`;
      console.log(`[PASSWORD RESET] Wachtwoord herstelverzoek aangemaakt voor ${user.username}`);

      const party = getEffectivePartySettings();
      const partyName = party.partyName;
      const partyShort = party.partyShortName;
      const partyLabel = partyShort ? `${partyName} (${partyShort})` : partyName;
      const partyPortalSubtitle = party.portalSubtitle;
      const partyPrimaryColor = party.primaryColor || "#143627";
      const partyAccentColor = party.accentColor || "#EAB308";
      const isOsl =
        partyName.toLowerCase().includes("steenwijkerland") ||
        (party.municipalityName || "").toLowerCase().includes("steenwijkerland");

      let originHost = "";
      try {
        const parsedOrigin = new URL(origin);
        if (parsedOrigin.hostname && !["localhost", "127.0.0.1", "0.0.0.0"].includes(parsedOrigin.hostname)) {
          originHost = parsedOrigin.hostname.toLowerCase();
        }
      } catch {
        // ignore invalid origin
      }
      const envDomain = (process.env.PRIMARY_DOMAIN || "")
        .trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "")
        .toLowerCase();
      const safeEnvDomain = envDomain && (isOsl || !envDomain.includes("onafhankelijksteenwijkerland")) ? envDomain : "";
      const emailDomain = (party.contactEmail || "").includes("@")
        ? party.contactEmail.split("@")[1].trim().toLowerCase()
        : "";
      const partyDomain =
        originHost ||
        safeEnvDomain ||
        emailDomain ||
        (isOsl ? "onafhankelijksteenwijkerland.nl" : origin.replace(/^https?:\/\//i, "").replace(/\/+$/, ""));
      const partyContactEmail = (
        party.contactEmail ||
        (isOsl ? process.env.SMTP_USER : "") ||
        `info@${partyDomain}`
      ).trim();

      const rawLogoUrl = (party.logoUrl || party.logoDarkUrl || "").trim();
      const resolvedLogoUrl = rawLogoUrl
        ? rawLogoUrl.startsWith("http://") || rawLogoUrl.startsWith("https://")
          ? rawLogoUrl
          : `${origin}${rawLogoUrl.startsWith("/") ? rawLogoUrl : `/${rawLogoUrl}`}`
        : "";

      const emailSubject = `Wachtwoord opnieuw instellen - ${partyLabel}`;
      const emailHtml = `
        <!DOCTYPE html>
        <html lang="nl">
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b; padding: 24px 0; }
            .container { max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; padding: 32px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05); }
            .header { text-align: center; margin-bottom: 24px; }
            .header h1 { color: ${partyPrimaryColor}; font-size: 24px; margin: 0 0 8px 0; }
            .btn { display: inline-block; background-color: ${partyPrimaryColor}; border-bottom: 3px solid ${partyAccentColor}; color: #ffffff !important; padding: 12px 28px; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 15px; margin: 20px 0; }
            .footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; line-height: 1.5; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              ${resolvedLogoUrl ? `<img src="${escapeHtmlBasic(resolvedLogoUrl)}" alt="${escapeHtmlBasic(partyName)}" style="max-height: 48px; max-width: 200px; width: auto; display: block; margin: 0 auto 12px auto;" />` : ""}
              <h1>${escapeHtmlBasic(partyName)}</h1>
              <p style="color: #64748b; font-size: 14px; margin: 0;">${escapeHtmlBasic(partyPortalSubtitle)}</p>
            </div>
            <p>Beste <strong>${escapeHtmlBasic(user.fullName || user.name || user.username)}</strong>,</p>
            <p>Er is een aanvraag gedaan om het wachtwoord van uw ledenaccount bij ${escapeHtmlBasic(partyLabel)} opnieuw in te stellen.</p>
            <p>Klik op de onderstaande knop om een nieuw wachtwoord te kiezen:</p>
            <div style="text-align: center;">
              <a href="${resetUrl}" class="btn" target="_blank">Nieuw wachtwoord instellen</a>
            </div>
            <p style="font-size: 13px; color: #64748b;">
              Deze link is <strong>1 uur geldig</strong>. Heeft u deze aanvraag niet zelf gedaan? Dan kunt u deze e-mail veilig negeren; uw huidige wachtwoord blijft ongewijzigd.
            </p>
            <p style="font-size: 12px; color: #94a3b8; word-break: break-all;">
              Werkt de knop niet? Kopieer en plak deze link in uw browser:<br>
              <a href="${resetUrl}" style="color: ${partyPrimaryColor};">${resetUrl}</a>
            </p>
            <div class="footer">
              <p>Met vriendelijke groet,<br><strong>${escapeHtmlBasic(partyLabel)}</strong><br>
              <a href="https://${escapeHtmlBasic(partyDomain)}" style="color: ${partyPrimaryColor};">${escapeHtmlBasic(partyDomain)}</a> &bull; ${escapeHtmlBasic(partyContactEmail)}</p>
            </div>
          </div>
        </body>
        </html>
      `;
      const emailText = `Beste ${user.fullName || user.name || user.username},\n\nEr is een aanvraag gedaan om het wachtwoord van uw ledenaccount bij ${partyLabel} opnieuw in te stellen.\n\nOpen deze link om een nieuw wachtwoord in te stellen:\n${resetUrl}\n\nDeze link is 1 uur geldig.\n\nMet vriendelijke groet,\n${partyLabel}`;

      try {
        const mailRes = await sendTransactionalEmail(user.email || normalizedEmail, emailSubject, emailHtml, emailText);
        if (!mailRes.success) {
          console.error(`[WACHTWOORD HERSTEL] Kon mail niet verzenden naar ${normalizedEmail}:`, mailRes.error);
        } else {
          console.log(`[WACHTWOORD HERSTEL] Herstelmail succesvol verzonden naar ${normalizedEmail}, id: ${mailRes.messageId}`);
        }
      } catch (err: any) {
        console.error(`[WACHTWOORD HERSTEL] Onverwachte fout bij e-mailverzending naar ${normalizedEmail}:`, err.message);
      }

      const responsePayload: any = {
        success: true,
        message: "Als dit e-mailadres bij ons bekend is, ontvangt u een link om uw wachtwoord opnieuw in te stellen."
      };
      // In non-production environments where SMTP is simulated/not configured, include testlink for developers only
      if (process.env.NODE_ENV !== "production" && !getEmailTransporter()) {
        responsePayload.previewResetUrl = resetUrl;
      }
      return res.status(200).json(responsePayload);
    }

    // Return generic success to prevent email enumeration
    return res.status(200).json({
      success: true,
      message: "Als dit e-mailadres bij ons bekend is, ontvangt u een link om uw wachtwoord opnieuw in te stellen."
    });
  });

  // Reset Password Execution Endpoint
  router.post("/api/auth/reset-password", loginLimiter, async (req: any, res: any) => {
    const spamCheck = await verifyAntiSpamSubmission(req);
    if (!spamCheck.ok) {
      return res.status(spamCheck.status).json({ error: spamCheck.error, code: spamCheck.code });
    }

    const { token, newPassword } = req.body || {};
    if (!token || !newPassword) {
      return res.status(400).json({ error: "Ongeldige gegevens opgegeven." });
    }

    if (typeof newPassword !== "string" || newPassword.trim().length < 12) {
      return res.status(400).json({ error: "Het nieuwe wachtwoord moet minimaal 12 tekens lang zijn." });
    }
    if (newPassword.trim().length > 128) {
      return res.status(400).json({ error: "Het nieuwe wachtwoord mag maximaal 128 tekens lang zijn." });
    }

    const db = getDb();
    if (!Array.isArray(db.passwordResetTokens)) {
      db.passwordResetTokens = [];
    }

    const now = Date.now();
    const rawToken = typeof token === "string" ? token.trim() : "";
    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
      return res.status(400).json({ error: "Deze herstellink is ongeldig of verlopen. Vraag een nieuwe herstellink aan." });
    }
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const tokenRecordIndex = db.passwordResetTokens.findIndex((t: any) => {
      if (!t || typeof t.expiresAt !== "number" || t.expiresAt <= now) return false;
      const storedHash = typeof t.tokenHash === "string" ? t.tokenHash : typeof t.token === "string" ? t.token : "";
      return timingSafeStringEqual(storedHash, tokenHash);
    });

    if (tokenRecordIndex === -1) {
      return res.status(400).json({ error: "Deze herstellink is ongeldig of verlopen. Vraag een nieuwe herstellink aan." });
    }

    const tokenRecord = db.passwordResetTokens[tokenRecordIndex];
    const user = db.users.find((u: any) => u.id === tokenRecord.userId);
    if (!user) {
      return res.status(404).json({ error: "De bijbehorende gebruiker kon niet worden gevonden." });
    }
    if (user.isActive === false) {
      return res.status(403).json({ error: "Dit account is gedeactiveerd. Neem contact op met het bestuur." });
    }

    user.password = await bcrypt.hash(newPassword.trim(), 12);
    user.tokenVersion = Number(user.tokenVersion || 1) + 1;
    user.failedLoginAttempts = 0;
    delete user.lockoutUntil;
    // Remove ALL password reset tokens belonging to this user (single-use & prevent replay)
    db.passwordResetTokens = db.passwordResetTokens.filter((t: any) => t.userId !== user.id);
    saveVaultItem("users", user);
    saveDb(db);

    clearSessionCookie(res, req);
    console.log(`[PASSWORD RESET] Wachtwoord succesvol gewijzigd voor gebruiker ${user.username}`);
    return res.status(200).json({
      success: true,
      message: "Uw wachtwoord is succesvol gewijzigd. U kunt nu inloggen met uw nieuwe wachtwoord."
    });
  });


  router.get("/api/admin/users", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const db = getDb();
    const safeUsers = db.users.map((u: any) => {
      return getSafeUserWithMembership(u);
    });
    res.json(safeUsers);
  });

  // Admin & Treasurer: Update user billing status manually (e.g. marked as paid after bank transfer or cash)
  router.patch("/api/admin/users/:id/billing", requireAuth, requireTreasurerOrAdmin, (req: any, res: any) => {
    const { billingStatus, paidAmount, notes } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const validStatuses = ["paid", "pending", "exempt", "failed", "cancelled"];
    if (!validStatuses.includes(billingStatus)) {
      return res.status(400).json({ error: "Ongeldige facturatiestatus" });
    }

    user.billingStatus = billingStatus;
    if (billingStatus === "paid") {
      const parsedAmount = paidAmount !== undefined ? parseFloat(paidAmount) : Number(db.membershipSettings?.amount || 12);
      user.paidAmount = Number.isFinite(parsedAmount) && parsedAmount >= 0 && parsedAmount <= 100000
        ? parsedAmount
        : Number(db.membershipSettings?.amount || 12);
      user.paidAt = user.paidAt || new Date().toISOString();
      const nextYear = new Date();
      nextYear.setFullYear(nextYear.getFullYear() + 1);
      user.paidUntil = nextYear.toISOString();
    } else if (billingStatus === "pending") {
      user.paidAmount = 0;
      user.paidAt = null;
      user.paidUntil = null;
    }
    if (notes !== undefined) {
      if (typeof notes !== "string") {
        return res.status(400).json({ error: "Facturatienotitie moet tekst zijn." });
      }
      user.billingNotes = notes.trim().slice(0, 1000);
    }

    saveVaultItem("users", user);
    const safeUser = getSafeUserWithMembership(user);
    res.json({ message: "Facturatiestatus succesvol bijgewerkt", user: safeUser });
  });


  router.patch("/api/admin/users/:id/status", requireAuth, requireSecretaryOrAdmin, (req: any, res: any) => {
    const { isActive } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    const callerRole = String(req.user?.role || "").toLowerCase().trim();
    const targetRole = String(user.role || "").toLowerCase().trim();
    const callerIsAdmin = callerRole === "admin" || callerRole === "superadmin";
    if ((targetRole === "admin" || targetRole === "superadmin") && !callerIsAdmin) {
      return res.status(403).json({ error: "Alleen een hoofdbeheerder mag de status van een beheerder wijzigen." });
    }
    user.isActive = Boolean(isActive);
    if (!user.isActive) {
      user.tokenVersion = Number(user.tokenVersion || 1) + 1;
    }
    saveVaultItem("users", user);
    res.json({ message: "Status bijgewerkt", user: getSafeUserWithMembership(user) });
  });

  router.patch("/api/admin/users/:id/password", requireAuth, requireAdmin, async (req: any, res: any) => {
    const rawPassword = req.body?.newPassword;
    if (typeof rawPassword !== "string") {
      return res.status(400).json({ error: "Geef een geldig nieuw wachtwoord op." });
    }
    const trimmedPassword = rawPassword.trim();
    if (trimmedPassword.length < 12) {
      return res.status(400).json({ error: "Het nieuwe wachtwoord moet minimaal 12 tekens lang zijn." });
    }
    if (trimmedPassword.length > 128) {
      return res.status(400).json({ error: "Het nieuwe wachtwoord mag maximaal 128 tekens lang zijn." });
    }

    const db = getDb();
    const user = (db.users || []).find((u: any) => u.id === req.params.id);
    if (!user) {
      return res.status(404).json({ error: "Gebruiker niet gevonden" });
    }

    const callerRole = String(req.user?.role || "").toLowerCase().trim();
    const targetRole = String(user.role || "").toLowerCase().trim();
    if ((targetRole === "admin" || targetRole === "superadmin") && callerRole !== "admin" && callerRole !== "superadmin") {
      return res.status(403).json({ error: "Alleen een hoofdbeheerder mag het wachtwoord van een beheerder resetten." });
    }

    user.password = await bcrypt.hash(trimmedPassword, 12);
    user.tokenVersion = Number(user.tokenVersion || 1) + 1;
    user.failedLoginAttempts = 0;
    delete user.lockoutUntil;
    delete user.resetToken;
    delete user.resetPasswordToken;

    if (Array.isArray(db.passwordResetTokens) && db.passwordResetTokens.length > 0) {
      const beforeCount = db.passwordResetTokens.length;
      db.passwordResetTokens = db.passwordResetTokens.filter((t: any) => t.userId !== user.id);
      if (db.passwordResetTokens.length !== beforeCount) {
        saveDb(db);
      }
    }

    saveVaultItem("users", user);
    console.log(`[ADMIN PASSWORD RESET] Wachtwoord handmatig gereset voor ${user.username} door ${req.user?.username || "admin"}`);
    res.json({
      success: true,
      message: "Wachtwoord succesvol gereset",
      user: getSafeUserWithMembership(user),
    });
  });

  router.patch("/api/admin/users/:id/role", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const callerRole = String(req.user?.role || "").toLowerCase().trim();
    const callerIsAdmin = callerRole === "admin" || callerRole === "superadmin";
    if (!callerIsAdmin && callerRole !== "voorzitter") {
      return res.status(403).json({ error: "Alleen de beheerder of voorzitter kan gebruikersrollen toekennen." });
    }
    const { role, municipality } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    if (role !== undefined) {
      const normalizedRole = String(role).toLowerCase().trim();
      if (!ALLOWED_USER_ROLES.has(normalizedRole)) {
        return res.status(400).json({ error: "Ongeldige gebruikersrol opgegeven." });
      }
      const targetCurrentRole = String(user.role || "").toLowerCase().trim();
      const adminOnlyRoles = new Set(["admin", "superadmin", "key-user"]);
      if (!callerIsAdmin && (adminOnlyRoles.has(normalizedRole) || adminOnlyRoles.has(targetCurrentRole))) {
        return res.status(403).json({ error: "Alleen een hoofdbeheerder mag beheerdersrollen toekennen of wijzigen." });
      }
      if (normalizedRole !== user.role) {
        user.role = normalizedRole;
        user.tokenVersion = Number(user.tokenVersion || 1) + 1;
        if (!isRoleEligibleForTwoFactor(normalizedRole)) {
          user.twoFactorEnabled = false;
          delete user.twoFactorSecret;
          delete user.twoFactorPendingSecret;
          delete user.twoFactorRecoveryCodes;
          delete user.twoFactorEnabledAt;
          delete user.twoFactorLastUsedStep;
        }
      }
    }
    if (municipality !== undefined) {
      if (typeof municipality !== "string") {
        return res.status(400).json({ error: "Ongeldige gemeentenaam opgegeven." });
      }
      const cleanMun = municipality.trim().slice(0, 80);
      if (cleanMun) user.municipality = cleanMun;
    }
    saveVaultItem("users", user);
    res.json({ message: "Rol bijgewerkt", user: getSafeUserWithMembership(user) });
  });

  // (POST /api/admin/users/:id/reset-2fa is now mounted via createTwoFactorRouter)

  router.patch("/api/admin/users/:id/municipality", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    const { municipality } = req.body || {};
    if (municipality !== undefined && typeof municipality !== "string") {
      return res.status(400).json({ error: "Ongeldige gemeentenaam opgegeven." });
    }
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    const cleanMunicipality = typeof municipality === "string" ? municipality.trim().slice(0, 80) : "";
    user.municipality = cleanMunicipality || "steenwijkerland";
    saveVaultItem("users", user);
    res.json({ message: "Gemeente bijgewerkt", user: getSafeUserWithMembership(user) });
  });

  router.patch("/api/admin/users/:id/newsletter", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const { newsletterSubscribed } = req.body;
    const db = getDb();
    const user = db.users.find((u: any) => u.id === req.params.id);
    if (!user) return res.status(404).json({ error: "Gebruiker niet gevonden" });
    user.newsletterSubscribed = Boolean(newsletterSubscribed);
    saveVaultItem("users", user);
    res.json({ message: "Nieuwsbriefstatus bijgewerkt", user: getSafeUserWithMembership(user) });
  });

  // Export all newsletter subscribers
  router.get("/api/admin/users/export-newsletter", requireNewsletterEnabled, requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const format = (req.query.format as string) || "csv";
    
    // Select active members who want the newsletter and do not have AVG Art. 18 processing restriction
    const subscribers = db.users.filter((u: any) => {
      const isSubscribed = u.newsletterSubscribed !== undefined ? Boolean(u.newsletterSubscribed) : true;
      return isSubscribed && u.isActive !== false && !u.processingRestricted;
    });

    const exportParty = getEffectivePartySettings();
    const muniSlug = (exportParty.municipalityName || "leden")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "leden";
    const fallbackMemberDomain =
      (exportParty.contactEmail && exportParty.contactEmail.includes("@")
        ? exportParty.contactEmail.split("@")[1].trim().toLowerCase()
        : "") || `${muniSlug}.nl`;

    if (format === "txt") {
      const emails = subscribers
        .map((u: any) => (u.email && u.email.trim()) || (u.username?.includes("@") ? u.username : `${u.username}@leden.${fallbackMemberDomain}`))
        .filter(Boolean);

      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="nieuwsbrief-leden-${muniSlug}.txt"`);
      return res.send(emails.join("\n"));
    }

    // CSV format with UTF-8 BOM for Microsoft Excel compatibility
    const csvHeader = "Volledige Naam,Aanhef,Gebruikersnaam,E-mailadres,Woonplaats,Rol,Status,Nieuwsbrief,Registratiedatum\r\n";
    const escapeCsv = (str: any) => `"${String(str || "").replace(/"/g, '""')}"`;
    
    const csvRows = subscribers.map((u: any) => {
      const email = (u.email && u.email.trim()) || (u.username?.includes("@") ? u.username : `${u.username}@leden.${fallbackMemberDomain}`);
      return [
        escapeCsv(u.fullName || ""),
        escapeCsv(u.salutation || ""),
        escapeCsv(u.username || ""),
        escapeCsv(email),
        escapeCsv(u.city || ""),
        escapeCsv(u.role || "member"),
        escapeCsv(u.isActive ? "Actief" : "Inactief"),
        escapeCsv("Aangemeld"),
        escapeCsv(u.createdAt || "")
      ].join(",");
    }).join("\r\n");

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="nieuwsbrief-leden-${muniSlug}.csv"`);
    return res.send("\uFEFF" + csvHeader + csvRows);
  });


  // ---------------------------------------------------------
  // 17. Login Page (/login) Benefits Carousel & Image Management APIs
  // ---------------------------------------------------------
  const getNormalizedLoginPayload = (db: any) => {
    const rawBenefits =
      Array.isArray(db.loginBenefits) && db.loginBenefits.length > 0
        ? db.loginBenefits
        : DEFAULT_LOGIN_BENEFITS;
    const benefits = [...rawBenefits]
      .sort((a: any, b: any) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map((item: any, idx: number) => ({
        id: String(item.id || `benefit-${idx + 1}`),
        text: String(item.text || ""),
        icon: String(item.icon || "CheckCircle2"),
        imageUrl: String(item.imageUrl || getEffectivePartySettings().heroBackgroundUrl || "/assets/markt-steenwijk.jpg"),
        imageAlt: String(item.imageAlt || item.text || `Voordeel ${getEffectivePartySettings().partyName}`),
        order: idx + 1,
      }));

    const customImages = Array.isArray(db.loginImages) ? db.loginImages : [];
    const settings = {
      ...DEFAULT_LOGIN_SETTINGS,
      ...(db.loginSettings && typeof db.loginSettings === "object" ? db.loginSettings : {}),
    };

    return {
      benefits,
      customImages,
      presetImages: PRESET_LOGIN_IMAGES,
      allImages: [...customImages, ...PRESET_LOGIN_IMAGES],
      settings,
    };
  };

  router.get("/api/login-benefits", (_req: any, res: any) => {
    try {
      const db = getDb();
      return res.json(getNormalizedLoginPayload(db));
    } catch (err: any) {
      return res.status(500).json({ error: "Kon login-voordelen niet ophalen: " + err.message });
    }
  });

  router.get("/api/admin/login-benefits", requireAuth, requireAdmin, (_req: any, res: any) => {
    try {
      const db = getDb();
      return res.json(getNormalizedLoginPayload(db));
    } catch (err: any) {
      return res.status(500).json({ error: "Kon login-beheerdata niet ophalen: " + err.message });
    }
  });

  // Upload a new image to the /login image library
  router.post(
    "/api/admin/login-benefits/upload-image",
    requireAuth,
    requireAdmin,
    upload.single("loginImage"),
    (req: any, res: any) => {
      try {
        if (!req.file) {
          return res.status(400).json({ error: "Geen afbeeldingsbestand ontvangen." });
        }
        const validation = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "image");
        if (!validation.valid) {
          return res.status(400).json({ error: validation.reason || "Ongeldig afbeeldingsbestand." });
        }
        const relUrl = `/uploads/login/${req.file.filename}`;
        mirrorUploadToDist(relUrl);

        const db = getDb();
        if (!Array.isArray(db.loginImages)) {
          db.loginImages = [];
        }

        const rawLabel =
          (req.body && req.body.label && String(req.body.label).trim().slice(0, 120)) ||
          path.basename(req.file.originalname, path.extname(req.file.originalname)).replace(/[-_]+/g, " ").slice(0, 120);

        const newImage = {
          id: `login-img-${Date.now()}-${Math.round(Math.random() * 1000)}`,
          url: relUrl,
          label: rawLabel || "Eigen geüploade afbeelding",
          isPreset: false,
          uploadedAt: new Date().toISOString(),
        };

        db.loginImages.unshift(newImage);
        saveDb(db);

        return res.json({
          success: true,
          image: newImage,
          ...getNormalizedLoginPayload(db),
        });
      } catch (err: any) {
        return res.status(500).json({ error: "Fout bij uploaden afbeelding: " + err.message });
      }
    }
  );

  // Delete a custom uploaded image from the /login image library (and remove file from disk)
  const handleDeleteLoginImage = (req: any, res: any) => {
    try {
      const imageId = String(req.params.id || "").trim();
      const db = getDb();
      if (!Array.isArray(db.loginImages)) {
        db.loginImages = [];
      }
      const targetImage = db.loginImages.find((img: any) => String(img.id) === imageId);
      db.loginImages = db.loginImages.filter((img: any) => String(img.id) !== imageId);
      saveDb(db);

      if (targetImage && typeof targetImage.url === "string" && !targetImage.isPreset) {
        const safePublicPath = resolveSafePublicUploadPath(targetImage.url, ["login"]);
        if (safePublicPath) {
          try {
            if (fs.existsSync(safePublicPath)) fs.unlinkSync(safePublicPath);
          } catch {
            /* ignore cleanup error */
          }
          const distLoginRoot = path.resolve(process.cwd(), "dist", "uploads", "login");
          const distCandidate = path.resolve(distLoginRoot, path.basename(safePublicPath));
          if (distCandidate.startsWith(distLoginRoot + path.sep)) {
            try {
              if (fs.existsSync(distCandidate)) fs.unlinkSync(distCandidate);
            } catch {
              /* ignore dist cleanup error */
            }
          }
        }
      }

      return res.json({
        success: true,
        ...getNormalizedLoginPayload(db),
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Kon afbeelding niet verwijderen: " + err.message });
    }
  };
  router.delete("/api/admin/login-benefits/images/:id", requireAuth, requireAdmin, handleDeleteLoginImage);
  router.post("/api/admin/login-benefits/images/:id/delete", requireAuth, requireAdmin, handleDeleteLoginImage);

  // Save/update full benefits list, single benefit item, or carousel settings
  const handleSaveLoginBenefits = (req: any, res: any) => {
    try {
      const db = getDb();
      const body = req.body || {};

      if (Array.isArray(body.benefits)) {
        db.loginBenefits = body.benefits.map((b: any, index: number) => ({
          id: String(b.id || `benefit-${Date.now()}-${index}`),
          text: String(b.text || "").trim(),
          icon: String(b.icon || "CheckCircle2").trim(),
          imageUrl: String(b.imageUrl || getEffectivePartySettings().heroBackgroundUrl || "/assets/markt-steenwijk.jpg").trim(),
          imageAlt: String(b.imageAlt || b.text || `Voordeel ${getEffectivePartySettings().partyName}`).trim(),
          order: typeof b.order === "number" ? b.order : index + 1,
        }));
        db.loginBenefits.sort((a: any, b: any) => (Number(a.order) || 0) - (Number(b.order) || 0));
        db.loginBenefits.forEach((b: any, idx: number) => {
          b.order = idx + 1;
        });
      }

      if (body.settings && typeof body.settings === "object") {
        db.loginSettings = {
          ...DEFAULT_LOGIN_SETTINGS,
          ...(db.loginSettings || {}),
          sectionTitle:
            body.settings.sectionTitle !== undefined
              ? String(body.settings.sectionTitle)
              : db.loginSettings?.sectionTitle || DEFAULT_LOGIN_SETTINGS.sectionTitle,
          sectionSubtitle:
            body.settings.sectionSubtitle !== undefined
              ? String(body.settings.sectionSubtitle)
              : db.loginSettings?.sectionSubtitle || DEFAULT_LOGIN_SETTINGS.sectionSubtitle,
          footerText:
            body.settings.footerText !== undefined
              ? String(body.settings.footerText)
              : db.loginSettings?.footerText || DEFAULT_LOGIN_SETTINGS.footerText,
          ctaButtonText:
            body.settings.ctaButtonText !== undefined
              ? String(body.settings.ctaButtonText)
              : db.loginSettings?.ctaButtonText || DEFAULT_LOGIN_SETTINGS.ctaButtonText,
          autoPlay:
            body.settings.autoPlay !== undefined
              ? Boolean(body.settings.autoPlay)
              : db.loginSettings?.autoPlay !== false,
          autoPlayIntervalMs: Math.max(
            2000,
            Math.min(30000, Number(body.settings.autoPlayIntervalMs) || 5000)
          ),
        };
      }

      saveDb(db);
      return res.json({
        success: true,
        ...getNormalizedLoginPayload(db),
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Kon login-instellingen niet opslaan: " + err.message });
    }
  };
  router.post("/api/admin/login-benefits", requireAuth, requireAdmin, handleSaveLoginBenefits);
  router.put("/api/admin/login-benefits", requireAuth, requireAdmin, handleSaveLoginBenefits);
  router.patch("/api/admin/login-benefits", requireAuth, requireAdmin, handleSaveLoginBenefits);

  // Reorder carousel items directly
  const handleReorderLoginBenefits = (req: any, res: any) => {
    try {
      const db = getDb();
      const { orderedIds } = req.body || {};
      if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
        return res.status(400).json({ error: "Geen geldige volgorde opgegeven." });
      }
      const current =
        Array.isArray(db.loginBenefits) && db.loginBenefits.length > 0
          ? [...db.loginBenefits]
          : [...DEFAULT_LOGIN_BENEFITS];

      const mapById = new Map(current.map((item: any) => [String(item.id), item]));
      const reordered: any[] = [];
      orderedIds.forEach((id: string) => {
        const found = mapById.get(String(id));
        if (found) {
          reordered.push(found);
          mapById.delete(String(id));
        }
      });
      // Append any remaining items that weren't in orderedIds
      for (const rem of mapById.values()) {
        reordered.push(rem);
      }

      db.loginBenefits = reordered.map((item: any, idx: number) => ({
        ...item,
        order: idx + 1,
      }));
      saveDb(db);

      return res.json({
        success: true,
        ...getNormalizedLoginPayload(db),
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Kon volgorde niet wijzigen: " + err.message });
    }
  };
  router.post("/api/admin/login-benefits/reorder", requireAuth, requireAdmin, handleReorderLoginBenefits);
  router.put("/api/admin/login-benefits/reorder", requireAuth, requireAdmin, handleReorderLoginBenefits);

  // Reset login benefits & settings to factory defaults if desired
  router.post("/api/admin/login-benefits/reset", requireAuth, requireAdmin, (_req: any, res: any) => {
    try {
      const db = getDb();
      db.loginBenefits = JSON.parse(JSON.stringify(DEFAULT_LOGIN_BENEFITS));
      db.loginSettings = JSON.parse(JSON.stringify(DEFAULT_LOGIN_SETTINGS));
      saveDb(db);
      return res.json({
        success: true,
        ...getNormalizedLoginPayload(db),
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Kon standaardwaarden niet herstellen: " + err.message });
    }
  });

  return router;
}
