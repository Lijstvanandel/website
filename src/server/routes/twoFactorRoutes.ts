import express from "express";
import bcrypt from "bcryptjs";
import { signSessionToken } from "../middleware/authMiddleware.js";
import {
  isRoleEligibleForTwoFactor,
  isTwoFactorActiveForUser,
  encryptTotpSecret,
  decryptTotpSecret,
  generateTotpSecret,
  formatBase32SecretForDisplay,
  verifyTotpCode,
  buildOtpAuthUri,
  getTotpIssuer,
  generateTwoFactorQrDataUrl,
  generateRecoveryCodes,
  consumeRecoveryCode,
  getLoginTwoFactorChallenge,
  recordFailedChallengeAttempt,
  consumeLoginTwoFactorChallenge,
  checkTwoFactorVerifyRateLimit,
  recordTwoFactorVerifyFailure,
  clearTwoFactorVerifyFailures,
} from "../twoFactorService.js";

export interface TwoFactorRouterDeps {
  getDb: () => any;
  saveVaultItem: (collection: string, item: any) => void;
  getSafeUserWithMembership: (user: any) => any;
  requireAuth: express.RequestHandler;
  requireAdmin: express.RequestHandler;
  loginLimiter: express.RequestHandler;
  jwtSecret: string;
  getClientIp: (req: any) => string;
  setSessionCookie?: (res: any, req: any, token: string, rememberMe: boolean, user?: any) => void;
}

/**
 * Modular Express Router for Google Authenticator (TOTP 2FA):
 * - Pre-auth challenge verification with per-account & per-IP rate limiting (max 5 / 15 min)
 * - AES-256-GCM field-level encryption of TOTP secrets at rest
 * - Replay protection via last-used TOTP time-step tracking
 * - Authenticated 2FA setup/confirm/disable/recovery-code rotation + admin emergency reset
 */
