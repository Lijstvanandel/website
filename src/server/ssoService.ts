import crypto from "crypto";
import jwt from "jsonwebtoken";
import { loadVaultKv, saveVaultKv } from "./vaultDatabase.js";

const KV_RSA_KEY = "sso_rsa_keypair_v1";
const KV_REVOKED_REFRESH_KEY = "sso_revoked_refresh_v1";
const KV_SSO_ANALYTICS_KEY = "sso_analytics_v1";

export type SsoActorStatus = "anonymous" | "non_member" | "member";
export type SsoExportFormat = "csv" | "json" | "other";
export type SsoTelemetryEventType =
  | "export_attempt"
  | "sso_prompt_opened"
  | "sso_login_completed"
  | "token_verified";

export interface SsoClientAnalytics {
  clientId: string;
  name: string;
  firstParty: boolean;
  totalExportClicks: number;
  anonymousExportAttempts: number;
  nonMemberExportAttempts: number;
  memberExportAttempts: number;
  csvAttempts: number;
  jsonAttempts: number;
  otherFormatAttempts: number;
  ssoScreenOpens: number;
  ssoScreenAnonOpens: number;
  ssoScreenNonMemberOpens: number;
  ssoScreenMemberOpens: number;
  ssoLoginsCompleted: number;
  ssoLoginsNonMember: number;
  ssoLoginsMember: number;
  verifyChecks: number;
  lastActivityAt: string | null;
  lastOrigin: string | null;
}

export interface SsoDailyAnalytics {
  date: string;
  totalExports: number;
  anonymousExports: number;
  nonMemberExports: number;
  memberExports: number;
  ssoOpens: number;
  ssoLogins: number;
}

export interface SsoTelemetryEvent {
  id: string;
  timestamp: string;
  clientId: string;
  clientName: string;
  eventType: SsoTelemetryEventType;
  actorStatus: SsoActorStatus;
  format: SsoExportFormat;
  originHost: string | null;
  userLabel: string;
  note?: string;
}

interface StoredSsoAnalytics {
  version: number;
  updatedAt: string;
  clients: Record<string, SsoClientAnalytics>;
  daily: Record<string, SsoDailyAnalytics>;
  recentEvents: SsoTelemetryEvent[];
}

export interface SsoPublicJwk {
  kty: string;
  n: string;
  e: string;
  alg: string;
  use: string;
  kid: string;
}

interface StoredRsaKeypair {
  kid: string;
  publicKeyPem: string;
  privateKeyPem: string;
  publicJwk: SsoPublicJwk;
  createdAt: string;
}

export interface SsoClientInfo {
  clientId: string;
  name: string;
  description: string;
  firstParty: boolean;
}

interface AuthorizationCodeEntry {
  code: string;
  userId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge?: string;
  codeChallengeMethod?: "S256" | "plain";
  scope: string;
  nonce?: string;
  expiresAt: number;
}

const KNOWN_CLIENTS: Record<string, Omit<SsoClientInfo, "clientId">> = {
  "vliegverkeer-radar": {
    name: "Luchtverkeer Radar Steenwijkerland",
    description: "Dataproduct voor vliegbewegingen, statistieken en dataset-export in Steenwijkerland.",
    firstParty: true,
  },
  "luchtverkeer-radar": {
    name: "Luchtverkeer Radar Steenwijkerland",
    description: "Dataproduct voor vliegbewegingen, statistieken en dataset-export in Steenwijkerland.",
    firstParty: true,
  },
  bekendmakingen: {
    name: "Bekendmakingen Steenwijkerland",
    description: "Overzicht en export van officiële bekendmakingen en vergunningen.",
    firstParty: true,
  },
  fietsveiligheid: {
    name: "Fietsveiligheid Steenwijkerland",
    description: "Dataproduct voor meldingen, analyses en export rond fietsveiligheid.",
    firstParty: true,
  },
  mobiliteit: {
    name: "Mobiliteit Steenwijkerland",
    description: "Dataproduct voor verkeers- en mobiliteitsanalyses in Steenwijkerland.",
    firstParty: true,
  },
  landbouw: {
    name: "Landbouw & Natuur Steenwijkerland",
    description: "Dataproduct voor agrarische cijfers, natuur en ruimtelijke data.",
    firstParty: true,
  },
  verkeersveiligheid: {
    name: "Verkeersveiligheid Steenwijkerland",
    description: "Dataproduct voor verkeersknelpunten en incidentanalyses.",
    firstParty: true,
  },
  brandstofprijs: {
    name: "Brandstofprijzen Steenwijkerland",
    description: "Actueel overzicht en vergelijking van brandstofprijzen in Steenwijkerland.",
    firstParty: true,
  },
  documentsysteem: {
    name: "Documentsysteem Steenwijkerland",
    description: "Beheer en inzage van documenten en dossiers voor Onafhankelijk Steenwijkerland.",
    firstParty: true,
  },
};

