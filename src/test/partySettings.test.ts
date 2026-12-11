import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import http from "http";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import initSqlJs from "sql.js";
import { initDatabase, getKvValue, setKvValue } from "../server/sqliteDatabase.js";
import { initVaultDatabase, loadVaultKv, saveVaultKv, deleteVaultItem, persistVaultSqlite } from "../server/vaultDatabase.js";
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
import {
  parseNotubizMeetingAgendaItems,
  formatDutchDateDisplay,
  HOOGEVEEN_NOTUBIZ_ORG_ID,
  HOOGEVEEN_NOTUBIZ_PORTAL_URL,
} from "../server/notubizCouncilAdapter.js";
import { isAllowedOfficialUrl } from "../server/safeOutboundFetch.js";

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
      password: hashedPassword,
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
      password: hashedPassword,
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
    deleteVaultItem("users", "admin-party-test");
    deleteVaultItem("users", "member-party-test");
    persistVaultSqlite();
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

  it("loads Hoogeveen preset (32 wijken & dorpen) and auto-distributes NotuBiz council topics accurately", async () => {
    const presetRes = await requestJson(baseUrl, "POST", "/api/admin/party-settings/apply-map-preset", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { preset: "hoogeveen", mode: "replace" },
    });
    expect(presetRes.status).toBe(200);
    expect(presetRes.json?.wijkenCount).toBe(32);
    expect(getEffectivePartySettings().mapPreset).toBe("hoogeveen");
    expect(getEffectivePartySettings().councilProvider).toBe("notubiz");
    expect(getEffectivePartySettings().notubizOrganisationId).toBe(HOOGEVEEN_NOTUBIZ_ORG_ID);
    expect(getEffectivePartySettings().notubizPortalUrl).toBe(HOOGEVEEN_NOTUBIZ_PORTAL_URL);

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

    const hoogeveenWest = db.wijken.find((w: any) => w.slug === "west");
    const hollandscheveld = db.wijken.find((w: any) => w.slug === "hollandscheveld");
    const pesse = db.wijken.find((w: any) => w.slug === "pesse");
    const stuifzand = db.wijken.find((w: any) => w.slug === "stuifzand");
    const elim = db.wijken.find((w: any) => w.slug === "elim");
    const centrum = db.wijken.find((w: any) => w.slug === "centrum");

    expect(hoogeveenWest?.councilTopicCount).toBe(1);
    expect(hollandscheveld?.councilTopicCount).toBe(1);
    expect(pesse?.councilTopicCount).toBe(1);
    expect(stuifzand?.councilTopicCount).toBe(1);
    expect(elim?.councilTopicCount).toBe(0);
    // "winkelcentrum De Nije Nering" should not falsely trigger bare "Centrum"
    expect(centrum?.councilTopicCount).toBe(0);

    expect(db.councilAgendaTopics[2].wijkSlugs).toContain("pesse");
    expect(db.councilAgendaTopics[2].wijkSlugs).toContain("stuifzand");
  });

  it("persists custom hero texts, stats, contact email, postalAddress, kvkNumber, and Hoogeveen map center coordinates", async () => {
    const saveRes = await requestJson(baseUrl, "PUT", "/api/admin/party-settings/branding", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        partyName: "Echt Hoogeveen",
        partyShortName: "EH",
        municipalityName: "Hoogeveen",
        contactEmail: "info@echthoogeveen.nl",
        postalAddress: "Raadhuisplein 1, 7901 BP Hoogeveen",
        kvkNumber: "87654321",
        heroBadgeText: "In de Gemeenteraad — Hoogeveen",
        heroHeadlineLine1: "Dichtbij de inwoner",
        heroHeadlineLine2: "Voor elk dorp",
        heroHeadlineLine3: "Echt Hoogeveen",
        heroDescription: "Samen bouwen aan een sterk, betrokken en leefbaar Hoogeveen.",
        heroStats: [
          { value: "4", label: "Raadszetels" },
          { value: "100%", label: "Lokaal" },
          { value: "24", label: "Wijken & Dorpen" },
          { value: "Direct", label: "Aanspreekbaar" },
        ],
        mapCenterLat: 52.725,
        mapCenterLng: 6.476,
        mapCenterName: "Hoogeveen",
      },
    });
    expect(saveRes.status).toBe(200);
    expect(saveRes.json?.success).toBe(true);

    const pubRes = await requestJson(baseUrl, "GET", "/api/party-settings/public");
    expect(pubRes.status).toBe(200);
    expect(pubRes.json?.contactEmail).toBe("info@echthoogeveen.nl");
    expect(pubRes.json?.postalAddress).toBe("Raadhuisplein 1, 7901 BP Hoogeveen");
    expect(pubRes.json?.kvkNumber).toBe("87654321");
    expect(pubRes.json?.donationIban).toBe("NL91 ABNA 0417 1643 00");
    expect(pubRes.json?.municipalityName).toBe("Hoogeveen");
    expect(pubRes.json?.heroBadgeText).toBe("In de Gemeenteraad — Hoogeveen");
    expect(pubRes.json?.heroHeadlineLine3).toBe("Echt Hoogeveen");
    expect(pubRes.json?.heroDescription).toContain("Hoogeveen");
    expect(pubRes.json?.heroStats?.[0]).toEqual({ value: "4", label: "Raadszetels" });
    expect(pubRes.json?.mapCenterLat).toBeCloseTo(52.725, 3);
    expect(pubRes.json?.mapCenterLng).toBeCloseTo(6.476, 3);
    expect(pubRes.json?.mapCenterName).toBe("Hoogeveen");
  });

  it("resets existing OSL demo content to a clean starter state via step-up-protected endpoint", async () => {
    // Seed mockDb with OSL demo artifacts first
    mockDb.fractieleden = [
      { id: "sammy", name: "Sammy van Andel", imgUrl: "/uploads/sammy.jpg", role: "Fractievoorzitter" },
      { id: "lisa", name: "Lisa Mars", imgUrl: "/uploads/lisa.jpg", role: "Raadslid" },
    ];
    mockDb.news = [
      { id: "osl-1", title: "Onafhankelijk Steenwijkerland nieuws", imageUrl: "/assets/steenwijk.jpg" },
    ];
    mockDb.events = [{ id: "ev-1", title: "Bijeenkomst Steenwijk" }];
    mockDb.speerpunten = [{ id: "sp-1", title: "Steenwijkerland speerpunt" }];

    // 1. Missing step-up credentials must be rejected
    const unauthorizedRes = await requestJson(baseUrl, "POST", "/api/admin/party-settings/reset-starter-content", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { keepExistingWijken: true },
    });
    expect(unauthorizedRes.status).toBe(400);

    // 2. Valid step-up password + fresh TOTP succeeds (use next step to avoid replay conflict with earlier test)
    const freshTotp = generateTotpCodeForCounter(totpSecret, getCurrentTotpStep() + 1);
    const resetRes = await requestJson(baseUrl, "POST", "/api/admin/party-settings/reset-starter-content", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        currentPassword: adminPassword,
        totpCode: freshTotp,
        keepExistingWijken: true,
      },
    });
    expect(resetRes.status).toBe(200);
    expect(resetRes.json?.success).toBe(true);
    expect(mockDb.partySeededClean).toBe(true);

    // At most 1 neutral starter raadslid with no OSL photo or name
    expect(mockDb.fractieleden).toHaveLength(1);
    expect(mockDb.fractieleden[0].imgUrl).toBe("");
    expect(JSON.stringify(mockDb.fractieleden)).not.toContain("Sammy");
    expect(JSON.stringify(mockDb.fractieleden)).not.toContain("Lisa");
    expect(JSON.stringify(mockDb.fractieleden)).not.toContain("Steenwijkerland");

    // 1 welcome news article branded for Echt Hoogeveen, no OSL photo or text
    expect(mockDb.news).toHaveLength(1);
    expect(mockDb.news[0].thumbnailUrl).toBe("");
    expect(mockDb.news[0].headerUrl).toBe("");
    expect(mockDb.news[0].title).toContain("Echt Hoogeveen");
    expect(JSON.stringify(mockDb.news)).not.toContain("Steenwijkerland");

    // Demo events and speerpunten are cleared, while admin users remain intact
    expect(mockDb.events).toHaveLength(0);
    expect(mockDb.speerpunten).toHaveLength(0);
    expect(mockDb.users.length).toBe(2);
  });

  it("parses Hoogeveen NotuBiz v1.17.0 parallel Raadsavond meetings (Raadzaal & Commissiekamer) with versioned PDF links and section classification", () => {
    const mockRaadzaalMeeting = {
      id: 1574287,
      url: "https://hoogeveen.raadsinformatie.nl/vergadering/1574287/Raadsavond+raadzaal",
      agenda_items: [
        {
          id: 10822068,
          order: 1,
          type_data: { attributes: [{ id: 1, value: "Plenaire besluitvormende vergadering" }] },
          documents: [],
        },
        {
          id: 10822069,
          order: 2,
          type_data: { attributes: [{ id: 1, value: "Opening" }] },
          documents: [],
        },
        {
          id: 10822071,
          order: 4,
          type_data: { attributes: [{ id: 1, value: "Mondelinge vragen" }] },
          documents: [],
        },
        {
          id: 10822092,
          order: 6,
          type_data: {
            attributes: [
              { id: 1, value: "Belastingverordeningen" },
              { id: 3, value: "<p><strong>Voorstel:</strong> Vaststellen belastingverordeningen 2027.</p>" },
            ],
          },
          documents: [
            {
              id: 17728019,
              title: "RB Belastingverordeningen 2027",
              url: "https://api.notubiz.nl/document/17728019/2",
              self: "api.notubiz.nl/document/17728019",
            },
          ],
        },
        {
          id: 10822075,
          order: 19,
          type_data: { attributes: [{ id: 1, value: "Informerende ronde Raadzaal" }] },
          documents: [],
        },
        {
          id: 10822076,
          order: 20,
          type_data: { attributes: [{ id: 1, value: "Opening informerende ronde" }] },
          documents: [],
        },
        {
          id: 10822096,
          order: 22,
          type_data: {
            attributes: [
              { id: 1, value: "Keuze variant gebiedsontwikkeling Nic. Beetsplein e.o." },
              { id: 3, value: "<p>Informerende bespreking over het Nic. Beetsplein in Hoogeveen.</p>" },
            ],
          },
          documents: [
            {
              id: 17728021,
              title: "Presentatie Nic. Beetsplein",
              url: "https://api.notubiz.nl/document/17728021/1",
            },
          ],
        },
        {
          id: 10822084,
          order: 25,
          type_data: { attributes: [{ id: 1, value: "Debatronde Raadzaal" }] },
          documents: [],
        },
        {
          id: 10822086,
          order: 26,
          type_data: { attributes: [{ id: 1, value: "Opening debatronde" }] },
          documents: [],
        },
        {
          id: 10890291,
          order: 28,
          type_data: {
            attributes: [
              { id: 1, value: "Hoofdlijnennotitie en strategische keuzes Omgevingsvisie" },
              { id: 3, value: "<p><strong>Van wie komt de informatie:</strong> wethouder Sieders</p>" },
            ],
          },
          documents: [
            {
              id: 17728018,
              title: "Raadsvoorstel Hoofdlijnennotitie en Nota van Participatie",
              url: "https://api.notubiz.nl/document/17728018/1",
            },
          ],
        },
        {
          id: 10822090,
          order: 31,
          type_data: { attributes: [{ id: 1, value: "Sluiting debatronde en vergadering" }] },
          documents: [],
        },
      ],
    };

    const items = parseNotubizMeetingAgendaItems(mockRaadzaalMeeting);
    expect(items).toHaveLength(3);

    expect(items[0].title).toBe("Belastingverordeningen");
    expect(items[0].category).toBe("Oordeelvorming - bespreekstukken");
    expect(items[0].sectionTitle).toBe("Plenaire besluitvormende vergadering");
    expect(items[0].description).toContain("Vaststellen belastingverordeningen 2027");
    expect(items[0].docs[0].url).toBe("https://api.notubiz.nl/document/17728019/2");

    expect(items[1].title).toBe("Keuze variant gebiedsontwikkeling Nic. Beetsplein e.o.");
    expect(items[1].category).toBe("Informatief");
    expect(items[1].sectionTitle).toBe("Informerende ronde Raadzaal");

    expect(items[2].title).toBe("Hoofdlijnennotitie en strategische keuzes Omgevingsvisie");
    expect(items[2].category).toBe("Oordeelvorming - bespreekstukken");
    expect(items[2].sectionTitle).toBe("Debatronde Raadzaal");
    expect(items[2].description).toContain("wethouder Sieders");
    expect(items[2].description).not.toContain("<p>");

    expect(formatDutchDateDisplay("2026-12-10")).toBe("donderdag 10 december 2026");

    // Verify official outbound URL allowlist allows NotuBiz & Hoogeveen portal, blocks internal/untrusted hosts
    expect(isAllowedOfficialUrl("https://api.notubiz.nl/events?organisation_id=572")).toBe(true);
    expect(isAllowedOfficialUrl("https://hoogeveen.raadsinformatie.nl/bijeenkomst/1392394")).toBe(true);
    expect(isAllowedOfficialUrl("http://127.0.0.1:3000/api/admin")).toBe(false);
    expect(isAllowedOfficialUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedOfficialUrl("https://evil.example.com/payload.pdf")).toBe(false);
  });
});
