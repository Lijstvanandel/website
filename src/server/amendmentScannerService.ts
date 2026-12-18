import crypto from "node:crypto";
import {
  ensureRaadkijkerSchema,
  getRawSqliteDb,
  schedulePersist,
} from "./sqliteDatabase.js";
import { GoogleGenAI } from "@google/genai";
import {
  buildRaadkijkerMotionUrl,
  fetchMotionFullDetails,
  normalizeRaadkijkerSourceUrl,
  RAADKIJKER_BASE_URL,
  searchRaadkijkerAmendmentsApiV2,
  type RaadkijkerMotionRow,
  type RaadkijkerSyncDeps,
} from "./raadkijkerSyncService.js";
import { parsePdfBuffer, getCouncilDocumentContent } from "./documentTextExtractor.js";
import { hoofdstukken } from "../data/partijprogramma.js";
import { getEffectivePartySettings } from "./partySettingsService.js";

// ============================================================================
// TYPES & CONSTANTS
// ============================================================================

export const DEFAULT_GEMINI_AMENDMENT_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_GEMINI_RPM_LIMIT = 10;
export const MIN_PROPOSAL_TEXT_CHARS = 300;
export const MAX_PROPOSAL_PROMPT_CHARS = 28_000;
export const MAX_CANDIDATES_FOR_JUDGE = 12;
export const MAX_LIVE_API_FALLBACK_QUERIES = 4;
export const MIN_RELEVANCE_SCORE = 75;
export const QUOTE_TOKEN_OVERLAP_THRESHOLD = 0.85;

export interface ProposalDecisionPoint {
  index: number;
  letterlijke_tekst: string;
  amendabel_onderwerp: string;
}

export interface ProposalAnatomy {
  titel: string;
  gemeente: string | null;
  beleidsdomein: string;
  beslispunten: ProposalDecisionPoint[];
  beleidskaders_en_instrumenten: string[];
  draaiknoppen: string[];
  zoektermen: string[];
}

export interface ConfidentialityMatch {
  label: string;
  excerpt: string;
  location: "header" | "body" | "filename";
}

export interface ConfidentialityCheckResult {
  hasSignals: boolean;
  severity: "none" | "attachment_reference" | "high";
  isAttachmentReferenceOnly: boolean;
  summary: string;
  matches: ConfidentialityMatch[];
}

export type StandpuntAlignment = "sluit_aan" | "neutraal" | "strijdig";

export interface VerifiedAmendmentMatch {
  amendment_id: string;
  title: string;
  municipality_code: string;
  municipality_name: string;
  meeting_date: string | null;
  result: string | null;
  party: string | null;
  source_url: string;
  full_text: string | null;
  relevant: true;
  relevance_score: number;
  target_decision_point_index: number;
  target_decision_point_text: string;
  proposal_quote: string;
  amendment_quote: string;
  rationale: string;
  standpunt_alignment: StandpuntAlignment;
  standpunt_note: string;
  adaptation_hint: string;
}

export type RejectionCode =
  | "rejected_by_judge"
  | "rejected_low_score"
  | "rejected_invalid_id"
  | "rejected_missing_decision_point"
  | "rejected_hallucinated_quote";

export interface RejectedAmendmentItem {
  amendment_id: string;
  title: string;
  municipality_name: string;
  code: RejectionCode;
  reason: string;
  score?: number;
}

export interface RejectedAmendmentSummary {
  totalCandidatesEvaluated: number;
  totalBeforeJudge: number;
  rejectedByJudge: number;
  rejectedLowScore: number;
  rejectedInvalidId: number;
  rejectedMissingDecisionPoint: number;
  rejectedHallucinatedQuote: number;
  noCandidatesReason?: string;
  items: RejectedAmendmentItem[];
}

export interface AmendmentScanProgress {
  step: 1 | 2 | 3;
  stageLabel: string;
  percent: number;
  detail: string;
}

export interface AmendmentScanRecord {
  id: string;
  topicId: string | null;
  sourceType: "topic_document" | "uploaded_pdf";
  sourceFilename: string;
  sourceSha256: string;
  proposalAnatomy: ProposalAnatomy | null;
  queriesUsed: string[];
  candidatesScanned: number;
  matches: VerifiedAmendmentMatch[];
  rejectedSummary: RejectedAmendmentSummary | null;
  status: "queued" | "running" | "completed" | "failed";
  errorMessage: string | null;
  createdByUserId: string | null;
  createdAt: string;
  finishedAt: string | null;
  fromCache?: boolean;
  progress?: AmendmentScanProgress;
}

export interface JudgeRawEvaluation {
  amendment_id: string;
  relevant: boolean;
  relevance_score: number;
  target_decision_point_index: number | null;
  proposal_quote: string;
  amendment_quote: string;
  rationale: string;
  standpunt_alignment: StandpuntAlignment;
  standpunt_note: string;
  adaptation_hint: string;
  rejection_reason?: string | null;
}

export interface GeminiStructuredCallArgs {
  callName: "anatomy" | "judge";
  systemInstruction: string;
  userPrompt: string;
  responseSchema: Record<string, unknown>;
  model: string;
}

export interface AmendmentScannerDeps {
  db?: any;
  persist?: () => void;
  nowFn?: () => number;
  geminiApiKey?: string;
  geminiModel?: string;
  geminiRpmLimit?: number;
  raadkijkerApiKey?: string;
  raadkijkerDeps?: RaadkijkerSyncDeps;
  /** Dependency-injection seam for deterministic Vitest tests */
  geminiInvoker?: (args: GeminiStructuredCallArgs) => Promise<any>;
  /** Optional seam for overriding full detail fetching in tests */
  fetchDetailsFn?: typeof fetchMotionFullDetails;
  /** Optional seam for overriding live RaadKijker API v2 search in tests */
  searchAmendmentsApiFn?: typeof searchRaadkijkerAmendmentsApiV2;
  /** Optional progress callback */
  onProgress?: (progress: AmendmentScanProgress) => void;
}

// ============================================================================
// TYPED ERRORS (CLEAR DUTCH MESSAGES)
// ============================================================================

export class ConfidentialityConfirmationRequiredError extends Error {
  public readonly check: ConfidentialityCheckResult;
  public readonly sourceSha256: string;
  public readonly sourceFilename: string;

  constructor(check: ConfidentialityCheckResult, sourceFilename: string, sourceSha256: string) {
    super(check.summary);
    this.name = "ConfidentialityConfirmationRequiredError";
    this.check = check;
    this.sourceFilename = sourceFilename;
    this.sourceSha256 = sourceSha256;
  }
}

export class InsufficientProposalTextError extends Error {
  public readonly extractedChars: number;

  constructor(extractedChars: number) {
    super(
      `Dit document bevat te weinig leesbare tekst (${extractedChars} tekens; minimaal ${MIN_PROPOSAL_TEXT_CHARS} vereist). Mogelijk is de PDF een afbeelding/scan zonder tekstlaag (OCR).`
    );
    this.name = "InsufficientProposalTextError";
    this.extractedChars = extractedChars;
  }
}

export class GeminiApiKeyMissingError extends Error {
  constructor() {
    super(
      "Geen Gemini API-sleutel gevonden op de server. Stel een gratis Google Gemini API-sleutel in via GEMINI_FREE_API_KEY (of GEMINI_API_KEY) in .env om de Amendementen-Scanner te gebruiken."
    );
    this.name = "GeminiApiKeyMissingError";
  }
}

export class GeminiQuotaExceededError extends Error {
  public readonly retryAfterMs: number;

  constructor(message: string, retryAfterMs = 60_000) {
    super(message);
    this.name = "GeminiQuotaExceededError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class GeminiBillingRequiredError extends Error {
  public readonly keySource: string;

  constructor(message: string, keySource = "GEMINI_API_KEY") {
    super(message);
    this.name = "GeminiBillingRequiredError";
    this.keySource = keySource;
  }
}

// ============================================================================
// IN-MEMORY LIVE PROGRESS & RPM LIMITER
// ============================================================================

const liveScanProgress = new Map<string, AmendmentScanProgress>();

class SlidingWindowRpmLimiter {
  private timestamps: number[] = [];

