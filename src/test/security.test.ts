// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import {
  isBlockedIpAddress,
  isPrivateOrInternalHost,
  isAllowedOfficialUrl,
  resolveAndValidateHostIp,
} from "../server/safeOutboundFetch.js";
import {
  validatePartnerUrl,
  resolveAbsoluteMediaUrl,
  verifyFederationSignature,
  clearFederationReplayCacheForTests,
} from "../server/partnerFederation.js";
import {
  validateUploadedFileBuffer,
  validateUploadedFileOnDisk,
  resolveSafePublicUploadPath,
  resolveSafePrivateUploadPath,
} from "../server/uploadValidation.js";
import {
  generateCryptoTicketCode,
  buildSignedTicketQrUrl,
  verifyTicketQrSignature,
} from "../server/ticketSecurity.js";
import {
  removePushSubscription,
  sendPushNotificationToUser,
} from "../server/pushService.js";
import { isSafeZipEntryPath } from "../server/topicZipExportService.js";
import {
  isLegacyMasterKeyString,
  getOrCreateMasterEncryptionKey,
  reencryptLegacyVaultRows,
  decryptVaultPayload,
  initVaultDatabase,
  saveVaultItem,
  deleteVaultItem,
  mergeAuthoritativeVaultUsers,
} from "../server/vaultDatabase.js";
import { createAuthUsersRouter } from "../server/routes/authUsersRoutes.js";
import os from "node:os";
import { createRequire } from "node:module";
import initSqlJs from "sql.js";
import {
  resolveConfinedFile,
  createDataproductRouter,
} from "../server/routes/dataproductRoutes.js";
import {
  createAuthMiddleware,
  setSessionCookie,
  clearSessionCookie,
  signSessionToken,
  getSessionLifetimeForUser,
  SESSION_COOKIE_NAME,
} from "../server/middleware/authMiddleware.js";
import {
  encryptTotpSecret,
  decryptTotpSecret,
  generateTotpSecret,
  generateTotpCodeForCounter,
  getCurrentTotpStep,
  generateRecoveryCodes,
  consumeRecoveryCode,
  createLoginTwoFactorChallenge,
} from "../server/twoFactorService.js";
import { createTwoFactorRouter } from "../server/routes/twoFactorRoutes.js";
import {
  isAllowedRedirectUri,
  isAllowedSsoOrigin,
  createAuthorizationCode,
  consumeAuthorizationCode,
  issueTokensForUser,
  verifySsoOrPortalAccessToken,
  getSsoAnalyticsSummary,
  resetSsoAnalytics,
} from "../server/ssoService.js";
import { createSsoRouter } from "../server/routes/ssoRoutes.js";
import { createAccountRouter } from "../server/routes/accountRoutes.js";
import {
  createDocumentRouter,
  getPrivateDocumentsDir,
  isSafeDocumentFileUrl,
} from "../server/routes/documentRoutes.js";
import { createBelafspraakRouter } from "../server/routes/belafspraakRoutes.js";
import { createDonationRouter } from "../server/routes/donationRoutes.js";
import {
  isAllowedCaptchaHostname,
  getClientIp,
  isCloudflareProxyIp,
  issueBuiltinChallenge,
} from "../server/antiSpamService.js";
import {
  sanitizeNavigationUrl,
  isTrustedCrossOriginEmbed,
} from "../components/InteractiveArticleRenderer.js";
import {
  getAvgRetentionConfig,
  shouldRunAvgRetentionOnThisWorker,
} from "../server/avgRetentionService.js";
import { registerAllDomainRoutes } from "../server/routes/registerAllRoutes.js";
import type { ServerRouteContext } from "../server/serverContext.js";
import {
  createTicketAccessToken,
  verifyTicketAccessToken,
  maskEmailForPublicTicket,
  maskPhoneForPublicTicket,
  evaluateTicketAuthorization,
} from "../server/ticketSecurity.js";
import { signFederationRequest } from "../server/partnerFederation.js";

/**
 * Lightweight local HTTP test helper using Node's built-in http module
 * (zero extra test dependencies required).
 */
async function startTestApp(app: express.Express): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

async function rawRequest(
  baseUrl: string,
  method: string,
  reqPath: string,
  options?: { headers?: Record<string, string>; body?: any }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; json: any }> {
  const url = new URL(reqPath, baseUrl);
  const payload =
    options?.body !== undefined
      ? typeof options.body === "string"
        ? options.body
        : JSON.stringify(options.body)
      : undefined;

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          ...(payload !== undefined
            ? {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(payload)),
              }
            : {}),
          ...(options?.headers || {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf-8");
          let json: any = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            text,
            json,
          });
        });
      }
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

describe("Security: safeOutboundFetch & SSRF / DNS Rebinding protection", () => {
  it("blocks RFC1918, loopback, link-local, metadata, CGNAT, and multicast IPv4 ranges", () => {
    const blockedV4 = [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
    ];
    for (const ip of blockedV4) {
      expect(isBlockedIpAddress(ip), `Expected IPv4 ${ip} to be blocked`).toBe(true);
    }
  });

  it("blocks IPv6 loopback, ULA, link-local, IPv4-mapped IPv6, NAT64, and 6to4 private ranges", () => {
    const blockedV6 = [
      "::1",
      "::",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
      "::ffff:192.168.1.10",
      "64:ff9b::127.0.0.1",
      "2002:7f00:0001::1",
    ];
    for (const ip of blockedV6) {
      expect(isBlockedIpAddress(ip), `Expected IPv6 ${ip} to be blocked`).toBe(true);
    }
  });

  it("allows legitimate public IPv4 and IPv6 addresses", () => {
    expect(isBlockedIpAddress("8.8.8.8")).toBe(false);
    expect(isBlockedIpAddress("93.184.216.34")).toBe(false);
    expect(isBlockedIpAddress("2606:4700:4700::1111")).toBe(false);
  });

  it("blocks internal hostnames and private IP literals in resolveAndValidateHostIp", async () => {
    expect(isPrivateOrInternalHost("localhost")).toBe(true);
    expect(isPrivateOrInternalHost("metadata.google.internal")).toBe(true);

    const resLocal = await resolveAndValidateHostIp("localhost");
    expect(resLocal.ok).toBe(false);

    const resMapped = await resolveAndValidateHostIp("::ffff:127.0.0.1");
    expect(resMapped.ok).toBe(false);

    const resMeta = await resolveAndValidateHostIp("169.254.169.254");
    expect(resMeta.ok).toBe(false);
  });

  it("enforces HTTPS-only official government domain allowlist on isAllowedOfficialUrl", () => {
    expect(isAllowedOfficialUrl("https://steenwijkerland.raadsinformatie.nl/document/123")).toBe(true);
    expect(isAllowedOfficialUrl("https://www.overheid.nl/test")).toBe(true);
    expect(isAllowedOfficialUrl("http://steenwijkerland.raadsinformatie.nl/document/123")).toBe(false);
    expect(isAllowedOfficialUrl("http://www.overheid.nl/test")).toBe(false);
    expect(isAllowedOfficialUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isAllowedOfficialUrl("https://raadsinformatie.nl.evil.com/doc.pdf")).toBe(false);
    expect(isAllowedOfficialUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedOfficialUrl("https://user:pass@steenwijkerland.raadsinformatie.nl/doc")).toBe(false);
  });

  it("rejects wildcards, metadata, fragments, credentials, and IPv4-mapped IPv6 in validatePartnerUrl", () => {
    expect(validatePartnerUrl("https://*.partnerpartij.nl").valid).toBe(false);
    expect(validatePartnerUrl("http://169.254.169.254/latest/meta-data").valid).toBe(false);
    expect(validatePartnerUrl("https://[::ffff:169.254.169.254]/api").valid).toBe(false);
    expect(validatePartnerUrl("https://partnerpartij.nl/#fragment").valid).toBe(false);
    expect(validatePartnerUrl("https://user:pass@partnerpartij.nl").valid).toBe(false);
    expect(validatePartnerUrl("https://partnerpartij.nl").valid).toBe(true);
  });
});

describe("Security: dataproductRoutes Path Traversal & Opaque-Origin CSP Sandbox", () => {
  const tempFileName = `_vitest_sec_probe_${crypto.randomBytes(6).toString("hex")}.html`;
  const dataproductsDir = path.resolve(process.cwd(), "public", "uploads", "dataproducts");
  const tempFilePath = path.join(dataproductsDir, tempFileName);
  let baseUrl = "";
  let closeServer: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    fs.mkdirSync(dataproductsDir, { recursive: true });
    fs.writeFileSync(
      tempFilePath,
      "<!doctype html><html><head><title>Probe</title></head><body><h1>Safe Chart</h1></body></html>",
      "utf-8"
    );

    const app = express();
    app.use(
      createDataproductRouter({
        ensureBestuurDocumentPdf: async () => null,
      })
    );
    const started = await startTestApp(app);
    baseUrl = started.baseUrl;
    closeServer = started.close;
  });

  afterAll(async () => {
    if (closeServer) await closeServer();
    try {
      if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
    } catch {
      // ignore cleanup error
    }
  });

  it("blocks path traversal and sibling directory prefix escapes in resolveConfinedFile", () => {
    expect(resolveConfinedFile([dataproductsDir], "../../.env")).toBeNull();
    expect(resolveConfinedFile([dataproductsDir], "../dataproducts-evil/x.html")).toBeNull();
    expect(resolveConfinedFile([dataproductsDir], `${tempFileName}\0.pdf`)).toBeNull();
    expect(resolveConfinedFile([dataproductsDir], tempFileName)).toBe(fs.realpathSync(tempFilePath));
  });

  it("returns 403 on path traversal attempts against /api/dataproduct/view and /api/document/view", async () => {
    const r1 = await rawRequest(baseUrl, "GET", "/api/dataproduct/view?file=../../.env");
    expect(r1.status).toBe(403);

    const r2 = await rawRequest(baseUrl, "GET", "/api/dataproduct/view?file=../dataproducts-evil/x.html");
    expect(r2.status).toBe(403);

    const r3 = await rawRequest(baseUrl, "GET", "/api/document/view?file=../../scripts/reset-admin.cjs");
    expect(r3.status).toBe(403);
  });

  it("serves valid HTML dataproducts with opaque-origin CSP sandbox (no allow-same-origin)", async () => {
    const res = await rawRequest(
      baseUrl,
      "GET",
      `/api/dataproduct/view?file=${encodeURIComponent(tempFileName)}`
    );
    expect(res.status).toBe(200);
    const csp = String(res.headers["content-security-policy"] || "");
    expect(csp).toContain("sandbox allow-scripts allow-forms allow-popups");
    expect(csp).not.toContain("allow-same-origin");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
  });
});