const PRIMARY_KNOWN_CLIENT_IDS = [
  "vliegverkeer-radar",
  "bekendmakingen",
  "fietsveiligheid",
  "mobiliteit",
  "landbouw",
  "verkeersveiligheid",
  "brandstofprijs",
  "documentsysteem",
];

let cachedKeypair: StoredRsaKeypair | null = null;
const authCodeStore = new Map<string, AuthorizationCodeEntry>();
// Map of jti -> expiration timestamp in ms (pruned strictly by exp, never truncated by fixed count)
const revokedRefreshJtis = new Map<string, number>();
let analyticsStore: StoredSsoAnalytics | null = null;

export function anonymizeSsoUserLabel(actorStatus: SsoActorStatus, expiredOrInvalid = false): string {
  if (actorStatus === "member") return "Actief partijlid";
  if (actorStatus === "non_member") return "Ingelogde gebruiker (geen lid)";
  return expiredOrInvalid ? "Anonieme bezoeker (verlopen/ongeldige sessie)" : "Anonieme bezoeker";
}

function createEmptyAnalyticsStore(): StoredSsoAnalytics {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    clients: {},
    daily: {},
    recentEvents: [],
  };
}

function ensureAnalyticsStore(): StoredSsoAnalytics {
  if (analyticsStore) return analyticsStore;
  const existing = loadVaultKv<StoredSsoAnalytics>(KV_SSO_ANALYTICS_KEY);
  if (existing && typeof existing === "object" && existing.clients && existing.daily) {
    let scrubbedLegacyNames = false;
    const sanitizedEvents = (Array.isArray(existing.recentEvents) ? existing.recentEvents : []).map((evt: any) => {
      const status: SsoActorStatus =
        evt?.actorStatus === "member" || evt?.actorStatus === "non_member" ? evt.actorStatus : "anonymous";
      const safeLabel = anonymizeSsoUserLabel(status);
      if (evt?.userLabel !== safeLabel) {
        scrubbedLegacyNames = true;
      }
      return {
        ...evt,
        actorStatus: status,
        userLabel: safeLabel,
      };
    });

    analyticsStore = {
      version: existing.version || 1,
      updatedAt: existing.updatedAt || new Date().toISOString(),
      clients: existing.clients || {},
      daily: existing.daily || {},
      recentEvents: sanitizedEvents,
    };

    if (scrubbedLegacyNames) {
      persistAnalyticsStore();
    }
  } else {
    analyticsStore = createEmptyAnalyticsStore();
  }
  return analyticsStore;
}

function persistAnalyticsStore(): void {
  if (!analyticsStore) return;
  try {
    analyticsStore.updatedAt = new Date().toISOString();
    saveVaultKv(KV_SSO_ANALYTICS_KEY, analyticsStore);
  } catch (err) {
    console.error("[SSO] Opslaan van SSO-exportstatistieken mislukt:", err);
  }
}

export function isKnownSsoClient(clientId?: string | null): boolean {
  if (!clientId || typeof clientId !== "string") return false;
  return Boolean(KNOWN_CLIENTS[clientId.trim().toLowerCase()]);
}

function cleanupExpiredCodes() {
  const now = Date.now();
  for (const [code, entry] of authCodeStore.entries()) {
    if (entry.expiresAt <= now) {
      authCodeStore.delete(code);
    }
  }
}

export function getIssuerBaseUrl(): string {
  const primaryDomain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl")
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  return `https://${primaryDomain}`;
}

export function initSsoService(): void {
  ensureAnalyticsStore();

  if (cachedKeypair) return;

  const existing = loadVaultKv<StoredRsaKeypair>(KV_RSA_KEY);
  if (existing && existing.privateKeyPem && existing.publicKeyPem && existing.publicJwk && existing.kid) {
    cachedKeypair = existing;
  } else {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const jwkRaw = crypto.createPublicKey(publicKey).export({ format: "jwk" }) as {
      kty?: string;
      n?: string;
      e?: string;
    };
    const thumbprint = crypto
      .createHash("sha256")
      .update(`${jwkRaw.kty || "RSA"}:${jwkRaw.n || ""}:${jwkRaw.e || ""}`)
      .digest("base64url")
      .slice(0, 16);

    const kid = `osl-rsa-${thumbprint}`;
    const pair: StoredRsaKeypair = {
      kid,
      publicKeyPem: publicKey,
      privateKeyPem: privateKey,
      publicJwk: {
        kty: jwkRaw.kty || "RSA",
        n: jwkRaw.n || "",
        e: jwkRaw.e || "AQAB",
        alg: "RS256",
        use: "sig",
        kid,
      },
      createdAt: new Date().toISOString(),
    };

    saveVaultKv(KV_RSA_KEY, pair);
    cachedKeypair = pair;
    console.log(`[SSO] Nieuw RS256 sleutelpaar aangemaakt en veilig opgeslagen (kid=${kid}).`);
  }

  const now = Date.now();
  const revokedList = loadVaultKv<Array<string | { jti: string; exp: number }>>(KV_REVOKED_REFRESH_KEY);
  if (Array.isArray(revokedList)) {
    const fallbackExp = now + 30 * 24 * 60 * 60 * 1000;
    for (const item of revokedList) {
      if (typeof item === "string" && item) {
        revokedRefreshJtis.set(item, fallbackExp);
      } else if (item && typeof item === "object" && typeof item.jti === "string" && item.jti) {
        const expMs = Number(item.exp);
        if (Number.isFinite(expMs) && expMs > now) {
          revokedRefreshJtis.set(item.jti, expMs);
        }
      }
    }
  }
}

