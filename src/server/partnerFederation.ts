import crypto from "crypto";
import net from "node:net";
import { loadVaultKv, saveVaultKv } from "./vaultDatabase.js";
import { isBlockedIpAddress, resolveAndValidateHostIp } from "./safeOutboundFetch.js";
import { getEffectivePartySettings } from "./partySettingsService.js";

const KV_PARTNER_EVENTS = "federation_partner_events";
const KV_REMOTE_TICKETS = "federation_remote_tickets";
const KV_SYNC_STATE = "federation_sync_state";

export interface PartnerSiteConfig {
  siteId: string;
  siteName: string;
  baseUrl: string;
  secret?: string;
}

export interface PartnerSyncStatusEntry {
  siteId: string;
  siteName: string;
  baseUrl: string;
  lastSyncAt: string | null;
  lastStatus: "ok" | "error" | "never";
  lastError?: string | null;
  eventCount: number;
}

export interface PartnerFederatedEvent {
  id: string; // Deterministic local ID: partner_<siteId>_<remoteId>
  federationUid: string; // <siteId>:<remoteId>
  originSiteId: string;
  originSiteName: string;
  originSiteUrl: string;
  remoteEventId: string;
  isPartnerEvent: true;
  canEditLocally: false;
  shareWithPartners: true;
  partnerSource: {
    siteId: string;
    siteName: string;
    siteUrl: string;
    remoteEventId: string;
  };
  title: string;
  slug?: string;
  date: string;
  address: string;
  startTime: string;
  endTime: string;
  shortDescription: string;
  description: string;
  isPublic: boolean;
  isPublished: boolean;
  isCancelled: boolean;
  nonMemberPrice: number;
  ticketNotes: string;
  locationHiddenUntil12h: boolean;
  lat?: number;
  lng?: number;
  thumbnailUrl?: string;
  backgroundUrl?: string;
  headerUrl?: string;
  attendeesCount: number;
  createdAt?: string;
  updatedAt?: string;
  syncedAt: string;
}

export interface FederatedRemoteTicketRecord {
  id: string;
  ticketCode: string;
  eventId: string; // Local or partner event ID
  remoteEventId?: string;
  federationUid: string;
  originSiteId: string;
  originSiteName: string;
  fullName: string;
  email: string;
  phone?: string;
  isMember: boolean;
  price: number;
  paid: boolean;
  status: "active" | "cancelled" | "pending_payment";
  registeredAt: string;
  cancelledAt?: string;
  cancelReason?: string;
  checkedIn: boolean;
  checkedInAt?: string | null;
  checkInStatus: "accepted" | "rejected" | "pending";
  scannedBy?: {
    id: string;
    name: string;
    role: string;
  } | null;
  rejectionReason?: string;
  syncedAt: string;
}

// In-memory hot caches backed by AES-256-GCM Vault KV
let cachedPartnerEvents: PartnerFederatedEvent[] | null = null;
let cachedRemoteTickets: FederatedRemoteTicketRecord[] | null = null;
let cachedSyncStatus: Record<string, PartnerSyncStatusEntry> | null = null;

function sanitizeSlugToken(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

export function buildPartnerEventLocalId(originSiteId: string, remoteEventId: string): string {
  const safeSite = sanitizeSlugToken(originSiteId) || "partner";
  const safeRemote = sanitizeSlugToken(remoteEventId) || "event";
  return `partner_${safeSite}_${safeRemote}`;
}

export function getOwnSiteIdentity(): { siteId: string; siteName: string; baseUrl: string } {
  const domain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl").trim();
  const explicitBase = (process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
  const baseUrl = explicitBase || (domain ? `https://${domain.replace(/^https?:\/\//i, "").replace(/\/+$/, "")}` : `http://localhost:${process.env.PORT || 3000}`);
  const rawSiteId = (process.env.PARTNER_SITE_ID || domain.split(".")[0] || "osl").trim();
  const siteId = sanitizeSlugToken(rawSiteId) || "osl";
  const effectivePartyName = getEffectivePartySettings()?.partyName?.trim();
  const siteName = (process.env.PARTNER_SITE_NAME || effectivePartyName || "Onafhankelijk Steenwijkerland").trim();
  return { siteId, siteName, baseUrl };
}

export function getFederationSecret(): string {
  return (process.env.PARTNER_FEDERATION_SECRET || "").trim();
}

function isPrivateOrMetadataIp(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    h === "169.254.169.254" ||
    h === "metadata.google.internal" ||
    h === "metadata" ||
    h === "0.0.0.0" ||
    h.startsWith("169.254.") ||
    h.startsWith("fe80:")
  ) {
    return true;
  }
  const withoutZone = h.includes("%") ? h.slice(0, h.indexOf("%")) : h;
  if (net.isIP(withoutZone) !== 0 && isBlockedIpAddress(withoutZone)) {
    // Distinguish link-local/metadata/unspecified from localhost when allowLocalhost is true
    if (withoutZone !== "127.0.0.1" && withoutZone !== "::1" && !withoutZone.startsWith("127.")) {
      return true;
    }
  }
  return false;
}

function isLoopbackOrPrivateNetwork(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local")) {
    return true;
  }
  const withoutZone = h.includes("%") ? h.slice(0, h.indexOf("%")) : h;
  if (net.isIP(withoutZone) !== 0) {
    return isBlockedIpAddress(withoutZone);
  }
  return false;
}

