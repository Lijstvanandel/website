import bcrypt from "bcryptjs";
import crypto from "crypto";
import { getKvValue, setKvValue } from "./sqliteDatabase.js";
import { loadVaultKv, saveVaultKv, saveVaultItem } from "./vaultDatabase.js";
import { isTwoFactorActiveForUser, decryptTotpSecret, verifyTotpCode } from "./twoFactorService.js";
import {
  OTHER_PARTIES_MANIFESTOS,
  type OtherPartyManifesto,
  type PartyManifestoPassage,
} from "../data/otherPartiesPrograms.js";
import type { StandpuntBrandingContext } from "../lib/standpuntMatcher.js";

export type MapPresetId = "steenwijkerland" | "hoogeveen" | "custom";
export type CouncilProviderId = "ibabs" | "notubiz";
export type ProvinceProviderId = "overijssel_notubiz" | "drenthe_go" | "disabled";

export const DRENTHE_MUNICIPALITY_NAMES = [
  "hoogeveen",
  "assen",
  "emmen",
  "coevorden",
  "meppel",
  "midden-drenthe",
  "westerveld",
  "noordenveld",
  "tynaarlo",
  "aa en hunze",
  "borger-odoorn",
  "de wolden",
] as const;

export function isDrentheMunicipalityName(name?: string | null): boolean {
  const clean = String(name || "").trim().toLowerCase().replace(/^gemeente\s+/, "");
  if (!clean) return false;
  return DRENTHE_MUNICIPALITY_NAMES.some((m) => clean === m || clean.includes(m));
}

export interface HeroStatItem {
  value: string;
  label: string;
}

