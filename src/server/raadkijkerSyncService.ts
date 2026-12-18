import crypto from "node:crypto";
import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import zlib from "node:zlib";
import {
  ensureRaadkijkerSchema,
  getRawSqliteDb,
  recoverStaleRaadkijkerSyncRuns,
  schedulePersist,
} from "./sqliteDatabase.js";
import {
  ALLOWED_OFFICIAL_DOMAINS,
  DEFAULT_MAX_STREAM_BYTES,
  DEFAULT_STREAM_TIMEOUT_MS,
  isAllowedOfficialUrl,
  resolveAndValidateHostIp,
  safeOutboundFetch,
  safeOutboundStream,
} from "./safeOutboundFetch.js";
import { parsePdfBuffer } from "./documentTextExtractor.js";
import {
  globalBackgroundJobQueue,
  type BackgroundJob,
} from "./backgroundJobQueue.js";
import { getEffectivePartySettings } from "./partySettingsService.js";
import { recomputeMotieRadarClusters } from "./motieRadarDecisionEngine.js";

// ============================================================================
// RAADKIJKER.NL OPEN DATA STREAMING SYNC & API V2/V1 CLIENT (€0 DETERMINISTIC)
// ============================================================================

export const RAADKIJKER_BASE_URL = "https://raadkijker.nl";
export const RAADKIJKER_API_V2_BASE = "https://raadkijker.nl/api/v2";
export const RAADKIJKER_API_V1_BASE = "https://raadkijker.nl/api/v1";

export const RAADKIJKER_DUMP_URLS = {
  gemeenten: "https://raadkijker.nl/api/dumps/gemeenten.csv.gz",
  raadsleden: "https://raadkijker.nl/api/dumps/raadsleden.csv.gz",
  moties: "https://raadkijker.nl/api/dumps/moties.csv.gz",
  stemmen: "https://raadkijker.nl/api/dumps/stemmen.csv.gz",
  documenten: "https://raadkijker.nl/api/dumps/documenten.csv.gz",
} as const;

export const RAADKIJKER_RATE_LIMIT_PER_MIN = 40;
export const RAADKIJKER_RATE_LIMIT_PER_DAY = 4000;
export const RAADKIJKER_API_V2_MAX_LIMIT = 100;
export const RAADKIJKER_STALE_RUN_MINUTES = 30;
const SQLITE_BATCH_SIZE = 500;
const LOCAL_RETENTION_MONTHS = 24;
const AMENDMENT_RETENTION_MONTHS = 48;
const MAX_INCREMENTAL_PAGES = 200;
const MAX_429_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 60_000;

export type RaadkijkerSyncType = "bulk" | "incremental";

export interface VotesSummary {
  votes_for: number;
  votes_against: number;
  votes_abstain: number;
  parties_for: Record<string, number>;
  parties_against: Record<string, number>;
}

export interface RaadkijkerSyncStats {
  targetMunicipalityName: string;
  targetMunicipalityCode: string | null;
  syncMonths: number;
  municipalitiesLoaded: number;
  councillorsIndexed: number;
  motionsScanned: number;
  motionsKept: number;
  motionsLocalKept: number;
  motionsNationalKept: number;
  amendmentsKept?: number;
  votesScanned: number;
  votesMatched: number;
  motionsWithVotesUpdated: number;
  localDocsScanned: number;
  localDocsKept: number;
  pagesFetched?: number;
  clustersComputed?: number;
  warnings: string[];
}

export interface RaadkijkerSyncRunRow {
  id: string;
  type: RaadkijkerSyncType;
  status: string;
  started_at: string;
  finished_at: string | null;
  progress_stage: string | null;
  stats_json: string | null;
  last_modified_since: string | null;
  error_message: string | null;
}

export interface RaadkijkerMotionRow {
  id: string;
  municipality_code: string;
  title: string;
  summary_text: string | null;
  type: string | null;
  result: string | null;
  meeting_date: string | null;
  party: string | null;
  full_text: string | null;
  proposers_json: string | null;
  votes_summary_json: string | null;
  source_url: string | null;
  document_url?: string | null;
  fetched_full_at: string | null;
  raw_updated_at: string | null;
}

export interface RaadkijkerQuotaSnapshot {
  minuteUsed: number;
  minuteLimit: number;
  dayUsed: number;
  dayLimit: number;
  dayUtc: string;
}

export interface FetchJsonResult {
  ok: boolean;
  status: number;
  headers: Headers;
  json: <T = any>() => Promise<T>;
  text: () => Promise<string>;
}

export interface RaadkijkerSyncDeps {
  db?: any;
  persist?: () => void;
  apiKey?: string;
  targetMunicipality?: string;
  syncMonths?: number;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  rateLimiter?: RaadkijkerRateLimiter;
  fetchStream?: (url: string, signal?: AbortSignal) => Promise<Readable>;
  fetchJson?: (
    url: string,
    headers: Record<string, string>,
    signal?: AbortSignal
  ) => Promise<FetchJsonResult>;
  fetchPdfText?: (documentUrl: string, signal?: AbortSignal) => Promise<string | null>;
  onProgress?: (percent: number, stage: string, message: string) => void;
  signal?: AbortSignal;
  /** Automatically rerun the 5-gate decision engine after a successful sync (default: true). */
  autoRecompute?: boolean;
}

// ============================================================================
// RATE LIMITER (40 req/min sliding window + 4,000 req/UTC-day hard cap)
// ============================================================================

export class RaadkijkerRateLimitError extends Error {
  public readonly code: "DAILY_LIMIT_EXCEEDED" | "MINUTE_LIMIT_EXCEEDED" | "HTTP_429";
  public readonly retryAfterMs?: number;