/**
 * Validates configured partner URL against SSRF risks and wildcard patterns.
 * Always blocks wildcards, fragments, cloud metadata endpoints & non-HTTP(S) schemes.
 * Blocks loopback/private networks (including IPv4-mapped IPv6) unless PARTNER_ALLOW_LOCALHOST=1.
 */
export function validatePartnerUrl(rawUrl: string): { valid: boolean; normalizedUrl?: string; reason?: string } {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { valid: false, reason: "Lege URL" };
  }
  if (rawUrl.includes("*")) {
    return { valid: false, reason: "Wildcards in partner-URL zijn niet toegestaan" };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: "Ongeldige URL-syntaxis" };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { valid: false, reason: "Alleen http:// of https:// toegestaan" };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: "Inloggegevens in URL zijn niet toegestaan" };
  }
  if (parsed.hash) {
    return { valid: false, reason: "URL-fragmenten zijn niet toegestaan" };
  }
  if (isPrivateOrMetadataIp(parsed.hostname)) {
    return { valid: false, reason: "Metadata-, privé- of link-local adres geblokkeerd" };
  }

  const allowLocalhost =
    process.env.PARTNER_ALLOW_LOCALHOST === "1" ||
    process.env.PARTNER_ALLOW_LOCALHOST === "true" ||
    process.env.NODE_ENV !== "production";

  if (isLoopbackOrPrivateNetwork(parsed.hostname) && !allowLocalhost) {
    return { valid: false, reason: "Lokale/privé-netwerk URL niet toegestaan zonder PARTNER_ALLOW_LOCALHOST=1" };
  }

  if (process.env.NODE_ENV === "production" && !allowLocalhost && parsed.protocol !== "https:") {
    return { valid: false, reason: "Alleen https:// toegestaan voor partnerfederatie in productie" };
  }

  return {
    valid: true,
    normalizedUrl: `${parsed.protocol}//${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`.replace(/\/+$/, ""),
  };
}

/**
 * Parses configured partners from PARTNER_SITES_JSON and/or PARTNER_SITE_URLS.
 * PARTNER_SITE_URLS supports comma-separated URLs or `url|Partner Naam` pairs.
 */
export function getConfiguredPartners(): PartnerSiteConfig[] {
  const results: PartnerSiteConfig[] = [];
  const seenUrls = new Set<string>();
  const own = getOwnSiteIdentity();

  const jsonRaw = (process.env.PARTNER_SITES_JSON || "").trim();
  if (jsonRaw) {
    try {
      const parsed = JSON.parse(jsonRaw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const urlCheck = validatePartnerUrl(String(item.url || item.baseUrl || ""));
          if (!urlCheck.valid || !urlCheck.normalizedUrl) continue;
          const host = new URL(urlCheck.normalizedUrl).hostname;
          const siteId = sanitizeSlugToken(item.id || item.siteId || host.split(".")[0] || "partner");
          if (siteId === own.siteId && urlCheck.normalizedUrl === own.baseUrl) continue;
          if (seenUrls.has(urlCheck.normalizedUrl)) continue;
          seenUrls.add(urlCheck.normalizedUrl);
          results.push({
            siteId,
            siteName: String(item.name || item.siteName || host).trim(),
            baseUrl: urlCheck.normalizedUrl,
            ...(item.secret && typeof item.secret === "string" ? { secret: item.secret.trim() } : {}),
          });
        }
      }
    } catch (err) {
      console.warn("[FEDERATION] Ongeldige JSON in PARTNER_SITES_JSON:", err);
    }
  }

  const urlsRaw = (process.env.PARTNER_SITE_URLS || "").trim();
  if (urlsRaw) {
    for (const chunk of urlsRaw.split(",")) {
      const trimmed = chunk.trim();
      if (!trimmed) continue;
      const [rawUrl, explicitName] = trimmed.split("|").map((s) => s.trim());
      const urlCheck = validatePartnerUrl(rawUrl);
      if (!urlCheck.valid || !urlCheck.normalizedUrl) continue;
      if (seenUrls.has(urlCheck.normalizedUrl)) continue;
      const host = new URL(urlCheck.normalizedUrl).hostname;
      const siteId = sanitizeSlugToken(host.split(".")[0] || "partner");
      if (siteId === own.siteId && urlCheck.normalizedUrl === own.baseUrl) continue;
      seenUrls.add(urlCheck.normalizedUrl);
      results.push({
        siteId,
        siteName: explicitName || host,
        baseUrl: urlCheck.normalizedUrl,
      });
    }
  }

  return results;
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 32 || c === 127) return true;
  }
  return false;
}