function ensureKeypair(): StoredRsaKeypair {
  if (!cachedKeypair) {
    initSsoService();
  }
  return cachedKeypair!;
}

export function getJwksResponse(): { keys: SsoPublicJwk[] } {
  const pair = ensureKeypair();
  return {
    keys: [pair.publicJwk],
  };
}

const EXACT_FIRST_PARTY_SSO_HOSTS = new Set<string>([
  "onafhankelijksteenwijkerland.nl",
  "www.onafhankelijksteenwijkerland.nl",
  "scientiarum.nl",
  "www.scientiarum.nl",
  "vliegverkeer.onafhankelijksteenwijkerland.nl",
  "luchtverkeer.onafhankelijksteenwijkerland.nl",
  "radar.onafhankelijksteenwijkerland.nl",
  "bekendmakingen.onafhankelijksteenwijkerland.nl",
  "fietsveiligheid.onafhankelijksteenwijkerland.nl",
  "mobiliteit.onafhankelijksteenwijkerland.nl",
  "landbouw.onafhankelijksteenwijkerland.nl",
  "verkeersveiligheid.onafhankelijksteenwijkerland.nl",
  "brandstofprijs.onafhankelijksteenwijkerland.nl",
  "data.onafhankelijksteenwijkerland.nl",
  "documentsysteem.onafhankelijksteenwijkerland.nl",
  "vliegverkeer.scientiarum.nl",
  "radar.scientiarum.nl",
  "bekendmakingen.scientiarum.nl",
  "fietsveiligheid.scientiarum.nl",
  "mobiliteit.scientiarum.nl",
  "landbouw.scientiarum.nl",
  "verkeersveiligheid.scientiarum.nl",
  "brandstofprijs.scientiarum.nl",
  "data.scientiarum.nl",
  "documentsysteem.scientiarum.nl",
]);

function buildExactAllowedOriginSet(): Set<string> {
  const origins = new Set<string>();
  for (const host of EXACT_FIRST_PARTY_SSO_HOSTS) {
    origins.add(`https://${host}`);
  }

  // Exact primary domain & configured app base URLs (no wildcards)
  for (const raw of [process.env.PRIMARY_DOMAIN, process.env.PUBLIC_BASE_URL, process.env.APP_URL]) {
    if (!raw || typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes("*")) continue;
    try {
      const url = trimmed.includes("://") ? new URL(trimmed) : new URL(`https://${trimmed}`);
      if (url.protocol === "https:") {
        origins.add(url.origin.toLowerCase());
      }
    } catch {
      // ignore invalid env entry
    }
  }

  // Exact configured SSO_ALLOWED_ORIGINS (wildcards strictly rejected)
  const extraRaw = (process.env.SSO_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of extraRaw) {
    if (entry.includes("*")) {
      console.warn(`[SSO] Wildcard in SSO_ALLOWED_ORIGINS genegeerd (alleen exacte origins toegestaan): ${entry}`);
      continue;
    }
    try {
      const parsed = entry.includes("://") ? new URL(entry) : new URL(`https://${entry}`);
      if (parsed.protocol === "https:") {
        origins.add(parsed.origin.toLowerCase());
      }
    } catch {
      // ignore invalid entry
    }
  }

  return origins;
}

function buildExactAllowedRedirectUris(): Set<string> {
  const uris = new Set<string>();
  const raw = (process.env.SSO_ALLOWED_REDIRECT_URIS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of raw) {
    if (entry.includes("*")) {
      console.warn(`[SSO] Wildcard in SSO_ALLOWED_REDIRECT_URIS genegeerd (alleen exacte URI's toegestaan): ${entry}`);
      continue;
    }
    try {
      const parsed = new URL(entry);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) continue;
      uris.add(`${parsed.origin.toLowerCase()}${parsed.pathname}`);
    } catch {
      // ignore invalid entry
    }
  }
  return uris;
}

