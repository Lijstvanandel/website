import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import http from "http";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import initSqlJs from "sql.js";
import { initDatabase, getKvValue, setKvValue } from "../server/sqliteDatabase.js";
import { initVaultDatabase, loadVaultKv, saveVaultKv } from "../server/vaultDatabase.js";
import { createAuthMiddleware } from "../server/middleware/authMiddleware.js";
import {
  encryptTotpSecret,
  generateTotpCodeForCounter,
  getCurrentTotpStep,
} from "../server/twoFactorService.js";
import {
  isValidHexColor,
  normalizeAndValidateIban,
  sanitizeSafeUrl,
  verifyAdminStepUpAuth,
  getMaskedPartySecretsStatus,
  getEffectivePartySettings,
  getEffectiveSmtpConfig,
  getEffectiveStripeConfig,
} from "../server/partySettingsService.js";
import { createPartySettingsRouter } from "../server/routes/partySettingsRoutes.js";
import {
  buildHoogeveenWijkenRecords,
  redistributeCouncilTopicsToWijken,
} from "../server/wijkDistributionService.js";

function requestJson(
  baseUrl: string,
  method: string,
  path: string,
  opts?: { headers?: Record<string, string>; body?: unknown }
): Promise<{ status: number; json: any; text: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const payload = opts?.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
          ...(opts?.headers || {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          let parsed: any = null;
          try {
            parsed = JSON.parse(data);
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode || 0, json: parsed, text: data });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe("Party Settings, Vault Secrets, Step-Up Auth & Hoogeveen Wijk Distribution", () => {
  const testJwtSecret = crypto.randomBytes(32).toString("hex");
  const adminPassword = "StrongAdminPassword!2026";
  const totpSecret = "JBSWY3DPEHPK3PXP";
  let adminUser: any;
  let memberUser: any;
  let adminToken = "";
  let memberToken = "";
  let baseUrl = "";
  let server: http.Server | null = null;
  const mockDb: any = {
    users: [],
    wijken: [],
    councilAgendaTopics: [],
    membershipSettings: {},
  };

  let origPublicSettings: any = null;
  let origVaultSecrets: any = null;

  beforeAll(async () => {
    await initDatabase();
    const SQL = await initSqlJs();
    await initVaultDatabase(SQL);

    origPublicSettings = getKvValue("partySettings");
    origVaultSecrets = loadVaultKv("partySecrets");

    const hashedPassword = await bcrypt.hash(adminPassword, 10);
    adminUser = {
      id: "admin-party-test",
      username: "admin_party",
      email: "admin@echthoogeveen.nl",
      role: "admin",
      isActive: true,
      tokenVersion: 1,
      passwordHash: hashedPassword,
      twoFactorEnabled: true,
      twoFactorSecret: encryptTotpSecret(totpSecret),
    };
    memberUser = {
      id: "member-party-test",
      username: "member_party",
      email: "lid@echthoogeveen.nl",
      role: "member",
      isActive: true,
      tokenVersion: 1,
      passwordHash: hashedPassword,
    };

    mockDb.users = [adminUser, memberUser];

    adminToken = jwt.sign({ id: adminUser.id, username: adminUser.username, tokenVersion: 1 }, testJwtSecret);
    memberToken = jwt.sign({ id: memberUser.id, username: memberUser.username, tokenVersion: 1 }, testJwtSecret);

    const app = express();
    app.use(express.json());
    const auth = createAuthMiddleware({
      getDb: () => mockDb,
      jwtSecret: testJwtSecret,
    });

    app.use(
      createPartySettingsRouter({
        getDb: () => mockDb,
        saveDb: () => {},
        requireAuth: auth.requireAuth,
        requireAdmin: auth.requireAdmin,
        loginLimiter: (_req: any, _res: any, next: any) => next(),
        sendTransactionalEmail: async () => ({ success: true, messageId: "test-msg" }),
        syncFileAcrossUploadDirs: () => {},
      } as any)
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server!.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    setKvValue("partySettings", origPublicSettings ?? null);
    saveVaultKv("partySecrets", origVaultSecrets ?? {});
  });

  it("validates hex colors, IBANs, and safe URLs strictly", () => {
    expect(isValidHexColor("#143627")).toBe(true);
    expect(isValidHexColor("#0055AA")).toBe(true);
    expect(isValidHexColor("red")).toBe(false);
    expect(isValidHexColor("#12345G")).toBe(false);

    expect(normalizeAndValidateIban("nl91rbrb0823419211")).toEqual({
      valid: true,
      formatted: "NL91 RBRB 0823 4192 11",
    });
    expect(normalizeAndValidateIban("INVALID").valid).toBe(false);

    expect(sanitizeSafeUrl("https://www.echthoogeveen.nl")).toBe("https://www.echthoogeveen.nl/");
    expect(sanitizeSafeUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeSafeUrl("data:text/html,<script>alert(1)</script>")).toBe("");
  });

  it("enforces step-up authentication (password + 2FA) for sensitive IBAN, Stripe & SMTP updates", async () => {
    // 1. Non-admin rejected with 403
    const nonAdminRes = await requestJson(baseUrl, "PUT", "/api/admin/party-settings/sensitive", {
      headers: { Authorization: `Bearer ${memberToken}` },
      body: { currentPassword: adminPassword, donationIban: "NL91 RBRB 0823 4192 11" },
    });
    expect(nonAdminRes.status).toBe(403);

    // 2. Wrong password rejected
    const wrongPwRes = await requestJson(baseUrl, "PUT", "/api/admin/party-settings/sensitive", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { currentPassword: "WrongPassword123!", donationIban: "NL91 RBRB 0823 4192 11" },
    });
    expect(wrongPwRes.status).toBe(403);

    // 3. Valid password but missing 2FA code rejected with requiresTwoFactor
    const noTotpRes = await requestJson(baseUrl, "PUT", "/api/admin/party-settings/sensitive", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { currentPassword: adminPassword, donationIban: "NL91 RBRB 0823 4192 11" },
    });
    expect(noTotpRes.status).toBe(400);
    expect(noTotpRes.json?.requiresTwoFactor).toBe(true);

    // 4. Valid password + valid TOTP succeeds and stores secrets encrypted in Vault
    const validTotp = generateTotpCodeForCounter(totpSecret, getCurrentTotpStep());
    const okRes = await requestJson(baseUrl, "PUT", "/api/admin/party-settings/sensitive", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        currentPassword: adminPassword,
        totpCode: validTotp,
        donationIban: "NL91 ABNA 0417 1643 00",
        donationAccountHolder: "Vereniging Echt Hoogeveen",
        stripePublishableKey: "pk_test_51EchtHoogeveenPublicKey1234",
        stripeSecretKey: "sk_test_51EchtHoogeveenSecretValue9876",
        stripeWebhookSecret: "whsec_EchtHoogeveenWebhookSecret4321",
        smtpHost: "smtp.echthoogeveen.nl",
        smtpPort: "587",
        smtpSecure: false,
        smtpUser: "info@echthoogeveen.nl",
        smtpPass: "SuperSecretSmtpPass!5566",
        smtpFrom: '"Echt Hoogeveen" <info@echthoogeveen.nl>',
      },
    });
    expect(okRes.status).toBe(200);
    expect(okRes.json?.success).toBe(true);

    // 5. Replaying the same TOTP step is rejected (replay protection)
    const replayCheck = await verifyAdminStepUpAuth(adminUser, adminPassword, validTotp);
    expect(replayCheck.ok).toBe(false);
    expect(replayCheck.status).toBe(403);

    // Verify server-side runtime resolvers see decrypted Vault values
    expect(getEffectiveStripeConfig().secretKey).toBe("sk_test_51EchtHoogeveenSecretValue9876");
    expect(getEffectiveStripeConfig().source).toBe("vault");
    expect(getEffectiveSmtpConfig().pass).toBe("SuperSecretSmtpPass!5566");
    expect(getEffectiveSmtpConfig().source).toBe("vault");

    // Verify public endpoint & admin endpoint NEVER leak plaintext secrets
    const pubRes = await requestJson(baseUrl, "GET", "/api/party-settings/public");
    expect(pubRes.status).toBe(200);
    expect(pubRes.text).not.toContain("sk_test_51EchtHoogeveenSecretValue9876");
    expect(pubRes.text).not.toContain("whsec_EchtHoogeveenWebhookSecret4321");
    expect(pubRes.text).not.toContain("SuperSecretSmtpPass!5566");
    expect(pubRes.json?.donationIban).toBe("NL91 ABNA 0417 1643 00");

    const adminGetRes = await requestJson(baseUrl, "GET", "/api/admin/party-settings", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminGetRes.status).toBe(200);
    expect(adminGetRes.text).not.toContain("sk_test_51EchtHoogeveenSecretValue9876");
    expect(adminGetRes.text).not.toContain("whsec_EchtHoogeveenWebhookSecret4321");
    expect(adminGetRes.text).not.toContain("SuperSecretSmtpPass!5566");

    const masked = getMaskedPartySecretsStatus();
    expect(masked.hasStripeSecretKey).toBe(true);
    expect(masked.stripeSecretKeyHint).toContain("9876");
    expect(masked.hasSmtpPass).toBe(true);
    expect(masked.smtpPassHint).toContain("5566");
  });

  it("loads Hoogeveen preset (24 wijken & dorpen) and auto-distributes NotuBiz council topics accurately", async () => {
    const presetRes = await requestJson(baseUrl, "POST", "/api/admin/party-settings/apply-map-preset", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { preset: "hoogeveen", mode: "replace" },
    });
    expect(presetRes.status).toBe(200);
    expect(presetRes.json?.wijkenCount).toBe(24);
    expect(getEffectivePartySettings().mapPreset).toBe("hoogeveen");
    expect(getEffectivePartySettings().councilProvider).toBe("notubiz");

    const db: any = {
      wijken: buildHoogeveenWijkenRecords(),
      councilAgendaTopics: [
        {
          id: "notubiz-1",
          title: "Herinrichting winkelcentrum De Nije Nering en parkeren",
          meetingTitle: "Raadsvergadering Gemeente Hoogeveen",
          meetingDate: "2026-05-14",
          source: "notubiz",
          documents: [{ title: "Raadsvoorstel Nije Nering.pdf", url: "https://api.notubiz.nl/doc/1" }],
        },
        {
          id: "notubiz-2",
          title: "Woningbouwplan en verkeersveiligheid Hollandscheveld",
          meetingTitle: "Commissie Ruimte Hoogeveen",
          meetingDate: "2026-05-10",
          source: "notubiz",
          documents: [],
        },
        {
          id: "notubiz-3",
          title: "Fietspadverbinding tussen Pesse en Stuifzand",
          meetingTitle: "Raadsvergadering Gemeente Hoogeveen",
          meetingDate: "2026-05-08",
          source: "notubiz",
          documents: [],
        },
      ],
    };

    const result = redistributeCouncilTopicsToWijken(db);
    expect(result.topicsProcessed).toBe(3);
    expect(result.topicsMatched).toBe(3);

    const hoogeveenWest = db.wijken.find((w: any) => w.slug === "hoogeveen-west");
    const hollandscheveld = db.wijken.find((w: any) => w.slug === "hollandscheveld");
    const pesse = db.wijken.find((w: any) => w.slug === "pesse");
    const stuifzand = db.wijken.find((w: any) => w.slug === "stuifzand");
    const elim = db.wijken.find((w: any) => w.slug === "elim");

    expect(hoogeveenWest?.councilTopicCount).toBe(1);
    expect(hollandscheveld?.councilTopicCount).toBe(1);
    expect(pesse?.councilTopicCount).toBe(1);
    expect(stuifzand?.councilTopicCount).toBe(1);
    expect(elim?.councilTopicCount).toBe(0);

    expect(db.councilAgendaTopics[2].wijkSlugs).toContain("pesse");
    expect(db.councilAgendaTopics[2].wijkSlugs).toContain("stuifzand");
  });
});