  constructor(
    message: string,
    code: "DAILY_LIMIT_EXCEEDED" | "MINUTE_LIMIT_EXCEEDED" | "HTTP_429",
    retryAfterMs?: number
  ) {
    super(message);
    this.name = "RaadkijkerRateLimitError";
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export class RaadkijkerRateLimiter {
  private readonly maxPerMinute: number;
  private readonly maxPerDay: number;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly minuteTimestamps: number[] = [];
  private dayUtc = "";
  private dayCount = 0;

  constructor(options?: {
    maxPerMinute?: number;
    maxPerDay?: number;
    nowFn?: () => number;
    sleepFn?: (ms: number) => Promise<void>;
  }) {
    this.maxPerMinute = options?.maxPerMinute ?? RAADKIJKER_RATE_LIMIT_PER_MIN;
    this.maxPerDay = options?.maxPerDay ?? RAADKIJKER_RATE_LIMIT_PER_DAY;
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.sleepFn =
      options?.sleepFn ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private prune(now: number): void {
    const cutoff = now - 60_000;
    while (this.minuteTimestamps.length > 0 && this.minuteTimestamps[0] <= cutoff) {
      this.minuteTimestamps.shift();
    }
    const currentDay = new Date(now).toISOString().slice(0, 10);
    if (this.dayUtc !== currentDay) {
      this.dayUtc = currentDay;
      this.dayCount = 0;
    }
  }

  public getSnapshot(): RaadkijkerQuotaSnapshot {
    const now = this.nowFn();
    this.prune(now);
    return {
      minuteUsed: this.minuteTimestamps.length,
      minuteLimit: this.maxPerMinute,
      dayUsed: this.dayCount,
      dayLimit: this.maxPerDay,
      dayUtc: this.dayUtc,
    };
  }

  /**
   * Acquires a rate-limit slot.
   * - Throws immediately when the hard daily limit (4,000/day) is reached.
   * - Waits (or throws when waitOnMinuteLimit=false) if the 40/min window is full.
   */
  public async acquire(options?: {
    signal?: AbortSignal;
    waitOnMinuteLimit?: boolean;
  }): Promise<void> {
    const waitOnMinuteLimit = options?.waitOnMinuteLimit ?? true;

    while (true) {
      if (options?.signal?.aborted) {
        throw new Error("RaadKijker API-verzoek geannuleerd.");
      }
      const now = this.nowFn();
      this.prune(now);

      if (this.dayCount >= this.maxPerDay) {
        throw new RaadkijkerRateLimitError(
          `Dagelijkse RaadKijker API-limiet bereikt (${this.maxPerDay} verzoeken op ${this.dayUtc}). Probeer morgen opnieuw.`,
          "DAILY_LIMIT_EXCEEDED"
        );
      }

      if (this.minuteTimestamps.length < this.maxPerMinute) {
        this.minuteTimestamps.push(now);
        this.dayCount += 1;
        return;
      }

      const oldest = this.minuteTimestamps[0];
      const waitMs = Math.max(50, oldest + 60_000 - now + 25);
      if (!waitOnMinuteLimit) {
        throw new RaadkijkerRateLimitError(
          `RaadKijker minuutlimiet bereikt (${this.maxPerMinute} verzoeken/min). Probeer over ${Math.ceil(waitMs / 1000)}s opnieuw.`,
          "MINUTE_LIMIT_EXCEEDED",
          waitMs
        );
      }

      await this.sleepFn(waitMs);
    }
  }
}

export const sharedRaadkijkerRateLimiter = new RaadkijkerRateLimiter();

// ============================================================================
// RFC-4180 STREAMING CSV STATE-MACHINE PARSER
// Supports quoted fields, "" escapes, embedded \n / \r\n newlines, UTF-8 BOM,
// and automatic comma / semicolon delimiter detection without buffering whole files.
// ============================================================================

function detectCsvDelimiter(headerLineSample: string): string {
  let inQuotes = false;
  let commas = 0;
  let semicolons = 0;
  for (let i = 0; i < headerLineSample.length; i++) {
    const ch = headerLineSample[i];
    if (ch === '"') {
      if (inQuotes && headerLineSample[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === ",") commas++;
      else if (ch === ";") semicolons++;
    }
  }
  return semicolons > commas && commas === 0 ? ";" : ",";
}

export interface StreamCsvOptions {
  delimiter?: string;
  signal?: AbortSignal;
  onHeaders?: (headers: string[]) => void;
  onRow: (row: string[], rowNumber: number) => void | Promise<void>;
}

/**
 * Parses an arbitrary UTF-8 Readable stream into RFC-4180 CSV records using a
 * true character-level state machine. Handles quoted delimiters, doubled quotes
 * (`""`), and multiline quoted fields across arbitrary chunk boundaries.
 */
export async function parseCsvStream(
  readable: Readable,
  options: StreamCsvOptions
): Promise<{ headers: string[]; rowCount: number }> {
  const decoder = new StringDecoder("utf8");
  let headers: string[] | null = null;
  let delimiter = options.delimiter || "";
  let rowCount = 0;

  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;
  let pendingQuoteInQuotes = false;
  let pendingCr = false;
  let isFirstCharOfStream = true;
  let fieldStart = true;

  // Buffer header sample only until first unquoted newline so we can auto-detect ',' vs ';'
  let detectingHeader = !delimiter;
  let headerBuffer = "";

  const emitRecord = async (record: string[]) => {
    // Skip completely empty trailing lines
    if (record.length === 1 && record[0] === "") {
      return;
    }
    if (!headers) {
      headers = record.map((h, idx) =>
        idx === 0 ? h.replace(/^\uFEFF/, "").trim() : h.trim()
      );
      options.onHeaders?.(headers);
      return;
    }
    rowCount += 1;
    await options.onRow(record, rowCount);
  };

  const processText = async (text: string) => {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];

      if (isFirstCharOfStream) {
        isFirstCharOfStream = false;
        if (ch === "\uFEFF") {
          continue;
        }
      }

      if (pendingCr) {
        pendingCr = false;
        if (ch === "\n") {
          continue;
        }
      }

      if (pendingQuoteInQuotes) {
        pendingQuoteInQuotes = false;
        if (ch === '"') {
          // Escaped "" inside quoted field
          currentField += '"';
          continue;
        }
        // Closing quote followed by delimiter, newline, or EOF
        inQuotes = false;
        // Fall through to handle `ch` outside quotes
      }

      if (inQuotes) {
        if (ch === '"') {
          pendingQuoteInQuotes = true;
        } else {
          currentField += ch;
        }
        continue;
      }

      // Outside quotes
      if (fieldStart && ch === '"') {
        inQuotes = true;
        fieldStart = false;
        continue;
      }

      if (ch === delimiter) {
        currentRow.push(currentField);
        currentField = "";
        fieldStart = true;
        continue;
      }

      if (ch === "\r" || ch === "\n") {
        if (ch === "\r") {
          pendingCr = true;
        }
        currentRow.push(currentField);
        const completed = currentRow;
        currentRow = [];
        currentField = "";
        fieldStart = true;
        await emitRecord(completed);
        continue;
      }

      currentField += ch;
      fieldStart = false;
    }
  };

  try {
    for await (const rawChunk of readable) {
      if (options.signal?.aborted) {
        throw new Error("CSV-streamverwerking geannuleerd.");
      }

      const chunkStr = Buffer.isBuffer(rawChunk)
        ? decoder.write(rawChunk)
        : String(rawChunk);
      if (!chunkStr) continue;

      if (detectingHeader) {
        headerBuffer += chunkStr;
        const newlineIdx = headerBuffer.search(/\r|\n/);
        if (newlineIdx === -1 && headerBuffer.length < 16_384) {
          continue;
        }
        const firstLine = newlineIdx >= 0 ? headerBuffer.slice(0, newlineIdx) : headerBuffer;
        delimiter = detectCsvDelimiter(firstLine);
        detectingHeader = false;
        const buffered = headerBuffer;
        headerBuffer = "";
        await processText(buffered);
      } else {
        await processText(chunkStr);
      }
    }

    const tail = decoder.end();
    if (detectingHeader) {
      headerBuffer += tail;
      delimiter = detectCsvDelimiter(headerBuffer);
      detectingHeader = false;
      if (headerBuffer) {
        await processText(headerBuffer);
      }
    } else if (tail) {
      await processText(tail);
    }

    if (pendingQuoteInQuotes) {
      inQuotes = false;
      pendingQuoteInQuotes = false;
    }

    if (currentField.length > 0 || currentRow.length > 0) {
      currentRow.push(currentField);
      await emitRecord(currentRow);
    }
  } finally {
    readable.destroy();
  }

  return { headers: headers || [], rowCount };
}

// ============================================================================
// DYNAMIC DUTCH V1 HEADER MAPPING & NORMALIZATION HELPERS
// ============================================================================

export function normalizeHeaderKey(raw: string): string {
  return String(raw || "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function buildFlexibleColumnMap<TField extends string>(
  rawHeaders: string[],
  fieldAliases: Record<TField, readonly string[]>,
  dumpLabel: string,
  warnings: string[]
): Record<TField, number> {
  const normalizedHeaders = rawHeaders.map(normalizeHeaderKey);
  const matchedIndices = new Set<number>();
  const result = {} as Record<TField, number>;

  for (const field of Object.keys(fieldAliases) as TField[]) {
    const aliases = fieldAliases[field].map(normalizeHeaderKey);
    let foundIdx = -1;
    for (const alias of aliases) {
      const idx = normalizedHeaders.indexOf(alias);
      if (idx !== -1) {
        foundIdx = idx;
        break;
      }
    }
    result[field] = foundIdx;
    if (foundIdx !== -1) {
      matchedIndices.add(foundIdx);
    }
  }

  const unknownHeaders = rawHeaders.filter((_, idx) => !matchedIndices.has(idx) && normalizedHeaders[idx]);
  if (unknownHeaders.length > 0) {
    const msg = `[RaadKijker ${dumpLabel}] Extra/onbekende kolommen genegeerd: ${unknownHeaders.slice(0, 12).join(", ")}`;
    console.info(msg);
  }

  const missingFields = (Object.keys(fieldAliases) as TField[]).filter((f) => result[f] === -1);
  if (missingFields.length > 0) {
    const msg = `[RaadKijker ${dumpLabel}] Optionele/ontbrekende kolommen niet aangetroffen (fallback actief): ${missingFields.join(", ")}`;
    warnings.push(msg);
    console.warn(msg);
  }

  return result;
}

function cell(row: string[], idx: number): string {
  if (idx < 0 || idx >= row.length) return "";
  return String(row[idx] ?? "").trim();
}

export function normalizeMunicipalityKey(name: string): string {
  return String(name || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^gemeente\s+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function resolveTargetMunicipalityName(explicit?: string): string {
  const fromArg = String(explicit || "").trim();
  if (fromArg) return fromArg;

  const fromEnv = String(process.env.RAADKIJKER_MUNICIPALITY || "").trim();
  if (fromEnv) return fromEnv;

  try {
    const settings = getEffectivePartySettings();
    const fromParty = String(settings?.municipalityName || "").trim();
    if (fromParty) return fromParty;
  } catch {
    // Party settings may not be initialized in isolated test runs
  }

  return "Steenwijkerland";
}

export function resolveSyncMonths(explicit?: number): number {
  const raw = explicit ?? Number(process.env.RAADKIJKER_SYNC_MONTHS || "18");
  if (!Number.isFinite(raw)) return 18;
  return Math.max(1, Math.min(60, Math.round(raw)));
}

function subtractMonthsIsoDate(nowMs: number, months: number): string {
  const d = new Date(nowMs);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

export function normalizeIsoDate(raw: string): string | null {
  const clean = String(raw || "").trim();
  if (!clean) return null;

  // YYYY-MM-DD or ISO timestamp
  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // Dutch DD-MM-YYYY or DD/MM/YYYY
  const nlMatch = clean.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (nlMatch) {
    const day = nlMatch[1].padStart(2, "0");
    const month = nlMatch[2].padStart(2, "0");
    return `${nlMatch[3]}-${month}-${day}`;
  }

  const parsed = Date.parse(clean);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return null;
}

export function isMotionType(rawType: string): boolean {
  const clean = String(rawType || "").trim().toLowerCase();
  if (!clean) return true; // moties.csv.gz rows without explicit type column are motions
  return clean === "motie" || clean === "motion" || clean.includes("motie") || clean.includes("motion");
}

export function isAmendmentType(rawType: string): boolean {
  const clean = String(rawType || "").trim().toLowerCase();
  if (!clean) return false;
  return clean === "amendement" || clean === "amendment" || clean.includes("amendement") || clean.includes("amendment");
}

function isAdoptedResult(rawResult: string): boolean {
  const clean = String(rawResult || "").trim().toLowerCase();
  if (!clean) return false;
  if (clean.includes("verworpen") || clean.includes("afgewezen") || clean.includes("ingetrokken") || clean.includes("rejected") || clean.includes("withdrawn")) {
    return false;
  }
  return (
    clean === "aangenomen" ||
    clean === "adopted" ||
    clean === "passed" ||
    clean === "accepted" ||
    clean.includes("aangenomen") ||
    clean.includes("adopted") ||
    clean.includes("unaniem") ||
    clean.includes("raadsbreed")
  );
}

function classifyVoteValue(rawVote: string): "for" | "against" | "abstain" | "unknown" {
  const clean = String(rawVote || "").trim().toLowerCase();
  if (!clean) return "unknown";
  if (
    clean === "voor" ||
    clean === "for" ||
    clean === "ja" ||
    clean === "yes" ||
    clean === "in_favor" ||
    clean === "in favor" ||
    clean === "pro" ||
    clean === "1"
  ) {
    return "for";
  }
  if (
    clean === "tegen" ||
    clean === "against" ||
    clean === "nee" ||
    clean === "no" ||
    clean === "contra" ||
    clean === "0"
  ) {
    return "against";
  }
  if (
    clean.includes("onthoud") ||
    clean.includes("abstain") ||
    clean.includes("niet_gestemd") ||
    clean.includes("niet gestemd") ||
    clean.includes("afwezig") ||
    clean.includes("blanco") ||
    clean === "absent"
  ) {
    return "abstain";
  }
  return "unknown";
}

export function buildRaadkijkerMotionUrl(motionId: string): string {
  const cleanId = String(motionId || "").trim();
  return `${RAADKIJKER_BASE_URL}/motie/${encodeURIComponent(cleanId)}`;
}

function sanitizeSourceUrl(raw: string): string | null {
  const clean = String(raw || "").trim();
  if (!clean) return null;
  if (clean.startsWith("/")) {
    return `${RAADKIJKER_BASE_URL}${clean}`;
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Normalizes a motion's source URL and repairs legacy broken `/moties/{id}` RaadKijker links
 * to the verified singular `/motie/{id}` route.
 */
export function normalizeRaadkijkerSourceUrl(
  rawUrl: string | null | undefined,
  motionId?: string
): string | null {
  const sanitized = sanitizeSourceUrl(String(rawUrl || ""));
  if (sanitized) {
    try {
      const parsed = new URL(sanitized);
      const host = parsed.hostname.toLowerCase();
      if (host === "raadkijker.nl" || host === "www.raadkijker.nl") {
        parsed.protocol = "https:";
        parsed.hostname = "raadkijker.nl";
        if (parsed.pathname.startsWith("/moties/")) {
          parsed.pathname = `/motie/${parsed.pathname.slice("/moties/".length)}`;
        }
        return parsed.toString();
      }
      return sanitized;
    } catch {
      return sanitized;
    }
  }
  if (motionId && String(motionId).trim()) {
    return buildRaadkijkerMotionUrl(String(motionId).trim());
  }
  return null;
}

// ============================================================================
// SQLITE HELPERS (PARAMETERIZED & BATCHED TRANSACTIONS)
// ============================================================================

function resolveDb(deps?: RaadkijkerSyncDeps): { db: any; persist: () => void } {
  const db = deps?.db || getRawSqliteDb();
  if (!db) {
    throw new Error("SQLite database is nog niet geïnitialiseerd.");
  }
  ensureRaadkijkerSchema(db);
  const persist = deps?.persist ?? (deps?.db ? () => {} : schedulePersist);
  return { db, persist };
}

function runInTransaction(db: any, fn: () => void): void {
  db.run("BEGIN TRANSACTION;");
  try {
    fn();
    db.run("COMMIT;");
  } catch (err) {
    try {
      db.run("ROLLBACK;");
    } catch {
      // ignore rollback failure if no active transaction
    }
    throw err;
  }
}

function queryRows<T = Record<string, any>>(db: any, sql: string, params: any[] = []): T[] {
  const res = db.exec(sql, params);
  if (!res || res.length === 0) return [];
  const { columns, values } = res[0];
  return values.map((vals: any[]) => {
    const obj: Record<string, any> = {};
    for (let i = 0; i < columns.length; i++) {
      obj[columns[i]] = vals[i];
    }
    return obj as T;
  });
}

function queryCount(db: any, tableName: string): number {
  const res = db.exec(`SELECT COUNT(*) AS cnt FROM ${tableName}`);
  if (!res || res.length === 0 || !res[0].values?.length) return 0;
  return Number(res[0].values[0][0] || 0);
}

const UPSERT_MUNICIPALITY_SQL = `
  INSERT INTO rk_municipalities (code, name, slug, province, population)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(code) DO UPDATE SET
    name = excluded.name,
    slug = COALESCE(excluded.slug, rk_municipalities.slug),
    province = COALESCE(excluded.province, rk_municipalities.province),
    population = COALESCE(excluded.population, rk_municipalities.population)
`;

const UPSERT_MOTION_CACHE_SAFE_SQL = `
  INSERT INTO rk_motions (
    id, municipality_code, title, summary_text, type, result,
    meeting_date, party, full_text, proposers_json, votes_summary_json,
    source_url, document_url, fetched_full_at, raw_updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    municipality_code = excluded.municipality_code,
    title = excluded.title,
    summary_text = COALESCE(excluded.summary_text, rk_motions.summary_text),
    type = COALESCE(excluded.type, rk_motions.type),
    result = COALESCE(excluded.result, rk_motions.result),
    meeting_date = COALESCE(excluded.meeting_date, rk_motions.meeting_date),
    party = COALESCE(excluded.party, rk_motions.party),
    full_text = COALESCE(rk_motions.full_text, excluded.full_text),
    proposers_json = COALESCE(rk_motions.proposers_json, excluded.proposers_json),
    votes_summary_json = COALESCE(excluded.votes_summary_json, rk_motions.votes_summary_json),
    source_url = COALESCE(excluded.source_url, rk_motions.source_url),
    document_url = COALESCE(excluded.document_url, rk_motions.document_url),
    fetched_full_at = COALESCE(rk_motions.fetched_full_at, excluded.fetched_full_at),
    raw_updated_at = COALESCE(excluded.raw_updated_at, rk_motions.raw_updated_at)
`;

const UPSERT_LOCAL_DOC_SQL = `
  INSERT INTO rk_local_docs (id, municipality_code, title, type, meeting_date, source_url)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    municipality_code = excluded.municipality_code,
    title = excluded.title,
    type = COALESCE(excluded.type, rk_local_docs.type),
    meeting_date = COALESCE(excluded.meeting_date, rk_local_docs.meeting_date),
    source_url = COALESCE(excluded.source_url, rk_local_docs.source_url)
`;

function createSyncRunRecord(
  db: any,
  type: RaadkijkerSyncType,
  startedAt: string,
  initialStage: string
): string {
  const id = `rksync_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  db.run(
    `INSERT INTO rk_sync_runs (id, type, status, started_at, finished_at, progress_stage, stats_json, last_modified_since, error_message)
     VALUES (?, ?, 'running', ?, NULL, ?, NULL, NULL, NULL)`,
    [id, type, startedAt, initialStage]
  );
  return id;
}

function updateSyncRunStage(
  db: any,
  runId: string,
  stage: string,
  stats?: Partial<RaadkijkerSyncStats>
): void {
  db.run(
    `UPDATE rk_sync_runs SET progress_stage = ?, stats_json = COALESCE(?, stats_json) WHERE id = ?`,
    [stage, stats ? JSON.stringify(stats) : null, runId]
  );
}

function finishSyncRun(
  db: any,
  runId: string,
  params: {
    status: "completed" | "failed" | "cancelled";
    finishedAt: string;
    progressStage: string;
    stats?: RaadkijkerSyncStats;
    lastModifiedSince?: string | null;
    errorMessage?: string | null;
  }
): void {
  db.run(
    `UPDATE rk_sync_runs
     SET status = ?, finished_at = ?, progress_stage = ?, stats_json = ?, last_modified_since = COALESCE(?, last_modified_since), error_message = ?
     WHERE id = ?`,
    [
      params.status,
      params.finishedAt,
      params.progressStage,
      params.stats ? JSON.stringify(params.stats) : null,
      params.lastModifiedSince ?? null,
      params.errorMessage ?? null,
      runId,
    ]
  );
}

// ============================================================================
// DEFAULT STREAMING & JSON TRANSPORTS (SSRF-HARDENED VIA safeOutboundFetch)
// ============================================================================

async function defaultFetchGzipStream(url: string, signal?: AbortSignal): Promise<Readable> {
  const res = await safeOutboundStream(url, {
    allowedHosts: ["raadkijker.nl"],
    maxBytes: DEFAULT_MAX_STREAM_BYTES,
    timeoutMs: DEFAULT_STREAM_TIMEOUT_MS,
    signal,
  });
  if (!res.ok) {
    res.abort();
    throw new Error(`RaadKijker bulk-dump download mislukt (HTTP ${res.status}) voor ${url}`);
  }
  return res.stream;
}

export function normalizeRaadkijkerApiKey(raw: unknown): string {
  let cleaned = String(raw ?? "").replace(/[\r\n]/g, "").trim();
  while (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function parseRaadkijkerErrorDetail(rawText?: string): string {
  const body = String(rawText || "").trim();
  if (!body.startsWith("{")) return "";
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.detail === "string") return parsed.detail.trim();
    if (typeof parsed?.error === "string") return parsed.error.trim();
    if (typeof parsed?.message === "string") return parsed.message.trim();
  } catch {
    // ignore non-JSON body
  }
  return "";
}

function isInvalidApiKeyResponse(status: number, rawText?: string): boolean {
  if (status !== 401 && status !== 403) return false;
  const lower = String(rawText || "").toLowerCase();
  const jsonDetail = parseRaadkijkerErrorDetail(rawText);
  return (
    /invalid|revoked|unauthorized|api.?key/i.test(jsonDetail) ||
    /invalid or revoked api key/i.test(lower)
  );
}

function isCloudflareChallengeResponse(
  status: number,
  rawText?: string,
  headers?: Headers
): boolean {
  if (status !== 403 && status !== 503) return false;
  if (isInvalidApiKeyResponse(status, rawText)) return false;
  const lower = String(rawText || "").toLowerCase();
  const cfMitigated = String(headers?.get?.("cf-mitigated") || "").toLowerCase();
  return (
    cfMitigated === "challenge" ||
    lower.includes("just a moment") ||
    lower.includes("attention required") ||
    lower.includes("cloudflare") ||
    lower.includes("<html")
  );
}

function formatRaadkijkerHttpError(
  context: string,
  status: number,
  rawText?: string,
  headers?: Headers
): string {
  const jsonDetail = parseRaadkijkerErrorDetail(rawText);

  if (status === 401 || status === 403) {
    if (isInvalidApiKeyResponse(status, rawText)) {
      return `${context} (HTTP ${status}: RaadKijker weigert RAADKIJKER_API_KEY — controleer de sleutel in uw server-.env op typfouten, spaties of aanhalingstekens).`;
    }
    if (isCloudflareChallengeResponse(status, rawText, headers)) {
      return `${context} (HTTP ${status}: Cloudflare op raadkijker.nl blokkeert dit serververzoek). Open de officiële RaadKijker-link om de tekst direct in te zien.`;
    }
    if (jsonDetail) {
      return `${context} (HTTP ${status}: ${jsonDetail.slice(0, 140)}).`;
    }
  }

  if (jsonDetail) {
    return `${context} (HTTP ${status}: ${jsonDetail.slice(0, 140)}).`;
  }
  return `${context} (HTTP ${status}).`;
}

async function defaultFetchJson(
  url: string,
  headers: Record<string, string>,
  _signal?: AbortSignal
): Promise<FetchJsonResult> {
  const res = await safeOutboundFetch(url, {
    allowedHosts: ["raadkijker.nl"],
    maxBytes: 10 * 1024 * 1024,
    timeoutMs: 30_000,
    headers: {
      "User-Agent": "RaadKijkerClient/1.0",
      Accept: "application/json",
      "Accept-Language": "nl-NL,nl;q=0.9,en;q=0.8",
      ...headers,
    },
  });
  return {
    ok: res.ok,
    status: res.status,
    headers: res.headers,
    json: res.json,
    text: res.text,
  };
}

/**
 * Secondary SSRF-checked transport using Node's native undici `fetch` (different TLS/HTTP stack
 * than `node:https`) used ONLY if `safeOutboundFetch` hits a Cloudflare 403 challenge.
 */
async function fetchRaadkijkerJsonViaNativeFetch<T = any>(
  url: string,
  apiKey: string,
  options?: { useQueryApiKey?: boolean; signal?: AbortSignal }
): Promise<{ ok: boolean; status: number; data: T | null; rawText?: string; headers?: Headers }> {
  if (!isAllowedOfficialUrl(url)) {
    return { ok: false, status: 403, data: null, rawText: "Blocked URL" };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, status: 400, data: null, rawText: "Invalid URL" };
  }
  if (parsed.hostname.toLowerCase() !== "raadkijker.nl") {
    return { ok: false, status: 403, data: null, rawText: "Blocked host" };
  }
  const dnsCheck = await resolveAndValidateHostIp(parsed.hostname, { allowPrivate: false });
  if (!dnsCheck.ok) {
    return { ok: false, status: 403, data: null, rawText: dnsCheck.reason };
  }

  if (options?.useQueryApiKey) {
    parsed.searchParams.set("api_key", apiKey);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  const onExternalAbort = () => controller.abort();
  options?.signal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    const reqHeaders: Record<string, string> = {
      Accept: "application/json",
      "Accept-Language": "nl-NL,nl;q=0.9,en;q=0.8",
    };
    if (!options?.useQueryApiKey) {
      reqHeaders["X-API-Key"] = apiKey;
    }
    const resp = await fetch(parsed.toString(), {
      method: "GET",
      headers: reqHeaders,
      redirect: "error",
      signal: controller.signal,
    });
    const rawText = await resp.text();
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        data: null,
        rawText,
        headers: resp.headers,
      };
    }
    try {
      const data = JSON.parse(rawText) as T;
      return { ok: true, status: resp.status, data, headers: resp.headers };
    } catch {
      return {
        ok: false,
        status: resp.status,
        data: null,
        rawText,
        headers: resp.headers,
      };
    }
  } catch {
    return { ok: false, status: 0, data: null, rawText: "" };
  } finally {
    clearTimeout(timeout);
    options?.signal?.removeEventListener("abort", onExternalAbort);
  }
}

const RAADKIJKER_PDF_MIRROR_HOST = "fsn1.your-objectstorage.com";
const RAADKIJKER_PDF_MIRROR_PREFIX = "/woozi-dev/documents/";

function isAllowedDirectPdfDocumentUrl(candidateUrl: string): {
  allowed: boolean;
  extraHost?: string;
} {
  try {
    const parsed = new URL(String(candidateUrl || "").trim());
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return { allowed: false };
    }
    const host = parsed.hostname.toLowerCase();
    // Avoid hitting raadkijker.nl again if Cloudflare is blocking it
    if (host === "raadkijker.nl" || host === "www.raadkijker.nl") {
      return { allowed: false };
    }
    if (
      host === RAADKIJKER_PDF_MIRROR_HOST &&
      parsed.pathname.startsWith(RAADKIJKER_PDF_MIRROR_PREFIX)
    ) {
      return { allowed: true, extraHost: RAADKIJKER_PDF_MIRROR_HOST };
    }
    if (isAllowedOfficialUrl(parsed.toString())) {
      return { allowed: true };
    }
    return { allowed: false };
  } catch {
    return { allowed: false };
  }
}

/**
 * Zero-Cloudflare fallback: downloads the original municipal motion PDF (or RaadKijker's
 * public Hetzner object-storage document mirror) via SSRF-hardened `safeOutboundFetch`
 * and extracts its readable text locally using `parsePdfBuffer`.
 */
async function defaultFetchPdfText(
  documentUrl: string,
  _signal?: AbortSignal
): Promise<string | null> {
  const check = isAllowedDirectPdfDocumentUrl(documentUrl);
  if (!check.allowed) return null;

  const allowedHosts: string[] = check.extraHost
    ? [...ALLOWED_OFFICIAL_DOMAINS, check.extraHost]
    : [...ALLOWED_OFFICIAL_DOMAINS];

  try {
    const res = await safeOutboundFetch(documentUrl, {
      allowedHosts,
      maxBytes: 15 * 1024 * 1024,
      timeoutMs: 25_000,
      headers: {
        "User-Agent": "RaadKijkerClient/1.0",
        Accept: "application/pdf,application/octet-stream,*/*",
      },
    });
    if (!res.ok || !res.buffer || res.buffer.byteLength < 64) {
      return null;
    }
    const contentType = String(res.headers.get("content-type") || "").toLowerCase();
    const isPdfMagic = res.buffer.subarray(0, 5).toString("ascii") === "%PDF-";
    if (!isPdfMagic && !contentType.includes("pdf")) {
      return null;
    }
    const extracted = (await parsePdfBuffer(res.buffer)).trim();
    return extracted.length >= 40 ? extracted : null;
  } catch {
    return null;
  }
}

function parseRetryAfterMs(headerVal: string | null): number {
  if (!headerVal) return 2_000;
  const trimmed = headerVal.trim();
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(250, Math.round(asSeconds * 1000)));
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(250, delta));
  }
  return 2_000;
}

async function fetchRaadkijkerApiV2Json<T = any>(
  url: string,
  apiKey: string,
  deps?: RaadkijkerSyncDeps
): Promise<{ ok: boolean; status: number; data: T | null; rawText?: string; headers?: Headers }> {
  const rateLimiter = deps?.rateLimiter ?? sharedRaadkijkerRateLimiter;
  const fetchJson = deps?.fetchJson ?? defaultFetchJson;
  const sleepFn =
    deps?.sleepFn ??
    ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
    await rateLimiter.acquire({ signal: deps?.signal, waitOnMinuteLimit: true });

    const res = await fetchJson(
      url,
      {
        "X-API-Key": apiKey,
        Accept: "application/json",
      },
      deps?.signal
    );

    if (res.status === 429) {
      if (attempt >= MAX_429_RETRIES) {
        throw new RaadkijkerRateLimitError(
          "RaadKijker API v2 retourneerde herhaaldelijk HTTP 429 (rate-limit).",
          "HTTP_429",
          parseRetryAfterMs(res.headers.get("retry-after"))
        );
      }
      const waitMs = parseRetryAfterMs(res.headers.get("retry-after"));
      await sleepFn(waitMs);
      continue;
    }

    if (!res.ok) {
      const rawText = await res.text().catch(() => "");
      return { ok: false, status: res.status, data: null, rawText, headers: res.headers };
    }

    const data = await res.json<T>();
    return { ok: true, status: res.status, data, headers: res.headers };
  }

  throw new RaadkijkerRateLimitError(
    "RaadKijker API v2 rate-limit pogingen uitgeput.",
    "HTTP_429"
  );
}

// ============================================================================
// BULK SYNC (WEEKLY .CSV.GZ DUMPS — ZERO API KEY REQUIRED)
// ============================================================================

async function openGunzipCsvStream(
  url: string,
  deps?: RaadkijkerSyncDeps
): Promise<Readable> {
  const fetchStream = deps?.fetchStream ?? defaultFetchGzipStream;
  const gzipStream = await fetchStream(url, deps?.signal);
  const gunzip = zlib.createGunzip();
  gzipStream.on("error", (err) => gunzip.destroy(err));
  return gzipStream.pipe(gunzip);
}

export async function runBulkSync(
  deps?: RaadkijkerSyncDeps
): Promise<{ runId: string; stats: RaadkijkerSyncStats; lastModifiedSince: string }> {
  const { db, persist } = resolveDb(deps);
  const nowFn = deps?.nowFn ?? (() => Date.now());

  // 0. Recover stale runs older than 30 min before starting
  recoverStaleRaadkijkerSyncRuns(db, RAADKIJKER_STALE_RUN_MINUTES, nowFn());

  const activeRuns = queryRows<{ id: string }>(
    db,
    "SELECT id FROM rk_sync_runs WHERE status = 'running' LIMIT 1"
  );
  if (activeRuns.length > 0) {
    throw new Error(`Er draait al een RaadKijker-synchronisatie (${activeRuns[0].id}).`);
  }

  const startedAt = new Date(nowFn()).toISOString();
  const targetMunicipalityName = resolveTargetMunicipalityName(deps?.targetMunicipality);
  const targetMuniKey = normalizeMunicipalityKey(targetMunicipalityName);
  const syncMonths = resolveSyncMonths(deps?.syncMonths);
  const nationalCutoffDate = subtractMonthsIsoDate(nowFn(), syncMonths);
  const localCutoffDate = subtractMonthsIsoDate(nowFn(), LOCAL_RETENTION_MONTHS);
  const amendmentCutoffDate = subtractMonthsIsoDate(nowFn(), AMENDMENT_RETENTION_MONTHS);

  const stats: RaadkijkerSyncStats = {
    targetMunicipalityName,
    targetMunicipalityCode: null,
    syncMonths,
    municipalitiesLoaded: 0,
    councillorsIndexed: 0,
    motionsScanned: 0,
    motionsKept: 0,
    motionsLocalKept: 0,
    motionsNationalKept: 0,
    votesScanned: 0,
    votesMatched: 0,
    motionsWithVotesUpdated: 0,
    localDocsScanned: 0,
    localDocsKept: 0,
    warnings: [],
  };

  const runId = createSyncRunRecord(db, "bulk", startedAt, "gemeenten");
  persist();

  const report = (pct: number, stage: string, msg: string) => {
    updateSyncRunStage(db, runId, stage, stats);
    deps?.onProgress?.(pct, stage, msg);
  };

  try {
    // ------------------------------------------------------------------
    // STAGE 1: gemeenten.csv.gz
    // ------------------------------------------------------------------
    report(5, "gemeenten", "Gemeenten downloaden en inlezen (gemeenten.csv.gz)...");

    const muniCodeByKey = new Map<string, string>();
    const muniCodeSet = new Set<string>();
    const muniBatch: Array<[string, string, string | null, string | null, number | null]> = [];

    const flushMunicipalities = () => {
      if (muniBatch.length === 0) return;
      runInTransaction(db, () => {
        const stmt = db.prepare(UPSERT_MUNICIPALITY_SQL);
        try {
          for (const row of muniBatch) {
            stmt.run(row);
          }
        } finally {
          stmt.free();
        }
      });
      muniBatch.length = 0;
    };

    let muniCols: Record<"code" | "name" | "slug" | "province" | "population", number> | null = null;
    const gemeentenStream = await openGunzipCsvStream(RAADKIJKER_DUMP_URLS.gemeenten, deps);
    await parseCsvStream(gemeentenStream, {
      signal: deps?.signal,
      onHeaders: (headers) => {
        muniCols = buildFlexibleColumnMap(
          headers,
          {
            code: ["code", "cbs_code", "cbscode", "gemeente_code", "gemeentecode", "id", "gm_code"],
            name: ["name", "naam", "gemeente_naam", "gemeentenaam", "gemeente"],
            slug: ["slug", "url_slug", "pad", "korte_naam"],
            province: ["province", "provincie", "provincienaam"],
            population: ["population", "inwoners", "inwonertal", "aantal_inwoners"],
          },
          "gemeenten",
          stats.warnings
        );
      },
      onRow: (row) => {
        if (!muniCols) return;
        const rawCode = cell(row, muniCols.code);
        const name = cell(row, muniCols.name);
        const rawSlug = cell(row, muniCols.slug);
        const code = rawCode || normalizeMunicipalityKey(rawSlug || name);
        if (!code || !name) return;

        const slug = rawSlug || normalizeMunicipalityKey(name);
        const province = cell(row, muniCols.province) || null;
        const popRaw = cell(row, muniCols.population).replace(/[^0-9]/g, "");
        const population = popRaw ? Number(popRaw) : null;

        muniCodeSet.add(code);
        muniCodeByKey.set(code.toLowerCase(), code);
        muniCodeByKey.set(normalizeMunicipalityKey(name), code);
        if (slug) muniCodeByKey.set(normalizeMunicipalityKey(slug), code);

        if (
          !stats.targetMunicipalityCode &&
          (normalizeMunicipalityKey(name) === targetMuniKey ||
            normalizeMunicipalityKey(slug) === targetMuniKey ||
            code.toLowerCase() === targetMuniKey)
        ) {
          stats.targetMunicipalityCode = code;
        }

        muniBatch.push([code, name, slug || null, province, Number.isFinite(population) ? population : null]);
        stats.municipalitiesLoaded += 1;
        if (muniBatch.length >= SQLITE_BATCH_SIZE) {
          flushMunicipalities();
        }
      },
    });
    flushMunicipalities();

    if (!stats.targetMunicipalityCode) {
      stats.warnings.push(
        `Doelgemeente '${targetMunicipalityName}' niet direct gematcht in gemeenten.csv.gz; fallback op naam/slug-matching actief.`
      );
    }

    const resolveMuniCode = (rawCodeOrName: string, fallbackName = ""): string => {
      const c = String(rawCodeOrName || "").trim();
      if (c && muniCodeSet.has(c)) return c;
      const byDirect = muniCodeByKey.get(c.toLowerCase());
      if (byDirect) return byDirect;
      const byNorm = muniCodeByKey.get(normalizeMunicipalityKey(c));
      if (byNorm) return byNorm;
      if (fallbackName) {
        const byFallback = muniCodeByKey.get(normalizeMunicipalityKey(fallbackName));
        if (byFallback) return byFallback;
      }
      return c || normalizeMunicipalityKey(fallbackName) || "onbekend";
    };

    const isTargetMunicipality = (muniCode: string, rawMuniName = ""): boolean => {
      if (stats.targetMunicipalityCode && muniCode === stats.targetMunicipalityCode) {
        return true;
      }
      if (normalizeMunicipalityKey(muniCode) === targetMuniKey) {
        return true;
      }
      if (rawMuniName && normalizeMunicipalityKey(rawMuniName) === targetMuniKey) {
        return true;
      }
      return false;
    };

    // ------------------------------------------------------------------
    // STAGE 2: raadsleden.csv.gz -> compact Map<councillorId, { party, municipalityCode }>
    // ------------------------------------------------------------------
    report(18, "raadsleden", "Raadsleden indexeren voor stem-aggregatie (raadsleden.csv.gz)...");

    const councillorMap = new Map<string, { party: string; municipalityCode: string }>();
    let raadCols: Record<"id" | "party" | "municipality_code", number> | null = null;

    const raadsledenStream = await openGunzipCsvStream(RAADKIJKER_DUMP_URLS.raadsleden, deps);
    await parseCsvStream(raadsledenStream, {
      signal: deps?.signal,
      onHeaders: (headers) => {
        raadCols = buildFlexibleColumnMap(
          headers,
          {
            id: ["id", "raadslid_id", "lid_id", "persoon_id", "councillor_id", "member_id"],
            party: ["party", "partij", "fractie", "fractienaam", "partijnaam", "groepering"],
            municipality_code: [
              "municipality_code",
              "gemeente_code",
              "gemeentecode",
              "cbs_code",
              "gemeente_id",
              "gemeente",
            ],
          },
          "raadsleden",
          stats.warnings
        );
      },
      onRow: (row) => {
        if (!raadCols) return;
        const id = cell(row, raadCols.id);
        if (!id) return;
        const party = cell(row, raadCols.party) || "Onbekend";
        const municipalityCode = resolveMuniCode(cell(row, raadCols.municipality_code));
        councillorMap.set(id, { party, municipalityCode });
        stats.councillorsIndexed += 1;
      },
    });

    // ------------------------------------------------------------------
    // STAGE 3: moties.csv.gz (in-flight filtered + cache-preserving upsert)
    // ------------------------------------------------------------------
    report(35, "moties", "Moties streamen en in-flight filteren (moties.csv.gz)...");

    const keptMotionIds = new Set<string>();
    const motionBatch: Array<any[]> = [];

    const flushMotions = () => {
      if (motionBatch.length === 0) return;
      runInTransaction(db, () => {
        const stmt = db.prepare(UPSERT_MOTION_CACHE_SAFE_SQL);
        try {
          for (const params of motionBatch) {
            stmt.run(params);
          }
        } finally {
          stmt.free();
        }
      });
      motionBatch.length = 0;
    };

    let motieCols: Record<
      | "id"
      | "municipality_code"
      | "municipality_name"
      | "title"
      | "summary_text"
      | "type"
      | "result"
      | "meeting_date"
      | "party"
      | "source_url"
      | "raw_updated_at",
      number
    > | null = null;

    const motiesStream = await openGunzipCsvStream(RAADKIJKER_DUMP_URLS.moties, deps);
    await parseCsvStream(motiesStream, {
      signal: deps?.signal,
      onHeaders: (headers) => {
        motieCols = buildFlexibleColumnMap(
          headers,
          {
            id: ["id", "motie_id", "voorstel_id", "document_id", "external_id"],
            municipality_code: [
              "municipality_code",
              "gemeente_code",
              "gemeentecode",
              "cbs_code",
              "gemeente_id",
              "gemeente",
            ],
            municipality_name: ["municipality_name", "gemeente_naam", "gemeentenaam", "gemeente"],
            title: ["title", "titel", "onderwerp", "naam", "omschrijving"],
            summary_text: [
              "summary_text",
              "summary",
              "samenvatting",
              "toelichting",
              "beschrijving",
              "tekst_kort",
            ],
            type: ["type", "soort", "instrument", "documenttype", "categorie"],
            result: ["result", "uitslag", "resultaat", "besluit", "status", "uitkomst"],
            meeting_date: [
              "meeting_date",
              "vergaderdatum",
              "datum",
              "datum_vergadering",
              "ingediend_op",
              "date",
            ],
            party: [
              "party",
              "partij",
              "fractie",
              "indiener",
              "indienende_partij",
              "indieners",
              "hoofdindiener",
            ],
            source_url: ["source_url", "url", "link", "bron_url", "raadkijker_url", "permalink"],
            document_url: [
              "bron_document_url",
              "source_document_url",
              "document_url",
              "pdf_url",
            ],
            raw_updated_at: [
              "raw_updated_at",
              "updated_at",
              "modified_at",
              "gewijzigd_op",
              "laatst_gewijzigd",
            ],
          },
          "moties",
          stats.warnings
        );
      },
      onRow: (row) => {
        if (!motieCols) return;
        stats.motionsScanned += 1;

        const id = cell(row, motieCols.id);
        const title = cell(row, motieCols.title);
        if (!id || !title) return;

        const rawMuniCode = cell(row, motieCols.municipality_code);
        const rawMuniName = cell(row, motieCols.municipality_name);
        const municipalityCode = resolveMuniCode(rawMuniCode, rawMuniName);

        const type = cell(row, motieCols.type) || "motie";
        const result = cell(row, motieCols.result) || "";
        const meetingDate = normalizeIsoDate(cell(row, motieCols.meeting_date));

        const localMatch =
          isTargetMunicipality(municipalityCode, rawMuniName) &&
          (!meetingDate || meetingDate >= localCutoffDate);

        const amendmentMatch =
          !localMatch &&
          isAmendmentType(type) &&
          Boolean(!meetingDate || meetingDate >= amendmentCutoffDate);

        const nationalMatch =
          !localMatch &&
          !amendmentMatch &&
          isMotionType(type) &&
          isAdoptedResult(result) &&
          Boolean(meetingDate && meetingDate >= nationalCutoffDate);

        if (!localMatch && !amendmentMatch && !nationalMatch) return;

        keptMotionIds.add(id);
        stats.motionsKept += 1;
        if (localMatch) stats.motionsLocalKept += 1;
        else if (amendmentMatch) stats.amendmentsKept = (stats.amendmentsKept || 0) + 1;
        else stats.motionsNationalKept += 1;

        const summaryText = cell(row, motieCols.summary_text) || null;
        const party = cell(row, motieCols.party) || null;
        const sourceUrl =
          normalizeRaadkijkerSourceUrl(cell(row, motieCols.source_url), id) ||
          buildRaadkijkerMotionUrl(id);
        const documentUrl = sanitizeSourceUrl(cell(row, motieCols.document_url));
        const rawUpdatedAt = cell(row, motieCols.raw_updated_at) || null;

        motionBatch.push([
          id,
          municipalityCode,
          title,
          summaryText,
          type,
          result || null,
          meetingDate,
          party,
          null, // full_text preserved via COALESCE on existing row
          null, // proposers_json preserved via COALESCE on existing row
          null, // votes_summary_json preserved/updated in Stage 4
          sourceUrl,
          documentUrl,
          null, // fetched_full_at preserved via COALESCE on existing row
          rawUpdatedAt,
        ]);

        if (motionBatch.length >= SQLITE_BATCH_SIZE) {
          flushMotions();
        }
      },
    });
    flushMotions();

    // ------------------------------------------------------------------
    // STAGE 4: stemmen.csv.gz -> compact per-motion aggregation
    // ------------------------------------------------------------------
    report(
      62,
      "stemmen",
      `Stemmen aggregeren voor ${keptMotionIds.size} behouden moties (stemmen.csv.gz)...`
    );

    const voteAggregations = new Map<string, VotesSummary>();
    let stemCols: Record<"motion_id" | "councillor_id" | "vote" | "party" | "weight", number> | null =
      null;

    const stemmenStream = await openGunzipCsvStream(RAADKIJKER_DUMP_URLS.stemmen, deps);
    await parseCsvStream(stemmenStream, {
      signal: deps?.signal,
      onHeaders: (headers) => {
        stemCols = buildFlexibleColumnMap(
          headers,
          {
            motion_id: ["motion_id", "motie_id", "voorstel_id", "stemming_motie_id", "id_motie"],
            councillor_id: ["councillor_id", "raadslid_id", "lid_id", "persoon_id", "member_id"],
            vote: ["vote", "stem", "stemming", "keuze", "waarde", "uitslag"],
            party: ["party", "partij", "fractie", "fractienaam", "partijnaam"],
            weight: ["weight", "aantal", "zetels", "count", "stemmen"],
          },
          "stemmen",
          stats.warnings
        );
      },
      onRow: (row) => {
        if (!stemCols) return;
        stats.votesScanned += 1;

        const motionId = cell(row, stemCols.motion_id);
        if (!motionId || !keptMotionIds.has(motionId)) return;

        const voteClass = classifyVoteValue(cell(row, stemCols.vote));
        if (voteClass === "unknown") return;

        stats.votesMatched += 1;

        const councillorId = cell(row, stemCols.councillor_id);
        const councillor = councillorId ? councillorMap.get(councillorId) : undefined;
        const party = councillor?.party || cell(row, stemCols.party) || "Onbekend";

        const rawWeight = cell(row, stemCols.weight);
        const parsedWeight = rawWeight ? Number(rawWeight) : 1;
        const weight =
          Number.isFinite(parsedWeight) && parsedWeight > 0 ? Math.round(parsedWeight) : 1;

        let summary = voteAggregations.get(motionId);
        if (!summary) {
          summary = {
            votes_for: 0,
            votes_against: 0,
            votes_abstain: 0,
            parties_for: {},
            parties_against: {},
          };
          voteAggregations.set(motionId, summary);
        }

        if (voteClass === "for") {
          summary.votes_for += weight;
          summary.parties_for[party] = (summary.parties_for[party] || 0) + weight;
        } else if (voteClass === "against") {
          summary.votes_against += weight;
          summary.parties_against[party] = (summary.parties_against[party] || 0) + weight;
        } else {
          summary.votes_abstain += weight;
        }
      },
    });

    // Free councillor map immediately after vote aggregation
    councillorMap.clear();

    // Batch-write aggregated votes_summary_json to rk_motions
    const voteEntries = Array.from(voteAggregations.entries());
    for (let i = 0; i < voteEntries.length; i += SQLITE_BATCH_SIZE) {
      const slice = voteEntries.slice(i, i + SQLITE_BATCH_SIZE);
      runInTransaction(db, () => {
        const stmt = db.prepare("UPDATE rk_motions SET votes_summary_json = ? WHERE id = ?");
        try {
          for (const [motionId, summary] of slice) {
            stmt.run([JSON.stringify(summary), motionId]);
            stats.motionsWithVotesUpdated += 1;
          }
        } finally {
          stmt.free();
        }
      });
    }
    voteAggregations.clear();

    // ------------------------------------------------------------------
    // STAGE 5: documenten.csv.gz (strictly target municipality, last 24m)
    // ------------------------------------------------------------------
    report(
      82,
      "documenten",
      `Lokale documenten filteren voor ${targetMunicipalityName} (documenten.csv.gz)...`
    );

    const docBatch: Array<[string, string, string, string | null, string | null, string | null]> =
      [];
    const flushDocs = () => {
      if (docBatch.length === 0) return;
      runInTransaction(db, () => {
        const stmt = db.prepare(UPSERT_LOCAL_DOC_SQL);
        try {
          for (const params of docBatch) {
            stmt.run(params);
          }
        } finally {
          stmt.free();
        }
      });
      docBatch.length = 0;
    };

    let docCols: Record<
      "id" | "municipality_code" | "municipality_name" | "title" | "type" | "meeting_date" | "source_url",
      number
    > | null = null;

    const documentenStream = await openGunzipCsvStream(RAADKIJKER_DUMP_URLS.documenten, deps);
    await parseCsvStream(documentenStream, {
      signal: deps?.signal,
      onHeaders: (headers) => {
        docCols = buildFlexibleColumnMap(
          headers,
          {
            id: ["id", "document_id", "doc_id", "stuk_id"],
            municipality_code: [
              "municipality_code",
              "gemeente_code",
              "gemeentecode",
              "cbs_code",
              "gemeente_id",
              "gemeente",
            ],
            municipality_name: ["municipality_name", "gemeente_naam", "gemeentenaam", "gemeente"],
            title: ["title", "titel", "onderwerp", "naam", "documentnaam"],
            type: ["type", "soort", "documenttype", "categorie"],
            meeting_date: ["meeting_date", "vergaderdatum", "datum", "publicatiedatum", "date"],
            source_url: ["source_url", "url", "link", "bron_url", "pdf_url"],
          },
          "documenten",
          stats.warnings
        );
      },
      onRow: (row) => {
        if (!docCols) return;
        stats.localDocsScanned += 1;

        const rawMuniCode = cell(row, docCols.municipality_code);
        const rawMuniName = cell(row, docCols.municipality_name);
        const municipalityCode = resolveMuniCode(rawMuniCode, rawMuniName);

        if (!isTargetMunicipality(municipalityCode, rawMuniName)) return;

        const meetingDate = normalizeIsoDate(cell(row, docCols.meeting_date));
        if (meetingDate && meetingDate < localCutoffDate) return;

        const id = cell(row, docCols.id);
        const title = cell(row, docCols.title);
        if (!id || !title) return;

        stats.localDocsKept += 1;
        docBatch.push([
          id,
          municipalityCode,
          title,
          cell(row, docCols.type) || null,
          meetingDate,
          sanitizeSourceUrl(cell(row, docCols.source_url)),
        ]);

        if (docBatch.length >= SQLITE_BATCH_SIZE) {
          flushDocs();
        }
      },
    });
    flushDocs();

    // Automatically rerun the 5-gate decision engine in a Worker Thread after bulk sync
    if (deps?.autoRecompute !== false) {
      report(94, "beslisboom", "5-poorts Motie-Radar beslisboom herberekenen...");
      try {
        const recomputeRes = await recomputeMotieRadarClusters({
          db,
          persist,
          targetMunicipality: targetMunicipalityName,
          nowFn,
        });
        stats.clustersComputed = recomputeRes.clustersSaved;
      } catch (recomputeErr: any) {
        stats.warnings.push(
          `Herberekening Motie-Radar na bulk-sync gaf een waarschuwing: ${recomputeErr?.message || String(recomputeErr)}`
        );
      }
    }

    // Record bulk started_at (UTC) as the initial last_modified_since cursor for future incremental syncs
    const finishedAt = new Date(nowFn()).toISOString();
    finishSyncRun(db, runId, {
      status: "completed",
      finishedAt,
      progressStage: "voltooid",
      stats,
      lastModifiedSince: startedAt,
      errorMessage: null,
    });
    persist();
    deps?.onProgress?.(100, "voltooid", "RaadKijker bulk-synchronisatie voltooid.");

    return { runId, stats, lastModifiedSince: startedAt };
  } catch (err: any) {
    const isAborted = Boolean(deps?.signal?.aborted);
    finishSyncRun(db, runId, {
      status: isAborted ? "cancelled" : "failed",
      finishedAt: new Date(nowFn()).toISOString(),
      progressStage: isAborted ? "geannuleerd" : "mislukt",
      stats,
      errorMessage: err?.message || String(err),
    });
    persist();
    throw err;
  }
}

// ============================================================================
// ON-DEMAND MOTION DETAIL FETCH & CACHE (GET /api/v2/motions/{id})
// ============================================================================

export interface FetchMotionDetailsResult {
  motion: RaadkijkerMotionRow | null;
  fullTextAvailable: boolean;
  missingApiKey: boolean;
  fromCache: boolean;
  error?: string;
}

function extractFullTextFromApiV2(payload: any): string | null {
  const candidates = [
    payload?.full_text,
    payload?.text,
    payload?.document_tekst,
    payload?.body,
    payload?.content,
    payload?.tekst,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed) return trimmed;
    } else if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      const direct =
        typeof candidate.full_text === "string"
          ? candidate.full_text
          : typeof candidate.text === "string"
            ? candidate.text
            : typeof candidate.document_tekst === "string"
              ? candidate.document_tekst
              : typeof candidate.body === "string"
                ? candidate.body
                : "";
      if (direct.trim()) return direct.trim();
      const parts: string[] = [];
      for (const [k, v] of Object.entries(candidate)) {
        if (typeof v === "string" && v.trim()) {
          parts.push(`${k}: ${v.trim()}`);
        } else if (Array.isArray(v)) {
          const joined = v
            .filter((entry) => typeof entry === "string" && entry.trim())
            .map((entry) => entry.trim())
            .join("\n");
          if (joined) parts.push(`${k}:\n${joined}`);
        }
      }
      if (parts.length > 0) return parts.join("\n\n");
    }
  }
  return null;
}

function extractProposersJsonFromApiV2(payload: any): string | null {
  const rawProposers = payload?.proposers ?? payload?.indieners ?? payload?.sponsors ?? null;
  if (!rawProposers) return null;
  if (Array.isArray(rawProposers)) {
    return rawProposers.length > 0 ? JSON.stringify(rawProposers) : null;
  }
  if (typeof rawProposers === "string") {
    return rawProposers.trim() ? JSON.stringify([rawProposers.trim()]) : null;
  }
  if (typeof rawProposers === "object") {
    return Object.keys(rawProposers).length > 0 ? JSON.stringify([rawProposers]) : null;
  }
  return null;
}

function extractDocumentUrlFromApi(payload: any): string | null {
  const fileUrl =
    Array.isArray(payload?.files) && payload.files.length > 0
      ? payload.files[0]?.url ?? payload.files[0]?.source_url ?? ""
      : Array.isArray(payload?.bestanden) && payload.bestanden.length > 0
        ? payload.bestanden[0]?.url ?? payload.bestanden[0]?.bron_url ?? ""
        : "";
  const raw = String(
    payload?.source_document_url ??
      payload?.bron_document_url ??
      payload?.document_url ??
      fileUrl ??
      ""
  );
  return sanitizeSourceUrl(raw);
}

function extractSourceUrlFromApiV2(payload: any, motionId?: string): string | null {
  const explicitPageUrl = String(
    payload?.raadkijker_url ?? payload?.source_url ?? payload?.url ?? ""
  ).trim();
  if (explicitPageUrl) {
    return normalizeRaadkijkerSourceUrl(explicitPageUrl, motionId);
  }
  if (motionId && String(motionId).trim()) {
    return buildRaadkijkerMotionUrl(String(motionId).trim());
  }
  return extractDocumentUrlFromApi(payload);
}

function extractVotesSummaryFromApiV2(payload: any): VotesSummary | null {
  const votesRaw = payload?.votes || payload?.stemmen || payload?.voting;

  if (Array.isArray(votesRaw) && votesRaw.length > 0) {
    const summary: VotesSummary = {
      votes_for: 0,
      votes_against: 0,
      votes_abstain: 0,
      parties_for: {},
      parties_against: {},
    };
    for (const v of votesRaw) {
      const cls = classifyVoteValue(String(v?.vote || v?.stem || v?.value || ""));
      if (cls === "unknown") continue;
      const party = String(v?.party || v?.fractie || v?.partij || "Onbekend").trim() || "Onbekend";
      const weight = Math.max(1, Math.round(Number(v?.weight || v?.seats || v?.count || 1) || 1));
      if (cls === "for") {
        summary.votes_for += weight;
        summary.parties_for[party] = (summary.parties_for[party] || 0) + weight;
      } else if (cls === "against") {
        summary.votes_against += weight;
        summary.parties_against[party] = (summary.parties_against[party] || 0) + weight;
      } else {
        summary.votes_abstain += weight;
      }
    }
    if (summary.votes_for + summary.votes_against + summary.votes_abstain > 0) {
      return summary;
    }
  }

  if (votesRaw && typeof votesRaw === "object" && !Array.isArray(votesRaw)) {
    const votesFor = Number(votesRaw.votes_for ?? votesRaw.for ?? votesRaw.voor ?? 0) || 0;
    const votesAgainst = Number(votesRaw.votes_against ?? votesRaw.against ?? votesRaw.tegen ?? 0) || 0;
    const votesAbstain = Number(votesRaw.votes_abstain ?? votesRaw.abstain ?? votesRaw.onthouden ?? 0) || 0;
    if (votesFor + votesAgainst + votesAbstain > 0) {
      return {
        votes_for: votesFor,
        votes_against: votesAgainst,
        votes_abstain: votesAbstain,
        parties_for:
          votesRaw.parties_for && typeof votesRaw.parties_for === "object"
            ? votesRaw.parties_for
            : {},
        parties_against:
          votesRaw.parties_against && typeof votesRaw.parties_against === "object"
            ? votesRaw.parties_against
            : {},
      };
    }
  }

  // RaadKijker API v2 (English) and API v1 (Dutch) expose top-level vote counts
  const topFor = Number(payload?.votes_for ?? payload?.stemmen_voor ?? 0) || 0;
  const topAgainst = Number(payload?.votes_against ?? payload?.stemmen_tegen ?? 0) || 0;
  const topAbstain = Number(payload?.votes_abstain ?? payload?.stemmen_onthouding ?? 0) || 0;
  if (topFor + topAgainst + topAbstain > 0) {
    return {
      votes_for: topFor,
      votes_against: topAgainst,
      votes_abstain: topAbstain,
      parties_for: {},
      parties_against: {},
    };
  }

  return null;
}

function normalizeMotionRowUrls(row: RaadkijkerMotionRow | null): RaadkijkerMotionRow | null {
  if (!row) return null;
  return {
    ...row,
    source_url: normalizeRaadkijkerSourceUrl(row.source_url, row.id),
    document_url: row.document_url ? sanitizeSourceUrl(row.document_url) : null,
  };
}

export async function fetchMotionFullDetails(
  motionId: string,
  deps?: RaadkijkerSyncDeps
): Promise<FetchMotionDetailsResult> {
  const cleanId = String(motionId || "").trim();
  if (!cleanId || cleanId.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(cleanId)) {
    throw new Error("Ongeldig motie-ID.");
  }

  const { db, persist } = resolveDb(deps);
  const nowFn = deps?.nowFn ?? (() => Date.now());
  const existingRows = queryRows<RaadkijkerMotionRow>(
    db,
    "SELECT * FROM rk_motions WHERE id = ? LIMIT 1",
    [cleanId]
  );
  const existing = normalizeMotionRowUrls(existingRows[0] || null);

  // Already fetched full text previously -> return cached record with 0 API calls
  if (existing && existing.fetched_full_at) {
    return {
      motion: existing,
      fullTextAvailable: Boolean(existing.full_text && existing.full_text.trim().length > 0),
      missingApiKey: false,
      fromCache: true,
    };
  }

  const apiKey = normalizeRaadkijkerApiKey(deps?.apiKey ?? process.env.RAADKIJKER_API_KEY);
  if (!apiKey) {
    return {
      motion: existing,
      fullTextAvailable: Boolean(existing?.full_text && existing.full_text.trim().length > 0),
      missingApiKey: true,
      fromCache: Boolean(existing),
    };
  }

  const v2Url = `${RAADKIJKER_API_V2_BASE}/motions/${encodeURIComponent(cleanId)}`;
  const v1Url = `${RAADKIJKER_API_V1_BASE}/moties/${encodeURIComponent(cleanId)}`;

  let res = await fetchRaadkijkerApiV2Json<any>(v2Url, apiKey, deps);

  // Fallback 1: if API v2 is blocked by Cloudflare 403 or unavailable (NOT an invalid API key), try API v1
  if ((!res.ok || !res.data) && !isInvalidApiKeyResponse(res.status, res.rawText)) {
    const shouldTryV1 =
      isCloudflareChallengeResponse(res.status, res.rawText, res.headers) ||
      res.status === 404 ||
      res.status >= 500;
    if (shouldTryV1) {
      const v1Res = await fetchRaadkijkerApiV2Json<any>(v1Url, apiKey, deps);
      if (v1Res.ok && v1Res.data) {
        res = v1Res;
      } else if (!isCloudflareChallengeResponse(res.status, res.rawText, res.headers)) {
        res = v1Res;
      }
    }
  }

  // Fallback 2 (real network mode only): if node:https hit a Cloudflare 403 challenge, retry via native fetch (undici)
  if (
    (!res.ok || !res.data) &&
    !deps?.fetchJson &&
    isCloudflareChallengeResponse(res.status, res.rawText, res.headers)
  ) {
    const nativeAttempts: Array<{ url: string; useQueryApiKey: boolean }> = [
      { url: v2Url, useQueryApiKey: false },
      { url: v1Url, useQueryApiKey: false },
      { url: v1Url, useQueryApiKey: true },
    ];
    for (const attempt of nativeAttempts) {
      const nativeRes = await fetchRaadkijkerJsonViaNativeFetch<any>(attempt.url, apiKey, {
        useQueryApiKey: attempt.useQueryApiKey,
        signal: deps?.signal,
      });
      if (nativeRes.ok && nativeRes.data) {
        res = nativeRes;
        break;
      }
      if (isInvalidApiKeyResponse(nativeRes.status, nativeRes.rawText)) {
        res = nativeRes;
        break;
      }
    }
  }

  // Fallback 3 (zero-Cloudflare PDF extraction): extract directly from official bron_document_url / object storage PDF
  if (!res.ok || !res.data) {
    const pdfCandidateUrl =
      existing?.document_url ||
      (existing?.source_url && isAllowedDirectPdfDocumentUrl(existing.source_url).allowed
        ? existing.source_url
        : null);

    if (
      pdfCandidateUrl &&
      existing &&
      !isInvalidApiKeyResponse(res.status, res.rawText)
    ) {
      const pdfFetcher = deps?.fetchPdfText ?? defaultFetchPdfText;
      const pdfText = await pdfFetcher(pdfCandidateUrl, deps?.signal).catch(() => null);
      if (pdfText && pdfText.trim().length >= 40) {
        const nowIso = new Date(nowFn()).toISOString();
        const repairedSourceUrl =
          normalizeRaadkijkerSourceUrl(existing.source_url, cleanId) ||
          buildRaadkijkerMotionUrl(cleanId);
        runInTransaction(db, () => {
          db.run(
            `UPDATE rk_motions
             SET full_text = ?, source_url = ?, document_url = COALESCE(document_url, ?), fetched_full_at = ?
             WHERE id = ?`,
            [pdfText.trim(), repairedSourceUrl, pdfCandidateUrl, nowIso, cleanId]
          );
        });
        persist();
        const updated = normalizeMotionRowUrls(
          queryRows<RaadkijkerMotionRow>(
            db,
            "SELECT * FROM rk_motions WHERE id = ? LIMIT 1",
            [cleanId]
          )[0] || null
        );
        return {
          motion: updated || { ...existing, full_text: pdfText.trim(), fetched_full_at: nowIso },
          fullTextAvailable: true,
          missingApiKey: false,
          fromCache: false,
        };
      }
    }

    if (existing) {
      return {
        motion: existing,
        fullTextAvailable: Boolean(existing.full_text && existing.full_text.trim().length > 0),
        missingApiKey: false,
        fromCache: true,
        error: formatRaadkijkerHttpError(
          "RaadKijker API v2 kon volledige tekst niet ophalen",
          res.status,
          res.rawText,
          res.headers
        ),
      };
    }
    return {
      motion: null,
      fullTextAvailable: false,
      missingApiKey: false,
      fromCache: false,
      error: formatRaadkijkerHttpError(
        "Motie niet gevonden bij RaadKijker",
        res.status,
        res.rawText,
        res.headers
      ),
    };
  }

  const payload = res.data?.data ?? res.data?.motion ?? res.data;
  const fullText = extractFullTextFromApiV2(payload);
  const proposersJson = extractProposersJsonFromApiV2(payload);

  const votesSummary = extractVotesSummaryFromApiV2(payload);
  const votesSummaryJson = votesSummary ? JSON.stringify(votesSummary) : null;

  const nowIso = new Date(nowFn()).toISOString();
  const title =
    String(payload?.title ?? payload?.titel ?? existing?.title ?? "").trim() ||
    existing?.title ||
    cleanId;
  const municipalityCode =
    String(
      payload?.municipality_code ??
        payload?.municipality?.code ??
        payload?.gemeente_cbs_code ??
        payload?.gemeente_code ??
        existing?.municipality_code ??
        "onbekend"
    ).trim() || "onbekend";
  const summaryText =
    String(payload?.summary ?? payload?.summary_text ?? payload?.samenvatting ?? "").trim() ||
    existing?.summary_text ||
    null;
  const type = String(payload?.type ?? existing?.type ?? "motie").trim() || "motie";
  const result =
    String(payload?.result ?? payload?.uitslag ?? existing?.result ?? "").trim() || null;
  const meetingDate =
    normalizeIsoDate(
      String(payload?.meeting_date ?? payload?.vergadering_datum ?? payload?.date ?? payload?.datum ?? "")
    ) ||
    existing?.meeting_date ||
    null;
  const party =
    String(
      payload?.proposer_party ??
        payload?.indiener_partij ??
        payload?.party ??
        payload?.fractie ??
        existing?.party ??
        ""
    ).trim() || null;
  const documentUrl = extractDocumentUrlFromApi(payload) || existing?.document_url || null;
  const sourceUrl =
    extractSourceUrlFromApiV2(payload, cleanId) ||
    normalizeRaadkijkerSourceUrl(existing?.source_url, cleanId) ||
    buildRaadkijkerMotionUrl(cleanId);
  const rawUpdatedAt =
    String(
      payload?.modified_at ??
        payload?.updated_at ??
        payload?.gewijzigd_op ??
        existing?.raw_updated_at ??
        ""
    ).trim() || nowIso;

  runInTransaction(db, () => {
    db.run(
      `INSERT INTO rk_motions (
        id, municipality_code, title, summary_text, type, result,
        meeting_date, party, full_text, proposers_json, votes_summary_json,
        source_url, document_url, fetched_full_at, raw_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        municipality_code = COALESCE(NULLIF(excluded.municipality_code, 'onbekend'), rk_motions.municipality_code),
        title = COALESCE(excluded.title, rk_motions.title),
        summary_text = COALESCE(excluded.summary_text, rk_motions.summary_text),
        type = COALESCE(excluded.type, rk_motions.type),
        result = COALESCE(excluded.result, rk_motions.result),
        meeting_date = COALESCE(excluded.meeting_date, rk_motions.meeting_date),
        party = COALESCE(excluded.party, rk_motions.party),
        full_text = COALESCE(excluded.full_text, rk_motions.full_text),
        proposers_json = COALESCE(excluded.proposers_json, rk_motions.proposers_json),
        votes_summary_json = COALESCE(excluded.votes_summary_json, rk_motions.votes_summary_json),
        source_url = COALESCE(excluded.source_url, rk_motions.source_url),
        document_url = COALESCE(excluded.document_url, rk_motions.document_url),
        fetched_full_at = excluded.fetched_full_at,
        raw_updated_at = COALESCE(excluded.raw_updated_at, rk_motions.raw_updated_at)`,
      [
        cleanId,
        municipalityCode,
        title,
        summaryText,
        type,
        result,
        meetingDate,
        party,
        fullText,
        proposersJson,
        votesSummaryJson,
        sourceUrl,
        documentUrl,
        nowIso,
        rawUpdatedAt,
      ]
    );
  });
  persist();

  const updated = normalizeMotionRowUrls(
    queryRows<RaadkijkerMotionRow>(
      db,
      "SELECT * FROM rk_motions WHERE id = ? LIMIT 1",
      [cleanId]
    )[0] || null
  );

  return {
    motion: updated || existing,
    fullTextAvailable: Boolean(updated?.full_text && updated.full_text.trim().length > 0),
    missingApiKey: false,
    fromCache: false,
  };
}

// ============================================================================
// INCREMENTAL SYNC (GET /api/v2/motions?modified_since=<UTC_ISO>&limit=100&offset=...)
// ============================================================================

export async function runIncrementalSync(
  deps?: RaadkijkerSyncDeps
): Promise<{ runId: string; stats: RaadkijkerSyncStats; lastModifiedSince: string }> {
  const { db, persist } = resolveDb(deps);
  const nowFn = deps?.nowFn ?? (() => Date.now());

  recoverStaleRaadkijkerSyncRuns(db, RAADKIJKER_STALE_RUN_MINUTES, nowFn());

  const apiKey = normalizeRaadkijkerApiKey(deps?.apiKey ?? process.env.RAADKIJKER_API_KEY);
  if (!apiKey) {
    throw new Error(
      "RAADKIJKER_API_KEY ontbreekt. Stel een gratis API-sleutel in via .env om incrementeel te synchroniseren, of gebruik de wekelijkse bulk-sync."
    );
  }

  const activeRuns = queryRows<{ id: string }>(
    db,
    "SELECT id FROM rk_sync_runs WHERE status = 'running' LIMIT 1"
  );
  if (activeRuns.length > 0) {
    throw new Error(`Er draait al een RaadKijker-synchronisatie (${activeRuns[0].id}).`);
  }

  const startedAt = new Date(nowFn()).toISOString();
  const targetMunicipalityName = resolveTargetMunicipalityName(deps?.targetMunicipality);
  const targetMuniKey = normalizeMunicipalityKey(targetMunicipalityName);
  const syncMonths = resolveSyncMonths(deps?.syncMonths);
  const nationalCutoffDate = subtractMonthsIsoDate(nowFn(), syncMonths);
  const localCutoffDate = subtractMonthsIsoDate(nowFn(), LOCAL_RETENTION_MONTHS);
  const amendmentCutoffDate = subtractMonthsIsoDate(nowFn(), AMENDMENT_RETENTION_MONTHS);

  // Resolve target municipality code from already stored rk_municipalities
  const muniRows = queryRows<{ code: string; name: string; slug: string | null }>(
    db,
    "SELECT code, name, slug FROM rk_municipalities"
  );
  let targetMunicipalityCode: string | null = null;
  for (const m of muniRows) {
    if (
      normalizeMunicipalityKey(m.name) === targetMuniKey ||
      normalizeMunicipalityKey(m.slug || "") === targetMuniKey ||
      m.code.toLowerCase() === targetMuniKey
    ) {
      targetMunicipalityCode = m.code;
      break;
    }
  }

  // Determine initial modified_since cursor from last successful sync run
  const lastCursorRows = queryRows<{ last_modified_since: string | null; started_at: string }>(
    db,
    `SELECT last_modified_since, started_at FROM rk_sync_runs
     WHERE status = 'completed' AND (last_modified_since IS NOT NULL OR started_at IS NOT NULL)
     ORDER BY started_at DESC LIMIT 1`
  );
  const fallbackCursor = new Date(nowFn() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const modifiedSinceCursor =
    lastCursorRows[0]?.last_modified_since || lastCursorRows[0]?.started_at || fallbackCursor;

  const stats: RaadkijkerSyncStats = {
    targetMunicipalityName,
    targetMunicipalityCode,
    syncMonths,
    municipalitiesLoaded: muniRows.length,
    councillorsIndexed: 0,
    motionsScanned: 0,
    motionsKept: 0,
    motionsLocalKept: 0,
    motionsNationalKept: 0,
    votesScanned: 0,
    votesMatched: 0,
    motionsWithVotesUpdated: 0,
    localDocsScanned: 0,
    localDocsKept: 0,
    pagesFetched: 0,
    warnings: [],
  };

  const runId = createSyncRunRecord(db, "incremental", startedAt, "incrementeel_ophalen");
  persist();

  let highestModifiedAt = modifiedSinceCursor;
  const seenIds = new Set<string>();

  try {
    const limit = RAADKIJKER_API_V2_MAX_LIMIT;
    let offset = 0;

    for (let page = 0; page < MAX_INCREMENTAL_PAGES; page++) {
      if (deps?.signal?.aborted) {
        throw new Error("Incrementele synchronisatie geannuleerd.");
      }

      const params = new URLSearchParams();
      params.set("modified_since", modifiedSinceCursor);
      params.set("limit", String(limit));
      params.set("offset", String(offset));

      const url = `${RAADKIJKER_API_V2_BASE}/motions?${params.toString()}`;
      deps?.onProgress?.(
        Math.min(95, 10 + page * 5),
        "incrementeel_ophalen",
        `Incrementele pagina ${page + 1} ophalen (offset ${offset})...`
      );

      const res = await fetchRaadkijkerApiV2Json<any>(url, apiKey, deps);
      if (!res.ok || !res.data) {
        throw new Error(
          formatRaadkijkerHttpError(
            "RaadKijker API v2 incrementele sync mislukt",
            res.status,
            res.rawText,
            res.headers
          )
        );
      }

      stats.pagesFetched = (stats.pagesFetched || 0) + 1;

      const items: any[] = Array.isArray(res.data)
        ? res.data
        : Array.isArray(res.data?.items)
          ? res.data.items
          : Array.isArray(res.data?.data)
            ? res.data.data
            : Array.isArray(res.data?.motions)
              ? res.data.motions
              : [];

      if (items.length === 0) {
        break;
      }

      let newIdsInPage = 0;
      const batchParams: Array<any[]> = [];

      for (const item of items) {
        const id = String(item?.id ?? item?.motion_id ?? "").trim();
        if (!id) continue;
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        newIdsInPage += 1;
        stats.motionsScanned += 1;

        const modAt = String(item?.modified_at ?? item?.updated_at ?? "").trim();
        if (modAt && modAt > highestModifiedAt) {
          highestModifiedAt = modAt;
        }

        const title = String(item?.title ?? item?.titel ?? "").trim();
        if (!title) continue;

        const municipalityCode = String(
          item?.municipality_code ?? item?.municipality?.code ?? item?.gemeente_code ?? "onbekend"
        ).trim();
        const municipalityName = String(
          item?.municipality_name ?? item?.municipality?.name ?? item?.gemeente_naam ?? ""
        ).trim();
        const type = String(item?.type ?? "motie").trim() || "motie";
        const result = String(item?.result ?? item?.uitslag ?? "").trim();
        const meetingDate = normalizeIsoDate(String(item?.meeting_date ?? item?.date ?? ""));

        const isTargetMuni =
          (targetMunicipalityCode && municipalityCode === targetMunicipalityCode) ||
          normalizeMunicipalityKey(municipalityCode) === targetMuniKey ||
          (municipalityName && normalizeMunicipalityKey(municipalityName) === targetMuniKey);

        const localMatch = Boolean(isTargetMuni && (!meetingDate || meetingDate >= localCutoffDate));
        const amendmentMatch =
          !localMatch &&
          isAmendmentType(type) &&
          Boolean(!meetingDate || meetingDate >= amendmentCutoffDate);
        const nationalMatch =
          !localMatch &&
          !amendmentMatch &&
          isMotionType(type) &&
          isAdoptedResult(result) &&
          Boolean(meetingDate && meetingDate >= nationalCutoffDate);

        if (!localMatch && !amendmentMatch && !nationalMatch) continue;

        stats.motionsKept += 1;
        if (localMatch) stats.motionsLocalKept += 1;
        else if (amendmentMatch) stats.amendmentsKept = (stats.amendmentsKept || 0) + 1;
        else stats.motionsNationalKept += 1;

        const summaryText =
          String(item?.summary ?? item?.summary_text ?? item?.samenvatting ?? "").trim() || null;
        const party =
          String(
            item?.proposer_party ?? item?.indiener_partij ?? item?.party ?? item?.fractie ?? ""
          ).trim() || null;
        const fullText = extractFullTextFromApiV2(item);
        const proposersJson = extractProposersJsonFromApiV2(item);
        const votesSummary = extractVotesSummaryFromApiV2(item);
        const votesSummaryJson = votesSummary ? JSON.stringify(votesSummary) : null;
        const documentUrl = extractDocumentUrlFromApi(item);
        const sourceUrl =
          extractSourceUrlFromApiV2(item, id) || buildRaadkijkerMotionUrl(id);

        batchParams.push([
          id,
          municipalityCode || "onbekend",
          title,
          summaryText,
          type,
          result || null,
          meetingDate,
          party,
          fullText,
          proposersJson,
          votesSummaryJson,
          sourceUrl,
          documentUrl,
          fullText ? startedAt : null,
          modAt || startedAt,
        ]);
      }

      if (batchParams.length > 0) {
        runInTransaction(db, () => {
          const stmt = db.prepare(UPSERT_MOTION_CACHE_SAFE_SQL);
          try {
            for (const p of batchParams) {
              stmt.run(p);
            }
          } finally {
            stmt.free();
          }
        });
      }

      // Guard against infinite pagination loops if server repeats the same page or equal timestamps
      if (newIdsInPage === 0) {
        stats.warnings.push(
          `Incrementele paginatie gestopt bij offset ${offset}: geen nieuwe unieke motie-ID's meer ontvangen.`
        );
        break;
      }

      if (items.length < limit) {
        break;
      }

      offset += items.length;
    }

    if (deps?.autoRecompute !== false) {
      deps?.onProgress?.(96, "beslisboom", "5-poorts Motie-Radar beslisboom herberekenen...");
      try {
        const recomputeRes = await recomputeMotieRadarClusters({
          db,
          persist,
          targetMunicipality: targetMunicipalityName,
          nowFn,
        });
        stats.clustersComputed = recomputeRes.clustersSaved;
      } catch (recomputeErr: any) {
        stats.warnings.push(
          `Herberekening Motie-Radar na incrementele sync gaf een waarschuwing: ${recomputeErr?.message || String(recomputeErr)}`
        );
      }
    }

    const finishedAt = new Date(nowFn()).toISOString();
    finishSyncRun(db, runId, {
      status: "completed",
      finishedAt,
      progressStage: "voltooid",
      stats,
      lastModifiedSince: highestModifiedAt,
      errorMessage: null,
    });
    persist();
    deps?.onProgress?.(100, "voltooid", "RaadKijker incrementele synchronisatie voltooid.");

    return { runId, stats, lastModifiedSince: highestModifiedAt };
  } catch (err: any) {
    const isAborted = Boolean(deps?.signal?.aborted);
    finishSyncRun(db, runId, {
      status: isAborted ? "cancelled" : "failed",
      finishedAt: new Date(nowFn()).toISOString(),
      progressStage: isAborted ? "geannuleerd" : "mislukt",
      stats,
      errorMessage: err?.message || String(err),
    });
    persist();
    throw err;
  }
}

// ============================================================================
// STATUS & BACKGROUND JOB QUEUE INTEGRATION
// ============================================================================

export function getRaadkijkerStatus(deps?: RaadkijkerSyncDeps) {
  const { db } = resolveDb(deps);
  const nowFn = deps?.nowFn ?? (() => Date.now());
  const rateLimiter = deps?.rateLimiter ?? sharedRaadkijkerRateLimiter;

  // Auto-recover any stale runs (> 30 min) on status inspection as well
  recoverStaleRaadkijkerSyncRuns(db, RAADKIJKER_STALE_RUN_MINUTES, nowFn());

  const recentRuns = queryRows<RaadkijkerSyncRunRow>(
    db,
    "SELECT * FROM rk_sync_runs ORDER BY started_at DESC LIMIT 5"
  );
  const latestRun = recentRuns[0] || null;
  const activeJobs = globalBackgroundJobQueue
    .getAllJobs(20)
    .filter(
      (j) =>
        (j.type === "RAADKIJKER_BULK_SYNC" || j.type === "RAADKIJKER_INCREMENTAL_SYNC") &&
        (j.status === "queued" || j.status === "running")
    );
  const activeJob = activeJobs[0] || null;

  const targetMunicipalityName = resolveTargetMunicipalityName(deps?.targetMunicipality);
  const targetMuniKey = normalizeMunicipalityKey(targetMunicipalityName);
  const matchedMuni = queryRows<{ code: string; name: string; province: string | null }>(
    db,
    "SELECT code, name, province FROM rk_municipalities WHERE LOWER(slug) = ? OR LOWER(name) = ? LIMIT 1",
    [targetMuniKey, targetMunicipalityName.toLowerCase()]
  )[0] || null;

  return {
    targetMunicipality: {
      name: matchedMuni?.name || targetMunicipalityName,
      code: matchedMuni?.code || null,
      province: matchedMuni?.province || null,
    },
    bulkSyncEnabled: String(process.env.RAADKIJKER_BULK_SYNC_ENABLED ?? "true").toLowerCase() !== "false",
    syncMonths: resolveSyncMonths(deps?.syncMonths),
    apiKeyConfigured: Boolean(normalizeRaadkijkerApiKey(deps?.apiKey ?? process.env.RAADKIJKER_API_KEY)),
    quota: rateLimiter.getSnapshot(),
    counts: {
      municipalities: queryCount(db, "rk_municipalities"),
      motions: queryCount(db, "rk_motions"),
      localDocs: queryCount(db, "rk_local_docs"),
      clusters: queryCount(db, "rk_radar_clusters"),
      syncRuns: queryCount(db, "rk_sync_runs"),
    },
    latestRun: latestRun
      ? {
          ...latestRun,
          stats: (() => {
            try {
              return latestRun.stats_json ? JSON.parse(latestRun.stats_json) : null;
            } catch {
              return null;
            }
          })(),
        }
      : null,
    activeJob: activeJob
      ? {
          id: activeJob.id,
          type: activeJob.type,
          status: activeJob.status,
          progressPercent: activeJob.progressPercent,
          currentAction: activeJob.currentAction,
          startedAt: activeJob.startedAt,
          queuedAt: activeJob.queuedAt,
          logs: activeJob.logs.slice(-15),
        }
      : null,
    attribution: {
      label: "Bron: RaadKijker",
      url: RAADKIJKER_BASE_URL,
    },
  };
}

export function enqueueRaadkijkerSync(
  type: RaadkijkerSyncType,
  options?: {
    initiatedBy?: string;
    deps?: RaadkijkerSyncDeps;
    onSyncCompleted?: (
      syncResult: any,
      reportProgress: (percent: number, message: string) => void
    ) => Promise<any>;
  }
): { job: BackgroundJob; isDuplicate: boolean } {
  const { db } = resolveDb(options?.deps);
  recoverStaleRaadkijkerSyncRuns(db, RAADKIJKER_STALE_RUN_MINUTES);

  const jobType = type === "incremental" ? "RAADKIJKER_INCREMENTAL_SYNC" : "RAADKIJKER_BULK_SYNC";
  // Shared idempotency key ensures bulk and incremental syncs cannot overlap
  const idempotencyKey = "raadkijker-sync-singleton";

  return globalBackgroundJobQueue.enqueue(
    jobType,
    idempotencyKey,
    async (job, signal) => {
      const progressCb = (percent: number, _stage: string, message: string) => {
        const cappedPercent = options?.onSyncCompleted ? Math.min(92, percent) : percent;
        globalBackgroundJobQueue.updateProgress(job.id, cappedPercent, message);
        globalBackgroundJobQueue.log(job.id, message, "info");
      };
      const mergedDeps: RaadkijkerSyncDeps = {
        ...(options?.deps || {}),
        onProgress: progressCb,
        signal,
      };
      const syncResult =
        type === "incremental"
          ? await runIncrementalSync(mergedDeps)
          : await runBulkSync(mergedDeps);

      if (options?.onSyncCompleted && !signal.aborted) {
        const reportPostProgress = (percent: number, message: string) => {
          globalBackgroundJobQueue.updateProgress(job.id, percent, message);
          globalBackgroundJobQueue.log(job.id, message, "info");
        };
        try {
          await options.onSyncCompleted(syncResult, reportPostProgress);
        } catch (postErr: any) {
          globalBackgroundJobQueue.log(
            job.id,
            `Herberekening na sync waarschuwing: ${postErr?.message || String(postErr)}`,
            "warn"
          );
        }
      }

      return syncResult;
    },
    {
      initiatedBy: options?.initiatedBy || "systeem",
      initialAction:
        type === "incremental"
          ? "Incrementele RaadKijker-synchronisatie gestart..."
          : "Wekelijkse RaadKijker bulk-synchronisatie gestart...",
    }
  );
}

/**
 * Targeted RaadKijker API v2 live fallback for amendments:
 * GET /api/v2/motions?type=amendment&q=<term>&limit=<max 50>
 * Respects the shared fair-use rate limiter (40/min, 4,000/day) and upserts all returned
 * amendments directly into the local SQLite `rk_motions` cache without overwriting cached `full_text`.
 */
export async function searchRaadkijkerAmendmentsApiV2(
  query: string,
  limit = 50,
  deps?: RaadkijkerSyncDeps
): Promise<{
  items: RaadkijkerMotionRow[];
  missingApiKey: boolean;
  error?: string;
}> {
  const cleanQuery = String(query || "").trim();
  if (cleanQuery.length < 3) {
    return { items: [], missingApiKey: false };
  }

  const apiKey = normalizeRaadkijkerApiKey(deps?.apiKey ?? process.env.RAADKIJKER_API_KEY);
  if (!apiKey) {
    return { items: [], missingApiKey: true };
  }

  const { db, persist } = resolveDb(deps);
  const nowFn = deps?.nowFn ?? (() => Date.now());
  const nowIso = new Date(nowFn()).toISOString();
  const cappedLimit = Math.max(1, Math.min(50, Math.round(limit || 50)));

  const params = new URLSearchParams();
  params.set("type", "amendment");
  params.set("q", cleanQuery.slice(0, 120));
  params.set("limit", String(cappedLimit));

  const url = `${RAADKIJKER_API_V2_BASE}/motions?${params.toString()}`;
  let res = await fetchRaadkijkerApiV2Json<any>(url, apiKey, deps);

  if (
    (!res.ok || !res.data) &&
    !isInvalidApiKeyResponse(res.status, res.rawText) &&
    isCloudflareChallengeResponse(res.status, res.rawText, res.headers)
  ) {
    const v1Params = new URLSearchParams();
    v1Params.set("type", "amendement");
    v1Params.set("q", cleanQuery.slice(0, 120));
    v1Params.set("limit", String(cappedLimit));
    const v1SearchUrl = `${RAADKIJKER_API_V1_BASE}/moties?${v1Params.toString()}`;
    const v1Res = await fetchRaadkijkerApiV2Json<any>(v1SearchUrl, apiKey, deps);
    if (v1Res.ok && v1Res.data) {
      res = v1Res;
    } else if (!deps?.fetchJson) {
      const nativeRes = await fetchRaadkijkerJsonViaNativeFetch<any>(url, apiKey, {
        signal: deps?.signal,
      });
      if (nativeRes.ok && nativeRes.data) {
        res = nativeRes;
      } else {
        const nativeV1Res = await fetchRaadkijkerJsonViaNativeFetch<any>(v1SearchUrl, apiKey, {
          signal: deps?.signal,
        });
        if (nativeV1Res.ok && nativeV1Res.data) {
          res = nativeV1Res;
        }
      }
    }
  }

  if (!res.ok || !res.data) {
    return {
      items: [],
      missingApiKey: false,
      error: formatRaadkijkerHttpError(
        "RaadKijker API v2 zoekopdracht mislukt",
        res.status,
        res.rawText,
        res.headers
      ),
    };
  }

  const rawItems: any[] = Array.isArray(res.data)
    ? res.data
    : Array.isArray(res.data?.data)
      ? res.data.data
      : Array.isArray(res.data?.items)
        ? res.data.items
        : Array.isArray(res.data?.motions)
          ? res.data.motions
          : [];

  if (rawItems.length === 0) {
    return { items: [], missingApiKey: false };
  }

  const batchParams: Array<any[]> = [];
  const muniUpserts: Array<{ code: string; name: string }> = [];
  const fetchedIds: string[] = [];

  for (const item of rawItems) {
    const id = String(item?.id ?? item?.motion_id ?? "").trim();
    const title = String(item?.title ?? item?.titel ?? "").trim();
    if (!id || !title) continue;

    const rawType = String(item?.type ?? "amendment").trim() || "amendment";
    if (!isAmendmentType(rawType)) continue;

    const municipalityCode =
      String(
        item?.municipality_code ??
          item?.municipality?.code ??
          item?.gemeente_cbs_code ??
          item?.gemeente_code ??
          "onbekend"
      ).trim() || "onbekend";
    const municipalityName = String(
      item?.municipality_name ?? item?.municipality?.name ?? item?.gemeente_naam ?? ""
    ).trim();

    if (municipalityCode !== "onbekend" && municipalityName) {
      muniUpserts.push({ code: municipalityCode, name: municipalityName });
    }

    const summaryText =
      String(item?.summary ?? item?.summary_text ?? item?.samenvatting ?? "").trim() || null;
    const result = String(item?.result ?? item?.uitslag ?? "").trim() || null;
    const meetingDate = normalizeIsoDate(
      String(item?.meeting_date ?? item?.vergadering_datum ?? item?.date ?? item?.datum ?? "")
    );
    const party =
      String(
        item?.proposer_party ?? item?.indiener_partij ?? item?.party ?? item?.fractie ?? ""
      ).trim() || null;
    const fullText = extractFullTextFromApiV2(item);
    const proposersJson = extractProposersJsonFromApiV2(item);
    const votesSummary = extractVotesSummaryFromApiV2(item);
    const votesSummaryJson = votesSummary ? JSON.stringify(votesSummary) : null;
    const documentUrl = extractDocumentUrlFromApi(item);
    const sourceUrl =
      extractSourceUrlFromApiV2(item, id) || buildRaadkijkerMotionUrl(id);
    const modAt =
      String(item?.modified_at ?? item?.updated_at ?? item?.gewijzigd_op ?? "").trim() || nowIso;

    fetchedIds.push(id);
    batchParams.push([
      id,
      municipalityCode,
      title,
      summaryText,
      "amendment",
      result,
      meetingDate,
      party,
      fullText,
      proposersJson,
      votesSummaryJson,
      sourceUrl,
      documentUrl,
      fullText ? nowIso : null,
      modAt,
    ]);
  }

  if (batchParams.length > 0) {
    runInTransaction(db, () => {
      if (muniUpserts.length > 0) {
        const muniStmt = db.prepare(
          `INSERT INTO rk_municipalities (code, name, slug)
           VALUES (?, ?, ?)
           ON CONFLICT(code) DO UPDATE SET
             name = COALESCE(NULLIF(excluded.name, ''), rk_municipalities.name)`
        );
        try {
          const seenMuni = new Set<string>();
          for (const m of muniUpserts) {
            if (seenMuni.has(m.code)) continue;
            seenMuni.add(m.code);
            muniStmt.run([m.code, m.name, normalizeMunicipalityKey(m.name)]);
          }
        } finally {
          muniStmt.free();
        }
      }

      const stmt = db.prepare(UPSERT_MOTION_CACHE_SAFE_SQL);
      try {
        for (const p of batchParams) {
          stmt.run(p);
        }
      } finally {
        stmt.free();
      }
    });
    persist();
  }

  const savedRows: RaadkijkerMotionRow[] = [];
  if (fetchedIds.length > 0) {
    const placeholders = fetchedIds.map(() => "?").join(", ");
    const rows = queryRows<RaadkijkerMotionRow>(
      db,
      `SELECT * FROM rk_motions WHERE id IN (${placeholders})`,
      fetchedIds
    );
    savedRows.push(...rows);
  }

  return { items: savedRows, missingApiKey: false };
}

