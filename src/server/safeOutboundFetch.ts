/**
 * Shared SSRF-safe & DoS-bounded outbound HTTP fetcher for municipal / government
 * scrapers, document repair services, and dossier ZIP exports.
 *
 * Enforces:
 * - Strict http/https protocol check (no file://, data://, gopher://, etc.)
 * - Explicit blocklist on loopback, link-local, metadata, and RFC1918 private hosts
 * - Strict hostname allowlist of official Dutch municipal/provincial/waterboard portals
 * - Manual redirect validation (every 3xx hop re-validated, max 3 hops)
 * - Hard timeout via AbortSignal.timeout
 * - Hard streaming response size cap (aborts immediately when maxBytes is exceeded)
 */

export const DEFAULT_MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB
export const DEFAULT_MAX_HTML_BYTES = 5 * 1024 * 1024; // 5 MB
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_REDIRECTS = 3;

export const ALLOWED_OFFICIAL_DOMAINS = [
  "bestuurlijkeinformatie.nl",
  "raadsinformatie.nl",
  "notubiz.nl",
  "ibabs.eu",
  "overijssel.nl",
  "overijsselsevechten.nl",
  "drents-overijsselse-delta.nl",
  "wdodelta.nl",
  "steenwijkerland.nl",
  "officielebekendmakingen.nl",
  "overheid.nl",
  "alphenaandenrijn.nl",
] as const;

export function isPrivateOrInternalHost(hostname: string): boolean {
  const host = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) return true;

  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host.startsWith("127.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.startsWith("169.254.") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:") ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
    /^::ffff:127\./.test(host) ||
    /^::ffff:10\./.test(host) ||
    /^::ffff:192\.168\./.test(host) ||
    /^::ffff:169\.254\./.test(host)
  ) {
    return true;
  }

  return false;
}

export function isAllowedOfficialUrl(candidateUrl: string): boolean {
  try {
    const parsed = new URL(candidateUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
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
    if (!isAllowedOfficialUrl(currentUrl)) {
      console.warn(`[SAFE FETCH] Geblokkeerde uitgaande URL (niet op officiële allowlist): ${currentUrl}`);
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: baseHeaders,
      });

      // Validate redirect target before following
      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get("location");
        // Drain/cancel body to avoid socket leak
        try {
          await resp.body?.cancel();
        } catch {
          // ignore
        }
        clearTimeout(timer);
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

      if (!resp.ok) {
        try {
          await resp.body?.cancel();
        } catch {
          // ignore
        }
        clearTimeout(timer);
        return null;
      }

      const contentLengthHeader = resp.headers.get("content-length");
      if (contentLengthHeader) {
        const declaredLen = Number(contentLengthHeader);
        if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
          console.warn(
            `[SAFE FETCH] Bestand overschrijdt maximale grootte (${declaredLen} > ${maxBytes} bytes): ${currentUrl}`
          );
          try {
            await resp.body?.cancel();
          } catch {
            // ignore
          }
          clearTimeout(timer);
          return null;
        }
      }

      const contentType = (resp.headers.get("content-type") || "").toLowerCase();

      if (!resp.body) {
        const buf = Buffer.from(await resp.arrayBuffer());
        clearTimeout(timer);
        if (buf.length > maxBytes) return null;
        return { buffer: buf, contentType, finalUrl: currentUrl, status: resp.status };
      }

      const reader = resp.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            console.warn(
              `[SAFE FETCH] Stream afgebroken wegens overschrijding limiet (${maxBytes} bytes): ${currentUrl}`
            );
            try {
              await reader.cancel();
            } catch {
              // ignore
            }
            controller.abort();
            clearTimeout(timer);
            return null;
          }
          chunks.push(value);
        }
      }

      clearTimeout(timer);
      const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
      return { buffer, contentType, finalUrl: currentUrl, status: resp.status };
    } catch {
      clearTimeout(timer);
      return null;
    }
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