describe("Security: authMiddleware & 2FA TOTP flow", () => {
  const testJwtSecret = crypto.randomBytes(32).toString("hex");
  const totpPlainSecret = generateTotpSecret();
  const encryptedTotpSecret = encryptTotpSecret(totpPlainSecret);

  const mockAdminUser: any = {
    id: "admin-test-1",
    username: "admin_test",
    fullName: "Test Beheerder",
    role: "admin",
    twoFactorEnabled: true,
    twoFactorSecret: encryptedTotpSecret,
    twoFactorRecoveryCodes: [],
  };

  const mockMemberUser: any = {
    id: "member-test-2",
    username: "lid_test",
    fullName: "Test Lid",
    role: "member",
  };

  const mockDb = {
    users: [mockAdminUser, mockMemberUser],
  };

  let baseUrl = "";
  let closeServer: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    const auth = createAuthMiddleware({
      getDb: () => mockDb,
      jwtSecret: testJwtSecret,
    });

    app.get("/api/test/protected", auth.requireAuth, (req: any, res) => {
      res.json({ ok: true, userId: req.user.id });
    });

    app.get("/api/test/admin", auth.requireAuth, auth.requireAdmin, (req: any, res) => {
      res.json({ ok: true, role: req.user.role });
    });

    app.use(
      createTwoFactorRouter({
        getDb: () => mockDb,
        saveVaultItem: () => {},
        getSafeUserWithMembership: (u) => ({
          id: u.id,
          username: u.username,
          role: u.role,
          twoFactorEnabled: Boolean(u.twoFactorEnabled),
          twoFactorRecoveryCodesRemaining: Array.isArray(u.twoFactorRecoveryCodes)
            ? u.twoFactorRecoveryCodes.length
            : 0,
        }),
        requireAuth: auth.requireAuth,
        requireAdmin: auth.requireAdmin,
        loginLimiter: (_req, _res, next) => next(),
        jwtSecret: testJwtSecret,
        getClientIp: () => "198.51.100.42",
        setSessionCookie,
      })
    );

    const started = await startTestApp(app);
    baseUrl = started.baseUrl;
    closeServer = started.close;
  });

  afterAll(async () => {
    if (closeServer) await closeServer();
  });

  it("encrypts TOTP secrets with AES-256-GCM and hashes recovery codes with bcrypt", async () => {
    expect(encryptedTotpSecret.startsWith("enc:v1:")).toBe(true);
    expect(decryptTotpSecret(encryptedTotpSecret)).toBe(totpPlainSecret);

    const { plainCodes, hashedCodes } = await generateRecoveryCodes(2);
    expect(plainCodes).toHaveLength(2);
    expect(hashedCodes[0].startsWith("$2")).toBe(true);

    const consumed = await consumeRecoveryCode(hashedCodes, plainCodes[0]);
    expect(consumed.matched).toBe(true);
    expect(consumed.remainingHashes).toHaveLength(1);

    // Single-use: reusing the same recovery code must fail
    const replay = await consumeRecoveryCode(consumed.remainingHashes, plainCodes[0]);
    expect(replay.matched).toBe(false);
  });

  it("rejects missing, forged, and pre-auth 2FA challenge tokens on protected routes", async () => {
    const noToken = await rawRequest(baseUrl, "GET", "/api/test/protected");
    expect(noToken.status).toBe(401);
    expect(noToken.json?.code).toBe("NO_TOKEN");

    const forged = jwt.sign({ id: mockAdminUser.id, username: mockAdminUser.username }, "super-secret-dev-key");
    const forgedRes = await rawRequest(baseUrl, "GET", "/api/test/protected", {
      headers: { Authorization: `Bearer ${forged}` },
    });
    expect(forgedRes.status).toBe(401);
    expect(forgedRes.json?.code).toBe("INVALID_TOKEN");

    const preAuthToken = jwt.sign(
      { id: mockAdminUser.id, username: mockAdminUser.username, purpose: "2fa_challenge" },
      testJwtSecret
    );
    const preAuthRes = await rawRequest(baseUrl, "GET", "/api/test/protected", {
      headers: { Authorization: `Bearer ${preAuthToken}` },
    });
    expect(preAuthRes.status).toBe(401);
    expect(preAuthRes.json?.code).toBe("TWO_FACTOR_REQUIRED");
  });

  it("enforces RBAC and authenticates via Bearer header or HttpOnly session cookie", async () => {
    const memberToken = jwt.sign({ id: mockMemberUser.id, username: mockMemberUser.username }, testJwtSecret);
    const memberAdminRes = await rawRequest(baseUrl, "GET", "/api/test/admin", {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(memberAdminRes.status).toBe(403);

    const adminToken = jwt.sign({ id: mockAdminUser.id, username: mockAdminUser.username }, testJwtSecret);
    const bearerRes = await rawRequest(baseUrl, "GET", "/api/test/admin", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(bearerRes.status).toBe(200);

    const cookieRes = await rawRequest(baseUrl, "GET", "/api/test/admin", {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(adminToken)}` },
    });
    expect(cookieRes.status).toBe(200);
  });

  it("issues HttpOnly SameSite=Strict Secure cookie only on valid TOTP and blocks replay", async () => {
    const currentStep = getCurrentTotpStep();
    const validTotp = generateTotpCodeForCounter(totpPlainSecret, currentStep);

    const challenge1 = createLoginTwoFactorChallenge({
      userId: mockAdminUser.id,
      username: mockAdminUser.username,
      rememberMe: false,
    });

    const okRes = await rawRequest(baseUrl, "POST", "/api/login/verify-2fa", {
      headers: { "X-Forwarded-Proto": "https" },
      body: { challengeToken: challenge1.challengeToken, code: validTotp },
    });
    expect(okRes.status).toBe(200);
    expect(typeof okRes.json?.token).toBe("string");

    const setCookieHeader = Array.isArray(okRes.headers["set-cookie"])
      ? okRes.headers["set-cookie"].join("; ")
      : String(okRes.headers["set-cookie"] || "");
    expect(setCookieHeader).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookieHeader).toContain("HttpOnly");
    expect(setCookieHeader).toContain("SameSite=Strict");
    expect(setCookieHeader).toContain("Secure");

    // Replaying the exact same 6-digit TOTP with a fresh challenge must fail with CODE_REPLAYED and NO Set-Cookie
    const challenge2 = createLoginTwoFactorChallenge({
      userId: mockAdminUser.id,
      username: mockAdminUser.username,
      rememberMe: false,
    });
    const replayRes = await rawRequest(baseUrl, "POST", "/api/login/verify-2fa", {
      headers: { "X-Forwarded-Proto": "https" },
      body: { challengeToken: challenge2.challengeToken, code: validTotp },
    });
    expect(replayRes.status).toBe(401);
    expect(replayRes.json?.code).toBe("CODE_REPLAYED");
    expect(replayRes.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects query-string JWTs, deactivated accounts, and revoked tokenVersions, and caps session TTLs by role", async () => {
    // 1. Role-aware TTL caps (24h for privileged roles, max 30d for regular members)
    const adminTtl = getSessionLifetimeForUser(mockAdminUser, true);
    expect(adminTtl.maxAgeSeconds).toBeLessThanOrEqual(24 * 60 * 60);
    expect(adminTtl.expiresIn).toBe("24h");

    const memberTtl = getSessionLifetimeForUser(mockMemberUser, true);
    expect(memberTtl.maxAgeSeconds).toBeLessThanOrEqual(30 * 24 * 60 * 60);
    expect(memberTtl.expiresIn).toBe("30d");

    // 2. Query-string ?token= must be ignored / rejected
    const memberToken = signSessionToken(mockMemberUser, testJwtSecret, false);
    const queryTokenRes = await rawRequest(
      baseUrl,
      "GET",
      `/api/test/protected?token=${encodeURIComponent(memberToken)}`
    );
    expect(queryTokenRes.status).toBe(401);
    expect(queryTokenRes.json?.code).toBe("NO_TOKEN");

    // 3. tokenVersion increment immediately invalidates old JWTs
    mockMemberUser.tokenVersion = 2;
    const revokedRes = await rawRequest(baseUrl, "GET", "/api/test/protected", {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(revokedRes.status).toBe(401);
    expect(revokedRes.json?.code).toBe("SESSION_REVOKED");

    // Fresh token matching tokenVersion=2 works
    const freshToken = signSessionToken(mockMemberUser, testJwtSecret, false);
    const freshRes = await rawRequest(baseUrl, "GET", "/api/test/protected", {
      headers: { Authorization: `Bearer ${freshToken}` },
    });
    expect(freshRes.status).toBe(200);

    // 4. Deactivated user (isActive === false) is immediately rejected
    mockMemberUser.isActive = false;
    const inactiveRes = await rawRequest(baseUrl, "GET", "/api/test/protected", {
      headers: { Authorization: `Bearer ${freshToken}` },
    });
    expect(inactiveRes.status).toBe(401);
    expect(inactiveRes.json?.code).toBe("USER_INACTIVE");

    // Restore mock user state
    mockMemberUser.isActive = true;
    mockMemberUser.tokenVersion = 1;
  });
});

describe("Security: SSO exact redirect_uri / origin allowlist & code consumption", () => {
  const testJwtSecret = crypto.randomBytes(32).toString("hex");
  let baseUrl = "";
  let closeServer: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    const auth = createAuthMiddleware({
      getDb: () => ({ users: [] }),
      jwtSecret: testJwtSecret,
    });

    app.use(
      createSsoRouter({
        getDb: () => ({ users: [] }),
        getSafeUserWithMembership: (u) => u,
        requireSsoEnabled: (_req, _res, next) => next(),
        requireAuth: auth.requireAuth,
        requireAdmin: auth.requireAdmin,
        loginLimiter: (_req, _res, next) => next(),
        jwtSecret: testJwtSecret,
        clearSessionCookie,
      })
    );
    const started = await startTestApp(app);
    baseUrl = started.baseUrl;
    closeServer = started.close;
  });

  afterAll(async () => {
    if (closeServer) await closeServer();
  });

  it("strictly rejects wildcards, untrusted .run.app, unlisted subdomains, prefix spoofing, fragments, credentials, non-HTTPS, and non-standard ports", () => {
    expect(isAllowedRedirectUri("https://*.onafhankelijksteenwijkerland.nl/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://attacker.run.app/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://onafhankelijksteenwijkerland.nl.evil.com/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://notonafhankelijksteenwijkerland.nl/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://unlisted-random.onafhankelijksteenwijkerland.nl/callback")).toBe(false);
    expect(isAllowedRedirectUri("http://brandstofprijs.onafhankelijksteenwijkerland.nl/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://brandstofprijs.onafhankelijksteenwijkerland.nl:8443/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://radar.onafhankelijksteenwijkerland.nl/callback#frag")).toBe(false);
    expect(isAllowedRedirectUri("https://user:pass@radar.onafhankelijksteenwijkerland.nl/callback")).toBe(false);
    expect(isAllowedSsoOrigin("https://*.onafhankelijksteenwijkerland.nl")).toBe(false);
    expect(isAllowedSsoOrigin("https://evil.run.app")).toBe(false);
    expect(isAllowedSsoOrigin("https://onafhankelijksteenwijkerland.nl.evil.com")).toBe(false);
    expect(isAllowedSsoOrigin("https://unlisted-random.onafhankelijksteenwijkerland.nl")).toBe(false);

    expect(isAllowedRedirectUri("http://documentsysteem.onafhankelijksteenwijkerland.nl/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://documentsysteem.onafhankelijksteenwijkerland.nl:8443/callback")).toBe(false);

    // Explicit allowlisted first-party dashboard origins are accepted
    expect(isAllowedRedirectUri("https://radar.onafhankelijksteenwijkerland.nl/callback")).toBe(true);
    expect(isAllowedRedirectUri("https://brandstofprijs.onafhankelijksteenwijkerland.nl/callback")).toBe(true);
    expect(isAllowedRedirectUri("https://documentsysteem.onafhankelijksteenwijkerland.nl/callback")).toBe(true);
    expect(isAllowedSsoOrigin("https://radar.onafhankelijksteenwijkerland.nl")).toBe(true);
    expect(isAllowedSsoOrigin("https://brandstofprijs.onafhankelijksteenwijkerland.nl")).toBe(true);
    expect(isAllowedSsoOrigin("https://documentsysteem.onafhankelijksteenwijkerland.nl")).toBe(true);
  });

  it("enforces mandatory PKCE S256, safe verifier comparison, exact redirect_uri match, and single-use authorization codes", () => {
    const exactUri = "https://radar.onafhankelijksteenwijkerland.nl/callback";
    const verifier = "v".repeat(64);
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");

    // Plain PKCE and missing codeChallenge must be rejected
    expect(() =>
      createAuthorizationCode({
        userId: "user-1",
        clientId: "vliegverkeer-radar",
        redirectUri: exactUri,
        codeChallenge: challenge,
        codeChallengeMethod: "plain",
      })
    ).toThrow();
    expect(() =>
      createAuthorizationCode({
        userId: "user-1",
        clientId: "vliegverkeer-radar",
        redirectUri: exactUri,
        codeChallenge: "",
        codeChallengeMethod: "S256",
      })
    ).toThrow();

    const code1 = createAuthorizationCode({
      userId: "user-1",
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
    });
    const wrongUri = consumeAuthorizationCode({
      code: code1,
      clientId: "vliegverkeer-radar",
      redirectUri: "https://radar.onafhankelijksteenwijkerland.nl/other",
      codeVerifier: verifier,
    });
    expect(wrongUri.ok).toBe(false);

    const code2 = createAuthorizationCode({
      userId: "user-1",
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
    });
    // Short / mismatched verifier must return false cleanly without RangeError crash
    const shortVerifier = consumeAuthorizationCode({
      code: code2,
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
      codeVerifier: "short",
    });
    expect(shortVerifier.ok).toBe(false);

    const code3 = createAuthorizationCode({
      userId: "user-1",
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
    });
    const exactOk = consumeAuthorizationCode({
      code: code3,
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
      codeVerifier: verifier,
    });
    expect(exactOk.ok).toBe(true);

    // Single-use: second redemption must fail
    const secondUse = consumeAuthorizationCode({
      code: code3,
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
      codeVerifier: verifier,
    });
    expect(secondUse.ok).toBe(false);
  });

  it("rejects wildcard redirect_uri on /api/sso/client-info and accepts first-party subdomain URIs & CORS", async () => {
    const bad = await rawRequest(
      baseUrl,
      "GET",
      "/api/sso/client-info?client_id=vliegverkeer-radar&redirect_uri=https://*.onafhankelijksteenwijkerland.nl/cb"
    );
    expect(bad.status).toBe(400);
    expect(bad.json?.allowed).toBe(false);

    const good = await rawRequest(
      baseUrl,
      "GET",
      "/api/sso/client-info?client_id=vliegverkeer-radar&redirect_uri=https://radar.onafhankelijksteenwijkerland.nl/callback"
    );
    expect(good.status).toBe(200);
    expect(good.json?.allowed).toBe(true);

    const brandstof = await rawRequest(
      baseUrl,
      "GET",
      "/api/sso/client-info?client_id=brandstofprijs&redirect_uri=https://brandstofprijs.onafhankelijksteenwijkerland.nl/callback"
    );
    expect(brandstof.status).toBe(200);
    expect(brandstof.json?.allowed).toBe(true);

    const documentsysteem = await rawRequest(
      baseUrl,
      "GET",
      "/api/sso/client-info?client_id=documentsysteem&redirect_uri=https://documentsysteem.onafhankelijksteenwijkerland.nl/callback"
    );
    expect(documentsysteem.status).toBe(200);
    expect(documentsysteem.json?.allowed).toBe(true);

    const corsAllowed = await rawRequest(baseUrl, "OPTIONS", "/api/auth/userinfo", {
      headers: { Origin: "https://brandstofprijs.onafhankelijksteenwijkerland.nl" },
    });
    expect(corsAllowed.headers["access-control-allow-origin"]).toBe(
      "https://brandstofprijs.onafhankelijksteenwijkerland.nl"
    );

    const corsDocAllowed = await rawRequest(baseUrl, "OPTIONS", "/api/auth/userinfo", {
      headers: { Origin: "https://documentsysteem.onafhankelijksteenwijkerland.nl" },
    });
    expect(corsDocAllowed.headers["access-control-allow-origin"]).toBe(
      "https://documentsysteem.onafhankelijksteenwijkerland.nl"
    );

    const corsBlocked = await rawRequest(baseUrl, "OPTIONS", "/api/auth/userinfo", {
      headers: { Origin: "https://evil.example" },
    });
    expect(corsBlocked.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("rejects pre-auth 2fa_challenge tokens, rejects id_token as access_token, and prevents username-reuse account takeover", () => {
    const preAuthToken = jwt.sign(
      { id: "admin-1", username: "admin", purpose: "2fa_challenge" },
      testJwtSecret,
      { algorithm: "HS256" }
    );
    const res = verifySsoOrPortalAccessToken(
      preAuthToken,
      testJwtSecret,
      [{ id: "admin-1", username: "admin", role: "admin" }],
      (u) => u
    );
    expect(res.valid).toBe(false);

    // Issue real SSO token pair for old user id="old-user-1" with username="jan"
    const issued = issueTokensForUser({
      user: { id: "old-user-1", username: "jan", fullName: "Jan Oud", role: "member", isActive: true, tokenVersion: 1 },
      safeUser: { id: "old-user-1", username: "jan", isLid: true },
      clientId: "brandstofprijs",
    });

    // id_token must NOT be accepted as an access_token
    const idAsAccess = verifySsoOrPortalAccessToken(
      issued.id_token,
      testJwtSecret,
      [{ id: "old-user-1", username: "jan", role: "member", isActive: true, tokenVersion: 1 }],
      (u) => u
    );
    expect(idAsAccess.valid).toBe(false);

    // If old user deleted account and a NEW user registered with the same username="jan" (new id="new-user-2"),
    // the old token MUST NOT match the new user
    const usernameTakeover = verifySsoOrPortalAccessToken(
      issued.access_token,
      testJwtSecret,
      [{ id: "new-user-2", username: "jan", role: "member", isActive: true, tokenVersion: 1 }],
      (u) => u
    );
    expect(usernameTakeover.valid).toBe(false);
  });

  it("blocks spoofed unauthenticated SSO telemetry and never stores personal names in analytics (AVG Art. 9)", async () => {
    resetSsoAnalytics();

    // Attacker spoofing body.origin + known client_id without a real allowlisted HTTP Origin header must be blocked (403)
    const spoofed = await rawRequest(baseUrl, "POST", "/api/sso/telemetry", {
      body: {
        client_id: "brandstofprijs",
        origin: "https://brandstofprijs.onafhankelijksteenwijkerland.nl",
        event_type: "export_attempt",
        actor_status: "member",
      },
    });
    expect(spoofed.status).toBe(403);

    // Legitimate request from allowlisted HTTP Origin header succeeds and records anonymized label only
    const legit = await rawRequest(baseUrl, "POST", "/api/sso/telemetry", {
      headers: { Origin: "https://brandstofprijs.onafhankelijksteenwijkerland.nl" },
      body: {
        client_id: "brandstofprijs",
        event_type: "export_attempt",
        actor_status: "member", // unauthenticated claim must NOT escalate to member
      },
    });
    expect(legit.status).toBe(202);
    expect(legit.json?.actor_status).toBe("anonymous");

    const summary = getSsoAnalyticsSummary();
    expect(summary.recentEvents[0]?.userLabel).toBe("Anonieme bezoeker");
  });
});

describe("Privacy & Operations: AVG Artikel 9 retention & PM2 worker coordination", () => {
  it("returns bounded positive default retention periods", () => {
    const cfg = getAvgRetentionConfig();
    expect(cfg.belafspraakRetentionDays).toBeGreaterThanOrEqual(7);
    expect(cfg.belafspraakRetentionDays).toBeLessThanOrEqual(365);
    expect(cfg.operationalLogRetentionDays).toBeGreaterThanOrEqual(7);
    expect(cfg.analyticsRetentionDays).toBeGreaterThanOrEqual(30);
  });

  it("restricts scheduled AVG retention writes to standalone or PM2 worker 0 to prevent SQLITE_BUSY", () => {
    expect(shouldRunAvgRetentionOnThisWorker({})).toBe(true);
    expect(shouldRunAvgRetentionOnThisWorker({ NODE_APP_INSTANCE: "" })).toBe(true);
    expect(shouldRunAvgRetentionOnThisWorker({ NODE_APP_INSTANCE: "0" })).toBe(true);
    expect(shouldRunAvgRetentionOnThisWorker({ NODE_APP_INSTANCE: "1" })).toBe(false);
    expect(shouldRunAvgRetentionOnThisWorker({ NODE_APP_INSTANCE: "2" })).toBe(false);
  });
});

describe("Security: confidential document isolation, re-authenticated credentials & account lifecycle", () => {
  const secret = crypto.randomBytes(32).toString("hex");
  const privatePdfName = `_vitest_conf_${crypto.randomBytes(6).toString("hex")}.pdf`;
  const privatePdfPath = path.join(getPrivateDocumentsDir(), privatePdfName);

  const initialPassword = "OudSterkWachtwoord!2026";
  const initialPasswordHash = bcrypt.hashSync(initialPassword, 10);

  const mockAdmin: any = {
    id: "u-admin",
    username: "admin",
    email: "admin@osl.nl",
    fullName: "Hoofdbeheerder",
    role: "admin",
    password: initialPasswordHash,
    tokenVersion: 1,
    isActive: true,
    isFullMember: true,
    isLid: true,
    twoFactorSecret: "enc:v1:MUST_NEVER_LEAK",
    twoFactorRecoveryCodes: ["$2a$10$MUST_NEVER_LEAK"],
  };

  const mockFullMember: any = {
    id: "u-member",
    username: "lid1",
    email: "lid1@osl.nl",
    fullName: "Test Lid",
    role: "member",
    password: initialPasswordHash,
    tokenVersion: 1,
    isActive: true,
    isFullMember: true,
    isLid: true,
    twoFactorPendingSecret: "enc:v1:PENDING_SECRET_LEAK_CHECK",
  };

  const mockPendingUser: any = {
    id: "u-pending",
    username: "aspirant1",
    email: "aspirant@osl.nl",
    fullName: "Aspirant Lid",
    role: "member",
    password: initialPasswordHash,
    tokenVersion: 1,
    isActive: true,
    isFullMember: false,
    isLid: false,
  };

  const mockDb: any = {
    users: [mockAdmin, mockFullMember, mockPendingUser],
    events: [],
    documents: [
      {
        id: "doc-conf-1",
        title: "Vertrouwelijk Fractiebesluit",
        category: "Algemeen",
        confidentiality: "Vertrouwelijk - Alleen Leden",
        fileUrl: `/api/member-documents/file/${privatePdfName}`,
        fileName: privatePdfName,
      },
      {
        id: "doc-public-1",
        title: "Privacyverklaring OSL",
        category: "Juridisch & Privacy",
        confidentiality: "Openbaar",
        isPublic: true,
        fileUrl: "",
        fileName: "",
      },
    ],
  };

  const getSafeUser = (u: any) => ({
    id: u.id,
    username: u.username,
    email: u.email,
    fullName: u.fullName,
    role: u.role,
    isFullMember: Boolean(u.isFullMember),
    isLid: Boolean(u.isLid),
    newsletterSubscribed: u.newsletterSubscribed !== false,
    twoFactorEnabled: Boolean(u.twoFactorEnabled),
  });

  let baseUrl = "";
  let closeServer: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    fs.mkdirSync(getPrivateDocumentsDir(), { recursive: true });
    fs.writeFileSync(privatePdfPath, "%PDF-1.4\n%confidential-test\n", "utf-8");

    const app = express();
    app.use(express.json());
    const auth = createAuthMiddleware({
      getDb: () => mockDb,
      jwtSecret: secret,
    });
    app.use(
      createAccountRouter({
        getDb: () => mockDb,
        saveDb: () => {},
        saveVaultItem: () => {},
        deleteVaultItem: () => {},
        getSafeUserWithMembership: getSafeUser,
        requireAuth: auth.requireAuth,
        jwtSecret: secret,
        setSessionCookie,
        clearSessionCookie,
      })
    );
    app.use(
      createDocumentRouter({
        getDb: () => mockDb,
        saveDb: () => {},
        requireAuth: auth.requireAuth,
        requireSecretaryOrAdmin: auth.requireSecretaryOrAdmin,
        uploadSingleFile: (_req, _res, next) => next(),
        getSafeUserWithMembership: getSafeUser,
      })
    );
    app.use(
      createDataproductRouter({
        ensureBestuurDocumentPdf: async () => null,
        optionalAuth: auth.optionalAuth,
        getDb: () => mockDb,
        getSafeUserWithMembership: getSafeUser,
      })
    );
    const started = await startTestApp(app);
    baseUrl = started.baseUrl;
    closeServer = started.close;
  });

  afterAll(async () => {
    if (closeServer) await closeServer();
    try {
      if (fs.existsSync(privatePdfPath)) fs.unlinkSync(privatePdfPath);
    } catch {
      // ignore cleanup error
    }
  });

  it("blocks unauthenticated and unauthorized access to confidential documents while serving them to authorized members", async () => {
    const unauthMe = await rawRequest(baseUrl, "GET", "/api/me");
    expect(unauthMe.status).toBe(401);

    const unauthDocs = await rawRequest(baseUrl, "GET", "/api/member-documents");
    expect(unauthDocs.status).toBe(401);

    // Unauthenticated /api/document/view for confidential PDF must fail with 401
    const unauthView = await rawRequest(
      baseUrl,
      "GET",
      `/api/document/view?file=${encodeURIComponent(privatePdfName)}`
    );
    expect(unauthView.status).toBe(401);

    // Pending (non-full) member gets ONLY public docs in list and 403 on confidential doc & file
    const pendingToken = signSessionToken(mockPendingUser, secret, false);
    const pendingList = await rawRequest(baseUrl, "GET", "/api/member-documents", {
      headers: { Authorization: `Bearer ${pendingToken}` },
    });
    expect(pendingList.status).toBe(200);
    expect(pendingList.json.map((d: any) => d.id)).toEqual(["doc-public-1"]);

    const pendingSingle = await rawRequest(baseUrl, "GET", "/api/member-documents/doc-conf-1", {
      headers: { Authorization: `Bearer ${pendingToken}` },
    });
    expect(pendingSingle.status).toBe(403);

    const pendingFile = await rawRequest(
      baseUrl,
      "GET",
      `/api/member-documents/file/${encodeURIComponent(privatePdfName)}`,
      { headers: { Authorization: `Bearer ${pendingToken}` } }
    );
    expect(pendingFile.status).toBe(403);

    const pendingDocView = await rawRequest(
      baseUrl,
      "GET",
      `/api/document/view?file=${encodeURIComponent(privatePdfName)}`,
      { headers: { Authorization: `Bearer ${pendingToken}` } }
    );
    expect(pendingDocView.status).toBe(403);

    // Authorized full member CAN access confidential PDF with private no-store cache headers
    const memberToken = signSessionToken(mockFullMember, secret, false);
    const memberFile = await rawRequest(
      baseUrl,
      "GET",
      `/api/member-documents/file/${encodeURIComponent(privatePdfName)}`,
      { headers: { Authorization: `Bearer ${memberToken}` } }
    );
    expect(memberFile.status).toBe(200);
    expect(String(memberFile.headers["cache-control"] || "")).toContain("no-store");

    const memberDocView = await rawRequest(
      baseUrl,
      "GET",
      `/api/document/view?file=${encodeURIComponent(privatePdfName)}`,
      { headers: { Authorization: `Bearer ${memberToken}` } }
    );
    expect(memberDocView.status).toBe(200);

    // Legal docs remain publicly accessible
    const legalDocs = await rawRequest(baseUrl, "GET", "/api/public/documents/legal");
    expect(legalDocs.status).toBe(200);
    expect(Array.isArray(legalDocs.json)).toBe(true);
  });

  it("blocks XSS URI schemes in document fileUrl validation and admin CRUD", async () => {
    expect(isSafeDocumentFileUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeDocumentFileUrl("  JaVaScRiPt:alert(1)")).toBe(false);
    expect(isSafeDocumentFileUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeDocumentFileUrl("/api/member-documents/file/notulen.pdf")).toBe(true);
    expect(isSafeDocumentFileUrl("https://onafhankelijksteenwijkerland.nl/doc.pdf")).toBe(true);

    const adminToken = signSessionToken(mockAdmin, secret, false);
    const xssDoc = await rawRequest(baseUrl, "POST", "/api/admin/documents", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { title: "XSS Test", fileUrl: "javascript:alert(document.cookie)" },
    });
    expect(xssDoc.status).toBe(400);
  });

  it("prevents 2FA secret leakage on /api/me/newsletter, blocks silent takeover on /api/me/profile, enforces re-auth on /api/me/security/credentials, and clears cookie on deletion", async () => {
    const adminToken = signSessionToken(mockAdmin, secret, false);

    // 1. Newsletter response must NEVER leak twoFactorSecret or twoFactorRecoveryCodes
    const nlRes = await rawRequest(baseUrl, "PATCH", "/api/me/newsletter", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { newsletterSubscribed: false },
    });
    expect(nlRes.status).toBe(200);
    expect(nlRes.json?.user?.twoFactorSecret).toBeUndefined();
    expect(nlRes.json?.user?.twoFactorRecoveryCodes).toBeUndefined();

    // Unconfirmed email change on newsletter route must be blocked
    const nlEmailTakeover = await rawRequest(baseUrl, "PATCH", "/api/me/newsletter", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { email: "attacker@evil.nl" },
    });
    expect(nlEmailTakeover.status).toBe(400);

    // 2. Root admin cannot self-delete
    const deleteRoot = await rawRequest(baseUrl, "DELETE", "/api/me/account", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { currentPassword: initialPassword },
    });
    expect(deleteRoot.status).toBe(403);

    // 3. Profile route blocks password/email changes and oversized remarks
    const memberOldToken = signSessionToken(mockFullMember, secret, false);
    const pwTakeover = await rawRequest(baseUrl, "PUT", "/api/me/profile", {
      headers: { Authorization: `Bearer ${memberOldToken}` },
      body: { password: "NieuwSterkWachtwoord!2026" },
    });
    expect(pwTakeover.status).toBe(400);
    expect(pwTakeover.json?.code).toBe("REAUTH_REQUIRED");

    const hugeRemarks = await rawRequest(baseUrl, "PUT", "/api/me/profile", {
      headers: { Authorization: `Bearer ${memberOldToken}` },
      body: { remarks: "A".repeat(1500) },
    });
    expect(hugeRemarks.status).toBe(400);

    // 4. Dedicated /api/me/security/credentials requires currentPassword + >=12 char password, hashes with cost 12, and revokes old JWTs
    const badCurrentPw = await rawRequest(baseUrl, "POST", "/api/me/security/credentials", {
      headers: { Authorization: `Bearer ${memberOldToken}` },
      body: { currentPassword: "wrong", newPassword: "NieuwSterkWachtwoord!2026" },
    });
    expect(badCurrentPw.status).toBe(401);

    const shortPw = await rawRequest(baseUrl, "POST", "/api/me/security/credentials", {
      headers: { Authorization: `Bearer ${memberOldToken}` },
      body: { currentPassword: initialPassword, newPassword: "short" },
    });
    expect(shortPw.status).toBe(400);

    const credOk = await rawRequest(baseUrl, "POST", "/api/me/security/credentials", {
      headers: { Authorization: `Bearer ${memberOldToken}` },
      body: {
        currentPassword: initialPassword,
        newEmail: "lid1-nieuw@osl.nl",
        newPassword: "NieuwSterkWachtwoord!2026",
      },
    });
    expect(credOk.status).toBe(200);
    expect(typeof credOk.json?.token).toBe("string");
    expect(mockFullMember.email).toBe("lid1-nieuw@osl.nl");
    expect(mockFullMember.password.startsWith("$2a$12$") || mockFullMember.password.startsWith("$2b$12$")).toBe(true);

    // Old token must be immediately invalidated due to tokenVersion++
    const oldTokenUse = await rawRequest(baseUrl, "GET", "/api/me", {
      headers: { Authorization: `Bearer ${memberOldToken}` },
    });
    expect(oldTokenUse.status).toBe(401);
    expect(oldTokenUse.json?.code).toBe("SESSION_REVOKED");

    // 5. Account deletion requires currentPassword and clears HttpOnly session cookie
    const pendingToken = signSessionToken(mockPendingUser, secret, false);
    const delNoPw = await rawRequest(baseUrl, "DELETE", "/api/me/account", {
      headers: { Authorization: `Bearer ${pendingToken}` },
      body: {},
    });
    expect(delNoPw.status).toBe(400);

    const delOk = await rawRequest(baseUrl, "DELETE", "/api/me/account", {
      headers: { Authorization: `Bearer ${pendingToken}`, "X-Forwarded-Proto": "https" },
      body: { currentPassword: initialPassword },
    });
    expect(delOk.status).toBe(200);
    const clearCookie = Array.isArray(delOk.headers["set-cookie"])
      ? delOk.headers["set-cookie"].join("; ")
      : String(delOk.headers["set-cookie"] || "");
    expect(clearCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(clearCookie).toContain("Max-Age=0");
  });
});

describe("Security: Turnstile hostname validation, SSO revocation & CORS, Belafspraken IDOR, and Donations", () => {
  const secret = crypto.randomBytes(32).toString("hex");

  const ssoUser: any = {
    id: "sso-user-1",
    username: "sso_lid",
    email: "sso@osl.nl",
    fullName: "SSO Lid",
    role: "member",
    billingStatus: "paid",
    isActive: true,
    portalApproved: true,
    tokenVersion: 1,
  };

  const raadslidUser: any = {
    id: "u-raadslid",
    username: "raadslid1",
    email: "raadslid@osl.nl",
    fullName: "Raadslid Een",
    role: "raadslid",
    isActive: true,
    tokenVersion: 1,
  };

  const otherMemberUser: any = {
    id: "u-other-member",
    username: "ander_lid",
    email: "ander@osl.nl",
    fullName: "Ander Lid",
    role: "member",
    isActive: true,
    tokenVersion: 1,
  };

  const mockDb: any = {
    users: [ssoUser, raadslidUser, otherMemberUser],
    fractieleden: [
      {
        id: "fl-1",
        name: "Raadslid Een",
        role: "Raadslid",
        type: "Raadslid",
        imgUrl: "",
        linkedUserId: "u-raadslid",
        linkedUsername: "raadslid1",
      },
    ],
    belafspraken: [
      {
        id: "bel-secret-1",
        name: "Inwoner Privé",
        phone: "0612345678",
        email: "inwoner@example.nl",
        fractielidId: "fl-1",
        linkedUserId: "u-raadslid",
        linkedUsername: "raadslid1",
        status: "ingepland",
        createdAt: new Date().toISOString(),
      },
    ],
    donations: [
      {
        id: "don_known_123",
        amount: 25,
        donorName: "Geheime Donateur",
        donorEmail: "donateur@example.nl",
        message: "Succes!",
        status: "pending",
        stripeSessionId: "cs_live_real_exact_session_id_999999",
        createdAt: new Date().toISOString(),
      },
    ],
  };

  let baseUrl = "";
  let closeServer: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    const auth = createAuthMiddleware({
      getDb: () => mockDb,
      jwtSecret: secret,
    });

    app.use(
      createSsoRouter({
        getDb: () => mockDb,
        getSafeUserWithMembership: (u) => ({ ...u, isLid: true, membershipState: "active" }),
        requireSsoEnabled: (_req, _res, next) => next(),
        requireAuth: auth.requireAuth,
        requireAdmin: auth.requireAdmin,
        loginLimiter: (_req, _res, next) => next(),
        jwtSecret: secret,
        clearSessionCookie,
      })
    );

    app.use(
      createBelafspraakRouter({
        getDb: () => mockDb,
        saveDb: () => {},
        requireAuth: auth.requireAuth,
        requireSecretaryOrAdmin: auth.requireSecretaryOrAdmin,
        belafspraakLimiter: (_req, _res, next) => next(),
        checkAndUpdateExpiredBelafspraken: () => false,
        notifyRaadslidForBelafspraak: async () => {},
        anonymizeBelafspraakInVault: () => ({ success: true }),
        bulkAnonymizeOldBelafsprakenInVault: () => ({ anonymizedCount: 0 }),
      })
    );

    app.use(
      createDonationRouter({
        getDb: () => mockDb,
        saveDb: () => {},
        getStripe: () => null,
        resolveRequestOrigin: () => "http://127.0.0.1",
      })
    );

    const started = await startTestApp(app);
    baseUrl = started.baseUrl;
    closeServer = started.close;
  });

  afterAll(async () => {
    if (closeServer) await closeServer();
  });

  it("enforces strict domain allowlist on Turnstile/reCAPTCHA returned hostnames", () => {
    expect(isAllowedCaptchaHostname("onafhankelijksteenwijkerland.nl")).toBe(true);
    expect(isAllowedCaptchaHostname("www.onafhankelijksteenwijkerland.nl")).toBe(true);
    expect(isAllowedCaptchaHostname("radar.onafhankelijksteenwijkerland.nl")).toBe(true);
    expect(isAllowedCaptchaHostname("evil.com")).toBe(false);
    expect(isAllowedCaptchaHostname("onafhankelijksteenwijkerland.nl.evil.com")).toBe(false);
    expect(isAllowedCaptchaHostname("*.onafhankelijksteenwijkerland.nl")).toBe(false);
    expect(isAllowedCaptchaHostname("")).toBe(false);
  });

  it("revokes RS256 SSO access and refresh tokens on tokenVersion bump or account deactivation and blocks wildcard CORS on authenticated SSO routes", async () => {
    const issued = issueTokensForUser({
      user: ssoUser,
      safeUser: { ...ssoUser, isLid: true },
      clientId: "vliegverkeer-radar",
    });

    // Valid initially
    const validCheck = verifySsoOrPortalAccessToken(
      issued.access_token,
      secret,
      mockDb.users,
      (u) => u
    );
    expect(validCheck.valid).toBe(true);

    // CORS on /api/auth/userinfo must NOT return * or reflect untrusted origins
    const evilCors = await rawRequest(baseUrl, "GET", "/api/auth/userinfo", {
      headers: {
        Origin: "https://evil.example",
        Authorization: `Bearer ${issued.access_token}`,
      },
    });
    expect(evilCors.headers["access-control-allow-origin"]).toBeUndefined();

    // Allowlisted first-party SSO origin IS reflected
    const goodCors = await rawRequest(baseUrl, "GET", "/api/auth/userinfo", {
      headers: {
        Origin: "https://radar.onafhankelijksteenwijkerland.nl",
        Authorization: `Bearer ${issued.access_token}`,
      },
    });
    expect(goodCors.status).toBe(200);
    expect(goodCors.headers["access-control-allow-origin"]).toBe(
      "https://radar.onafhankelijksteenwijkerland.nl"
    );

    // Public JWKS still permits wildcard CORS
    const jwksRes = await rawRequest(baseUrl, "GET", "/.well-known/jwks.json", {
      headers: { Origin: "https://any.example" },
    });
    expect(jwksRes.status).toBe(200);
    expect(jwksRes.headers["access-control-allow-origin"]).toBe("*");

    // Bumping tokenVersion immediately invalidates BOTH RS256 access token and refresh_token grant
    ssoUser.tokenVersion = 2;
    const revokedAccess = verifySsoOrPortalAccessToken(
      issued.access_token,
      secret,
      mockDb.users,
      (u) => u
    );
    expect(revokedAccess.valid).toBe(false);

    const revokedRefresh = await rawRequest(baseUrl, "POST", "/api/auth/token", {
      body: { grant_type: "refresh_token", refresh_token: issued.refresh_token },
    });
    expect(revokedRefresh.status).toBe(401);

    // Issuing a fresh token at tv=2 works, then deactivating user immediately revokes refresh_token
    const freshIssued = issueTokensForUser({
      user: ssoUser,
      safeUser: { ...ssoUser, isLid: true },
      clientId: "vliegverkeer-radar",
    });
    ssoUser.isActive = false;
    const inactiveRefresh = await rawRequest(baseUrl, "POST", "/api/auth/token", {
      body: { grant_type: "refresh_token", refresh_token: freshIssued.refresh_token },
    });
    expect(inactiveRefresh.status).toBe(401);

    // Restore state
    ssoUser.isActive = true;
    ssoUser.tokenVersion = 1;
  });

  it("blocks IDOR on PATCH /api/belafspraken/:id/status and hides internal linkedUsername on /api/belafspraken/personen", async () => {
    const personenRes = await rawRequest(baseUrl, "GET", "/api/belafspraken/personen");
    expect(personenRes.status).toBe(200);
    expect(personenRes.json[0].linkedUsername).toBeUndefined();
    expect(personenRes.json[0].linkedUserId).toBeUndefined();

    // Unrelated authenticated member must receive 403 (IDOR blocked)
    const otherToken = signSessionToken(otherMemberUser, secret, false);
    const idorRes = await rawRequest(baseUrl, "PATCH", "/api/belafspraken/bel-secret-1/status", {
      headers: { Authorization: `Bearer ${otherToken}` },
      body: { status: "afgehandeld", notitie: "Gehackt" },
    });
    expect(idorRes.status).toBe(403);
    expect(mockDb.belafspraken[0].status).toBe("ingepland");

    // Assigned raadslid CAN update own appointment status
    const raadslidToken = signSessionToken(raadslidUser, secret, false);
    const ownerRes = await rawRequest(baseUrl, "PATCH", "/api/belafspraken/bel-secret-1/status", {
      headers: { Authorization: `Bearer ${raadslidToken}` },
      body: { status: "afgehandeld" },
    });
    expect(ownerRes.status).toBe(200);
    expect(mockDb.belafspraken[0].status).toBe("afgehandeld");
  });

  it("blocks CF-Ray/CF-Connecting-IP spoofing from non-Cloudflare peers and accepts verified Cloudflare edge hops", () => {
    expect(isCloudflareProxyIp("173.245.48.10")).toBe(true);
    expect(isCloudflareProxyIp("203.0.113.55")).toBe(false);

    // Direct attacker spoofing CF-Ray + CF-Connecting-IP via Nginx must NOT spoof IP
    const spoofedViaNginx: any = {
      headers: {
        "cf-ray": "fake-ray-123",
        "cf-connecting-ip": "1.2.3.4",
        "x-real-ip": "203.0.113.55",
      },
      socket: { remoteAddress: "::ffff:127.0.0.1" },
      ip: "203.0.113.55",
    };
    expect(getClientIp(spoofedViaNginx)).toBe("203.0.113.55");

    // Authentic Cloudflare Edge -> Nginx -> Node hop trusts CF-Connecting-IP
    const validViaCloudflare: any = {
      headers: {
        "cf-ray": "8c1234567890abcd-AMS",
        "cf-connecting-ip": "198.51.100.42",
        "x-real-ip": "173.245.48.10",
      },
      socket: { remoteAddress: "127.0.0.1" },
      ip: "173.245.48.10",
    };
    expect(getClientIp(validViaCloudflare)).toBe("198.51.100.42");
  });

  it("blocks javascript:/data: navigation URLs and excludes apex/www from trusted cross-origin embeds", () => {
    expect(sanitizeNavigationUrl("javascript:alert(1)")).toBeUndefined();
    expect(sanitizeNavigationUrl("data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(sanitizeNavigationUrl("//evil.example/payload")).toBeUndefined();
    expect(sanitizeNavigationUrl("https://onafhankelijksteenwijkerland.nl/nieuws")).toBe(
      "https://onafhankelijksteenwijkerland.nl/nieuws"
    );
    expect(sanitizeNavigationUrl("/api/dataproduct/view?file=%2Fuploads%2Ftest.html")).toBe(
      "/api/dataproduct/view?file=%2Fuploads%2Ftest.html"
    );

    expect(isTrustedCrossOriginEmbed("https://brandstofprijs.onafhankelijksteenwijkerland.nl/?embed=true")).toBe(true);
    expect(isTrustedCrossOriginEmbed("https://www.onafhankelijksteenwijkerland.nl/")).toBe(false);
    expect(isTrustedCrossOriginEmbed("https://onafhankelijksteenwijkerland.nl/")).toBe(false);
    expect(isTrustedCrossOriginEmbed("https://unlisted.onafhankelijksteenwijkerland.nl/")).toBe(false);
    expect(isTrustedCrossOriginEmbed("/api/dataproduct/view?file=%2Fuploads%2Ftest.html")).toBe(false);
  });

  it("enforces refresh-token rotation and rejects client_id mismatch on /api/auth/token", async () => {
    const issued = issueTokensForUser({
      user: ssoUser,
      safeUser: { ...ssoUser, isLid: true },
      clientId: "brandstofprijs",
    });

    // Mismatched client_id must fail with 400
    const mismatchRes = await rawRequest(baseUrl, "POST", "/api/auth/token", {
      body: {
        grant_type: "refresh_token",
        refresh_token: issued.refresh_token,
        client_id: "vliegverkeer-radar",
      },
    });
    expect(mismatchRes.status).toBe(400);

    // Valid rotation succeeds and returns a fresh refresh_token
    const rotated = await rawRequest(baseUrl, "POST", "/api/auth/token", {
      body: {
        grant_type: "refresh_token",
        refresh_token: issued.refresh_token,
        client_id: "brandstofprijs",
      },
    });
    expect(rotated.status).toBe(200);
    expect(rotated.json?.refresh_token).toBeTruthy();
    expect(rotated.json?.refresh_token).not.toBe(issued.refresh_token);

    // Replaying the old rotated refresh_token must be rejected (401)
    const replay = await rawRequest(baseUrl, "POST", "/api/auth/token", {
      body: {
        grant_type: "refresh_token",
        refresh_token: issued.refresh_token,
        client_id: "brandstofprijs",
      },
    });
    expect(replay.status).toBe(401);
  });

  it("validates belafspraak datum/tijd formats cleanly without HTTP 500 crashes", async () => {
    const adminToken = signSessionToken(
      { id: "admin-bel-1", username: "secretaris", role: "secretaris", isActive: true, tokenVersion: 1 },
      secret,
      false
    );
    mockDb.users.push({
      id: "admin-bel-1",
      username: "secretaris",
      role: "secretaris",
      isActive: true,
      tokenVersion: 1,
    });

    const badDateRes = await rawRequest(baseUrl, "PATCH", "/api/admin/belafspraken/bel-secret-1", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { datum: "niet-een-datum", startTijd: "99:99" },
    });
    expect(badDateRes.status).toBe(400);
  });

  it("blocks substring sessionId spoofing, requires anti-spam, and enforces AVG Art. 9 opt-in on donations", async () => {
    // Substring attack trying to match donation ID via sim_don_session_<id> must return 404
    const spoofRes = await rawRequest(
      baseUrl,
      "GET",
      "/api/donations/verify-session?sessionId=sim_don_session_don_known_123"
    );
    expect(spoofRes.status).toBe(404);
    expect(mockDb.donations[0].status).toBe("pending");

    // Checkout without anti-spam token must be rejected
    const noCaptchaRes = await rawRequest(baseUrl, "POST", "/api/donations/create-checkout-session", {
      body: {
        amount: 15,
        donorName: "Bot Gever",
        agreedToTerms: true,
      },
    });
    expect(noCaptchaRes.status).toBe(403);

    // Solve a real built-in PoW challenge for loopback client IP
    const solvePowToken = () => {
      const challenge = issueBuiltinChallenge("127.0.0.1");
      const payload = JSON.parse(Buffer.from(challenge.split(".")[0], "base64url").toString("utf8"));
      const prefix = "0".repeat(payload.diff);
      let solution = 0;
      while (true) {
        const digest = crypto.createHash("sha256").update(`${challenge}:${solution}`).digest("hex");
        if (digest.startsWith(prefix)) {
          return `bw:1:${challenge}:${solution}`;
        }
        solution += 1;
      }
    };

    // Donation WITHOUT publishPublicly stays anonymous in public responses (AVG Art. 9)
    const createAnonRes = await rawRequest(baseUrl, "POST", "/api/donations/create-checkout-session", {
      body: {
        amount: 15,
        donorName: "Geheime Gever",
        donorEmail: "privemail@example.nl",
        message: "Steunbericht privé",
        agreedToTerms: true,
        captchaToken: solvePowToken(),
        formStartedAt: Date.now() - 5000,
      },
    });
    expect(createAnonRes.status).toBe(200);
    expect(String(createAnonRes.json?.sessionId)).toMatch(/^sim_don_[a-f0-9]{32}$/);

    const verifyAnonRes = await rawRequest(
      baseUrl,
      "GET",
      `/api/donations/verify-session?sessionId=${encodeURIComponent(createAnonRes.json.sessionId)}`
    );
    expect(verifyAnonRes.status).toBe(200);
    expect(verifyAnonRes.json?.success).toBe(true);
    expect(verifyAnonRes.json?.donation?.donorEmail).toBeUndefined();
    expect(verifyAnonRes.json?.donation?.donorName).toBe("Anoniem");
    expect(verifyAnonRes.json?.donation?.message).toBeNull();

    // Donation WITH explicit publishPublicly: true displays name & message publicly
    const createPublicRes = await rawRequest(baseUrl, "POST", "/api/donations/create-checkout-session", {
      body: {
        amount: 25,
        donorName: "Openbare Gever",
        donorEmail: "public@example.nl",
        message: "Succes met de verkiezingen!",
        publishPublicly: true,
        agreedToTerms: true,
        captchaToken: solvePowToken(),
        formStartedAt: Date.now() - 5000,
      },
    });
    expect(createPublicRes.status).toBe(200);

    const verifyPublicRes = await rawRequest(
      baseUrl,
      "GET",
      `/api/donations/verify-session?sessionId=${encodeURIComponent(createPublicRes.json.sessionId)}`
    );
    expect(verifyPublicRes.status).toBe(200);
    expect(verifyPublicRes.json?.donation?.donorName).toBe("Openbare Gever");
    expect(verifyPublicRes.json?.donation?.message).toBe("Succes met de verkiezingen!");

    const listRes = await rawRequest(baseUrl, "GET", "/api/donations");
    expect(listRes.status).toBe(200);
    const anonEntry = listRes.json.donations.find((d: any) => d.id === createAnonRes.json.donationId);
    const publicEntry = listRes.json.donations.find((d: any) => d.id === createPublicRes.json.donationId);
    expect(anonEntry?.donorName).toBe("Anoniem");
    expect(anonEntry?.message).toBeNull();
    expect(publicEntry?.donorName).toBe("Openbare Gever");
    expect(publicEntry?.message).toBe("Succes met de verkiezingen!");
  });
});

describe("Security: Full 18-Router Auth/RBAC Route-Table Guardrail & Ticket/Federation/Council IDOR Hardening", () => {
  const testJwtSecret = crypto.randomBytes(32).toString("hex");
  const partnerSecret = crypto.randomBytes(24).toString("hex");
  const prevPartnerSitesEnv = process.env.PARTNER_SITES_JSON;
  const prevPartnerSecretEnv = process.env.PARTNER_FEDERATION_SECRET;

  const adminUser: any = {
    id: "rt-admin-1",
    username: "rt_admin",
    email: "admin@osl.nl",
    fullName: "Route Test Admin",
    role: "admin",
    isActive: true,
    isFullMember: true,
    isLid: true,
    billingStatus: "exempt",
    tokenVersion: 1,
  };

  const councilUser: any = {
    id: "rt-raadslid-1",
    username: "rt_raadslid",
    email: "raadslid@osl.nl",
    fullName: "Route Test Raadslid",
    role: "raadslid",
    isActive: true,
    isFullMember: true,
    isLid: true,
    billingStatus: "paid",
    tokenVersion: 1,
  };

  const memberA: any = {
    id: "rt-member-a",
    username: "jan_lid",
    email: "jan.a@osl.nl",
    fullName: "Jan Lid A",
    role: "member",
    isActive: true,
    isFullMember: true,
    isLid: true,
    billingStatus: "paid",
    tokenVersion: 1,
  };

  const memberB: any = {
    id: "rt-member-b",
    username: "piet_lid",
    email: "piet.b@osl.nl",
    fullName: "Piet Lid B",
    role: "member",
    isActive: true,
    isFullMember: true,
    isLid: true,
    billingStatus: "paid",
    tokenVersion: 1,
  };

  const memberReusedUsername: any = {
    id: "rt-member-reused-id",
    username: "jan_lid",
    email: "nieuwe.jan@osl.nl",
    fullName: "Nieuwe Jan (hergebruikte gebruikersnaam)",
    role: "member",
    isActive: true,
    isFullMember: true,
    isLid: true,
    billingStatus: "paid",
    tokenVersion: 1,
  };

  const mockDb: any = {
    users: [adminUser, councilUser, memberA, memberB, memberReusedUsername],
    events: [
      {
        id: "evt-local-private",
        title: "Lokale OSL Ledenbijeenkomst",
        date: "2027-05-15",
        startTime: "19:30",
        endTime: "21:30",
        address: "Markt 1, 8331 Steenwijk",
        isPublic: true,
        isPublished: true,
        shareWithPartners: false,
        attendees: ["rt-member-a"],
      },
      {
        id: "evt-shared-partner",
        title: "Gezamenlijke Partner Bijeenkomst",
        date: "2027-06-20",
        startTime: "20:00",
        address: "Kerkplein 5, 8331 Steenwijk",
        isPublic: true,
        isPublished: true,
        shareWithPartners: true,
        attendees: [],
      },
    ],
    eventTickets: [
      {
        id: "internal-ticket-id-guest-1",
        ticketCode: "OSL-AB12CD34",
        eventId: "evt-local-private",
        userId: null,
        fullName: "Gert Gast",
        email: "gert.gast@example.nl",
        phone: "0612345678",
        isMember: false,
        registeredAt: new Date().toISOString(),
        price: 0,
        paid: true,
        status: "active",
        stripeSessionId: "cs_live_secret_session_should_not_leak",
      },
      {
        id: "internal-ticket-id-member-1",
        ticketCode: "OSL-MEM98765",
        eventId: "evt-local-private",
        userId: "rt-member-a",
        fullName: "Jan Lid A",
        email: "jan.a@osl.nl",
        phone: "0687654321",
        isMember: true,
        registeredAt: new Date().toISOString(),
        price: 0,
        paid: true,
        status: "active",
      },
    ],
    councilAgendaTopics: [
      {
        id: "topic-idor-1",
        title: "Woningbouw Steenwijk-West",
        status: "open",
        isArchived: false,
        notes: [
          {
            id: "fb-1",
            author: "Jan Lid A",
            authorName: "Jan Lid A",
            authorUsername: "jan_lid",
            authorUserId: "rt-member-a",
            note: "Belangrijk punt over betaalbaarheid.",
            source: "ledenfeedback",
            createdAt: new Date().toISOString(),
          },
        ],
      },
    ],
    fractieleden: [],
    news: [],
    videos: [],
    podcasts: [],
    documents: [],
    donations: [],
    belafspraken: [],
    stellingen: [],
    wijken: [],
    speerpunten: [],
    faqs: [],
    vacatures: [],
    stemgedrag: [],
  };

  let app: express.Application;
  let auth: ReturnType<typeof createAuthMiddleware>;
  let baseUrl = "";
  let closeServer: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    process.env.PARTNER_FEDERATION_SECRET = partnerSecret;
    process.env.PARTNER_SITES_JSON = JSON.stringify([
      {
        id: "partner-test-site",
        name: "Partner Test",
        url: "https://partner.onafhankelijksteenwijkerland.nl",
        secret: partnerSecret,
      },
    ]);

    app = express();
    app.use(
      express.json({
        verify: (req: any, _res, buf) => {
          req.rawBody = buf;
        },
      })
    );

    auth = createAuthMiddleware({
      getDb: () => mockDb,
      jwtSecret: testJwtSecret,
    });

    const noopMiddleware: express.RequestHandler = (_req, _res, next) => next();
    const dummyMulter: any = {
      single: () => noopMiddleware,
      array: () => noopMiddleware,
      fields: () => noopMiddleware,
      any: () => noopMiddleware,
    };

    let cacheCleared: string | null = null;
    let systemSynced: string | null = null;

    const testCtx: ServerRouteContext = {
      getDb: () => mockDb,
      saveDb: () => {},
      jwtSecret: testJwtSecret,
      dbFile: path.join(process.cwd(), "database.sqlite"),
      appDir: process.cwd(),
      getSafeSharp: async () => null,
      getStripe: () => null,
      resolveRequestOrigin: () => "http://127.0.0.1",
      sendTransactionalEmail: async () => ({ success: true }),
      sendEmailViaSMTP: async () => ({ success: true }),
      execPromise: async () => ({ stdout: "", stderr: "" }),
      upload: dummyMulter,
      privateDocumentUpload: dummyMulter,
      uploadDossierDocs: dummyMulter,
      uploadDossierThumbnail: dummyMulter,
      uploadResearchFile: dummyMulter,
      uploadChunkMulter: dummyMulter,
      syncFileAcrossUploadDirs: () => {},
      mirrorUploadToDist: () => {},
      uploadsPath: path.join(process.cwd(), "public", "uploads"),
      distUploadsPath: path.join(process.cwd(), "dist", "uploads"),
      staticUploadsOptions: {},
      dataproductSandboxCsp: "sandbox allow-scripts; default-src 'none'",
      requireAuth: auth.requireAuth,
      requireAdmin: auth.requireAdmin,
      requireTreasurerOrAdmin: auth.requireTreasurerOrAdmin,
      requireSecretaryOrAdmin: auth.requireSecretaryOrAdmin,
      requireChairmanOrAdmin: auth.requireChairmanOrAdmin,
      requireBoardOrAdmin: auth.requireBoardOrAdmin,
      requireVolunteerOrAdmin: auth.requireVolunteerOrAdmin,
      requireKeyUserOrAdmin: auth.requireKeyUserOrAdmin,
      requireCouncilOrAdmin: auth.requireCouncilOrAdmin,
      optionalAuth: auth.optionalAuth,
      requirePodcastsEnabled: noopMiddleware,
      requireNewsletterEnabled: noopMiddleware,
      requireSsoEnabled: noopMiddleware,
      requireCouncilAuditEnabled: noopMiddleware,
      realIpKeyGenerator: () => "127.0.0.1",
      captchaChallengeLimiter: noopMiddleware,
      belafspraakLimiter: noopMiddleware,
      contactLimiter: noopMiddleware,
      articleErrorLimiter: noopMiddleware,
      loginLimiter: noopMiddleware,
      forgotPasswordLimiter: noopMiddleware,
      registerLimiter: noopMiddleware,
      newsletterLimiter: noopMiddleware,
      computeMembershipDetails: (u) => ({
        isFullMember: Boolean(u?.isFullMember),
        isLid: Boolean(u?.isLid),
        membershipState: u?.isFullMember ? "active" : "unpaid",
        hoursRemaining24h: 0,
        activatedAt: null,
        membershipNotice: "",
      }),
      getSafeUserWithMembership: (u) => ({
        id: u.id,
        username: u.username,
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        isFullMember: Boolean(u.isFullMember),
        isLid: Boolean(u.isLid),
      }),
      getUnsubscribeToken: (email) =>
        crypto.createHash("sha256").update(email.toLowerCase() + testJwtSecret).digest("hex").slice(0, 24),
      getActiveNewsletterRecipients: () => [],
      extractCity: () => "Steenwijk",
      checkAndUpdateExpiredBelafspraken: () => false,
      getLastCacheClearedTime: () => cacheCleared,
      setLastCacheClearedTime: (ts) => {
        cacheCleared = ts;
      },
      getLastSystemSyncTime: () => systemSynced,
      setLastSystemSyncTime: (ts) => {
        systemSynced = ts;
      },
    };

    registerAllDomainRoutes(app, testCtx);

    const started = await startTestApp(app);
    baseUrl = started.baseUrl;
    closeServer = started.close;
  });

  afterAll(async () => {
    if (prevPartnerSitesEnv === undefined) {
      delete process.env.PARTNER_SITES_JSON;
    } else {
      process.env.PARTNER_SITES_JSON = prevPartnerSitesEnv;
    }
    if (prevPartnerSecretEnv === undefined) {
      delete process.env.PARTNER_FEDERATION_SECRET;
    } else {
      process.env.PARTNER_FEDERATION_SECRET = prevPartnerSecretEnv;
    }
    if (closeServer) await closeServer();
  });

  /**
   * Recursively extracts every mounted Express route (method, path, handler functions)
   * across all 18 domain routers so we can enforce zero-drift authentication & RBAC invariants.
   */
  function collectRegisteredRoutes(expressApp: express.Application) {
    const routes: Array<{ method: string; path: string; handlers: express.RequestHandler[] }> = [];
    const rootStack = ((expressApp as any).router?.stack || (expressApp as any)._router?.stack || []) as any[];

    const walk = (stack: any[]) => {
      for (const layer of stack) {
        if (layer?.route?.path) {
          const methods = Object.keys(layer.route.methods || {}).filter((m) => layer.route.methods[m]);
          const handlers = (layer.route.stack || []).map((s: any) => s.handle).filter(Boolean);
          for (const method of methods) {
            routes.push({
              method: method.toUpperCase(),
              path: String(layer.route.path),
              handlers,
            });
          }
        } else if (layer?.handle?.stack && Array.isArray(layer.handle.stack)) {
          walk(layer.handle.stack);
        }
      }
    };

    walk(rootStack);
    return routes;
  }

  it("enforces requireAuth + privileged role middleware on EVERY admin, board, treasurer, secretary, chairman, portal, and /api/me route across all 18 routers", () => {
    const routes = collectRegisteredRoutes(app);
    // Sanity check: all 18 domain routers mounted (hundreds of endpoints)
    expect(routes.length).toBeGreaterThan(250);

    const privilegedRoleMiddlewares = new Set<express.RequestHandler>([
      auth.requireAdmin,
      auth.requireTreasurerOrAdmin,
      auth.requireSecretaryOrAdmin,
      auth.requireChairmanOrAdmin,
      auth.requireBoardOrAdmin,
      auth.requireVolunteerOrAdmin,
      auth.requireKeyUserOrAdmin,
      auth.requireCouncilOrAdmin,
    ]);

    const missingAuth: string[] = [];
    const missingRole: string[] = [];

    for (const r of routes) {
      const p = r.path;
      const isMeRoute = p === "/api/me" || p.startsWith("/api/me/");
      const isPrivilegedPrefix =
        p.startsWith("/api/admin/") ||
        p.startsWith("/api/treasurer/") ||
        p.startsWith("/api/secretary/") ||
        p.startsWith("/api/chairman/") ||
        p.startsWith("/api/bestuur/") ||
        p.startsWith("/api/portal/");

      if (isMeRoute || isPrivilegedPrefix) {
        if (!r.handlers.includes(auth.requireAuth)) {
          missingAuth.push(`${r.method} ${p}`);
        }
      }

      // Privileged management prefixes MUST also enforce a role middleware (never bare requireAuth)
      // Exception: /api/portal/pending-approvals and /api/portal/pending-approvals/:id/* already enforce requireBoardOrAdmin;
      // /api/bestuur/documents* has public-viewable organization docs or secretary/admin write routes.
      const isStrictlyRoleProtected =
        p.startsWith("/api/admin/") ||
        p.startsWith("/api/treasurer/") ||
        p.startsWith("/api/secretary/") ||
        p.startsWith("/api/chairman/") ||
        p.startsWith("/api/portal/");

      if (isStrictlyRoleProtected) {
        const hasRoleGuard = r.handlers.some((h) => privilegedRoleMiddlewares.has(h));
        if (!hasRoleGuard) {
          missingRole.push(`${r.method} ${p}`);
        }
      }
    }

    expect(missingAuth).toEqual([]);
    expect(missingRole).toEqual([]);
  });

  it("hardens ticket lookup (PII masking, ticketCode-only, cross-member 403) and ticket cancellation (HMAC token / email confirmation / owner session)", async () => {
    const guestTicket = mockDb.eventTickets[0];
    const memberTicket = mockDb.eventTickets[1];
    const guestToken = createTicketAccessToken(guestTicket, testJwtSecret);
    const memberAToken = signSessionToken(memberA, testJwtSecret, false);
    const memberBToken = signSessionToken(memberB, testJwtSecret, false);

    // Helper unit assertions
    expect(verifyTicketAccessToken(guestTicket, guestToken, testJwtSecret)).toBe(true);
    expect(verifyTicketAccessToken(guestTicket, "tampered-token", testJwtSecret)).toBe(false);
    expect(maskEmailForPublicTicket("gert.gast@example.nl")).toMatch(/^ge\*+@example\.nl$/);
    expect(maskPhoneForPublicTicket("0612345678")).toMatch(/^\*+5678$/);

    // 1. Lookup by internal ticket.id must be rejected (404)
    const byInternalId = await rawRequest(baseUrl, "GET", `/api/tickets/${guestTicket.id}`);
    expect(byInternalId.status).toBe(404);

    // 2. Unauthenticated GET by ticketCode without HMAC token masks PII and omits internal IDs
    const unauthGuest = await rawRequest(baseUrl, "GET", `/api/tickets/${guestTicket.ticketCode}`);
    expect(unauthGuest.status).toBe(200);
    expect(unauthGuest.json?.isAuthorizedHolder).toBe(false);
    expect(unauthGuest.json?.requiresEmailVerificationForCancel).toBe(true);
    expect(unauthGuest.json?.email).not.toBe(guestTicket.email);
    expect(unauthGuest.json?.email).toContain("***");
    expect(unauthGuest.json?.phone).not.toBe(guestTicket.phone);
    expect(unauthGuest.json?.stripeSessionId).toBeUndefined();
    expect(unauthGuest.json?.userId).toBeUndefined();

    // 3. GET with valid HMAC token reveals full guest ticket details
    const verifiedGuest = await rawRequest(
      baseUrl,
      "GET",
      `/api/tickets/${guestTicket.ticketCode}?token=${encodeURIComponent(guestToken)}`
    );
    expect(verifiedGuest.status).toBe(200);
    expect(verifiedGuest.json?.isAuthorizedHolder).toBe(true);
    expect(verifiedGuest.json?.requiresEmailVerificationForCancel).toBe(false);
    expect(verifiedGuest.json?.email).toBe(guestTicket.email);

    // 4. Member B trying to view Member A's member ticket must receive 403
    const crossMemberView = await rawRequest(baseUrl, "GET", `/api/tickets/${memberTicket.ticketCode}`, {
      headers: { Authorization: `Bearer ${memberBToken}` },
    });
    expect(crossMemberView.status).toBe(403);

    // 5. Member B trying to cancel Member A's ticket (even with guessed email) must receive 403
    const crossMemberCancel = await rawRequest(
      baseUrl,
      "POST",
      `/api/tickets/${memberTicket.ticketCode}/cancel`,
      {
        headers: { Authorization: `Bearer ${memberBToken}` },
        body: { confirmEmail: memberA.email, reason: "IDOR poging" },
      }
    );
    expect(crossMemberCancel.status).toBe(403);
    expect(memberTicket.status).toBe("active");

    // 6. Unauthenticated cancel on guest ticket without token/confirmEmail must receive 403 + requiresVerification
    const unauthCancel = await rawRequest(baseUrl, "POST", `/api/tickets/${guestTicket.ticketCode}/cancel`, {
      body: { reason: "Zonder verificatie" },
    });
    expect(unauthCancel.status).toBe(403);
    expect(unauthCancel.json?.requiresVerification).toBe(true);
    expect(guestTicket.status).toBe("active");

    // 7. Cancel with WRONG confirmEmail returns 403
    const wrongEmailCancel = await rawRequest(
      baseUrl,
      "POST",
      `/api/tickets/${guestTicket.ticketCode}/cancel`,
      {
        body: { confirmEmail: "fout@example.nl" },
      }
    );
    expect(wrongEmailCancel.status).toBe(403);
    expect(guestTicket.status).toBe("active");

    // 8. Cancel with valid HMAC token succeeds
    const validTokenCancel = await rawRequest(
      baseUrl,
      "POST",
      `/api/tickets/${guestTicket.ticketCode}/cancel`,
      {
        body: { token: guestToken, reason: "Verhinderd" },
      }
    );
    expect(validTokenCancel.status).toBe(200);
    expect(guestTicket.status).toBe("cancelled");

    // Reset guest ticket & confirm guest cancellation also works with matching confirmEmail
    guestTicket.status = "active";
    const emailConfirmCancel = await rawRequest(
      baseUrl,
      "POST",
      `/api/tickets/${guestTicket.ticketCode}/cancel`,
      {
        body: { confirmEmail: "GERT.GAST@EXAMPLE.NL", reason: "Bevestigd via e-mail" },
      }
    );
    expect(emailConfirmCancel.status).toBe(200);
    expect(guestTicket.status).toBe("cancelled");

    // 9. Member A cancelling own member ticket while logged in succeeds
    const ownerCancel = await rawRequest(baseUrl, "POST", `/api/tickets/${memberTicket.ticketCode}/cancel`, {
      headers: { Authorization: `Bearer ${memberAToken}` },
      body: { reason: "Eigen afmelding" },
    });
    expect(ownerCancel.status).toBe(200);
    expect(memberTicket.status).toBe("cancelled");

    // Restore ticket statuses
    guestTicket.status = "active";
    memberTicket.status = "active";

    // Direct helper check: logged-in different member cannot use email confirmation on another user's ticket
    const authEval = evaluateTicketAuthorization({
      ticket: memberTicket,
      reqUser: memberB,
      confirmEmail: memberA.email,
      secret: testJwtSecret,
      allowEmailConfirmation: true,
    });
    expect(authEval.authorized).toBe(false);
  });

  it("blocks partner federation from scanning or cancelling non-shared local tickets even with valid HMAC signature", async () => {
    const guestTicket = mockDb.eventTickets[0]; // belongs to evt-local-private (shareWithPartners: false)
    const scanPath = `/api/federation/tickets/${guestTicket.ticketCode}/scan-decision`;
    const scanBody = JSON.stringify({
      decision: "approve",
      scannedBy: "Partner Scanner",
      scannerSiteName: "Partner Test",
    });
    const scanSig = signFederationRequest({
      method: "POST",
      path: scanPath,
      bodyString: scanBody,
      secret: partnerSecret,
    });

    const scanRes = await rawRequest(baseUrl, "POST", scanPath, {
      headers: {
        "x-partner-id": "partner-test-site",
        "x-partner-timestamp": scanSig.timestamp,
        "x-partner-signature": scanSig.signature,
      },
      body: JSON.parse(scanBody),
    });
    expect(scanRes.status).toBe(404);
    expect(guestTicket.checkedIn).toBeUndefined();

    const cancelPath = "/api/federation/tickets/cancel";
    const cancelBody = JSON.stringify({
      ticketCode: guestTicket.ticketCode,
      reason: "Partner remote cancel attempt",
    });
    const cancelSig = signFederationRequest({
      method: "POST",
      path: cancelPath,
      bodyString: cancelBody,
      secret: partnerSecret,
    });

    const cancelRes = await rawRequest(baseUrl, "POST", cancelPath, {
      headers: {
        "x-partner-id": "partner-test-site",
        "x-partner-timestamp": cancelSig.timestamp,
        "x-partner-signature": cancelSig.signature,
      },
      body: JSON.parse(cancelBody),
    });
    expect(cancelRes.status).toBe(404);
    expect(guestTicket.status).toBe("active");
  });

  it("enforces council/admin role on internal council diagnostic routes and blocks username-reuse IDOR on member feedback", async () => {
    const memberToken = signSessionToken(memberA, testJwtSecret, false);
    const reusedUsernameToken = signSessionToken(memberReusedUsername, testJwtSecret, false);
    const raadslidToken = signSessionToken(councilUser, testJwtSecret, false);

    const internalCouncilEndpoints = [
      "/api/council/filesystem-scan-status",
      "/api/council/dossiers/missing-files",
      "/api/council/missing-documents",
      "/api/council/metadata/unprocessed.csv",
      "/api/council/classification-log/download",
      "/api/council/catalog/all-documents",
      "/api/council/metadata.csv",
      "/api/council/metadata/download",
    ];

    for (const ep of internalCouncilEndpoints) {
      const unauthRes = await rawRequest(baseUrl, "GET", ep);
      expect(unauthRes.status).toBe(401);

      const memberRes = await rawRequest(baseUrl, "GET", ep, {
        headers: { Authorization: `Bearer ${memberToken}` },
      });
      expect(memberRes.status).toBe(403);
    }

    // Raadslid IS permitted on filesystem-scan-status
    const raadslidScan = await rawRequest(baseUrl, "GET", "/api/council/filesystem-scan-status", {
      headers: { Authorization: `Bearer ${raadslidToken}` },
    });
    expect(raadslidScan.status).toBe(200);

    // Different user who later received the same username "jan_lid" MUST NOT see memberA's private feedback
    const reusedMemberTopics = await rawRequest(baseUrl, "GET", "/api/council/member-topics", {
      headers: { Authorization: `Bearer ${reusedUsernameToken}` },
    });
    expect(reusedMemberTopics.status).toBe(200);
    const reusedTopic = (reusedMemberTopics.json?.topics || []).find(
      (t: any) => t.id === "topic-idor-1"
    );
    expect(reusedTopic).toBeTruthy();
    expect(reusedTopic.myFeedback || []).toEqual([]);
    expect(reusedMemberTopics.json?.myContributions || []).toEqual([]);

    // Original author (matching immutable authorUserId) DOES see own feedback
    const ownerMemberTopics = await rawRequest(baseUrl, "GET", "/api/council/member-topics", {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(ownerMemberTopics.status).toBe(200);
    const ownerTopic = (ownerMemberTopics.json?.topics || []).find(
      (t: any) => t.id === "topic-idor-1"
    );
    expect(ownerTopic).toBeTruthy();
    expect((ownerTopic.myFeedback || []).map((n: any) => n.id)).toEqual(["fb-1"]);
    expect((ownerMemberTopics.json?.myContributions || []).map((n: any) => n.id)).toEqual(["fb-1"]);
  });
});

describe("Security: Hardening Suite — Magic-Byte Uploads, Signed QR, Push IDOR, Federation Replay, ZIP & Vault Rotation", () => {
  it("blocks SVG/HTML and spoofed polyglot payloads in public uploads while allowing real images, PDFs, and sandboxed dataproducts", () => {
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf-8");
    const htmlBuf = Buffer.from("<!DOCTYPE html><html><body><script>alert(1)</script></body></html>", "utf-8");
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const pdfBuf = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n", "utf-8");

    expect(validateUploadedFileBuffer(svgBuf, "logo.svg", "image").valid).toBe(false);
    expect(validateUploadedFileBuffer(svgBuf, "spoofed.jpg", "image").valid).toBe(false);
    expect(validateUploadedFileBuffer(htmlBuf, "page.html", "document").valid).toBe(false);
    expect(validateUploadedFileBuffer(htmlBuf, "spoofed.pdf", "document").valid).toBe(false);
    expect(validateUploadedFileBuffer(svgBuf, "spoofed.txt", "any-safe").valid).toBe(false);

    expect(validateUploadedFileBuffer(pngBuf, "foto.png", "image").valid).toBe(true);
    expect(validateUploadedFileBuffer(pdfBuf, "raadsvoorstel.pdf", "document").valid).toBe(true);
    expect(validateUploadedFileBuffer(htmlBuf, "kaart.html", "dataproduct").valid).toBe(true);
    expect(validateUploadedFileBuffer(Buffer.from([0x00, 0x01, 0x02]), "kaart.html", "dataproduct").valid).toBe(false);
  });

  it("generates high-entropy ticket codes and enforces HMAC-signed QR verification", () => {
    const secret = "test-qr-signing-secret-2026-strong";
    const randomPart = generateCryptoTicketCode();
    expect(randomPart).toMatch(/^[A-F0-9]{10}$/);
    const code = `OSL-LID-${randomPart}`;
    const ticketA = { id: "tkt-a", ticketCode: code, email: "lid@osl.nl" };
    const ticketB = { id: "tkt-b", ticketCode: "OSL-LID-DEADBEEF00", email: "ander@osl.nl" };

    const signedUrl = buildSignedTicketQrUrl("https://onafhankelijksteenwijkerland.nl", ticketA, secret);
    const parsed = new URL(signedUrl);
    const token = parsed.searchParams.get("token") || "";
    expect(token.length).toBeGreaterThanOrEqual(24);

    expect(verifyTicketQrSignature(ticketA, token, secret)).toBe(true);
    expect(verifyTicketQrSignature(ticketA, signedUrl, secret)).toBe(true);
    expect(verifyTicketQrSignature(ticketA, `${token.slice(0, -1)}x`, secret)).toBe(false);
    expect(verifyTicketQrSignature(ticketB, token, secret)).toBe(false);
    expect(verifyTicketQrSignature(ticketA, "", secret)).toBe(false);
  });

  it("blocks push subscription IDOR deletion and respects AVG Art. 18 processingRestricted", async () => {
    const mockDb: any = {
      users: [
        { id: "user-a", username: "a", isActive: true, processingRestricted: false },
        { id: "user-b", username: "b", isActive: true, processingRestricted: true },
      ],
      pushSubscriptions: [
        {
          id: "sub-1",
          userId: "user-a",
          username: "a",
          role: "member",
          subscription: { endpoint: "https://push.example/endpoint-a", keys: { p256dh: "k", auth: "a" } },
          createdAt: new Date().toISOString(),
        },
        {
          id: "sub-2",
          userId: "user-b",
          username: "b",
          role: "member",
          subscription: { endpoint: "https://push.example/endpoint-b", keys: { p256dh: "k", auth: "a" } },
          createdAt: new Date().toISOString(),
        },
      ],
    };

    // User B tries to delete User A's subscription endpoint -> MUST be blocked
    const idorAttempt = removePushSubscription(mockDb, "user-b", "https://push.example/endpoint-a");
    expect(idorAttempt).toBe(false);
    expect(mockDb.pushSubscriptions).toHaveLength(2);

    // User A deletes own endpoint -> allowed
    const ownDelete = removePushSubscription(mockDb, "user-a", "https://push.example/endpoint-a");
    expect(ownDelete).toBe(true);
    expect(mockDb.pushSubscriptions).toHaveLength(1);

    // AVG Art. 18: User B has processingRestricted=true -> push dispatch returns 0 sent without throwing
    const pushRes = await sendPushNotificationToUser(mockDb, "user-b", {
      title: "Test",
      body: "Mag niet worden verzonden",
    });
    expect(pushRes.sent).toBe(0);
    expect(pushRes.failed).toBe(0);
  });

  it("blocks replayed partner federation requests and dangerous partner media URLs", () => {
    const prevSecret = process.env.PARTNER_FEDERATION_SECRET;
    process.env.PARTNER_FEDERATION_SECRET = "federation-replay-test-secret-2026";
    clearFederationReplayCacheForTests();
    try {
      const bodyStr = JSON.stringify({ action: "upsert", event: { id: "e1" } });
      const signed = signFederationRequest({
        method: "POST",
        path: "/api/federation/events/sync",
        bodyString: bodyStr,
        secret: process.env.PARTNER_FEDERATION_SECRET,
      });

      const first = verifyFederationSignature({
        method: "POST",
        path: "/api/federation/events/sync",
        rawBody: bodyStr,
        timestampHeader: signed.timestamp,
        signatureHeader: signed.signature,
        senderSiteId: "partner-alpha",
      });
      expect(first.ok).toBe(true);

      // Exact replay of the same signed request must be blocked with 409
      const replay = verifyFederationSignature({
        method: "POST",
        path: "/api/federation/events/sync",
        rawBody: bodyStr,
        timestampHeader: signed.timestamp,
        signatureHeader: signed.signature,
        senderSiteId: "partner-alpha",
      });
      expect(replay.ok).toBe(false);
      expect(replay.status).toBe(409);

      // Dangerous partner media URL schemes must be stripped
      expect(resolveAbsoluteMediaUrl("data:text/html,<script>alert(1)</script>", "https://partner.nl")).toBe("");
      expect(resolveAbsoluteMediaUrl("javascript:alert(1)", "https://partner.nl")).toBe("");
      expect(resolveAbsoluteMediaUrl("vbscript:msgbox(1)", "https://partner.nl")).toBe("");
      expect(resolveAbsoluteMediaUrl("/uploads/img.jpg", "https://partner.nl")).toBe("https://partner.nl/uploads/img.jpg");
      expect(resolveAbsoluteMediaUrl("https://cdn.partner.nl/banner.webp", "https://partner.nl")).toBe("https://cdn.partner.nl/banner.webp");
    } finally {
      if (prevSecret === undefined) delete process.env.PARTNER_FEDERATION_SECRET;
      else process.env.PARTNER_FEDERATION_SECRET = prevSecret;
      clearFederationReplayCacheForTests();
    }
  });

  it("blocks Zip-Slip traversal paths in topic ZIP exports", () => {
    expect(isSafeZipEntryPath("Agendastukken/Raadsvoorstel.pdf")).toBe(true);
    expect(isSafeZipEntryPath("../etc/passwd")).toBe(false);
    expect(isSafeZipEntryPath("Agendastukken/../../evil.sh")).toBe(false);
    expect(isSafeZipEntryPath("/etc/passwd")).toBe(false);
    expect(isSafeZipEntryPath("Agendastukken\\evil.pdf")).toBe(false);
    expect(isSafeZipEntryPath("C:/Windows/win.ini")).toBe(false);
  });

  it("never uses hardcoded legacy Vault key as active key and losslessly re-encrypts legacy rows", async () => {
    const legacyHex = "9a2e13fab2bcda87911d0ddd90289bc954acd422e4b47facd6d00980bff01417";
    expect(isLegacyMasterKeyString(legacyHex)).toBe(true);
    expect(isLegacyMasterKeyString(crypto.randomBytes(32).toString("hex"))).toBe(false);

    const activeKey = getOrCreateMasterEncryptionKey();
    const legacySha256 = crypto.createHash("sha256").update(legacyHex).digest();
    expect(activeKey.equals(legacySha256)).toBe(false);

    // Create isolated in-memory SQLite vault table containing a row encrypted with the legacy key
    const SQL = await initSqlJs();
    const memDb = new SQL.Database();
    memDb.run("CREATE TABLE IF NOT EXISTS vault_kv (key TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)");

    const legacyPayload = { publicKey: "PUB_TEST", privateKey: "PRIV_SUPER_SECRET_123" };
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", legacySha256, iv);
    let ct = cipher.update(JSON.stringify(legacyPayload), "utf8", "base64");
    ct += cipher.final("base64");
    const tag = cipher.getAuthTag().toString("base64");

    memDb.run("INSERT INTO vault_kv (key, ciphertext, iv, authTag, updatedAt) VALUES (?, ?, ?, ?, ?)", [
      "vapid_keys",
      ct,
      iv.toString("base64"),
      tag,
      new Date().toISOString(),
    ]);

    const res = reencryptLegacyVaultRows(memDb);
    expect(res.reencryptedRows).toBe(1);

    // Verify stored row now decrypts strictly with the active unique key AND has identical data
    const rows = memDb.exec("SELECT ciphertext, iv, authTag FROM vault_kv WHERE key = 'vapid_keys'");
    const [newCt, newIv, newTag] = rows[0].values[0];
    const decipherActive = crypto.createDecipheriv("aes-256-gcm", activeKey, Buffer.from(String(newIv), "base64"));
    decipherActive.setAuthTag(Buffer.from(String(newTag), "base64"));
    let out = decipherActive.update(String(newCt), "base64", "utf8");
    out += decipherActive.final("utf8");
    expect(JSON.parse(out)).toEqual(legacyPayload);

    // Also verify decryptVaultPayload reads it cleanly
    expect(decryptVaultPayload({ ciphertext: String(newCt), iv: String(newIv), authTag: String(newTag) })).toEqual(legacyPayload);
    memDb.close();
  });

  it("blocks first-user admin takeover without ADMIN_BOOTSTRAP_SECRET, enforces 12-char password & UUID, and clears cookie on password reset", async () => {
    const prevCaptcha = process.env.CAPTCHA_PROVIDER;
    const prevBootstrap = process.env.ADMIN_BOOTSTRAP_SECRET;
    process.env.CAPTCHA_PROVIDER = "off";
    delete process.env.ADMIN_BOOTSTRAP_SECRET;

    const mockDb: any = {
      users: [],
      passwordResetTokens: [],
      membershipSettings: { enabled: false, requirePaymentAtRegistration: false },
    };

    const noopMw = (_req: any, _res: any, next: any) => next();
    const app = express();
    app.use(express.json());
    app.use(
      createAuthUsersRouter({
        getDb: () => mockDb,
        saveDb: () => {},
        jwtSecret: "unit-test-jwt-secret-key-2026-abcdef",
        getStripe: () => null,
        getEmailTransporter: () => null,
        resolveRequestOrigin: () => "https://onafhankelijksteenwijkerland.nl",
        sendTransactionalEmail: async () => ({ success: true }),
        upload: { single: () => noopMw } as any,
        mirrorUploadToDist: () => {},
        requireAuth: noopMw,
        requireAdmin: noopMw,
        requireTreasurerOrAdmin: noopMw,
        requireSecretaryOrAdmin: noopMw,
        requireBoardOrAdmin: noopMw,
        requireKeyUserOrAdmin: noopMw,
        requireNewsletterEnabled: noopMw,
        loginLimiter: noopMw,
        forgotPasswordLimiter: noopMw,
        registerLimiter: noopMw,
        getSafeUserWithMembership: (u: any) => ({
          id: u.id,
          username: u.username,
          role: u.role,
          portalApproved: u.portalApproved,
        }),
      } as any)
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });

    try {
      const addr = server.address() as any;
      const base = `http://127.0.0.1:${addr.port}`;

      // 1. Short (< 12 char) password must be rejected
      const shortRes = await fetch(`${base}/api/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Eerste Bezoeker",
          username: "bezoeker1",
          email: "bezoeker1@example.nl",
          password: "short6",
        }),
      });
      expect(shortRes.status).toBe(400);

      // 2. First user on empty DB WITHOUT ADMIN_BOOTSTRAP_SECRET must get role="member" and UUID id
      const firstRes = await fetch(`${base}/api/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Eerste Bezoeker",
          username: "bezoeker1",
          email: "bezoeker1@example.nl",
          password: "SterkWachtwoord2026!",
        }),
      });
      expect(firstRes.status).toBe(201);
      const firstBody = await firstRes.json();
      expect(firstBody.user.role).toBe("member");
      expect(firstBody.user.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

      // 3. First user WITH matching ADMIN_BOOTSTRAP_SECRET is allowed to bootstrap admin
      mockDb.users = [];
      process.env.ADMIN_BOOTSTRAP_SECRET = "bootstrap-secret-at-least-16-chars-2026";
      const bootRes = await fetch(`${base}/api/register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-bootstrap-secret": process.env.ADMIN_BOOTSTRAP_SECRET,
        },
        body: JSON.stringify({
          fullName: "Hoofd Beheerder",
          username: "admin_init",
          email: "admin@example.nl",
          password: "SterkBeheerWachtwoord2026!",
        }),
      });
      expect(bootRes.status).toBe(201);
      const bootBody = await bootRes.json();
      expect(bootBody.user.role).toBe("admin");

      // 4. Reset password clears session cookie and bumps tokenVersion
      const rawResetToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(rawResetToken).digest("hex");
      mockDb.passwordResetTokens.push({
        token: tokenHash,
        tokenHash,
        userId: bootBody.user.id,
        email: "admin@example.nl",
        expiresAt: Date.now() + 60_000,
      });
      const resetRes = await fetch(`${base}/api/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: rawResetToken,
          newPassword: "NieuwSterkWachtwoord2026!",
        }),
      });
      expect(resetRes.status).toBe(200);
      const setCookie = resetRes.headers.get("set-cookie") || "";
      expect(setCookie).toContain(SESSION_COOKIE_NAME);
    } finally {
      server.close();
      if (prevCaptcha === undefined) delete process.env.CAPTCHA_PROVIDER;
      else process.env.CAPTCHA_PROVIDER = prevCaptcha;
      if (prevBootstrap === undefined) delete process.env.ADMIN_BOOTSTRAP_SECRET;
      else process.env.ADMIN_BOOTSTRAP_SECRET = prevBootstrap;
    }
  });

  it("preserves authoritative role and portalApproved in mergeAuthoritativeVaultUsers against stale snapshots", async () => {
    const SQL = await initSqlJs();
    await initVaultDatabase(SQL);

    const testId = `vault-merge-test-${crypto.randomUUID()}`;
    const authoritativeUser = {
      id: testId,
      username: `user_${testId.slice(0, 8)}`,
      role: "member", // Admin role was just revoked
      portalApproved: false, // Portal access was revoked
      isActive: true,
      tokenVersion: 5,
      password: "new-password-hash",
    };
    saveVaultItem("users", authoritativeUser);
    try {
      // Stale in-memory snapshot from 10 seconds earlier still had role="admin" and portalApproved=true
      const staleSnapshot = [
        {
          ...authoritativeUser,
          role: "admin",
          portalApproved: true,
          tokenVersion: 4,
          securityUpdatedAt: new Date(Date.now() - 10_000).toISOString(),
        },
      ];

      const merged = mergeAuthoritativeVaultUsers(staleSnapshot);
      expect(merged[0].role).toBe("member");
      expect(merged[0].portalApproved).toBe(false);
      expect(merged[0].tokenVersion).toBe(5);
    } finally {
      deleteVaultItem("users", testId);
    }
  });

  it("blocks SVG/HTML hidden after >1KB XML comment header and separates private upload paths from public/uploads", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "osl-upload-test-"));
    try {
      const longComment = `<!-- ${"x".repeat(1200)} -->\n<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`;
      const disguisedTxt = path.join(tmpDir, "disguised.txt");
      fs.writeFileSync(disguisedTxt, longComment, "utf8");

      const check = validateUploadedFileOnDisk(disguisedTxt, "disguised.txt", "document", true);
      expect(check.valid).toBe(false);
      // Malicious file must be deleted on failure
      expect(fs.existsSync(disguisedTxt)).toBe(false);

      // Private/confidential subdirs must never resolve through resolveSafePublicUploadPath
      expect(resolveSafePublicUploadPath("/uploads/fractiestukken/geheim.pdf")).toBeNull();
      expect(resolveSafePublicUploadPath("/uploads/private-uploads/geheim.pdf")).toBeNull();
      expect(resolveSafePublicUploadPath("/uploads/login/banner.png", ["login"])).toContain(
        path.join("public", "uploads", "login", "banner.png")
      );

      // Private documents resolve strictly outside public/uploads (under data/private-uploads)
      const privatePath = resolveSafePrivateUploadPath("fractiestukken/geheim.pdf", ["fractiestukken"]);
      expect(privatePath).not.toBeNull();
      expect(privatePath).toContain(path.join("data", "private-uploads", "fractiestukken", "geheim.pdf"));
      expect(privatePath).not.toContain(path.join("public", "uploads"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("loads external ENV_FILE and strips inline # comments in ecosystem.config.cjs", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "osl-env-test-"));
    const envFile = path.join(tmpDir, "website.env");
    fs.writeFileSync(
      envFile,
      [
        "# Full line comment",
        "PRIMARY_DOMAIN=onafhankelijksteenwijkerland.nl # inline comment",
        'QUOTED_COLOR="#143627" # trailing comment after quote',
        "SINGLE_QUOTED='secret#value' # comment",
        "export EXPORTED_KEY=abc123 # exported inline",
      ].join("\n"),
      "utf8"
    );

    const prevEnvFile = process.env.ENV_FILE;
    process.env.ENV_FILE = envFile;
    try {
      const req = createRequire(import.meta.url);
      const cfgPath = path.resolve(process.cwd(), "ecosystem.config.cjs");
      delete req.cache[cfgPath];
      const cfg = req(cfgPath);
      const env = cfg.apps[0].env;
      expect(env.PRIMARY_DOMAIN).toBe("onafhankelijksteenwijkerland.nl");
      expect(env.QUOTED_COLOR).toBe("#143627");
      expect(env.SINGLE_QUOTED).toBe("secret#value");
      expect(env.EXPORTED_KEY).toBe("abc123");
    } finally {
      if (prevEnvFile === undefined) delete process.env.ENV_FILE;
      else process.env.ENV_FILE = prevEnvFile;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});



