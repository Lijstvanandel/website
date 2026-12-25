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
  getEffectiveOtherPartiesManifestos,
  getStandpuntBrandingContext,
} from "../server/partySettingsService.js";
import { enrichTopicWithStandpunten } from "../lib/standpuntMatcher.js";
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
import { issueBuiltinChallenge } from "../server/antiSpamService.js";
import {
  generateNewsletterHtml,
  generateNewsletterText,
  prepareNewsletterForDispatch,
} from "../server/newsletterTemplate.js";
import { buildTicketEmailHtml } from "../server/ticketService.js";
import { generateVideoThumbnailBothFormats, invalidateVideoThumbnailCache } from "../server/videoThumbnailService.js";
import { createAuthUsersRouter } from "../server/routes/authUsersRoutes.js";
import path from "path";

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
  let origOtherParties: any = null;
  let origOtherPartiesMeta: any = null;

  beforeAll(async () => {
    await initDatabase();
    const SQL = await initSqlJs();
    await initVaultDatabase(SQL);

    origPublicSettings = getKvValue("partySettings");
    origVaultSecrets = loadVaultKv("partySecrets");
    origOtherParties = getKvValue("otherPartiesManifestos");
    origOtherPartiesMeta = getKvValue("otherPartiesManifestosMeta");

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
    setKvValue("otherPartiesManifestos", origOtherParties ?? null);
    setKvValue("otherPartiesManifestosMeta", origOtherPartiesMeta ?? null);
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

    expect(normalizeAndValidateIban("nl91abna0417164300")).toEqual({
      valid: true,
      formatted: "NL91 ABNA 0417 1643 00",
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
      body: { currentPassword: adminPassword, donationIban: "NL91 ABNA 0417 1643 00" },
    });
    expect(nonAdminRes.status).toBe(403);

    // 2. Wrong password rejected
    const wrongPwRes = await requestJson(baseUrl, "PUT", "/api/admin/party-settings/sensitive", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { currentPassword: "WrongPassword123!", donationIban: "NL91 ABNA 0417 1643 00" },
    });
    expect(wrongPwRes.status).toBe(403);

    // 3. Valid password but missing 2FA code rejected with requiresTwoFactor
    const noTotpRes = await requestJson(baseUrl, "PUT", "/api/admin/party-settings/sensitive", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { currentPassword: adminPassword, donationIban: "NL91 ABNA 0417 1643 00" },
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

  it("brands video thumbnails, newsletters, SMTP From header, ticket emails, and forgot-password emails with Echt Hoogeveen (zero OSL leaks)", async () => {
    // Configure Echt Hoogeveen branding with custom colors, logo & hero background
    const prevPrimaryDomain = process.env.PRIMARY_DOMAIN;
    const prevSmtpFrom = process.env.SMTP_FROM;
    try {
      process.env.PRIMARY_DOMAIN = "onafhankelijksteenwijkerland.nl";
      process.env.SMTP_FROM = '"Onafhankelijk Steenwijkerland" <info@onafhankelijksteenwijkerland.nl>';

      const brandRes = await requestJson(baseUrl, "PUT", "/api/admin/party-settings/branding", {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: {
          partyName: "Echt Hoogeveen",
          partyShortName: "EH",
          municipalityName: "Hoogeveen",
          contactEmail: "info@echthoogeveen.nl",
          primaryColor: "#1B3B6F",
          accentColor: "#F59E0B",
          portalSubtitle: "Ledenportaal Hoogeveen",
        },
      });
      expect(brandRes.status).toBe(200);

      // 1. SMTP From display name must never leak "Onafhankelijk Steenwijkerland" even if vault has bare email or stale OSL display name
      saveVaultKv("partySecrets", {
        ...(loadVaultKv("partySecrets") || {}),
        smtpHost: "smtp.echthoogeveen.nl",
        smtpUser: "info@echthoogeveen.nl",
        smtpPass: "Secret123!",
        smtpFrom: "info@echthoogeveen.nl",
      });
      expect(getEffectiveSmtpConfig().from).toBe('"Echt Hoogeveen" <info@echthoogeveen.nl>');

      saveVaultKv("partySecrets", {
        ...(loadVaultKv("partySecrets") || {}),
        smtpFrom: '"Onafhankelijk Steenwijkerland" <info@echthoogeveen.nl>',
      });
      expect(getEffectiveSmtpConfig().from).toBe('"Echt Hoogeveen" <info@echthoogeveen.nl>');

      // 2. Newsletter HTML, text & CID dispatch package must use Echt Hoogeveen and NEVER attach OSL hero-banner.jpg
      const nlData = {
        subject: "Update uit Hoogeveen",
        bannerUrl: "/assets/hero-banner.jpg", // stale OSL banner should be ignored for non-OSL party
        introTitle: "Beste inwoner van Hoogeveen,",
        introText: "Nieuws van de fractie.",
        items: [],
      };
      const publicDir = path.join(process.cwd(), "public");
      const dispatch = prepareNewsletterForDispatch(
        nlData,
        "lezer@echthoogeveen.nl",
        "https://echthoogeveen.nl",
        "tok123",
        publicDir
      );
      expect(dispatch.html).toContain("Echt Hoogeveen");
      expect(dispatch.html).toContain("#1B3B6F");
      expect(dispatch.html).not.toContain("Onafhankelijk Steenwijkerland");
      expect(dispatch.html).not.toContain("onafhankelijksteenwijkerland.nl");
      expect(dispatch.html).not.toContain("hero-banner.jpg");
      expect(dispatch.attachments.some((a) => a.filename.includes("hero-banner"))).toBe(false);
      expect(dispatch.text).toContain("ECHT HOOGEVEEN");
      expect(dispatch.text).not.toContain("Onafhankelijk Steenwijkerland");

      const nlHtmlDirect = generateNewsletterHtml(nlData, "lezer@echthoogeveen.nl", "https://echthoogeveen.nl", "tok123");
      const nlTextDirect = generateNewsletterText(nlData, "lezer@echthoogeveen.nl", "https://echthoogeveen.nl", "tok123");
      expect(nlHtmlDirect).not.toContain("Onafhankelijk Steenwijkerland");
      expect(nlTextDirect).not.toContain("Onafhankelijk Steenwijkerland");

      // 3. Ticket email HTML must use Echt Hoogeveen colors, contact email, and domain
      const ticketHtml = buildTicketEmailHtml({
        ticket: {
          id: "t1",
          ticketCode: "EH-2026-01",
          eventId: "e1",
          eventTitle: "Inwonersavond Hoogeveen",
          eventDate: "2026-06-15",
          fullName: "Jan Jansen",
          email: "jan@echthoogeveen.nl",
          isMember: true,
          registeredAt: new Date().toISOString(),
          price: 0,
          paid: true,
          status: "active",
        },
        event: {
          title: "Inwonersavond Hoogeveen",
          date: "2026-06-15",
          startTime: "19:30",
          address: "Raadhuisplein 1, Hoogeveen",
        },
        isLocationReleased: true,
        releaseDate: new Date(),
        origin: "https://echthoogeveen.nl",
        qrCodeCidOrDataUrl: "cid:qr@echthoogeveen.nl",
      });
      expect(ticketHtml).toContain("Echt Hoogeveen (EH)");
      expect(ticketHtml).toContain("info@echthoogeveen.nl");
      expect(ticketHtml).toContain("echthoogeveen.nl");
      expect(ticketHtml).toContain("#1B3B6F");
      expect(ticketHtml).not.toContain("Onafhankelijk Steenwijkerland");
      expect(ticketHtml).not.toContain("onafhankelijksteenwijkerland.nl");
      expect(ticketHtml).not.toContain("markt-steenwijk");

      // 4. Video thumbnail generation succeeds cleanly for Echt Hoogeveen without OSL fallback crashes
      invalidateVideoThumbnailCache("eh-test-vid");
      const thumbRes = await generateVideoThumbnailBothFormats(
        {
          id: "eh-test-vid",
          title: "Debat over woningbouw in Hollandscheveld",
          category: "Raadsdebat",
          wijkSlug: "hollandscheveld",
        },
        {
          fractieleden: [{ id: "eh-1", name: "Klaas de Vries", role: "Fractievoorzitter" }],
          wijken: buildHoogeveenWijkenRecords(),
        }
      );
      expect(thumbRes.jpgBuffer.length).toBeGreaterThan(5000);
      expect(thumbRes.webpBuffer.length).toBeGreaterThan(3000);

      // 5. Forgot-password email must use Echt Hoogeveen & live domain, ignoring stale PRIMARY_DOMAIN=onafhankelijksteenwijkerland.nl
      const sentEmails: Array<{ to: string; subject: string; html: string; text?: string }> = [];
      const authApp = express();
      authApp.use(express.json());
      authApp.use(
        createAuthUsersRouter({
          getDb: () => mockDb,
          saveDb: () => {},
          jwtSecret: testJwtSecret,
          loginLimiter: (_req: any, _res: any, next: any) => next(),
          registerLimiter: (_req: any, _res: any, next: any) => next(),
          forgotPasswordLimiter: (_req: any, _res: any, next: any) => next(),
          requireAuth: (_req: any, _res: any, next: any) => next(),
          requireAdmin: (_req: any, _res: any, next: any) => next(),
          requireTreasurerOrAdmin: (_req: any, _res: any, next: any) => next(),
          requireSecretaryOrAdmin: (_req: any, _res: any, next: any) => next(),
          requireBoardOrAdmin: (_req: any, _res: any, next: any) => next(),
          requireKeyUserOrAdmin: (_req: any, _res: any, next: any) => next(),
          requireNewsletterEnabled: (_req: any, _res: any, next: any) => next(),
          getSafeUserWithMembership: (u: any) => u,
          getStripe: () => null,
          resolveRequestOrigin: () => "https://echthoogeveen.nl",
          sendTransactionalEmail: async (to: string, subject: string, html: string, text?: string) => {
            sentEmails.push({ to, subject, html, text });
            return { success: true, messageId: "reset-msg-1" };
          },
          getEmailTransporter: () => ({}),
          upload: { single: () => (_req: any, _res: any, next: any) => next() },
          mirrorUploadToDist: () => {},
        } as any)
      );

      let authServer: http.Server | null = null;
      const authBaseUrl = await new Promise<string>((resolve) => {
        authServer = authApp.listen(0, "127.0.0.1", () => {
          const addr = authServer!.address() as any;
          resolve(`http://127.0.0.1:${addr.port}`);
        });
      });

      try {
        const challenge = issueBuiltinChallenge("127.0.0.1");
        const payload = JSON.parse(Buffer.from(challenge.split(".")[0], "base64url").toString("utf8"));
        const prefix = "0".repeat(payload.diff);
        let solution = 0;
        while (!crypto.createHash("sha256").update(`${challenge}:${solution}`).digest("hex").startsWith(prefix)) {
          solution += 1;
        }
        const captchaToken = `bw:1:${challenge}:${solution}`;

        const forgotRes = await requestJson(authBaseUrl, "POST", "/api/auth/forgot-password", {
          body: {
            email: "lid@echthoogeveen.nl",
            captchaToken,
            formStartedAt: Date.now() - 5000,
          },
        });
        expect(forgotRes.status).toBe(200);
        expect(sentEmails).toHaveLength(1);
        expect(sentEmails[0].subject).toBe("Wachtwoord opnieuw instellen - Echt Hoogeveen (EH)");
        expect(sentEmails[0].html).toContain("Echt Hoogeveen");
        expect(sentEmails[0].html).toContain("echthoogeveen.nl");
        expect(sentEmails[0].html).toContain("info@echthoogeveen.nl");
        expect(sentEmails[0].html).toContain("#1B3B6F");
        expect(sentEmails[0].html).not.toContain("Onafhankelijk Steenwijkerland");
        expect(sentEmails[0].html).not.toContain("onafhankelijksteenwijkerland.nl");
        expect(sentEmails[0].text).toContain("Echt Hoogeveen (EH)");
        expect(sentEmails[0].text).not.toContain("Onafhankelijk Steenwijkerland");
      } finally {
        if (authServer) {
          await new Promise<void>((resolve) => authServer!.close(() => resolve()));
        }
      }
    } finally {
      if (prevPrimaryDomain === undefined) delete process.env.PRIMARY_DOMAIN;
      else process.env.PRIMARY_DOMAIN = prevPrimaryDomain;
      if (prevSmtpFrom === undefined) delete process.env.SMTP_FROM;
      else process.env.SMTP_FROM = prevSmtpFrom;
    }
  });

  it("rebrands council standpunten & fractielijn dynamically and allows configuring local council parties & passages without leaking Steenwijkerland parties", async () => {
    // Ensure we start from clean non-custom otherParties KV under Echt Hoogeveen branding
    setKvValue("otherPartiesManifestos", null);
    setKvValue("otherPartiesManifestosMeta", null);

    // Seed a council topic that still has legacy OSL text + 1 manual standpoint + 1 document
    mockDb.councilAgendaTopics = [
      {
        id: "notubiz-hoogeveen-test-1",
        title: "Woningbouw en participatie bij herontwikkeling Hollandscheveld",
        description: "Voorstel voor woningbouw en betrokkenheid van dorps- en wijkraden.",
        meetingTitle: "Raadsavond Hoogeveen",
        meetingDate: "2026-06-18",
        category: "Oordeelvorming - bespreekstukken",
        source: "notubiz",
        documents: [
          {
            id: "nbdoc-101",
            title: "Raadsvoorstel Woningbouw en Participatie Hollandscheveld",
            url: "https://api.notubiz.nl/document/101/1",
          },
        ],
        matchedStandpunten: [
          {
            id: "auto-1",
            hoofdstukNr: 1,
            hoofdstukTitel: "Bestuur & Participatie",
            standpuntNr: 1,
            standpuntTitel: "Volwaardige inspraak",
            standpuntText: "Inspraak voor inwoners.",
            stance: "genuanceerd",
            explanation:
              "Onafhankelijk Steenwijkerland (OSL) eist dat omwonenden en de betrokken dorps- of wijkraden vroegtijdig en volwaardig worden betrokken bij de besluitvorming.",
            relevanceScore: 80,
            matchedKeywords: ["participatie"],
            manuallyAdjusted: false,
          },
          {
            id: "manual-1",
            hoofdstukNr: 2,
            hoofdstukTitel: "Wonen",
            standpuntNr: 3,
            standpuntTitel: "Handmatige fractienotitie",
            standpuntText: "Wonen tekst",
            stance: "positief",
            explanation: "Eigen handmatige notitie over Onafhankelijk Steenwijkerland blijft onaangetast.",
            relevanceScore: 100,
            matchedKeywords: ["Handmatig gekoppeld"],
            manuallyAdjusted: true,
          },
        ],
        standpuntSummary: {
          total: 2,
          positiefCount: 1,
          negatiefCount: 0,
          genuanceerdCount: 1,
          primaryStance: "gemengd",
          summaryText:
            "Onafhankelijk Steenwijkerland herkent zowel positieve elementen als kritische aandachtspunten.",
        },
        otherPartiesStances: [
          {
            partyId: "BGL",
            partyName: "BGL",
            partyFullName: "BuitenGewoon Leefbaar (BGL)",
            stance: "positief",
            stanceLabel: "Waarschijnlijk voor",
            explanation: "Oude Steenwijkerland BGL passage",
          },
        ],
      },
    ];

    // 1. Under Echt Hoogeveen branding with no custom otherParties yet:
    // - effective other parties must be [] (zero Steenwijkerland BGL/CPB/STEM/PRO leak)
    expect(getEffectiveOtherPartiesManifestos()).toEqual([]);

    const rebranded = enrichTopicWithStandpunten(mockDb.councilAgendaTopics[0], {
      branding: getStandpuntBrandingContext(),
      otherPartiesManifestos: getEffectiveOtherPartiesManifestos(),
    });
    expect(rebranded.matchedStandpunten?.[0].explanation).toContain("Echt Hoogeveen (EH)");
    expect(rebranded.matchedStandpunten?.[0].explanation).not.toContain("Onafhankelijk Steenwijkerland");
    // Manually adjusted entry must stay untouched
    expect(rebranded.matchedStandpunten?.[1].explanation).toContain("Eigen handmatige notitie");
    expect(rebranded.standpuntSummary?.summaryText).toContain("Echt Hoogeveen");
    expect(rebranded.standpuntSummary?.summaryText).not.toContain("Onafhankelijk Steenwijkerland");
    // Stale BGL stance must be purged because configured Hoogeveen list is empty
    expect(rebranded.otherPartiesStances).toEqual([]);
    expect(rebranded.documents[0].otherPartiesStances).toEqual([]);

    // 2. Load Hoogeveen preset via admin API and verify all topics + documents are retroactively updated
    const presetRes = await requestJson(baseUrl, "POST", "/api/admin/party-settings/other-parties/preset", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { preset: "hoogeveen" },
    });
    expect(presetRes.status).toBe(200);
    expect(presetRes.json?.success).toBe(true);
    expect(presetRes.json?.manifestos?.length).toBe(9);
    expect(presetRes.json?.topicsUpdated).toBe(1);

    const updatedTopicAfterPreset = mockDb.councilAgendaTopics[0];
    expect(updatedTopicAfterPreset.otherPartiesStances).toHaveLength(9);
    expect(updatedTopicAfterPreset.otherPartiesStances.some((p: any) => p.partyId === "GBH")).toBe(true);
    expect(updatedTopicAfterPreset.otherPartiesStances.some((p: any) => p.partyId === "BGL")).toBe(false);
    expect(updatedTopicAfterPreset.documents[0].otherPartiesStances).toHaveLength(9);

    // 3. Save custom local parties & passages via PUT /api/admin/party-settings/other-parties
    const customPutRes = await requestJson(baseUrl, "PUT", "/api/admin/party-settings/other-parties", {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        manifestos: [
          {
            partyId: "GBH",
            partyName: "Gemeentebelangen Hoogeveen",
            partyFullName: "Gemeentebelangen Hoogeveen",
            programTitle: "Hoogeveen Vooruit 2026-2030",
            programPdfUrl: "/uploads/party-programs/gbh-2026.pdf",
            generalProfile: "Lokale partij in Hoogeveen.",
            passages: [
              {
                id: "gbh_custom_wonen",
                domain: "wonen",
                chapterOrSection: "Hoofdstuk Wonen (p. 4)",
                keywords: ["woningbouw", "hollandscheveld", "participatie"],
                defaultStance: "positief",
                stanceSummary: "GBH steunt woningbouw in de dorpen rond Hoogeveen met sterke dorpsbetrokkenheid.",
                verbatimQuote: "In elk dorp rond Hoogeveen bouwen we voor starters en senioren.",
              },
            ],
          },
          {
            partyId: "CU_HGV",
            partyName: "ChristenUnie Hoogeveen",
            partyFullName: "ChristenUnie Hoogeveen",
            programTitle: "Samen Hoogeveen 2026-2030",
            programPdfUrl: "",
            generalProfile: "Lokale ChristenUnie fractie.",
            passages: [],
          },
        ],
      },
    });
    expect(customPutRes.status).toBe(200);
    expect(customPutRes.json?.manifestos).toHaveLength(2);

    // Member endpoint returns the 2 configured Hoogeveen parties
    const memberGetRes = await requestJson(baseUrl, "GET", "/api/party-settings/other-parties", {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(memberGetRes.status).toBe(200);
    expect(memberGetRes.json?.manifestos).toHaveLength(2);
    expect(memberGetRes.json?.manifestos[0].partyName).toBe("Gemeentebelangen Hoogeveen");

    // Topic & document stances now match the 2 custom Hoogeveen parties with our exact passage
    const updatedTopicCustom = mockDb.councilAgendaTopics[0];
    expect(updatedTopicCustom.otherPartiesStances).toHaveLength(2);
    expect(updatedTopicCustom.otherPartiesStances[0].partyId).toBe("GBH");
    expect(updatedTopicCustom.otherPartiesStances[0].stance).toBe("positief");
    expect(updatedTopicCustom.otherPartiesStances[0].verbatimQuote).toContain("elk dorp rond Hoogeveen");
    expect(updatedTopicCustom.otherPartiesStances[1].stance).toBe("geen_standpunt");
    expect(updatedTopicCustom.documents[0].otherPartiesStances).toHaveLength(2);

    // 4. Verify default OSL deployment still preserves all 8 Steenwijkerland parties when no custom list is saved
    setKvValue("partySettings", null);
    setKvValue("otherPartiesManifestos", null);
    setKvValue("otherPartiesManifestosMeta", null);
    const oslManifestos = getEffectiveOtherPartiesManifestos();
    expect(oslManifestos).toHaveLength(8);
    expect(oslManifestos.some((m) => m.partyId === "BGL")).toBe(true);
    expect(oslManifestos.some((m) => m.partyId === "PRO")).toBe(true);
  });

  it("generates dynamic party-branded PWA manifest, compliant PNG icons, and HTML head tags with zero OSL leaks", async () => {
    const {
      buildDynamicPwaManifest,
      renderDynamicPwaIconPng,
      getPwaBrandSignature,
    } = await import("../server/pwaManifestService.js");
    const { getDefaultPartySettings } = await import("../server/partySettingsService.js");

    const oslDefaults = getDefaultPartySettings();
    const hoogeveenSettings = {
      ...oslDefaults,
      partyName: "Echt Hoogeveen",
      partyShortName: "EH",
      municipalityName: "Hoogeveen",
      primaryColor: "#1B3B6F",
      accentColor: "#F59E0B",
      mapPreset: "hoogeveen" as const,
      isBlankStarter: true,
    };

    const hoogeveenManifest = buildDynamicPwaManifest(hoogeveenSettings);
    const sig = getPwaBrandSignature(hoogeveenSettings);

    expect(hoogeveenManifest.id).toBe("/");
    expect(hoogeveenManifest.name).toBe("Echt Hoogeveen");
    expect(hoogeveenManifest.short_name).toBe("EH");
    expect(hoogeveenManifest.short_name.length).toBeLessThanOrEqual(12);
    expect(hoogeveenManifest.theme_color).toBe("#1B3B6F");
    expect(hoogeveenManifest.description).toContain("Echt Hoogeveen");
    expect(hoogeveenManifest.description).toContain("Hoogeveen");
    expect(JSON.stringify(hoogeveenManifest)).not.toContain("Onafhankelijk Steenwijkerland");
    expect(JSON.stringify(hoogeveenManifest)).not.toContain("osl2");
    expect(hoogeveenManifest.icons.some((i) => i.sizes === "192x192" && i.src.includes(sig))).toBe(true);
    expect(hoogeveenManifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBe(true);

    // Verify dynamic PNG icon rendering produces real PNGs distinct from static OSL icon
    const hoogeveen192 = await renderDynamicPwaIconPng("192", hoogeveenSettings);
    const hoogeveenMaskable = await renderDynamicPwaIconPng("maskable-512", hoogeveenSettings);
    const osl192 = await renderDynamicPwaIconPng("192", oslDefaults);

    expect(hoogeveen192).not.toBeNull();
    expect(hoogeveenMaskable).not.toBeNull();
    expect(osl192).not.toBeNull();
    // PNG magic bytes: 89 50 4E 47
    expect(hoogeveen192!.buffer.subarray(0, 4).toString("hex")).toBe("89504e47");
    expect(hoogeveenMaskable!.buffer.subarray(0, 4).toString("hex")).toBe("89504e47");
    expect(Buffer.compare(hoogeveen192!.buffer, osl192!.buffer)).not.toBe(0);
  });

  it("renders dynamic SSR & client page titles, geo tags, OG tags, and JSON-LD without OSL leaks for Echt Hoogeveen", async () => {
    const fs = await import("fs");
    const { getPageMetadata, injectMetadataIntoHtml } = await import("../server/metaGenerator.js");
    const { getRouteFallbackSeo } = await import("../lib/seoHead.js");
    const { getDefaultPartySettings } = await import("../server/partySettingsService.js");

    const indexHtml = fs.readFileSync(path.join(process.cwd(), "index.html"), "utf-8");
    const oslDefaults = getDefaultPartySettings();
    const hoogeveenSettings = {
      ...oslDefaults,
      partyName: "Echt Hoogeveen",
      partyShortName: "EH",
      slogan: "Voor alle inwoners van Hoogeveen",
      municipalityName: "Hoogeveen",
      provinceName: "Drenthe",
      provinceProvider: "drenthe_go" as const,
      mapPreset: "hoogeveen" as const,
      mapCenterLat: 52.7242,
      mapCenterLng: 6.4761,
      mapCenterName: "Hoogeveen",
      heroBackgroundUrl: "/uploads/hoogeveen-hero.jpg",
      logoUrl: "/uploads/echt-hoogeveen-logo.png",
      isBlankStarter: false,
    };

    const prevSettings = getKvValue("partySettings");
    try {
      setKvValue("partySettings", hoogeveenSettings);

      const hoogeveenDb = {
        fractieleden: [
          { id: "eh-1", name: "Rolinka Klooster", role: "Fractievoorzitter", type: "Raadslid" },
          { id: "eh-2", name: "Harald Knegt", role: "Raadslid", type: "Raadslid" },
        ],
        wijken: [{ slug: "hollandscheveld", naam: "Hollandscheveld", type: "Dorp", gemeente: "Hoogeveen" }],
        news: [],
        events: [],
        videos: [],
      };

      for (const route of ["/", "/fractie", "/nieuws", "/agenda", "/wijken-en-kernen", "/standpunten", "/raadspaneel"]) {
        const meta = getPageMetadata(route, "hoogeveen.onafhankelijksteenwijkerland.nl", hoogeveenDb);
        const rendered = injectMetadataIntoHtml(indexHtml, meta);

        expect(meta.title).toContain("Echt Hoogeveen");
        expect(meta.title).not.toContain("Onafhankelijk Steenwijkerland");
        expect(rendered).toContain(`<title>${meta.title.replace(/&/g, "&amp;")}</title>`);
        expect(rendered).toContain('meta name="author" content="Echt Hoogeveen"');
        expect(rendered).toContain('meta name="geo.region" content="NL-DR"');
        expect(rendered).toContain('meta name="geo.placename" content="Hoogeveen"');
        expect(rendered).not.toContain("@OnafhankelijkSL");
        expect(rendered).not.toContain("Onafhankelijk Steenwijkerland");
        expect(rendered).not.toContain("Sammy van Andel");

        const clientFallback = getRouteFallbackSeo(route, hoogeveenSettings);
        expect(clientFallback.title).toContain("Echt Hoogeveen");
        expect(clientFallback.title).not.toContain("Onafhankelijk Steenwijkerland");
      }

      // Verify OSL defaults remain intact when OSL is active
      setKvValue("partySettings", null);
      const oslFractieMeta = getPageMetadata("/fractie", "onafhankelijksteenwijkerland.nl", {
        fractieleden: [],
      });
      expect(oslFractieMeta.title).toBe("Onze Fractie & Raadsleden | Onafhankelijk Steenwijkerland");
      const oslHtml = injectMetadataIntoHtml(indexHtml, oslFractieMeta);
      expect(oslHtml).toContain('meta name="geo.region" content="NL-OV"');
      expect(oslHtml).toContain('meta name="geo.placename" content="Steenwijkerland"');
    } finally {
      setKvValue("partySettings", prevSettings ?? null);
    }
  });
});