  public consume(limitPerMin: number, nowMs = Date.now()): void {
    const safeLimit = Math.max(1, Math.min(120, Math.round(limitPerMin || DEFAULT_GEMINI_RPM_LIMIT)));
    const cutoff = nowMs - 60_000;
    this.timestamps = this.timestamps.filter((t) => t > cutoff);
    if (this.timestamps.length >= safeLimit) {
      const oldest = this.timestamps[0];
      const waitMs = Math.max(1_000, 60_000 - (nowMs - oldest));
      throw new GeminiQuotaExceededError(
        `De gratis Gemini-limiet (${safeLimit} aanvragen per minuut) is tijdelijk bereikt. Probeer het over ongeveer ${Math.ceil(waitMs / 1000)} seconden opnieuw.`,
        waitMs
      );
    }
    this.timestamps.push(nowMs);
  }
}

const sharedGeminiRpmLimiter = new SlidingWindowRpmLimiter();

// ============================================================================
// SQLITE HELPERS
// ============================================================================

function resolveDb(deps?: AmendmentScannerDeps): { db: any; persist: () => void } {
  const db = deps?.db ?? getRawSqliteDb();
  if (!db) {
    throw new Error("SQLite database is nog niet geïnitialiseerd.");
  }
  ensureRaadkijkerSchema(db);
  const persist = deps?.persist ?? (() => schedulePersist());
  return { db, persist };
}

function queryRows<T = Record<string, any>>(db: any, sql: string, params: any[] = []): T[] {
  const stmt = db.prepare(sql);
  try {
    if (params.length > 0) stmt.bind(params);
    const out: T[] = [];
    while (stmt.step()) {
      out.push(stmt.getAsObject() as T);
    }
    return out;
  } finally {
    stmt.free();
  }
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToScanRecord(row: any, fromCache = false): AmendmentScanRecord {
  return {
    id: String(row.id),
    topicId: row.topic_id ? String(row.topic_id) : null,
    sourceType: row.source_type === "topic_document" ? "topic_document" : "uploaded_pdf",
    sourceFilename: String(row.source_filename || ""),
    sourceSha256: String(row.source_sha256 || ""),
    proposalAnatomy: safeParseJson<ProposalAnatomy | null>(row.proposal_anatomy_json, null),
    queriesUsed: safeParseJson<string[]>(row.queries_used_json, []),
    candidatesScanned: Number(row.candidates_scanned || 0),
    matches: safeParseJson<VerifiedAmendmentMatch[]>(row.matches_json, []),
    rejectedSummary: safeParseJson<RejectedAmendmentSummary | null>(row.rejected_summary_json, null),
    status: (row.status || "completed") as AmendmentScanRecord["status"],
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdByUserId: row.created_by_user_id ? String(row.created_by_user_id) : null,
    createdAt: String(row.created_at || ""),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    ...(fromCache ? { fromCache: true } : {}),
    ...(liveScanProgress.has(String(row.id)) ? { progress: liveScanProgress.get(String(row.id)) } : {}),
  };
}

// ============================================================================
// CONFIDENTIALITY DETECTION (GEHEIMHOUDING-BESCHERMING)
// ============================================================================

const FILENAME_CONFIDENTIAL_RE =
  /(?:^|[\s._-])(geheim|geheimhouding|vertrouwelijk|niet[\s._-]?openbaar|besloten)(?:$|[\s._-])/i;

const DIRECT_CONFIDENTIAL_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "Classificatie 'geheim' / 'vertrouwelijk'", regex: /\b(?:strikt\s+vertrouwelijk|vertrouwelijk|niet\s+openbaar|besloten\s+vergadering)\b/i },
  { label: "Geheimhoudingsvermelding", regex: /\b(?:geheimhouding\s+opgelegd|opleggen\s+van\s+geheimhouding|status\s*:\s*geheim|classificatie\s*:\s*geheim|openbaarheid\s*:\s*(?:geheim|niet\s+openbaar))\b/i },
  { label: "Artikel 87/88/89 Gemeentewet", regex: /\b(?:art\.?|artikel)\s*(?:87|88|89|25)\s+(?:van\s+de\s+)?gemeentewet\b/i },
  { label: "Woo artikel 5.1", regex: /\b(?:woo\s+(?:art\.?|artikel)\s*5\.1|(?:art\.?|artikel)\s*5\.1\s+(?:van\s+de\s+)?woo)\b/i },
  { label: "Markering 'GEHEIM'", regex: /(?:^|\n)\s*geheim\s*(?:\n|$|[:\-–])/i },
];

const ATTACHMENT_REFERENCE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "Verwijzing naar geheime bijlage",
    regex: /\b(?:geheime\s+(?:bijlage|investeringsraming|kostenraming|raming|berekening|nota|overeenkomst|grondexploitatie)|bijlage(?:\s+\d+|\s+[a-z])?\s+(?:ligt\s+)?(?:onder\s+geheimhouding|ter\s+inzage\s+(?:bij|op)\s+de\s+griffie)|op\s+(?:de\s+)?bijlage(?:\s+\d+)?\s+rust\s+geheimhouding|geheimhouding\s+(?:op|voor)\s+(?:de\s+)?bijlage)\b/i,
  },
  {
    label: "Geheimhoudingsverwijzing in toelichting",
    regex: /\b(?:geheimhouding|art\.?\s*87\s+gemeentewet|artikel\s+87\s+gemeentewet|woo\s+art\.?\s*5\.1|art\.?\s*5\.1\s+woo)\b/i,
  },
];

function buildExcerpt(text: string, index: number, matchLen: number): string {
  const start = Math.max(0, index - 50);
  const end = Math.min(text.length, index + matchLen + 70);
  const slice = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${slice}${end < text.length ? "…" : ""}`;
}

function isSentenceOnlyAttachmentReference(sentence: string): boolean {
  const lower = sentence.toLowerCase();
  const mentionsAttachment =
    lower.includes("bijlage") ||
    lower.includes("investeringsraming") ||
    lower.includes("kostenraming") ||
    lower.includes("ter inzage") ||
    lower.includes("griffie") ||
    lower.includes("separaat");
  const marksSelfConfidential =
    /\bdit\s+(?:voorstel|document|stuk|rapport)\s+is\s+(?:geheim|vertrouwelijk|niet\s+openbaar)\b/i.test(
      lower
    ) ||
    /\bstatus\s*:\s*(?:geheim|vertrouwelijk)\b/i.test(lower) ||
    /\bclassificatie\s*:\s*(?:geheim|vertrouwelijk)\b/i.test(lower);
  return mentionsAttachment && !marksSelfConfidential;
}

/**
 * Scans extracted proposal text & filename for confidentiality indicators BEFORE any data leaves the server.
 * Carefully distinguishes an openbaar raadsvoorstel that merely references a geheime bijlage at the griffie
 * from a document that is itself marked geheim / vertrouwelijk / art. 87 Gemeentewet / Woo art. 5.1.
 */
export function detectConfidentialitySignals(
  text: string,
  filename = ""
): ConfidentialityCheckResult {
  const matches: ConfidentialityMatch[] = [];
  let hasHighSignal = false;
  let hasAttachmentSignal = false;

  const cleanFilename = String(filename || "").trim();
  if (cleanFilename && FILENAME_CONFIDENTIAL_RE.test(cleanFilename)) {
    hasHighSignal = true;
    matches.push({
      label: "Bestandsnaam bevat geheimhoudingsaanduiding",
      excerpt: cleanFilename,
      location: "filename",
    });
  }

  const headerSlice = String(text || "").slice(0, 2500);
  const fullText = String(text || "");

  // Check header / classification block first
  for (const pat of DIRECT_CONFIDENTIAL_PATTERNS) {
    const m = pat.regex.exec(headerSlice);
    if (m) {
      const excerpt = buildExcerpt(headerSlice, m.index, m[0].length);
      if (isSentenceOnlyAttachmentReference(excerpt)) {
        hasAttachmentSignal = true;
        matches.push({
          label: `${pat.label} (verwijst mogelijk naar bijlage)`,
          excerpt,
          location: "header",
        });
      } else {
        hasHighSignal = true;
        matches.push({
          label: pat.label,
          excerpt,
          location: "header",
        });
      }
    }
  }

  // Also check body beyond header for strong attachment or confidentiality mentions
  const bodySlice = fullText.slice(2500);
  if (bodySlice.length > 0) {
    for (const pat of ATTACHMENT_REFERENCE_PATTERNS) {
      const m = pat.regex.exec(bodySlice);
      if (m) {
        const excerpt = buildExcerpt(bodySlice, m.index, m[0].length);
        const alreadyCovered = matches.some((existing) => existing.excerpt === excerpt);
        if (!alreadyCovered) {
          if (isSentenceOnlyAttachmentReference(excerpt)) {
            hasAttachmentSignal = true;
          } else if (
            /\b(?:strikt\s+vertrouwelijk|niet\s+openbaar|geheimhouding\s+opgelegd)\b/i.test(excerpt)
          ) {
            hasHighSignal = true;
          } else {
            hasAttachmentSignal = true;
          }
          matches.push({
            label: pat.label,
            excerpt,
            location: "body",
          });
        }
      }
    }
  }

  if (!hasHighSignal && !hasAttachmentSignal) {
    return {
      hasSignals: false,
      severity: "none",
      isAttachmentReferenceOnly: false,
      summary: "Geen geheimhoudingsindicaties aangetroffen.",
      matches: [],
    };
  }

  if (hasHighSignal) {
    return {
      hasSignals: true,
      severity: "high",
      isAttachmentReferenceOnly: false,
      summary:
        "Let op: dit document bevat directe aanwijzingen van geheimhouding of vertrouwelijkheid (zoals 'geheim', 'vertrouwelijk', art. 87 Gemeentewet of Woo art. 5.1). Stuur GEEN geheime stukken naar de externe Gemini API. Bevestig alleen als dit specifieke bestand volledig openbaar is.",
      matches: matches.slice(0, 6),
    };
  }

  return {
    hasSignals: true,
    severity: "attachment_reference",
    isAttachmentReferenceOnly: true,
    summary:
      "Dit document verwijst naar geheimhouding (mogelijk een openbaar raadsvoorstel dat enkel vermeldt dat een bijlage onder geheimhouding bij de griffie ligt). Controleer voor de zekerheid dat dit specifieke geüploade/geselecteerde bestand zelf volledig openbaar is voordat het naar de Gemini API wordt verstuurd.",
    matches: matches.slice(0, 6),
  };
}

// ============================================================================
// PROPOSAL TEXT PREPARATION (PRESERVE BESLUIT, ARGUMENTEN, KANTTEKENINGEN, FINANCIËN)
// ============================================================================

export function prepareProposalTextForGemini(rawText: string): string {
  const cleaned = String(rawText || "")
    .replace(/\r\n/g, "\n")
    .split("\0")
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (cleaned.length <= MAX_PROPOSAL_PROMPT_CHARS) {
    return cleaned;
  }

  // Always keep opening (title, samenvatting, aanleiding, besluit often near top)
  const head = cleaned.slice(0, 12_000);
  const rest = cleaned.slice(12_000);

  const keyHeadings = [
    /(?:^|\n)\s*(?:voorgesteld\s+besluit|concept[-\s]?raadsbesluit|wij\s+besluiten|besluit|dictum)\b/i,
    /(?:^|\n)\s*(?:argumenten|want|beoogd\s+effect|onderbouwing)\b/i,
    /(?:^|\n)\s*(?:kanttekeningen|maar|risico(?:'s|s)?|alternatieven)\b/i,
    /(?:^|\n)\s*(?:financi[eë]n|financi[eë]le\s+(?:gevolgen|aspecten|paragraaf)|dekking|kosten)\b/i,
  ];

  const preservedSections: string[] = [head];
  let budget = MAX_PROPOSAL_PROMPT_CHARS - head.length;

  for (const re of keyHeadings) {
    if (budget <= 1200) break;
    const match = re.exec(rest);
    if (match) {
      const start = Math.max(0, match.index - 200);
      const chunkLen = Math.min(4_000, budget);
      const snippet = rest.slice(start, start + chunkLen).trim();
      if (snippet && !preservedSections.some((s) => s.includes(snippet.slice(0, 120)))) {
        preservedSections.push(`[...]\n${snippet}`);
        budget -= snippet.length + 10;
      }
    }
  }

  return preservedSections.join("\n\n").slice(0, MAX_PROPOSAL_PROMPT_CHARS);
}

// ============================================================================
// GEMINI INTERACTIONS API CLIENT (@google/genai)
// ============================================================================

const RETIRED_GEMINI_MODEL_RE =
  /^(?:gemini-2\.5-flash(?:-[a-z0-9._-]+)?|gemini-2\.0-[a-z0-9._-]+|gemini-1\.[05]-[a-z0-9._-]+|gemini-pro(?:-[a-z0-9._-]+)?)$/i;

/**
 * Normalizes a configured Gemini model name and automatically upgrades retired
 * models (such as `gemini-2.5-flash` which Google disabled for new API keys)
 * to `gemini-3.5-flash-lite` so existing VPS `.env` files keep working seamlessly.
 */
export function normalizeGeminiModelName(raw: unknown): string {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/^models\//i, "");
  if (!cleaned || RETIRED_GEMINI_MODEL_RE.test(cleaned)) {
    return DEFAULT_GEMINI_AMENDMENT_MODEL;
  }
  return cleaned;
}

export type GeminiKeySource =
  | "explicit"
  | "GEMINI_AMENDMENT_API_KEY"
  | "GEMINI_FREE_API_KEY"
  | "GEMINI_API_KEY"
  | "none";

export function normalizeGeminiApiKey(raw: unknown): string {
  let key = String(raw ?? "")
    .replace(/[\r\n]/g, "")
    .trim();
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1).trim();
  }
  return key;
}

/**
 * Resolves the Gemini API key for the Amendementen-Scanner, prioritizing dedicated
 * free-tier environment variables over the general GEMINI_API_KEY so a depleted
 * paid/prepayment project key never blocks free-tier amendment scanning.
 */
export function resolveAmendmentScannerGeminiApiKey(
  explicitKey?: string,
  env: Record<string, string | undefined> = process.env
): { apiKey: string; source: GeminiKeySource } {
  const fromExplicit = normalizeGeminiApiKey(explicitKey);
  if (fromExplicit) {
    return { apiKey: fromExplicit, source: "explicit" };
  }
  const fromAmendment = normalizeGeminiApiKey(env.GEMINI_AMENDMENT_API_KEY);
  if (fromAmendment) {
    return { apiKey: fromAmendment, source: "GEMINI_AMENDMENT_API_KEY" };
  }
  const fromFree = normalizeGeminiApiKey(env.GEMINI_FREE_API_KEY);
  if (fromFree) {
    return { apiKey: fromFree, source: "GEMINI_FREE_API_KEY" };
  }
  const fromDefault = normalizeGeminiApiKey(env.GEMINI_API_KEY);
  if (fromDefault) {
    return { apiKey: fromDefault, source: "GEMINI_API_KEY" };
  }
  return { apiKey: "", source: "none" };
}

export function isAmendmentScannerGeminiConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return resolveAmendmentScannerGeminiApiKey(undefined, env).apiKey.length > 0;
}

export function formatGeminiHttpError(
  status: number,
  rawBody: string,
  keySource: GeminiKeySource
): string {
  const sourceLabel =
    keySource === "explicit" || keySource === "none" ? "GEMINI_API_KEY" : keySource;
  const trimmedBody = String(rawBody || "").trim();

  if (status === 402 || /prepayment credits are depleted/i.test(trimmedBody)) {
    return (
      `De actieve Gemini API-sleutel (${sourceLabel}) hoort bij een Google AI Studio-project met prepaid/betaalde facturering waarvan het tegoed op is (HTTP 402). ` +
      `Gratis gebruik wordt door Google per API-sleutel/project bepaald, niet per model. ` +
      `Maak op https://aistudio.google.com/apikey een gratis sleutel aan op een project zónder billing/prepayment en stel deze op de server in als GEMINI_FREE_API_KEY (of vervang GEMINI_API_KEY), of selecteer een gratis sleutel in Settings > Secrets.`
    );
  }

  if (status === 401 || status === 403) {
    return `Gemini API weigerde toegang (HTTP ${status}). Controleer of ${sourceLabel} geldig is op de server.`;
  }

  if (status === 404 || /no longer available/i.test(trimmedBody)) {
    return `Het ingestelde Gemini-model is niet (meer) beschikbaar bij Google (HTTP 404). Gebruik ${DEFAULT_GEMINI_AMENDMENT_MODEL} via GEMINI_AMENDMENT_MODEL in .env.`;
  }

  return `Gemini API gaf een fout terug (HTTP ${status}): ${trimmedBody.slice(0, 300)}`;
}