export function createTwoFactorRouter(deps: TwoFactorRouterDeps): express.Router {
  const {
    getDb,
    saveVaultItem,
    getSafeUserWithMembership,
    requireAuth,
    requireAdmin,
    loginLimiter,
    jwtSecret,
    getClientIp,
    setSessionCookie,
  } = deps;

  const router = express.Router();

  const handleVerifyTwoFactorLogin = async (req: any, res: any) => {
    const { challengeToken, code } = req.body || {};
    if (typeof challengeToken !== "string" || !challengeToken.trim()) {
      return res.status(400).json({
        error: "Ongeldige of ontbrekende verificatiesessie. Log opnieuw in.",
        code: "CHALLENGE_EXPIRED",
      });
    }
    if (typeof code !== "string" || !code.trim() || code.length > 32) {
      return res.status(400).json({
        error: "Voer een geldige 6-cijferige Google Authenticator code of herstelcode in.",
      });
    }

    const clientIp = getClientIp(req);
    const challenge = getLoginTwoFactorChallenge(challengeToken);
    if (!challenge) {
      return res.status(401).json({
        error: "Uw verificatiesessie is verlopen. Log opnieuw in met uw gebruikersnaam en wachtwoord.",
        code: "CHALLENGE_EXPIRED",
      });
    }

    // Strict per-account and per-IP rate limiting (max 5 failed 2FA attempts per 15 minutes)
    const rateState = checkTwoFactorVerifyRateLimit(challenge.userId, clientIp);
    if (!rateState.allowed) {
      const waitMin = Math.max(1, Math.ceil(rateState.retryAfterSeconds / 60));
      res.setHeader("Retry-After", String(rateState.retryAfterSeconds));
      return res.status(429).json({
        error: `Te veel mislukte 2FA-pogingen. Probeer het over ${waitMin} ${waitMin === 1 ? "minuut" : "minuten"} opnieuw.`,
        code: "TWO_FACTOR_RATE_LIMITED",
        retryAfterSeconds: rateState.retryAfterSeconds,
      });
    }

    const db = getDb();
    const user = db.users.find((u: any) => String(u.id) === String(challenge.userId));
    if (!user || user.isActive === false || !isTwoFactorActiveForUser(user)) {
      consumeLoginTwoFactorChallenge(challenge.challengeToken);
      return res.status(401).json({
        error: "Tweestapsverificatie is niet actief voor dit account. Log opnieuw in.",
        code: "CHALLENGE_EXPIRED",
      });
    }

    if (user.lockoutUntil && Date.now() < user.lockoutUntil) {
      consumeLoginTwoFactorChallenge(challenge.challengeToken);
      const remainingMinutes = Math.max(1, Math.ceil((user.lockoutUntil - Date.now()) / 60000));
      return res.status(429).json({
        error: `Dit account is tijdelijk vergrendeld. Probeer het over ${remainingMinutes} minuten opnieuw.`,
        code: "ACCOUNT_LOCKED",
      });
    }

    let decryptedSecret = "";
    try {
      decryptedSecret = decryptTotpSecret(user.twoFactorSecret);
    } catch {
      consumeLoginTwoFactorChallenge(challenge.challengeToken);
      return res.status(500).json({
        error: "Kon 2FA-configuratie niet valideren. Neem contact op met een beheerder.",
      });
    }

    const totpResult = verifyTotpCode(decryptedSecret, code, {
      lastUsedStep: typeof user.twoFactorLastUsedStep === "number" ? user.twoFactorLastUsedStep : undefined,
    });

    let verified = false;
    let usedRecoveryCode = false;

    if (totpResult.valid && typeof totpResult.matchedStep === "number") {
      verified = true;
      user.twoFactorLastUsedStep = totpResult.matchedStep;
      // Transparently upgrade any legacy plaintext secret to AES-256-GCM at rest
      if (typeof user.twoFactorSecret === "string" && !user.twoFactorSecret.startsWith("enc:v1:")) {
        user.twoFactorSecret = encryptTotpSecret(decryptedSecret);
      }
      saveVaultItem("users", user);
    } else if (totpResult.replayed) {
      recordTwoFactorVerifyFailure(challenge.userId, clientIp);
      return res.status(401).json({
        error: "Deze 6-cijferige code is zojuist al gebruikt. Wacht op de volgende code in Google Authenticator.",
        code: "CODE_REPLAYED",
      });
    } else {
      const recoveryResult = await consumeRecoveryCode(user.twoFactorRecoveryCodes, code);
      if (recoveryResult.matched) {
        verified = true;
        usedRecoveryCode = true;
        user.twoFactorRecoveryCodes = recoveryResult.remainingHashes;
        saveVaultItem("users", user);
      }
    }

    if (!verified) {
      recordTwoFactorVerifyFailure(challenge.userId, clientIp);
      const attemptState = recordFailedChallengeAttempt(challenge.challengeToken);
      if (attemptState.exhausted) {
        return res.status(401).json({
          error: "Te veel onjuiste verificatiecodes. Log opnieuw in met uw gebruikersnaam en wachtwoord.",
          code: "CHALLENGE_EXPIRED",
        });
      }
      return res.status(401).json({
        error: `Ongeldige code. Nog ${attemptState.remainingAttempts} ${attemptState.remainingAttempts === 1 ? "poging" : "pogingen"} over.`,
        remainingAttempts: attemptState.remainingAttempts,
      });
    }

    clearTwoFactorVerifyFailures(challenge.userId, clientIp);
    consumeLoginTwoFactorChallenge(challenge.challengeToken);

    // Session token + HttpOnly cookie are ONLY issued after 2FA verification succeeds
    const token = signSessionToken(user, jwtSecret, Boolean(challenge.rememberMe));
    setSessionCookie?.(res, req, token, Boolean(challenge.rememberMe), user);
    const safeUser = getSafeUserWithMembership(user);
    return res.status(200).json({
      message: "Succesvol ingelogd",
      user: safeUser,
      token,
      usedRecoveryCode,
      recoveryCodesRemaining: safeUser.twoFactorRecoveryCodesRemaining,
    });
  };

  router.post("/api/login/verify-2fa", loginLimiter, handleVerifyTwoFactorLogin);
  router.post("/api/auth/login/verify-2fa", loginLimiter, handleVerifyTwoFactorLogin);

  // ==========================================
  // GOOGLE AUTHENTICATOR (TOTP 2FA) BEHEER API
  // ==========================================
  router.get("/api/auth/2fa/status", requireAuth, (req: any, res: any) => {
    const user = req.user;
    const eligible = isRoleEligibleForTwoFactor(user.role);
    const enabled = isTwoFactorActiveForUser(user);
    const recoveryCodesRemaining = enabled && Array.isArray(user.twoFactorRecoveryCodes)
      ? user.twoFactorRecoveryCodes.length
      : 0;
    return res.json({
      eligible,
      enabled,
      enabledAt: enabled ? (user.twoFactorEnabledAt || null) : null,
      recoveryCodesRemaining,
      hasPendingSetup: eligible && !enabled && Boolean(user.twoFactorPendingSecret),
    });
  });

  router.post("/api/auth/2fa/setup", requireAuth, async (req: any, res: any) => {
    const user = req.user;
    if (!isRoleEligibleForTwoFactor(user.role)) {
      return res.status(403).json({
        error: "Tweestapsverificatie met Google Authenticator is beschikbaar voor functionele rollen (niet voor reguliere leden).",
      });
    }
    if (isTwoFactorActiveForUser(user)) {
      return res.status(400).json({
        error: "Tweestapsverificatie is al ingeschakeld voor dit account. Schakel 2FA eerst uit om opnieuw te koppelen.",
      });
    }

    try {
      const secret = generateTotpSecret();
      const accountLabel = user.email || user.username || user.fullName || "gebruiker";
      const otpAuthUri = buildOtpAuthUri(accountLabel, secret);
      const qrCodeDataUrl = await generateTwoFactorQrDataUrl(otpAuthUri);

      user.twoFactorPendingSecret = encryptTotpSecret(secret);
      saveVaultItem("users", user);

      return res.json({
        qrCodeDataUrl,
        manualKey: formatBase32SecretForDisplay(secret),
        issuer: getTotpIssuer(),
        accountLabel,
      });
    } catch (err) {
      console.error("[2FA SETUP ERROR]", err);
      return res.status(500).json({ error: "Kon geen QR-code voor Google Authenticator genereren." });
    }
  });

  router.post("/api/auth/2fa/confirm", loginLimiter, requireAuth, async (req: any, res: any) => {
    const user = req.user;
    if (!isRoleEligibleForTwoFactor(user.role)) {
      return res.status(403).json({
        error: "Tweestapsverificatie is niet beschikbaar voor deze rol.",
      });
    }

    const rawPending = typeof user.twoFactorPendingSecret === "string" ? user.twoFactorPendingSecret.trim() : "";
    if (!rawPending) {
      return res.status(400).json({
        error: "Er staat geen actieve 2FA-koppeling klaar. Genereer eerst een nieuwe QR-code.",
      });
    }

    let pendingSecret = "";
    try {
      pendingSecret = decryptTotpSecret(rawPending);
    } catch {
      return res.status(400).json({
        error: "De lopende 2FA-koppeling is ongeldig geworden. Genereer een nieuwe QR-code.",
      });
    }

    const { code } = req.body || {};
    if (typeof code !== "string" || !code.trim()) {
      return res.status(400).json({ error: "Voer de 6-cijferige code uit Google Authenticator in." });
    }

    const check = verifyTotpCode(pendingSecret, code);
    if (!check.valid || typeof check.matchedStep !== "number") {
      return res.status(400).json({
        error: "De ingevoerde 6-cijferige code klopt niet. Controleer de tijd op uw telefoon en probeer de huidige code.",
      });
    }

    const { plainCodes, hashedCodes } = await generateRecoveryCodes(8);
    user.twoFactorSecret = encryptTotpSecret(pendingSecret);
    user.twoFactorEnabled = true;
    user.twoFactorEnabledAt = new Date().toISOString();
    user.twoFactorLastUsedStep = check.matchedStep;
    user.twoFactorRecoveryCodes = hashedCodes;
    user.tokenVersion = Number(user.tokenVersion || 1) + 1;
    delete user.twoFactorPendingSecret;
    saveVaultItem("users", user);

    // Rotate active session token so pre-2FA sessions are immediately invalidated
    const rotatedToken = signSessionToken(user, jwtSecret, false);
    setSessionCookie?.(res, req, rotatedToken, false, user);

    return res.json({
      message: "Tweestapsverificatie met Google Authenticator is ingeschakeld.",
      recoveryCodes: plainCodes,
      token: rotatedToken,
      user: getSafeUserWithMembership(user),
    });
  });

  router.post("/api/auth/2fa/disable", loginLimiter, requireAuth, async (req: any, res: any) => {
    const user = req.user;
    if (!isTwoFactorActiveForUser(user)) {
      return res.status(400).json({ error: "Tweestapsverificatie staat momenteel niet aan." });
    }

    const { password, code } = req.body || {};
    if (typeof password !== "string" || !password || typeof code !== "string" || !code.trim()) {
      return res.status(400).json({
        error: "Vul zowel uw huidige wachtwoord als een geldige Google Authenticator code (of herstelcode) in.",
      });
    }

    const passwordOk = await bcrypt.compare(password, user.password);
    if (!passwordOk) {
      return res.status(400).json({ error: "Onjuist wachtwoord." });
    }

    let decryptedSecret = "";
    try {
      decryptedSecret = decryptTotpSecret(user.twoFactorSecret);
    } catch {
      return res.status(500).json({ error: "Kon huidige 2FA-configuratie niet lezen." });
    }

    const totpCheck = verifyTotpCode(decryptedSecret, code, {
      lastUsedStep: typeof user.twoFactorLastUsedStep === "number" ? user.twoFactorLastUsedStep : undefined,
    });
    let codeOk = totpCheck.valid;
    if (!codeOk && !totpCheck.replayed) {
      const recoveryCheck = await consumeRecoveryCode(user.twoFactorRecoveryCodes, code);
      codeOk = recoveryCheck.matched;
    }

    if (!codeOk) {
      return res.status(400).json({
        error: totpCheck.replayed
          ? "Deze code is zojuist al gebruikt. Wacht op de volgende 6-cijferige code."
          : "Ongeldige Google Authenticator code of herstelcode.",
      });
    }

    user.twoFactorEnabled = false;
    user.tokenVersion = Number(user.tokenVersion || 1) + 1;
    delete user.twoFactorSecret;
    delete user.twoFactorPendingSecret;
    delete user.twoFactorRecoveryCodes;
    delete user.twoFactorEnabledAt;
    delete user.twoFactorLastUsedStep;
    saveVaultItem("users", user);

    const rotatedToken = signSessionToken(user, jwtSecret, false);
    setSessionCookie?.(res, req, rotatedToken, false, user);

    return res.json({
      message: "Tweestapsverificatie is uitgeschakeld voor uw account.",
      token: rotatedToken,
      user: getSafeUserWithMembership(user),
    });
  });

  router.post("/api/auth/2fa/recovery-codes/regenerate", loginLimiter, requireAuth, async (req: any, res: any) => {
    const user = req.user;
    if (!isTwoFactorActiveForUser(user)) {
      return res.status(400).json({ error: "Tweestapsverificatie staat niet aan voor dit account." });
    }

    const { password, code } = req.body || {};
    if (typeof password !== "string" || !password || typeof code !== "string" || !code.trim()) {
      return res.status(400).json({
        error: "Vul uw wachtwoord en huidige 6-cijferige Google Authenticator code in.",
      });
    }

    const passwordOk = await bcrypt.compare(password, user.password);
    if (!passwordOk) {
      return res.status(400).json({ error: "Onjuist wachtwoord." });
    }

    let decryptedSecret = "";
    try {
      decryptedSecret = decryptTotpSecret(user.twoFactorSecret);
    } catch {
      return res.status(500).json({ error: "Kon huidige 2FA-configuratie niet lezen." });
    }

    const totpCheck = verifyTotpCode(decryptedSecret, code, {
      lastUsedStep: typeof user.twoFactorLastUsedStep === "number" ? user.twoFactorLastUsedStep : undefined,
    });
    if (!totpCheck.valid || typeof totpCheck.matchedStep !== "number") {
      return res.status(400).json({
        error: totpCheck.replayed
          ? "Deze code is zojuist al gebruikt. Wacht op de volgende 6-cijferige code."
          : "Ongeldige 6-cijferige Google Authenticator code.",
      });
    }

    const { plainCodes, hashedCodes } = await generateRecoveryCodes(8);
    user.twoFactorLastUsedStep = totpCheck.matchedStep;
    user.twoFactorRecoveryCodes = hashedCodes;
    saveVaultItem("users", user);

    return res.json({
      message: "Nieuwe eenmalige herstelcodes zijn aangemaakt. Oude herstelcodes zijn direct ongeldig.",
      recoveryCodes: plainCodes,
      user: getSafeUserWithMembership(user),
    });
  });

  // Admin emergency 2FA reset (with admin hierarchy check)
  router.post("/api/admin/users/:id/reset-2fa", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const targetUser = db.users.find((u: any) => String(u.id) === String(req.params.id));
    if (!targetUser) return res.status(404).json({ error: "Gebruiker niet gevonden" });

    const actorRole = String(req.user?.role || "").toLowerCase().trim();
    const targetRole = String(targetUser.role || "").toLowerCase().trim();
    const isTargetAdmin = targetRole === "admin" || targetRole === "superadmin";
    const isActorAdmin = actorRole === "admin" || actorRole === "superadmin";

    if (isTargetAdmin && !isActorAdmin && String(req.user?.id) !== String(targetUser.id)) {
      return res.status(403).json({
        error: "Alleen een beheerder (admin) kan 2FA van een andere beheerder resetten.",
      });
    }

    targetUser.twoFactorEnabled = false;
    targetUser.tokenVersion = Number(targetUser.tokenVersion || 1) + 1;
    delete targetUser.twoFactorSecret;
    delete targetUser.twoFactorPendingSecret;
    delete targetUser.twoFactorRecoveryCodes;
    delete targetUser.twoFactorEnabledAt;
    delete targetUser.twoFactorLastUsedStep;
    saveVaultItem("users", targetUser);
    console.log(`[ADMIN 2FA RESET] 2FA gereset voor ${targetUser.username} door ${req.user?.username || "admin"}`);
    return res.json({
      success: true,
      message: `Tweestapsverificatie voor ${targetUser.fullName || targetUser.username} is gereset.`,
      user: getSafeUserWithMembership(targetUser),
    });
  });

  return router;
}
