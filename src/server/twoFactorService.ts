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

import { getKvValue } from "./sqliteDatabase.js";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const DEFAULT_TOTP_ISSUER = "Onafhankelijk Steenwijkerland";

export function getTotpIssuer(): string {
  try {
    const saved = getKvValue<{ twoFactorIssuer?: string; partyName?: string }>("partySettings");
    const fromDb = (saved?.twoFactorIssuer || saved?.partyName || "").trim();
    if (fromDb) return fromDb;
  } catch {
    // SQLite may not be initialized yet in unit tests
  }
  const configured = (process.env.TWO_FACTOR_ISSUER || process.env.PARTY_NAME || "").trim();
  return configured || DEFAULT_TOTP_ISSUER;
}

const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minuten
const MAX_CHALLENGE_ATTEMPTS = 5;
const VERIFY_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minuten
const VERIFY_RATE_MAX_FAILURES = 5;
const ENCRYPTED_SECRET_PREFIX = "enc:v1:";

/**
 * Derives a deterministic 256-bit key from server environment secrets for field-level
 * AES-256-GCM encryption of TOTP secrets stored in SQLite/Vault.
 */
function getTwoFactorEncryptionKey(): Buffer {
  const keyMaterial =
    process.env.TWO_FACTOR_ENCRYPTION_KEY ||
    process.env.VAULT_MASTER_KEY ||
    process.env.JWT_SECRET ||
    "osl-local-2fa-fallback-key";
  return crypto.createHash("sha256").update(`osl-totp-secret-v1:${keyMaterial}`).digest();
}

/**
 * Encrypts a plaintext Base32 TOTP secret using AES-256-GCM.
 */
export function encryptTotpSecret(plainBase32Secret: string): string {
  const clean = String(plainBase32Secret || "").trim();
  if (!clean) {
    throw new Error("Kan leeg TOTP-geheim niet versleutelen");
  }
  if (clean.startsWith(ENCRYPTED_SECRET_PREFIX)) {
    return clean;
  }
  const key = getTwoFactorEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENCRYPTED_SECRET_PREFIX}${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypts a stored TOTP secret (supports both AES-256-GCM `enc:v1:...` and legacy plaintext Base32).
 */
export function decryptTotpSecret(storedSecret: string): string {
  const raw = String(storedSecret || "").trim();
  if (!raw) return "";
  if (!raw.startsWith(ENCRYPTED_SECRET_PREFIX)) {
    // Transparent backwards compatibility for pre-existing plaintext Base32 secrets
    return raw;
  }
  const body = raw.slice(ENCRYPTED_SECRET_PREFIX.length);
  const parts = body.split(":");
  if (parts.length !== 3) {
    throw new Error("Versleuteld TOTP-geheim heeft een ongeldig formaat");
  }
  const [ivHex, tagHex, cipherHex] = parts;
  const key = getTwoFactorEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherHex, "hex")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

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
  if (!user.twoFactorEnabled || typeof user.twoFactorSecret !== "string") return false;
  try {
    const plain = decryptTotpSecret(user.twoFactorSecret);
    return plain.trim().length >= 16;
  } catch {
    return false;
  }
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
  const issuer = getTotpIssuer();
  const cleanAccount = String(accountLabel || "gebruiker").trim().slice(0, 120);
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(cleanAccount)}`;
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer,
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

// ==========================================
// PER-ACCOUNT & PER-IP 2FA RATE LIMITING (5 / 15 min)
// ==========================================
const verifyFailureBuckets = new Map<string, number[]>();

function pruneFailureTimestamps(timestamps: number[], now: number): number[] {
  const cutoff = now - VERIFY_RATE_WINDOW_MS;
  return timestamps.filter((ts) => ts > cutoff);
}

function buildVerifyKeys(accountId: string, ip: string): string[] {
  const keys: string[] = [];
  if (accountId) keys.push(`acc:${String(accountId).trim().toLowerCase()}`);
  if (ip) keys.push(`ip:${String(ip).trim().toLowerCase()}`);
  return keys;
}

export function checkTwoFactorVerifyRateLimit(
  accountId: string,
  ip: string,
  nowMs: number = Date.now()
): { allowed: boolean; retryAfterSeconds: number; failuresCount: number } {
  let maxCount = 0;
  let earliestBlockingTs = nowMs;

  for (const key of buildVerifyKeys(accountId, ip)) {
    const existing = verifyFailureBuckets.get(key);
    if (!existing) continue;
    const active = pruneFailureTimestamps(existing, nowMs);
    if (active.length === 0) {
      verifyFailureBuckets.delete(key);
      continue;
    }
    verifyFailureBuckets.set(key, active);
    if (active.length > maxCount) {
      maxCount = active.length;
      earliestBlockingTs = active[0];
    }
  }

  if (maxCount >= VERIFY_RATE_MAX_FAILURES) {
    const retryAfterMs = Math.max(1000, earliestBlockingTs + VERIFY_RATE_WINDOW_MS - nowMs);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      failuresCount: maxCount,
    };
  }

  return { allowed: true, retryAfterSeconds: 0, failuresCount: maxCount };
}

export function recordTwoFactorVerifyFailure(
  accountId: string,
  ip: string,
  nowMs: number = Date.now()
): void {
  if (verifyFailureBuckets.size > 10000) {
    for (const [key, list] of verifyFailureBuckets.entries()) {
      if (pruneFailureTimestamps(list, nowMs).length === 0) {
        verifyFailureBuckets.delete(key);
      }
    }
  }
  for (const key of buildVerifyKeys(accountId, ip)) {
    const active = pruneFailureTimestamps(verifyFailureBuckets.get(key) || [], nowMs);
    active.push(nowMs);
    verifyFailureBuckets.set(key, active);
  }
}

export function clearTwoFactorVerifyFailures(accountId: string, ip: string): void {
  for (const key of buildVerifyKeys(accountId, ip)) {
    verifyFailureBuckets.delete(key);
  }
}