function extractGeminiErrorStatus(err: any): number {
  const direct = Number(err?.status ?? err?.statusCode ?? err?.code);
  if (Number.isInteger(direct) && direct >= 400 && direct < 600) {
    return direct;
  }
  const msg = String(err?.message || "");
  const codeMatch = msg.match(/"code"\s*:\s*(\d{3})/) || msg.match(/\bHTTP\s+(\d{3})\b/i);
  if (codeMatch) {
    const parsed = Number(codeMatch[1]);
    if (Number.isInteger(parsed) && parsed >= 400 && parsed < 600) {
      return parsed;
    }
  }
  return 0;
}

function extractInteractionText(interaction: any): string {
  if (typeof interaction?.output_text === "string" && interaction.output_text.trim()) {
    return interaction.output_text.trim();
  }
  if (Array.isArray(interaction?.outputs)) {
    const joined = interaction.outputs
      .map((out: any) => (out?.type === "text" && typeof out?.text === "string" ? out.text : ""))
      .join("")
      .trim();
    if (joined) return joined;
  }
  return "";
}

async function runInteractionWithTimeout(
  ai: GoogleGenAI,
  model: string,
  args: GeminiStructuredCallArgs,
  timeoutMs = 45_000
): Promise<any> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ai.interactions.create({
        model,
        input: args.userPrompt,
        system_instruction: args.systemInstruction,
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: args.responseSchema,
        },
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Gemini Interactions API time-out na ${Math.round(timeoutMs / 1000)} seconden.`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function callGeminiStructuredJson(
  args: GeminiStructuredCallArgs,
  deps?: AmendmentScannerDeps
): Promise<any> {
  if (deps?.geminiInvoker) {
    return deps.geminiInvoker(args);
  }

  const { apiKey, source: keySource } = resolveAmendmentScannerGeminiApiKey(deps?.geminiApiKey);
  if (!apiKey) {
    throw new GeminiApiKeyMissingError();
  }

  const rpmLimit = Number(deps?.geminiRpmLimit ?? process.env.GEMINI_RPM_LIMIT ?? DEFAULT_GEMINI_RPM_LIMIT);
  sharedGeminiRpmLimiter.consume(Number.isFinite(rpmLimit) ? rpmLimit : DEFAULT_GEMINI_RPM_LIMIT, deps?.nowFn?.() ?? Date.now());

  const safeModel = normalizeGeminiModelName(args.model || DEFAULT_GEMINI_AMENDMENT_MODEL);
  if (!/^[a-zA-Z0-9._-]+$/.test(safeModel)) {
    throw new Error(`Ongeldige Gemini-modelnaam geconfigureerd: ${safeModel}`);
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  let interaction: any;
  try {
    interaction = await runInteractionWithTimeout(ai, safeModel, args);
  } catch (err: any) {
    const status = extractGeminiErrorStatus(err);
    const errText = String(err?.message || err || "");

    // Automatic one-time fallback to default free-tier model if a custom configured model returns 404 / retired
    if (
      (status === 404 || /no longer available|not found/i.test(errText)) &&
      safeModel !== DEFAULT_GEMINI_AMENDMENT_MODEL
    ) {
      console.warn(
        `[AMENDMENT SCANNER] Model '${safeModel}' niet beschikbaar (HTTP 404); automatische fallback naar '${DEFAULT_GEMINI_AMENDMENT_MODEL}'.`
      );
      try {
        interaction = await runInteractionWithTimeout(ai, DEFAULT_GEMINI_AMENDMENT_MODEL, args);
      } catch (fallbackErr: any) {
        const fbStatus = extractGeminiErrorStatus(fallbackErr);
        const fbText = String(fallbackErr?.message || fallbackErr || "");
        if (fbStatus === 429) {
          throw new GeminiQuotaExceededError(
            "Het gratis Gemini API-quotum is tijdelijk bereikt (HTTP 429). Wacht een minuut en probeer het daarna opnieuw.",
            60_000
          );
        }
        if (fbStatus === 402 || /prepayment credits are depleted/i.test(fbText)) {
          throw new GeminiBillingRequiredError(
            formatGeminiHttpError(402, fbText, keySource),
            keySource
          );
        }
        throw new Error(fbStatus ? formatGeminiHttpError(fbStatus, fbText, keySource) : fbText);
      }
    } else {
      if (status === 429 || /RESOURCE_EXHAUSTED|rate limit/i.test(errText)) {
        throw new GeminiQuotaExceededError(
          "Het gratis Gemini API-quotum is tijdelijk bereikt (HTTP 429). Wacht een minuut en probeer het daarna opnieuw.",
          60_000
        );
      }
      if (status === 402 || /prepayment credits are depleted/i.test(errText)) {
        throw new GeminiBillingRequiredError(
          formatGeminiHttpError(402, errText, keySource),
          keySource
        );
      }
      if (status >= 400 && status < 600) {
        throw new Error(formatGeminiHttpError(status, errText, keySource));
      }
      throw err instanceof Error ? err : new Error(errText);
    }
  }

  const rawText = extractInteractionText(interaction);
  if (!rawText) {
    throw new Error("Gemini API gaf geen gestructureerde JSON-output terug.");
  }

  try {
    return JSON.parse(rawText);
  } catch {
    const cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
    return JSON.parse(cleaned);
  }
}

// ============================================================================
// STEP 1: PROPOSAL ANATOMY (GEMINI CALL 1)
// ============================================================================

const BANNED_GENERIC_SEARCH_TERMS = new Set([
  "beleid",
  "gemeente",
  "gemeentelijk",
  "gemeentelijke",
  "gemeenteraad",
  "raad",
  "college",
  "voorstel",
  "raadsvoorstel",
  "besluit",
  "raadsbesluit",
  "kwaliteit",
  "inwoners",
  "inwoner",
  "plan",
  "project",
  "programma",
  "nota",
  "visie",
  "rapport",
  "uitvoering",
  "algemeen",
  "algemene",
  "nederland",
  "jaar",
  "jaren",
  "nieuw",
  "nieuwe",
  "overig",
  "overige",
  "divers",
  "diverse",
  "bijlage",
  "vaststellen",
  "vaststelling",
  "wijziging",
  "wijzigen",
  "motie",
  "amendement",
]);

const ANATOMY_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    titel: { type: "string" },
    gemeente: { type: "string" },
    beleidsdomein: { type: "string" },
    beslispunten: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          letterlijke_tekst: { type: "string" },
          amendabel_onderwerp: { type: "string" },
        },
        required: ["index", "letterlijke_tekst", "amendabel_onderwerp"],
      },
    },
    beleidskaders_en_instrumenten: {
      type: "array",
      items: { type: "string" },
    },
    draaiknoppen: {
      type: "array",
      items: { type: "string" },
    },
    zoektermen: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: [
    "titel",
    "beleidsdomein",
    "beslispunten",
    "beleidskaders_en_instrumenten",
    "draaiknoppen",
    "zoektermen",
  ],
};

function sanitizeSearchTerms(terms: unknown[], fallbackInstruments: string[]): string[] {
  const combined = [...(Array.isArray(terms) ? terms : []), ...fallbackInstruments];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of combined) {
    const clean = String(raw || "")
      .replace(/["'`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (clean.length < 4) continue;
    const lower = clean.toLowerCase();
    if (BANNED_GENERIC_SEARCH_TERMS.has(lower)) continue;
    const words = lower.split(/\s+/).filter(Boolean);
    // Reject terms composed solely of banned generic words
    if (words.length > 0 && words.every((w) => BANNED_GENERIC_SEARCH_TERMS.has(w) || w.length < 3)) {
      continue;
    }
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
    if (out.length >= 8) break;
  }

  return out;
}