export function resolveAbsoluteMediaUrl(rawUrl: string | undefined, originBaseUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed || hasControlChars(trimmed)) return "";
  const lower = trimmed.toLowerCase();
  // Explicitly block dangerous schemes (data:, javascript:, vbscript:, file:, blob:) from remote partners
  if (
    lower.startsWith("data:") ||
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("file:") ||
    lower.startsWith("blob:")
  ) {
    return "";
  }
  if (lower.startsWith("https://") || lower.startsWith("http://")) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.href;
      }
      return "";
    } catch {
      return "";
    }
  }
  if (trimmed.startsWith("//")) return "";
  const cleanOrigin = originBaseUrl.replace(/\/+$/, "");
  if (!cleanOrigin || (!cleanOrigin.startsWith("https://") && !cleanOrigin.startsWith("http://"))) {
    return "";
  }
  return trimmed.startsWith("/") ? `${cleanOrigin}${trimmed}` : `${cleanOrigin}/${trimmed}`;
}

export function signFederationRequest(params: {
  method: string;
  path: string;
  bodyString?: string;
  secret: string;
  timestamp?: string;
}): { timestamp: string; signature: string } {
  const timestamp = params.timestamp || String(Date.now());
  const method = params.method.toUpperCase();
  const cleanPath = params.path.split("?")[0];
  const bodyHash = crypto
    .createHash("sha256")
    .update(params.bodyString || "", "utf8")
    .digest("hex");
  const canonical = `${timestamp}.${method}.${cleanPath}.${bodyHash}`;
  const hmac = crypto.createHmac("sha256", params.secret).update(canonical, "utf8").digest("hex");
  return { timestamp, signature: `sha256=${hmac}` };
}

// In-memory replay protection cache for signed federation requests (5-minute TTL matching timestamp window)
const FEDERATION_REPLAY_TTL_MS = 5 * 60 * 1000;
const FEDERATION_REPLAY_MAX_ENTRIES = 10_000;
const usedFederationSignatures = new Map<string, number>();

export function clearFederationReplayCacheForTests(): void {
  usedFederationSignatures.clear();
}

function pruneFederationReplayCache(now: number): void {
  if (usedFederationSignatures.size < 256) return;
  for (const [key, expiresAt] of usedFederationSignatures.entries()) {
    if (expiresAt <= now) {
      usedFederationSignatures.delete(key);
    }
  }
  if (usedFederationSignatures.size > FEDERATION_REPLAY_MAX_ENTRIES) {
    const excess = usedFederationSignatures.size - FEDERATION_REPLAY_MAX_ENTRIES;
    let removed = 0;
    for (const key of usedFederationSignatures.keys()) {
      usedFederationSignatures.delete(key);
      removed++;
      if (removed >= excess) break;
    }
  }
}

export function verifyFederationSignature(params: {
  method: string;
  path: string;
  rawBody: Buffer | string;
  timestampHeader?: string;
  signatureHeader?: string;
  senderSiteId?: string;
}): { ok: boolean; status: number; error?: string } {
  const partners = getConfiguredPartners();
  const globalSecret = getFederationSecret();
  const matchedPartner = params.senderSiteId
    ? partners.find((p) => p.siteId === sanitizeSlugToken(params.senderSiteId!))
    : undefined;

  const candidateSecrets = Array.from(
    new Set([matchedPartner?.secret, globalSecret].filter((s): s is string => Boolean(s && s.length >= 8)))
  );

  if (candidateSecrets.length === 0) {
    return {
      ok: false,
      status: 503,
      error: "Partnerfederatie is niet geconfigureerd op deze server (PARTNER_FEDERATION_SECRET ontbreekt).",
    };
  }

  const tsStr = String(params.timestampHeader || "").trim();
  const sigStr = String(params.signatureHeader || "").trim();
  if (!tsStr || !sigStr) {
    return { ok: false, status: 401, error: "Ontbrekende partner-handtekening of tijdstempel." };
  }

  const now = Date.now();
  const tsNum = Number(tsStr);
  if (!Number.isFinite(tsNum) || Math.abs(now - tsNum) > FEDERATION_REPLAY_TTL_MS) {
    return { ok: false, status: 401, error: "Partnerverzoek verlopen of ongeldige tijdstempel." };
  }

  const rawBuf = Buffer.isBuffer(params.rawBody)
    ? params.rawBody
    : Buffer.from(String(params.rawBody || ""), "utf8");
  const bodyHash = crypto.createHash("sha256").update(rawBuf).digest("hex");
  const cleanPath = params.path.split("?")[0];
  const canonical = `${tsStr}.${params.method.toUpperCase()}.${cleanPath}.${bodyHash}`;

  for (const sec of candidateSecrets) {
    const expected = `sha256=${crypto.createHmac("sha256", sec).update(canonical, "utf8").digest("hex")}`;
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(sigStr, "utf8");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      pruneFederationReplayCache(now);
      const replayKey = `${sanitizeSlugToken(params.senderSiteId || "global")}:${tsStr}:${sigStr}`;
      const existingExpiry = usedFederationSignatures.get(replayKey);
      if (existingExpiry && existingExpiry > now) {
        return { ok: false, status: 409, error: "Partnerverzoek is reeds verwerkt (replay geblokkeerd)." };
      }
      usedFederationSignatures.set(replayKey, now + FEDERATION_REPLAY_TTL_MS);
      return { ok: true, status: 200 };
    }
  }

  return { ok: false, status: 403, error: "Ongeldige partner-handtekening." };
}

