import crypto from "crypto";
import net from "net";
import type { Request } from "express";

export type CaptchaProvider = "turnstile" | "recaptcha" | "builtin" | "off";

interface UsedNonceEntry {
  exp: number;
}

interface DuplicateEntry {
  count: number;
  resetAt: number;
}

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString("hex");
let configuredSecret: string | null = null;

const MAX_USED_NONCES = 25000;
const usedNonces = new Map<string, UsedNonceEntry>();

const MAX_DUPLICATE_TRACKER = 10000;
const duplicateTracker = new Map<string, DuplicateEntry>();

const POW_DIFFICULTY = 3; // 3 leading hex zeros (~4,096 hashes avg, ~10ms in browser)
const CHALLENGE_TTL_MS = 15 * 60 * 1000; // 15 minuten geldig
const SITEVERIFY_TIMEOUT_MS = 5000;

export function initAntiSpamSecret(secret?: string): void {
  if (secret && typeof secret === "string" && secret.trim().length >= 16) {
    configuredSecret = secret.trim();
  }
}

function getChallengeSigningSecret(): string {
  return (
    process.env.CAPTCHA_CHALLENGE_SECRET?.trim() ||
    configuredSecret ||
    process.env.JWT_SECRET?.trim() ||
    EPHEMERAL_SECRET
  );
}

// Official Cloudflare Edge IPv4 & IPv6 CIDR ranges (https://www.cloudflare.com/ips/)
const CLOUDFLARE_IPV4_CIDRS: Array<[string, number]> = [
  ["173.245.48.0", 20],
  ["103.21.244.0", 22],
  ["103.22.200.0", 22],
  ["103.31.4.0", 22],
  ["141.101.64.0", 18],
  ["108.162.192.0", 18],
  ["190.93.240.0", 20],
  ["188.114.96.0", 20],
  ["197.234.240.0", 22],
  ["198.41.128.0", 17],
  ["162.158.0.0", 15],
  ["104.16.0.0", 13],
  ["104.24.0.0", 14],
  ["172.64.0.0", 13],
  ["131.0.72.0", 22],
];

const CLOUDFLARE_IPV6_CIDRS: Array<[string, number]> = [
  ["2400:cb00::", 32],
  ["2606:4700::", 32],
  ["2803:f800::", 32],
  ["2405:b500::", 32],
  ["2405:8100::", 32],
  ["2a06:98c0::", 29],
  ["2c0f:f248::", 32],
];

const cloudflareIpBlockList = new net.BlockList();
for (const [addr, prefix] of CLOUDFLARE_IPV4_CIDRS) {
  cloudflareIpBlockList.addSubnet(addr, prefix, "ipv4");
}
for (const [addr, prefix] of CLOUDFLARE_IPV6_CIDRS) {
  cloudflareIpBlockList.addSubnet(addr, prefix, "ipv6");
}

function normalizeIp(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^::ffff:/i, "");
  return net.isIP(cleaned) ? cleaned : "";
}

function isLoopbackIp(ip: string): boolean {
  return ip === "127.0.0.1" || ip === "::1";
}

export function isCloudflareProxyIp(ip: string): boolean {
  const normalized = normalizeIp(ip);
  if (!normalized) return false;
  const family = net.isIP(normalized);
  if (family === 4) return cloudflareIpBlockList.check(normalized, "ipv4");
  if (family === 6) return cloudflareIpBlockList.check(normalized, "ipv6");
  return false;
}

export function getClientIp(req: Request): string {
  const socketIp = normalizeIp(req.socket?.remoteAddress);
  const realIpHeader = normalizeIp(req.headers["x-real-ip"]);
  const cfRay = typeof req.headers["cf-ray"] === "string" && req.headers["cf-ray"].trim().length > 0;
  const cfIp = normalizeIp(req.headers["cf-connecting-ip"]);

  // Trust CF-Connecting-IP ONLY when the upstream network hop is cryptographically/network-verified
  // to be an official Cloudflare Edge IP (either directly or via local Nginx X-Real-IP).
  // Prevents spoofed CF-Ray + CF-Connecting-IP headers from bypassing rate limits or PoW bindings.
  const arrivedViaVerifiedCloudflareEdge =
    isCloudflareProxyIp(socketIp) ||
    (isLoopbackIp(socketIp) && isCloudflareProxyIp(realIpHeader));

  if (cfRay && cfIp && arrivedViaVerifiedCloudflareEdge) {
    return cfIp;
  }

  // If connected via local Nginx reverse proxy (including when Nginx already resolved
  // Cloudflare via set_real_ip_from + real_ip_header CF-Connecting-IP), prefer X-Real-IP.
  if (isLoopbackIp(socketIp) && realIpHeader) {
    return realIpHeader;
  }

  const expressIp = normalizeIp(req.ip);
  if (isLoopbackIp(socketIp) && expressIp && !isLoopbackIp(expressIp)) {
    return expressIp;
  }

  return socketIp || expressIp || "127.0.0.1";
}