function normalizeProposalAnatomy(raw: any, fallbackTitle: string): ProposalAnatomy {
  const titel = String(raw?.titel || fallbackTitle || "Raadsvoorstel").trim();
  const gemeente = raw?.gemeente ? String(raw.gemeente).trim() || null : null;
  const beleidsdomein = String(raw?.beleidsdomein || "overig").trim() || "overig";

  const rawPoints = Array.isArray(raw?.beslispunten) ? raw.beslispunten : [];
  const beslispunten: ProposalDecisionPoint[] = rawPoints
    .map((bp: any, idx: number) => ({
      index: Number.isInteger(Number(bp?.index)) && Number(bp.index) > 0 ? Number(bp.index) : idx + 1,
      letterlijke_tekst: String(bp?.letterlijke_tekst || "").trim(),
      amendabel_onderwerp: String(bp?.amendabel_onderwerp || "").trim(),
    }))
    .filter((bp: ProposalDecisionPoint) => bp.letterlijke_tekst.length > 0)
    .slice(0, 15);

  const beleidskaders = (Array.isArray(raw?.beleidskaders_en_instrumenten)
    ? raw.beleidskaders_en_instrumenten
    : []
  )
    .map((s: any) => String(s || "").trim())
    .filter((s: string) => s.length >= 2)
    .slice(0, 12);

  const draaiknoppen = (Array.isArray(raw?.draaiknoppen) ? raw.draaiknoppen : [])
    .map((s: any) => String(s || "").trim())
    .filter((s: string) => s.length >= 4)
    .slice(0, 6);

  const zoektermen = sanitizeSearchTerms(
    Array.isArray(raw?.zoektermen) ? raw.zoektermen : [],
    beleidskaders
  );

  return {
    titel,
    gemeente,
    beleidsdomein,
    beslispunten,
    beleidskaders_en_instrumenten: beleidskaders,
    draaiknoppen,
    zoektermen,
  };
}

async function extractProposalAnatomy(
  proposalText: string,
  filename: string,
  model: string,
  deps?: AmendmentScannerDeps
): Promise<ProposalAnatomy> {
  const preparedText = prepareProposalTextForGemini(proposalText);

  const systemInstruction = [
    "Je bent een uiterst nauwkeurige Nederlandse raadsgriffier en juridisch-bestuurlijk analist.",
    "Ontleed het aangeleverde openbare gemeentelijke raadsvoorstel strikt op basis van de gegeven tekst.",
    "Verzin NOOIT beslispunten, cijfers, regelingen of citaten die niet letterlijk in de tekst staan.",
    "Herken flexibel Nederlandse koppen voor het dictum/besluit zoals 'Besluit', 'Wij besluiten', 'Voorgesteld besluit', 'Concept-raadsbesluit' of 'Dictum'.",
    "Voor 'zoektermen': lever 4 tot 8 uiterst specifieke Nederlandse zoektermen of bigrams (minimaal 4 tekens) waarmee in een landelijke amendementendatabase inhoudelijk vergelijkbare amendementen gevonden kunnen worden.",
    "VERBODEN generieke zoektermen: beleid, gemeente, raad, voorstel, besluit, kwaliteit, inwoners, plan, project, uitvoering, nota, visie.",
  ].join(" ");

  const userPrompt = [
    `Bestandsnaam: ${filename}`,
    "",
    "=== TEKST VAN HET RAADSVOORSTEL ===",
    preparedText,
  ].join("\n");

  const raw = await callGeminiStructuredJson(
    {
      callName: "anatomy",
      systemInstruction,
      userPrompt,
      responseSchema: ANATOMY_RESPONSE_SCHEMA,
      model,
    },
    deps
  );

  return normalizeProposalAnatomy(raw, filename.replace(/\.pdf$/i, ""));
}

// ============================================================================
// STEP 2: DETERMINISTIC RAADKIJKER RETRIEVAL (NO AI)
// ============================================================================

const DUTCH_STOPWORDS = new Set([
  "de", "het", "een", "en", "van", "voor", "op", "in", "aan", "bij", "met", "over",
  "uit", "door", "naar", "tot", "onder", "tegen", "tussen", "om", "te", "als", "dat",
  "die", "dit", "deze", "er", "is", "zijn", "was", "wordt", "worden", "kan", "kunnen",
  "moet", "moeten", "zal", "heeft", "hebben", "ook", "nog", "wel", "niet", "geen",
  "meer", "dan", "maar", "want", "dus", "alle", "veel", "nieuw", "nieuwe", "via",
  "per", "ter", "ten", "der", "inzake", "binnen", "zonder", "tijdens", "na", "ons",
  "onze", "wij", "raad", "gemeente", "gemeenteraad", "college", "voorstel", "besluit",
  "amendement", "amendementen", "motie", "beleid", "plan", "project", "kwaliteit",
  "inwoners", "vaststellen", "vaststelling", "wijzigen", "wijziging", "artikel", "lid",
]);