export function isAllowedSsoOrigin(originOrUrl?: string | null): boolean {
  if (!originOrUrl || typeof originOrUrl !== "string") return false;
  if (originOrUrl.includes("*")) return false;
  try {
    const parsed = new URL(originOrUrl);
    if (parsed.username || parsed.password) return false;
    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();

    // Local development loopback only outside production
    if (
      process.env.NODE_ENV !== "production" &&
      (hostname === "localhost" || hostname === "127.0.0.1") &&
      (protocol === "http:" || protocol === "https:")
    ) {
      return true;
    }

    if (protocol !== "https:") {
      return false;
    }

    const exactOrigin = parsed.origin.toLowerCase();
    return buildExactAllowedOriginSet().has(exactOrigin);
  } catch {
    return false;
  }
}

/**
 * Validates redirect_uri strictly with NO wildcard support:
 * - Rejects wildcards, embedded credentials, URL fragments (#), and non-HTTPS schemes (except dev localhost)
 * - If SSO_ALLOWED_REDIRECT_URIS is set, requires an EXACT origin+pathname match
 * - Otherwise requires an EXACT match against the explicit allowlist of known first-party dashboards
 *   (extensible via SSO_ALLOWED_ORIGINS in .env)
 */
export function isAllowedRedirectUri(redirectUri?: string | null): boolean {
  if (!redirectUri || typeof redirectUri !== "string") return false;
  if (redirectUri.includes("*")) return false;
  try {
    const parsed = new URL(redirectUri);
    if (parsed.username || parsed.password || parsed.hash) return false;
    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();

    if (
      process.env.NODE_ENV !== "production" &&
      (hostname === "localhost" || hostname === "127.0.0.1") &&
      (protocol === "http:" || protocol === "https:")
    ) {
      return true;
    }

    if (protocol !== "https:") {
      return false;
    }

    const explicitRedirectUris = buildExactAllowedRedirectUris();
    if (explicitRedirectUris.size > 0) {
      const normalizedKey = `${parsed.origin.toLowerCase()}${parsed.pathname}`;
      return explicitRedirectUris.has(normalizedKey);
    }

    return buildExactAllowedOriginSet().has(parsed.origin.toLowerCase());
  } catch {
    return false;
  }
}

export function resolveSsoClientInfo(clientId?: string | null, redirectUri?: string | null): SsoClientInfo {
  const normalizedId = String(clientId || "osl-dataproduct").trim().toLowerCase() || "osl-dataproduct";
  if (KNOWN_CLIENTS[normalizedId]) {
    return {
      clientId: normalizedId,
      ...KNOWN_CLIENTS[normalizedId],
    };
  }

  let hostnameLabel = "OSL Dataproduct";
  if (redirectUri) {
    try {
      const host = new URL(redirectUri).hostname;
      const firstSub = host.split(".")[0];
      if (firstSub && firstSub !== "www") {
        hostnameLabel = `${firstSub.charAt(0).toUpperCase()}${firstSub.slice(1)} (${host})`;
      } else {
        hostnameLabel = host;
      }
    } catch {
      // ignore
    }
  }

  return {
    clientId: normalizedId,
    name: hostnameLabel,
    description: "Gekoppeld dashboard / dataproduct van Onafhankelijk Steenwijkerland.",
    firstParty: isAllowedRedirectUri(redirectUri),
  };
}

function normalizeFormat(format?: string | null, scope?: string | null): SsoExportFormat {
  const f = String(format || "").trim().toLowerCase();
  if (f === "csv" || f === "text/csv") return "csv";
  if (f === "json" || f === "application/json") return "json";
  if (f) return "other";

  const s = String(scope || "").toLowerCase();
  const hasCsv = s.includes("export:csv");
  const hasJson = s.includes("export:json");
  if (hasCsv && !hasJson) return "csv";
  if (hasJson && !hasCsv) return "json";
  return "other";
}

