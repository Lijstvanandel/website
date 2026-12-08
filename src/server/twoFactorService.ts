import crypto from "crypto";
import bcrypt from "bcryptjs";
import QRCode from "qrcode";

/**
 * RFC 6238 / RFC 4226 TOTP (Google Authenticator) Service
 *
 * Security design:
 * - 160-bit cryptographically random Base32 secrets generated with crypto.randomBytes(20).
 * - QR codes generated strictly server-side (TOTP secrets never leave the server to 3rd parties).
 * - Constant-time verification with ±1 step (±30s) clock-skew window and replay protection
 *   via last-used time-step tracking.
 * - One-time backup recovery codes hashed with bcrypt before storage in the encrypted Vault.
 * - Ephemeral in-memory login challenge tokens (5-minute TTL, max 5 attempts, single-use)
 *   separate from session JWTs so a pending challenge can never authenticate protected routes.
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_ISSUER = "Onafhankelijk Steenwijkerland";

const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minuten
const MAX_CHALLENGE_ATTEMPTS = 5;

export interface PendingTwoFactorChallenge {
  challengeToken: string;
  userId: string;
  username: string;
  rememberMe: boolean;
  createdAt: number;
  expiresAt: number;
  attempts: number;
}

const activeChallenges = new Map<string, PendingTwoFactorChallenge>();

/**
 * Every role EXCEPT 'member' / 'lid' (or empty role) may configure and use 2FA.
 */
export function isRoleEligibleForTwoFactor(role?: string | null): boolean {
  const normalized = String(role || "").trim().toLowerCase();
  if (!normalized) return false;
  return normalized !== "member" && normalized !== "lid";
}

export function isTwoFactorActiveForUser(user: any): boolean {
  if (!user) return false;
  if (!isRoleEligibleForTwoFactor(user.role)) return false;
  return Boolean(user.twoFactorEnabled && typeof user.twoFactorSecret === "string" && user.twoFactorSecret.trim().length >= 16);
}

export function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";

  for (let i = 0; i < buffer.length; i++) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

export function decodeBase32(input: string): Buffer {
  const clean = String(input || "")
    .toUpperCase()
    .replace(/[\s=-]+/g, "");

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) {
      throw new Error("Ongeldig Base32-geheim");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  // 160-bit secret (RFC 4226 recommended length, 32 Base32 chars)
  return encodeBase32(crypto.randomBytes(20));
}

export function formatBase32SecretForDisplay(secret: string): string {
  return String(secret || "")
    .replace(/\s+/g, "")
    .replace(/(.{4})/g, "$1 ")
    .trim();
}

export function generateTotpCodeForCounter(secretBase32: string, counter: number): string {
  const key = decodeBase32(secretBase32);
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binary % Math.pow(10, TOTP_DIGITS);
  return otp.toString().padStart(TOTP_DIGITS, "0");
}

export function getCurrentTotpStep(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
}

/**
 * Verifies a 6-digit TOTP code against a Base32 secret.
 * Allows ±1 time-step (±30s) clock drift and prevents replay of already-used steps.
 */
export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  options?: { lastUsedStep?: number; nowMs?: number; window?: number }
): { valid: boolean; matchedStep?: number; replayed?: boolean } {
  const cleanCode = String(rawCode || "").replace(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(cleanCode)) {
    return { valid: false };
  }

  const currentStep = getCurrentTotpStep(options?.nowMs);
  const window = options?.window ?? 1;
  const providedBuf = Buffer.from(cleanCode, "utf8");

  for (let delta = -window; delta <= window; delta++) {
    const step = currentStep + delta;
    if (step < 0) continue;
    const expected = generateTotpCodeForCounter(secretBase32, step);
    const expectedBuf = Buffer.from(expected, "utf8");

    if (
      expectedBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, providedBuf)
    ) {
      if (typeof options?.lastUsedStep === "number" && step <= options.lastUsedStep) {
        return { valid: false, replayed: true };
      }
      return { valid: true, matchedStep: step };
    }
  }

  return { valid: false };
}