function loadPartnerEventsStore(): PartnerFederatedEvent[] {
  if (cachedPartnerEvents !== null) return cachedPartnerEvents;
  const loaded = loadVaultKv<PartnerFederatedEvent[]>(KV_PARTNER_EVENTS);
  cachedPartnerEvents = Array.isArray(loaded) ? loaded : [];
  return cachedPartnerEvents;
}

function persistPartnerEventsStore(events: PartnerFederatedEvent[]) {
  cachedPartnerEvents = events;
  saveVaultKv(KV_PARTNER_EVENTS, events);
}

function loadRemoteTicketsStore(): FederatedRemoteTicketRecord[] {
  if (cachedRemoteTickets !== null) return cachedRemoteTickets;
  const loaded = loadVaultKv<FederatedRemoteTicketRecord[]>(KV_REMOTE_TICKETS);
  cachedRemoteTickets = Array.isArray(loaded) ? loaded : [];
  return cachedRemoteTickets;
}

function persistRemoteTicketsStore(tickets: FederatedRemoteTicketRecord[]) {
  cachedRemoteTickets = tickets;
  saveVaultKv(KV_REMOTE_TICKETS, tickets);
}

function loadSyncStatusStore(): Record<string, PartnerSyncStatusEntry> {
  if (cachedSyncStatus !== null) return cachedSyncStatus;
  const loaded = loadVaultKv<Record<string, PartnerSyncStatusEntry>>(KV_SYNC_STATE);
  cachedSyncStatus = loaded && typeof loaded === "object" ? loaded : {};
  return cachedSyncStatus;
}

function saveSyncStatusEntry(entry: PartnerSyncStatusEntry) {
  const store = { ...loadSyncStatusStore() };
  store[entry.baseUrl] = entry;
  cachedSyncStatus = store;
  saveVaultKv(KV_SYNC_STATE, store);
}

export function getPartnerEventsSnapshot(): PartnerFederatedEvent[] {
  return loadPartnerEventsStore();
}

export function getMergedEvents(db: any): any[] {
  const localEvents = Array.isArray(db?.events) ? db.events : [];
  const own = getOwnSiteIdentity();
  const partnerEvents = loadPartnerEventsStore().filter(
    (pe) => pe && pe.originSiteId !== own.siteId && !localEvents.some((le: any) => le.id === pe.id)
  );
  return [...localEvents, ...partnerEvents];
}

export function findMergedEventById(db: any, idOrSlug: string): any | null {
  const target = String(idOrSlug || "").trim();
  if (!target) return null;
  const localEvents = Array.isArray(db?.events) ? db.events : [];
  const localHit = localEvents.find(
    (e: any) => String(e.id) === target || (e.slug && String(e.slug) === target)
  );
  if (localHit) return localHit;

  const partnerEvents = loadPartnerEventsStore();
  return (
    partnerEvents.find(
      (e) =>
        String(e.id) === target ||
        String(e.federationUid) === target ||
        (e.slug && String(e.slug) === target)
    ) || null
  );
}

export function toPartnerEventExportPayload(ev: any, requestOrigin?: string): any {
  const own = getOwnSiteIdentity();
  const effectiveOrigin = (requestOrigin || own.baseUrl).replace(/\/+$/, "");
  const remoteEventId = String(ev.id);
  return {
    federationUid: ev.federationUid || `${own.siteId}:${remoteEventId}`,
    originSiteId: own.siteId,
    originSiteName: own.siteName,
    originSiteUrl: effectiveOrigin,
    remoteEventId,
    title: ev.title || "",
    ...(ev.slug ? { slug: ev.slug } : {}),
    date: ev.date || "",
    address: ev.address || "",
    startTime: ev.startTime || "",
    endTime: ev.endTime || "",
    shortDescription: ev.shortDescription || "",
    description: ev.description || "",
    isPublic: ev.isPublic !== false,
    isPublished: ev.isPublished !== false,
    isCancelled: Boolean(ev.isCancelled),
    nonMemberPrice: typeof ev.nonMemberPrice === "number" ? ev.nonMemberPrice : Number(ev.nonMemberPrice) || 0,
    ticketNotes: ev.ticketNotes || "",
    locationHiddenUntil12h: ev.locationHiddenUntil12h !== false,
    ...(ev.lat !== undefined ? { lat: ev.lat } : {}),
    ...(ev.lng !== undefined ? { lng: ev.lng } : {}),
    thumbnailUrl: resolveAbsoluteMediaUrl(ev.thumbnailUrl, effectiveOrigin),
    backgroundUrl: resolveAbsoluteMediaUrl(ev.backgroundUrl, effectiveOrigin),
    headerUrl: resolveAbsoluteMediaUrl(ev.headerUrl, effectiveOrigin),
    attendeesCount: Array.isArray(ev.attendees) ? ev.attendees.length : Number(ev.attendeesCount) || 0,
    createdAt: ev.createdAt,
    updatedAt: ev.updatedAt || new Date().toISOString(),
  };
}