function extractOriginHost(originOrUrl?: string | null): string | null {
  if (!originOrUrl || typeof originOrUrl !== "string") return null;
  try {
    return new URL(originOrUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function createEmptyClientStats(clientId: string, info: SsoClientInfo): SsoClientAnalytics {
  return {
    clientId,
    name: info.name,
    firstParty: info.firstParty,
    totalExportClicks: 0,
    anonymousExportAttempts: 0,
    nonMemberExportAttempts: 0,
    memberExportAttempts: 0,
    csvAttempts: 0,
    jsonAttempts: 0,
    otherFormatAttempts: 0,
    ssoScreenOpens: 0,
    ssoScreenAnonOpens: 0,
    ssoScreenNonMemberOpens: 0,
    ssoScreenMemberOpens: 0,
    ssoLoginsCompleted: 0,
    ssoLoginsNonMember: 0,
    ssoLoginsMember: 0,
    verifyChecks: 0,
    lastActivityAt: null,
    lastOrigin: null,
  };
}

export function recordSsoTelemetryEvent(params: {
  clientId?: string | null;
  redirectUri?: string | null;
  origin?: string | null;
  eventType: SsoTelemetryEventType;
  actorStatus: SsoActorStatus;
  format?: string | null;
  scope?: string | null;
  userLabel?: string | null;
  note?: string | null;
}): void {
  const store = ensureAnalyticsStore();
  const rawClientId = String(params.clientId || "osl-dataproduct")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]/g, "")
    .slice(0, 64) || "osl-dataproduct";

  const originCandidate = params.redirectUri || params.origin || null;
  const originHost = extractOriginHost(originCandidate);
  const clientInfo = resolveSsoClientInfo(rawClientId, originCandidate);
  const effectiveFormat = normalizeFormat(params.format, params.scope);
  const nowIso = new Date().toISOString();
  const dateKey = nowIso.slice(0, 10);

  if (!store.clients[rawClientId]) {
    store.clients[rawClientId] = createEmptyClientStats(rawClientId, clientInfo);
  }
  const clientStats = store.clients[rawClientId];
  // Refresh friendly name if redirectUri provides a better label for previously unknown client
  if (clientInfo.name && clientStats.name === "OSL Dataproduct" && clientInfo.name !== "OSL Dataproduct") {
    clientStats.name = clientInfo.name;
  }
  clientStats.firstParty = clientStats.firstParty || clientInfo.firstParty;
  clientStats.lastActivityAt = nowIso;
  if (originHost) clientStats.lastOrigin = originHost;

  if (!store.daily[dateKey]) {
    store.daily[dateKey] = {
      date: dateKey,
      totalExports: 0,
      anonymousExports: 0,
      nonMemberExports: 0,
      memberExports: 0,
      ssoOpens: 0,
      ssoLogins: 0,
    };
  }
  const dayStats = store.daily[dateKey];

  if (params.eventType === "export_attempt") {
    clientStats.totalExportClicks += 1;
    dayStats.totalExports += 1;

    if (params.actorStatus === "anonymous") {
      clientStats.anonymousExportAttempts += 1;
      dayStats.anonymousExports += 1;
    } else if (params.actorStatus === "non_member") {
      clientStats.nonMemberExportAttempts += 1;
      dayStats.nonMemberExports += 1;
    } else {
      clientStats.memberExportAttempts += 1;
      dayStats.memberExports += 1;
    }

    if (effectiveFormat === "csv") clientStats.csvAttempts += 1;
    else if (effectiveFormat === "json") clientStats.jsonAttempts += 1;
    else clientStats.otherFormatAttempts += 1;
  } else if (params.eventType === "sso_prompt_opened") {
    clientStats.ssoScreenOpens += 1;
    dayStats.ssoOpens += 1;
    if (params.actorStatus === "anonymous") clientStats.ssoScreenAnonOpens += 1;
    else if (params.actorStatus === "non_member") clientStats.ssoScreenNonMemberOpens += 1;
    else clientStats.ssoScreenMemberOpens += 1;
  } else if (params.eventType === "sso_login_completed") {
    clientStats.ssoLoginsCompleted += 1;
    dayStats.ssoLogins += 1;
    if (params.actorStatus === "non_member") clientStats.ssoLoginsNonMember += 1;
    else if (params.actorStatus === "member") clientStats.ssoLoginsMember += 1;
  } else if (params.eventType === "token_verified") {
    clientStats.verifyChecks += 1;
  }

  // Prune daily entries older than 90 days
  const dailyKeys = Object.keys(store.daily).sort();
  if (dailyKeys.length > 90) {
    for (const oldKey of dailyKeys.slice(0, dailyKeys.length - 90)) {
      delete store.daily[oldKey];
    }
  }

  // AVG Artikel 9 compliance: NEVER store personal names or individual user identities in SSO analytics
  const anonymizedUserLabel = anonymizeSsoUserLabel(params.actorStatus);

  const event: SsoTelemetryEvent = {
    id: crypto.randomUUID(),
    timestamp: nowIso,
    clientId: rawClientId,
    clientName: clientStats.name,
    eventType: params.eventType,
    actorStatus: params.actorStatus,
    format: effectiveFormat,
    originHost,
    userLabel: anonymizedUserLabel,
    note: params.note ? String(params.note).slice(0, 140) : undefined,
  };

  store.recentEvents.unshift(event);
  if (store.recentEvents.length > 250) {
    store.recentEvents.length = 250;
  }

  persistAnalyticsStore();
}

export function getSsoAnalyticsSummary() {
  const store = ensureAnalyticsStore();
  const mergedClientsMap = new Map<string, SsoClientAnalytics>();

  for (const id of PRIMARY_KNOWN_CLIENT_IDS) {
    const info = resolveSsoClientInfo(id, null);
    mergedClientsMap.set(id, createEmptyClientStats(id, info));
  }

  for (const [id, stats] of Object.entries(store.clients)) {
    mergedClientsMap.set(id, { ...stats });
  }

  const clients = Array.from(mergedClientsMap.values()).sort((a, b) => {
    if (b.totalExportClicks !== a.totalExportClicks) return b.totalExportClicks - a.totalExportClicks;
    if (b.ssoScreenOpens !== a.ssoScreenOpens) return b.ssoScreenOpens - a.ssoScreenOpens;
    if (b.ssoLoginsCompleted !== a.ssoLoginsCompleted) return b.ssoLoginsCompleted - a.ssoLoginsCompleted;
    return a.name.localeCompare(b.name, "nl");
  });

  const totals = clients.reduce(
    (acc, c) => {
      acc.totalExportClicks += c.totalExportClicks;
      acc.anonymousExportAttempts += c.anonymousExportAttempts;
      acc.nonMemberExportAttempts += c.nonMemberExportAttempts;
      acc.memberExportAttempts += c.memberExportAttempts;
      acc.csvAttempts += c.csvAttempts;
      acc.jsonAttempts += c.jsonAttempts;
      acc.otherFormatAttempts += c.otherFormatAttempts;
      acc.ssoScreenOpens += c.ssoScreenOpens;
      acc.ssoScreenAnonOpens += c.ssoScreenAnonOpens;
      acc.ssoLoginsCompleted += c.ssoLoginsCompleted;
      acc.ssoLoginsNonMember += c.ssoLoginsNonMember;
      acc.ssoLoginsMember += c.ssoLoginsMember;
      acc.verifyChecks += c.verifyChecks;
      return acc;
    },
    {
      totalExportClicks: 0,
      anonymousExportAttempts: 0,
      nonMemberExportAttempts: 0,
      memberExportAttempts: 0,
      nonMemberOrAnonExportAttempts: 0,
      csvAttempts: 0,
      jsonAttempts: 0,
      otherFormatAttempts: 0,
      ssoScreenOpens: 0,
      ssoScreenAnonOpens: 0,
      ssoLoginsCompleted: 0,
      ssoLoginsNonMember: 0,
      ssoLoginsMember: 0,
      verifyChecks: 0,
    }
  );
  totals.nonMemberOrAnonExportAttempts = totals.anonymousExportAttempts + totals.nonMemberExportAttempts;

  // Build chronological last 30 days array
  const daily: SsoDailyAnalytics[] = [];
  const today = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const key = d.toISOString().slice(0, 10);
    daily.push(
      store.daily[key] || {
        date: key,
        totalExports: 0,
        anonymousExports: 0,
        nonMemberExports: 0,
        memberExports: 0,
        ssoOpens: 0,
        ssoLogins: 0,
      }
    );
  }

  return {
    updatedAt: store.updatedAt,
    totals,
    clients,
    daily,
    recentEvents: store.recentEvents.slice(0, 150),
    knownClients: PRIMARY_KNOWN_CLIENT_IDS.map((id) => resolveSsoClientInfo(id, null)),
  };
}

