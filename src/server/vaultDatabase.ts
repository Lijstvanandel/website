import fs from "fs";
import path from "path";
import crypto from "crypto";

// Dynamically resolve isolated sensitive CRM Vault path & key directory at runtime
// so CRM_VAULT_DATABASE_PATH loaded from /etc/osl/website.env via ensureEnvLoaded() is always honored.
function resolveVaultSqliteFile(): string {
  const configured = (process.env.CRM_VAULT_DATABASE_PATH || "").trim();
  return configured ? path.resolve(configured) : path.join(process.cwd(), "vault_crm_sensitive.sqlite");
}

function getVaultKeyPaths() {
  const keyDir = (process.env.CRM_VAULT_KEY_DIR || "").trim() || path.dirname(resolveVaultSqliteFile());
  return {
    keyFile: path.join(keyDir, ".vault_master.key"),
    backupFile: path.join(keyDir, ".vault_master.key.bak"),
    safeFile: path.join(keyDir, ".vault_master.key.vault_backup"),
  };
}

// Known historical master encryption keys — STRICTLY READ-ONLY migration decrypt fallbacks.
// Never used to encrypt new records or written as active .vault_master.key.
const LEGACY_HISTORICAL_MASTER_KEYS = [
  "9a2e13fab2bcda87911d0ddd90289bc954acd422e4b47facd6d00980bff01417",
];

let vaultSqliteDb: any = null;
let vaultSaveTimeout: NodeJS.Timeout | null = null;
let masterEncryptionKey: Buffer | null = null;
let isPersistingVault = false;
let pendingVaultPersist = false;

export function isLegacyMasterKeyString(candidate: string | null | undefined): boolean {
  const clean = String(candidate || "").trim().toLowerCase();
  if (!clean) return false;
  return LEGACY_HISTORICAL_MASTER_KEYS.some((legacy) => legacy.toLowerCase() === clean);
}