export function buildOtpAuthUri(accountLabel: string, secretBase32: string): string {
  const cleanAccount = String(accountLabel || "gebruiker").trim().slice(0, 120);
  const label = `${encodeURIComponent(TOTP_ISSUER)}:${encodeURIComponent(cleanAccount)}`;
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer: TOTP_ISSUER,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export async function generateTwoFactorQrDataUrl(otpAuthUri: string): Promise<string> {
  return QRCode.toDataURL(otpAuthUri, {
    errorCorrectionLevel: "M",
    margin: 2,
    width: 240,
    color: {
      dark: "#0f172a",
      light: "#ffffff",
    },
  });
}

/**
 * Generates 8 human-readable one-time recovery codes (XXXX-XXXX) and their bcrypt hashes.
 */
export async function generateRecoveryCodes(
  count = 8
): Promise<{ plainCodes: string[]; hashedCodes: string[] }> {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Excludes ambiguous 0/O/1/I
  const plainCodes: string[] = [];
  const hashedCodes: string[] = [];

  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(8);
    let raw = "";
    for (let j = 0; j < 8; j++) {
      raw += alphabet[bytes[j] % alphabet.length];
    }
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plainCodes.push(formatted);
    hashedCodes.push(await bcrypt.hash(raw, 10));
  }

  return { plainCodes, hashedCodes };
}

/**
 * Checks a recovery code against stored bcrypt hashes and returns the remaining hashes if matched.
 */
export async function consumeRecoveryCode(
  storedHashes: unknown,
  rawInput: string
): Promise<{ matched: boolean; remainingHashes: string[] }> {
  if (!Array.isArray(storedHashes) || storedHashes.length === 0) {
    return { matched: false, remainingHashes: [] };
  }

  const normalized = String(rawInput || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

  if (normalized.length !== 8) {
    return { matched: false, remainingHashes: storedHashes.filter((h): h is string => typeof h === "string") };
  }

  const validHashes = storedHashes.filter((h): h is string => typeof h === "string" && h.length > 10);
  let matchedIndex = -1;

  for (let i = 0; i < validHashes.length; i++) {
    const ok = await bcrypt.compare(normalized, validHashes[i]).catch(() => false);
    if (ok && matchedIndex === -1) {
      matchedIndex = i;
    }
  }

  if (matchedIndex === -1) {
    return { matched: false, remainingHashes: validHashes };
  }

  const remainingHashes = validHashes.filter((_, idx) => idx !== matchedIndex);
  return { matched: true, remainingHashes };
}

function pruneExpiredChallenges(): void {
  const now = Date.now();
  for (const [token, challenge] of activeChallenges.entries()) {
    if (challenge.expiresAt <= now) {
      activeChallenges.delete(token);
    }
  }
}

export function createLoginTwoFactorChallenge(params: {
  userId: string;
  username: string;
  rememberMe: boolean;
}): PendingTwoFactorChallenge {
  pruneExpiredChallenges();

  // Keep memory bounded even under heavy login traffic
  if (activeChallenges.size > 5000) {
    const oldestKey = activeChallenges.keys().next().value;
    if (oldestKey) activeChallenges.delete(oldestKey);
  }

  const now = Date.now();
  const challengeToken = crypto.randomBytes(32).toString("hex");
  const entry: PendingTwoFactorChallenge = {
    challengeToken,
    userId: String(params.userId),
    username: String(params.username),
    rememberMe: Boolean(params.rememberMe),
    createdAt: now,
    expiresAt: now + CHALLENGE_TTL_MS,
    attempts: 0,
  };
  activeChallenges.set(challengeToken, entry);
  return entry;
}

export function getLoginTwoFactorChallenge(
  challengeToken: string
): PendingTwoFactorChallenge | null {
  pruneExpiredChallenges();
  if (!challengeToken || typeof challengeToken !== "string") return null;
  const entry = activeChallenges.get(challengeToken.trim());
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    activeChallenges.delete(entry.challengeToken);
    return null;
  }
  return entry;
}

export function recordFailedChallengeAttempt(challengeToken: string): {
  exhausted: boolean;
  remainingAttempts: number;
} {
  const entry = activeChallenges.get(challengeToken);
  if (!entry) return { exhausted: true, remainingAttempts: 0 };
  entry.attempts += 1;
  if (entry.attempts >= MAX_CHALLENGE_ATTEMPTS) {
    activeChallenges.delete(challengeToken);
    return { exhausted: true, remainingAttempts: 0 };
  }
  return {
    exhausted: false,
    remainingAttempts: MAX_CHALLENGE_ATTEMPTS - entry.attempts,
  };
}

export function consumeLoginTwoFactorChallenge(challengeToken: string): void {
  activeChallenges.delete(challengeToken);
}
