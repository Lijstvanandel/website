import dns from "node:dns";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import { Readable, Transform } from "node:stream";

/**
 * Shared SSRF-safe & DoS-bounded outbound HTTP fetcher for municipal / government
 * scrapers, document repair services, and dossier ZIP exports.
 *
 * Enforces:
 * - Strict http/https protocol check (no file://, data://, gopher://, etc.)
 * - Explicit blocklist on loopback, link-local, metadata, CGNAT, and RFC1918 private IPs
 *   covering IPv4, IPv6, AND IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1, ::ffff:7f00:1)
 * - DNS pre-resolution check on ALL returned A/AAAA records BEFORE connecting
 * - Pinned custom DNS lookup callback on the TCP socket to prevent DNS rebinding (TOCTOU)
 * - Strict hostname allowlist of official Dutch municipal/provincial/waterboard portals
 * - Manual redirect handling (every 301/302/303/307/308 hop re-validated via both URL & DNS checks, max 3 hops)
 * - Hard timeout and streaming response size cap (aborts immediately when maxBytes is exceeded)
 */

export const DEFAULT_MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB
export const DEFAULT_MAX_HTML_BYTES = 5 * 1024 * 1024; // 5 MB
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_REDIRECTS = 3;

export const ALLOWED_OFFICIAL_DOMAINS = [
  "bestuurlijkeinformatie.nl",
  "raadsinformatie.nl",
  "openraadsinformatie.nl",
  "notubiz.nl",
  "ibabs.eu",
  "overijssel.nl",
  "drentsparlement.nl",
  "drenthe.nl",
  "overijsselsevechten.nl",
  "drents-overijsselse-delta.nl",
  "wdodelta.nl",
  "steenwijkerland.nl",
  "hoogeveen.nl",
  "officielebekendmakingen.nl",
  "overheid.nl",
  "alphenaandenrijn.nl",
  "raadkijker.nl",
  "generativelanguage.googleapis.com",
] as const;

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    num = ((num << 8) | octet) >>> 0;
  }
  return num;
}

function isBlockedIpv4(ip: string): boolean {
  const n = parseIpv4ToUint32(ip);
  if (n === null) return true;
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8 (this network / unspecified)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / shared address space)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && ((n >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

  return false;
}

/**
 * Expands a valid IPv6 address (including compressed `::` and dotted IPv4-mapped tails)
 * into eight 16-bit unsigned integer groups for exact CIDR checks.
 */
function expandIpv6ToGroups(rawIp: string): number[] | null {
  let ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) into two hex groups
  const lastColon = ip.lastIndexOf(":");
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4ToUint32(ip.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = ip.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter((s) => s.length > 0) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter((s) => s.length > 0) : [];

  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;

  const fullStr = [...left, ...Array(Math.max(0, missing)).fill("0"), ...right];
  if (fullStr.length !== 8) return null;

  const groups: number[] = [];
  for (const g of fullStr) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(parseInt(g, 16));
  }
  return groups;
}