function writeKeyFileAtomically(filePath: string, keyHexOrString: string): void {
  const parentDir = path.dirname(filePath);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, keyHexOrString, { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

// Sensitive table definitions strictly isolated in the Vault
export const SENSITIVE_TABLE_NAMES = [
  "belafspraken",
  "contactMessages",
  "stellingSubmissions",
  "newsletterSubscribers",
  "eventTickets",
  "eventCancellations",
  "donations",
  "users",
  "pushSubscriptions",
  "pushLogs",
  "auditLogs",
  "treasurerAccounts",
  "treasurerInvoices",
  "treasurerAfdrachten",
  "treasurerBudget",
  "treasurerKascommissie",
  "treasurerSettings",
  "internalCouncilStrategy",
] as const;

export type SensitiveTable = (typeof SENSITIVE_TABLE_NAMES)[number];

const VAULT_TABLE_DEFINITIONS: { [table: string]: string } = {
  belafspraken: "CREATE TABLE IF NOT EXISTS belafspraken (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  contactMessages: "CREATE TABLE IF NOT EXISTS contactMessages (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  stellingSubmissions: "CREATE TABLE IF NOT EXISTS stellingSubmissions (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  newsletterSubscribers: "CREATE TABLE IF NOT EXISTS newsletterSubscribers (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  eventTickets: "CREATE TABLE IF NOT EXISTS eventTickets (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  eventCancellations: "CREATE TABLE IF NOT EXISTS eventCancellations (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  donations: "CREATE TABLE IF NOT EXISTS donations (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  users: "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  pushSubscriptions: "CREATE TABLE IF NOT EXISTS pushSubscriptions (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  pushLogs: "CREATE TABLE IF NOT EXISTS pushLogs (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  auditLogs: "CREATE TABLE IF NOT EXISTS auditLogs (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  treasurerAccounts: "CREATE TABLE IF NOT EXISTS treasurerAccounts (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  treasurerInvoices: "CREATE TABLE IF NOT EXISTS treasurerInvoices (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  treasurerAfdrachten: "CREATE TABLE IF NOT EXISTS treasurerAfdrachten (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  treasurerBudget: "CREATE TABLE IF NOT EXISTS treasurerBudget (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  treasurerKascommissie: "CREATE TABLE IF NOT EXISTS treasurerKascommissie (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  treasurerSettings: "CREATE TABLE IF NOT EXISTS treasurerSettings (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  internalCouncilStrategy: "CREATE TABLE IF NOT EXISTS internalCouncilStrategy (id TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
  vault_kv: "CREATE TABLE IF NOT EXISTS vault_kv (key TEXT PRIMARY KEY, ciphertext TEXT, iv TEXT, authTag TEXT, updatedAt TEXT)",
};

function saveKeyBackups(keyHexOrString: string, forceOverwrite = false) {
  try {
    const { backupFile, safeFile } = getVaultKeyPaths();
    for (const bPath of [backupFile, safeFile]) {
      if (forceOverwrite || !fs.existsSync(bPath)) {
        writeKeyFileAtomically(bPath, keyHexOrString);
      } else {
        // Automatically replace backup if it still holds the legacy hardcoded key
        try {
          const existing = fs.readFileSync(bPath, "utf-8").trim();
          if (isLegacyMasterKeyString(existing)) {
            writeKeyFileAtomically(bPath, keyHexOrString);
          }
        } catch {
          // ignore read error
        }
      }
    }
  } catch (_e) {
    // Ignore permissions issues
  }
}

/**
 * Obtain all candidate encryption keys (active key, environment, backups, historical keys).
 * Guarantees that records encrypted under prior deployments or keys remain decryptable.
 */
export function getAllCandidateEncryptionKeys(): Buffer[] {
  const keys: Buffer[] = [];
  const seen = new Set<string>();

  const addKeyBuffer = (buf: Buffer | null | undefined) => {
    if (!buf || buf.length !== 32) return;
    const hex = buf.toString("hex");
    if (!seen.has(hex)) {
      seen.add(hex);
      keys.push(buf);
    }
  };

  // 1. Current active master key if already resolved
  if (masterEncryptionKey) {
    addKeyBuffer(masterEncryptionKey);
  }

  // 2. Explicit environment variable
  const envKey = process.env.CRM_VAULT_ENCRYPTION_KEY;
  if (envKey && envKey.trim().length >= 32) {
    addKeyBuffer(crypto.createHash("sha256").update(envKey.trim()).digest());
    if (envKey.trim().length === 64) {
      try {
        addKeyBuffer(Buffer.from(envKey.trim(), "hex"));
      } catch (_e) {
        // Ignore invalid hex
      }
    }
  }

  // 3. Local key files (vault dir + legacy process.cwd() fallbacks for zero-downtime migration)
  const { keyFile, backupFile, safeFile } = getVaultKeyPaths();
  const candidateFiles = Array.from(
    new Set([
      keyFile,
      backupFile,
      safeFile,
      path.join(process.cwd(), ".vault_master.key"),
      path.join(process.cwd(), ".vault_master.key.bak"),
      path.join(process.cwd(), ".vault_master.key.vault_backup"),
      path.join(process.cwd(), "data", ".vault_master.key"),
    ])
  );

  for (const fPath of candidateFiles) {
    if (fs.existsSync(fPath)) {
      try {
        const fileContent = fs.readFileSync(fPath, "utf-8").trim();
        if (fileContent.length >= 32) {
          addKeyBuffer(crypto.createHash("sha256").update(fileContent).digest());
          if (fileContent.length === 64) {
            try {
              addKeyBuffer(Buffer.from(fileContent, "hex"));
            } catch (_e) {
              // Ignore invalid hex in key file
            }
          }
        }
      } catch (_e) {
        // Ignore inaccessible key file
      }
    }
  }

  // 4. Known historical master keys (strictly read-only migration decrypt fallbacks)
  for (const histKey of LEGACY_HISTORICAL_MASTER_KEYS) {
    addKeyBuffer(crypto.createHash("sha256").update(histKey).digest());
    try {
      addKeyBuffer(Buffer.from(histKey, "hex"));
    } catch (_e) {
      // Ignore invalid hex
    }
  }

  // 5. Deterministic fallback derived from server JWT secret if configured
  const jwtSecret = process.env.JWT_SECRET;
  if (jwtSecret && jwtSecret.length >= 16) {
    addKeyBuffer(crypto.createHash("sha256").update(`vault_salt_${jwtSecret}`).digest());
  }

  return keys;
}

/**
 * Obtain or initialize the AES-256-GCM master encryption key.
 * - Uses CRM_VAULT_ENCRYPTION_KEY env var when configured.
 * - Otherwise loads a unique persistent key from .vault_master.key (or backup).
 * - If no key exists yet, OR if the existing key file still holds the legacy hardcoded
 *   historical key, automatically generates a unique 256-bit random key and persists it
 *   with chmod 0600 (legacy rows are transparently re-encrypted on initVaultDatabase).
 */
export function getOrCreateMasterEncryptionKey(): Buffer {
  if (masterEncryptionKey) return masterEncryptionKey;

  const envKey = process.env.CRM_VAULT_ENCRYPTION_KEY;
  if (envKey && envKey.trim().length >= 32 && !isLegacyMasterKeyString(envKey)) {
    // Keep explicit .env master key exclusively in environment memory (never mirror plaintext secret onto disk)
    masterEncryptionKey = crypto.createHash("sha256").update(envKey.trim()).digest();
    return masterEncryptionKey;
  }

  const { keyFile, backupFile, safeFile } = getVaultKeyPaths();

  // Check primary key file (ignore if it still holds the hardcoded legacy key — trigger rotation)
  if (fs.existsSync(keyFile)) {
    try {
      const fileContent = fs.readFileSync(keyFile, "utf-8").trim();
      if (fileContent.length >= 32 && !isLegacyMasterKeyString(fileContent)) {
        masterEncryptionKey = crypto.createHash("sha256").update(fileContent).digest();
        saveKeyBackups(fileContent);
        return masterEncryptionKey;
      }
    } catch (err) {
      console.warn("[CRM-VAULT] Kon bestaande sleutel niet lezen, inspecteer back-up:", err);
    }
  }

  // Check backup key files if primary was deleted (ignore legacy hardcoded key)
  for (const backupPath of [backupFile, safeFile]) {
    if (fs.existsSync(backupPath)) {
      try {
        const fileContent = fs.readFileSync(backupPath, "utf-8").trim();
        if (fileContent.length >= 32 && !isLegacyMasterKeyString(fileContent)) {
          masterEncryptionKey = crypto.createHash("sha256").update(fileContent).digest();
          try {
            writeKeyFileAtomically(keyFile, fileContent);
            console.log(`[CRM-VAULT] Unieke sleutel hersteld vanuit back-up: ${backupPath}`);
          } catch (_e) {
            // Ignore write permission error
          }
          return masterEncryptionKey;
        }
      } catch (_e) {
        // Ignore backup read error
      }
    }
  }

  // Generate a fresh, cryptographically unique 256-bit master key for this deployment
  const freshUniqueMasterHex = crypto.randomBytes(32).toString("hex");
  try {
    writeKeyFileAtomically(keyFile, freshUniqueMasterHex);
    saveKeyBackups(freshUniqueMasterHex, true);
    console.log("[CRM-VAULT] Nieuwe unieke 256-bit master encryptiesleutel gegenereerd en veilig opgeslagen (0600).");
  } catch (err) {
    console.warn("[CRM-VAULT] Kon unieke sleutel niet opslaan met chmod 0600:", err);
  }
  masterEncryptionKey = crypto.createHash("sha256").update(freshUniqueMasterHex).digest();
  return masterEncryptionKey;
}

function decryptWithSingleKey(
  row: { ciphertext: string; iv: string; authTag: string },
  key: Buffer
): { ok: true; data: any } | { ok: false } {
  try {
    const iv = Buffer.from(row.iv, "base64");
    const authTag = Buffer.from(row.authTag, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(row.ciphertext, "base64", "utf8");
    decrypted += decipher.final("utf8");
    return { ok: true, data: JSON.parse(decrypted) };
  } catch {
    return { ok: false };
  }
}

/**
 * Transparently re-encrypts any Vault rows still encrypted under a legacy/historical key
 * using the active unique 256-bit master key without data loss.
 */
export function reencryptLegacyVaultRows(dbInstance: any = vaultSqliteDb): {
  reencryptedRows: number;
  tablesProcessed: number;
} {
  if (!dbInstance) return { reencryptedRows: 0, tablesProcessed: 0 };
  const activeKey = getOrCreateMasterEncryptionKey();
  let reencryptedRows = 0;
  let tablesProcessed = 0;

  for (const tableName of Object.keys(VAULT_TABLE_DEFINITIONS)) {
    const pkCol = tableName === "vault_kv" ? "key" : "id";
    try {
      const res = dbInstance.exec(`SELECT ${pkCol}, ciphertext, iv, authTag FROM ${tableName}`);
      if (!res || res.length === 0 || !res[0].values || res[0].values.length === 0) {
        continue;
      }
      tablesProcessed++;
      const updates: Array<{ pk: string; ciphertext: string; iv: string; authTag: string }> = [];
      for (const v of res[0].values) {
        const pk = String(v[0]);
        const row = { ciphertext: String(v[1] || ""), iv: String(v[2] || ""), authTag: String(v[3] || "") };
        if (!row.ciphertext || !row.iv || !row.authTag) continue;

        // Fast path: already encrypted under the current active key
        if (decryptWithSingleKey(row, activeKey).ok) {
          continue;
        }

        // Legacy fallback decrypt -> immediately re-encrypt under the unique active key
        const legacyData = decryptVaultPayload(row);
        if (legacyData !== null) {
          const reencrypted = encryptVaultPayload(legacyData);
          updates.push({
            pk,
            ciphertext: reencrypted.ciphertext,
            iv: reencrypted.iv,
            authTag: reencrypted.authTag,
          });
        }
      }

      if (updates.length > 0) {
        const nowIso = new Date().toISOString();
        dbInstance.run("BEGIN TRANSACTION;");
        try {
          for (const u of updates) {
            dbInstance.run(
              `UPDATE ${tableName} SET ciphertext = ?, iv = ?, authTag = ?, updatedAt = ? WHERE ${pkCol} = ?`,
              [u.ciphertext, u.iv, u.authTag, nowIso, u.pk]
            );
          }
          dbInstance.run("COMMIT;");
          reencryptedRows += updates.length;
        } catch (txErr) {
          try {
            dbInstance.run("ROLLBACK;");
          } catch {
            // ignore rollback error
          }
          console.error(`[CRM-VAULT HERENCRYPTIE FOUT] Tabel '${tableName}':`, txErr);
        }
      }
    } catch {
      // Table may not exist yet
    }
  }

  if (reencryptedRows > 0 && dbInstance === vaultSqliteDb) {
    persistVaultSqlite();
    console.log(
      `[CRM-VAULT HERENCRYPTIE] ${reencryptedRows} bestaande records in ${tablesProcessed} tabellen transparant herversleuteld met de unieke 256-bit hoofdsleutel.`
    );
  }

  return { reencryptedRows, tablesProcessed };
}

/**
 * AES-256-GCM Encryption at Rest helper
 */
export function encryptVaultPayload(data: any): { ciphertext: string; iv: string; authTag: string } {
  const key = getOrCreateMasterEncryptionKey();
  const iv = crypto.randomBytes(12); // 96-bit IV recommended for GCM
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

  const serialized = JSON.stringify(data);
  let encrypted = cipher.update(serialized, "utf8", "base64");
  encrypted += cipher.final("base64");
  const authTag = cipher.getAuthTag().toString("base64");

  return {
    ciphertext: encrypted,
    iv: iv.toString("base64"),
    authTag,
  };
}

/**
 * AES-256-GCM Decryption helper
 * Tries the active key first, then falls back through all known candidate keys.
 */
export function decryptVaultPayload(row: { ciphertext: string; iv: string; authTag: string } | null | undefined): any {
  if (!row || !row.ciphertext || !row.iv || !row.authTag) return null;

  const candidateKeys = getAllCandidateEncryptionKeys();
  const iv = Buffer.from(row.iv, "base64");
  const authTag = Buffer.from(row.authTag, "base64");

  for (const key of candidateKeys) {
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(authTag);

      let decrypted = decipher.update(row.ciphertext, "base64", "utf8");
      decrypted += decipher.final("utf8");
      return JSON.parse(decrypted);
    } catch (_e) {
      // Continue to next candidate key
    }
  }

  // All candidate keys failed to authenticate or decrypt this record
  return null;
}

/**
 * Initialize isolated physical SQLite database for sensitive CRM & Strategy
 */
export async function initVaultDatabase(sqlInstance: any) {
  if (vaultSqliteDb) return vaultSqliteDb;

  getOrCreateMasterEncryptionKey();

  const vaultFilePath = resolveVaultSqliteFile();
  if (fs.existsSync(vaultFilePath)) {
    try {
      const fileBuffer = fs.readFileSync(vaultFilePath);
      vaultSqliteDb = new sqlInstance.Database(fileBuffer);
      console.log(`[CRM-VAULT] Bestaande kluis succesvol ingeladen met AES-256-GCM encryptie: ${vaultFilePath}`);
    } catch (err: any) {
      console.error("[CRM-VAULT FOUT] Kon vault database niet lezen, nieuwe wordt aangemaakt:", err);
      vaultSqliteDb = new sqlInstance.Database();
    }
  } else {
    vaultSqliteDb = new sqlInstance.Database();
    console.log(`[CRM-VAULT] Nieuwe geïsoleerde CRM-Vault database aangemaakt op disk: ${vaultFilePath}`);
  }

  vaultSqliteDb.run("PRAGMA journal_mode = WAL;");
  vaultSqliteDb.run("PRAGMA synchronous = NORMAL;");

  for (const table of Object.keys(VAULT_TABLE_DEFINITIONS)) {
    vaultSqliteDb.run(VAULT_TABLE_DEFINITIONS[table]);
  }

  // Transparently migrate any rows still encrypted with a historical/legacy key to the unique active key
  reencryptLegacyVaultRows(vaultSqliteDb);

  persistVaultSqlite();
  return vaultSqliteDb;
}

/**
 * Persist Vault SQLite database to disk atomically
 */
export function persistVaultSqlite() {
  if (!vaultSqliteDb) return;
  if (isPersistingVault) {
    pendingVaultPersist = true;
    return;
  }
  isPersistingVault = true;
  let tempFile = "";
  try {
    const vaultFilePath = resolveVaultSqliteFile();
    const parentDir = path.dirname(vaultFilePath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }
    const data = vaultSqliteDb.export();
    const buffer = Buffer.from(data);
    tempFile = `${vaultFilePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tempFile, buffer, { mode: 0o600 });
    fs.renameSync(tempFile, vaultFilePath);
  } catch (err: any) {
    console.error("[CRM-VAULT PERSIST FOUT]:", err);
    if (tempFile) {
      try {
        if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
      } catch {
        // ignore temp cleanup failure
      }
    }
  } finally {
    isPersistingVault = false;
    if (pendingVaultPersist) {
      pendingVaultPersist = false;
      scheduleVaultPersist();
    }
  }
}

export function scheduleVaultPersist() {
  if (vaultSaveTimeout) clearTimeout(vaultSaveTimeout);
  vaultSaveTimeout = setTimeout(() => {
    persistVaultSqlite();
  }, 50);
}

const vaultTableSignatures = new Map<string, string>();
const undecryptableVaultTables = new Set<string>();

function computeVaultSignature(data: any): string {
  if (!data) return "null";
  try {
    const serialized = JSON.stringify(data);
    return crypto.createHash("sha1").update(serialized).digest("base64");
  } catch {
    return String(Math.random());
  }
}

/**
 * Atomically save or update a single record in a sensitive table in CRM-Vault
 * Lightning fast: encrypts only this record and updates in-place via PRIMARY KEY
 */
export function saveVaultItem(tableName: SensitiveTable, item: any) {
  if (!vaultSqliteDb || !item) return;
  try {
    const itemId = String(item.id || item.email || item.username || item.key);
    if (!itemId) return;
    if (tableName === "users" && typeof item === "object" && item !== null) {
      item.securityUpdatedAt = new Date().toISOString();
    }
    const encrypted = encryptVaultPayload(item);
    const nowIso = new Date().toISOString();
    vaultSqliteDb.run(
      `INSERT OR REPLACE INTO ${tableName} (id, ciphertext, iv, authTag, updatedAt) VALUES (?, ?, ?, ?, ?)`,
      [itemId, encrypted.ciphertext, encrypted.iv, encrypted.authTag, nowIso]
    );
    vaultTableSignatures.delete(tableName);
    scheduleVaultPersist();
  } catch (err) {
    console.error(`[CRM-VAULT SAVE ITEM FOUT] Kon item '${tableName}' niet opslaan:`, err);
  }
}

/**
 * Preserve newer authoritative security fields (2FA secrets/recovery codes, TOTP replay step,
 * tokenVersion, active state, password hash) already persisted in Vault when an older in-memory
 * db snapshot triggers a full-table saveDb(db).
 */
export function mergeAuthoritativeVaultUsers(incomingUsers: any[]): any[] {
  if (!vaultSqliteDb || !Array.isArray(incomingUsers)) return incomingUsers;
  const vaultUsers = loadVaultTable("users");
  if (!Array.isArray(vaultUsers) || vaultUsers.length === 0) return incomingUsers;

  const vaultById = new Map<string, any>();
  for (const vu of vaultUsers) {
    const vid = String(vu?.id || vu?.username || vu?.email || "");
    if (vid) vaultById.set(vid, vu);
  }

  return incomingUsers.map((incoming) => {
    if (!incoming || typeof incoming !== "object") return incoming;
    const uid = String(incoming.id || incoming.username || incoming.email || "");
    const existing = uid ? vaultById.get(uid) : null;
    if (!existing) return incoming;

    const merged = { ...incoming };
    const existingTv = Number(existing.tokenVersion || 1);
    const incomingTv = Number(incoming.tokenVersion || 1);
    if (existingTv > incomingTv) {
      merged.tokenVersion = existingTv;
    }

    const existingStep = Number(existing.twoFactorLastUsedStep || 0);
    const incomingStep = Number(incoming.twoFactorLastUsedStep || 0);
    if (existingStep > incomingStep) {
      merged.twoFactorLastUsedStep = existingStep;
    }

    const existingSecMs = existing.securityUpdatedAt ? Date.parse(existing.securityUpdatedAt) : 0;
    const incomingSecMs = incoming.securityUpdatedAt ? Date.parse(incoming.securityUpdatedAt) : 0;
    if (Number.isFinite(existingSecMs) && existingSecMs > (Number.isFinite(incomingSecMs) ? incomingSecMs : 0)) {
      merged.twoFactorEnabled = existing.twoFactorEnabled;
      merged.twoFactorSecret = existing.twoFactorSecret;
      merged.twoFactorPendingSecret = existing.twoFactorPendingSecret;
      merged.twoFactorRecoveryCodes = existing.twoFactorRecoveryCodes;
      merged.twoFactorEnabledAt = existing.twoFactorEnabledAt;
      merged.isActive = existing.isActive;
      merged.role = existing.role;
      merged.portalApproved = existing.portalApproved;
      merged.password = existing.password;
      merged.securityUpdatedAt = existing.securityUpdatedAt;
    }

    return merged;
  });
}

/**
 * Atomically delete a single record in a sensitive table in CRM-Vault
 */
export function deleteVaultItem(tableName: SensitiveTable, itemId: string) {
  if (!vaultSqliteDb || !itemId) return;
  try {
    vaultSqliteDb.run(`DELETE FROM ${tableName} WHERE id = ?`, [String(itemId)]);
    vaultTableSignatures.delete(tableName);
    scheduleVaultPersist();
  } catch (err) {
    console.error(`[CRM-VAULT DELETE ITEM FOUT] Kon item '${tableName}' niet verwijderen:`, err);
  }
}

/**
 * Load array records from a sensitive table, decrypting on the fly.
 * NEVER auto-deletes undecryptable rows (protects data if a master key path is temporarily misconfigured).
 */
export function loadVaultTable(tableName: SensitiveTable): any[] {
  if (!vaultSqliteDb) return [];
  try {
    const rows = vaultSqliteDb.exec(`SELECT id, ciphertext, iv, authTag FROM ${tableName}`);
    if (rows.length > 0 && rows[0].values) {
      const records: any[] = [];
      const invalidIds: string[] = [];

      for (const v of rows[0].values) {
        const id = String(v[0]);
        const decrypted = decryptVaultPayload({ ciphertext: v[1], iv: v[2], authTag: v[3] });
        if (decrypted) {
          records.push(decrypted);
        } else {
          invalidIds.push(id);
        }
      }

      if (invalidIds.length > 0) {
        undecryptableVaultTables.add(tableName);
        console.error(
          `[CRM-VAULT WAARSCHUWING] ${invalidIds.length} versleutelde records in '${tableName}' konden niet worden ontsleuteld met de huidige sleutel(s). Records worden BEWAARD op schijf — controleer CRM_VAULT_ENCRYPTION_KEY en .vault_master.key!`
        );
      } else {
        undecryptableVaultTables.delete(tableName);
      }

      vaultTableSignatures.set(tableName, computeVaultSignature(records));
      return records;
    }
  } catch (err) {
    console.error(`[CRM-VAULT LOAD FOUT] Kon tabel '${tableName}' niet laden:`, err);
  }
  return [];
}

/**
 * Save array records to a sensitive table with AES-256-GCM encryption at rest.
 * Skips execution completely if table content hasn't changed.
 * Never wipes undecryptable rows when a key mismatch was detected on this table.
 */
export function saveVaultTable(tableName: SensitiveTable, items: any[]) {
  if (!vaultSqliteDb || !Array.isArray(items)) return;

  const currentSig = computeVaultSignature(items);
  if (vaultTableSignatures.get(tableName) === currentSig) {
    return; // No changes detected, skip re-encrypting entire table
  }

  try {
    const preserveUndecryptable = undecryptableVaultTables.has(tableName);
    vaultSqliteDb.run("BEGIN TRANSACTION;");
    if (!preserveUndecryptable) {
      vaultSqliteDb.run(`DELETE FROM ${tableName};`);
    }

    const nowIso = new Date().toISOString();
    for (const item of items) {
      if (!item) continue;
      const itemId = String(item.id || item.email || item.username || item.key || crypto.randomUUID());
      const encrypted = encryptVaultPayload(item);

      vaultSqliteDb.run(
        `INSERT OR REPLACE INTO ${tableName} (id, ciphertext, iv, authTag, updatedAt) VALUES (?, ?, ?, ?, ?)`,
        [itemId, encrypted.ciphertext, encrypted.iv, encrypted.authTag, nowIso]
      );
    }

    vaultSqliteDb.run("COMMIT;");
    vaultTableSignatures.set(tableName, currentSig);
    scheduleVaultPersist();
  } catch (err) {
    console.error(`[CRM-VAULT SAVE FOUT] Kon tabel '${tableName}' niet opslaan:`, err);
    try {
      vaultSqliteDb.run("ROLLBACK;");
    } catch (_e) {
      // ignore
    }
  }
}

/**
 * Load single object table (e.g. treasurerKascommissie, treasurerSettings)
 */
export function loadVaultSingle(tableName: SensitiveTable): any {
  if (!vaultSqliteDb) return null;
  try {
    const rows = vaultSqliteDb.exec(`SELECT ciphertext, iv, authTag FROM ${tableName} WHERE id = 'default' LIMIT 1`);
    if (rows.length > 0 && rows[0].values && rows[0].values.length > 0) {
      const v = rows[0].values[0];
      return decryptVaultPayload({ ciphertext: v[0], iv: v[1], authTag: v[2] });
    }
  } catch (err) {
    console.error(`[CRM-VAULT SINGLE LOAD FOUT] voor '${tableName}':`, err);
  }
  return null;
}

/**
 * Save single object table with encryption
 */
export function saveVaultSingle(tableName: SensitiveTable, item: any) {
  if (!vaultSqliteDb) return;
  try {
    if (!item) {
      vaultSqliteDb.run(`DELETE FROM ${tableName} WHERE id = 'default'`);
    } else {
      const encrypted = encryptVaultPayload(item);
      const nowIso = new Date().toISOString();
      vaultSqliteDb.run(
        `INSERT OR REPLACE INTO ${tableName} (id, ciphertext, iv, authTag, updatedAt) VALUES ('default', ?, ?, ?, ?)`,
        [encrypted.ciphertext, encrypted.iv, encrypted.authTag, nowIso]
      );
    }
    scheduleVaultPersist();
  } catch (err) {
    console.error(`[CRM-VAULT SINGLE SAVE FOUT] voor '${tableName}':`, err);
  }
}

/**
 * Automatic Migration & Sanitization:
 * Migrates sensitive records from the public database into the encrypted Vault,
 * and immediately PURGES the records from the public database to eliminate data cross-contamination!
 */
export function migrateAndSanitizePublicDatabase(publicDb: any) {
  if (!publicDb || !vaultSqliteDb) return;

  try {
    console.log("[CRM-VAULT] Bezig met controleren en scheiden van gevoelige persoons- en fractiedata...");
    let migratedAny = false;

    for (const tableName of SENSITIVE_TABLE_NAMES) {
      try {
        // Check if public database contains records in this sensitive table
        const res = publicDb.exec(`SELECT count(*) FROM ${tableName}`);
        const count = res.length > 0 && res[0].values.length > 0 ? Number(res[0].values[0][0]) : 0;

        if (count > 0) {
          // Check how many we already have in the vault
          const vaultRes = vaultSqliteDb.exec(`SELECT count(*) FROM ${tableName}`);
          const vaultCount = vaultRes.length > 0 && vaultRes[0].values.length > 0 ? Number(vaultRes[0].values[0][0]) : 0;

          if (vaultCount === 0) {
            console.log(`[CRM-VAULT MIGRATIE] ${count} records uit '${tableName}' veilig versleutelen en verplaatsen naar de geïsoleerde Vault...`);
            const rows = publicDb.exec(`SELECT id, data FROM ${tableName}`);
            if (rows.length > 0 && rows[0].values) {
              const items: any[] = [];
              for (const [id, rawData] of rows[0].values) {
                try {
                  const parsed = JSON.parse(rawData);
                  items.push(parsed);
                } catch (_e) {
                  // ignore
                }
              }

              if (tableName === "treasurerKascommissie" || tableName === "treasurerSettings") {
                if (items.length > 0) saveVaultSingle(tableName, items[0]);
              } else {
                saveVaultTable(tableName, items);
              }
              migratedAny = true;
            }
          }

          // PURGE from public database to achieve 100% physical segregation
          console.log(`[DATA-ISOLATIE] Gevoelige persoonsdata tabel '${tableName}' DEFINITIEF wissen uit openbare database...`);
          publicDb.run(`DELETE FROM ${tableName};`);
        }
      } catch (_tableErr) {
        // Table may not exist in public db, ignore
      }
    }

    if (migratedAny) {
      persistVaultSqlite();
      console.log("[CRM-VAULT MIGRATIE] Gevoelige data succesvol geïsoleerd en versleuteld met AES-256-GCM.");
    }
  } catch (err) {
    console.error("[CRM-VAULT MIGRATIE FOUT]:", err);
  }
}

/**
 * AVG Artikel 17 Compliance: Recht op vergetelheid & Inwoner anonimisering
 * Verwijdert herleidbare persoonsgegevens (naam, telefoon, e-mail, vrije notities)
 * met behoud van geaggregeerde statistieken (datum, tijd, categorie, status).
 */
export function anonymizeBelafspraakInVault(appointmentId: string): { success: boolean; data?: any } {
  const appointments = loadVaultTable("belafspraken");
  const index = appointments.findIndex((a: any) => a.id === appointmentId);
  if (index === -1) return { success: false };

  const target = appointments[index];
  target.name = "[Inwoner geanonimiseerd conform AVG Art. 17]";
  target.phone = "[Verwijderd conform AVG]";
  target.email = "";
  target.onderwerp = target.onderwerp ? `[Geanonimiseerd onderwerp: ${target.onderwerp.substring(0, 15)}...]` : "";
  target.notitie = target.notitie ? `[Inhoudelijke burger-notitie gewist conform AVG bewaartermijnen]` : "";
  target.isAnonymized = true;
  target.anonymizedAt = new Date().toISOString();

  appointments[index] = target;
  saveVaultTable("belafspraken", appointments);

  return { success: true, data: target };
}

/**
 * Bulk data retention: Anonimiseer afgehandelde belafspraken ouder dan X dagen (standaard 30 dagen)
 */
export function bulkAnonymizeOldBelafsprakenInVault(retentionDays = 30): { anonymizedCount: number } {
  const appointments = loadVaultTable("belafspraken");
  const cutoffTime = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let count = 0;

  for (const appt of appointments) {
    if (appt.isAnonymized) continue;
    // Check if appointment is handled and older than cutoff
    if (appt.status === "afgehandeld" || appt.status === "nam niet op" || appt.status === "niet afgehandeld") {
      const apptDate = new Date(appt.datum || appt.createdAt).getTime();
      if (apptDate < cutoffTime) {
        appt.name = "[Inwoner geanonimiseerd conform AVG Art. 17]";
        appt.phone = "[Verwijderd conform AVG]";
        appt.email = "";
        appt.notitie = "[Burger-notitie gewist wegens verlopen bewaartermijn]";
        appt.isAnonymized = true;
        appt.anonymizedAt = new Date().toISOString();
        count++;
      }
    }
  }

  if (count > 0) {
    saveVaultTable("belafspraken", appointments);
  }

  return { anonymizedCount: count };
}

/**
 * Load encrypted key-value entry from vault_kv table
 */
export function loadVaultKv<T = any>(key: string): T | null {
  if (!vaultSqliteDb || !key) return null;
  try {
    const stmt = vaultSqliteDb.prepare(`SELECT ciphertext, iv, authTag FROM vault_kv WHERE key = ? LIMIT 1`);
    stmt.bind([String(key)]);
    if (stmt.step()) {
      const row = stmt.getAsObject();
      stmt.free();
      return decryptVaultPayload({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag }) as T;
    }
    stmt.free();
  } catch (err) {
    console.error(`[CRM-VAULT KV LOAD FOUT] voor '${key}':`, err);
  }
  return null;
}

/**
 * Save encrypted key-value entry into vault_kv table and persist immediately
 */
export function saveVaultKv(key: string, value: any) {
  if (!vaultSqliteDb || !key) return;
  try {
    if (value === null || value === undefined) {
      vaultSqliteDb.run(`DELETE FROM vault_kv WHERE key = ?`, [String(key)]);
    } else {
      const encrypted = encryptVaultPayload(value);
      const nowIso = new Date().toISOString();
      vaultSqliteDb.run(
        `INSERT OR REPLACE INTO vault_kv (key, ciphertext, iv, authTag, updatedAt) VALUES (?, ?, ?, ?, ?)`,
        [String(key), encrypted.ciphertext, encrypted.iv, encrypted.authTag, nowIso]
      );
    }
    persistVaultSqlite();
  } catch (err) {
    console.error(`[CRM-VAULT KV SAVE FOUT] voor '${key}':`, err);
  }
}

export function getVaultFilePath(): string {
  return resolveVaultSqliteFile();
}
