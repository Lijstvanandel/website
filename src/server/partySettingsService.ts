import bcrypt from "bcryptjs";
import crypto from "crypto";
import { getKvValue, setKvValue } from "./sqliteDatabase.js";
import { loadVaultKv, saveVaultKv, saveVaultItem } from "./vaultDatabase.js";
import { isTwoFactorActiveForUser, decryptTotpSecret, verifyTotpCode } from "./twoFactorService.js";

export type MapPresetId = "steenwijkerland" | "hoogeveen" | "custom";
export type CouncilProviderId = "ibabs" | "notubiz";

export interface PublicPartySettings {
  partyName: string;
  partyShortName: string;
  slogan: string;
  portalSubtitle: string;
  twoFactorIssuer: string;
  municipalityName: string;
  logoUrl: string;
  logoDarkUrl: string;
  faviconUrl: string;
  contactEmail: string;
  postalAddress: string;
  facebookUrl: string;
  instagramUrl: string;
  primaryColor: string;
  accentColor: string;
  surfaceTone: "dark" | "light";
  donationIban: string;
  donationAccountHolder: string;
  donationDescription: string;
  stripePublishableKey: string;
  mapPreset: MapPresetId;
  councilProvider: CouncilProviderId;
  notubizMunicipalityName: string;
  notubizOrganisationId: string;
  notubizPortalUrl: string;
  autoSyncEnabled: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export interface PartyVaultSecrets {
  smtpHost?: string;
  smtpPort?: string;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom?: string;
  stripeSecretKey?: string;
  stripeWebhookSecret?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface EffectiveSmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  source: "vault" | "env" | "none";
}

export interface EffectiveStripeConfig {
  publishableKey: string;
  secretKey: string;
  webhookSecret: string;
  source: "vault" | "env" | "none";
}

export interface MaskedPartySecretsStatus {
  smtpConfigured: boolean;
  smtpSource: "vault" | "env" | "none";
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  smtpUser: string;
  smtpFrom: string;
  hasSmtpPass: boolean;
  smtpPassHint: string;
  stripeConfigured: boolean;
  stripeSource: "vault" | "env" | "none";
  hasStripeSecretKey: boolean;
  stripeSecretKeyHint: string;
  hasStripeWebhookSecret: boolean;
  stripeWebhookSecretHint: string;
  updatedAt?: string;
  updatedBy?: string;
}

const PARTY_SETTINGS_KV_KEY = "partySettings";
const PARTY_SECRETS_VAULT_KEY = "partySecrets";

export const DEFAULT_HEX_PRIMARY = "#143627";
export const DEFAULT_HEX_ACCENT = "#EAB308";

export function isValidHexColor(val: unknown): val is string {
  return typeof val === "string" && /^#[0-9a-fA-F]{6}$/.test(val.trim());
}

export function isValidEmailBasic(val: unknown): boolean {
  if (typeof val !== "string") return false;
  const trimmed = val.trim();
  return trimmed.length >= 5 && trimmed.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function sanitizeSafeUrl(val: unknown, allowRelative = false): string {
  if (typeof val !== "string") return "";
  const trimmed = val.trim().slice(0, 500);
  if (!trimmed) return "";
  if (allowRelative && trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return "";
  }
  return "";
}

export function normalizeAndValidateIban(raw: unknown): { valid: boolean; formatted: string } {
  if (typeof raw !== "string") return { valid: false, formatted: "" };
  const compact = raw.replace(/\s+/g, "").toUpperCase();
  if (!compact) return { valid: true, formatted: "" };
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/.test(compact)) {
    return { valid: false, formatted: compact };
  }
  // Format in groups of 4 for clean display (e.g. NL91 RBRB 0823 4192 11)
  const formatted = compact.replace(/(.{4})/g, "$1 ").trim();
  return { valid: true, formatted };
}

export function maskSecretHint(secret: string | undefined | null, prefixLen = 0): string {
  const clean = String(secret || "").trim();
  if (!clean) return "";
  const tail = clean.length >= 4 ? clean.slice(-4) : "••••";
  if (prefixLen > 0 && clean.length > prefixLen + 4) {
    return `${clean.slice(0, prefixLen)}••••${tail}`;
  }
  return `••••••••${tail}`;
}

export function getDefaultPartySettings(): PublicPartySettings {
  const envDomain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  const partyName = (process.env.PARTY_NAME || "Onafhankelijk Steenwijkerland").trim();
  const partyShortName = (process.env.PARTY_SHORT_NAME || "OSL").trim();
  const contactEmail = (
    process.env.PARTY_CONTACT_EMAIL ||
    process.env.SMTP_USER ||
    `info@${envDomain}`
  ).trim();
  const providerRaw = (process.env.COUNCIL_PROVIDER || "ibabs").trim().toLowerCase();
  const councilProvider: CouncilProviderId = providerRaw === "notubiz" ? "notubiz" : "ibabs";
  const mapRaw = (process.env.MAP_PRESET || (councilProvider === "notubiz" ? "hoogeveen" : "steenwijkerland"))
    .trim()
    .toLowerCase();
  const mapPreset: MapPresetId =
    mapRaw === "hoogeveen" ? "hoogeveen" : mapRaw === "custom" ? "custom" : "steenwijkerland";

  return {
    partyName,
    partyShortName,
    slogan: (
      process.env.PARTY_TAGLINE ||
      "Een lokale stem voor Steenwijkerland. Voor lokale binding, behoud van natuur en bestuur dichtbij de inwoner."
    ).trim(),
    portalSubtitle: (process.env.PARTY_PORTAL_SUBTITLE || "Ledenportaal Steenwijkerland").trim(),
    twoFactorIssuer: (process.env.TWO_FACTOR_ISSUER || partyName).trim(),
    municipalityName: (
      process.env.MUNICIPALITY_NAME || (mapPreset === "hoogeveen" ? "Hoogeveen" : "Steenwijkerland")
    ).trim(),
    logoUrl: "",
    logoDarkUrl: "",
    faviconUrl: "",
    contactEmail,
    postalAddress: (process.env.PARTY_ADDRESS || "Vendelweg 1, 8331 XE Steenwijk").trim(),
    facebookUrl: "https://www.facebook.com/onafhankelijksteenwijkerland",
    instagramUrl: "https://www.instagram.com/onafhankelijksteenwijkerland",
    primaryColor: DEFAULT_HEX_PRIMARY,
    accentColor: DEFAULT_HEX_ACCENT,
    surfaceTone: "dark",
    donationIban: "NL91 RBRB 0823 4192 11",
    donationAccountHolder: partyName,
    donationDescription: `Donatie ${partyName}`,
    stripePublishableKey: (process.env.STRIPE_PUBLISHABLE_KEY || "").trim(),
    mapPreset,
    councilProvider,
    notubizMunicipalityName: (process.env.NOTUBIZ_MUNICIPALITY_NAME || "Gemeente Hoogeveen").trim(),
    notubizOrganisationId: (process.env.COUNCIL_ORG_ID || process.env.NOTUBIZ_ORG_ID || "").trim(),
    notubizPortalUrl: (process.env.NOTUBIZ_PORTAL_URL || "https://hoogeveen.notubiz.nl").trim(),
    autoSyncEnabled: true,
  };
}

export function getEffectivePartySettings(): PublicPartySettings {
  const defaults = getDefaultPartySettings();
  let stored: Partial<PublicPartySettings> | null = null;
  try {
    stored = getKvValue<Partial<PublicPartySettings>>(PARTY_SETTINGS_KV_KEY);
  } catch {
    stored = null;
  }
  if (!stored || typeof stored !== "object") {
    return defaults;
  }

  return {
    ...defaults,
    ...stored,
    partyName: (stored.partyName || defaults.partyName).trim(),
    partyShortName: (stored.partyShortName ?? defaults.partyShortName).trim(),
    slogan: (stored.slogan ?? defaults.slogan).trim(),
    portalSubtitle: (stored.portalSubtitle || defaults.portalSubtitle).trim(),
    twoFactorIssuer: (stored.twoFactorIssuer || stored.partyName || defaults.twoFactorIssuer).trim(),
    municipalityName: (stored.municipalityName || defaults.municipalityName).trim(),
    primaryColor: isValidHexColor(stored.primaryColor) ? stored.primaryColor.trim() : defaults.primaryColor,
    accentColor: isValidHexColor(stored.accentColor) ? stored.accentColor.trim() : defaults.accentColor,
    surfaceTone: stored.surfaceTone === "light" ? "light" : "dark",
    mapPreset:
      stored.mapPreset === "hoogeveen" || stored.mapPreset === "custom" || stored.mapPreset === "steenwijkerland"
        ? stored.mapPreset
        : defaults.mapPreset,
    councilProvider: stored.councilProvider === "notubiz" ? "notubiz" : "ibabs",
    stripePublishableKey: (stored.stripePublishableKey || defaults.stripePublishableKey).trim(),
  };
}

export function savePublicPartySettings(
  patch: Partial<PublicPartySettings>,
  updatedBy: string
): PublicPartySettings {
  const current = getEffectivePartySettings();
  const next: PublicPartySettings = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  setKvValue(PARTY_SETTINGS_KV_KEY, next);
  return next;
}

export function loadPartyVaultSecrets(): PartyVaultSecrets {
  try {
    const raw = loadVaultKv<PartyVaultSecrets>(PARTY_SECRETS_VAULT_KEY);
    if (raw && typeof raw === "object") return raw;
  } catch {
    // Vault might not be initialized yet during early boot
  }
  return {};
}

export function savePartyVaultSecrets(
  patch: Partial<PartyVaultSecrets>,
  updatedBy: string
): PartyVaultSecrets {
  const current = loadPartyVaultSecrets();
  const next: PartyVaultSecrets = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  saveVaultKv(PARTY_SECRETS_VAULT_KEY, next);
  return next;
}

export function getEffectiveSmtpConfig(): EffectiveSmtpConfig {
  const vault = loadPartyVaultSecrets();
  const settings = getEffectivePartySettings();

  const vaultHost = (vault.smtpHost || "").trim();
  const vaultUser = (vault.smtpUser || "").trim();
  const vaultPass = (vault.smtpPass || "").trim();

  if (vaultHost && vaultUser && vaultPass) {
    const port = parseInt(String(vault.smtpPort || "465"), 10) || 465;
    const secure = typeof vault.smtpSecure === "boolean" ? vault.smtpSecure : port === 465;
    const from =
      (vault.smtpFrom || "").trim() ||
      `"${settings.partyName.replace(/"/g, "")}" <${vaultUser}>`;
    return {
      host: vaultHost,
      port,
      secure,
      user: vaultUser,
      pass: vaultPass,
      from,
      source: "vault",
    };
  }

  const envHost = (process.env.SMTP_HOST || "").trim();
  const envUser = (process.env.SMTP_USER || "").trim();
  const envPass = (process.env.SMTP_PASS || "").trim();
  if (envHost && envUser && envPass) {
    const port = parseInt(process.env.SMTP_PORT || "465", 10) || 465;
    const secure =
      process.env.SMTP_SECURE === "true" ||
      process.env.SMTP_SECURE === "ssl" ||
      port === 465;
    const from =
      (process.env.SMTP_FROM || "").trim() ||
      `"${settings.partyName.replace(/"/g, "")}" <${envUser}>`;
    return {
      host: envHost,
      port,
      secure,
      user: envUser,
      pass: envPass,
      from,
      source: "env",
    };
  }

  return {
    host: vaultHost || envHost,
    port: parseInt(String(vault.smtpPort || process.env.SMTP_PORT || "465"), 10) || 465,
    secure: true,
    user: vaultUser || envUser,
    pass: "",
    from:
      (vault.smtpFrom || process.env.SMTP_FROM || "").trim() ||
      `"${settings.partyName.replace(/"/g, "")}" <${settings.contactEmail}>`,
    source: "none",
  };
}

export function getEffectiveStripeConfig(): EffectiveStripeConfig {
  const vault = loadPartyVaultSecrets();
  const settings = getEffectivePartySettings();

  const vaultSecret = (vault.stripeSecretKey || "").trim();
  const vaultWebhook = (vault.stripeWebhookSecret || "").trim();
  const envSecret = (process.env.STRIPE_SECRET_KEY || "").trim();
  const envWebhook = (process.env.STRIPE_WEBHOOK_SECRET || "").trim();

  const secretKey = vaultSecret || envSecret;
  const webhookSecret = vaultWebhook || envWebhook;
  const publishableKey = (settings.stripePublishableKey || process.env.STRIPE_PUBLISHABLE_KEY || "").trim();
  const source: "vault" | "env" | "none" = vaultSecret ? "vault" : envSecret ? "env" : "none";

  return {
    publishableKey,
    secretKey,
    webhookSecret,
    source,
  };
}

export function getMaskedPartySecretsStatus(): MaskedPartySecretsStatus {
  const vault = loadPartyVaultSecrets();
  const smtp = getEffectiveSmtpConfig();
  const stripe = getEffectiveStripeConfig();

  return {
    smtpConfigured: smtp.source !== "none",
    smtpSource: smtp.source,
    smtpHost: smtp.host,
    smtpPort: String(smtp.port),
    smtpSecure: smtp.secure,
    smtpUser: smtp.user,
    smtpFrom: smtp.from,
    hasSmtpPass: Boolean(smtp.pass),
    smtpPassHint: maskSecretHint(smtp.pass),
    stripeConfigured: Boolean(stripe.secretKey),
    stripeSource: stripe.source,
    hasStripeSecretKey: Boolean(stripe.secretKey),
    stripeSecretKeyHint: maskSecretHint(stripe.secretKey, 7),
    hasStripeWebhookSecret: Boolean(stripe.webhookSecret),
    stripeWebhookSecretHint: maskSecretHint(stripe.webhookSecret, 6),
    updatedAt: vault.updatedAt,
    updatedBy: vault.updatedBy,
  };
}

/**
 * Step-up authentication for sensitive party settings (IBAN, Stripe secrets, SMTP credentials).
 * Requires valid current password AND (when 2FA is active on the admin account) a valid TOTP code.
 */
export async function verifyAdminStepUpAuth(
  user: any,
  currentPassword: unknown,
  totpCode: unknown
): Promise<{ ok: boolean; status?: number; error?: string; requiresTwoFactor?: boolean }> {
  if (!user || !user.passwordHash) {
    return { ok: false, status: 401, error: "Beheerderssessie ongeldig." };
  }
  const passStr = typeof currentPassword === "string" ? currentPassword : "";
  if (!passStr) {
    return {
      ok: false,
      status: 400,
      error: "Vul uw huidige beheerderswachtwoord in om gevoelige instellingen op te slaan.",
    };
  }
  const passwordValid = await bcrypt.compare(passStr, user.passwordHash);
  if (!passwordValid) {
    return { ok: false, status: 403, error: "Onjuist beheerderswachtwoord." };
  }

  if (isTwoFactorActiveForUser(user)) {
    const codeStr = typeof totpCode === "string" ? totpCode.trim() : "";
    if (!codeStr) {
      return {
        ok: false,
        status: 400,
        requiresTwoFactor: true,
        error: "Vul uw 6-cijferige Google Authenticator code in om deze wijziging te bevestigen.",
      };
    }
    const decrypted = decryptTotpSecret(user.twoFactorSecret);
    if (!decrypted) {
      return { ok: false, status: 500, error: "2FA-sleutel op dit account kon niet worden geverifieerd." };
    }
    const totpRes = verifyTotpCode(decrypted, codeStr, {
      lastUsedStep: typeof user.twoFactorLastUsedStep === "number" ? user.twoFactorLastUsedStep : undefined,
    });
    if (!totpRes.valid || typeof totpRes.matchedStep !== "number") {
      return {
        ok: false,
        status: 403,
        requiresTwoFactor: true,
        error: totpRes.replayed
          ? "Deze 2FA-code is al gebruikt. Wacht op een nieuwe 6-cijferige code."
          : "Ongeldige 2FA-verificatiecode.",
      };
    }
    user.twoFactorLastUsedStep = totpRes.matchedStep;
    saveVaultItem("users", user);
  }

  return { ok: true };
}

export function recordPartySettingsAudit(entry: {
  actorUsername: string;
  actorId?: string;
  action: string;
  changedFields: string[];
  ip?: string;
}) {
  try {
    saveVaultItem("auditLogs", {
      id: `pset-${crypto.randomUUID()}`,
      type: "party_settings",
      action: entry.action,
      actor: entry.actorUsername,
      actorId: entry.actorId || "",
      changedFields: entry.changedFields,
      ip: entry.ip || "",
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.warn("[PARTY SETTINGS AUDIT WARN]", err);
  }
}