export function normalizeIncomingPartnerEvent(raw: any): PartnerFederatedEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const originSiteId = sanitizeSlugToken(raw.originSiteId || raw.partnerSource?.siteId || "");
  const remoteEventId = String(raw.remoteEventId || raw.id || "").trim();
  if (!originSiteId || !remoteEventId) return null;

  const own = getOwnSiteIdentity();
  if (originSiteId === own.siteId) return null; // Never import own events back

  const originSiteUrl = String(raw.originSiteUrl || "").trim().replace(/\/+$/, "");
  const originSiteName = String(raw.originSiteName || originSiteId).trim();
  const localId = buildPartnerEventLocalId(originSiteId, remoteEventId);
  const federationUid = String(raw.federationUid || `${originSiteId}:${remoteEventId}`);

  return {
    id: localId,
    federationUid,
    originSiteId,
    originSiteName,
    originSiteUrl,
    remoteEventId,
    isPartnerEvent: true,
    canEditLocally: false,
    shareWithPartners: true,
    partnerSource: {
      siteId: originSiteId,
      siteName: originSiteName,
      siteUrl: originSiteUrl,
      remoteEventId,
    },
    title: String(raw.title || ""),
    ...(raw.slug ? { slug: String(raw.slug) } : {}),
    date: String(raw.date || ""),
    address: String(raw.address || ""),
    startTime: String(raw.startTime || ""),
    endTime: String(raw.endTime || ""),
    shortDescription: String(raw.shortDescription || ""),
    description: String(raw.description || ""),
    isPublic: raw.isPublic !== false,
    isPublished: raw.isPublished !== false,
    isCancelled: Boolean(raw.isCancelled),
    nonMemberPrice: typeof raw.nonMemberPrice === "number" ? raw.nonMemberPrice : Number(raw.nonMemberPrice) || 0,
    ticketNotes: String(raw.ticketNotes || ""),
    locationHiddenUntil12h: raw.locationHiddenUntil12h !== false,
    ...(raw.lat !== undefined ? { lat: Number(raw.lat) } : {}),
    ...(raw.lng !== undefined ? { lng: Number(raw.lng) } : {}),
    thumbnailUrl: raw.thumbnailUrl ? resolveAbsoluteMediaUrl(String(raw.thumbnailUrl), originSiteUrl) : "",
    backgroundUrl: raw.backgroundUrl ? resolveAbsoluteMediaUrl(String(raw.backgroundUrl), originSiteUrl) : "",
    headerUrl: raw.headerUrl ? resolveAbsoluteMediaUrl(String(raw.headerUrl), originSiteUrl) : "",
    attendeesCount: Number(raw.attendeesCount) || 0,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    syncedAt: new Date().toISOString(),
  };
}

export function upsertSyncedPartnerEvent(rawEvent: any): PartnerFederatedEvent | null {
  const normalized = normalizeIncomingPartnerEvent(rawEvent);
  if (!normalized) return null;
  const list = [...loadPartnerEventsStore()];
  const idx = list.findIndex(
    (e) => e.federationUid === normalized.federationUid || e.id === normalized.id
  );
  if (idx >= 0) {
    list[idx] = normalized;
  } else {
    list.push(normalized);
  }
  persistPartnerEventsStore(list);
  return normalized;
}

export function removeSyncedPartnerEvent(federationUidOrLocalId: string): boolean {
  const target = String(federationUidOrLocalId || "").trim();
  if (!target) return false;
  const list = loadPartnerEventsStore();
  const filtered = list.filter(
    (e) => e.federationUid !== target && e.id !== target && e.remoteEventId !== target
  );
  if (filtered.length !== list.length) {
    persistPartnerEventsStore(filtered);
    return true;
  }
  return false;
}

export function replacePartnerEventsForOrigin(originSiteId: string, originBaseUrl: string, incoming: any[]): PartnerFederatedEvent[] {
  const cleanOriginId = sanitizeSlugToken(originSiteId);
  const existing = loadPartnerEventsStore().filter(
    (e) => e.originSiteId !== cleanOriginId && e.originSiteUrl !== originBaseUrl.replace(/\/+$/, "")
  );
  const normalizedList: PartnerFederatedEvent[] = [];
  for (const item of incoming) {
    const norm = normalizeIncomingPartnerEvent({
      ...item,
      originSiteId: item.originSiteId || cleanOriginId,
      originSiteUrl: item.originSiteUrl || originBaseUrl,
    });
    if (norm && norm.isPublished) {
      normalizedList.push(norm);
    }
  }
  persistPartnerEventsStore([...existing, ...normalizedList]);
  return normalizedList;
}

export function upsertFederatedRemoteTicket(record: FederatedRemoteTicketRecord): void {
  const store = [...loadRemoteTicketsStore()];
  const idx = store.findIndex(
    (t) =>
      String(t.ticketCode).toLowerCase() === String(record.ticketCode).toLowerCase() ||
      (t.id && t.id === record.id)
  );
  if (idx >= 0) {
    store[idx] = { ...store[idx], ...record, syncedAt: new Date().toISOString() };
  } else {
    store.push({ ...record, syncedAt: new Date().toISOString() });
  }
  persistRemoteTicketsStore(store);
}