/** Lightweight Dutch stemmer for deterministic pre-filtering */
export function dutchLightStem(word: string): string {
  const w = String(word || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
  if (w.length <= 4) return w;
  if (w.endsWith("heden") && w.length > 7) return w.slice(0, -5);
  if (w.endsWith("ingen") && w.length > 7) return w.slice(0, -5);
  if (w.endsWith("ing") && w.length > 6) return w.slice(0, -3);
  if (w.endsWith("en") && w.length > 5) return w.slice(0, -2);
  if (w.endsWith("es") && w.length > 5) return w.slice(0, -2);
  if (w.endsWith("s") && w.length > 5 && !w.endsWith("ss")) return w.slice(0, -1);
  if (w.endsWith("e") && w.length > 5) return w.slice(0, -1);
  return w;
}

function normalizePlainText(text: string): string {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeStems(text: string): string[] {
  const norm = normalizePlainText(text).replace(/-/g, " ");
  if (!norm) return [];
  return norm
    .split(" ")
    .filter((tok) => tok.length >= 3 && !DUTCH_STOPWORDS.has(tok) && !BANNED_GENERIC_SEARCH_TERMS.has(tok))
    .map(dutchLightStem)
    .filter((s) => s.length >= 3);
}

interface CandidateQuerySpec {
  raw: string;
  normalizedPhrase: string;
  stems: string[];
  isHighSpecificity: boolean;
}

const HIGH_SPEC_ACRONYM_RE = /^[A-Z]{3,8}(?:-[A-Z0-9]{1,4})?$/;

function buildCandidateQuerySpecs(anatomy: ProposalAnatomy): CandidateQuerySpec[] {
  const specs: CandidateQuerySpec[] = [];
  const seen = new Set<string>();

  const addSpec = (raw: string, forceHighSpec = false) => {
    const clean = String(raw || "").trim();
    if (clean.length < 3) return;
    const normalizedPhrase = normalizePlainText(clean);
    if (!normalizedPhrase || seen.has(normalizedPhrase)) return;
    const stems = [...new Set(tokenizeStems(clean))];
    if (stems.length === 0) return;
    seen.add(normalizedPhrase);

    const isAcronym = HIGH_SPEC_ACRONYM_RE.test(clean);
    const isMultiWord = normalizedPhrase.includes(" ") && stems.length >= 2;
    const isLongSpecific = stems.length === 1 && normalizedPhrase.length >= 9 && !BANNED_GENERIC_SEARCH_TERMS.has(normalizedPhrase);
    specs.push({
      raw: clean,
      normalizedPhrase,
      stems,
      isHighSpecificity: forceHighSpec || isAcronym || isMultiWord || isLongSpecific,
    });
  };

  for (const term of anatomy.zoektermen) {
    addSpec(term, false);
  }
  for (const instr of anatomy.beleidskaders_en_instrumenten) {
    addSpec(instr, true);
  }
  // Also extract domain stems from draaiknoppen (lower priority)
  for (const knob of anatomy.draaiknoppen) {
    const knobStems = [...new Set(tokenizeStems(knob))];
    for (const st of knobStems) {
      if (st.length >= 6 && !seen.has(st)) {
        seen.add(st);
        specs.push({
          raw: st,
          normalizedPhrase: st,
          stems: [st],
          isHighSpecificity: false,
        });
      }
    }
  }

  return specs;
}

interface RankedAmendmentCandidate {
  row: RaadkijkerMotionRow & { municipality_name?: string | null };
  bm25Score: number;
  independentHits: number;
  highSpecificityHits: number;
  matchedTerms: string[];
}

function rankAmendmentCandidates(
  rows: Array<RaadkijkerMotionRow & { municipality_name?: string | null }>,
  specs: CandidateQuerySpec[]
): RankedAmendmentCandidate[] {
  if (rows.length === 0 || specs.length === 0) return [];

  // Precompute document token sets & document frequency for IDF weighting
  const docCount = rows.length;
  const docEntries = rows.map((row) => {
    const combinedText = `${row.title || ""} ${row.summary_text || ""} ${(row.full_text || "").slice(0, 6000)}`;
    const normText = normalizePlainText(combinedText);
    const titleNorm = normalizePlainText(row.title || "");
    const tokens = tokenizeStems(combinedText);
    const titleTokens = new Set(tokenizeStems(row.title || ""));
    const tf = new Map<string, number>();
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) || 0) + 1);
    }
    return { row, normText, titleNorm, tf, titleTokens, length: Math.max(1, tokens.length) };
  });

  const avgDocLen =
    docEntries.reduce((acc, d) => acc + d.length, 0) / Math.max(1, docEntries.length);

  const df = new Map<string, number>();
  for (const d of docEntries) {
    for (const stem of d.tf.keys()) {
      df.set(stem, (df.get(stem) || 0) + 1);
    }
  }

  const k1 = 1.2;
  const b = 0.75;
  const ranked: RankedAmendmentCandidate[] = [];

  for (const doc of docEntries) {
    let bm25Score = 0;
    const matchedTerms: string[] = [];
    const matchedStems = new Set<string>();
    let highSpecHits = 0;

    for (const spec of specs) {
      let specMatched = false;
      const exactPhraseHit =
        spec.normalizedPhrase.length >= 4 &&
        (doc.normText.includes(spec.normalizedPhrase) ||
          doc.titleNorm.includes(spec.normalizedPhrase));

      if (exactPhraseHit) {
        specMatched = true;
        const inTitle = doc.titleNorm.includes(spec.normalizedPhrase);
        bm25Score += (spec.isHighSpecificity ? 5.5 : 3.2) * (inTitle ? 1.5 : 1.0);
        for (const s of spec.stems) matchedStems.add(s);
        if (spec.isHighSpecificity) highSpecHits += 1;
      } else {
        // Stem match: for multi-word specs require ALL stems to appear
        const matchedSpecStems = spec.stems.filter((s) => doc.tf.has(s));
        const allPresent = matchedSpecStems.length === spec.stems.length;
        if (allPresent && matchedSpecStems.length > 0) {
          specMatched = true;
          for (const stem of matchedSpecStems) {
            matchedStems.add(stem);
            const docFreq = df.get(stem) || 1;
            const idf = Math.log(1 + (docCount - docFreq + 0.5) / (docFreq + 0.5));
            const freq = doc.tf.get(stem) || 0;
            const normTf = (freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (doc.length / avgDocLen)));
            const titleBoost = doc.titleTokens.has(stem) ? 1.4 : 1.0;
            bm25Score += idf * normTf * titleBoost;
          }
          if (spec.isHighSpecificity) highSpecHits += 1;
        }
      }

      if (specMatched) {
        matchedTerms.push(spec.raw);
      }
    }

    const independentHits = matchedStems.size;
    // Requirement: >= 2 independent domain/instrument hits OR >= 1 high-specificity term hit
    const passesThreshold = independentHits >= 2 || highSpecHits >= 1;

    if (passesThreshold && bm25Score > 0) {
      ranked.push({
        row: doc.row,
        bm25Score,
        independentHits,
        highSpecificityHits: highSpecHits,
        matchedTerms: [...new Set(matchedTerms)],
      });
    }
  }

  ranked.sort((a, b) => {
    if (b.highSpecificityHits !== a.highSpecificityHits) {
      return b.highSpecificityHits - a.highSpecificityHits;
    }
    if (b.independentHits !== a.independentHits) {
      return b.independentHits - a.independentHits;
    }
    return b.bm25Score - a.bm25Score;
  });

  return ranked;
}

function loadLocalAmendments(db: any): Array<RaadkijkerMotionRow & { municipality_name?: string | null }> {
  return queryRows<RaadkijkerMotionRow & { municipality_name?: string | null }>(
    db,
    `SELECT m.*, mu.name AS municipality_name
     FROM rk_motions m
     LEFT JOIN rk_municipalities mu ON mu.code = m.municipality_code
     WHERE LOWER(COALESCE(m.type, '')) IN ('amendment', 'amendement')
        OR LOWER(COALESCE(m.type, '')) LIKE '%amend%'
     ORDER BY m.meeting_date DESC
     LIMIT 12000`
  );
}

// ============================================================================
// STEP 3: STRICT VERIFICATION JUDGE (GEMINI CALL 2) + ANTI-HALLUCINATION CHECK
// ============================================================================

const JUDGE_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    evaluations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          amendment_id: { type: "string" },
          relevant: { type: "boolean" },
          relevance_score: { type: "integer" },
          target_decision_point_index: { type: "integer" },
          proposal_quote: { type: "string" },
          amendment_quote: { type: "string" },
          rationale: { type: "string" },
          standpunt_alignment: {
            type: "string",
            enum: ["sluit_aan", "neutraal", "strijdig"],
          },
          standpunt_note: { type: "string" },
          adaptation_hint: { type: "string" },
          rejection_reason: { type: "string" },
        },
        required: [
          "amendment_id",
          "relevant",
          "relevance_score",
          "proposal_quote",
          "amendment_quote",
          "rationale",
          "standpunt_alignment",
          "standpunt_note",
          "adaptation_hint",
        ],
      },
    },
  },
  required: ["evaluations"],
};