export function resetSsoAnalytics() {
  analyticsStore = createEmptyAnalyticsStore();
  persistAnalyticsStore();
  return getSsoAnalyticsSummary();
}

export function isValidPkceS256Challenge(codeChallenge?: string | null): boolean {
  if (!codeChallenge || typeof codeChallenge !== "string") return false;
  const trimmed = codeChallenge.trim();
  return trimmed.length >= 43 && trimmed.length <= 128 && /^[A-Za-z0-9_-]+$/.test(trimmed);
}

export function createAuthorizationCode(params: {
  userId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod?: string;
  scope?: string;
  nonce?: string;
}): string {
  cleanupExpiredCodes();
  const normalizedMethod = String(params.codeChallengeMethod || "S256").toUpperCase();
  if (normalizedMethod !== "S256" || !isValidPkceS256Challenge(params.codeChallenge)) {
    throw new Error("PKCE S256 code_challenge is verplicht voor OSL SSO.");
  }

  const code = crypto.randomBytes(32).toString("base64url");
  authCodeStore.set(code, {
    code,
    userId: String(params.userId),
    clientId: String(params.clientId || "osl-dataproduct"),
    redirectUri: params.redirectUri,
    codeChallenge: params.codeChallenge.trim(),
    codeChallengeMethod: "S256",
    scope: params.scope || "openid profile email export:csv export:json",
    nonce: params.nonce || undefined,
    expiresAt: Date.now() + 5 * 60 * 1000, // 5 minutes
  });

  return code;
}

