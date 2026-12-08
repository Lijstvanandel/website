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
  verifySsoOrPortalAccessToken,
} from "../server/ssoService.js";
import { createSsoRouter } from "../server/routes/ssoRoutes.js";
import { createAccountRouter } from "../server/routes/accountRoutes.js";
import {
  createDocumentRouter,
  getPrivateDocumentsDir,
  isSafeDocumentFileUrl,
} from "../server/routes/documentRoutes.js";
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

  it("strictly rejects wildcards, untrusted .run.app, prefix spoofing, fragments, and credentials", () => {
    expect(isAllowedRedirectUri("https://*.onafhankelijksteenwijkerland.nl/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://attacker.run.app/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://onafhankelijksteenwijkerland.nl.evil.com/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://radar.onafhankelijksteenwijkerland.nl/callback#frag")).toBe(false);
    expect(isAllowedRedirectUri("https://user:pass@radar.onafhankelijksteenwijkerland.nl/callback")).toBe(false);
    expect(isAllowedSsoOrigin("https://*.onafhankelijksteenwijkerland.nl")).toBe(false);
    expect(isAllowedSsoOrigin("https://evil.run.app")).toBe(false);

    // Exact allowlisted first-party origins are accepted
    expect(isAllowedRedirectUri("https://radar.onafhankelijksteenwijkerland.nl/callback")).toBe(true);
    expect(isAllowedSsoOrigin("https://radar.onafhankelijksteenwijkerland.nl")).toBe(true);
  });

  it("requires exact redirect_uri match and single-use consumption for authorization codes", () => {
    const exactUri = "https://radar.onafhankelijksteenwijkerland.nl/callback";
    const code1 = createAuthorizationCode({
      userId: "user-1",
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
    });
    const wrongUri = consumeAuthorizationCode({
      code: code1,
      clientId: "vliegverkeer-radar",
      redirectUri: "https://radar.onafhankelijksteenwijkerland.nl/other",
    });
    expect(wrongUri.ok).toBe(false);

    const code2 = createAuthorizationCode({
      userId: "user-1",
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
    });
    const emptyUri = consumeAuthorizationCode({
      code: code2,
      clientId: "vliegverkeer-radar",
      redirectUri: "",
    });
    expect(emptyUri.ok).toBe(false);

    const code3 = createAuthorizationCode({
      userId: "user-1",
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
    });
    const exactOk = consumeAuthorizationCode({
      code: code3,
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
    });
    expect(exactOk.ok).toBe(true);

    // Single-use: second redemption must fail
    const secondUse = consumeAuthorizationCode({
      code: code3,
      clientId: "vliegverkeer-radar",
      redirectUri: exactUri,
    });
    expect(secondUse.ok).toBe(false);
  });

  it("rejects wildcard redirect_uri on /api/sso/client-info and accepts exact allowlisted URI", async () => {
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
  });

  it("rejects pre-auth 2fa_challenge tokens in verifySsoOrPortalAccessToken", () => {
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
