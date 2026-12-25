import express from "express";
import fs from "fs";
import path from "path";
import multer from "multer";
import type { ServerRouteContext } from "../serverContext.js";
import { validateUploadedFileOnDisk } from "../uploadValidation.js";
import { loadVaultTable } from "../vaultDatabase.js";
import { getClientIp } from "../antiSpamService.js";
import {
  getEffectivePartySettings,
  getDefaultPartySettings,
  getEffectiveStripeConfig,
  getMaskedPartySecretsStatus,
  savePublicPartySettings,
  savePartyVaultSecrets,
  verifyAdminStepUpAuth,
  recordPartySettingsAudit,
  isValidHexColor,
  isValidEmailBasic,
  normalizeAndValidateIban,
  sanitizeSafeUrl,
  resolvePresetMapCenter,
  getStandpuntBrandingContext,
  getEffectiveOtherPartiesManifestos,
  getOtherPartiesManifestosMeta,
  saveOtherPartiesManifestos,
  sanitizeNotubizTrackedSpeakers,
  type PublicPartySettings,
} from "../partySettingsService.js";
import {
  redistributeCouncilTopicsToWijken,
  buildHoogeveenWijkenRecords,
} from "../wijkDistributionService.js";
import {
  discoverNotubizOrganisation,
  testNotubizConnection,
  scrapeNotubizCouncilAgendas,
} from "../notubizCouncilAdapter.js";
import { discoverNotubizPortalSpeakers } from "../notubizVideoClipperService.js";
import { syncNotubizAgendaToDossiers } from "../agendaDossierSyncService.js";
import {
  testProvincialConnection,
  redistributeActiveProvincialDocumentsToWijken,
} from "../provincialScraperService.js";
import { isAllowedOfficialUrl } from "../safeOutboundFetch.js";
import { resetDatabaseToCleanPartyStarter } from "../dbStore.js";
import { clearAllToezeggingenFromDb } from "../toezeggingenService.js";
import { invalidateVideoThumbnailCache } from "../videoThumbnailService.js";
import { invalidatePublicSiteSnapshot } from "../siteSnapshotCache.js";
import { enrichTopicWithStandpunten } from "../../lib/standpuntMatcher.js";
import {
  OTHER_PARTIES_MANIFESTOS,
  HOOGEVEEN_OTHER_PARTIES_MANIFESTOS,
} from "../../data/otherPartiesPrograms.js";
import { BUURTKAART_43_WIJKEN } from "../../data/defaultWijken.js";
import { HOOGEVEEN_LEGACY_SLUG_MAP } from "../../data/hoogeveenMapData.js";