function verifyPkce(codeVerifier: string | undefined, entry: AuthorizationCodeEntry): boolean {
  // Mandatory PKCE S256 for public SPA clients (RFC 7636)
  if (!entry.codeChallenge || entry.codeChallengeMethod !== "S256") {
    return false;
  }
  if (
    !codeVerifier ||
    typeof codeVerifier !== "string" ||
    codeVerifier.length < 43 ||
    codeVerifier.length > 128
  ) {
    return false;
  }
  const expected = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(entry.codeChallenge, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function buildUserSsoClaims(user: any, safeUser?: any) {
  const email = user.email || (String(user.username || "").includes("@") ? user.username : `${user.username}@leden.onafhankelijksteenwijkerland.nl`);
  const name = user.fullName || user.username || email;
  const role = String(user.role || "member");
  const isMember = Boolean(safeUser?.isLid ?? (user.billingStatus === "paid" || user.billingStatus === "exempt" || role === "admin" || role === "raadslid" || role === "bestuur"));
  const membershipState = safeUser?.membershipState || (isMember ? "active" : "unpaid");
  const scopes = ["openid", "profile", "email", "export:csv", "export:json"];

  return {
    sub: String(user.id),
    id: String(user.id),
    username: String(user.username || email),
    email: String(email),
    name: String(name),
    role,
    is_member: isMember,
    membership_state: membershipState,
    scopes,
    scope: scopes.join(" "),
  };
}

export function issueTokensForUser(params: {
  user: any;
  safeUser?: any;
  clientId: string;
  scope?: string;
  nonce?: string;
}) {
  const pair = ensureKeypair();
  const issuer = getIssuerBaseUrl();
  const baseClaims = buildUserSsoClaims(params.user, params.safeUser);
  const effectiveScope = params.scope || baseClaims.scope;
  const accessJti = crypto.randomUUID();
  const refreshJti = crypto.randomUUID();
  const tokenVersion = Number(params.user?.tokenVersion || 1);

  const accessTokenPayload = {
    ...baseClaims,
    tv: tokenVersion,
    scope: effectiveScope,
    client_id: params.clientId,
    token_use: "access",
    jti: accessJti,
  };

  const access_token = jwt.sign(accessTokenPayload, pair.privateKeyPem, {
    algorithm: "RS256",
    keyid: pair.kid,
    issuer,
    audience: params.clientId,
    expiresIn: "1h",
  });

  const idTokenPayload: Record<string, any> = {
    ...baseClaims,
    tv: tokenVersion,
    token_use: "id",
  };
  if (params.nonce) {
    idTokenPayload.nonce = params.nonce;
  }

  const id_token = jwt.sign(idTokenPayload, pair.privateKeyPem, {
    algorithm: "RS256",
    keyid: pair.kid,
    issuer,
    audience: params.clientId,
    expiresIn: "1h",
  });

  const refresh_token = jwt.sign(
    {
      sub: String(params.user.id),
      tv: tokenVersion,
      client_id: params.clientId,
      scope: effectiveScope,
      token_use: "refresh",
      jti: refreshJti,
    },
    pair.privateKeyPem,
    {
      algorithm: "RS256",
      keyid: pair.kid,
      issuer,
      audience: params.clientId,
      expiresIn: "30d",
    }
  );

  return {
    token_type: "Bearer",
    expires_in: 3600,
    access_token,
    id_token,
    refresh_token,
    scope: effectiveScope,
    user: {
      sub: baseClaims.sub,
      id: baseClaims.id,
      username: baseClaims.username,
      email: baseClaims.email,
      name: baseClaims.name,
      role: baseClaims.role,
      is_member: baseClaims.is_member,
      membership_state: baseClaims.membership_state,
      scopes: baseClaims.scopes,
    },
  };
}

export function consumeAuthorizationCode(params: {
  code: string;
  redirectUri?: string;
  clientId?: string;
  codeVerifier?: string;
}): { ok: true; entry: AuthorizationCodeEntry } | { ok: false; error: string; status: number } {
  cleanupExpiredCodes();
  const entry = authCodeStore.get(params.code);
  if (!entry) {
    return { ok: false, error: "invalid_grant: autorisatiecode is verlopen, ongeldig of al gebruikt.", status: 400 };
  }

  // Single-use enforcement
  authCodeStore.delete(params.code);

  if (entry.expiresAt <= Date.now()) {
    return { ok: false, error: "invalid_grant: autorisatiecode is verlopen.", status: 400 };
  }

  if (params.clientId && params.clientId !== entry.clientId) {
    return { ok: false, error: "invalid_client: client_id komt niet overeen.", status: 400 };
  }

  // Exact redirect_uri match is mandatory whenever the authorization request carried a redirect_uri
  if (!params.redirectUri || params.redirectUri !== entry.redirectUri) {
    return { ok: false, error: "invalid_grant: exacte redirect_uri komt niet overeen.", status: 400 };
  }

  if (!verifyPkce(params.codeVerifier, entry)) {
    return { ok: false, error: "invalid_grant: PKCE code_verifier verificatie mislukt.", status: 400 };
  }

  return { ok: true, entry };
}

function pruneExpiredRevokedRefreshJtis(now: number): void {
  for (const [jti, expMs] of revokedRefreshJtis.entries()) {
    if (!Number.isFinite(expMs) || expMs <= now) {
      revokedRefreshJtis.delete(jti);
    }
  }
}

export function verifyRefreshToken(refreshToken: string): { ok: true; payload: any } | { ok: false; error: string } {
  const pair = ensureKeypair();
  try {
    const decoded = jwt.verify(refreshToken, pair.publicKeyPem, {
      algorithms: ["RS256"],
      issuer: getIssuerBaseUrl(),
    }) as any;
    if (!decoded || decoded.token_use !== "refresh" || !decoded.sub) {
      return { ok: false, error: "Ongeldig refresh token type." };
    }
    pruneExpiredRevokedRefreshJtis(Date.now());
    if (decoded.jti && revokedRefreshJtis.has(decoded.jti)) {
      return { ok: false, error: "Refresh token is ingetrokken." };
    }
    return { ok: true, payload: decoded };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Refresh token verificatie mislukt." };
  }
}

export function revokeRefreshToken(refreshToken?: string | null): boolean {
  if (!refreshToken || typeof refreshToken !== "string") return false;
  const pair = ensureKeypair();
  try {
    const decoded = jwt.verify(refreshToken, pair.publicKeyPem, {
      algorithms: ["RS256"],
      issuer: getIssuerBaseUrl(),
      ignoreExpiration: true,
    }) as any;
    if (decoded?.jti) {
      const now = Date.now();
      const expMs =
        typeof decoded.exp === "number" && Number.isFinite(decoded.exp)
          ? decoded.exp * 1000
          : now + 30 * 24 * 60 * 60 * 1000;
      if (expMs > now) {
        revokedRefreshJtis.set(String(decoded.jti), expMs);
      }
      pruneExpiredRevokedRefreshJtis(now);
      const serialized = Array.from(revokedRefreshJtis.entries()).map(([jti, exp]) => ({ jti, exp }));
      saveVaultKv(KV_REVOKED_REFRESH_KEY, serialized);
      return true;
    }
  } catch {
    // ignore malformed token on logout
  }
  return false;
}

export function verifySsoOrPortalAccessToken(
  token: string,
  portalJwtSecret: string,
  users: any[],
  getSafeUserFn: (u: any) => any
): { valid: true; claims: any; user: any } | { valid: false; error: string } {
  const pair = ensureKeypair();
  let decoded: any = null;

  // 1. Try RS256 SSO access_token first (strict issuer + token_use === "access" pinning)
  try {
    decoded = jwt.verify(token, pair.publicKeyPem, {
      algorithms: ["RS256"],
      issuer: getIssuerBaseUrl(),
    });
    if (decoded?.token_use !== "access") {
      return { valid: false, error: "Alleen SSO access_tokens zijn toegestaan voor deze aanvraag." };
    }
  } catch (_rsErr) {
    // 2. Fallback to HS256 Portal session token (pinned algorithm, rejecting pre-auth 2FA challenges)
    try {
      decoded = jwt.verify(token, portalJwtSecret, { algorithms: ["HS256"] });
      if (decoded?.purpose === "2fa_challenge") {
        return { valid: false, error: "Tweestapsverificatie nog niet afgerond." };
      }
      if (decoded?.token_use && decoded.token_use !== "access") {
        return { valid: false, error: "Ongeldig token type." };
      }
    } catch (hsErr: any) {
      return { valid: false, error: hsErr?.message || "Token ongeldig of verlopen." };
    }
  }

  // Strictly match by immutable user ID only (never fall back to username to prevent username-reuse takeover)
  const lookupId = String(decoded?.sub || decoded?.id || "").trim();
  const user = lookupId ? users.find((u: any) => String(u.id) === lookupId) : undefined;
  if (!user || user.isActive === false) {
    return { valid: false, error: "Gebruiker niet gevonden of account gedeactiveerd." };
  }
  if (Number(decoded?.tv || 1) !== Number(user.tokenVersion || 1)) {
    return { valid: false, error: "Sessie is beëindigd na een beveiligingswijziging." };
  }

  const isPrivileged = user.role === "admin" || user.role === "key-user" || user.role === "voorzitter";
  if (user.portalApproved === false && !isPrivileged) {
    return { valid: false, error: "Account wacht nog op goedkeuring." };
  }

  const safeUser = getSafeUserFn(user);
  const claims = buildUserSsoClaims(user, safeUser);
  return {
    valid: true,
    user: safeUser,
    claims: {
      ...claims,
      iss: decoded?.iss || getIssuerBaseUrl(),
      aud: decoded?.aud || "osl-dataproduct",
      exp: decoded?.exp,
      iat: decoded?.iat,
    },
  };
}