function selectRelevantProgramSummary(anatomy: ProposalAnatomy, maxItems = 12): string {
  const queryStems = new Set([
    ...tokenizeStems(anatomy.titel),
    ...tokenizeStems(anatomy.beleidsdomein),
    ...anatomy.zoektermen.flatMap((t) => tokenizeStems(t)),
    ...anatomy.beleidskaders_en_instrumenten.flatMap((t) => tokenizeStems(t)),
    ...anatomy.draaiknoppen.flatMap((t) => tokenizeStems(t)),
  ]);

  const scored: Array<{ score: number; label: string }> = [];
  for (const chapter of hoofdstukken) {
    for (const sp of chapter.standpunten) {
      const text = `${chapter.titel} ${sp.titel} ${sp.standpunt}`;
      const stems = tokenizeStems(text);
      let hits = 0;
      for (const st of stems) {
        if (queryStems.has(st)) hits += 1;
      }
      scored.push({
        score: hits,
        label: `[H${chapter.nr}.${sp.nr} ${sp.titel}]: ${sp.standpunt}`,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const topMatched = scored.filter((s) => s.score > 0).slice(0, maxItems);
  const coreDefaults =
    topMatched.length < 5
      ? scored
          .filter((s) => !topMatched.includes(s))
          .slice(0, Math.max(0, 6 - topMatched.length))
      : [];

  return [...topMatched, ...coreDefaults].map((s) => `- ${s.label}`).join("\n");
}

function normalizeForQuoteCheck(text: string): string {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[""''„‟«»`'"]/g, " ")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Hard programmatic quote verification:
 * Verifies that `quote` genuinely occurs in `sourceText` after whitespace/punctuation/case normalization,
 * either as an exact normalized substring OR as a contiguous window with >= 85% token-sequence match.
 * Rejects empty/too-short quotes (< 3 tokens or < 14 chars).
 */
export function verifyQuoteInSourceText(quote: string, sourceText: string): boolean {
  const normQuote = normalizeForQuoteCheck(quote);
  const normSource = normalizeForQuoteCheck(sourceText);

  if (!normQuote || !normSource || normQuote.length < 14) {
    return false;
  }

  const quoteTokens = normQuote.split(" ").filter(Boolean);
  if (quoteTokens.length < 3) {
    return false;
  }

  // 1. Exact normalized substring check
  if (normSource.includes(normQuote)) {
    return true;
  }

  // 2. Contiguous token-window match allowing minor OCR/punctuation splits (>= 85% ordered overlap)
  const sourceTokens = normSource.split(" ").filter(Boolean);
  if (sourceTokens.length < quoteTokens.length) {
    return false;
  }

  const qLen = quoteTokens.length;
  const windowSize = Math.min(sourceTokens.length, qLen + Math.max(2, Math.ceil(qLen * 0.25)));
  const minMatched = Math.ceil(qLen * QUOTE_TOKEN_OVERLAP_THRESHOLD);

  // Build quick inverted positions of anchor tokens from quote to avoid O(N*M) scans on long proposals
  const anchorToken = quoteTokens.reduce(
    (longest, cur) => (cur.length > longest.length ? cur : longest),
    quoteTokens[0]
  );

  const candidateStarts = new Set<number>();
  for (let i = 0; i < sourceTokens.length; i++) {
    if (sourceTokens[i] === anchorToken) {
      const start = Math.max(0, i - qLen);
      candidateStarts.add(start);
    }
  }

  for (const startIdx of candidateStarts) {
    const endIdx = Math.min(sourceTokens.length, startIdx + windowSize + qLen);
    const slice = sourceTokens.slice(startIdx, endIdx);

    // Longest ordered subsequence match within the local window
    let qi = 0;
    let matched = 0;
    for (let si = 0; si < slice.length && qi < qLen; si++) {
      if (slice[si] === quoteTokens[qi]) {
        matched += 1;
        qi += 1;
      } else {
        // Allow skipping 1 token in quote (e.g. minor OCR typo) if the next token matches
        if (qi + 1 < qLen && slice[si] === quoteTokens[qi + 1]) {
          matched += 1;
          qi += 2;
        }
      }
    }

    if (matched >= minMatched) {
      return true;
    }
  }

  return false;
}

export interface VerificationCandidate {
  id: string;
  title: string;
  municipality_code: string;
  municipality_name: string;
  meeting_date: string | null;
  result: string | null;
  party: string | null;
  source_url: string;
  full_text: string | null;
  summary_text: string | null;
}

/**
 * Pure programmatic anti-hallucination verifier for Gemini Judge evaluations.
 * Exported for direct and end-to-end unit testing.
 */
export function verifyJudgeEvaluations(params: {
  evaluations: JudgeRawEvaluation[];
  candidates: VerificationCandidate[];
  anatomy: ProposalAnatomy;
  proposalFullText: string;
}): {
  matches: VerifiedAmendmentMatch[];
  rejectedSummary: RejectedAmendmentSummary;
} {
  const candidateById = new Map<string, VerificationCandidate>();
  for (const c of params.candidates) {
    candidateById.set(String(c.id), c);
  }

  const decisionPointByIndex = new Map<number, ProposalDecisionPoint>();
  for (const dp of params.anatomy.beslispunten) {
    decisionPointByIndex.set(dp.index, dp);
  }

  const rejectedSummary: RejectedAmendmentSummary = {
    totalCandidatesEvaluated: params.evaluations.length,
    totalBeforeJudge: params.candidates.length,
    rejectedByJudge: 0,
    rejectedLowScore: 0,
    rejectedInvalidId: 0,
    rejectedMissingDecisionPoint: 0,
    rejectedHallucinatedQuote: 0,
    items: [],
  };

  const verifiedMatches: VerifiedAmendmentMatch[] = [];
  const seenAcceptedIds = new Set<string>();

  for (const ev of params.evaluations) {
    const id = String(ev?.amendment_id || "").trim();
    const candidate = candidateById.get(id);

    // Check 1: Exact ID must exist in the real RaadKijker candidate list
    if (!candidate) {
      rejectedSummary.rejectedInvalidId += 1;
      rejectedSummary.items.push({
        amendment_id: id || "(leeg)",
        title: "Onbekend / niet-aangeleverd ID",
        municipality_name: "Onbekend",
        code: "rejected_invalid_id",
        reason: "Verworpen door anti-hallucinatiecheck: amendment_id komt niet voor in de RaadKijker-kandidatenlijst.",
        score: Number(ev?.relevance_score || 0),
      });
      continue;
    }

    if (seenAcceptedIds.has(id)) continue;

    const score = Number(ev?.relevance_score ?? 0);

    // Check 2: Judge marked relevant === false
    if (ev?.relevant !== true) {
      rejectedSummary.rejectedByJudge += 1;
      rejectedSummary.items.push({
        amendment_id: id,
        title: candidate.title,
        municipality_name: candidate.municipality_name,
        code: "rejected_by_judge",
        reason:
          String(ev?.rejection_reason || "").trim() ||
          "Afgewezen wegens onvoldoende inhoudelijk raakvlak met de beslispunten.",
        score,
      });
      continue;
    }

    // Check 3: Hard threshold relevance_score >= 75
    if (!Number.isFinite(score) || score < MIN_RELEVANCE_SCORE) {
      rejectedSummary.rejectedLowScore += 1;
      rejectedSummary.items.push({
        amendment_id: id,
        title: candidate.title,
        municipality_name: candidate.municipality_name,
        code: "rejected_low_score",
        reason: `Relevantiescore (${Math.round(score)}) ligt onder de vereiste drempel van ${MIN_RELEVANCE_SCORE}.`,
        score: Math.round(score),
      });
      continue;
    }

    // Check 4: Must point to an actual extracted decision point index
    const dpIdx =
      ev?.target_decision_point_index === null || ev?.target_decision_point_index === undefined
        ? null
        : Number(ev.target_decision_point_index);
    const targetDp = dpIdx !== null ? decisionPointByIndex.get(dpIdx) : undefined;
    if (!targetDp) {
      rejectedSummary.rejectedMissingDecisionPoint += 1;
      rejectedSummary.items.push({
        amendment_id: id,
        title: candidate.title,
        municipality_name: candidate.municipality_name,
        code: "rejected_missing_decision_point",
        reason: "Verworpen: geen geldig beslispunt-nummer gekoppeld aan dit raadsvoorstel.",
        score: Math.round(score),
      });
      continue;
    }

    // Check 5: Hard programmatic quote verification on BOTH proposal_quote and amendment_quote
    const proposalQuote = String(ev?.proposal_quote || "").trim();
    const amendmentQuote = String(ev?.amendment_quote || "").trim();
    const amendmentSourceText = [candidate.full_text, candidate.summary_text, candidate.title]
      .filter(Boolean)
      .join("\n");

    const proposalQuoteValid = verifyQuoteInSourceText(proposalQuote, params.proposalFullText);
    const amendmentQuoteValid = verifyQuoteInSourceText(amendmentQuote, amendmentSourceText);

    if (!proposalQuoteValid || !amendmentQuoteValid) {
      rejectedSummary.rejectedHallucinatedQuote += 1;
      rejectedSummary.items.push({
        amendment_id: id,
        title: candidate.title,
        municipality_name: candidate.municipality_name,
        code: "rejected_hallucinated_quote",
        reason: !proposalQuoteValid && !amendmentQuoteValid
          ? "Verworpen door citaat-verificatie: zowel het voorstel-citaat als het amendement-citaat kon niet letterlijk in de bronteksten worden geverifieerd."
          : !proposalQuoteValid
            ? "Verworpen door citaat-verificatie: het opgegeven citaat uit het raadsvoorstel komt niet aantoonbaar in de brontekst voor."
            : "Verworpen door citaat-verificatie: het opgegeven citaat uit het amendement komt niet aantoonbaar in de echte amendementtekst voor.",
        score: Math.round(score),
      });
      continue;
    }

    const rawAlign = String(ev?.standpunt_alignment || "neutraal").trim();
    const alignment: StandpuntAlignment =
      rawAlign === "sluit_aan" || rawAlign === "strijdig" ? rawAlign : "neutraal";

    seenAcceptedIds.add(id);
    verifiedMatches.push({
      amendment_id: id,
      title: candidate.title,
      municipality_code: candidate.municipality_code,
      municipality_name: candidate.municipality_name,
      meeting_date: candidate.meeting_date,
      result: candidate.result,
      party: candidate.party,
      source_url:
        normalizeRaadkijkerSourceUrl(candidate.source_url, id) || buildRaadkijkerMotionUrl(id),
      full_text: candidate.full_text,
      relevant: true,
      relevance_score: Math.min(100, Math.max(MIN_RELEVANCE_SCORE, Math.round(score))),
      target_decision_point_index: targetDp.index,
      target_decision_point_text: targetDp.letterlijke_tekst,
      proposal_quote: proposalQuote,
      amendment_quote: amendmentQuote,
      rationale: String(ev?.rationale || "").trim(),
      standpunt_alignment: alignment,
      standpunt_note: String(ev?.standpunt_note || "").trim(),
      adaptation_hint: String(ev?.adaptation_hint || "").trim(),
    });
  }

  // Sort by relevance_score with slight preference for 'sluit_aan' and 'adopted' / 'aangenomen'
  const isAdoptedResultValue = (raw: string | null | undefined): boolean => {
    const s = String(raw || "").trim().toLowerCase();
    return s === "adopted" || s.includes("aangenomen");
  };
  verifiedMatches.sort((a, b) => {
    const scoreA =
      a.relevance_score +
      (a.standpunt_alignment === "sluit_aan" ? 3 : 0) +
      (isAdoptedResultValue(a.result) ? 2 : 0);
    const scoreB =
      b.relevance_score +
      (b.standpunt_alignment === "sluit_aan" ? 3 : 0) +
      (isAdoptedResultValue(b.result) ? 2 : 0);
    if (scoreB !== scoreA) return scoreB - scoreA;
    return b.relevance_score - a.relevance_score;
  });

  return { matches: verifiedMatches, rejectedSummary };
}

async function runGeminiVerificationJudge(params: {
  anatomy: ProposalAnatomy;
  proposalText: string;
  candidates: VerificationCandidate[];
  model: string;
  deps?: AmendmentScannerDeps;
}): Promise<JudgeRawEvaluation[]> {
  const partySettings = (() => {
    try {
      return getEffectivePartySettings();
    } catch {
      return { partyName: "Lijst van Andel" };
    }
  })();
  const partyLabel = partySettings.partyName || "Lijst van Andel";
  const programContext = selectRelevantProgramSummary(params.anatomy, 12);

  const systemInstruction = [
    "Je bent een extreem kritische, feitelijke Nederlandse raadsjurist en anti-hallucinatie beoordelaar.",
    "Je ontvangt een raadsvoorstel (met beslispunten) en een lijst van ECHTE kandidaat-amendementen uit RaadKijker.",
    "REGELS:",
    "1. Beoordeel UITSLUITEND de aangeleverde amendementen en neem elke amendment_id EXACT over.",
    "2. Wees STRENG: wijs elk amendement af (relevant: false, relevance_score < 50) wanneer het slechts een oppervlakkig trefwoord deelt zonder concreet juridisch of beleidsinhoudelijk raakvlak met een specifiek beslispunt van dit raadsvoorstel (bijv. zwembadtarieven bij een nieuwbouwontwerp, of een algemene begrotingspost zonder directe link).",
    "3. Liever 0 relevante resultaten dan ruis! Geef alleen relevant: true en relevance_score >= 75 wanneer het amendement daadwerkelijk inhoudelijk past op een concreet beslispunt.",
    "4. CITATEN MOETEN 100% LETTERLIJK ZIJN: kopieer 'proposal_quote' (5–25 woorden) LETTERLIJK uit de gegeven voorsteltekst en 'amendment_quote' (5–25 woorden) LETTERLIJK uit de gegeven tekst (of titel) van het amendement. Parafraseer citaten NOOIT.",
    `5. Vergelijk elk amendement eerlijk met de kernstandpunten van ${partyLabel} voor standpunt_alignment ('sluit_aan' | 'neutraal' | 'strijdig').`,
    "6. Label 'adaptation_hint' feitelijk als 1 concrete zin inspiratie hoe dit amendement op dit beslispunt vertaald zou kunnen worden.",
  ].join(" ");

  const compactCandidates = params.candidates.map((c) => ({
    id: c.id,
    municipality: c.municipality_name,
    date: c.meeting_date,
    result: c.result,
    title: c.title,
    full_text: (c.full_text || c.summary_text || c.title || "").slice(0, 2800),
  }));

  const userPrompt = JSON.stringify(
    {
      raadsvoorstel: {
        titel: params.anatomy.titel,
        gemeente: params.anatomy.gemeente,
        beleidsdomein: params.anatomy.beleidsdomein,
        beslispunten: params.anatomy.beslispunten,
        beleidskaders_en_instrumenten: params.anatomy.beleidskaders_en_instrumenten,
        draaiknoppen: params.anatomy.draaiknoppen,
        uittreksel_voorsteltekst: prepareProposalTextForGemini(params.proposalText).slice(0, 10_000),
      },
      partijstandpunten_samenvatting: programContext,
      kandidaat_amendementen: compactCandidates,
    },
    null,
    2
  );

  const raw = await callGeminiStructuredJson(
    {
      callName: "judge",
      systemInstruction,
      userPrompt,
      responseSchema: JUDGE_RESPONSE_SCHEMA,
      model: params.model,
    },
    params.deps
  );

  return Array.isArray(raw?.evaluations) ? raw.evaluations : [];
}

// ============================================================================
// MAIN ORCHESTRATOR: RUN SCAN (WITH CACHE, CONFIDENTIALITY GUARD & SQLITE SAVE)
// ============================================================================

export interface RunAmendmentScanInput {
  topicId?: string | null;
  sourceType: "topic_document" | "uploaded_pdf";
  sourceFilename: string;
  /** Either pre-extracted text OR pdfBuffer must be supplied */
  proposalText?: string;
  pdfBuffer?: Buffer;
  /** Optional pre-computed SHA-256 hash to guarantee consistent SQLite cache keys */
  sourceSha256?: string;
  confirmedPublic?: boolean;
  forceRescan?: boolean;
  createdByUserId?: string | null;
  /** Optional pre-allocated scanId (for async route execution) */
  scanId?: string;
}

function resolveTopicDocumentUrl(doc: any, topic: any): string {
  const isNotubizTopic =
    topic?.source === "notubiz" || String(topic?.id || "").startsWith("notubiz-");
  let docUrl = String(doc?.url || doc?.bestand_url || doc?.fileUrl || "").trim();

  // Unwrap internal /api/council/document-proxy?url=... if stored that way
  if (docUrl.startsWith("/api/council/document-proxy")) {
    try {
      const parsed = new URL(`http://localhost${docUrl}`);
      const innerUrl = parsed.searchParams.get("url");
      if (innerUrl && (innerUrl.startsWith("http://") || innerUrl.startsWith("https://"))) {
        docUrl = innerUrl;
      }
    } catch {
      // leave as-is
    }
  }

  if (docUrl.startsWith("/")) {
    if (docUrl.startsWith("/uploads/") || docUrl.startsWith("/public/")) {
      return docUrl;
    }
    if (!isNotubizTopic) {
      return `https://steenwijkerland.bestuurlijkeinformatie.nl${docUrl}`;
    }
  }

  if (!docUrl && doc?.id) {
    const idStr = String(doc.id);
    if (isNotubizTopic || idStr.startsWith("nbdoc-")) {
      const numericId = idStr.replace(/^nbdoc-/, "");
      if (/^\d+$/.test(numericId)) {
        return `https://api.notubiz.nl/document/${numericId}/1`;
      }
    } else if (topic?.meetingId) {
      return `https://steenwijkerland.bestuurlijkeinformatie.nl/Agenda/Document/${topic.meetingId}?documentId=${idStr}&agendaItemId=${topic.agendaItemId || ""}`;
    } else {
      return `https://steenwijkerland.bestuurlijkeinformatie.nl/Document/LoadAgendaItemDocument/${idStr}`;
    }
  }

  return docUrl;
}

export async function resolveTopicDocumentText(
  topic: any,
  documentId: string
): Promise<{ filename: string; text: string; sha256: string }> {
  const docs = Array.isArray(topic?.documents) ? topic.documents : [];
  const doc = docs.find((d: any) => String(d.id) === String(documentId));
  if (!doc) {
    throw new Error("Het geselecteerde document is niet gevonden bij dit agendapunt.");
  }

  const filename = String(doc.title || doc.filename || `${doc.id}.pdf`).trim();
  const resolvedUrl = resolveTopicDocumentUrl(doc, topic);
  const text = await getCouncilDocumentContent({
    id: String(doc.id),
    title: filename,
    url: resolvedUrl || undefined,
  });

  const sha256 = crypto
    .createHash("sha256")
    .update(`topic_doc:${String(doc.id)}:${text}`)
    .digest("hex");

  return { filename, text, sha256 };
}

export function findCachedAmendmentScan(
  topicId: string | null,
  sourceSha256: string,
  deps?: AmendmentScannerDeps
): AmendmentScanRecord | null {
  const { db } = resolveDb(deps);
  const rows = topicId
    ? queryRows(
        db,
        `SELECT * FROM rk_amendment_scans
         WHERE topic_id = ? AND source_sha256 = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`,
        [topicId, sourceSha256]
      )
    : queryRows(
        db,
        `SELECT * FROM rk_amendment_scans
         WHERE topic_id IS NULL AND source_sha256 = ? AND status = 'completed'
         ORDER BY created_at DESC LIMIT 1`,
        [sourceSha256]
      );
  return rows[0] ? rowToScanRecord(rows[0], true) : null;
}

export function getAmendmentScanById(
  scanId: string,
  deps?: AmendmentScannerDeps
): AmendmentScanRecord | null {
  const { db } = resolveDb(deps);
  const rows = queryRows(db, "SELECT * FROM rk_amendment_scans WHERE id = ? LIMIT 1", [scanId]);
  return rows[0] ? rowToScanRecord(rows[0]) : null;
}

export function listAmendmentScansForTopic(
  topicId: string,
  deps?: AmendmentScannerDeps
): AmendmentScanRecord[] {
  const { db } = resolveDb(deps);
  const rows = queryRows(
    db,
    `SELECT * FROM rk_amendment_scans
     WHERE topic_id = ?
     ORDER BY created_at DESC
     LIMIT 25`,
    [topicId]
  );
  return rows.map((r) => rowToScanRecord(r));
}

export function createPendingAmendmentScanRow(
  params: {
    scanId: string;
    topicId: string | null;
    sourceType: "topic_document" | "uploaded_pdf";
    sourceFilename: string;
    sourceSha256: string;
    createdByUserId: string | null;
  },
  deps?: AmendmentScannerDeps
): AmendmentScanRecord {
  const { db, persist } = resolveDb(deps);
  const nowIso = new Date(deps?.nowFn?.() ?? Date.now()).toISOString();
  db.run(
    `INSERT INTO rk_amendment_scans (
      id, topic_id, source_type, source_filename, source_sha256,
      proposal_anatomy_json, queries_used_json, candidates_scanned,
      matches_json, rejected_summary_json, status, error_message,
      created_by_user_id, created_at, finished_at
    ) VALUES (?, ?, ?, ?, ?, NULL, '[]', 0, '[]', NULL, 'running', NULL, ?, ?, NULL)`,
    [
      params.scanId,
      params.topicId,
      params.sourceType,
      params.sourceFilename,
      params.sourceSha256,
      params.createdByUserId,
      nowIso,
    ]
  );
  persist();
  const initialProgress: AmendmentScanProgress = {
    step: 1,
    stageLabel: "1. Raadsvoorstel ontleden",
    percent: 15,
    detail: "Beslispunten, beleidskaders en zoektermen extraheren...",
  };
  liveScanProgress.set(params.scanId, initialProgress);
  return getAmendmentScanById(params.scanId, deps)!;
}

export async function runAmendmentScan(
  input: RunAmendmentScanInput,
  deps?: AmendmentScannerDeps
): Promise<AmendmentScanRecord> {
  const { db, persist } = resolveDb(deps);
  const nowFn = deps?.nowFn ?? (() => Date.now());
  const topicId = input.topicId ? String(input.topicId).trim() : null;
  const sourceFilename = String(input.sourceFilename || "raadsvoorstel.pdf").trim();

  // Step 0: Extract text (from pdfBuffer or provided text)
  let proposalText = String(input.proposalText || "").trim();
  if (!proposalText && input.pdfBuffer && input.pdfBuffer.length > 0) {
    proposalText = (await parsePdfBuffer(input.pdfBuffer)).trim();
  }

  const sourceSha256 =
    input.sourceSha256 && input.sourceSha256.trim()
      ? input.sourceSha256.trim()
      : input.pdfBuffer
        ? crypto.createHash("sha256").update(input.pdfBuffer).digest("hex")
        : crypto.createHash("sha256").update(proposalText).digest("hex");

  // Minimum text length guard (blocks image-only scans without OCR)
  if (proposalText.length < MIN_PROPOSAL_TEXT_CHARS) {
    throw new InsufficientProposalTextError(proposalText.length);
  }

  // Confidentiality guard BEFORE cache/Gemini (ensures user confirms even on first upload)
  const confCheck = detectConfidentialitySignals(proposalText, sourceFilename);
  if (confCheck.hasSignals && !input.confirmedPublic) {
    throw new ConfidentialityConfirmationRequiredError(confCheck, sourceFilename, sourceSha256);
  }

  // Cache check on (topic_id, source_sha256) unless forceRescan is requested
  if (!input.forceRescan) {
    const cached = findCachedAmendmentScan(topicId, sourceSha256, deps);
    if (cached) {
      return cached;
    }
  }

  const scanId = input.scanId || `amscan_${crypto.randomUUID()}`;
  const existingRow = queryRows(db, "SELECT id FROM rk_amendment_scans WHERE id = ? LIMIT 1", [scanId])[0];
  if (!existingRow) {
    createPendingAmendmentScanRow(
      {
        scanId,
        topicId,
        sourceType: input.sourceType,
        sourceFilename,
        sourceSha256,
        createdByUserId: input.createdByUserId || null,
      },
      deps
    );
  }

  const report = (progress: AmendmentScanProgress) => {
    liveScanProgress.set(scanId, progress);
    deps?.onProgress?.(progress);
  };

  const model = normalizeGeminiModelName(
    deps?.geminiModel ?? process.env.GEMINI_AMENDMENT_MODEL ?? DEFAULT_GEMINI_AMENDMENT_MODEL
  );

  try {
    // ------------------------------------------------------------------
    // STEP 1: Structured Proposal Anatomy (Gemini Call 1)
    // ------------------------------------------------------------------
    report({
      step: 1,
      stageLabel: "1. Raadsvoorstel ontleden",
      percent: 20,
      detail: "Beslispunten, beleidskaders en specifieke zoektermen bepalen...",
    });

    const anatomy = await extractProposalAnatomy(proposalText, sourceFilename, model, deps);
    const querySpecs = buildCandidateQuerySpecs(anatomy);
    const queriesUsed = anatomy.zoektermen.length > 0 ? anatomy.zoektermen : querySpecs.slice(0, 6).map((q) => q.raw);

    db.run(
      `UPDATE rk_amendment_scans
       SET proposal_anatomy_json = ?, queries_used_json = ?
       WHERE id = ?`,
      [JSON.stringify(anatomy), JSON.stringify(queriesUsed), scanId]
    );
    persist();

    // ------------------------------------------------------------------
    // STEP 2: Deterministic RaadKijker Retrieval (NO AI)
    // ------------------------------------------------------------------
    report({
      step: 2,
      stageLabel: "2. RaadKijker-amendementen zoeken",
      percent: 50,
      detail: `Deterministisch zoeken op ${queriesUsed.length} specifieke beleids- en instrumenttermen...`,
    });

    let localAmendments = loadLocalAmendments(db);
    let ranked = rankAmendmentCandidates(localAmendments, querySpecs);

    // Targeted live API v2 fallback ONLY if RAADKIJKER_API_KEY is present and local pool < 15
    const rkApiKey = String(deps?.raadkijkerApiKey ?? process.env.RAADKIJKER_API_KEY ?? "").trim();
    const searchFn = deps?.searchAmendmentsApiFn ?? searchRaadkijkerAmendmentsApiV2;
    if (ranked.length < 15 && (rkApiKey || deps?.searchAmendmentsApiFn)) {
      const apiTerms = queriesUsed.slice(0, MAX_LIVE_API_FALLBACK_QUERIES);
      let addedFromApi = false;
      for (const term of apiTerms) {
        try {
          const searchRes = await searchFn(term, 50, {
            ...(deps?.raadkijkerDeps || {}),
            db,
            persist,
            apiKey: rkApiKey || deps?.raadkijkerDeps?.apiKey,
            nowFn,
          });
          if (searchRes.items.length > 0) {
            addedFromApi = true;
          }
        } catch (apiErr: any) {
          console.warn(`[AMENDMENT SCANNER] RaadKijker live fallback voor '${term}' waarschuwing:`, apiErr?.message);
        }
      }
      if (addedFromApi) {
        localAmendments = loadLocalAmendments(db);
        ranked = rankAmendmentCandidates(localAmendments, querySpecs);
      }
    }

    // Hard stop against "ophalen om het ophalen" — 0 candidates -> skip Gemini Call 2!
    if (ranked.length === 0) {
      const emptyRejected: RejectedAmendmentSummary = {
        totalCandidatesEvaluated: 0,
        totalBeforeJudge: 0,
        rejectedByJudge: 0,
        rejectedLowScore: 0,
        rejectedInvalidId: 0,
        rejectedMissingDecisionPoint: 0,
        rejectedHallucinatedQuote: 0,
        noCandidatesReason:
          "Geen enkel amendement in de RaadKijker-database haalde de minimale lexicale relevantiedrempel voor de beslispunten en beleidskaders van dit voorstel.",
        items: [],
      };
      const finishedAt = new Date(nowFn()).toISOString();
      db.run(
        `UPDATE rk_amendment_scans
         SET candidates_scanned = 0, matches_json = '[]', rejected_summary_json = ?,
             status = 'completed', error_message = NULL, finished_at = ?
         WHERE id = ?`,
        [JSON.stringify(emptyRejected), finishedAt, scanId]
      );
      persist();
      liveScanProgress.delete(scanId);
      return getAmendmentScanById(scanId, deps)!;
    }

    // Fetch full text for top 10–12 candidates (cached in SQLite via fetchMotionFullDetails)
    const topCandidates = ranked.slice(0, MAX_CANDIDATES_FOR_JUDGE);
    const detailsFn = deps?.fetchDetailsFn ?? fetchMotionFullDetails;
    const verificationCandidates: VerificationCandidate[] = [];

    for (const cand of topCandidates) {
      let row = cand.row;
      if (!row.full_text && (rkApiKey || deps?.fetchDetailsFn)) {
        try {
          const detailRes = await detailsFn(row.id, {
            ...(deps?.raadkijkerDeps || {}),
            db,
            persist,
            apiKey: rkApiKey || deps?.raadkijkerDeps?.apiKey,
            nowFn,
          });
          if (detailRes.motion) {
            row = {
              ...detailRes.motion,
              municipality_name: row.municipality_name,
            };
          }
        } catch (detailErr: any) {
          console.warn(`[AMENDMENT SCANNER] Detail ophalen voor ${row.id} waarschuwing:`, detailErr?.message);
        }
      }

      const hasSubstantiveText = Boolean(row.full_text && row.full_text.trim().length >= 60);
      const hasClearTitle = Boolean(
        row.title && row.title.trim().length >= 25 && (cand.independentHits >= 2 || cand.highSpecificityHits >= 1)
      );

      if (!hasSubstantiveText && !hasClearTitle) {
        continue;
      }

      verificationCandidates.push({
        id: row.id,
        title: row.title,
        municipality_code: row.municipality_code,
        municipality_name: row.municipality_name || row.municipality_code || "Onbekende gemeente",
        meeting_date: row.meeting_date || null,
        result: row.result || null,
        party: row.party || null,
        source_url:
          normalizeRaadkijkerSourceUrl(row.source_url, row.id) || buildRaadkijkerMotionUrl(row.id),
        full_text: row.full_text || null,
        summary_text: row.summary_text || null,
      });
    }

    if (verificationCandidates.length === 0) {
      const noUsableTextRejected: RejectedAmendmentSummary = {
        totalCandidatesEvaluated: 0,
        totalBeforeJudge: topCandidates.length,
        rejectedByJudge: 0,
        rejectedLowScore: 0,
        rejectedInvalidId: 0,
        rejectedMissingDecisionPoint: 0,
        rejectedHallucinatedQuote: 0,
        noCandidatesReason:
          "De gevonden RaadKijker-kandidaten bevatten onvoldoende inhoudelijke tekst om betrouwbaar op citaatniveau te verifiëren.",
        items: [],
      };
      const finishedAt = new Date(nowFn()).toISOString();
      db.run(
        `UPDATE rk_amendment_scans
         SET candidates_scanned = ?, matches_json = '[]', rejected_summary_json = ?,
             status = 'completed', error_message = NULL, finished_at = ?
         WHERE id = ?`,
        [topCandidates.length, JSON.stringify(noUsableTextRejected), finishedAt, scanId]
      );
      persist();
      liveScanProgress.delete(scanId);
      return getAmendmentScanById(scanId, deps)!;
    }

    // ------------------------------------------------------------------
    // STEP 3: Strict Verification Judge (Gemini Call 2) + Programmatic Anti-Hallucination Check
    // ------------------------------------------------------------------
    report({
      step: 3,
      stageLabel: "3. Strikte relevantie- & citaatcontrole",
      percent: 80,
      detail: `${verificationCandidates.length} echte RaadKijker-amendementen inhoudelijk en op letterlijke citaten controleren...`,
    });

    const judgeEvaluations = await runGeminiVerificationJudge({
      anatomy,
      proposalText,
      candidates: verificationCandidates,
      model,
      deps,
    });

    const { matches, rejectedSummary } = verifyJudgeEvaluations({
      evaluations: judgeEvaluations,
      candidates: verificationCandidates,
      anatomy,
      proposalFullText: proposalText,
    });

    const finishedAt = new Date(nowFn()).toISOString();
    db.run(
      `UPDATE rk_amendment_scans
       SET candidates_scanned = ?, matches_json = ?, rejected_summary_json = ?,
           status = 'completed', error_message = NULL, finished_at = ?
       WHERE id = ?`,
      [
        verificationCandidates.length,
        JSON.stringify(matches),
        JSON.stringify(rejectedSummary),
        finishedAt,
        scanId,
      ]
    );
    persist();
    liveScanProgress.delete(scanId);

    return getAmendmentScanById(scanId, deps)!;
  } catch (err: any) {
    const finishedAt = new Date(nowFn()).toISOString();
    const errMsg = err?.message || "Onbekende fout tijdens de Amendementen-Scan.";
    db.run(
      `UPDATE rk_amendment_scans
       SET status = 'failed', error_message = ?, finished_at = ?
       WHERE id = ?`,
      [errMsg, finishedAt, scanId]
    );
    persist();
    liveScanProgress.delete(scanId);
    throw err;
  }
}