export interface NotubizTrackedSpeaker {
  id: string;
  name: string;
  partyName?: string;
  notubizMemberId?: string;
  notubizPersonId?: string;
  notubizSpeakerId?: string;
  profileUrl?: string;
  fractielidId?: string;
  photoUrl?: string;
  enabled: boolean;
}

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
  heroBackgroundUrl: string;
  heroBadgeText: string;
  heroHeadlineLine1: string;
  heroHeadlineLine2: string;
  heroHeadlineLine3: string;
  heroDescription: string;
  heroStats: HeroStatItem[];
  contactEmail: string;
  postalAddress: string;
  kvkNumber: string;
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
  mapCenterLat: number;
  mapCenterLng: number;
  mapCenterName: string;
  councilProvider: CouncilProviderId;
  notubizMunicipalityName: string;
  notubizOrganisationId: string;
  notubizPortalUrl: string;
  notubizTrackedSpeakers: NotubizTrackedSpeaker[];
  notubizClipMinDurationSec: number;
  notubizClipBurnSubtitles: boolean;
  notubizClipAutoScan: boolean;
  provinceProvider: ProvinceProviderId;
  provinceName: string;
  provincePortalUrl: string;
  provinceOrgans: string[];
  provinceIncludeKeywords: string[];
  provinceExcludeKeywords: string[];
  provinceIncludeGeneric: boolean;
  provinceAutoDistributeWijken: boolean;
  autoSyncEnabled: boolean;
  isBlankStarter?: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export function sanitizeNotubizTrackedSpeakers(raw: unknown): NotubizTrackedSpeaker[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: NotubizTrackedSpeaker[] = [];
  for (const item of raw.slice(0, 60)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const name = String(obj.name || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!name) continue;
    const idRaw = String(obj.id || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
    const id = idRaw || `nb-spk-${crypto.createHash("sha256").update(name.toLowerCase()).digest("hex").slice(0, 10)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const cleanId = (v: unknown) => {
      const s = String(v || "").trim().replace(/[^0-9a-zA-Z_-]/g, "").slice(0, 40);
      return s || undefined;
    };
    const profileUrl = sanitizeSafeUrl(obj.profileUrl, false) || undefined;
    const photoUrl = sanitizeSafeUrl(obj.photoUrl, true) || undefined;

    out.push({
      id,
      name,
      partyName: String(obj.partyName || "").replace(/\s+/g, " ").trim().slice(0, 120) || undefined,
      notubizMemberId: cleanId(obj.notubizMemberId),
      notubizPersonId: cleanId(obj.notubizPersonId),
      notubizSpeakerId: cleanId(obj.notubizSpeakerId),
      profileUrl,
      fractielidId: cleanId(obj.fractielidId),
      photoUrl,
      enabled: obj.enabled === undefined ? true : Boolean(obj.enabled),
    });
  }
  return out;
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
const OTHER_PARTIES_KV_KEY = "otherPartiesManifestos";
const OTHER_PARTIES_META_KV_KEY = "otherPartiesManifestosMeta";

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

/** Verzonnen rekeningnummer dat eerder als standaard in de code stond. Mag nergens als betaalgegeven verschijnen. */
const FICTIONAL_IBAN = "NL91RBRB0823419211";

export function withoutFictionalIban(iban: unknown): string {
  const value = typeof iban === "string" ? iban.trim() : "";
  return value.replace(/\s+/g, "").toUpperCase() === FICTIONAL_IBAN ? "" : value;
}

export function normalizeAndValidateIban(raw: unknown): { valid: boolean; formatted: string } {
  if (typeof raw !== "string") return { valid: false, formatted: "" };
  const compact = raw.replace(/\s+/g, "").toUpperCase();
  if (!compact) return { valid: true, formatted: "" };
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/.test(compact)) {
    return { valid: false, formatted: compact };
  }
  // Format in groups of 4 for clean display (e.g. NL91 ABNA 0417 1643 00)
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

export const OSL_DEFAULT_HERO_STATS: HeroStatItem[] = [
  { value: "2", label: "Raadszetels" },
  { value: "2", label: "Burgerraadsleden" },
  { value: "10", label: "Speerpunten" },
  { value: "∞", label: "Lokale trots" },
];

export const PARTNER_DEFAULT_HERO_STATS: HeroStatItem[] = [
  { value: "100%", label: "Lokaal" },
  { value: "100%", label: "Onafhankelijk" },
  { value: "24/7", label: "Aanspreekbaar" },
  { value: "∞", label: "Betrokken" },
];

export function resolvePresetMapCenter(
  mapPreset: MapPresetId,
  municipalityName?: string
): { lat: number; lng: number; name: string } {
  const muniLower = String(municipalityName || "").toLowerCase();
  if (mapPreset === "hoogeveen" || muniLower.includes("hoogeveen")) {
    return { lat: 52.725, lng: 6.476, name: "Hoogeveen" };
  }
  return { lat: 52.7885, lng: 6.1172, name: municipalityName && !muniLower.includes("steenwijk") ? municipalityName : "Steenwijk" };
}

export function isDefaultOslParty(settings?: Partial<PublicPartySettings> | null): boolean {
  if (!settings) return true;
  if (settings.isBlankStarter) return false;
  const pName = String(settings.partyName || "").trim().toLowerCase();
  const muni = String(settings.municipalityName || "").trim().toLowerCase();
  if (settings.mapPreset && settings.mapPreset !== "steenwijkerland") return false;
  if (pName && pName !== "onafhankelijk steenwijkerland") return false;
  if (muni && muni !== "steenwijkerland") return false;
  return true;
}

/**
 * Returns true when this instance is configured as a fresh partner/new-party deployment
 * (e.g. PARTY_SEED_MODE=blank, custom PARTY_NAME, MAP_PRESET=hoogeveen, or COUNCIL_PROVIDER=notubiz)
 * so we NEVER seed OSL photos, Sammy/Lisa profiles, or Steenwijkerland demo content.
 */
export function isBlankPartySeedMode(): boolean {
  const seedEnv = String(process.env.PARTY_SEED_MODE || process.env.INITIAL_SEED_MODE || "")
    .trim()
    .toLowerCase();
  if (seedEnv === "blank" || seedEnv === "clean" || seedEnv === "partner" || seedEnv === "empty") {
    return true;
  }
  if (seedEnv === "osl") {
    return false;
  }
  const envPartyName = String(process.env.PARTY_NAME || "").trim().toLowerCase();
  if (envPartyName && envPartyName !== "onafhankelijk steenwijkerland") {
    return true;
  }
  const envMap = String(process.env.MAP_PRESET || "").trim().toLowerCase();
  if (envMap && envMap !== "steenwijkerland") {
    return true;
  }
  const envProvider = String(process.env.COUNCIL_PROVIDER || "").trim().toLowerCase();
  if (envProvider === "notubiz") {
    return true;
  }
  try {
    const stored = getKvValue<Partial<PublicPartySettings>>(PARTY_SETTINGS_KV_KEY);
    if (stored && !isDefaultOslParty(stored)) {
      return true;
    }
  } catch {
    // ignore before sqlite init
  }
  return false;
}

export function getDefaultPartySettings(): PublicPartySettings {
  const envDomain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  const partyName = (process.env.PARTY_NAME || "Onafhankelijk Steenwijkerland").trim();
  const isOslEnv =
    partyName.toLowerCase() === "onafhankelijk steenwijkerland" &&
    String(process.env.MAP_PRESET || "steenwijkerland").trim().toLowerCase() === "steenwijkerland" &&
    String(process.env.COUNCIL_PROVIDER || "ibabs").trim().toLowerCase() !== "notubiz" &&
    String(process.env.PARTY_SEED_MODE || process.env.INITIAL_SEED_MODE || "").trim().toLowerCase() !== "blank";

  const partyShortName = (
    process.env.PARTY_SHORT_NAME ||
    (isOslEnv
      ? "OSL"
      : partyName
          .split(/\s+/)
          .filter(Boolean)
          .map((w) => w[0])
          .join("")
          .toUpperCase()
          .slice(0, 6) || "PARTIJ")
  ).trim();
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
  const municipalityName = (
    process.env.MUNICIPALITY_NAME || (mapPreset === "hoogeveen" ? "Hoogeveen" : "Steenwijkerland")
  ).trim();
  const mapCenter = resolvePresetMapCenter(mapPreset, municipalityName);

  const envProvProvider = String(process.env.PROVINCE_PROVIDER || "").trim().toLowerCase();
  const isDrentheDefault =
    envProvProvider === "drenthe_go" ||
    envProvProvider === "drenthe" ||
    (!envProvProvider && (mapPreset === "hoogeveen" || isDrentheMunicipalityName(municipalityName)));
  const provinceProvider: ProvinceProviderId =
    envProvProvider === "disabled"
      ? "disabled"
      : isDrentheDefault
        ? "drenthe_go"
        : "overijssel_notubiz";
  const provinceName = (
    process.env.PROVINCE_NAME || (provinceProvider === "drenthe_go" ? "Drenthe" : "Overijssel")
  ).trim();
  const provincePortalUrl = (
    process.env.PROVINCE_PORTAL_URL ||
    (provinceProvider === "drenthe_go"
      ? "https://www.drentsparlement.nl"
      : "https://overijssel.notubiz.nl")
  ).trim();
  const provinceOrgans =
    provinceProvider === "drenthe_go" ? ["Provinciale-Staten-PS", "Statencommissie"] : [];

  return {
    partyName,
    partyShortName,
    slogan: (
      process.env.PARTY_TAGLINE ||
      (isOslEnv
        ? "Een lokale stem voor Steenwijkerland. Voor lokale binding, behoud van natuur en bestuur dichtbij de inwoner."
        : `Een sterke, onafhankelijke lokale stem voor alle inwoners van ${municipalityName}.`)
    ).trim(),
    portalSubtitle: (process.env.PARTY_PORTAL_SUBTITLE || `Ledenportaal ${municipalityName}`).trim(),
    twoFactorIssuer: (process.env.TWO_FACTOR_ISSUER || partyName).trim(),
    municipalityName,
    logoUrl: "",
    logoDarkUrl: "",
    faviconUrl: "",
    heroBackgroundUrl: "",
    heroBadgeText: (
      process.env.HERO_BADGE_TEXT || `In de Gemeenteraad — ${municipalityName}`
    ).trim(),
    heroHeadlineLine1: (process.env.HERO_HEADLINE_1 || (isOslEnv ? "Meer inspraak" : "Dichtbij de inwoner")).trim(),
    heroHeadlineLine2: (process.env.HERO_HEADLINE_2 || (isOslEnv ? "Meer vrijheid" : `Voor ${municipalityName}`)).trim(),
    heroHeadlineLine3: (process.env.HERO_HEADLINE_3 || partyName).trim(),
    heroDescription: (
      process.env.HERO_DESCRIPTION ||
      (isOslEnv
        ? "Met twee raadszetels zetten Sammy van Andel en Lisa Mars zich in voor een gemeente waar lokale binding telt, natuur beschermd wordt en bestuur dichtbij staat."
        : `${partyName} zet zich in voor een leefbare, sterke gemeente ${municipalityName} waar lokale betrokkenheid telt en het bestuur dichtbij inwoners staat.`)
    ).trim(),
    heroStats: isOslEnv ? [...OSL_DEFAULT_HERO_STATS] : [...PARTNER_DEFAULT_HERO_STATS],
    contactEmail,
    postalAddress: (process.env.PARTY_ADDRESS || (isOslEnv ? "Vendelweg 1, 8331 XE Steenwijk" : "")).trim(),
    kvkNumber: (process.env.PARTY_KVK_NUMBER || "").trim(),
    facebookUrl: isOslEnv ? "https://www.facebook.com/onafhankelijksteenwijkerland" : "",
    instagramUrl: isOslEnv ? "https://www.instagram.com/onafhankelijksteenwijkerland" : "",
    primaryColor: DEFAULT_HEX_PRIMARY,
    accentColor: DEFAULT_HEX_ACCENT,
    surfaceTone: "dark",
    donationIban: "",
    donationAccountHolder: partyName,
    donationDescription: `Donatie ${partyName}`,
    stripePublishableKey: (process.env.STRIPE_PUBLISHABLE_KEY || "").trim(),
    mapPreset,
    mapCenterLat: Number(process.env.MAP_CENTER_LAT) || mapCenter.lat,
    mapCenterLng: Number(process.env.MAP_CENTER_LNG) || mapCenter.lng,
    mapCenterName: (process.env.MAP_CENTER_NAME || mapCenter.name).trim(),
    councilProvider,
    notubizMunicipalityName: (process.env.NOTUBIZ_MUNICIPALITY_NAME || `Gemeente ${municipalityName}`).trim(),
    notubizOrganisationId: (
      process.env.COUNCIL_ORG_ID ||
      process.env.NOTUBIZ_ORG_ID ||
      (mapPreset === "hoogeveen" || municipalityName.toLowerCase().includes("hoogeveen") ? "572" : "")
    ).trim(),
    notubizPortalUrl: (
      process.env.NOTUBIZ_PORTAL_URL ||
      (mapPreset === "hoogeveen" || municipalityName.toLowerCase().includes("hoogeveen")
        ? "https://hoogeveen.raadsinformatie.nl"
        : "")
    ).trim(),
    notubizTrackedSpeakers: [],
    notubizClipMinDurationSec: 15,
    notubizClipBurnSubtitles: false,
    notubizClipAutoScan: true,
    provinceProvider,
    provinceName,
    provincePortalUrl,
    provinceOrgans,
    provinceIncludeKeywords: [],
    provinceExcludeKeywords: [],
    provinceIncludeGeneric: true,
    provinceAutoDistributeWijken: true,
    autoSyncEnabled: true,
    isBlankStarter: !isOslEnv,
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

  const partyName = (stored.partyName || defaults.partyName).trim();
  const mapPreset: MapPresetId =
    stored.mapPreset === "hoogeveen" || stored.mapPreset === "custom" || stored.mapPreset === "steenwijkerland"
      ? stored.mapPreset
      : defaults.mapPreset;
  const municipalityName = (stored.municipalityName || defaults.municipalityName).trim();
  const isOsl = isDefaultOslParty({ ...defaults, ...stored, partyName, municipalityName, mapPreset });
  const presetCenter = resolvePresetMapCenter(mapPreset, municipalityName);

  const hasCustomLat = typeof stored.mapCenterLat === "number" && Number.isFinite(stored.mapCenterLat);
  const hasCustomLng = typeof stored.mapCenterLng === "number" && Number.isFinite(stored.mapCenterLng);

  const rawHeroStats = Array.isArray(stored.heroStats) && stored.heroStats.length > 0
    ? stored.heroStats
        .slice(0, 4)
        .map((s) => ({
          value: String(s?.value ?? "").trim().slice(0, 16),
          label: String(s?.label ?? "").trim().slice(0, 40),
        }))
        .filter((s) => s.value || s.label)
    : null;

  const fallbackBadge = `In de Gemeenteraad — ${municipalityName}`;
  const fallbackDesc = isOsl
    ? defaults.heroDescription
    : `${partyName} zet zich in voor een leefbare, sterke gemeente ${municipalityName} waar lokale betrokkenheid telt en het bestuur dichtbij inwoners staat.`;

  return {
    ...defaults,
    ...stored,
    partyName,
    partyShortName: (stored.partyShortName ?? defaults.partyShortName).trim(),
    slogan: (
      stored.slogan !== undefined
        ? stored.slogan
        : isOsl
          ? defaults.slogan
          : `Een lokale stem voor ${municipalityName}.`
    ).trim(),
    portalSubtitle: (
      stored.portalSubtitle !== undefined
        ? stored.portalSubtitle
        : `Ledenportaal ${municipalityName}`
    ).trim(),
    twoFactorIssuer: (stored.twoFactorIssuer || partyName || defaults.twoFactorIssuer).trim(),
    municipalityName,
    heroBackgroundUrl: (stored.heroBackgroundUrl ?? defaults.heroBackgroundUrl ?? "").trim(),
    heroBadgeText: (
      stored.heroBadgeText !== undefined
        ? stored.heroBadgeText
        : fallbackBadge
    ).trim(),
    heroHeadlineLine1: (
      stored.heroHeadlineLine1 !== undefined
        ? stored.heroHeadlineLine1
        : isOsl
          ? defaults.heroHeadlineLine1
          : "Dichtbij de inwoner"
    ).trim(),
    heroHeadlineLine2: (
      stored.heroHeadlineLine2 !== undefined
        ? stored.heroHeadlineLine2
        : isOsl
          ? defaults.heroHeadlineLine2
          : `Voor ${municipalityName}`
    ).trim(),
    heroHeadlineLine3: (
      stored.heroHeadlineLine3 !== undefined
        ? stored.heroHeadlineLine3
        : partyName
    ).trim(),
    heroDescription: (
      stored.heroDescription !== undefined
        ? stored.heroDescription
        : fallbackDesc
    ).trim(),
    heroStats: rawHeroStats && rawHeroStats.length > 0
      ? rawHeroStats
      : isOsl
        ? defaults.heroStats
        : [...PARTNER_DEFAULT_HERO_STATS],
    postalAddress: (
      stored.postalAddress !== undefined
        ? stored.postalAddress
        : isOsl
          ? defaults.postalAddress
          : ""
    ).trim(),
    kvkNumber: (stored.kvkNumber !== undefined ? stored.kvkNumber : defaults.kvkNumber).trim(),
    facebookUrl: (
      stored.facebookUrl !== undefined
        ? stored.facebookUrl
        : isOsl
          ? defaults.facebookUrl
          : ""
    ).trim(),
    instagramUrl: (
      stored.instagramUrl !== undefined
        ? stored.instagramUrl
        : isOsl
          ? defaults.instagramUrl
          : ""
    ).trim(),
    donationIban: withoutFictionalIban(stored.donationIban),
    donationAccountHolder: (
      stored.donationAccountHolder !== undefined
        ? stored.donationAccountHolder
        : partyName
    ).trim(),
    primaryColor: isValidHexColor(stored.primaryColor) ? stored.primaryColor.trim() : defaults.primaryColor,
    accentColor: isValidHexColor(stored.accentColor) ? stored.accentColor.trim() : defaults.accentColor,
    surfaceTone: stored.surfaceTone === "light" ? "light" : "dark",
    mapPreset,
    mapCenterLat: hasCustomLat ? stored.mapCenterLat! : presetCenter.lat,
    mapCenterLng: hasCustomLng ? stored.mapCenterLng! : presetCenter.lng,
    mapCenterName: (stored.mapCenterName || presetCenter.name).trim(),
    councilProvider: stored.councilProvider === "notubiz" ? "notubiz" : "ibabs",
    notubizMunicipalityName: (
      stored.notubizMunicipalityName ||
      defaults.notubizMunicipalityName ||
      `Gemeente ${municipalityName}`
    ).trim(),
    notubizOrganisationId: (
      stored.notubizOrganisationId ||
      ((stored.councilProvider === "notubiz" || mapPreset === "hoogeveen") &&
      (municipalityName.toLowerCase().includes("hoogeveen") ||
        String(stored.notubizMunicipalityName || "").toLowerCase().includes("hoogeveen"))
        ? "572"
        : defaults.notubizOrganisationId)
    ).trim(),
    notubizPortalUrl: (() => {
      const rawUrl = (stored.notubizPortalUrl ?? defaults.notubizPortalUrl ?? "").trim();
      if (rawUrl === "https://hoogeveen.notubiz.nl" || rawUrl === "http://hoogeveen.notubiz.nl") {
        return "https://hoogeveen.raadsinformatie.nl";
      }
      if (!rawUrl && (mapPreset === "hoogeveen" || municipalityName.toLowerCase().includes("hoogeveen"))) {
        return "https://hoogeveen.raadsinformatie.nl";
      }
      return rawUrl;
    })(),
    notubizTrackedSpeakers: sanitizeNotubizTrackedSpeakers(stored.notubizTrackedSpeakers),
    notubizClipMinDurationSec: (() => {
      const n = Number(stored.notubizClipMinDurationSec);
      if (Number.isFinite(n) && n >= 3 && n <= 300) return Math.round(n);
      return defaults.notubizClipMinDurationSec;
    })(),
    notubizClipBurnSubtitles:
      typeof stored.notubizClipBurnSubtitles === "boolean"
        ? stored.notubizClipBurnSubtitles
        : defaults.notubizClipBurnSubtitles,
    notubizClipAutoScan:
      typeof stored.notubizClipAutoScan === "boolean"
        ? stored.notubizClipAutoScan
        : defaults.notubizClipAutoScan,
    ...(() => {
      const autoDrenthe = mapPreset === "hoogeveen" || isDrentheMunicipalityName(municipalityName);
      const resolvedProvProvider: ProvinceProviderId =
        stored.provinceProvider === "drenthe_go" ||
        stored.provinceProvider === "overijssel_notubiz" ||
        stored.provinceProvider === "disabled"
          ? stored.provinceProvider
          : autoDrenthe
            ? "drenthe_go"
            : defaults.provinceProvider;
      const defaultProvName = resolvedProvProvider === "drenthe_go" ? "Drenthe" : "Overijssel";
      const defaultProvUrl =
        resolvedProvProvider === "drenthe_go"
          ? "https://www.drentsparlement.nl"
          : "https://overijssel.notubiz.nl";
      const defaultProvOrgans =
        resolvedProvProvider === "drenthe_go" ? ["Provinciale-Staten-PS", "Statencommissie"] : [];

      const cleanList = (val: unknown, fallback: string[]) =>
        Array.isArray(val)
          ? val.map((x) => String(x || "").trim()).filter((x) => x.length >= 2).slice(0, 80)
          : fallback;

      return {
        provinceProvider: resolvedProvProvider,
        provinceName: (stored.provinceName || defaultProvName).trim(),
        provincePortalUrl: (stored.provincePortalUrl || defaultProvUrl).trim(),
        provinceOrgans:
          Array.isArray(stored.provinceOrgans) && stored.provinceOrgans.length > 0
            ? cleanList(stored.provinceOrgans, defaultProvOrgans)
            : defaultProvOrgans,
        provinceIncludeKeywords: cleanList(stored.provinceIncludeKeywords, []),
        provinceExcludeKeywords: cleanList(stored.provinceExcludeKeywords, []),
        provinceIncludeGeneric:
          typeof stored.provinceIncludeGeneric === "boolean"
            ? stored.provinceIncludeGeneric
            : defaults.provinceIncludeGeneric,
        provinceAutoDistributeWijken:
          typeof stored.provinceAutoDistributeWijken === "boolean"
            ? stored.provinceAutoDistributeWijken
            : defaults.provinceAutoDistributeWijken,
      };
    })(),
    stripePublishableKey: (stored.stripePublishableKey || defaults.stripePublishableKey).trim(),
    isBlankStarter: stored.isBlankStarter ?? !isOsl,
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

function formatSmtpFromAddress(
  rawFrom: string,
  fallbackEmail: string,
  settings: PublicPartySettings,
  isEnvSource: boolean
): string {
  const cleanPartyName = (settings.partyName || "Lokale Partij").replace(/["\r\n<>]/g, "").trim();
  const isOsl =
    settings.partyName.toLowerCase().includes("steenwijkerland") ||
    settings.municipalityName.toLowerCase().includes("steenwijkerland");
  const trimmed = (rawFrom || "").trim();

  if (!trimmed) {
    return `"${cleanPartyName}" <${fallbackEmail}>`;
  }

  const angleMatch = trimmed.match(/^(.*?)<([^<>@\s]+@[^<>@\s]+)>$/);
  if (angleMatch) {
    const existingDisplay = angleMatch[1].replace(/^["'\s]+|["'\s]+$/g, "").trim();
    const emailAddr = angleMatch[2].trim();
    const displayLower = existingDisplay.toLowerCase();
    const leaksOsl =
      !isOsl &&
      (displayLower.includes("onafhankelijk steenwijkerland") ||
        displayLower === "osl" ||
        displayLower.includes("(osl)") ||
        isEnvSource);
    if (!existingDisplay || leaksOsl) {
      return `"${cleanPartyName}" <${emailAddr}>`;
    }
    return trimmed;
  }

  // Bare email address without display name -> wrap with configured party name
  if (trimmed.includes("@") && !trimmed.includes("<")) {
    return `"${cleanPartyName}" <${trimmed}>`;
  }

  return `"${cleanPartyName}" <${fallbackEmail}>`;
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
    const from = formatSmtpFromAddress(vault.smtpFrom || "", vaultUser, settings, false);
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
    const from = formatSmtpFromAddress(process.env.SMTP_FROM || "", envUser, settings, true);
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
    from: formatSmtpFromAddress(
      (vault.smtpFrom || process.env.SMTP_FROM || "").trim(),
      settings.contactEmail,
      settings,
      !vault.smtpFrom
    ),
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
  const storedPasswordHash = String(user?.password || user?.passwordHash || "");
  if (!user || !storedPasswordHash) {
    return { ok: false, status: 401, error: "Beheerderssessie ongeldig." };
  }
  const passStr = typeof currentPassword === "string" ? currentPassword : "";
  if (!passStr) {
    return {
      ok: false,
      status: 400,
      error: "Vul uw huidige beheerderswachtwoord in om deze actie te bevestigen.",
    };
  }
  const passwordValid = await bcrypt.compare(passStr, storedPasswordHash);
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

export function getStandpuntBrandingContext(settings?: PublicPartySettings): StandpuntBrandingContext {
  const s = settings || getEffectivePartySettings();
  return {
    partyName: s.partyName,
    partyShortName: s.partyShortName,
    municipalityName: s.municipalityName,
    isDefaultOsl: isDefaultOslParty(s),
  };
}

export interface OtherPartiesManifestosMeta {
  source: "custom" | "default_osl" | "empty";
  updatedAt?: string;
  updatedBy?: string;
  count: number;
  totalPassages: number;
}

const VALID_OTHER_STANCES = new Set(["positief", "negatief", "genuanceerd"]);

export function sanitizeOtherPartiesManifestos(raw: unknown): OtherPartyManifesto[] {
  if (!Array.isArray(raw)) return [];
  const usedPartyIds = new Set<string>();
  const result: OtherPartyManifesto[] = [];

  for (const item of raw.slice(0, 25)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const partyName = String(obj.partyName || "").trim().slice(0, 80);
    const partyFullName = String(obj.partyFullName || partyName).trim().slice(0, 140);
    const rawId = String(obj.partyId || partyName)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "")
      .slice(0, 20);
    if (!partyName && !rawId) continue;

    let partyId = rawId || `PARTIJ_${result.length + 1}`;
    let suffix = 2;
    while (usedPartyIds.has(partyId)) {
      partyId = `${rawId.slice(0, 16)}_${suffix++}`;
    }
    usedPartyIds.add(partyId);

    const programTitle = String(obj.programTitle || `Verkiezingsprogramma ${partyName || partyId}`).trim().slice(0, 180);
    const programPdfUrl = sanitizeSafeUrl(obj.programPdfUrl, true);
    const generalProfile = String(obj.generalProfile || "").trim().slice(0, 600);

    const usedPassageIds = new Set<string>();
    const rawPassages = Array.isArray(obj.passages) ? obj.passages : [];
    const passages: PartyManifestoPassage[] = [];

    for (const pItem of rawPassages.slice(0, 40)) {
      if (!pItem || typeof pItem !== "object") continue;
      const pObj = pItem as Record<string, unknown>;
      const domain = String(pObj.domain || "overig")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "")
        .slice(0, 40) || "overig";
      const chapterOrSection = String(pObj.chapterOrSection || "Algemeen").trim().slice(0, 160);
      const stanceSummary = String(pObj.stanceSummary || "").trim().slice(0, 1000);
      const verbatimQuote = String(pObj.verbatimQuote || "").trim().slice(0, 2000);
      const controlQuestionTemplate = String(pObj.controlQuestionTemplate || "").trim().slice(0, 600);

      const rawKeywords = Array.isArray(pObj.keywords)
        ? pObj.keywords.map((k) => String(k || "").trim())
        : typeof pObj.keywords === "string"
          ? pObj.keywords.split(/[,;\n]+/).map((k) => k.trim())
          : [];
      const keywords = Array.from(
        new Set(rawKeywords.map((k) => k.toLowerCase().slice(0, 60)).filter((k) => k.length >= 2))
      ).slice(0, 50);

      const rawStance = String(pObj.defaultStance || "genuanceerd").trim().toLowerCase();
      const defaultStance = (VALID_OTHER_STANCES.has(rawStance) ? rawStance : "genuanceerd") as
        | "positief"
        | "negatief"
        | "genuanceerd";

      if (!stanceSummary && !verbatimQuote && keywords.length === 0) continue;

      const rawPid = String(pObj.id || `${partyId.toLowerCase()}_${domain}_${passages.length + 1}`)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "_")
        .slice(0, 60);
      let pid = rawPid || `${partyId.toLowerCase()}_p_${passages.length + 1}`;
      let pSuffix = 2;
      while (usedPassageIds.has(pid)) {
        pid = `${rawPid.slice(0, 52)}_${pSuffix++}`;
      }
      usedPassageIds.add(pid);

      passages.push({
        id: pid,
        domain,
        chapterOrSection,
        keywords,
        defaultStance,
        stanceSummary,
        verbatimQuote,
        ...(controlQuestionTemplate ? { controlQuestionTemplate } : {}),
      });
    }

    result.push({
      partyId,
      partyName: partyName || partyId,
      partyFullName: partyFullName || partyName || partyId,
      programTitle,
      programPdfUrl,
      generalProfile,
      passages,
    });
  }

  return result;
}

export function getEffectiveOtherPartiesManifestos(): OtherPartyManifesto[] {
  try {
    const stored = getKvValue<OtherPartyManifesto[]>(OTHER_PARTIES_KV_KEY);
    if (Array.isArray(stored)) {
      return stored;
    }
  } catch {
    // ignore before sqlite init
  }
  const settings = getEffectivePartySettings();
  if (isDefaultOslParty(settings)) {
    return OTHER_PARTIES_MANIFESTOS;
  }
  return [];
}

export function getOtherPartiesManifestosMeta(): OtherPartiesManifestosMeta {
  let stored: OtherPartyManifesto[] | null = null;
  let storedMeta: { updatedAt?: string; updatedBy?: string } | null = null;
  try {
    stored = getKvValue<OtherPartyManifesto[]>(OTHER_PARTIES_KV_KEY);
    storedMeta = getKvValue<{ updatedAt?: string; updatedBy?: string }>(OTHER_PARTIES_META_KV_KEY);
  } catch {
    stored = null;
  }

  if (Array.isArray(stored)) {
    return {
      source: "custom",
      updatedAt: storedMeta?.updatedAt,
      updatedBy: storedMeta?.updatedBy,
      count: stored.length,
      totalPassages: stored.reduce((acc, p) => acc + (Array.isArray(p.passages) ? p.passages.length : 0), 0),
    };
  }

  const effective = getEffectiveOtherPartiesManifestos();
  return {
    source: effective.length > 0 ? "default_osl" : "empty",
    count: effective.length,
    totalPassages: effective.reduce((acc, p) => acc + (Array.isArray(p.passages) ? p.passages.length : 0), 0),
  };
}

export function saveOtherPartiesManifestos(
  raw: unknown,
  updatedBy = "admin"
): OtherPartyManifesto[] {
  const sanitized = sanitizeOtherPartiesManifestos(raw);
  const nowIso = new Date().toISOString();
  setKvValue(OTHER_PARTIES_KV_KEY, sanitized);
  setKvValue(OTHER_PARTIES_META_KV_KEY, { updatedAt: nowIso, updatedBy });
  return sanitized;
}