function hashIp(ip: string): string {
  return crypto
    .createHmac("sha256", getChallengeSigningSecret())
    .update(`ip:${ip}`)
    .digest("hex")
    .slice(0, 16);
}

function pruneUsedNonces(now: number): void {
  if (usedNonces.size === 0) return;
  for (const [nonce, entry] of usedNonces.entries()) {
    if (entry.exp <= now) {
      usedNonces.delete(nonce);
    }
  }
  if (usedNonces.size > MAX_USED_NONCES) {
    const excess = usedNonces.size - MAX_USED_NONCES;
    let removed = 0;
    for (const key of usedNonces.keys()) {
      usedNonces.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

function pruneDuplicateTracker(now: number): void {
  if (duplicateTracker.size === 0) return;
  for (const [key, entry] of duplicateTracker.entries()) {
    if (entry.resetAt <= now) {
      duplicateTracker.delete(key);
    }
  }
  if (duplicateTracker.size > MAX_DUPLICATE_TRACKER) {
    const excess = duplicateTracker.size - MAX_DUPLICATE_TRACKER;
    let removed = 0;
    for (const key of duplicateTracker.keys()) {
      duplicateTracker.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

export function resolveCaptchaProvider(): {
  provider: CaptchaProvider;
  siteKey: string | null;
  secretKey: string | null;
  minScore: number;
} {
  const explicit = (process.env.CAPTCHA_PROVIDER || "auto").trim().toLowerCase();
  const turnstileSite = (process.env.TURNSTILE_SITE_KEY || "").trim();
  const turnstileSecret = (process.env.TURNSTILE_SECRET_KEY || "").trim();
  const recaptchaSite = (process.env.RECAPTCHA_SITE_KEY || "").trim();
  const recaptchaSecret = (process.env.RECAPTCHA_SECRET_KEY || "").trim();
  const parsedMinScore = Number(process.env.RECAPTCHA_MIN_SCORE || "0.5");
  const minScore = Number.isFinite(parsedMinScore)
    ? Math.min(1, Math.max(0, parsedMinScore))
    : 0.5;

  if (explicit === "off" || explicit === "disabled" || explicit === "0") {
    return { provider: "off", siteKey: null, secretKey: null, minScore };
  }

  if (explicit === "turnstile" && turnstileSite && turnstileSecret) {
    return {
      provider: "turnstile",
      siteKey: turnstileSite,
      secretKey: turnstileSecret,
      minScore,
    };
  }

  if (explicit === "recaptcha" && recaptchaSite && recaptchaSecret) {
    return {
      provider: "recaptcha",
      siteKey: recaptchaSite,
      secretKey: recaptchaSecret,
      minScore,
    };
  }

  if (explicit === "builtin") {
    return { provider: "builtin", siteKey: null, secretKey: null, minScore };
  }

  // Auto-detection: Turnstile -> reCAPTCHA -> Built-in PoW Challenge
  if (turnstileSite && turnstileSecret) {
    return {
      provider: "turnstile",
      siteKey: turnstileSite,
      secretKey: turnstileSecret,
      minScore,
    };
  }

  if (recaptchaSite && recaptchaSecret) {
    return {
      provider: "recaptcha",
      siteKey: recaptchaSite,
      secretKey: recaptchaSecret,
      minScore,
    };
  }

  return { provider: "builtin", siteKey: null, secretKey: null, minScore };
}

export function issueBuiltinChallenge(clientIp: string): string {
  const now = Date.now();
  const payload = {
    nonce: crypto.randomBytes(16).toString("hex"),
    iat: now,
    exp: now + CHALLENGE_TTL_MS,
    diff: POW_DIFFICULTY,
    ipHash: hashIp(clientIp),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigHex = crypto
    .createHmac("sha256", getChallengeSigningSecret())
    .update(payloadB64)
    .digest("hex");
  return `${payloadB64}.${sigHex}`;
}

export function getPublicCaptchaConfig(req: Request) {
  const resolved = resolveCaptchaProvider();
  const clientIp = getClientIp(req);
  // Note: NEVER expose secretKey in any public response!
  return {
    provider: resolved.provider,
    siteKey: resolved.siteKey,
    powDifficulty: resolved.provider === "builtin" ? POW_DIFFICULTY : 0,
    challengeToken:
      resolved.provider === "builtin" ? issueBuiltinChallenge(clientIp) : null,
  };
}

function verifyBuiltinPowToken(
  token: string,
  clientIp: string
): { ok: true } | { ok: false; error: string; code: string } {
  if (!token || token.length > 1024 || !token.startsWith("bw:1:")) {
    return {
      ok: false,
      code: "CAPTCHA_REQUIRED",
      error: "Bevestig eerst de beveiligingscontrole ('Ik ben geen robot').",
    };
  }

  const rest = token.slice(5);
  const lastColon = rest.lastIndexOf(":");
  if (lastColon <= 0) {
    return {
      ok: false,
      code: "CAPTCHA_INVALID",
      error: "Ongeldig beveiligingstoken. Ververs de controle en probeer het opnieuw.",
    };
  }

  const challenge = rest.slice(0, lastColon);
  const proofStr = rest.slice(lastColon + 1);
  if (!/^\d{1,10}$/.test(proofStr)) {
    return {
      ok: false,
      code: "CAPTCHA_INVALID",
      error: "Ongeldig beveiligingsbewijs. Probeer het opnieuw.",
    };
  }

  const dotIdx = challenge.indexOf(".");
  if (dotIdx <= 0) {
    return {
      ok: false,
      code: "CAPTCHA_INVALID",
      error: "Ongeldige uitdaging. Probeer het opnieuw.",
    };
  }

  const payloadB64 = challenge.slice(0, dotIdx);
  const sigHex = challenge.slice(dotIdx + 1);

  if (!/^[a-f0-9]{64}$/i.test(sigHex)) {
    return {
      ok: false,
      code: "CAPTCHA_INVALID",
      error: "Ongeldige handtekening in beveiligingstoken.",
    };
  }

  const expectedSigHex = crypto
    .createHmac("sha256", getChallengeSigningSecret())
    .update(payloadB64)
    .digest("hex");

  const sigBuf = Buffer.from(sigHex, "hex");
  const expectedBuf = Buffer.from(expectedSigHex, "hex");
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return {
      ok: false,
      code: "CAPTCHA_SIGNATURE_INVALID",
      error: "Beveiligingscontrole ongeldig. Probeer het opnieuw.",
    };
  }

  let parsed: any = null;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return {
      ok: false,
      code: "CAPTCHA_INVALID",
      error: "Kon beveiligingscontrole niet lezen. Ververs en probeer opnieuw.",
    };
  }

  const now = Date.now();
  if (
    !parsed ||
    typeof parsed.nonce !== "string" ||
    typeof parsed.exp !== "number" ||
    typeof parsed.diff !== "number" ||
    typeof parsed.ipHash !== "string"
  ) {
    return {
      ok: false,
      code: "CAPTCHA_INVALID",
      error: "Onvolledig beveiligingstoken. Probeer het opnieuw.",
    };
  }

  if (parsed.exp <= now) {
    return {
      ok: false,
      code: "CAPTCHA_EXPIRED",
      error: "De beveiligingscontrole is verlopen. Vink het vakje opnieuw aan.",
    };
  }

  if (parsed.ipHash !== hashIp(clientIp)) {
    return {
      ok: false,
      code: "CAPTCHA_IP_MISMATCH",
      error: "Uw sessie of IP-adres is gewijzigd. Ververs de beveiligingscontrole.",
    };
  }

  const diff = Math.max(2, Math.min(6, Math.floor(parsed.diff)));
  pruneUsedNonces(now);

  if (usedNonces.has(parsed.nonce)) {
    return {
      ok: false,
      code: "CAPTCHA_REPLAYED",
      error: "Deze beveiligingscontrole is al gebruikt. Vink het vakje opnieuw aan.",
    };
  }

  const digest = crypto
    .createHash("sha256")
    .update(`${challenge}:${proofStr}`)
    .digest("hex");

  if (!digest.startsWith("0".repeat(diff))) {
    return {
      ok: false,
      code: "CAPTCHA_POW_INVALID",
      error: "Beveiligingsverificatie mislukt. Probeer het opnieuw.",
    };
  }

  // Mark nonce as consumed immediately (single-use anti-replay protection)
  usedNonces.set(parsed.nonce, { exp: parsed.exp });
  return { ok: true };
}

function normalizeHostname(raw: string): string {
  const trimmed = String(raw || "").trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.includes("://")) {
    try {
      return new URL(trimmed).hostname.toLowerCase();
    } catch {
      return "";
    }
  }
  return trimmed.replace(/^\[|\]$/g, "").split(":")[0].replace(/\.+$/, "");
}

export function isAllowedCaptchaHostname(returnedHostname: unknown, requestHost?: string): boolean {
  if (typeof returnedHostname !== "string") return false;
  const host = normalizeHostname(returnedHostname);
  if (!host || host.includes("*") || host.includes("/") || host.includes("\\")) {
    return false;
  }

  const allowed = new Set<string>([
    "onafhankelijksteenwijkerland.nl",
    "www.onafhankelijksteenwijkerland.nl",
    "lijstvanandel.nl",
    "www.lijstvanandel.nl",
  ]);

  const primaryDomain = normalizeHostname(process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl");
  if (primaryDomain) {
    allowed.add(primaryDomain);
    if (!primaryDomain.startsWith("www.")) {
      allowed.add(`www.${primaryDomain}`);
    }
  }

  for (const envUrl of [process.env.PUBLIC_BASE_URL, process.env.APP_URL, process.env.SITE_URL]) {
    const h = normalizeHostname(envUrl || "");
    if (h) allowed.add(h);
  }

  const extraHosts = [
    process.env.TURNSTILE_ALLOWED_HOSTNAMES || "",
    process.env.CAPTCHA_ALLOWED_HOSTNAMES || "",
  ]
    .join(",")
    .split(",")
    .map((h) => normalizeHostname(h))
    .filter(Boolean);
  for (const h of extraHosts) {
    allowed.add(h);
  }

  if (process.env.NODE_ENV !== "production") {
    allowed.add("localhost");
    allowed.add("127.0.0.1");
    allowed.add("::1");
    // Cloudflare Turnstile official dummy test keys return hostname "example.com"
    allowed.add("example.com");
  }

  const normalizedReqHost = normalizeHostname(requestHost || "");
  if (
    normalizedReqHost &&
    (allowed.has(normalizedReqHost) ||
      (primaryDomain && normalizedReqHost.endsWith(`.${primaryDomain}`)))
  ) {
    allowed.add(normalizedReqHost);
  }

  if (allowed.has(host)) return true;
  if (primaryDomain && host.endsWith(`.${primaryDomain}`)) return true;

  return false;
}

async function verifyExternalSiteverify(
  endpointUrl: "https://challenges.cloudflare.com/turnstile/v0/siteverify" | "https://www.google.com/recaptcha/api/siteverify",
  secret: string,
  token: string,
  clientIp: string,
  minScore?: number,
  requestHost?: string
): Promise<{ ok: true } | { ok: false; error: string; code: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SITEVERIFY_TIMEOUT_MS);

  try {
    const formData = new URLSearchParams();
    formData.set("secret", secret);
    formData.set("response", token);
    formData.set("remoteip", clientIp);

    const response = await fetch(endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: formData.toString(),
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        ok: false,
        code: "CAPTCHA_UPSTREAM_ERROR",
        error: "De anti-spam verificatie kon tijdelijk niet worden gecontroleerd. Probeer het opnieuw.",
      };
    }

    const result: any = await response.json();
    if (!result || result.success !== true) {
      return {
        ok: false,
        code: "CAPTCHA_FAILED",
        error: "Beveiligingscontrole mislukt. Bevestig opnieuw dat u geen robot bent.",
      };
    }

    // Verify hostname returned by Turnstile / reCAPTCHA (mandatory: missing hostname is rejected)
    if (!isAllowedCaptchaHostname(result.hostname, requestHost)) {
      return {
        ok: false,
        code: "CAPTCHA_HOSTNAME_MISMATCH",
        error: "Beveiligingstoken hoort niet bij dit domein. Herlaad de pagina en probeer het opnieuw.",
      };
    }

    if (
      typeof minScore === "number" &&
      typeof result.score === "number" &&
      result.score < minScore
    ) {
      return {
        ok: false,
        code: "CAPTCHA_LOW_SCORE",
        error: "Verdachte automatische activiteit gedetecteerd. Probeer het opnieuw.",
      };
    }

    return { ok: true };
  } catch {
    return {
      ok: false,
      code: "CAPTCHA_TIMEOUT",
      error: "Time-out bij beveiligingsverificatie. Probeer het over enkele seconden opnieuw.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyAntiSpamSubmission(
  req: Request,
  options?: { skipTimingCheck?: boolean }
): Promise<{ ok: true } | { ok: false; status: number; code: string; error: string }> {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_PAYLOAD",
      error: "Ongeldig verzoekformaat.",
    };
  }

  // 1. Honeypot check: bots automatically fill hidden fields like website/company_fax
  const honeypotFields = [body.website, body.company_fax, body.hp_field];
  for (const hp of honeypotFields) {
    if (hp !== undefined && hp !== null && String(hp).trim() !== "") {
      return {
        ok: false,
        status: 403,
        code: "BOT_HONEYPOT",
        error: "Automatische spam-inzending geweigerd.",
      };
    }
  }

  // 2. Minimum form fill duration check (human users take > 650ms from render to submit)
  if (!options?.skipTimingCheck && body.formStartedAt !== undefined) {
    const startedAt = Number(body.formStartedAt);
    const now = Date.now();
    if (
      Number.isFinite(startedAt) &&
      startedAt > now - 24 * 60 * 60 * 1000 &&
      startedAt <= now + 5000 &&
      now - startedAt < 650
    ) {
      return {
        ok: false,
        status: 403,
        code: "BOT_TOO_FAST",
        error: "Het formulier werd te snel verzonden. Wacht een moment en probeer het opnieuw.",
      };
    }
  }

  // 3. CAPTCHA / Built-in PoW verification
  const resolved = resolveCaptchaProvider();
  if (resolved.provider === "off") {
    return { ok: true };
  }

  const rawToken =
    (typeof body.captchaToken === "string" && body.captchaToken.trim()) ||
    (typeof body["cf-turnstile-response"] === "string" &&
      body["cf-turnstile-response"].trim()) ||
    (typeof body["g-recaptcha-response"] === "string" &&
      body["g-recaptcha-response"].trim()) ||
    "";

  const clientIp = getClientIp(req);
  const requestHost = String(req.headers.host || "");

  if (resolved.provider === "turnstile" && resolved.secretKey) {
    if (!rawToken || rawToken.length > 4096) {
      return {
        ok: false,
        status: 403,
        code: "CAPTCHA_REQUIRED",
        error: "Bevestig eerst de Cloudflare beveiligingscontrole.",
      };
    }
    const verify = await verifyExternalSiteverify(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      resolved.secretKey,
      rawToken,
      clientIp,
      undefined,
      requestHost
    );
    if (!verify.ok) {
      return { ok: false, status: 403, code: verify.code, error: verify.error };
    }
    return { ok: true };
  }

  if (resolved.provider === "recaptcha" && resolved.secretKey) {
    if (!rawToken || rawToken.length > 4096) {
      return {
        ok: false,
        status: 403,
        code: "CAPTCHA_REQUIRED",
        error: "Bevestig eerst de Google reCAPTCHA beveiligingscontrole.",
      };
    }
    const verify = await verifyExternalSiteverify(
      "https://www.google.com/recaptcha/api/siteverify",
      resolved.secretKey,
      rawToken,
      clientIp,
      resolved.minScore,
      requestHost
    );
    if (!verify.ok) {
      return { ok: false, status: 403, code: verify.code, error: verify.error };
    }
    return { ok: true };
  }

  const powCheck = verifyBuiltinPowToken(rawToken, clientIp);
  if (!powCheck.ok) {
    return {
      ok: false,
      status: 403,
      code: powCheck.code,
      error: powCheck.error,
    };
  }

  return { ok: true };
}

export function countUrlsInText(text: string): number {
  if (!text) return 0;
  const matches = text.match(/(?:https?:\/\/|www\.)[^\s]+/gi);
  return matches ? matches.length : 0;
}

export function isValidEmailStrict(email: string): boolean {
  if (!email || email.length > 254) return false;
  return /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(
    email.trim()
  );
}

export function isValidPhoneStrict(phone: string): boolean {
  const cleaned = phone.trim();
  if (cleaned.length < 7 || cleaned.length > 30) return false;
  if (!/^[+\d\s().-]+$/.test(cleaned)) return false;
  const digits = cleaned.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15;
}

export function checkDuplicateSubmissionFlood(
  scope: string,
  fingerprintRaw: string,
  windowMs = 10 * 60 * 1000,
  maxAllowed = 2
): { ok: true } | { ok: false; error: string } {
  const now = Date.now();
  pruneDuplicateTracker(now);

  const hash = crypto
    .createHash("sha256")
    .update(`${scope}:${fingerprintRaw.toLowerCase().trim()}`)
    .digest("hex")
    .slice(0, 24);
  const key = `${scope}:${hash}`;
  const existing = duplicateTracker.get(key);

  if (!existing || existing.resetAt <= now) {
    duplicateTracker.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true };
  }

  if (existing.count >= maxAllowed) {
    return {
      ok: false,
      error:
        "U heeft ditzelfde verzoek al recent verstuurd. Wacht even voordat u het opnieuw verzendt.",
    };
  }

  existing.count += 1;
  return { ok: true };
}