export function getFederatedRemoteTicketsForEvent(event: any): FederatedRemoteTicketRecord[] {
  if (!event) return [];
  const store = loadRemoteTicketsStore();
  const fedUid = event.federationUid;
  return store.filter(
    (t) =>
      t.status !== "cancelled" &&
      (t.eventId === event.id ||
        (fedUid && t.federationUid === fedUid) ||
        (event.remoteEventId && t.remoteEventId === event.remoteEventId))
  );
}

export function findFederatedRemoteTicketByCode(ticketCode: string): FederatedRemoteTicketRecord | null {
  const code = String(ticketCode || "").trim().toLowerCase();
  if (!code) return null;
  return (
    loadRemoteTicketsStore().find(
      (t) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
    ) || null
  );
}

export function updateFederatedRemoteTicketCancellation(ticketCode: string, reason?: string): void {
  const code = String(ticketCode || "").trim().toLowerCase();
  if (!code) return;
  const store = [...loadRemoteTicketsStore()];
  const idx = store.findIndex(
    (t) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
  );
  if (idx >= 0) {
    store[idx] = {
      ...store[idx],
      status: "cancelled",
      cancelledAt: new Date().toISOString(),
      cancelReason: reason || "Geannuleerd",
      syncedAt: new Date().toISOString(),
    };
    persistRemoteTicketsStore(store);
  }
}

export function updateFederatedRemoteTicketScan(
  ticketCode: string,
  decision: "accepted" | "rejected" | "reset" | "pending",
  scannedBy?: { id: string; name: string; role: string } | null,
  rejectionReason?: string
): FederatedRemoteTicketRecord | null {
  const code = String(ticketCode || "").trim().toLowerCase();
  if (!code) return null;
  const store = [...loadRemoteTicketsStore()];
  const idx = store.findIndex(
    (t) => String(t.ticketCode || "").toLowerCase() === code || String(t.id || "").toLowerCase() === code
  );
  if (idx < 0) return null;

  const t = { ...store[idx] };
  if (decision === "accepted") {
    t.checkedIn = true;
    t.checkInStatus = "accepted";
    t.checkedInAt = new Date().toISOString();
    t.scannedBy = scannedBy || null;
    t.rejectionReason = "";
  } else if (decision === "rejected") {
    t.checkedIn = false;
    t.checkInStatus = "rejected";
    t.checkedInAt = new Date().toISOString();
    t.scannedBy = scannedBy || null;
    t.rejectionReason = String(rejectionReason || "Toegang geweigerd").trim();
  } else {
    t.checkedIn = false;
    t.checkInStatus = "pending";
    t.checkedInAt = null;
    t.scannedBy = null;
    t.rejectionReason = "";
  }
  t.syncedAt = new Date().toISOString();
  store[idx] = t;
  persistRemoteTicketsStore(store);
  return t;
}