function ipv4FromTwoGroups(hi: number, lo: number): string {
  return `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * Returns true if the given IPv4 or IPv6 literal belongs to any loopback, link-local,
 * cloud metadata, RFC1918 private, CGNAT, multicast, reserved, or IPv4-mapped private range.
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const cleaned = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  const withoutZone = cleaned.includes("%") ? cleaned.slice(0, cleaned.indexOf("%")) : cleaned;
  const ipVersion = net.isIP(withoutZone);

  if (ipVersion === 4) {
    return isBlockedIpv4(withoutZone);
  }
  if (ipVersion === 6) {
    const g = expandIpv6ToGroups(withoutZone);
    if (!g) return true;

    const allZero = g.every((x) => x === 0);
    if (allZero) return true; // :: (unspecified)

    const isLoopback = g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
    if (isLoopback) return true; // ::1

    // IPv4-mapped IPv6 (::ffff:0:0/96) & IPv4-compatible (::/96)
    const isV4Mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && (g[5] === 0xffff || g[5] === 0);
    if (isV4Mapped) {
      return isBlockedIpv4(ipv4FromTwoGroups(g[6], g[7]));
    }

    // NAT64 well-known prefix 64:ff9b::/96
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return isBlockedIpv4(ipv4FromTwoGroups(g[6], g[7]));
    }

    // 6to4 prefix 2002::/16 embeds IPv4 in groups 1 & 2
    if (g[0] === 0x2002) {
      return isBlockedIpv4(ipv4FromTwoGroups(g[1], g[2]));
    }

    // Unique Local Addresses fc00::/7 (fc00..fdff)
    if ((g[0] & 0xfe00) === 0xfc00) return true;

    // Link-local fe80::/10 (fe80..febf)
    if ((g[0] & 0xffc0) === 0xfe80) return true;

    // Deprecated site-local fec0::/10
    if ((g[0] & 0xffc0) === 0xfec0) return true;

    // Multicast ff00::/8
    if ((g[0] & 0xff00) === 0xff00) return true;

    return false;
  }

  // Anything that is not a valid IP is treated as unsafe by this IP checker
  return true;
}

export function isPrivateOrInternalHost(hostname: string): boolean {
  const host = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) return true;

  if (
    host === "localhost" ||
    host === "metadata" ||
    host === "metadata.google.internal" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".local")
  ) {
    return true;
  }

  const withoutZone = host.includes("%") ? host.slice(0, host.indexOf("%")) : host;
  if (net.isIP(withoutZone) !== 0) {
    return isBlockedIpAddress(withoutZone);
  }

  return false;
}

export function isAllowedOfficialUrl(candidateUrl: string): boolean {
  try {
    const parsed = new URL(candidateUrl);
    if (parsed.protocol !== "https:") {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (isPrivateOrInternalHost(host)) {
      return false;
    }
    return ALLOWED_OFFICIAL_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export interface VerifiedDnsResolution {
  ok: true;
  address: string;
  family: 4 | 6;
}

/**
 * Resolves DNS for `hostname` and verifies EVERY returned A/AAAA record against
 * `isBlockedIpAddress` BEFORE any TCP socket is opened.
 * Rejects immediately if any resolved IP is private, loopback, link-local, metadata,
 * or IPv4-mapped private IPv6.
 */
export async function resolveAndValidateHostIp(
  hostname: string,
  options?: { allowPrivate?: boolean }
): Promise<VerifiedDnsResolution | { ok: false; reason: string }> {
  const cleanHost = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!cleanHost) {
    return { ok: false, reason: "Lege hostnaam" };
  }

  const allowPrivate = Boolean(options?.allowPrivate);

  if (!allowPrivate && isPrivateOrInternalHost(cleanHost)) {
    return { ok: false, reason: `Interne of privé-host geblokkeerd (${cleanHost})` };
  }

  const literalFamily = net.isIP(cleanHost);
  if (literalFamily === 4 || literalFamily === 6) {
    if (!allowPrivate && isBlockedIpAddress(cleanHost)) {
      return { ok: false, reason: `Privé- of gereserveerd IP-adres geblokkeerd (${cleanHost})` };
    }
    return { ok: true, address: cleanHost, family: literalFamily };
  }

  let records: dns.LookupAddress[];
  try {
    records = await dns.promises.lookup(cleanHost, { all: true, verbatim: true });
  } catch {
    return { ok: false, reason: `DNS-resolutie mislukt voor ${cleanHost}` };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, reason: `Geen IP-adressen gevonden voor ${cleanHost}` };
  }

  // Validate EVERY single resolved IP (prevents round-robin / mixed public+private DNS attacks)
  for (const rec of records) {
    if (!allowPrivate && isBlockedIpAddress(rec.address)) {
      return {
        ok: false,
        reason: `DNS-record voor ${cleanHost} verwijst naar geblokkeerd intern IP (${rec.address})`,
      };
    }
  }

  // Prefer IPv4 when available for predictable connectivity
  const chosen = records.find((r) => r.family === 4) || records[0];
  return {
    ok: true,
    address: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
}

export interface SafeFetchBufferResult {
  buffer: Buffer;
  contentType: string;
  finalUrl: string;
  status: number;
}

interface SingleHopResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  buffer?: Buffer;
  tooLarge?: boolean;
}

function requestWithPinnedIp(params: {
  url: URL;
  pinnedIp: string;
  pinnedFamily: 4 | 6;
  headers: Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
}): Promise<SingleHopResponse | null> {
  return new Promise((resolve) => {
    const isHttps = params.url.protocol === "https:";
    const transport = isHttps ? https : http;
    let settled = false;

    const finish = (val: SingleHopResponse | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    // Pinned custom lookup guarantees the TCP socket connects ONLY to our pre-validated IP
    // (eliminates DNS rebinding between validation and connect while keeping TLS SNI valid)
    const pinnedLookup: http.ClientRequestArgs["lookup"] = (_host, opts, callback) => {
      if (typeof opts === "function") {
        (opts as any)(null, params.pinnedIp, params.pinnedFamily);
        return;
      }
      if (opts && (opts as dns.LookupAllOptions).all) {
        (callback as any)(null, [{ address: params.pinnedIp, family: params.pinnedFamily }]);
        return;
      }
      (callback as any)(null, params.pinnedIp, params.pinnedFamily);
    };

    const reqOptions: https.RequestOptions = {
      protocol: params.url.protocol,
      hostname: params.url.hostname,
      port: params.url.port || (isHttps ? 443 : 80),
      path: `${params.url.pathname}${params.url.search}`,
      method: "GET",
      headers: params.headers,
      lookup: pinnedLookup,
      timeout: params.timeoutMs,
      ...(isHttps ? { servername: params.url.hostname } : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const status = res.statusCode || 0;

      // Redirect response: do not buffer body, let caller re-validate target URL + DNS
      if (status >= 300 && status < 400) {
        res.resume();
        finish({ status, headers: res.headers });
        return;
      }

      if (status < 200 || status >= 300) {
        const errorCap = Math.min(params.maxBytes, 16 * 1024);
        const errChunks: Buffer[] = [];
        let errBytes = 0;
        res.on("data", (chunk: Buffer | string) => {
          const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (errBytes < errorCap) {
            const remaining = errorCap - errBytes;
            errChunks.push(bufChunk.byteLength > remaining ? bufChunk.subarray(0, remaining) : bufChunk);
            errBytes += Math.min(bufChunk.byteLength, remaining);
          }
          if (errBytes >= errorCap) {
            res.destroy();
            finish({ status, headers: res.headers, buffer: Buffer.concat(errChunks) });
          }
        });
        res.on("end", () => {
          finish({ status, headers: res.headers, buffer: Buffer.concat(errChunks) });
        });
        res.on("error", () => {
          finish({ status, headers: res.headers, buffer: errChunks.length > 0 ? Buffer.concat(errChunks) : undefined });
        });
        return;
      }

      const contentLengthHeader = res.headers["content-length"];
      if (contentLengthHeader) {
        const declared = Number(Array.isArray(contentLengthHeader) ? contentLengthHeader[0] : contentLengthHeader);
        if (Number.isFinite(declared) && declared > params.maxBytes) {
          req.destroy();
          finish({ status, headers: res.headers, tooLarge: true });
          return;
        }
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on("data", (chunk: Buffer | string) => {
        const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += bufChunk.byteLength;
        if (totalBytes > params.maxBytes) {
          req.destroy();
          finish({ status, headers: res.headers, tooLarge: true });
          return;
        }
        chunks.push(bufChunk);
      });

      res.on("end", () => {
        finish({
          status,
          headers: res.headers,
          buffer: Buffer.concat(chunks),
        });
      });

      res.on("error", () => finish(null));
    });

    req.on("timeout", () => {
      req.destroy();
      finish(null);
    });

    req.on("error", () => finish(null));
    req.end();
  });
}

export async function safeFetchBuffer(
  rawUrl: string,
  options?: SafeFetchOptions
): Promise<SafeFetchBufferResult | null> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_PDF_BYTES;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxRedirects = Math.min(options?.maxRedirects ?? DEFAULT_MAX_REDIRECTS, 5);

  let currentUrl = String(rawUrl || "").trim();
  const baseHeaders: Record<string, string> = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) OnafhankelijkSteenwijkerland/1.0",
    Accept: "application/pdf,application/octet-stream,text/html,*/*",
    ...(options?.headers || {}),
  };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    // 1. Validate URL scheme, credentials, host syntax, and official domain allowlist
    if (!isAllowedOfficialUrl(currentUrl)) {
      console.warn(`[SAFE FETCH] Geblokkeerde uitgaande URL (niet op officiële allowlist): ${currentUrl}`);
      return null;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(currentUrl);
    } catch {
      return null;
    }

    // 2. Resolve DNS and validate EVERY returned IP (blocks IPv4/IPv6/IPv4-mapped private IPs & DNS rebinding)
    const dnsCheck = await resolveAndValidateHostIp(parsedUrl.hostname, { allowPrivate: false });
    if (!dnsCheck.ok) {
      console.warn(`[SAFE FETCH] DNS/IP controle geblokkeerd voor ${currentUrl}: ${dnsCheck.reason}`);
      return null;
    }

    // 3. Connect strictly using the pinned, validated IP address
    const hopResp = await requestWithPinnedIp({
      url: parsedUrl,
      pinnedIp: dnsCheck.address,
      pinnedFamily: dnsCheck.family,
      headers: baseHeaders,
      timeoutMs,
      maxBytes,
    });

    if (!hopResp) return null;

    // 4. Handle 301/302/303/307/308 redirects manually so next hop goes through FULL URL + DNS validation again
    if (hopResp.status >= 300 && hopResp.status < 400) {
      const locHeader = hopResp.headers.location;
      const location = Array.isArray(locHeader) ? locHeader[0] : locHeader;
      if (!location || hop === maxRedirects) {
        return null;
      }
      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch {
        return null;
      }
      continue;
    }

    if (hopResp.tooLarge) {
      console.warn(`[SAFE FETCH] Bestand overschrijdt maximale grootte (${maxBytes} bytes): ${currentUrl}`);
      return null;
    }

    if (hopResp.status < 200 || hopResp.status >= 300 || !hopResp.buffer) {
      return null;
    }

    const rawCt = hopResp.headers["content-type"];
    const contentType = String(Array.isArray(rawCt) ? rawCt[0] : rawCt || "").toLowerCase();
    return {
      buffer: hopResp.buffer,
      contentType,
      finalUrl: currentUrl,
      status: hopResp.status,
    };
  }

  return null;
}

export async function safeFetchText(
  rawUrl: string,
  options?: SafeFetchOptions
): Promise<{ text: string; contentType: string; finalUrl: string; status: number } | null> {
  const res = await safeFetchBuffer(rawUrl, {
    ...options,
    maxBytes: options?.maxBytes ?? DEFAULT_MAX_HTML_BYTES,
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      ...(options?.headers || {}),
    },
  });
  if (!res) return null;
  return {
    text: res.buffer.toString("utf-8"),
    contentType: res.contentType,
    finalUrl: res.finalUrl,
    status: res.status,
  };
}

export interface SafeOutboundFetchOptions extends SafeFetchOptions {
  /** Optional list of allowed hostnames or suffix domains (e.g. ["nominatim.openstreetmap.org", "notubiz.nl"]). Defaults to ALLOWED_OFFICIAL_DOMAINS when omitted. */
  allowedHosts?: readonly string[];
  /** Allow http:// in addition to https:// (default: false — HTTPS only). */
  allowHttp?: boolean;
}

export interface SafeOutboundResponse {
  ok: boolean;
  status: number;
  statusText: string;
  finalUrl: string;
  headers: Headers;
  buffer: Buffer;
  arrayBuffer: () => Promise<ArrayBuffer>;
  text: () => Promise<string>;
  json: <T = any>() => Promise<T>;
}

function isHostInAllowlist(hostname: string, allowlist: readonly string[]): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return allowlist.some((entry) => {
    const clean = String(entry || "").trim().toLowerCase();
    if (!clean) return false;
    return host === clean || host.endsWith(`.${clean}`);
  });
}

/**
 * General-purpose SSRF-hardened outbound GET helper with:
 * - Strict protocol & host allowlist check
 * - DNS pre-resolution check blocking ALL private/loopback/link-local/metadata/IPv4-mapped IPs
 * - Pinned TCP socket IP connection (prevents DNS rebinding TOCTOU)
 * - Manual redirect re-validation on every hop
 * - Streaming maxBytes cap and request timeout
 */
export async function safeOutboundFetch(
  rawUrl: string,
  options?: SafeOutboundFetchOptions
): Promise<SafeOutboundResponse> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_PDF_BYTES;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxRedirects = Math.max(0, Math.min(options?.maxRedirects ?? DEFAULT_MAX_REDIRECTS, 5));
  const allowlist = options?.allowedHosts && options.allowedHosts.length > 0 ? options.allowedHosts : ALLOWED_OFFICIAL_DOMAINS;
  const allowHttp = Boolean(options?.allowHttp);

  let currentUrl = String(rawUrl || "").trim();
  const baseHeaders: Record<string, string> = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) OnafhankelijkSteenwijkerland/1.0",
    ...(options?.headers || {}),
  };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(currentUrl);
    } catch {
      throw new Error("Ongeldige uitgaande URL.");
    }

    if (parsedUrl.protocol !== "https:" && !(allowHttp && parsedUrl.protocol === "http:")) {
      throw new Error(`Protocol niet toegestaan voor uitgaand verzoek: ${parsedUrl.protocol}`);
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new Error("URL-inloggegevens zijn niet toegestaan.");
    }

    const host = parsedUrl.hostname.toLowerCase();
    if (isPrivateOrInternalHost(host) || !isHostInAllowlist(host, allowlist)) {
      throw new Error(`Uitgaand domein geblokkeerd door SSRF-beleid: ${host}`);
    }

    const dnsCheck = await resolveAndValidateHostIp(host, { allowPrivate: false });
    if (!dnsCheck.ok) {
      throw new Error(`DNS/IP-validatie geblokkeerd voor ${host}: ${dnsCheck.reason}`);
    }

    const hopResp = await requestWithPinnedIp({
      url: parsedUrl,
      pinnedIp: dnsCheck.address,
      pinnedFamily: dnsCheck.family,
      headers: baseHeaders,
      timeoutMs,
      maxBytes,
    });

    if (!hopResp) {
      throw new Error(`Uitgaand verzoek naar ${host} is mislukt of verlopen.`);
    }

    if (hopResp.status >= 300 && hopResp.status < 400) {
      const locHeader = hopResp.headers.location;
      const location = Array.isArray(locHeader) ? locHeader[0] : locHeader;
      if (!location || hop === maxRedirects) {
        throw new Error("Te veel of ongeldige doorverwijzingen bij uitgaand verzoek.");
      }
      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new Error("Ongeldige redirect-URL bij uitgaand verzoek.");
      }
      continue;
    }

    if (hopResp.tooLarge) {
      throw new Error(`Uitgaand antwoord overschrijdt de maximale grootte van ${maxBytes} bytes.`);
    }

    const headers = new Headers();
    for (const [k, v] of Object.entries(hopResp.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }

    const buf = hopResp.buffer || Buffer.alloc(0);
    return {
      ok: hopResp.status >= 200 && hopResp.status < 300,
      status: hopResp.status,
      statusText: http.STATUS_CODES[hopResp.status] || "",
      finalUrl: currentUrl,
      headers,
      buffer: buf,
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
      text: async () => buf.toString("utf-8"),
      json: async <T = any>() => JSON.parse(buf.toString("utf-8")) as T,
    };
  }

  throw new Error("Uitgaand verzoek kon niet worden voltooid.");
}

export const DEFAULT_MAX_STREAM_BYTES = 250 * 1024 * 1024; // 250 MB compressed dump cap
export const DEFAULT_STREAM_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes for large bulk gzip dumps

export interface SafeOutboundStreamOptions extends SafeOutboundFetchOptions {
  /** Optional AbortSignal to cancel an active streaming download cleanly. */
  signal?: AbortSignal;
}

export interface SafeOutboundStreamResult {
  ok: boolean;
  status: number;
  statusText: string;
  finalUrl: string;
  headers: Headers;
  stream: Readable;
  abort: () => void;
}

interface SingleHopStreamResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  res?: http.IncomingMessage;
  req?: http.ClientRequest;
  tooLarge?: boolean;
}

function requestStreamWithPinnedIp(params: {
  url: URL;
  pinnedIp: string;
  pinnedFamily: 4 | 6;
  headers: Record<string, string>;
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal;
}): Promise<SingleHopStreamResponse> {
  return new Promise((resolve, reject) => {
    if (params.signal?.aborted) {
      reject(new Error("Uitgaand streamverzoek geannuleerd."));
      return;
    }

    const isHttps = params.url.protocol === "https:";
    const transport = isHttps ? https : http;
    let settled = false;

    const finishResolve = (val: SingleHopStreamResponse) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const pinnedLookup: http.ClientRequestArgs["lookup"] = (_host, opts, callback) => {
      if (typeof opts === "function") {
        (opts as any)(null, params.pinnedIp, params.pinnedFamily);
        return;
      }
      if (opts && (opts as dns.LookupAllOptions).all) {
        (callback as any)(null, [{ address: params.pinnedIp, family: params.pinnedFamily }]);
        return;
      }
      (callback as any)(null, params.pinnedIp, params.pinnedFamily);
    };

    const reqOptions: https.RequestOptions = {
      protocol: params.url.protocol,
      hostname: params.url.hostname,
      port: params.url.port || (isHttps ? 443 : 80),
      path: `${params.url.pathname}${params.url.search}`,
      method: "GET",
      headers: params.headers,
      lookup: pinnedLookup,
      timeout: params.timeoutMs,
      ...(isHttps ? { servername: params.url.hostname } : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const status = res.statusCode || 0;

      // Redirect response: drain and let caller re-validate target URL + DNS
      if (status >= 300 && status < 400) {
        res.resume();
        finishResolve({ status, headers: res.headers });
        return;
      }

      const contentLengthHeader = res.headers["content-length"];
      if (contentLengthHeader) {
        const declared = Number(
          Array.isArray(contentLengthHeader) ? contentLengthHeader[0] : contentLengthHeader
        );
        if (Number.isFinite(declared) && declared > params.maxBytes) {
          req.destroy();
          finishResolve({ status, headers: res.headers, tooLarge: true });
          return;
        }
      }

      finishResolve({ status, headers: res.headers, res, req });
    });

    const onAbort = () => {
      req.destroy(new Error("Uitgaand streamverzoek geannuleerd."));
      finishReject(new Error("Uitgaand streamverzoek geannuleerd."));
    };

    if (params.signal) {
      params.signal.addEventListener("abort", onAbort, { once: true });
      req.on("close", () => {
        params.signal?.removeEventListener("abort", onAbort);
      });
    }

    req.on("timeout", () => {
      req.destroy(new Error(`Timeout (${params.timeoutMs}ms) bij streamen van ${params.url.hostname}.`));
      finishReject(new Error(`Timeout (${params.timeoutMs}ms) bij streamen van ${params.url.hostname}.`));
    });

    req.on("error", (err) => {
      finishReject(err instanceof Error ? err : new Error(String(err)));
    });

    req.end();
  });
}

/**
 * SSRF-hardened streaming outbound GET helper for large gzip dumps (e.g. RaadKijker .csv.gz).
 * Enforces identical HTTPS, host allowlist, DNS pre-validation, pinned IP lookup,
 * manual redirect re-validation, generous timeout, AbortSignal cancellation, and
 * in-flight compressed byte-cap without buffering the entire payload into RAM.
 */
export async function safeOutboundStream(
  rawUrl: string,
  options?: SafeOutboundStreamOptions
): Promise<SafeOutboundStreamResult> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_STREAM_BYTES;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS;
  const maxRedirects = Math.max(0, Math.min(options?.maxRedirects ?? DEFAULT_MAX_REDIRECTS, 5));
  const allowlist =
    options?.allowedHosts && options.allowedHosts.length > 0
      ? options.allowedHosts
      : ALLOWED_OFFICIAL_DOMAINS;
  const allowHttp = Boolean(options?.allowHttp);

  let currentUrl = String(rawUrl || "").trim();
  const baseHeaders: Record<string, string> = {
    "User-Agent": "Mozilla/5.0 (compatible; MotieRadar/1.0; +https://raadkijker.nl)",
    Accept: "application/gzip,application/octet-stream,text/csv,*/*",
    ...(options?.headers || {}),
  };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(currentUrl);
    } catch {
      throw new Error("Ongeldige uitgaande stream-URL.");
    }

    if (parsedUrl.protocol !== "https:" && !(allowHttp && parsedUrl.protocol === "http:")) {
      throw new Error(`Protocol niet toegestaan voor uitgaand streamverzoek: ${parsedUrl.protocol}`);
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new Error("URL-inloggegevens zijn niet toegestaan.");
    }

    const host = parsedUrl.hostname.toLowerCase();
    if (isPrivateOrInternalHost(host) || !isHostInAllowlist(host, allowlist)) {
      throw new Error(`Uitgaand domein geblokkeerd door SSRF-beleid: ${host}`);
    }

    const dnsCheck = await resolveAndValidateHostIp(host, { allowPrivate: false });
    if (!dnsCheck.ok) {
      throw new Error(`DNS/IP-validatie geblokkeerd voor ${host}: ${dnsCheck.reason}`);
    }

    const hopResp = await requestStreamWithPinnedIp({
      url: parsedUrl,
      pinnedIp: dnsCheck.address,
      pinnedFamily: dnsCheck.family,
      headers: baseHeaders,
      timeoutMs,
      maxBytes,
      signal: options?.signal,
    });

    if (hopResp.status >= 300 && hopResp.status < 400) {
      const locHeader = hopResp.headers.location;
      const location = Array.isArray(locHeader) ? locHeader[0] : locHeader;
      if (!location || hop === maxRedirects) {
        throw new Error("Te veel of ongeldige doorverwijzingen bij uitgaand streamverzoek.");
      }
      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new Error("Ongeldige redirect-URL bij uitgaand streamverzoek.");
      }
      continue;
    }

    if (hopResp.tooLarge) {
      throw new Error(`Uitgaande stream overschrijdt de maximale grootte van ${maxBytes} bytes.`);
    }

    const headers = new Headers();
    for (const [k, v] of Object.entries(hopResp.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }

    const rawStream = hopResp.res;
    const rawReq = hopResp.req;

    if (!rawStream) {
      throw new Error(`Geen respons-stream ontvangen van ${host}.`);
    }

    // Wrap the raw IncomingMessage in a streaming byte-cap guard
    let receivedBytes = 0;
    const byteGuard = new Transform({
      transform(chunk, _encoding, callback) {
        receivedBytes += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(String(chunk));
        if (receivedBytes > maxBytes) {
          const err = new Error(`Uitgaande stream overschrijdt de maximale grootte van ${maxBytes} bytes.`);
          rawReq?.destroy(err);
          callback(err);
          return;
        }
        callback(null, chunk);
      },
    });

    rawStream.on("error", (err) => byteGuard.destroy(err));
    rawStream.pipe(byteGuard);

    const abort = () => {
      rawReq?.destroy();
      rawStream.destroy();
      byteGuard.destroy();
    };

    return {
      ok: hopResp.status >= 200 && hopResp.status < 300,
      status: hopResp.status,
      statusText: http.STATUS_CODES[hopResp.status] || "",
      finalUrl: currentUrl,
      headers,
      stream: byteGuard,
      abort,
    };
  }

  throw new Error("Uitgaand streamverzoek kon niet worden voltooid.");
}

export interface SafeOutboundPostJsonOptions {
  body: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  /** Optional strict hostname/domain allowlist (e.g. ["generativelanguage.googleapis.com"]). */
  allowedHosts?: readonly string[];
  /** Permit http://localhost or http://127.0.0.1 / [::1] ONLY for server-side env-configured local endpoints (e.g. Ollama). Never enable for user-supplied URLs. */
  allowLoopbackHttp?: boolean;
}

function isStrictLoopbackHost(hostname: string): boolean {
  const host = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/**
 * SSRF-hardened outbound JSON POST helper for server-configured endpoints (e.g. FREE_LLM_BASE_URL).
 * Always blocks cloud metadata (169.254.169.254), RFC1918 private ranges, CGNAT, and redirects.
 * Pins TCP socket connection to pre-validated DNS IP to prevent DNS rebinding.
 */
export async function safeOutboundPostJson(
  rawUrl: string,
  options: SafeOutboundPostJsonOptions
): Promise<SafeOutboundResponse> {
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const allowLoopbackHttp = Boolean(options.allowLoopbackHttp);

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Ongeldige uitgaande POST-URL.");
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new Error("URL-inloggegevens zijn niet toegestaan.");
  }

  const host = parsedUrl.hostname.toLowerCase();
  const isLoopback = isStrictLoopbackHost(host);

  if (parsedUrl.protocol !== "https:") {
    if (!(allowLoopbackHttp && isLoopback && parsedUrl.protocol === "http:")) {
      throw new Error(`Alleen HTTPS is toegestaan voor externe eindpunten (ontvangen: ${parsedUrl.protocol}).`);
    }
  }

  let pinnedIp: string;
  let pinnedFamily: 4 | 6;

  if (options.allowedHosts && options.allowedHosts.length > 0 && !isHostInAllowlist(host, options.allowedHosts)) {
    throw new Error(`Uitgaand domein geblokkeerd door allowlist: ${host}`);
  }

  if (isLoopback && allowLoopbackHttp) {
    if (host === "::1" || host === "[::1]") {
      pinnedIp = "::1";
      pinnedFamily = 6;
    } else {
      pinnedIp = "127.0.0.1";
      pinnedFamily = 4;
    }
  } else {
    if (isPrivateOrInternalHost(host)) {
      throw new Error(`Uitgaande host geblokkeerd door SSRF-beleid: ${host}`);
    }
    const dnsCheck = await resolveAndValidateHostIp(host, { allowPrivate: false });
    if (!dnsCheck.ok) {
      throw new Error(`DNS/IP-validatie geblokkeerd voor ${host}: ${dnsCheck.reason}`);
    }
    pinnedIp = dnsCheck.address;
    pinnedFamily = dnsCheck.family;
  }

  const payloadStr = JSON.stringify(options.body ?? {});
  const payloadBytes = Buffer.byteLength(payloadStr, "utf8");

  return new Promise<SafeOutboundResponse>((resolve, reject) => {
    const isHttps = parsedUrl.protocol === "https:";
    const transport = isHttps ? https : http;
    let settled = false;

    const finishResolve = (val: SafeOutboundResponse) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const pinnedLookup: http.ClientRequestArgs["lookup"] = (_host, opts, callback) => {
      if (typeof opts === "function") {
        (opts as any)(null, pinnedIp, pinnedFamily);
        return;
      }
      if (opts && (opts as dns.LookupAllOptions).all) {
        (callback as any)(null, [{ address: pinnedIp, family: pinnedFamily }]);
        return;
      }
      (callback as any)(null, pinnedIp, pinnedFamily);
    };

    const reqHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "Content-Length": String(payloadBytes),
      "User-Agent": "MotieRadar/1.0",
      ...(options.headers || {}),
    };

    const req = transport.request(
      {
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: "POST",
        headers: reqHeaders,
        lookup: pinnedLookup,
        timeout: timeoutMs,
        ...(isHttps ? { servername: parsedUrl.hostname } : {}),
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          res.resume();
          finishReject(new Error("Redirects zijn niet toegestaan voor JSON POST-verzoeken."));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;

        res.on("data", (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.byteLength;
          if (total > maxBytes) {
            req.destroy();
            finishReject(new Error(`Uitgaand JSON-antwoord overschrijdt limiet van ${maxBytes} bytes.`));
            return;
          }
          chunks.push(buf);
        });

        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") headers.set(k, v);
            else if (Array.isArray(v)) headers.set(k, v.join(", "));
          }
          finishResolve({
            ok: status >= 200 && status < 300,
            status,
            statusText: http.STATUS_CODES[status] || "",
            finalUrl: parsedUrl.toString(),
            headers,
            buffer: buf,
            arrayBuffer: async () =>
              buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
            text: async () => buf.toString("utf-8"),
            json: async <T = any>() => JSON.parse(buf.toString("utf-8")) as T,
          });
        });

        res.on("error", (err) => finishReject(err instanceof Error ? err : new Error(String(err))));
      }
    );

    req.on("timeout", () => {
      req.destroy();
      finishReject(new Error(`Timeout (${timeoutMs}ms) bij verzoek naar ${parsedUrl.hostname}.`));
    });
    req.on("error", (err) => finishReject(err instanceof Error ? err : new Error(String(err))));
    req.write(payloadStr);
    req.end();
  });
}