function escapeHtml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function createPartySettingsRouter(ctx: ServerRouteContext): express.Router {
  const {
    getDb,
    saveDb,
    requireAuth,
    requireAdmin,
    loginLimiter,
    sendTransactionalEmail,
    syncFileAcrossUploadDirs,
  } = ctx;

  const router = express.Router();

  const brandingUploadDir = path.join(process.cwd(), "public", "uploads", "branding");
  const brandingStorage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      if (!fs.existsSync(brandingUploadDir)) {
        fs.mkdirSync(brandingUploadDir, { recursive: true });
      }
      cb(null, brandingUploadDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || ".png").toLowerCase().replace(/[^.a-z0-9]/g, "") || ".png";
      const safeExt = [".png", ".jpg", ".jpeg", ".webp"].includes(ext) ? ext : ".png";
      cb(null, `party-brand-${Date.now()}-${Math.round(Math.random() * 1e6)}${safeExt}`);
    },
  });

  const brandingUpload = multer({
    storage: brandingStorage,
    limits: { fileSize: 5 * 1024 * 1024 },
  });

  const programPdfUploadDir = path.join(process.cwd(), "public", "uploads", "party-programs");
  const programPdfStorage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      if (!fs.existsSync(programPdfUploadDir)) {
        fs.mkdirSync(programPdfUploadDir, { recursive: true });
      }
      cb(null, programPdfUploadDir);
    },
    filename: (_req, file, cb) => {
      const base = path
        .basename(file.originalname || "programma.pdf", path.extname(file.originalname || ".pdf"))
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "programma";
      cb(null, `${base}-${Date.now()}-${Math.round(Math.random() * 1e5)}.pdf`);
    },
  });

  const programPdfUpload = multer({
    storage: programPdfStorage,
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  const refreshCouncilTopicsWithActiveBranding = (db: any, forceRefreshOtherParties = false): number => {
    if (!db || !Array.isArray(db.councilAgendaTopics) || db.councilAgendaTopics.length === 0) {
      return 0;
    }
    const branding = getStandpuntBrandingContext();
    const otherPartiesManifestos = getEffectiveOtherPartiesManifestos();
    db.councilAgendaTopics = db.councilAgendaTopics.map((topic: any) =>
      enrichTopicWithStandpunten(topic, {
        branding,
        otherPartiesManifestos,
        forceRefreshOtherParties,
      })
    );
    saveDb(db);
    return db.councilAgendaTopics.length;
  };

  // 1. Public branding & non-secret configuration (safe for all site visitors)
  router.get("/api/party-settings/public", (_req, res) => {
    const settings = getEffectivePartySettings();
    const stripe = getEffectiveStripeConfig();
    return res.json({
      ...settings,
      stripePublishableKey: stripe.publishableKey,
      stripeEnabled: Boolean(stripe.secretKey),
    });
  });

  // 1b. Authenticated read of configured other council parties & manifesto passages (used by Raadspaneel & Admin)
  router.get("/api/party-settings/other-parties", requireAuth, (_req, res) => {
    const manifestos = getEffectiveOtherPartiesManifestos();
    const meta = getOtherPartiesManifestosMeta();
    return res.json({
      manifestos,
      meta,
    });
  });

  // 2. Admin full party settings view (returns masked secrets status, NEVER plaintext secrets)
  router.get("/api/admin/party-settings", requireAuth, requireAdmin, (_req, res) => {
    const settings = getEffectivePartySettings();
    const defaults = getDefaultPartySettings();
    const secretsStatus = getMaskedPartySecretsStatus();
    const otherPartiesMeta = getOtherPartiesManifestosMeta();
    const db = getDb();
    const wijken = Array.isArray(db.wijken) ? db.wijken : [];
    const auditLogs = loadVaultTable("auditLogs")
      .filter((a: any) => a?.type === "party_settings")
      .sort((a: any, b: any) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")))
      .slice(0, 20);

    return res.json({
      settings,
      defaults,
      secrets: secretsStatus,
      otherPartiesMeta,
      wijkenCount: wijken.length,
      councilTopicsCount: Array.isArray(db.councilAgendaTopics) ? db.councilAgendaTopics.length : 0,
      recentAudit: auditLogs,
    });
  });

  // 3. Admin: Update public branding, theme colors, map preset & council provider
  router.put("/api/admin/party-settings/branding", requireAuth, requireAdmin, (req: any, res: any) => {
    const body = req.body || {};
    const patch: Partial<PublicPartySettings> = {};
    const changedFields: string[] = [];

    const setStr = (key: keyof PublicPartySettings, maxLen: number) => {
      if (typeof body[key] === "string") {
        (patch as any)[key] = body[key].trim().slice(0, maxLen);
        changedFields.push(String(key));
      }
    };

    setStr("partyName", 120);
    setStr("partyShortName", 24);
    setStr("slogan", 280);
    setStr("portalSubtitle", 120);
    setStr("twoFactorIssuer", 80);
    setStr("municipalityName", 100);
    setStr("postalAddress", 200);
    setStr("kvkNumber", 40);
    setStr("notubizMunicipalityName", 120);
    setStr("notubizOrganisationId", 40);
    setStr("heroBadgeText", 120);
    setStr("heroHeadlineLine1", 80);
    setStr("heroHeadlineLine2", 80);
    setStr("heroHeadlineLine3", 120);
    setStr("heroDescription", 500);
    setStr("mapCenterName", 80);

    if (Array.isArray(body.heroStats)) {
      const cleanedStats = body.heroStats
        .slice(0, 4)
        .map((item: any) => ({
          value: String(item?.value ?? "").trim().slice(0, 16),
          label: String(item?.label ?? "").trim().slice(0, 40),
        }))
        .filter((item: any) => item.value || item.label);
      if (cleanedStats.length > 0) {
        patch.heroStats = cleanedStats;
        changedFields.push("heroStats");
      }
    }

    if (body.mapCenterLat !== undefined && body.mapCenterLat !== "") {
      const lat = Number(body.mapCenterLat);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
        return res.status(400).json({ error: "Ongeldige breedtegraad (latitude) voor kaartmiddelpunt." });
      }
      patch.mapCenterLat = Math.round(lat * 100000) / 100000;
      changedFields.push("mapCenterLat");
    }
    if (body.mapCenterLng !== undefined && body.mapCenterLng !== "") {
      const lng = Number(body.mapCenterLng);
      if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
        return res.status(400).json({ error: "Ongeldige lengtegraad (longitude) voor kaartmiddelpunt." });
      }
      patch.mapCenterLng = Math.round(lng * 100000) / 100000;
      changedFields.push("mapCenterLng");
    }

    if (typeof body.contactEmail === "string" && body.contactEmail.trim()) {
      if (!isValidEmailBasic(body.contactEmail)) {
        return res.status(400).json({ error: "Vul een geldig contact e-mailadres in." });
      }
      patch.contactEmail = body.contactEmail.trim();
      changedFields.push("contactEmail");
    }

    if (typeof body.facebookUrl === "string") {
      patch.facebookUrl = sanitizeSafeUrl(body.facebookUrl, false);
      changedFields.push("facebookUrl");
    }
    if (typeof body.instagramUrl === "string") {
      patch.instagramUrl = sanitizeSafeUrl(body.instagramUrl, false);
      changedFields.push("instagramUrl");
    }
    if (typeof body.notubizPortalUrl === "string") {
      patch.notubizPortalUrl = sanitizeSafeUrl(body.notubizPortalUrl, false);
      changedFields.push("notubizPortalUrl");
    }
    if (body.notubizTrackedSpeakers !== undefined) {
      const sanitizedSpeakers = sanitizeNotubizTrackedSpeakers(body.notubizTrackedSpeakers);
      for (const spk of sanitizedSpeakers) {
        if (spk.profileUrl && !isAllowedOfficialUrl(spk.profileUrl)) {
          return res.status(400).json({
            error: `Profiel-URL voor spreker '${spk.name}' moet een officieel NotuBiz-domein zijn (bijv. *.raadsinformatie.nl of *.notubiz.nl).`,
          });
        }
      }
      patch.notubizTrackedSpeakers = sanitizedSpeakers;
      changedFields.push("notubizTrackedSpeakers");
    }
    if (body.notubizClipMinDurationSec !== undefined) {
      const n = Number(body.notubizClipMinDurationSec);
      if (Number.isFinite(n) && n >= 3 && n <= 300) {
        patch.notubizClipMinDurationSec = Math.round(n);
        changedFields.push("notubizClipMinDurationSec");
      }
    }
    if (typeof body.notubizClipBurnSubtitles === "boolean") {
      patch.notubizClipBurnSubtitles = body.notubizClipBurnSubtitles;
      changedFields.push("notubizClipBurnSubtitles");
    }
    if (typeof body.notubizClipAutoScan === "boolean") {
      patch.notubizClipAutoScan = body.notubizClipAutoScan;
      changedFields.push("notubizClipAutoScan");
    }

    if (body.primaryColor !== undefined) {
      if (!isValidHexColor(body.primaryColor)) {
        return res.status(400).json({ error: "Primaire kleur moet een geldige hex-code zijn (bijv. #143627)." });
      }
      patch.primaryColor = body.primaryColor.trim().toUpperCase();
      changedFields.push("primaryColor");
    }
    if (body.accentColor !== undefined) {
      if (!isValidHexColor(body.accentColor)) {
        return res.status(400).json({ error: "Accentkleur moet een geldige hex-code zijn (bijv. #EAB308)." });
      }
      patch.accentColor = body.accentColor.trim().toUpperCase();
      changedFields.push("accentColor");
    }
    if (body.surfaceTone === "dark" || body.surfaceTone === "light") {
      patch.surfaceTone = body.surfaceTone;
      changedFields.push("surfaceTone");
    }
    if (body.mapPreset === "steenwijkerland" || body.mapPreset === "hoogeveen" || body.mapPreset === "custom") {
      patch.mapPreset = body.mapPreset;
      changedFields.push("mapPreset");
      if (patch.mapCenterLat === undefined && patch.mapCenterLng === undefined && body.mapPreset !== "custom") {
        const autoCenter = resolvePresetMapCenter(body.mapPreset, patch.municipalityName);
        patch.mapCenterLat = autoCenter.lat;
        patch.mapCenterLng = autoCenter.lng;
        if (!patch.mapCenterName) patch.mapCenterName = autoCenter.name;
      }
    } else if (patch.municipalityName && patch.mapCenterLat === undefined && patch.mapCenterLng === undefined) {
      const muniLower = patch.municipalityName.toLowerCase();
      if (muniLower.includes("hoogeveen")) {
        patch.mapCenterLat = 52.725;
        patch.mapCenterLng = 6.476;
        if (!patch.mapCenterName) patch.mapCenterName = "Hoogeveen";
      } else if (muniLower.includes("steenwijk")) {
        patch.mapCenterLat = 52.7885;
        patch.mapCenterLng = 6.1172;
        if (!patch.mapCenterName) patch.mapCenterName = "Steenwijk";
      }
    }
    if (body.councilProvider === "ibabs" || body.councilProvider === "notubiz") {
      patch.councilProvider = body.councilProvider;
      changedFields.push("councilProvider");
    }
    if (
      body.provinceProvider === "overijssel_notubiz" ||
      body.provinceProvider === "drenthe_go" ||
      body.provinceProvider === "disabled"
    ) {
      patch.provinceProvider = body.provinceProvider;
      changedFields.push("provinceProvider");
    }
    if (typeof body.provinceName === "string") {
      patch.provinceName = body.provinceName.trim().slice(0, 80);
      changedFields.push("provinceName");
    }
    if (typeof body.provincePortalUrl === "string") {
      const cleanProvUrl = sanitizeSafeUrl(body.provincePortalUrl, false);
      if (cleanProvUrl && !isAllowedOfficialUrl(cleanProvUrl)) {
        return res.status(400).json({
          error:
            "Provinciale portaal-URL moet een officieel overheidsdomein zijn (zoals https://www.drentsparlement.nl of https://overijssel.notubiz.nl).",
        });
      }
      patch.provincePortalUrl = cleanProvUrl;
      changedFields.push("provincePortalUrl");
    }
    const parseStringArray = (val: unknown, maxItems = 80, maxLen = 80): string[] => {
      const rawList = Array.isArray(val)
        ? val.map((x) => String(x || "").trim())
        : typeof val === "string"
          ? val.split(/[,;\n]+/).map((x) => x.trim())
          : [];
      return Array.from(
        new Set(rawList.map((s) => s.slice(0, maxLen)).filter((s) => s.length >= 2))
      ).slice(0, maxItems);
    };
    if (body.provinceOrgans !== undefined) {
      patch.provinceOrgans = parseStringArray(body.provinceOrgans, 12, 80);
      changedFields.push("provinceOrgans");
    }
    if (body.provinceIncludeKeywords !== undefined) {
      patch.provinceIncludeKeywords = parseStringArray(body.provinceIncludeKeywords, 80, 80);
      changedFields.push("provinceIncludeKeywords");
    }
    if (body.provinceExcludeKeywords !== undefined) {
      patch.provinceExcludeKeywords = parseStringArray(body.provinceExcludeKeywords, 80, 80);
      changedFields.push("provinceExcludeKeywords");
    }
    if (typeof body.provinceIncludeGeneric === "boolean") {
      patch.provinceIncludeGeneric = body.provinceIncludeGeneric;
      changedFields.push("provinceIncludeGeneric");
    }
    if (typeof body.provinceAutoDistributeWijken === "boolean") {
      patch.provinceAutoDistributeWijken = body.provinceAutoDistributeWijken;
      changedFields.push("provinceAutoDistributeWijken");
    }
    if (typeof body.autoSyncEnabled === "boolean") {
      patch.autoSyncEnabled = body.autoSyncEnabled;
      changedFields.push("autoSyncEnabled");
    }
    if (body.clearLogo === true) {
      patch.logoUrl = "";
      changedFields.push("logoUrl");
    }
    if (body.clearLogoDark === true) {
      patch.logoDarkUrl = "";
      changedFields.push("logoDarkUrl");
    }
    if (body.clearHeroBackground === true) {
      patch.heroBackgroundUrl = "";
      changedFields.push("heroBackgroundUrl");
    }

    const updated = savePublicPartySettings(patch, req.user?.username || "admin");
    invalidateVideoThumbnailCache();
    const db = getDb();
    invalidatePublicSiteSnapshot(db);
    if (
      changedFields.includes("partyName") ||
      changedFields.includes("partyShortName") ||
      changedFields.includes("municipalityName") ||
      changedFields.includes("mapPreset")
    ) {
      refreshCouncilTopicsWithActiveBranding(db, false);
    }
    recordPartySettingsAudit({
      actorUsername: req.user?.username || "admin",
      actorId: req.user?.id,
      action: "update_branding",
      changedFields,
      ip: getClientIp(req),
    });

    return res.json({
      success: true,
      message: "Partij-instellingen succesvol opgeslagen.",
      settings: updated,
    });
  });

  // 4. Admin: Upload party logo or dark logo (magic-byte validated image)
  router.post(
    "/api/admin/party-settings/logo",
    requireAuth,
    requireAdmin,
    brandingUpload.single("logo"),
    (req: any, res: any) => {
      if (!req.file) {
        return res.status(400).json({ error: "Geen logobestand ontvangen." });
      }
      const check = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "image");
      if (!check.valid) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore
        }
        return res.status(400).json({ error: check.reason || "Alleen PNG, JPG of WebP afbeeldingen zijn toegestaan." });
      }

      syncFileAcrossUploadDirs(req.file.path);
      const relUrl = `/uploads/branding/${req.file.filename}`;
      const variant = String(req.body?.variant || "primary").trim().toLowerCase();
      const patch: Partial<PublicPartySettings> =
        variant === "dark"
          ? { logoDarkUrl: relUrl }
          : variant === "favicon"
            ? { faviconUrl: relUrl }
            : variant === "hero"
              ? { heroBackgroundUrl: relUrl }
              : { logoUrl: relUrl };

      const updated = savePublicPartySettings(patch, req.user?.username || "admin");
      invalidateVideoThumbnailCache();
      invalidatePublicSiteSnapshot(getDb());
      recordPartySettingsAudit({
        actorUsername: req.user?.username || "admin",
        actorId: req.user?.id,
        action: `upload_${variant}_logo`,
        changedFields: Object.keys(patch),
        ip: getClientIp(req),
      });

      return res.json({
        success: true,
        url: relUrl,
        settings: updated,
      });
    }
  );

  // 5. Admin: Update sensitive financial & SMTP settings (requires step-up password + 2FA confirmation)
  router.put("/api/admin/party-settings/sensitive", loginLimiter, requireAuth, requireAdmin, async (req: any, res: any) => {
    const body = req.body || {};
    const stepUp = await verifyAdminStepUpAuth(req.user, body.currentPassword, body.totpCode);
    if (!stepUp.ok) {
      return res.status(stepUp.status || 403).json({
        error: stepUp.error,
        requiresTwoFactor: stepUp.requiresTwoFactor || false,
      });
    }

    const publicPatch: Partial<PublicPartySettings> = {};
    const vaultPatch: Record<string, any> = {};
    const changedFields: string[] = [];

    // Donation IBAN & account details
    if (body.donationIban !== undefined) {
      const ibanRes = normalizeAndValidateIban(body.donationIban);
      if (!ibanRes.valid) {
        return res.status(400).json({ error: "Ongeldig IBAN-formaat (bijv. NL91 ABNA 0417 1643 00)." });
      }
      publicPatch.donationIban = ibanRes.formatted;
      changedFields.push("donationIban");
      // Also mirror IBAN into membershipSettings for consistent display
      const db = getDb();
      if (!db.membershipSettings) db.membershipSettings = {};
      db.membershipSettings.bankIban = ibanRes.formatted;
      saveDb(db);
    }
    if (typeof body.donationAccountHolder === "string") {
      publicPatch.donationAccountHolder = body.donationAccountHolder.trim().slice(0, 120);
      changedFields.push("donationAccountHolder");
    }
    if (typeof body.donationDescription === "string") {
      publicPatch.donationDescription = body.donationDescription.trim().slice(0, 140);
      changedFields.push("donationDescription");
    }

    // Stripe keys
    if (typeof body.stripePublishableKey === "string") {
      const pk = body.stripePublishableKey.trim();
      if (pk && !/^pk_(test|live)_[A-Za-z0-9_]+$/.test(pk)) {
        return res.status(400).json({ error: "Stripe Publishable Key moet beginnen met pk_test_ of pk_live_." });
      }
      publicPatch.stripePublishableKey = pk;
      changedFields.push("stripePublishableKey");
    }
    if (typeof body.stripeSecretKey === "string" && body.stripeSecretKey.trim()) {
      const sk = body.stripeSecretKey.trim();
      if (!/^(sk|rk)_(test|live)_[A-Za-z0-9_]+$/.test(sk)) {
        return res.status(400).json({ error: "Stripe Secret Key moet beginnen met sk_test_, sk_live_ of rk_." });
      }
      vaultPatch.stripeSecretKey = sk;
      changedFields.push("stripeSecretKey");
    } else if (body.clearStripeSecretKey === true) {
      vaultPatch.stripeSecretKey = "";
      changedFields.push("stripeSecretKey(cleared)");
    }

    if (typeof body.stripeWebhookSecret === "string" && body.stripeWebhookSecret.trim()) {
      const wh = body.stripeWebhookSecret.trim();
      if (!/^whsec_[A-Za-z0-9_]+$/.test(wh)) {
        return res.status(400).json({ error: "Stripe Webhook Secret moet beginnen met whsec_." });
      }
      vaultPatch.stripeWebhookSecret = wh;
      changedFields.push("stripeWebhookSecret");
    } else if (body.clearStripeWebhookSecret === true) {
      vaultPatch.stripeWebhookSecret = "";
      changedFields.push("stripeWebhookSecret(cleared)");
    }

    // SMTP configuration
    if (typeof body.smtpHost === "string") {
      vaultPatch.smtpHost = body.smtpHost.trim().slice(0, 180);
      changedFields.push("smtpHost");
    }
    if (body.smtpPort !== undefined && String(body.smtpPort).trim() !== "") {
      const portNum = parseInt(String(body.smtpPort), 10);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        return res.status(400).json({ error: "Ongeldige SMTP-poort (kies bijv. 465 of 587)." });
      }
      vaultPatch.smtpPort = String(portNum);
      changedFields.push("smtpPort");
    }
    if (typeof body.smtpSecure === "boolean") {
      vaultPatch.smtpSecure = body.smtpSecure;
      changedFields.push("smtpSecure");
    }
    if (typeof body.smtpUser === "string") {
      vaultPatch.smtpUser = body.smtpUser.trim().slice(0, 180);
      changedFields.push("smtpUser");
    }
    if (typeof body.smtpFrom === "string") {
      vaultPatch.smtpFrom = body.smtpFrom.trim().slice(0, 220);
      changedFields.push("smtpFrom");
    }
    if (typeof body.smtpPass === "string" && body.smtpPass.trim()) {
      vaultPatch.smtpPass = body.smtpPass.trim();
      changedFields.push("smtpPass");
    } else if (body.clearSmtpPass === true) {
      vaultPatch.smtpPass = "";
      changedFields.push("smtpPass(cleared)");
    }

    const actor = req.user?.username || "admin";
    const updatedSettings =
      Object.keys(publicPatch).length > 0
        ? savePublicPartySettings(publicPatch, actor)
        : getEffectivePartySettings();

    if (Object.keys(vaultPatch).length > 0) {
      savePartyVaultSecrets(vaultPatch, actor);
    }

    recordPartySettingsAudit({
      actorUsername: actor,
      actorId: req.user?.id,
      action: "update_sensitive_settings",
      changedFields,
      ip: getClientIp(req),
    });

    // Notify primary contact/admin email about sensitive changes (best-effort)
    const notifyTarget = req.user?.email || updatedSettings.contactEmail;
    if (notifyTarget && changedFields.length > 0) {
      const subject = `[Beveiligingsmelding] Gevoelige partij-instellingen gewijzigd — ${updatedSettings.partyName}`;
      const html = `<p>Beheerder <strong>${escapeHtml(actor)}</strong> heeft zojuist gevoelige instellingen gewijzigd voor <strong>${escapeHtml(updatedSettings.partyName)}</strong>.</p><p><strong>Gewijzigde velden:</strong> ${escapeHtml(changedFields.join(", "))}</p><p><strong>Tijdstip:</strong> ${new Date().toLocaleString("nl-NL")}</p><p>Herkent u deze wijziging niet? Wijzig dan direct uw beheerderswachtwoord en controleer de instellingen.</p>`;
      sendTransactionalEmail(notifyTarget, subject, html).catch(() => {});
    }

    return res.json({
      success: true,
      message: "Gevoelige instellingen versleuteld opgeslagen in de kluis.",
      settings: updatedSettings,
      secrets: getMaskedPartySecretsStatus(),
    });
  });

  // 6. Admin: Send live SMTP test email
  router.post("/api/admin/party-settings/test-smtp", requireAuth, requireAdmin, async (req: any, res: any) => {
    const targetEmail = String(req.body?.email || req.user?.email || "").trim();
    if (!isValidEmailBasic(targetEmail)) {
      return res.status(400).json({ error: "Vul een geldig e-mailadres in om een testmail naar te verzenden." });
    }
    const settings = getEffectivePartySettings();
    const result = await sendTransactionalEmail(
      targetEmail,
      `SMTP Testmail — ${settings.partyName}`,
      `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:8px;"><h2 style="color:${escapeHtml(settings.primaryColor)};margin-top:0;">${escapeHtml(settings.partyName)}</h2><p>Deze testmail bevestigt dat uw SMTP-configuratie correct werkt voor nieuwsbrieven, wachtwoordherstel en systeemmeldingen.</p><p style="font-size:12px;color:#64748b;">Verzonden op ${new Date().toLocaleString("nl-NL")}</p></div>`,
      `SMTP Testmail van ${settings.partyName}. Uw e-mailinstellingen werken correct.`
    );
    if (!result.success) {
      return res.status(400).json({ error: result.error || "Kon testmail niet verzenden via SMTP." });
    }
    return res.json({
      success: true,
      message: `Testmail succesvol verzonden naar ${targetEmail}!`,
      messageId: result.messageId,
    });
  });

  // 7. Admin: Lookup / test NotuBiz municipality connection
  router.post("/api/admin/party-settings/test-notubiz", requireAuth, requireAdmin, async (req: any, res: any) => {
    try {
      const municipalityName = String(req.body?.municipalityName || "").trim();
      const organisationId = String(req.body?.organisationId || "").trim();
      const portalUrl = String(req.body?.portalUrl || "").trim();
      if (req.body?.lookupOnly === true) {
        const lookup = await discoverNotubizOrganisation(municipalityName || "Hoogeveen");
        return res.json({
          success: true,
          ...lookup,
          organisationId: lookup.found?.id || "",
          organisationName: lookup.found?.name || "",
          portalUrl: lookup.found?.portalUrl || "",
        });
      }
      const testRes = await testNotubizConnection({ municipalityName, organisationId, portalUrl });
      return res.status(testRes.ok ? 200 : 400).json(testRes);
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: `Kon geen verbinding maken met NotuBiz: ${err?.message || "onbekende fout"}`,
      });
    }
  });

  // 8. Admin: Trigger immediate NotuBiz council sync (supports retroactive daysBack + automatic wijk/dorp & dossier distribution)
  router.post("/api/admin/party-settings/sync-notubiz", requireAuth, requireAdmin, async (req: any, res: any) => {
    try {
      const rawDaysBack = req.body?.daysBack !== undefined ? Number(req.body.daysBack) : undefined;
      const daysBack =
        rawDaysBack !== undefined && Number.isFinite(rawDaysBack)
          ? Math.max(7, Math.min(1460, Math.round(rawDaysBack)))
          : undefined;
      const rawMaxMeetings = req.body?.maxMeetings !== undefined ? Number(req.body.maxMeetings) : undefined;
      const maxMeetings =
        rawMaxMeetings !== undefined && Number.isFinite(rawMaxMeetings)
          ? Math.max(1, Math.min(160, Math.round(rawMaxMeetings)))
          : undefined;
      const downloadPdfs =
        req.body?.downloadPdfs === undefined ? undefined : Boolean(req.body.downloadPdfs);

      const summary = await scrapeNotubizCouncilAgendas({
        organisationId: req.body?.organisationId ? String(req.body.organisationId).trim() : undefined,
        municipalityName: req.body?.municipalityName ? String(req.body.municipalityName).trim() : undefined,
        portalUrl: req.body?.portalUrl ? String(req.body.portalUrl).trim() : undefined,
        downloadPdfs,
        daysBack,
        maxMeetings,
      });
      return res.json({
        success: true,
        message: `NotuBiz synchronisatie voltooid (${summary.municipalityName}): ${summary.subMeetingsScraped} vergaderingen verwerkt, ${summary.topicsAdded} nieuw, ${summary.topicsUpdated} bijgewerkt, ${summary.documentsFound} stukken gevonden (${summary.wijkTopicsMatched} onderwerpen / ${summary.wijkLinksCreated ?? summary.wijkTopicsMatched} wijkkoppelingen actief op de wijkpagina's).`,
        summary,
      });
    } catch (err: any) {
      return res.status(500).json({
        error: err?.message || "Fout bij synchroniseren van NotuBiz raadsstukken.",
      });
    }
  });

  // 8a. Admin: Discover NotuBiz council speakers via official NotuBiz API (grouped & matched to party + fractieleden)
  router.post(
    "/api/admin/party-settings/notubiz-speakers/discover",
    requireAuth,
    requireAdmin,
    async (req: any, res: any) => {
      try {
        const organisationId =
          typeof req.body?.organisationId === "string" ? req.body.organisationId.trim() : undefined;
        const municipalityName =
          typeof req.body?.municipalityName === "string" ? req.body.municipalityName.trim() : undefined;
        const portalUrl = typeof req.body?.portalUrl === "string" ? req.body.portalUrl.trim() : undefined;
        const partyName = typeof req.body?.partyName === "string" ? req.body.partyName.trim() : undefined;
        const db = getDb();
        const localFractieleden = Array.isArray(db?.fractieleden) ? db.fractieleden : [];

        const discovered = await discoverNotubizPortalSpeakers({
          organisationId,
          municipalityName,
          portalUrl,
          partyName,
          localFractieleden,
        });

        return res.json({
          success: true,
          ...discovered,
        });
      } catch (err: any) {
        return res.status(400).json({
          error: err?.message || "Kon raadsleden niet ophalen uit NotuBiz.",
        });
      }
    }
  );

  // 8b. Admin: Test provincial scraper connection (Drents Parlement GO. vergaderen or Overijssel OpenRaadsinformatie)
  router.post("/api/admin/party-settings/test-province", requireAuth, requireAdmin, async (req: any, res: any) => {
    try {
      const provinceProvider =
        req.body?.provinceProvider === "drenthe_go" ||
        req.body?.provinceProvider === "overijssel_notubiz" ||
        req.body?.provinceProvider === "disabled"
          ? req.body.provinceProvider
          : undefined;
      const provincePortalUrl = typeof req.body?.provincePortalUrl === "string" ? req.body.provincePortalUrl.trim() : undefined;
      const provinceOrgans = Array.isArray(req.body?.provinceOrgans)
        ? req.body.provinceOrgans.map((o: any) => String(o || "").trim()).filter(Boolean)
        : typeof req.body?.provinceOrgans === "string"
          ? req.body.provinceOrgans.split(/[,;\n]+/).map((s: string) => s.trim()).filter(Boolean)
          : undefined;

      const testRes = await testProvincialConnection({
        provinceProvider,
        provincePortalUrl,
        provinceOrgans,
      });
      return res.status(testRes.ok ? 200 : 400).json(testRes);
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        message: `Kon geen verbinding maken met provinciaal portaal: ${err?.message || "onbekende fout"}`,
        sampleMeetings: [],
      });
    }
  });

  // 9. Admin: Apply neighborhood map preset (Hoogeveen or Steenwijkerland) into db.wijken
  router.post("/api/admin/party-settings/apply-map-preset", requireAuth, requireAdmin, (req: any, res: any) => {
    const preset = String(req.body?.preset || "").trim().toLowerCase();
    const mode = String(req.body?.mode || "replace").trim().toLowerCase(); // "replace" | "merge"

    if (preset !== "hoogeveen" && preset !== "steenwijkerland") {
      return res.status(400).json({ error: "Kies een geldige kaart-preset ('hoogeveen' of 'steenwijkerland')." });
    }

    const db = getDb();
    const existingWijken: any[] = Array.isArray(db.wijken) ? db.wijken : [];
    const presetRecords =
      preset === "hoogeveen"
        ? buildHoogeveenWijkenRecords()
        : BUURTKAART_43_WIJKEN.map((w, idx) => ({
            id: `swl-${w.slug}`,
            slug: w.slug,
            naam: w.naam,
            type: "kern",
            beschrijving: `Kern ${w.naam} in gemeente Steenwijkerland.`,
            speerpunten: [],
            keywords: [w.naam.toLowerCase()],
            order: idx + 1,
          }));

    if (mode === "merge") {
      const bySlug = new Map<string, any>();
      existingWijken.forEach((w) => {
        if (w?.slug) bySlug.set(String(w.slug).toLowerCase(), w);
      });
      presetRecords.forEach((rec) => {
        const key = rec.slug.toLowerCase();
        if (!bySlug.has(key)) {
          bySlug.set(key, rec);
        } else {
          const cur = bySlug.get(key);
          if (!Array.isArray(cur.keywords) || cur.keywords.length === 0) {
            cur.keywords = rec.keywords;
          }
          if (rec.svgPath) {
            cur.svgPath = rec.svgPath;
          }
        }
      });
      db.wijken = Array.from(bySlug.values());
    } else {
      // Preserve existing uploaded media/content if upgrading from an earlier preset of the same municipality
      const existingByCanonicalSlug = new Map<string, any>();
      existingWijken.forEach((w) => {
        if (!w?.slug) return;
        const rawKey = String(w.slug).toLowerCase();
        existingByCanonicalSlug.set(rawKey, w);
        const mappedKey = HOOGEVEEN_LEGACY_SLUG_MAP[rawKey];
        if (mappedKey && !existingByCanonicalSlug.has(mappedKey)) {
          existingByCanonicalSlug.set(mappedKey, w);
        }
      });
      db.wijken = presetRecords.map((rec) => {
        const prev = existingByCanonicalSlug.get(rec.slug.toLowerCase());
        if (!prev) return rec;
        return {
          ...rec,
          ...(prev.bannerUrl ? { bannerUrl: prev.bannerUrl } : {}),
          ...(prev.heroBannerUrl ? { heroBannerUrl: prev.heroBannerUrl } : {}),
          ...(prev.vertegenwoordiger ? { vertegenwoordiger: prev.vertegenwoordiger } : {}),
          ...(Array.isArray(prev.speerpunten) && prev.speerpunten.length > 0 ? { speerpunten: prev.speerpunten } : {}),
          ...(Array.isArray(prev.videos) && prev.videos.length > 0 ? { videos: prev.videos } : {}),
        };
      });
    }

    const dist = redistributeCouncilTopicsToWijken(db);
    saveDb(db);

    const presetCenter = resolvePresetMapCenter(preset, preset === "hoogeveen" ? "Hoogeveen" : "Steenwijkerland");
    const updatedSettings = savePublicPartySettings(
      {
        mapPreset: preset,
        municipalityName: preset === "hoogeveen" ? "Hoogeveen" : "Steenwijkerland",
        mapCenterLat: presetCenter.lat,
        mapCenterLng: presetCenter.lng,
        mapCenterName: presetCenter.name,
        ...(preset === "hoogeveen"
          ? {
              councilProvider: "notubiz" as const,
              notubizMunicipalityName: "Gemeente Hoogeveen",
              notubizOrganisationId: "572",
              notubizPortalUrl: "https://hoogeveen.raadsinformatie.nl",
              provinceProvider: "drenthe_go" as const,
              provinceName: "Drenthe",
              provincePortalUrl: "https://www.drentsparlement.nl",
              provinceOrgans: ["Provinciale-Staten-PS", "Statencommissie"],
              provinceIncludeGeneric: true,
              provinceAutoDistributeWijken: true,
            }
          : {
              councilProvider: "ibabs" as const,
              provinceProvider: "overijssel_notubiz" as const,
              provinceName: "Overijssel",
              provincePortalUrl: "https://overijssel.notubiz.nl",
              provinceOrgans: [],
            }),
      },
      req.user?.username || "admin"
    );

    invalidateVideoThumbnailCache();
    invalidatePublicSiteSnapshot(db);
    recordPartySettingsAudit({
      actorUsername: req.user?.username || "admin",
      actorId: req.user?.id,
      action: `apply_map_preset_${preset}`,
      changedFields: ["mapPreset", "wijken"],
      ip: getClientIp(req),
    });

    return res.json({
      success: true,
      message: `${db.wijken.length} wijken en kernen voor ${preset === "hoogeveen" ? "Gemeente Hoogeveen" : "Gemeente Steenwijkerland"} geladen en gekoppeld.`,
      wijkenCount: db.wijken.length,
      distribution: dist,
      settings: updatedSettings,
    });
  });

  // 10. Admin: Re-run automatic wijk/kern keyword distribution on all council topics (retroactive)
  router.post("/api/admin/party-settings/redistribute-wijken", requireAuth, requireAdmin, async (_req: any, res: any) => {
    const db = getDb();
    const dist = redistributeCouncilTopicsToWijken(db);
    saveDb(db);

    let dossierSync = null;
    let provinceDist = null;
    try {
      const party = getEffectivePartySettings();
      if (party.councilProvider === "notubiz") {
        dossierSync = await syncNotubizAgendaToDossiers({ pdfExtractBudget: 6 });
      }
      if (party.provinceProvider !== "disabled" && party.provinceAutoDistributeWijken !== false) {
        provinceDist = await redistributeActiveProvincialDocumentsToWijken();
      }
    } catch {
      // non-fatal
    }

    return res.json({
      success: true,
      message: `${dist.topicsMatched} van ${dist.topicsProcessed} raadsonderwerpen automatisch gekoppeld aan wijken en dorpen (${dist.totalLinksCreated} wijkkoppelingen${provinceDist && provinceDist.totalLinksCreated > 0 ? `, +${provinceDist.totalLinksCreated} provinciale wijkkoppelingen (${provinceDist.provinceName})` : ""}${dossierSync && (dossierSync.newDocsAdded > 0 || dossierSync.upgradedWijkenCount > 0) ? `, +${dossierSync.newDocsAdded} dossierstukken, ${dossierSync.upgradedWijkenCount} bijgewerkt` : ""}).`,
      distribution: dist,
      provinceDistribution: provinceDist,
      dossierSync,
    });
  });

  // 11. Admin: Update keywords of a specific wijk/dorp directly (and redistribute retroactively)
  router.put("/api/admin/party-settings/wijk-keywords/:slug", requireAuth, requireAdmin, async (req: any, res: any) => {
    const slug = String(req.params.slug || "").trim().toLowerCase();
    const rawKeywords = req.body?.keywords;
    const keywords: string[] = Array.isArray(rawKeywords)
      ? rawKeywords.map((k) => String(k || "").trim()).filter((k) => k.length >= 2).slice(0, 60)
      : typeof rawKeywords === "string"
        ? rawKeywords
            .split(/[,;\n]+/)
            .map((k) => k.trim())
            .filter((k) => k.length >= 2)
            .slice(0, 60)
        : [];

    const db = getDb();
    const wijken: any[] = Array.isArray(db.wijken) ? db.wijken : [];
    const target = wijken.find((w) => String(w?.slug || "").toLowerCase() === slug);
    if (!target) {
      return res.status(404).json({ error: "Wijk of dorp niet gevonden." });
    }
    target.keywords = keywords;
    target.updatedAt = new Date().toISOString();
    const dist = redistributeCouncilTopicsToWijken(db);
    saveDb(db);

    try {
      const party = getEffectivePartySettings();
      if (party.councilProvider === "notubiz") {
        await syncNotubizAgendaToDossiers({ pdfExtractBudget: 4 });
      }
    } catch {
      // non-fatal
    }

    return res.json({
      success: true,
      wijk: target,
      distribution: dist,
    });
  });

  // 12. Admin: Clean starter reset for a new partner party (step-up password + 2FA required)
  // Wipes OSL/Steenwijkerland demo data (photos, names, articles, events, toezeggingen) while keeping
  // admin accounts, party settings, Vault secrets, and current wijken intact.
  router.post(
    "/api/admin/party-settings/reset-starter-content",
    loginLimiter,
    requireAuth,
    requireAdmin,
    async (req: any, res: any) => {
      const body = req.body || {};
      const stepUp = await verifyAdminStepUpAuth(req.user, body.currentPassword, body.totpCode);
      if (!stepUp.ok) {
        return res.status(stepUp.status || 403).json({
          error: stepUp.error,
          requiresTwoFactor: stepUp.requiresTwoFactor || false,
        });
      }

      const currentSettings = getEffectivePartySettings();
      const updatedSettings = savePublicPartySettings(
        {
          isBlankStarter: true,
          heroBackgroundUrl: currentSettings.heroBackgroundUrl || "",
        },
        req.user?.username || "admin"
      );

      const db = getDb();
      resetDatabaseToCleanPartyStarter(db, updatedSettings, {
        keepExistingWijken: body.keepExistingWijken !== false,
      });
      clearAllToezeggingenFromDb();
      invalidateVideoThumbnailCache();
      invalidatePublicSiteSnapshot(db);

      recordPartySettingsAudit({
        actorUsername: req.user?.username || "admin",
        actorId: req.user?.id,
        action: "reset_starter_content",
        changedFields: ["starterReset", "fractieleden", "news", "speerpunten", "events"],
        ip: getClientIp(req),
      });

      return res.json({
        success: true,
        message:
          "Website succesvol opgeschoond voor een nieuwe partij: alle voorbeelddata en afbeeldingen van Steenwijkerland zijn verwijderd. Er staan nu 1 start-raadslid en 1 welkomstbericht klaar.",
        settings: updatedSettings,
      });
    }
  );

  // 13. Admin: Save configured other council parties & manifesto passages (retroactively refreshes council topics)
  router.put("/api/admin/party-settings/other-parties", requireAuth, requireAdmin, (req: any, res: any) => {
    const rawManifestos = req.body?.manifestos;
    if (!Array.isArray(rawManifestos)) {
      return res.status(400).json({ error: "Ongeldig formaat: 'manifestos' moet een lijst zijn." });
    }

    const saved = saveOtherPartiesManifestos(rawManifestos, req.user?.username || "admin");
    const meta = getOtherPartiesManifestosMeta();
    const db = getDb();
    const topicsUpdated = refreshCouncilTopicsWithActiveBranding(db, true);

    recordPartySettingsAudit({
      actorUsername: req.user?.username || "admin",
      actorId: req.user?.id,
      action: "update_other_parties_manifestos",
      changedFields: [`otherParties(${saved.length})`, `passages(${meta.totalPassages})`],
      ip: getClientIp(req),
    });

    return res.json({
      success: true,
      message: `${saved.length} raadsfracties (${meta.totalPassages} programmapassages) opgeslagen en ${topicsUpdated} raadsonderwerpen direct bijgewerkt.`,
      manifestos: saved,
      meta,
      topicsUpdated,
    });
  });

  // 14. Admin: Apply a preset for other council parties ("hoogeveen" | "steenwijkerland" | "empty")
  router.post("/api/admin/party-settings/other-parties/preset", requireAuth, requireAdmin, (req: any, res: any) => {
    const preset = String(req.body?.preset || "").trim().toLowerCase();
    if (preset !== "hoogeveen" && preset !== "steenwijkerland" && preset !== "empty") {
      return res.status(400).json({ error: "Kies een geldige preset: hoogeveen, steenwijkerland of empty." });
    }

    const sourceList =
      preset === "hoogeveen"
        ? HOOGEVEEN_OTHER_PARTIES_MANIFESTOS
        : preset === "steenwijkerland"
          ? OTHER_PARTIES_MANIFESTOS
          : [];

    const saved = saveOtherPartiesManifestos(sourceList, req.user?.username || "admin");
    const meta = getOtherPartiesManifestosMeta();
    const db = getDb();
    const topicsUpdated = refreshCouncilTopicsWithActiveBranding(db, true);

    recordPartySettingsAudit({
      actorUsername: req.user?.username || "admin",
      actorId: req.user?.id,
      action: `apply_other_parties_preset_${preset}`,
      changedFields: ["otherPartiesManifestos"],
      ip: getClientIp(req),
    });

    const label =
      preset === "hoogeveen"
        ? "Gemeente Hoogeveen basislijst"
        : preset === "steenwijkerland"
          ? "Gemeente Steenwijkerland (8 raadsfracties)"
          : "Lege lijst";

    return res.json({
      success: true,
      message: `${label} geladen (${saved.length} fracties, ${meta.totalPassages} passages) en ${topicsUpdated} raadsonderwerpen bijgewerkt.`,
      manifestos: saved,
      meta,
      topicsUpdated,
    });
  });

  // 15. Admin: Upload election manifesto PDF for another council party (magic-byte validated PDF)
  router.post(
    "/api/admin/party-settings/other-parties/upload-pdf",
    requireAuth,
    requireAdmin,
    programPdfUpload.single("file"),
    (req: any, res: any) => {
      if (!req.file) {
        return res.status(400).json({ error: "Geen PDF-bestand ontvangen." });
      }
      const ext = path.extname(req.file.originalname || "").toLowerCase();
      if (ext !== ".pdf") {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore
        }
        return res.status(400).json({ error: "Alleen PDF-bestanden zijn toegestaan voor verkiezingsprogramma's." });
      }
      const check = validateUploadedFileOnDisk(req.file.path, req.file.originalname, "document");
      if (!check.valid) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore
        }
        return res.status(400).json({ error: check.reason || "Ongeldig PDF-bestand." });
      }

      syncFileAcrossUploadDirs(req.file.path);
      const relUrl = `/uploads/party-programs/${req.file.filename}`;
      return res.json({
        success: true,
        url: relUrl,
        filename: req.file.originalname,
        message: "Verkiezingsprogramma (PDF) succesvol geüpload.",
      });
    }
  );

  return router;
}