export async function callPartnerApi<T = any>(
  partner: PartnerSiteConfig,
  method: "GET" | "POST",
  apiPath: string,
  payload?: any,
  timeoutMs = 4500
): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const urlCheck = validatePartnerUrl(partner.baseUrl);
  if (!urlCheck.valid || !urlCheck.normalizedUrl) {
    return { ok: false, status: 400, error: urlCheck.reason || "Ongeldige partner URL" };
  }

  const secret = partner.secret || getFederationSecret();
  if (!secret) {
    return { ok: false, status: 503, error: "Geen PARTNER_FEDERATION_SECRET ingesteld" };
  }

  const own = getOwnSiteIdentity();
  const bodyString = payload !== undefined ? JSON.stringify(payload) : "";
  const { timestamp, signature } = signFederationRequest({
    method,
    path: apiPath,
    bodyString,
    secret,
  });

  if (!apiPath.startsWith("/api/federation/")) {
    return { ok: false, status: 400, error: "Ongeldig federatie-API pad" };
  }

  const allowLocalhost =
    process.env.PARTNER_ALLOW_LOCALHOST === "1" ||
    process.env.PARTNER_ALLOW_LOCALHOST === "true" ||
    process.env.NODE_ENV !== "production";

  // Pre-resolve DNS and validate all returned IPs against private/metadata ranges before connecting
  const parsedPartnerUrl = new URL(urlCheck.normalizedUrl);
  const dnsCheck = await resolveAndValidateHostIp(parsedPartnerUrl.hostname, { allowPrivate: allowLocalhost });
  if (!dnsCheck.ok) {
    return { ok: false, status: 403, error: dnsCheck.reason };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${urlCheck.normalizedUrl}${apiPath}`, {
      method,
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Partner-Id": own.siteId,
        "X-Partner-Name": own.siteName,
        "X-Partner-Base-Url": own.baseUrl,
        "X-Partner-Timestamp": timestamp,
        "X-Partner-Signature": signature,
      },
      ...(method === "POST" ? { body: bodyString } : {}),
    });
    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        status: 403,
        error: "Onverwachte redirect bij partnerfederatie geweigerd",
      };
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: data as T,
        error: (data as any)?.error || `HTTP ${res.status}`,
      };
    }
    return { ok: true, status: res.status, data: data as T };
  } catch (err: any) {
    return {
      ok: false,
      status: 502,
      error: err?.name === "AbortError" ? "Time-out bij partnerverbinding" : err?.message || "Verbindingsfout",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function callPartnerBinaryApi(
  partner: PartnerSiteConfig,
  apiPath: string,
  timeoutMs = 15000,
  maxBytes = 25 * 1024 * 1024
): Promise<{ ok: boolean; status: number; buffer?: Buffer; contentType?: string; error?: string }> {
  const urlCheck = validatePartnerUrl(partner.baseUrl);
  if (!urlCheck.valid || !urlCheck.normalizedUrl) {
    return { ok: false, status: 400, error: urlCheck.reason || "Ongeldige partner URL" };
  }

  const secret = partner.secret || getFederationSecret();
  if (!secret) {
    return { ok: false, status: 503, error: "Geen PARTNER_FEDERATION_SECRET ingesteld" };
  }

  if (!apiPath.startsWith("/api/federation/")) {
    return { ok: false, status: 400, error: "Ongeldig federatie-API pad" };
  }

  const own = getOwnSiteIdentity();
  const { timestamp, signature } = signFederationRequest({
    method: "GET",
    path: apiPath,
    bodyString: "",
    secret,
  });

  const allowLocalhost =
    process.env.PARTNER_ALLOW_LOCALHOST === "1" ||
    process.env.PARTNER_ALLOW_LOCALHOST === "true" ||
    process.env.NODE_ENV !== "production";

  const parsedPartnerUrl = new URL(urlCheck.normalizedUrl);
  const dnsCheck = await resolveAndValidateHostIp(parsedPartnerUrl.hostname, { allowPrivate: allowLocalhost });
  if (!dnsCheck.ok) {
    return { ok: false, status: 403, error: dnsCheck.reason };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${urlCheck.normalizedUrl}${apiPath}`, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "X-Partner-Id": own.siteId,
        "X-Partner-Name": own.siteName,
        "X-Partner-Base-Url": own.baseUrl,
        "X-Partner-Timestamp": timestamp,
        "X-Partner-Signature": signature,
      },
    });
    if (res.status >= 300 && res.status < 400) {
      return { ok: false, status: 403, error: "Onverwachte redirect bij partnerfederatie geweigerd" };
    }
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }
    const contentLength = Number(res.headers.get("content-length") || 0);
    if (contentLength > maxBytes) {
      return { ok: false, status: 413, error: "Bestand overschrijdt maximale grootte (25 MB)" };
    }
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength > maxBytes) {
      return { ok: false, status: 413, error: "Bestand overschrijdt maximale grootte (25 MB)" };
    }
    return {
      ok: true,
      status: res.status,
      buffer: Buffer.from(arrayBuf),
      contentType: res.headers.get("content-type") || "application/octet-stream",
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 502,
      error: err?.name === "AbortError" ? "Time-out bij partnerverbinding" : err?.message || "Verbindingsfout",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function pullAllPartnerEvents(): Promise<{
  totalSynced: number;
  partnerResults: PartnerSyncStatusEntry[];
}> {
  const partners = getConfiguredPartners();
  const results: PartnerSyncStatusEntry[] = [];
  let totalSynced = 0;

  for (const partner of partners) {
    const res = await callPartnerApi<{ site?: { id: string; name: string; baseUrl: string }; events?: any[] }>(
      partner,
      "GET",
      "/api/federation/events",
      undefined,
      5000
    );

    if (res.ok && res.data && Array.isArray(res.data.events)) {
      const originId = res.data.site?.id || partner.siteId;
      const originName = res.data.site?.name || partner.siteName;
      const originUrl = res.data.site?.baseUrl || partner.baseUrl;
      const imported = replacePartnerEventsForOrigin(
        originId,
        originUrl,
        res.data.events.map((ev) => ({
          ...ev,
          originSiteId: ev.originSiteId || originId,
          originSiteName: ev.originSiteName || originName,
          originSiteUrl: ev.originSiteUrl || originUrl,
        }))
      );
      totalSynced += imported.length;
      const entry: PartnerSyncStatusEntry = {
        siteId: originId,
        siteName: originName,
        baseUrl: partner.baseUrl,
        lastSyncAt: new Date().toISOString(),
        lastStatus: "ok",
        lastError: null,
        eventCount: imported.length,
      };
      saveSyncStatusEntry(entry);
      results.push(entry);
    } else {
      const entry: PartnerSyncStatusEntry = {
        siteId: partner.siteId,
        siteName: partner.siteName,
        baseUrl: partner.baseUrl,
        lastSyncAt: new Date().toISOString(),
        lastStatus: "error",
        lastError: res.error || "Kon partner niet bereiken",
        eventCount: loadPartnerEventsStore().filter((e) => e.originSiteUrl === partner.baseUrl).length,
      };
      saveSyncStatusEntry(entry);
      results.push(entry);
    }
  }

  return { totalSynced, partnerResults: results };
}

export async function pushEventToAllPartners(
  ev: any,
  action: "upsert" | "delete",
  requestOrigin?: string
): Promise<void> {
  const partners = getConfiguredPartners();
  if (partners.length === 0 || !getFederationSecret()) return;

  const own = getOwnSiteIdentity();
  const payload =
    action === "delete"
      ? {
          action: "delete",
          federationUid: ev.federationUid || `${own.siteId}:${ev.id}`,
          originSiteId: own.siteId,
          remoteEventId: String(ev.id),
        }
      : {
          action: "upsert",
          event: toPartnerEventExportPayload(ev, requestOrigin),
        };

  await Promise.allSettled(
    partners.map((partner) => callPartnerApi(partner, "POST", "/api/federation/events/sync", payload, 4000))
  );
}

export async function lookupTicketOnPartners(ticketCode: string): Promise<{
  ticket: any;
  partner: PartnerSiteConfig;
} | null> {
  const partners = getConfiguredPartners();
  if (partners.length === 0 || !getFederationSecret()) return null;

  const checks = await Promise.all(
    partners.map(async (partner) => {
      const res = await callPartnerApi<{ success: boolean; ticket?: any }>(
        partner,
        "GET",
        `/api/federation/tickets/scan/${encodeURIComponent(ticketCode)}`,
        undefined,
        3500
      );
      if (res.ok && res.data?.ticket) {
        return { ticket: res.data.ticket, partner };
      }
      return null;
    })
  );

  return checks.find((c) => c !== null) || null;
}

export async function forwardScanDecisionToPartners(params: {
  ticketCode: string;
  decision: "accepted" | "rejected" | "reset" | "pending";
  reason?: string;
  scannedBy?: { id: string; name: string; role: string } | null;
  targetOriginSiteId?: string;
}): Promise<{ synced: boolean; ticket?: any }> {
  const partners = getConfiguredPartners();
  if (partners.length === 0 || !getFederationSecret()) return { synced: false };

  const targets = params.targetOriginSiteId
    ? partners.filter((p) => p.siteId === sanitizeSlugToken(params.targetOriginSiteId!))
    : partners;

  const effectiveTargets = targets.length > 0 ? targets : partners;
  const responses = await Promise.all(
    effectiveTargets.map((partner) =>
      callPartnerApi<{ success: boolean; ticket?: any }>(
        partner,
        "POST",
        `/api/federation/tickets/${encodeURIComponent(params.ticketCode)}/scan-decision`,
        {
          decision: params.decision,
          reason: params.reason,
          scannedBy: params.scannedBy,
        },
        4000
      )
    )
  );

  const okRes = responses.find((r) => r.ok);
  return { synced: Boolean(okRes), ticket: okRes?.data?.ticket };
}

export async function syncTicketUpsertToPartners(
  ticketPayload: FederatedRemoteTicketRecord,
  targetOriginSiteId?: string
): Promise<void> {
  const partners = getConfiguredPartners();
  if (partners.length === 0 || !getFederationSecret()) return;

  const targets = targetOriginSiteId
    ? partners.filter((p) => p.siteId === sanitizeSlugToken(targetOriginSiteId))
    : partners;
  const effectiveTargets = targets.length > 0 ? targets : partners;

  await Promise.allSettled(
    effectiveTargets.map((partner) =>
      callPartnerApi(partner, "POST", "/api/federation/tickets/upsert", { ticket: ticketPayload }, 4000)
    )
  );
}

export async function syncTicketCancelToPartners(params: {
  ticketCode: string;
  federationUid?: string;
  reason?: string;
  targetOriginSiteId?: string;
}): Promise<void> {
  const partners = getConfiguredPartners();
  if (partners.length === 0 || !getFederationSecret()) return;

  const targets = params.targetOriginSiteId
    ? partners.filter((p) => p.siteId === sanitizeSlugToken(params.targetOriginSiteId!))
    : partners;
  const effectiveTargets = targets.length > 0 ? targets : partners;

  await Promise.allSettled(
    effectiveTargets.map((partner) =>
      callPartnerApi(
        partner,
        "POST",
        "/api/federation/tickets/cancel",
        {
          ticketCode: params.ticketCode,
          federationUid: params.federationUid,
          reason: params.reason,
        },
        4000
      )
    )
  );
}

export function getFederationStatusSummary(): {
  configured: boolean;
  hasSecret: boolean;
  ownSite: { siteId: string; siteName: string; baseUrl: string };
  partners: PartnerSyncStatusEntry[];
  importedEventsCount: number;
} {
  const ownSite = getOwnSiteIdentity();
  const secret = getFederationSecret();
  const partners = getConfiguredPartners();
  const syncStore = loadSyncStatusStore();
  const imported = loadPartnerEventsStore();

  const partnerStatuses: PartnerSyncStatusEntry[] = partners.map((p) => {
    const saved = syncStore[p.baseUrl];
    const count = imported.filter((e) => e.originSiteUrl === p.baseUrl || e.originSiteId === p.siteId).length;
    return {
      siteId: p.siteId,
      siteName: p.siteName,
      baseUrl: p.baseUrl,
      lastSyncAt: saved?.lastSyncAt || null,
      lastStatus: saved?.lastStatus || "never",
      lastError: saved?.lastError || null,
      eventCount: count,
    };
  });

  return {
    configured: partners.length > 0 && Boolean(secret),
    hasSecret: Boolean(secret),
    ownSite,
    partners: partnerStatuses,
    importedEventsCount: imported.length,
  };
}
