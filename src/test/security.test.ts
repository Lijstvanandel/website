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
import { validatePartnerUrl } from "../server/partnerFederation.js";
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

    // Explicit allowlisted first-party dashboard origins are accepted
    expect(isAllowedRedirectUri("https://radar.onafhankelijksteenwijkerland.nl/callback")).toBe(true);
    expect(isAllowedRedirectUri("https://brandstofprijs.onafhankelijksteenwijkerland.nl/callback")).toBe(true);
    expect(isAllowedSsoOrigin("https://radar.onafhankelijksteenwijkerland.nl")).toBe(true);
    expect(isAllowedSsoOrigin("https://brandstofprijs.onafhankelijksteenwijkerland.nl")).toBe(true);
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

    const corsAllowed = await rawRequest(baseUrl, "OPTIONS", "/api/auth/userinfo", {
      headers: { Origin: "https://brandstofprijs.onafhankelijksteenwijkerland.nl" },
    });
    expect(corsAllowed.headers["access-control-allow-origin"]).toBe(
      "https://brandstofprijs.onafhankelijksteenwijkerland.nl"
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

