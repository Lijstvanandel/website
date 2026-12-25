// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import bcrypt from "bcryptjs";
import express from "express";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { isPubliclyKnownPassword } from "../server/publicPasswords.js";

const EXAMPLE_LISTS = [
  "news", "podcasts", "events", "contactMessages", "faqs", "stemgedrag", "qrLocations", "stellingen",
  "councilResearchItems", "treasurerAccounts", "treasurerInvoices", "treasurerAfdrachten", "treasurerBudget",
  "secretaryMeetings", "secretaryActions", "chairmanFractieInterviews", "chairmanCoffeeChats",
  "chairmanFractieAttendances", "chairmanCommittees",
];

const OWN_ADMIN_PASSWORD = "EigenBeheerWachtwoord-2026";

describe("getDb bij het opstarten", () => {
  let dir: string;

  beforeEach(() => {
    // Uitgestelde schrijfacties van een vorige start mogen niet in de map van de volgende test belanden
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "osl-dbstore-"));
    vi.stubEnv("DATABASE_PATH", path.join(dir, "database.sqlite"));
    vi.stubEnv("CRM_VAULT_DATABASE_PATH", path.join(dir, "vault.sqlite"));
    vi.stubEnv("CRM_VAULT_ENCRYPTION_KEY", "a".repeat(64));
    vi.stubEnv("PARTY_SEED_MODE", "osl");
    vi.stubEnv("ADMIN_PASSWORD", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Laadt de servermodules opnieuw, zoals bij een herstart van de site. */
  async function startServer() {
    vi.resetModules();
    const sqlite = await import("../server/sqliteDatabase.js");
    const vault = await import("../server/vaultDatabase.js");
    await sqlite.initDatabase();
    const { getDb, saveDb } = await import("../server/dbStore.js");
    const stop = () => {
      sqlite.persistSqlite();
      vault.persistVaultSqlite();
    };
    return { getDb, saveDb, stop };
  }

  it("maakt op een lege server geen voorbeeldgegevens of accounts aan", async () => {
    const { getDb } = await startServer();
    const db = getDb();

    for (const key of EXAMPLE_LISTS) expect(db[key], key).toEqual([]);
    expect(db.users).toEqual([]);
    expect(db.treasurerSettings).toBeNull();
    expect(db.treasurerKascommissie).toBeNull();
    expect(db.secretaryCompliance).toBeUndefined();
    expect(db.chairmanDailyBoard.organisatieDocs).toEqual([]);
    expect(db.documents.every((d: any) => d.category === "Juridisch & Privacy")).toBe(true);

    expect(db.fractieleden.length).toBeGreaterThan(0);
    expect(db.categories.length).toBeGreaterThan(0);
    expect(db.wijken.length).toBeGreaterThan(0);
  });

  it("vult lijsten die een beheerder leeg heeft gemaakt niet opnieuw", async () => {
    const first = await startServer();
    const db = first.getDb();
    for (const key of ["fractieleden", "speerpunten", "categories", "loginBenefits"]) db[key] = [];
    first.saveDb(db);
    first.stop();

    const again = (await startServer()).getDb();
    for (const key of ["fractieleden", "speerpunten", "categories", "loginBenefits", ...EXAMPLE_LISTS]) {
      expect(again[key], key).toEqual([]);
    }
  });

  it("laat bestaande gegevens en accounts ongemoeid", async () => {
    const first = await startServer();
    const db = first.getDb();
    const invoice = { id: "inv-1", description: "Bestaande factuur", amount: 10 };
    const user = { id: "u1", username: "penningmeester", role: "penningmeester", password: "bestaande-hash" };
    db.treasurerInvoices = [invoice];
    db.users = [user];
    db.news = [{ id: "n1", title: "Bestaand bericht" }];
    first.saveDb(db);
    first.stop();

    const again = (await startServer()).getDb();
    expect(again.treasurerInvoices).toEqual([invoice]);
    expect(again.users).toHaveLength(1);
    expect(again.users[0]).toMatchObject(user);
    expect(again.news).toEqual([{ id: "n1", title: "Bestaand bericht" }]);
  });

  it("bewaart lidmaatschapsinstellingen bij een herstart, ook met een oude lege kopie in kv_store", async () => {
    const first = await startServer();
    const db = first.getDb();
    first.saveDb({ membershipSettings: null });
    first.saveDb({ ...db, membershipSettings: { ...db.membershipSettings, amount: 30 } });
    first.stop();

    expect((await startServer()).getDb().membershipSettings.amount).toBe(30);
  });

  it("haalt het verzonnen standaardrekeningnummer weg, maar laat een echt nummer staan", async () => {
    for (const [stored, expected] of [
      ["NL91 RBRB 0823 4192 11", ""],
      ["NL91 ABNA 0417 1643 00", "NL91 ABNA 0417 1643 00"],
    ]) {
      const first = await startServer();
      const db = first.getDb();
      first.saveDb({ ...db, membershipSettings: { ...db.membershipSettings, bankIban: stored } });
      first.stop();
      expect((await startServer()).getDb().membershipSettings.bankIban).toBe(expected);
    }
  });

  it("zet het startprofiel van een partnerpartij na verwijderen niet terug", async () => {
    vi.stubEnv("PARTY_SEED_MODE", "blank");
    const first = await startServer();
    const db = first.getDb();
    expect(db.fractieleden).toHaveLength(1);
    expect(db.users).toEqual([]);
    db.fractieleden = [];
    db.news = [];
    first.saveDb(db);
    first.stop();

    const again = (await startServer()).getDb();
    expect(again.fractieleden).toEqual([]);
    expect(again.news).toEqual([]);
  });

  it("maakt alleen een beheerder aan met een eigen ADMIN_PASSWORD", async () => {
    for (const unsafe of ["admin123", "tekort", "vervang_dit_door_een_sterk_beheerderswachtwoord"]) {
      vi.stubEnv("ADMIN_PASSWORD", unsafe);
      expect((await startServer()).getDb().users, unsafe).toEqual([]);
    }

    vi.stubEnv("ADMIN_PASSWORD", OWN_ADMIN_PASSWORD);
    const { users } = (await startServer()).getDb();
    expect(users.map((u: any) => u.role)).toEqual(["admin"]);
    expect(await bcrypt.compare(OWN_ADMIN_PASSWORD, users[0].password)).toBe(true);
  });
});

describe("inloggen met een openbaar standaardwachtwoord", () => {
  it("wordt geweigerd, ook bij een bestaand account", async () => {
    vi.stubEnv("CAPTCHA_PROVIDER", "off");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { createAuthUsersRouter } = await import("../server/routes/authUsersRoutes.js");
    const user = {
      id: "u1",
      username: "penningmeester",
      role: "penningmeester",
      isActive: true,
      password: bcrypt.hashSync("penningmeester123", 4),
    };
    const pass = (_req: any, _res: any, next: any) => next();
    const app = express();
    app.use(express.json());
    app.use(
      createAuthUsersRouter({
        getDb: () => ({ users: [user] }),
        saveDb: () => {},
        jwtSecret: "unit-test-jwt-secret-key-2026-abcdef",
        upload: { single: () => pass },
        requireAuth: pass,
        requireAdmin: pass,
        requireTreasurerOrAdmin: pass,
        requireSecretaryOrAdmin: pass,
        requireBoardOrAdmin: pass,
        requireKeyUserOrAdmin: pass,
        requireNewsletterEnabled: pass,
        loginLimiter: pass,
        forgotPasswordLimiter: pass,
        registerLimiter: pass,
        getSafeUserWithMembership: (u: any) => ({ id: u.id }),
      } as any)
    );
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });

    const login = (password: string) =>
      fetch(`http://127.0.0.1:${(server.address() as any).port}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "penningmeester", password }),
      });

    try {
      const blocked = await login("penningmeester123");
      expect(blocked.status).toBe(403);
      expect((await blocked.json()).code).toBe("DEFAULT_PASSWORD_BLOCKED");
      expect(blocked.headers.get("set-cookie")).toBeNull();

      user.password = bcrypt.hashSync(OWN_ADMIN_PASSWORD, 4);
      expect((await login(OWN_ADMIN_PASSWORD)).status).toBe(200);
    } finally {
      server.close();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  it("herkent alleen de openbaar bekende wachtwoorden", () => {
    expect(isPubliclyKnownPassword("voorzitter123")).toBe(true);
    expect(isPubliclyKnownPassword(OWN_ADMIN_PASSWORD)).toBe(false);
  });
});
