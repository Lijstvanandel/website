import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import * as cheerio from "cheerio";
import {
  getEffectivePartySettings,
  type NotubizTrackedSpeaker,
} from "./partySettingsService.js";
import {
  isAllowedOfficialUrl,
  resolveAndValidateHostIp,
  safeFetchText,
} from "./safeOutboundFetch.js";
import {
  getKvValue,
  setKvValue,
  persistSqlite,
  getDbFromSqlite,
} from "./sqliteDatabase.js";
import { invalidatePublicSiteSnapshot } from "./siteSnapshotCache.js";
import {
  invalidateVideoThumbnailCache,
  prebakeVideoThumbnailToDisk,
} from "./videoThumbnailService.js";
import { discoverNotubizOrganisation } from "./notubizCouncilAdapter.js";

const execFileAsync = promisify(execFile);

const NOTUBIZ_API_BASE = "https://api.notubiz.nl";
const NOTUBIZ_API_VERSION = "1.17.0";
const PENDING_CLIPS_KV_KEY = "notubizPendingClips";
const DISMISSED_SI_KV_KEY = "notubizDismissedSpeakerIndexIds";
const DEFAULT_CLIP_PAD_BEFORE_SEC = 1;
const DEFAULT_CLIP_PAD_AFTER_SEC = 2;
const MAX_CLIP_DURATION_SEC = 25 * 60; // 25 minutes safety cap per single contribution

export interface DiscoveredNotubizSpeaker {
  id: string;
  name: string;
  partyName: string;
  role: string;
  notubizMemberId?: string;
  notubizPersonId?: string;
  notubizSpeakerId?: string;
  profileUrl?: string;
  photoUrl?: string;
  matchesConfiguredParty: boolean;
  suggestedFractielidId?: string;
}

export interface NotubizSpeakingMeetingRef {
  meetingId: string;
  url: string;
  title: string;
  date: string;
  dateDisplay: string;
}

export interface NotubizMemberProfileParsed {
  name: string;
  partyName: string;
  role: string;
  photoUrl?: string;
  notubizMemberId?: string;
  notubizPersonId?: string;
  speakingMeetings: NotubizSpeakingMeetingRef[];
}

export interface NotubizMeetingSpeakerInfo {
  speakerId: string;
  rawName: string;
  displayName: string;
  partyName: string;
  photoUrl?: string;
}

export interface NotubizMeetingContribution {
  speakerIndexId: string;
  speakerId: string;
  speakerName: string;
  speakerParty: string;
  matchedTrackedSpeakerId: string;
  fractielidId?: string;
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  meetingUrl: string;
  agendaItemId: string;
  agendaItemTitle: string;
  startOffset: number;
  endOffset: number;
  durationSec: number;
  sourceVideoUrl: string;
  fallbackVideoUrl?: string;
  sourceSubtitlesUrl: string;
  transcriptExcerpt: string;
}

export interface ParsedNotubizMeetingResult {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  meetingUrl: string;
  sourceVideoUrl: string;
  fallbackVideoUrl?: string;
  sourceSubtitlesUrl: string;
  speakers: NotubizMeetingSpeakerInfo[];
  contributions: NotubizMeetingContribution[];
  skippedShortCount: number;
}

export interface PendingNotubizClip {
  id: string;
  status: "pending" | "published" | "dismissed";
  speakerIndexId: string;
  speakerId: string;
  speakerName: string;
  speakerParty: string;
  trackedSpeakerId: string;
  fractielidId?: string;
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  meetingUrl: string;
  agendaItemId: string;
  agendaItemTitle: string;
  suggestedTitle: string;
  suggestedDescription: string;
  suggestedWijkSlug: string;
  startOffset: number;
  endOffset: number;
  clipStartSec: number;
  clipEndSec: number;
  durationSec: number;
  sourceVideoUrl: string;
  fallbackVideoUrl?: string;
  sourceSubtitlesUrl: string;
  localVideoUrl: string;
  subtitleUrl: string;
  subtitleCueCount: number;
  subtitlesPlainText: string;
  burnedSubtitles: boolean;
  clipError: string | null;
  publishedVideoId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NotubizClipSyncLog {
  timestamp: string;
  message: string;
  level: "info" | "success" | "warn" | "error";
}

export interface NotubizClipSyncStatus {
  isRunning: boolean;
  cancelRequested: boolean;
  totalSpeakers: number;
  processedSpeakers: number;
  totalMeetingsFound: number;
  processedMeetings: number;
  turnsFound: number;
  clipsCreated: number;
  clipsSkippedShort: number;
  clipsSkippedExisting: number;
  clipsFailed: number;
  pendingCount: number;
  currentAction: string;
  logs: NotubizClipSyncLog[];
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
}

export interface SlicedSubtitlesResult {
  vtt: string;
  srt: string;
  cueCount: number;
  plainText: string;
}

// ---------- Name normalization & matching helpers ----------

export function normalizeDutchPersonName(raw: string): string {
  const cleaned = String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(mevrouw|meneer|de heer|dhr\.?|mw\.?|mevr\.?|wethouder|burgemeester|voorzitter|raadslid|dr\.?|mr\.?|ir\.?|ing\.?)\b/gi, " ")
    .replace(/[^a-zA-Z0-9,\s'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  // Convert "Klooster, Rolinka" -> "rolinka klooster"
  if (cleaned.includes(",")) {
    const parts = cleaned.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts.slice(1).join(" ")} ${parts[0]}`.replace(/\s+/g, " ").trim();
    }
  }
  return cleaned;
}

export function formatSpeakerDisplayName(raw: string): string {
  const compact = String(raw || "").replace(/\s+/g, " ").trim();
  if (!compact) return "";
  if (compact.includes(",")) {
    const [last, ...rest] = compact.split(",").map((s) => s.trim()).filter(Boolean);
    if (rest.length > 0 && last) {
      return `${rest.join(" ")} ${last}`.replace(/\s+/g, " ").trim();
    }
  }
  return compact;
}

function getNameTokens(normalized: string): string[] {
  return normalized
    .split(/[\s-]+/)
    .map((t) => t.replace(/^'+|'+$/g, ""))
    .filter((t) => t.length >= 2 && !["van", "der", "den", "de", "het", "ter", "ten", "te"].includes(t));
}

export function isSamePersonName(nameA: string, nameB: string): boolean {
  const normA = normalizeDutchPersonName(nameA);
  const normB = normalizeDutchPersonName(nameB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const tokensA = getNameTokens(normA);
  const tokensB = getNameTokens(normB);
  if (tokensA.length === 0 || tokensB.length === 0) return false;

  // All significant tokens of the shorter name appear in the longer name (handles middle names/tussenvoegsels)
  const [smaller, larger] = tokensA.length <= tokensB.length ? [tokensA, tokensB] : [tokensB, tokensA];
  if (smaller.length >= 2 && smaller.every((t) => larger.includes(t))) {
    return true;
  }

  // Handle initial + surname e.g. "R. Klooster" vs "Rolinka Klooster"
  if (smaller.length >= 1 && larger.length >= 2) {
    const lastA = tokensA[tokensA.length - 1];
    const lastB = tokensB[tokensB.length - 1];
    const firstA = normA.split(/\s+/)[0] || "";
    const firstB = normB.split(/\s+/)[0] || "";
    if (lastA === lastB && lastA.length >= 3 && firstA && firstB && firstA[0] === firstB[0]) {
      return true;
    }
  }

  return false;
}

function normalizePartyName(raw: string): string {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function resolvePortalUrl(rawUrl: string, portalBaseUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed, portalBaseUrl).toString();
  } catch {
    return "";
  }
}

function parseDutchDateToIso(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  const isoMatch = trimmed.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  const dmyMatch = trimmed.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, "0")}-${dmyMatch[1].padStart(2, "0")}`;
  }

  const months: Record<string, string> = {
    januari: "01",
    februari: "02",
    maart: "03",
    april: "04",
    mei: "05",
    juni: "06",
    juli: "07",
    augustus: "08",
    september: "09",
    oktober: "10",
    november: "11",
    december: "12",
  };
  const nlMatch = trimmed
    .toLowerCase()
    .match(/(\d{1,2})\s+(januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december)\s+(\d{4})/);
  if (nlMatch) {
    return `${nlMatch[3]}-${months[nlMatch[2]]}-${nlMatch[1].padStart(2, "0")}`;
  }
  return "";
}

function cleanAgendaTitle(raw: string): string {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/^\d+(?:\.\d+)*[a-z]?\s+/, "")
    .trim();
}

export function formatSecondsToHms(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// ---------- Pure HTML Parsers (unit-testable against real NotuBiz HTML) ----------

/**
 * Parses a NotuBiz `/leden` overview HTML page to discover all council members & parties.
 */
export function parseNotubizMemberListHtml(
  html: string,
  portalBaseUrl: string,
  configuredPartyName = "",
  localFractieleden: Array<{ id: string | number; name?: string }> = []
): DiscoveredNotubizSpeaker[] {
  const $ = cheerio.load(html);
  const results: DiscoveredNotubizSpeaker[] = [];
  const seenKey = new Set<string>();
  const normConfigParty = normalizePartyName(configuredPartyName);

  const matchLocalFractielid = (displayName: string): string | undefined => {
    for (const fl of localFractieleden) {
      if (fl?.name && isSamePersonName(displayName, fl.name)) {
        return String(fl.id);
      }
    }
    return undefined;
  };

  $('a[href*="/leden/lid/"]').each((_idx, el) => {
    const $a = $(el);
    const href = String($a.attr("href") || "").trim();
    const absUrl = resolvePortalUrl(href, portalBaseUrl);
    if (!absUrl) return;

    const idMatch = absUrl.match(/\/leden\/lid\/(\d+)/i);
    const memberId = idMatch ? idMatch[1] : undefined;

    // Extract display name from child heading/name or link text
    const rawName =
      $a.find(".name, .member_name, h2, h3, h4, strong").first().text() ||
      $a.attr("title") ||
      $a.text() ||
      "";
    let displayName = formatSpeakerDisplayName(rawName);
    if (!displayName && href) {
      const slugMatch = href.match(/\/leden\/lid\/\d+\/([^/?#]+)/i);
      if (slugMatch) {
        try {
          displayName = formatSpeakerDisplayName(decodeURIComponent(slugMatch[1]).replace(/\+/g, " "));
        } catch {
          displayName = formatSpeakerDisplayName(slugMatch[1]);
        }
      }
    }
    if (!displayName || displayName.length < 2) return;

    // Extract party from sibling/ancestor container
    let partyName =
      $a.find(".party, .fractie, .partij").first().text().trim() ||
      $a.closest("li, .member, .lid, article, tr").find(".party, .fractie, .partij").first().text().trim() ||
      "";
    if (!partyName) {
      // Often NotuBiz groups members under a party section with a heading (h2/h3/caption)
      const sectionHeading =
        $a
          .closest("section, .party_group, .group, .fractie_group, ul, tbody")
          .prevAll("h2, h3, h4, .party_name, .group_title")
          .first()
          .text()
          .trim() ||
        $a.closest("section, .party_group, .group").find("> h2, > h3, > .party_name").first().text().trim();
      if (sectionHeading && sectionHeading.length <= 90) {
        partyName = sectionHeading;
      }
    }
    partyName = partyName.replace(/^\(|\)$/g, "").replace(/\s+/g, " ").trim();

    const role =
      $a.closest("li, .member, .lid, tr").find(".functie, .role").first().text().replace(/\s+/g, " ").trim() ||
      "Raadslid";

    const imgSrc =
      $a.find("img").first().attr("src") ||
      $a.closest("li, .member, .lid").find("img").first().attr("src") ||
      "";
    const photoUrl = imgSrc && !imgSrc.startsWith("data:") ? resolvePortalUrl(imgSrc, portalBaseUrl) : undefined;

    const dedupeKey = memberId ? `mid:${memberId}` : `name:${normalizeDutchPersonName(displayName)}`;
    if (seenKey.has(dedupeKey)) return;
    seenKey.add(dedupeKey);

    const normParty = normalizePartyName(partyName);
    const matchesConfiguredParty = Boolean(
      normConfigParty &&
        normParty &&
        (normParty === normConfigParty || normParty.includes(normConfigParty) || normConfigParty.includes(normParty))
    );

    results.push({
      id: memberId ? `nb-lid-${memberId}` : `nb-spk-${crypto.createHash("sha256").update(displayName.toLowerCase()).digest("hex").slice(0, 10)}`,
      name: displayName,
      partyName,
      role,
      notubizMemberId: memberId,
      profileUrl: absUrl,
      photoUrl,
      matchesConfiguredParty,
      suggestedFractielidId: matchLocalFractielid(displayName),
    });
  });

  // Sort: configured party members first, then alphabetical
  results.sort((a, b) => {
    if (a.matchesConfiguredParty !== b.matchesConfiguredParty) {
      return a.matchesConfiguredParty ? -1 : 1;
    }
    if (a.partyName !== b.partyName) {
      return a.partyName.localeCompare(b.partyName, "nl");
    }
    return a.name.localeCompare(b.name, "nl");
  });

  return results;
}

/**
 * Parses a NotuBiz member profile HTML page (e.g. `/leden/lid/267161/Harald%20%20Knegt`)
 * to extract their exact `person_id` and historical speaking meetings from `ul#speaking`.
 */
export function parseNotubizMemberProfileHtml(
  html: string,
  portalBaseUrl: string,
  profileUrl = ""
): NotubizMemberProfileParsed {
  const $ = cheerio.load(html);

  const rawName =
    $("h1.name").first().text() ||
    $("h1").first().text() ||
    $('meta[property="og:title"]').attr("content") ||
    "";
  const name = formatSpeakerDisplayName(rawName.replace(/\s*-\s*Gemeente.*$/i, ""));

  const partyName =
    $("div.party, .member_party, .party").first().text().replace(/^\(|\)$/g, "").replace(/\s+/g, " ").trim() || "";
  const role = $("dd.functie, .functie").first().text().replace(/\s+/g, " ").trim() || "Raadslid";

  const photoSrc = $("#pasfoto img, .pasfoto img").first().attr("src") || "";
  const photoUrl = photoSrc && !photoSrc.startsWith("data:") ? resolvePortalUrl(photoSrc, portalBaseUrl) : undefined;

  const lidMatch = profileUrl.match(/\/leden\/lid\/(\d+)/i);
  const notubizMemberId = lidMatch ? lidMatch[1] : undefined;

  let notubizPersonId: string | undefined;
  const speakingMeetings: NotubizSpeakingMeetingRef[] = [];
  const seenMeetings = new Set<string>();

  $('ul#speaking li a[href*="/vergadering/"], #speaking a[href*="/vergadering/"]').each((_idx, el) => {
    const $a = $(el);
    const href = String($a.attr("href") || "").trim();
    const absUrl = resolvePortalUrl(href, portalBaseUrl);
    if (!absUrl) return;

    const meetingIdMatch = absUrl.match(/\/vergadering\/(\d+)/i);
    const meetingId = meetingIdMatch ? meetingIdMatch[1] : "";
    if (!meetingId || seenMeetings.has(meetingId)) return;
    seenMeetings.add(meetingId);

    try {
      const u = new URL(absUrl);
      const pid = u.searchParams.get("person_id");
      if (pid && /^\d+$/.test(pid) && !notubizPersonId) {
        notubizPersonId = pid;
      }
      // Strip person_id query param so canonical meeting URL is clean for fetching
      u.searchParams.delete("person_id");
      const canonicalUrl = u.toString();

      const timeEl = $a.find("time").first();
      const dtAttr = String(timeEl.attr("datetime") || "").trim();
      const dateDisplay = timeEl.text().replace(/\s+/g, " ").trim();
      const fullText = $a.text().replace(/\s+/g, " ").trim();
      const dateIso = parseDutchDateToIso(dtAttr || dateDisplay || fullText);
      const titlePart = fullText
        .replace(dateDisplay, "")
        .replace(/^\s*[-–—]\s*/, "")
        .trim();

      speakingMeetings.push({
        meetingId,
        url: canonicalUrl,
        title: titlePart || `Vergadering ${meetingId}`,
        date: dateIso,
        dateDisplay: dateDisplay || dateIso,
      });
    } catch {
      // ignore malformed URL
    }
  });

  return {
    name,
    partyName,
    role,
    photoUrl,
    notubizMemberId,
    notubizPersonId,
    speakingMeetings,
  };
}

/**
 * Extracts direct MP4 URL and `.srt` subtitles URL from a NotuBiz meeting page's embedded player script.
 */
export function extractNotubizMeetingMediaUrls(
  html: string,
  portalBaseUrl: string
): { sourceVideoUrl: string; sourceSubtitlesUrl: string } {
  let sourceVideoUrl = "";
  let sourceSubtitlesUrl = "";

  // Match all `file: "https://.../media/download/....mp4"` (skip empty `file: ''` from live encoder_plannings)
  const fileMatches = html.matchAll(/file\s*:\s*["'](https?:\/\/[^"']+\.mp4[^"']*|\/media\/download[^"']+)["']/gi);
  for (const m of fileMatches) {
    const candidate = resolvePortalUrl(m[1], portalBaseUrl);
    if (candidate) {
      sourceVideoUrl = candidate;
      break;
    }
  }

  // Fallback: direct download anchor in HTML
  if (!sourceVideoUrl) {
    const $ = cheerio.load(html);
    const dlHref = $('a[href*="/media/download"]').first().attr("href") || "";
    if (dlHref) {
      sourceVideoUrl = resolvePortalUrl(dlHref, portalBaseUrl);
    }
  }

  // Match `subtitles_file: "https://.../media/subtitles/....srt"`
  const subMatches = html.matchAll(
    /subtitles_file\s*:\s*["'](https?:\/\/[^"']+\.(?:srt|vtt)[^"']*|\/media\/subtitles\/[^"']+)["']/gi
  );
  for (const m of subMatches) {
    const candidate = resolvePortalUrl(m[1], portalBaseUrl);
    if (candidate) {
      sourceSubtitlesUrl = candidate;
      break;
    }
  }

  return { sourceVideoUrl, sourceSubtitlesUrl };
}

/**
 * Extracts speaker-specific transcript excerpts from a NotuBiz agenda item's `dd.field_report` HTML.
 */
function extractSpeakerTranscriptExcerpt($item: cheerio.Cheerio<any>, speakerDisplayName: string): string {
  const reportEl = $item.find("dd.field_report").first();
  if (!reportEl.length) return "";

  const normSpeaker = normalizeDutchPersonName(speakerDisplayName);
  const lastToken = getNameTokens(normSpeaker).slice(-1)[0] || "";
  const matchingParas: string[] = [];

  reportEl.find("p").each((_i, pEl) => {
    const text = cheerio.load(pEl).text().replace(/\s+/g, " ").trim();
    if (!text) return;
    if (lastToken && lastToken.length >= 3) {
      const prefix = text.slice(0, 70).toLowerCase();
      if (prefix.includes(lastToken)) {
        matchingParas.push(text);
      }
    }
  });

  if (matchingParas.length > 0) {
    return matchingParas.join("\n\n").slice(0, 900);
  }
  return reportEl.text().replace(/\s+/g, " ").trim().slice(0, 400);
}

/**
 * Parses a NotuBiz meeting HTML page (like `Vergadering Raadzaal 26-11-2026 Gemeente Hoogeveen.html`)
 * and returns all indexed speaking turns for the configured `trackedSpeakers`.
 */
export function parseNotubizMeetingContributionsHtml(
  html: string,
  meetingUrl: string,
  trackedSpeakers: NotubizTrackedSpeaker[],
  options?: {
    minDurationSec?: number;
    portalBaseUrl?: string;
    configuredPartyName?: string;
  }
): ParsedNotubizMeetingResult {
  const $ = cheerio.load(html);
  const minDurationSec = Math.max(0, Number(options?.minDurationSec ?? 15));
  let portalBaseUrl = options?.portalBaseUrl || "";
  if (!portalBaseUrl) {
    try {
      const u = new URL(meetingUrl);
      portalBaseUrl = `${u.protocol}//${u.host}`;
    } catch {
      portalBaseUrl = "https://hoogeveen.raadsinformatie.nl";
    }
  }

  const meetingIdMatch = meetingUrl.match(/\/vergadering\/(\d+)/i);
  const meetingId = meetingIdMatch ? meetingIdMatch[1] : crypto.createHash("sha256").update(meetingUrl).digest("hex").slice(0, 10);

  const metaDate = $('meta[name="date"]').attr("content") || $("dd.field_date").first().text() || "";
  const rawHeading =
    $("h1").first().text().replace(/\s+/g, " ").trim() ||
    $("title").first().text().replace(/\s+/g, " ").trim() ||
    `Vergadering ${meetingId}`;
  const meetingDate = parseDutchDateToIso(metaDate) || parseDutchDateToIso(rawHeading) || new Date().toISOString().slice(0, 10);
  const meetingTitle = rawHeading.replace(/\s*-\s*Gemeente.*$/i, "").trim();

  const { sourceVideoUrl, sourceSubtitlesUrl } = extractNotubizMeetingMediaUrls(html, portalBaseUrl);

  // 1. Parse all speaker cards from div#speakers > div.speaker
  const speakerMap = new Map<string, NotubizMeetingSpeakerInfo>();
  const speakers: NotubizMeetingSpeakerInfo[] = [];

  $("#speakers .speaker, div[id^='speaker_'].speaker").each((_idx, el) => {
    const $s = $(el);
    const idAttr = String($s.attr("id") || "");
    const spkIdMatch = idAttr.match(/^speaker_(\d+)$/);
    if (!spkIdMatch) return;
    const speakerId = spkIdMatch[1];

    const rawName = $s.find("p.speaker_name, .speaker_name").first().text().replace(/\s+/g, " ").trim();
    const displayName = formatSpeakerDisplayName(rawName);
    const otherParagraphs = $s
      .find("p")
      .not(".speaker_name")
      .map((_i, p) => $(p).text().replace(/\s+/g, " ").trim())
      .get()
      .join(" ");
    const partyMatch = otherParagraphs.match(/\(([^)]+)\)/);
    const partyName = (partyMatch ? partyMatch[1] : otherParagraphs).replace(/^\(|\)$/g, "").trim();

    const imgSrc = $s.find("img").first().attr("src") || "";
    const photoUrl = imgSrc && !imgSrc.startsWith("data:") ? resolvePortalUrl(imgSrc, portalBaseUrl) : undefined;

    const info: NotubizMeetingSpeakerInfo = {
      speakerId,
      rawName,
      displayName,
      partyName,
      photoUrl,
    };
    speakerMap.set(speakerId, info);
    speakers.push(info);
  });

  // 2. Map meeting speakerId -> configured NotubizTrackedSpeaker
  const activeTracked = trackedSpeakers.filter((s) => s && s.enabled !== false);
  const matchedBySpeakerId = new Map<string, { tracked: NotubizTrackedSpeaker; info: NotubizMeetingSpeakerInfo }>();

  for (const info of speakers) {
    for (const tracked of activeTracked) {
      const idDirectMatch =
        (tracked.notubizSpeakerId && tracked.notubizSpeakerId === info.speakerId) ||
        (tracked.notubizMemberId && tracked.notubizMemberId === info.speakerId);
      const nameMatch = isSamePersonName(tracked.name, info.displayName) || isSamePersonName(tracked.name, info.rawName);
      if (!idDirectMatch && !nameMatch) continue;

      // If party is specified on both sides, avoid false positive for two councilors with identical name in different parties
      if (!idDirectMatch && tracked.partyName && info.partyName) {
        const pA = normalizePartyName(tracked.partyName);
        const pB = normalizePartyName(info.partyName);
        if (pA && pB && !pA.includes(pB) && !pB.includes(pA)) {
          continue;
        }
      }

      matchedBySpeakerId.set(info.speakerId, { tracked, info });
      break;
    }
  }

  // 3. Extract all matching `li.speaker_index` turns across `li.agenda_item`
  const contributions: NotubizMeetingContribution[] = [];
  let skippedShortCount = 0;

  $("li.agenda_item").each((_idx, itemEl) => {
    const $item = $(itemEl);
    const agendaItemId = String($item.attr("data-ai_id") || $item.attr("id") || "").replace(/^ai_/, "");
    const rawAgendaTitle =
      String($item.attr("data-title") || "").trim() ||
      $item.find("span.title, h2, h3").first().text().replace(/\s+/g, " ").trim();
    const agendaItemTitle = cleanAgendaTitle(rawAgendaTitle) || "Raadsbijdrage";

    $item.find("li.speaker_index").each((_siIdx, siEl) => {
      const $si = $(siEl);
      const speakerId = String($si.attr("data-speaker_id") || "").trim();
      if (!speakerId) return;

      const match = matchedBySpeakerId.get(speakerId);
      if (!match) return;

      const speakerIndexId = String($si.attr("data-si_id") || $si.attr("id") || "").replace(/^si_/, "");
      const startOffset = Number($si.attr("data-start_offset"));
      const endOffset = Number($si.attr("data-end_offset"));

      if (!Number.isFinite(startOffset) || !Number.isFinite(endOffset) || startOffset <= 0 || endOffset <= startOffset) {
        return;
      }

      const durationSec = Math.round(endOffset - startOffset);
      if (durationSec < minDurationSec) {
        skippedShortCount++;
        return;
      }

      const transcriptExcerpt = extractSpeakerTranscriptExcerpt($item, match.info.displayName || match.tracked.name);

      contributions.push({
        speakerIndexId: speakerIndexId || `${meetingId}-${speakerId}-${startOffset}`,
        speakerId,
        speakerName: match.info.displayName || match.tracked.name,
        speakerParty: match.info.partyName || match.tracked.partyName || options?.configuredPartyName || "",
        matchedTrackedSpeakerId: match.tracked.id,
        fractielidId: match.tracked.fractielidId,
        meetingId,
        meetingTitle,
        meetingDate,
        meetingUrl,
        agendaItemId,
        agendaItemTitle,
        startOffset,
        endOffset,
        durationSec,
        sourceVideoUrl,
        sourceSubtitlesUrl,
        transcriptExcerpt,
      });
    });
  });

  contributions.sort((a, b) => a.startOffset - b.startOffset);

  return {
    meetingId,
    meetingTitle,
    meetingDate,
    meetingUrl,
    sourceVideoUrl,
    sourceSubtitlesUrl,
    speakers,
    contributions,
    skippedShortCount,
  };
}

// ---------- Official NotuBiz REST API v1.17 JSON Parsers (Cloudflare-free!) ----------

function toArray<T>(val: T | T[] | null | undefined): T[] {
  if (Array.isArray(val)) return val.filter((x) => x !== null && x !== undefined);
  if (val !== null && val !== undefined) return [val];
  return [];
}

function normalizeNotubizApiUrl(rawUrl: unknown): string {
  let s = String(rawUrl || "").trim();
  if (!s) return "";
  if (s.startsWith("//")) {
    s = `https:${s}`;
  } else if (/^(api|wowza\d*|assets)\.notubiz\.nl\//i.test(s) || /^[a-z0-9-]+\.(?:raadsinformatie|notubiz)\.nl\//i.test(s)) {
    s = `https://${s}`;
  } else if (/^http:\/\/(?:[a-z0-9-]+\.)?(?:notubiz|raadsinformatie)\.nl(?:\/|$)/i.test(s)) {
    s = s.replace(/^http:\/\//i, "https://");
  }
  try {
    return new URL(s).toString();
  } catch {
    return "";
  }
}

function extractSpeakerExcerptFromReportHtml(reportHtml: string, speakerDisplayName: string): string {
  const raw = String(reportHtml || "").trim();
  if (!raw) return "";
  try {
    const $ = cheerio.load(`<div id="r">${raw}</div>`);
    const normSpeaker = normalizeDutchPersonName(speakerDisplayName);
    const lastToken = getNameTokens(normSpeaker).slice(-1)[0] || "";
    const matchingParas: string[] = [];

    $("#r p, #r div").each((_i, el) => {
      const text = $(el).text().replace(/\s+/g, " ").trim();
      if (!text) return;
      if (lastToken && lastToken.length >= 3) {
        const prefix = text.slice(0, 80).toLowerCase();
        if (prefix.includes(lastToken)) {
          matchingParas.push(text);
        }
      }
    });

    if (matchingParas.length > 0) {
      return matchingParas.join("\n\n").slice(0, 900);
    }
    return $("#r").text().replace(/\s+/g, " ").trim().slice(0, 400);
  } catch {
    return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 400);
  }
}

/**
 * Merges `/organisations/{orgId}/parties` and `/organisations/{orgId}/speakers` JSON responses
 * from the official NotuBiz REST API into a deduplicated, sorted list of councilors/speakers.
 */
export function parseNotubizApiSpeakersAndParties(
  partiesJson: any,
  speakersJson: any,
  portalBaseUrl = "",
  configuredPartyName = "",
  localFractieleden: Array<{ id: string | number; name?: string }> = []
): DiscoveredNotubizSpeaker[] {
  const cleanPortalBase = String(portalBaseUrl || "").trim().replace(/\/+$/, "");
  const normConfigParty = normalizePartyName(configuredPartyName);

  const matchLocalFractielid = (displayName: string): string | undefined => {
    for (const fl of localFractieleden) {
      if (fl?.name && isSamePersonName(displayName, fl.name)) {
        return String(fl.id);
      }
    }
    return undefined;
  };

  // 1. Collect current party memberships from /parties (member "@attributes".id === person_id)
  const personToParty = new Map<
    string,
    { personId: string; name: string; partyName: string; partyActive: boolean }
  >();
  const nameToParty = new Map<string, string>();

  const partyContainers = toArray<any>(partiesJson?.parties);
  const allRawParties: any[] = [];
  for (const c of partyContainers) {
    if (c?.party !== undefined) {
      allRawParties.push(...toArray<any>(c.party));
    } else if (c?.name || c?.members) {
      allRawParties.push(c);
    }
  }

  for (const p of allRawParties) {
    const partyName = String(p?.name || "").replace(/\s+/g, " ").trim();
    const partyActive = Number(p?.["@attributes"]?.active ?? p?.active ?? 1) !== 0;
    const memberContainers = toArray<any>(p?.members);
    const members: any[] = [];
    for (const mc of memberContainers) {
      if (mc?.member !== undefined) {
        members.push(...toArray<any>(mc.member));
      } else if (mc?.fullname || mc?.lastname) {
        members.push(mc);
      }
    }

    for (const m of members) {
      const personId = String(m?.["@attributes"]?.id ?? m?.id ?? "").trim();
      const rawFull =
        String(m?.fullname || "").trim() ||
        [m?.firstname, m?.lastname_prefix, m?.lastname].filter(Boolean).join(" ");
      const displayName = formatSpeakerDisplayName(rawFull);
      if (!displayName) continue;

      if (partyName) {
        const normName = normalizeDutchPersonName(displayName);
        if (normName && (!nameToParty.has(normName) || partyActive)) {
          nameToParty.set(normName, partyName);
        }
      }

      if (personId) {
        const prev = personToParty.get(personId);
        if (!prev || (!prev.partyActive && partyActive)) {
          personToParty.set(personId, {
            personId,
            name: displayName,
            partyName,
            partyActive,
          });
        }
      }
    }
  }

  // 2. Index /speakers by person_id (keep the most recently modified active speaker record per person)
  interface SpeakerAgg {
    speakerId: string;
    personId: string;
    name: string;
    partyName: string;
    role: string;
    photoUrl?: string;
    active: boolean;
    lastModified: string;
  }

  const rawSpeakers = toArray<any>(speakersJson?.speakers?.speaker ?? speakersJson?.speakers);
  const speakerByPerson = new Map<string, SpeakerAgg>();

  for (const sp of rawSpeakers) {
    const attrs = sp?.["@attributes"] || {};
    const speakerId = String(attrs.id ?? sp?.id ?? "").trim();
    const personId = String(attrs.person_id ?? sp?.person_id ?? "").trim();
    const active = Number(attrs.active ?? sp?.active ?? 1) !== 0;
    const lastModified = String(attrs.last_modified ?? sp?.last_modified ?? "");
    const rawName = [sp?.firstname, sp?.lastname_prefix, sp?.lastname]
      .map((x) => String(x || "").trim())
      .filter(Boolean)
      .join(" ") || String(sp?.name || "").trim();
    const displayName = formatSpeakerDisplayName(rawName);
    if (!displayName || displayName.length < 2) continue;

    const rawParty =
      typeof sp?.party === "string"
        ? sp.party.trim()
        : String(sp?.party?.name || "").trim();
    const role = String(sp?.function || "").replace(/\s+/g, " ").trim() || "Raadslid";
    const photoUrl = normalizeNotubizApiUrl(sp?.photo) || undefined;

    const key = personId ? `pid:${personId}` : `name:${normalizeDutchPersonName(displayName)}`;
    const prev = speakerByPerson.get(key);

    const isBetter =
      !prev ||
      (active && !prev.active) ||
      (active === prev.active && lastModified > prev.lastModified) ||
      (active === prev.active && lastModified === prev.lastModified && Boolean(photoUrl) && !prev.photoUrl);

    if (isBetter) {
      speakerByPerson.set(key, {
        speakerId: speakerId || prev?.speakerId || "",
        personId: personId || prev?.personId || "",
        name: displayName,
        partyName: rawParty || prev?.partyName || "",
        role: role || prev?.role || "Raadslid",
        photoUrl: photoUrl || prev?.photoUrl,
        active,
        lastModified,
      });
    } else if (prev && !prev.photoUrl && photoUrl) {
      prev.photoUrl = photoUrl;
    }
  }

  // 3. Build final merged speaker list:
  //    Prefer active /parties members (current councilors/fractieleden), enriched with /speakers metadata.
  //    If /parties is empty for a municipality, fall back to active /speakers records.
  const results: DiscoveredNotubizSpeaker[] = [];
  const seenKeys = new Set<string>();

  const pushCandidate = (cand: {
    personId?: string;
    speakerId?: string;
    name: string;
    partyName: string;
    role: string;
    photoUrl?: string;
  }) => {
    const normName = normalizeDutchPersonName(cand.name);
    if (!normName) return;
    const dedupeKey = cand.personId ? `pid:${cand.personId}` : `name:${normName}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);

    const normParty = normalizePartyName(cand.partyName);
    const matchesConfiguredParty = Boolean(
      normConfigParty &&
        normParty &&
        (normParty === normConfigParty || normParty.includes(normConfigParty) || normConfigParty.includes(normParty))
    );

    const primaryId = cand.speakerId || cand.personId;
    const profileUrl =
      cleanPortalBase && cand.speakerId
        ? `${cleanPortalBase}/leden/lid/${encodeURIComponent(cand.speakerId)}/${encodeURIComponent(cand.name)}`
        : undefined;

    results.push({
      id: primaryId
        ? `nb-spk-${primaryId}`
        : `nb-spk-${crypto.createHash("sha256").update(normName).digest("hex").slice(0, 10)}`,
      name: cand.name,
      partyName: cand.partyName,
      role: cand.role || "Raadslid",
      notubizMemberId: cand.speakerId || undefined,
      notubizPersonId: cand.personId || undefined,
      notubizSpeakerId: cand.speakerId || undefined,
      profileUrl,
      photoUrl: cand.photoUrl,
      matchesConfiguredParty,
      suggestedFractielidId: matchLocalFractielid(cand.name),
    });
  };

  const hasActiveParties = Array.from(personToParty.values()).some((m) => m.partyActive);
  for (const pm of personToParty.values()) {
    if (hasActiveParties && !pm.partyActive) continue;
    const sp =
      speakerByPerson.get(`pid:${pm.personId}`) ||
      speakerByPerson.get(`name:${normalizeDutchPersonName(pm.name)}`);
    pushCandidate({
      personId: pm.personId,
      speakerId: sp?.speakerId,
      name: pm.name,
      partyName: pm.partyName || sp?.partyName || "",
      role: sp?.role || "Raadslid",
      photoUrl: sp?.photoUrl,
    });
  }

  // Also include active speakers whose party matches or if /parties returned nothing
  for (const sp of speakerByPerson.values()) {
    if (!sp.active) continue;
    const resolvedParty = sp.partyName || nameToParty.get(normalizeDutchPersonName(sp.name)) || "";
    const normP = normalizePartyName(resolvedParty);
    const matchesOwn = Boolean(
      normConfigParty && normP && (normP === normConfigParty || normP.includes(normConfigParty) || normConfigParty.includes(normP))
    );
    if (results.length === 0 || matchesOwn || (personToParty.size === 0 && resolvedParty)) {
      pushCandidate({
        personId: sp.personId || undefined,
        speakerId: sp.speakerId || undefined,
        name: sp.name,
        partyName: resolvedParty,
        role: sp.role,
        photoUrl: sp.photoUrl,
      });
    }
  }

  results.sort((a, b) => {
    if (a.matchesConfiguredParty !== b.matchesConfiguredParty) {
      return a.matchesConfiguredParty ? -1 : 1;
    }
    if (a.partyName !== b.partyName) {
      return a.partyName.localeCompare(b.partyName, "nl");
    }
    return a.name.localeCompare(b.name, "nl");
  });

  return results;
}

/**
 * Parses an official NotuBiz API event detail JSON (`/organisations/{orgId}/events/{meetingId}`)
 * combined with `/media?event_id={meetingId}` into structured speaking turns with exact start/end
 * offsets, HLS video stream URL, MP4 fallback download URL, and non-Cloudflare SRT subtitles URL.
 */
export function parseNotubizApiEventContributions(
  eventJson: any,
  mediaJson: any,
  trackedSpeakers: NotubizTrackedSpeaker[],
  options?: {
    meetingId?: string;
    minDurationSec?: number;
    portalBaseUrl?: string;
    configuredPartyName?: string;
  }
): ParsedNotubizMeetingResult {
  const ev = Array.isArray(eventJson?.event) ? eventJson.event[0] : eventJson?.event || eventJson || {};
  const minDurationSec = Math.max(0, Number(options?.minDurationSec ?? 15));
  const cleanPortalBase = String(options?.portalBaseUrl || "").trim().replace(/\/+$/, "");

  const meetingId = String(
    ev?.["@attributes"]?.id ?? ev?.id ?? options?.meetingId ?? ""
  ).trim();

  const rawStartDate = toArray<any>(ev?.start_dates?.start_date)[0]?.["@attributes"]?.date || "";
  const meetingTitle =
    String(ev?.title || "").replace(/\s+/g, " ").trim() || `Vergadering ${meetingId}`;
  const meetingDate =
    parseDutchDateToIso(String(rawStartDate)) ||
    parseDutchDateToIso(meetingTitle) ||
    new Date().toISOString().slice(0, 10);

  const meetingUrl =
    normalizeNotubizApiUrl(ev?.url) ||
    (cleanPortalBase && meetingId ? `${cleanPortalBase}/vergadering/${meetingId}` : "");

  // 1. Extract HLS stream (fast seeking on wowza1.notubiz.nl) + api.notubiz.nl MP4 download & SRT subtitles
  let hlsVideoUrl = "";
  const evVideos = toArray<any>(ev?.media?.video);
  for (const v of evVideos) {
    const streamer = normalizeNotubizApiUrl(v?.httpstreamer).replace(/\/+$/, "");
    const streamName = String(v?.httpstreamname || "").replace(/^\/+/, "");
    if (streamer && streamName) {
      hlsVideoUrl = `${streamer}/${streamName}`;
      break;
    }
  }

  let apiDownloadUrl = "";
  let apiSubtitlesUrl = "";
  const mediaItems = toArray<any>(mediaJson?.media);
  const chosenMedia =
    mediaItems.find((m) => String(m?.media_type || "").toLowerCase() === "video") || mediaItems[0];
  if (chosenMedia) {
    apiDownloadUrl = normalizeNotubizApiUrl(chosenMedia?.download_url);
    apiSubtitlesUrl = normalizeNotubizApiUrl(chosenMedia?.subtitles_url);
  }

  const sourceVideoUrl = hlsVideoUrl || apiDownloadUrl;
  const fallbackVideoUrl = hlsVideoUrl && apiDownloadUrl && apiDownloadUrl !== hlsVideoUrl ? apiDownloadUrl : undefined;
  const sourceSubtitlesUrl = apiSubtitlesUrl;

  // 2. Parse meeting speakers from `ev.speakers.speaker`
  const speakerMap = new Map<string, NotubizMeetingSpeakerInfo>();
  const speakers: NotubizMeetingSpeakerInfo[] = [];

  for (const sp of toArray<any>(ev?.speakers?.speaker)) {
    const speakerId = String(sp?.["@attributes"]?.id ?? sp?.id ?? "").trim();
    if (!speakerId) continue;

    const rawName =
      String(sp?.name || "").trim() ||
      [sp?.firstname, sp?.lastname_prefix, sp?.lastname]
        .map((x) => String(x || "").trim())
        .filter(Boolean)
        .join(" ");
    const displayName = formatSpeakerDisplayName(rawName);
    const partyName =
      typeof sp?.party === "string"
        ? sp.party.trim()
        : String(sp?.party?.name || "").replace(/\s+/g, " ").trim();
    const photoUrl = normalizeNotubizApiUrl(sp?.photo) || undefined;

    const info: NotubizMeetingSpeakerInfo = {
      speakerId,
      rawName,
      displayName,
      partyName,
      photoUrl,
    };
    speakerMap.set(speakerId, info);
    speakers.push(info);
  }

  // 3. Match meeting speaker IDs to configured trackedSpeakers
  const activeTracked = trackedSpeakers.filter((s) => s && s.enabled !== false);
  const matchedBySpeakerId = new Map<string, { tracked: NotubizTrackedSpeaker; info: NotubizMeetingSpeakerInfo }>();

  for (const info of speakers) {
    for (const tracked of activeTracked) {
      const idDirectMatch =
        (tracked.notubizSpeakerId && tracked.notubizSpeakerId === info.speakerId) ||
        (tracked.notubizMemberId && tracked.notubizMemberId === info.speakerId);
      const nameMatch =
        isSamePersonName(tracked.name, info.displayName) ||
        isSamePersonName(tracked.name, info.rawName);
      if (!idDirectMatch && !nameMatch) continue;

      if (!idDirectMatch && tracked.partyName && info.partyName) {
        const pA = normalizePartyName(tracked.partyName);
        const pB = normalizePartyName(info.partyName);
        if (pA && pB && !pA.includes(pB) && !pB.includes(pA)) {
          continue;
        }
      }

      matchedBySpeakerId.set(info.speakerId, { tracked, info });
      break;
    }
  }

  // 4. Recursively walk all agenda items & sub-agenda items to collect EVERY speaker_index
  //    globally so we can derive exact `endOffset` from the next speaker turn or agenda item end.
  interface FlatSpeakerTurn {
    speakerIndexId: string;
    speakerId: string;
    startTime: number;
    explicitEndTime: number | null;
    agendaItemId: string;
    agendaItemTitle: string;
    agendaEndOffset: number | null;
    reportHtml: string;
  }

  const allTurns: FlatSpeakerTurn[] = [];

  const walkAgendaItems = (items: any[]) => {
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const attrs = item["@attributes"] || {};
      const agendaItemId = String(attrs.id ?? item.id ?? "").trim();
      const rawTitle = String(item.title || "").replace(/\s+/g, " ").trim();
      const agendaItemTitle = cleanAgendaTitle(rawTitle) || "Raadsbijdrage";
      const agendaEndRaw = Number(attrs.end_offset);
      const agendaEndOffset = Number.isFinite(agendaEndRaw) && agendaEndRaw > 0 ? agendaEndRaw : null;
      const reportHtml = typeof item.report === "string" ? item.report : "";

      const siList = toArray<any>(item?.speaker_indexation?.speaker_index);
      for (const si of siList) {
        const siAttrs = si?.["@attributes"] || {};
        const speakerId = String(siAttrs.speaker_id ?? si?.speaker_id ?? "").trim();
        const startTime = Number(siAttrs.start_time ?? si?.start_time ?? siAttrs.start_offset);
        const rawEnd = Number(siAttrs.end_time ?? si?.end_time ?? siAttrs.end_offset);
        const explicitEndTime = Number.isFinite(rawEnd) && rawEnd > startTime ? rawEnd : null;
        const siId = String(siAttrs.id ?? si?.id ?? "").trim();

        if (!speakerId || !Number.isFinite(startTime) || startTime <= 0) continue;

        allTurns.push({
          speakerIndexId: siId || `${meetingId}-${speakerId}-${startTime}`,
          speakerId,
          startTime,
          explicitEndTime,
          agendaItemId,
          agendaItemTitle,
          agendaEndOffset,
          reportHtml: typeof si?.report === "string" && si.report.trim() ? si.report : reportHtml,
        });
      }

      if (item.sub_agenda?.agendaitem) {
        walkAgendaItems(toArray<any>(item.sub_agenda.agendaitem));
      }
    }
  };

  walkAgendaItems(toArray<any>(ev?.agenda?.agendaitem));

  // Sort globally by startTime so adjacent turns determine accurate end offsets
  allTurns.sort((a, b) => a.startTime - b.startTime);

  const contributions: NotubizMeetingContribution[] = [];
  let skippedShortCount = 0;

  for (let i = 0; i < allTurns.length; i++) {
    const turn = allTurns[i];
    const match = matchedBySpeakerId.get(turn.speakerId);
    if (!match) continue;

    let endOffset: number;
    if (turn.explicitEndTime !== null) {
      endOffset = turn.explicitEndTime;
    } else {
      // Find next turn strictly after turn.startTime
      let nextStart = Infinity;
      for (let j = i + 1; j < allTurns.length; j++) {
        if (allTurns[j].startTime > turn.startTime) {
          nextStart = allTurns[j].startTime;
          break;
        }
      }
      const agendaCap =
        turn.agendaEndOffset !== null && turn.agendaEndOffset > turn.startTime
          ? turn.agendaEndOffset
          : Infinity;
      const derived = Math.min(nextStart, agendaCap);
      endOffset = Number.isFinite(derived) ? derived : turn.startTime + 90;
    }

    // Clamp single turn duration to MAX_CLIP_DURATION_SEC
    if (endOffset - turn.startTime > MAX_CLIP_DURATION_SEC) {
      endOffset = turn.startTime + MAX_CLIP_DURATION_SEC;
    }

    const durationSec = Math.round(endOffset - turn.startTime);
    if (durationSec < minDurationSec) {
      skippedShortCount++;
      continue;
    }

    const transcriptExcerpt = extractSpeakerExcerptFromReportHtml(
      turn.reportHtml,
      match.info.displayName || match.tracked.name
    );

    contributions.push({
      speakerIndexId: turn.speakerIndexId,
      speakerId: turn.speakerId,
      speakerName: match.info.displayName || match.tracked.name,
      speakerParty: match.info.partyName || match.tracked.partyName || options?.configuredPartyName || "",
      matchedTrackedSpeakerId: match.tracked.id,
      fractielidId: match.tracked.fractielidId,
      meetingId,
      meetingTitle,
      meetingDate,
      meetingUrl,
      agendaItemId: turn.agendaItemId,
      agendaItemTitle: turn.agendaItemTitle,
      startOffset: turn.startTime,
      endOffset,
      durationSec,
      sourceVideoUrl,
      fallbackVideoUrl,
      sourceSubtitlesUrl,
      transcriptExcerpt,
    });
  }

  return {
    meetingId,
    meetingTitle,
    meetingDate,
    meetingUrl,
    sourceVideoUrl,
    fallbackVideoUrl,
    sourceSubtitlesUrl,
    speakers,
    contributions,
    skippedShortCount,
  };
}

// ---------- SRT -> Sliced WebVTT & SRT Parser ----------

function parseSrtTimestampToSeconds(ts: string): number | null {
  const m = String(ts || "")
    .trim()
    .match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  const sec = parseInt(m[3], 10);
  const ms = parseInt(m[4].padEnd(3, "0"), 10);
  return h * 3600 + min * 60 + sec + ms / 1000;
}

function formatSecondsToTimestamp(sec: number, separator: "." | ","): string {
  const clamped = Math.max(0, sec);
  const totalMs = Math.round(clamped * 1000);
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}${separator}${String(ms).padStart(3, "0")}`;
}

/**
 * Slices a full meeting `.srt` subtitle file down to `[clipStartSec, clipEndSec]`,
 * shifts all cue timestamps relative to `clipStartSec` (starting at `00:00:00.000`),
 * and outputs clean WebVTT (`.vtt`), sliced `.srt`, cue count, and plain transcript text.
 */
export function sliceSrtToVttAndSrt(
  rawSrt: string,
  clipStartSec: number,
  clipEndSec: number
): SlicedSubtitlesResult {
  const cleaned = String(rawSrt || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();

  if (!cleaned || clipEndSec <= clipStartSec) {
    return { vtt: "WEBVTT\n\n", srt: "", cueCount: 0, plainText: "" };
  }

  const blocks = cleaned.split(/\n{2,}/);
  const vttBlocks: string[] = ["WEBVTT", ""];
  const srtBlocks: string[] = [];
  const plainParts: string[] = [];
  let cueIndex = 0;

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length < 2) continue;

    // Locate the `HH:MM:SS,mmm --> HH:MM:SS,mmm` timing line (usually line 1, or line 0 if index omitted)
    const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeLineIdx === -1) continue;

    const timingParts = lines[timeLineIdx].split("-->");
    if (timingParts.length !== 2) continue;

    const cueStart = parseSrtTimestampToSeconds(timingParts[0].trim().split(/\s+/)[0]);
    const cueEnd = parseSrtTimestampToSeconds(timingParts[1].trim().split(/\s+/)[0]);
    if (cueStart === null || cueEnd === null) continue;

    // Keep cues overlapping [clipStartSec, clipEndSec]
    if (cueEnd <= clipStartSec || cueStart >= clipEndSec) continue;

    const shiftedStart = Math.max(0, cueStart - clipStartSec);
    const shiftedEnd = Math.max(shiftedStart + 0.2, Math.min(clipEndSec, cueEnd) - clipStartSec);

    const textLines = lines
      .slice(timeLineIdx + 1)
      .map((l) => l.replace(/<[^>]+>/g, "").trim())
      .filter(Boolean);
    if (textLines.length === 0) continue;

    cueIndex++;
    vttBlocks.push(
      `${formatSecondsToTimestamp(shiftedStart, ".")} --> ${formatSecondsToTimestamp(shiftedEnd, ".")}\n${textLines.join("\n")}\n`
    );
    srtBlocks.push(
      `${cueIndex}\n${formatSecondsToTimestamp(shiftedStart, ",")} --> ${formatSecondsToTimestamp(shiftedEnd, ",")}\n${textLines.join("\n")}`
    );
    plainParts.push(textLines.join(" "));
  }

  return {
    vtt: vttBlocks.join("\n"),
    srt: srtBlocks.join("\n\n") + (srtBlocks.length > 0 ? "\n" : ""),
    cueCount: cueIndex,
    plainText: plainParts.join(" ").replace(/\s+/g, " ").trim(),
  };
}

// ---------- Persistence Helpers (SQLite KV) ----------

export function getPendingNotubizClips(options?: { includeAll?: boolean }): PendingNotubizClip[] {
  const raw = getKvValue<PendingNotubizClip[]>(PENDING_CLIPS_KV_KEY);
  const list = Array.isArray(raw) ? raw : [];
  if (options?.includeAll) {
    return list;
  }
  return list
    .filter((c) => c && c.status === "pending")
    .sort((a, b) => {
      const dateCmp = String(b.meetingDate || "").localeCompare(String(a.meetingDate || ""));
      if (dateCmp !== 0) return dateCmp;
      return (b.startOffset || 0) - (a.startOffset || 0);
    });
}

function savePendingNotubizClips(clips: PendingNotubizClip[]): void {
  setKvValue(PENDING_CLIPS_KV_KEY, clips);
  persistSqlite();
}

function getDismissedSpeakerIndexIds(): Set<string> {
  const raw = getKvValue<string[]>(DISMISSED_SI_KV_KEY);
  return new Set(Array.isArray(raw) ? raw.map(String) : []);
}

function addDismissedSpeakerIndexId(siId: string): void {
  const set = getDismissedSpeakerIndexIds();
  set.add(String(siId));
  setKvValue(DISMISSED_SI_KV_KEY, Array.from(set).slice(-5000));
  persistSqlite();
}

// ---------- Upload Directory & Safe File Helpers ----------

function getVideosUploadDir(): string {
  const dir = path.resolve(process.cwd(), "public", "uploads", "videos");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function mirrorVideoAssetToDist(publicFilePath: string): void {
  try {
    const publicVideosRoot = path.resolve(process.cwd(), "public", "uploads", "videos");
    const resolvedSrc = path.resolve(publicFilePath);
    if (!resolvedSrc.startsWith(publicVideosRoot + path.sep)) return;
    if (!fs.existsSync(resolvedSrc)) return;

    const relName = path.basename(resolvedSrc);
    const distVideosRoot = path.resolve(process.cwd(), "dist", "uploads", "videos");
    if (!fs.existsSync(distVideosRoot)) {
      fs.mkdirSync(distVideosRoot, { recursive: true });
    }
    const distDest = path.resolve(distVideosRoot, relName);
    if (!distDest.startsWith(distVideosRoot + path.sep)) return;
    fs.copyFileSync(resolvedSrc, distDest);
  } catch {
    // Non-fatal in dev mode when dist/ isn't mounted
  }
}

function safeRemoveLocalVideoAsset(relUrl?: string): void {
  if (!relUrl || !relUrl.startsWith("/uploads/videos/")) return;
  const baseName = path.basename(relUrl);
  if (!/^[a-zA-Z0-9._-]+$/.test(baseName)) return;

  for (const rootDir of [
    path.resolve(process.cwd(), "public", "uploads", "videos"),
    path.resolve(process.cwd(), "dist", "uploads", "videos"),
  ]) {
    const candidate = path.resolve(rootDir, baseName);
    if (candidate.startsWith(rootDir + path.sep) && fs.existsSync(candidate)) {
      try {
        fs.unlinkSync(candidate);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function suggestWijkSlugForText(text: string): string {
  try {
    const db = getDbFromSqlite();
    const wijken: Array<{ slug: string; naam?: string; keywords?: string[] }> = Array.isArray(db?.wijken)
      ? db.wijken
      : [];
    const hay = String(text || "").toLowerCase();
    if (!hay || wijken.length === 0) return "";
    for (const w of wijken) {
      const terms = [
        String(w.naam || "").toLowerCase(),
        ...(Array.isArray(w.keywords) ? w.keywords.map((k) => String(k || "").toLowerCase()) : []),
      ].filter((t) => t.length >= 4);
      for (const term of terms) {
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (new RegExp(`\\b${escaped}\\b`, "i").test(hay)) {
          return w.slug;
        }
      }
    }
  } catch {
    // ignore
  }
  return "";
}

// ---------- FFmpeg Safe Clipping Engine ----------

function escapeFfmpegSubtitlesPath(absPath: string): string {
  // Escape characters meaningful to FFmpeg's libass filtergraph syntax
  return absPath
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'");
}

/**
 * Clips `[clipStartSec, clipEndSec]` from an official NotuBiz MP4 URL using `ffmpeg` (`execFile`, shell: false),
 * slices the matching `.srt` into a `.vtt` CC track (and embeds soft `mov_text` subs or burns in CC when requested).
 */
export async function clipNotubizContributionWithFfmpeg(params: {
  clipId: string;
  sourceVideoUrl: string;
  fallbackVideoUrl?: string;
  sourceSubtitlesUrl?: string;
  clipStartSec: number;
  clipEndSec: number;
  burnSubtitles?: boolean;
  cachedRawSrt?: string | null;
}): Promise<{
  localVideoUrl: string;
  subtitleUrl: string;
  subtitleCueCount: number;
  subtitlesPlainText: string;
  burnedSubtitles: boolean;
  clipError: string | null;
}> {
  const safeId = String(params.clipId || "")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 64);
  if (!safeId) {
    throw new Error("Ongeldig clip-ID.");
  }

  const startSec = Math.max(0, Math.floor(Number(params.clipStartSec) || 0));
  const rawEndSec = Math.floor(Number(params.clipEndSec) || 0);
  const durationSec = Math.min(MAX_CLIP_DURATION_SEC, Math.max(1, rawEndSec - startSec));
  const endSec = startSec + durationSec;

  // Validate primary + optional fallback source video URLs against SSRF / official domain allowlist
  const rawCandidates = [params.sourceVideoUrl, params.fallbackVideoUrl]
    .map((u) => String(u || "").trim())
    .filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

  if (rawCandidates.length === 0 || !isAllowedOfficialUrl(rawCandidates[0])) {
    throw new Error("Video-URL valt buiten de toegestane officiële NotuBiz-domeinen.");
  }

  const validatedVideoUrls: string[] = [];
  for (const cand of rawCandidates) {
    if (!isAllowedOfficialUrl(cand)) {
      if (validatedVideoUrls.length === 0) {
        throw new Error("Video-URL valt buiten de toegestane officiële NotuBiz-domeinen.");
      }
      continue;
    }
    const parsedVideoUrl = new URL(cand);
    const dnsCheck = await resolveAndValidateHostIp(parsedVideoUrl.hostname, { allowPrivate: false });
    if (!dnsCheck.ok) {
      if (validatedVideoUrls.length === 0 && rawCandidates.length === 1) {
        throw new Error(`Video-host geblokkeerd door beveiligingscontrole: ${dnsCheck.reason}`);
      }
      continue;
    }
    validatedVideoUrls.push(cand);
  }

  if (validatedVideoUrls.length === 0) {
    throw new Error("Geen veilige officiële NotuBiz-videobron bereikbaar.");
  }

  const videosDir = getVideosUploadDir();
  const baseStamp = `notubiz-${safeId}-${Date.now()}`;
  const mp4Filename = `${baseStamp}.mp4`;
  const vttFilename = `${baseStamp}.vtt`;
  const tmpSrtFilename = `${baseStamp}.tmp.srt`;

  const mp4Path = path.resolve(videosDir, mp4Filename);
  const vttPath = path.resolve(videosDir, vttFilename);
  const tmpSrtPath = path.resolve(videosDir, tmpSrtFilename);

  if (
    !mp4Path.startsWith(videosDir + path.sep) ||
    !vttPath.startsWith(videosDir + path.sep) ||
    !tmpSrtPath.startsWith(videosDir + path.sep)
  ) {
    throw new Error("Ongeldig doelpad voor videoclip.");
  }

  // 1. Fetch & slice SRT subtitles (if available)
  let rawSrt = params.cachedRawSrt ?? null;
  if (rawSrt === null && params.sourceSubtitlesUrl && isAllowedOfficialUrl(params.sourceSubtitlesUrl)) {
    try {
      const srtRes = await safeFetchText(params.sourceSubtitlesUrl, {
        timeoutMs: 15_000,
        maxBytes: 6 * 1024 * 1024,
      });
      if (srtRes?.text) {
        rawSrt = srtRes.text;
      }
    } catch {
      rawSrt = null;
    }
  }

  let subtitleUrl = "";
  let subtitleCueCount = 0;
  let subtitlesPlainText = "";
  let hasSlicedSrtOnDisk = false;

  if (rawSrt) {
    const sliced = sliceSrtToVttAndSrt(rawSrt, startSec, endSec);
    subtitleCueCount = sliced.cueCount;
    subtitlesPlainText = sliced.plainText;
    if (sliced.cueCount > 0) {
      fs.writeFileSync(vttPath, sliced.vtt, "utf-8");
      mirrorVideoAssetToDist(vttPath);
      subtitleUrl = `/uploads/videos/${vttFilename}`;

      fs.writeFileSync(tmpSrtPath, sliced.srt, "utf-8");
      hasSlicedSrtOnDisk = true;
    }
  }

  // 2. Run ffmpeg with fast seeking (`-ss` BEFORE `-i`) and shell: false; retry on fallback URL if HLS fails
  const burnRequested = Boolean(params.burnSubtitles && hasSlicedSrtOnDisk);
  let burnedSubtitles = false;
  let clipError: string | null = null;
  let localVideoUrl = "";

  try {
    let lastErr: any = null;

    for (const activeVideoUrl of validatedVideoUrls) {
      const isHls = /\.m3u8(?:$|\?)/i.test(activeVideoUrl);
      const commonInputArgs = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-user_agent",
        "Mozilla/5.0 (compatible; LokalePartijPlatform-NotuBizClipper/1.0)",
        "-ss",
        String(startSec),
        "-i",
        activeVideoUrl,
      ];
      const audioCopyBsfArgs = isHls ? ["-bsf:a", "aac_adtstoasc"] : [];

      try {
        if (burnRequested) {
          const escapedSrt = escapeFfmpegSubtitlesPath(tmpSrtPath);
          const burnArgs = [
            ...commonInputArgs,
            "-t",
            String(durationSec),
            "-vf",
            `subtitles='${escapedSrt}':force_style='FontName=DejaVu Sans,FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H80000000,BorderStyle=3,Outline=1,Shadow=0,MarginV=22'`,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            mp4Path,
          ];
          await execFileAsync("ffmpeg", burnArgs, {
            timeout: 180_000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
          });
          burnedSubtitles = true;
        } else if (hasSlicedSrtOnDisk) {
          const softSubArgs = [
            ...commonInputArgs,
            "-i",
            tmpSrtPath,
            "-t",
            String(durationSec),
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-map",
            "1:0",
            "-c:v",
            "copy",
            "-c:a",
            "copy",
            ...audioCopyBsfArgs,
            "-c:s",
            "mov_text",
            "-metadata:s:s:0",
            "language=nld",
            "-movflags",
            "+faststart",
            mp4Path,
          ];
          try {
            await execFileAsync("ffmpeg", softSubArgs, {
              timeout: 120_000,
              maxBuffer: 4 * 1024 * 1024,
              windowsHide: true,
            });
          } catch {
            // Fallback: clean stream-copy without embedded mov_text (WebVTT track is already saved separately)
            const plainCopyArgs = [
              ...commonInputArgs,
              "-t",
              String(durationSec),
              "-c:v",
              "copy",
              "-c:a",
              "copy",
              ...audioCopyBsfArgs,
              "-movflags",
              "+faststart",
              mp4Path,
            ];
            await execFileAsync("ffmpeg", plainCopyArgs, {
              timeout: 120_000,
              maxBuffer: 4 * 1024 * 1024,
              windowsHide: true,
            });
          }
        } else {
          const copyArgs = [
            ...commonInputArgs,
            "-t",
            String(durationSec),
            "-c:v",
            "copy",
            "-c:a",
            "copy",
            ...audioCopyBsfArgs,
            "-movflags",
            "+faststart",
            mp4Path,
          ];
          await execFileAsync("ffmpeg", copyArgs, {
            timeout: 120_000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
          });
        }

        if (fs.existsSync(mp4Path) && fs.statSync(mp4Path).size > 4096) {
          mirrorVideoAssetToDist(mp4Path);
          localVideoUrl = `/uploads/videos/${mp4Filename}`;
          lastErr = null;
          break;
        }
      } catch (err: any) {
        lastErr = err;
        if (fs.existsSync(mp4Path)) {
          try {
            fs.unlinkSync(mp4Path);
          } catch {
            // ignore
          }
        }
      }
    }

    if (!localVideoUrl) {
      clipError = lastErr
        ? `Kon clip nog niet lokaal knippen (${lastErr?.code || lastErr?.message || "ffmpeg fout"}). Gebruik 'Opnieuw knippen' zodra de NotuBiz-stream bereikbaar is.`
        : "Geknipte videobestand was leeg; u kunt via 'Opnieuw knippen' een nieuwe poging doen.";
    }
  } finally {
    if (fs.existsSync(tmpSrtPath)) {
      try {
        fs.unlinkSync(tmpSrtPath);
      } catch {
        // ignore
      }
    }
  }

  return {
    localVideoUrl,
    subtitleUrl,
    subtitleCueCount,
    subtitlesPlainText,
    burnedSubtitles,
    clipError,
  };
}

// ---------- Official NotuBiz API Fetch Helpers ----------

async function fetchNotubizApiJson(url: string, timeoutMs = 15_000): Promise<any | null> {
  if (!isAllowedOfficialUrl(url)) return null;
  const res = await safeFetchText(url, {
    timeoutMs,
    maxBytes: 6 * 1024 * 1024,
    headers: { Accept: "application/json" },
  });
  if (!res?.text) return null;
  try {
    return JSON.parse(res.text);
  } catch {
    return null;
  }
}

async function resolveNotubizOrganisationContext(options?: {
  organisationId?: string;
  municipalityName?: string;
  portalUrl?: string;
}): Promise<{ organisationId: string; portalUrl: string }> {
  const settings = getEffectivePartySettings();
  let organisationId = String(options?.organisationId || settings.notubizOrganisationId || "").trim();
  let portalUrl = String(options?.portalUrl || settings.notubizPortalUrl || "").trim().replace(/\/+$/, "");

  if (!organisationId) {
    let hint = String(
      options?.municipalityName || settings.notubizMunicipalityName || settings.municipalityName || ""
    ).trim();
    if (!hint && portalUrl) {
      try {
        const host = new URL(portalUrl).hostname;
        const sub = host.split(".")[0];
        if (sub && sub !== "www" && sub !== "api") {
          hint = sub;
        }
      } catch {
        // ignore
      }
    }
    if (hint) {
      try {
        const discovered = await discoverNotubizOrganisation(hint);
        if (discovered?.found?.id) {
          organisationId = String(discovered.found.id).trim();
          if (!portalUrl && discovered.found.portalUrl) {
            portalUrl = String(discovered.found.portalUrl).trim().replace(/\/+$/, "");
          }
        }
      } catch {
        // non-fatal
      }
    }
  }

  return { organisationId, portalUrl };
}

// ---------- Speaker Discovery via Official NotuBiz API (with HTML fallback) ----------

export async function discoverNotubizPortalSpeakers(options?: {
  organisationId?: string;
  municipalityName?: string;
  portalUrl?: string;
  partyName?: string;
  localFractieleden?: Array<{ id: string | number; name?: string }>;
}): Promise<{
  organisationId: string;
  portalUrl: string;
  speakers: DiscoveredNotubizSpeaker[];
  matchedPartyCount: number;
}> {
  const settings = getEffectivePartySettings();
  const partyName = (options?.partyName || settings.partyName || "").trim();
  const { organisationId, portalUrl } = await resolveNotubizOrganisationContext(options);

  if (!organisationId && (!portalUrl || !isAllowedOfficialUrl(portalUrl))) {
    throw new Error(
      "Vul eerst een NotuBiz Organisatie-ID of geldige officiële NotuBiz Portaal-URL in (bijv. Organisatie-ID 572 of https://hoogeveen.raadsinformatie.nl)."
    );
  }

  const db = getDbFromSqlite();
  const localFractieleden =
    options?.localFractieleden || (Array.isArray(db?.fractieleden) ? db.fractieleden : []);

  let speakers: DiscoveredNotubizSpeaker[] = [];

  // 1. Primary path: official NotuBiz REST API v1.17 (zero Cloudflare blocks, works for all municipalities)
  if (organisationId && /^\d+$/.test(organisationId)) {
    const partiesUrl = `${NOTUBIZ_API_BASE}/organisations/${encodeURIComponent(organisationId)}/parties?format=json&version=${NOTUBIZ_API_VERSION}`;
    const speakersUrl = `${NOTUBIZ_API_BASE}/organisations/${encodeURIComponent(organisationId)}/speakers?format=json&version=${NOTUBIZ_API_VERSION}`;
    const [partiesJson, speakersJson] = await Promise.all([
      fetchNotubizApiJson(partiesUrl, 15_000),
      fetchNotubizApiJson(speakersUrl, 20_000),
    ]);

    if (partiesJson || speakersJson) {
      speakers = parseNotubizApiSpeakersAndParties(
        partiesJson,
        speakersJson,
        portalUrl,
        partyName,
        localFractieleden
      );
    }
  }

  // 2. Fallback path: HTML `/leden` page (for older portals not blocked by Cloudflare)
  if (speakers.length === 0 && portalUrl && isAllowedOfficialUrl(portalUrl)) {
    const ledenUrls = [`${portalUrl}/leden`, `${portalUrl}/organisatie/leden`];
    for (const candidateUrl of ledenUrls) {
      if (!isAllowedOfficialUrl(candidateUrl)) continue;
      const res = await safeFetchText(candidateUrl, { timeoutMs: 15_000 });
      if (res?.text && res.text.includes("/leden/lid/")) {
        speakers = parseNotubizMemberListHtml(res.text, portalUrl, partyName, localFractieleden);
        if (speakers.length > 0) break;
      }
    }
  }

  return {
    organisationId,
    portalUrl,
    speakers,
    matchedPartyCount: speakers.filter((s) => s.matchesConfiguredParty).length,
  };
}

// ---------- Background Sync Job Manager ----------

let clipSyncState: NotubizClipSyncStatus = {
  isRunning: false,
  cancelRequested: false,
  totalSpeakers: 0,
  processedSpeakers: 0,
  totalMeetingsFound: 0,
  processedMeetings: 0,
  turnsFound: 0,
  clipsCreated: 0,
  clipsSkippedShort: 0,
  clipsSkippedExisting: 0,
  clipsFailed: 0,
  pendingCount: 0,
  currentAction: "Gereed",
  logs: [],
  startedAt: null,
  completedAt: null,
  error: null,
};

function appendClipLog(message: string, level: NotubizClipSyncLog["level"] = "info"): void {
  clipSyncState.logs = [
    ...clipSyncState.logs.slice(-79),
    { timestamp: new Date().toISOString(), message, level },
  ];
}

export function getNotubizClipSyncStatus(): NotubizClipSyncStatus {
  const pendingCount = getPendingNotubizClips().length;
  return {
    ...clipSyncState,
    pendingCount,
    logs: [...clipSyncState.logs],
  };
}

export function cancelNotubizClipSync(): NotubizClipSyncStatus {
  if (clipSyncState.isRunning) {
    clipSyncState.cancelRequested = true;
    clipSyncState.currentAction = "Stoppen aangevraagd...";
    appendClipLog("Synchronisatie wordt na de huidige stap gestopt.", "warn");
  }
  return getNotubizClipSyncStatus();
}

export interface StartNotubizClipSyncOptions {
  maxMeetings?: number;
  maxClipsPerRun?: number;
  includeHistorical?: boolean;
  onlySpeakerIds?: string[];
  burnSubtitles?: boolean;
  minDurationSec?: number;
}

/**
 * Starts an asynchronous background scan of historical (member profile `ul#speaking`) and recent
 * NotuBiz meetings, clipping every speaking contribution by configured fraction speakers with CC subtitles
 * into the "Nog in te stellen" queue in `/admin`.
 */
export function startNotubizClipSync(options?: StartNotubizClipSyncOptions): {
  started: boolean;
  message: string;
  status: NotubizClipSyncStatus;
} {
  if (clipSyncState.isRunning) {
    return {
      started: false,
      message: "Er loopt al een NotuBiz bijdragen-scan.",
      status: getNotubizClipSyncStatus(),
    };
  }

  const settings = getEffectivePartySettings();
  const portalUrl = (settings.notubizPortalUrl || "").trim().replace(/\/+$/, "");
  const orgId = (settings.notubizOrganisationId || "").trim();
  if (!orgId && (!portalUrl || !isAllowedOfficialUrl(portalUrl))) {
    return {
      started: false,
      message: "Configureer eerst een NotuBiz Organisatie-ID of geldige Portaal-URL in Partij-instellingen.",
      status: getNotubizClipSyncStatus(),
    };
  }

  const allTracked = (settings.notubizTrackedSpeakers || []).filter((s) => s.enabled !== false);
  const onlySet =
    Array.isArray(options?.onlySpeakerIds) && options.onlySpeakerIds.length > 0
      ? new Set(options.onlySpeakerIds.map(String))
      : null;
  const targetSpeakers = onlySet ? allTracked.filter((s) => onlySet.has(s.id)) : allTracked;

  if (targetSpeakers.length === 0) {
    return {
      started: false,
      message: "Selecteer eerst minimaal één inspreker van uw fractie in Partij-instellingen → Raadsstukken.",
      status: getNotubizClipSyncStatus(),
    };
  }

  clipSyncState = {
    isRunning: true,
    cancelRequested: false,
    totalSpeakers: targetSpeakers.length,
    processedSpeakers: 0,
    totalMeetingsFound: 0,
    processedMeetings: 0,
    turnsFound: 0,
    clipsCreated: 0,
    clipsSkippedShort: 0,
    clipsSkippedExisting: 0,
    clipsFailed: 0,
    pendingCount: getPendingNotubizClips().length,
    currentAction: `Start scannen voor ${targetSpeakers.length} inspreker(s)...`,
    logs: [],
    startedAt: new Date().toISOString(),
    completedAt: null,
    error: null,
  };

  void runNotubizClipSyncWorker(targetSpeakers, portalUrl, settings, options || {});

  return {
    started: true,
    message: `NotuBiz bijdragen-scan gestart voor ${targetSpeakers.length} inspreker(s).`,
    status: getNotubizClipSyncStatus(),
  };
}

async function runNotubizClipSyncWorker(
  targetSpeakers: NotubizTrackedSpeaker[],
  initialPortalUrl: string,
  settings: ReturnType<typeof getEffectivePartySettings>,
  options: StartNotubizClipSyncOptions
): Promise<void> {
  const includeHistorical = options.includeHistorical !== false;
  const maxMeetings = Math.max(1, Math.min(60, Number(options.maxMeetings ?? 20)));
  const maxClipsPerRun = Math.max(1, Math.min(40, Number(options.maxClipsPerRun ?? 15)));
  const minDurationSec = Math.max(3, Number(options.minDurationSec ?? settings.notubizClipMinDurationSec ?? 15));
  const burnSubtitles =
    options.burnSubtitles !== undefined ? Boolean(options.burnSubtitles) : Boolean(settings.notubizClipBurnSubtitles);

  try {
    const resolvedCtx = await resolveNotubizOrganisationContext({
      organisationId: settings.notubizOrganisationId,
      municipalityName: settings.notubizMunicipalityName || settings.municipalityName,
      portalUrl: initialPortalUrl,
    });
    const orgId = resolvedCtx.organisationId;
    const portalUrl = resolvedCtx.portalUrl || initialPortalUrl;

    appendClipLog(
      `Scan gestart via NotuBiz API${orgId ? ` (organisatie #${orgId})` : ""} voor: ${targetSpeakers.map((s) => s.name).join(", ")} (min. ${minDurationSec}s).`,
      "info"
    );

    const meetingMap = new Map<string, { url: string; title: string; date: string }>();
    const todayIso = new Date().toISOString().slice(0, 10);

    // 1a. Primary source: official NotuBiz Events API (+ expanding parallel assemblies)
    if (orgId && /^\d+$/.test(orgId)) {
      const lookbackDays = includeHistorical ? 420 : 120;
      const fromDate = new Date(Date.now() - lookbackDays * 86_400_000).toISOString().slice(0, 10);
      const eventsUrl = `${NOTUBIZ_API_BASE}/events?organisation_id=${encodeURIComponent(orgId)}&date_from=${encodeURIComponent(`${fromDate} 00:00:00`)}&date_to=${encodeURIComponent(`${todayIso} 23:59:59`)}&format=json&version=${NOTUBIZ_API_VERSION}`;

      clipSyncState.currentAction = "Vergaderingen ophalen via officiële NotuBiz API...";
      const eventsJson = await fetchNotubizApiJson(eventsUrl, 20_000);
      const rawEvents = toArray<any>(eventsJson?.events);

      // Sort newest events first so we only expand the assemblies we actually need
      const sortedEvents = rawEvents
        .filter((ev) => !ev?.canceled && !ev?.inactive && (!ev?.permission_group || ev.permission_group === "public"))
        .map((ev) => {
          const startDateRaw = String(ev?.plannings?.[0]?.start_date || "");
          const dateIso = parseDutchDateToIso(startDateRaw);
          const titleAttr = Array.isArray(ev?.attributes)
            ? ev.attributes.find((a: any) => Number(a?.id) === 1)?.value
            : "";
          return {
            id: String(ev?.id || "").trim(),
            type: String(ev?.type || "meeting").toLowerCase(),
            title: String(titleAttr || `Vergadering ${ev?.id || ""}`).trim(),
            date: dateIso,
          };
        })
        .filter((ev) => Boolean(ev.id) && (!ev.date || ev.date <= todayIso))
        .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));

      for (const ev of sortedEvents) {
        if (clipSyncState.cancelRequested) break;
        if (meetingMap.size >= maxMeetings * 2) break;

        if (ev.type === "assembly") {
          const assemblyUrl = `${NOTUBIZ_API_BASE}/events/assemblies/${encodeURIComponent(ev.id)}?format=json&version=${NOTUBIZ_API_VERSION}`;
          const asmJson = await fetchNotubizApiJson(assemblyUrl, 15_000);
          const subMeetings = toArray<any>(asmJson?.assembly?.meetings);
          for (const sub of subMeetings) {
            const subId = String(sub?.id || "").trim();
            if (!subId || meetingMap.has(subId)) continue;
            const subDate = parseDutchDateToIso(String(sub?.plannings?.[0]?.start_date || "")) || ev.date;
            meetingMap.set(subId, {
              url: portalUrl ? `${portalUrl}/vergadering/${subId}` : "",
              title: ev.title,
              date: subDate,
            });
          }
        } else if (!meetingMap.has(ev.id)) {
          meetingMap.set(ev.id, {
            url: portalUrl ? `${portalUrl}/vergadering/${ev.id}` : "",
            title: ev.title,
            date: ev.date,
          });
        }
      }

      appendClipLog(
        `${meetingMap.size} publieke vergadering(en) gevonden via de NotuBiz API (${fromDate} t/m ${todayIso}).`,
        "info"
      );
    }

    clipSyncState.processedSpeakers = targetSpeakers.length;

    // 1b. Also merge any historical NotuBiz meeting IDs already stored in db.councilAgendaTopics
    try {
      const db = getDbFromSqlite();
      const topics: any[] = Array.isArray(db?.councilAgendaTopics) ? db.councilAgendaTopics : [];
      for (const t of topics) {
        const rawUrl = String(t?.sourceUrl || t?.meetingUrl || "").trim();
        const mMatch = rawUrl.match(/\/vergadering\/(\d+)/i);
        if (!mMatch) continue;
        const meetingId = mMatch[1];
        const mDate = parseDutchDateToIso(String(t?.meetingDate || ""));
        if (mDate && mDate > todayIso) continue;
        if (!meetingMap.has(meetingId)) {
          meetingMap.set(meetingId, {
            url: rawUrl,
            title: String(t?.meetingTitle || `Vergadering ${meetingId}`),
            date: mDate,
          });
        }
      }
    } catch {
      // non-fatal
    }

    // Sort newest meetings first & cap to maxMeetings
    const meetingsToScan = Array.from(meetingMap.entries())
      .map(([meetingId, meta]) => ({ meetingId, ...meta }))
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
      .slice(0, maxMeetings);

    clipSyncState.totalMeetingsFound = meetingsToScan.length;

    if (meetingsToScan.length === 0) {
      appendClipLog(
        "Geen NotuBiz-vergaderingen gevonden om te scannen. Controleer uw NotuBiz Organisatie-ID of voer eerst een raadsstukken-sync uit.",
        "warn"
      );
      clipSyncState.currentAction = "Voltooid — geen vergaderingen gevonden";
      clipSyncState.completedAt = new Date().toISOString();
      clipSyncState.isRunning = false;
      return;
    }

    const existingClips = getPendingNotubizClips({ includeAll: true });
    const existingSiIds = new Set(existingClips.map((c) => String(c.speakerIndexId)));
    const dismissedSiIds = getDismissedSpeakerIndexIds();

    // 2. Inspect each meeting via official NotuBiz API (events + media), fetch SRT once per meeting, and clip!
    for (const meeting of meetingsToScan) {
      if (clipSyncState.cancelRequested) break;
      if (clipSyncState.clipsCreated >= maxClipsPerRun) {
        appendClipLog(`Maximum van ${maxClipsPerRun} nieuwe clips per scan bereikt. Start gerust opnieuw voor oudere bijdragen.`, "info");
        break;
      }

      clipSyncState.currentAction = `Vergadering analyseren: ${meeting.title} (${meeting.date || meeting.meetingId})...`;
      try {
        let parsed: ParsedNotubizMeetingResult | null = null;

        if (orgId && /^\d+$/.test(orgId)) {
          const eventDetailUrl = `${NOTUBIZ_API_BASE}/organisations/${encodeURIComponent(orgId)}/events/${encodeURIComponent(meeting.meetingId)}?format=json&version=${NOTUBIZ_API_VERSION}`;
          const mediaDetailUrl = `${NOTUBIZ_API_BASE}/media?event_id=${encodeURIComponent(meeting.meetingId)}&format=json&version=${NOTUBIZ_API_VERSION}`;
          const [eventJson, mediaJson] = await Promise.all([
            fetchNotubizApiJson(eventDetailUrl, 20_000),
            fetchNotubizApiJson(mediaDetailUrl, 15_000),
          ]);
          if (eventJson) {
            parsed = parseNotubizApiEventContributions(eventJson, mediaJson, targetSpeakers, {
              meetingId: meeting.meetingId,
              minDurationSec,
              portalBaseUrl: portalUrl,
              configuredPartyName: settings.partyName,
            });
          }
        }

        // Fallback to HTML scraping only if official API returned nothing
        if (!parsed && meeting.url && isAllowedOfficialUrl(meeting.url)) {
          const meetingRes = await safeFetchText(meeting.url, { timeoutMs: 20_000 });
          if (meetingRes?.text) {
            parsed = parseNotubizMeetingContributionsHtml(
              meetingRes.text,
              meeting.url,
              targetSpeakers,
              {
                minDurationSec,
                portalBaseUrl: portalUrl,
                configuredPartyName: settings.partyName,
              }
            );
          }
        }

        if (!parsed) {
          appendClipLog(`Vergadering ${meeting.meetingId} niet bereikbaar via NotuBiz API.`, "warn");
          clipSyncState.processedMeetings++;
          continue;
        }

        clipSyncState.clipsSkippedShort += parsed.skippedShortCount;
        clipSyncState.turnsFound += parsed.contributions.length;

        if (parsed.contributions.length === 0) {
          clipSyncState.processedMeetings++;
          continue;
        }

        if (!parsed.sourceVideoUrl) {
          appendClipLog(
            `${parsed.meetingTitle} (${parsed.meetingDate}): ${parsed.contributions.length} spreekmoment(en) gevonden, maar nog geen video-opname beschikbaar.`,
            "warn"
          );
          clipSyncState.processedMeetings++;
          continue;
        }

        appendClipLog(
          `${parsed.meetingTitle} (${parsed.meetingDate}): ${parsed.contributions.length} spreekbijdrage(n) gevonden.`,
          "info"
        );

        // Fetch full meeting SRT once from api.notubiz.nl/media/subtitles and reuse across all turns
        let cachedRawSrt: string | null = null;
        if (parsed.sourceSubtitlesUrl && isAllowedOfficialUrl(parsed.sourceSubtitlesUrl)) {
          try {
            const srtRes = await safeFetchText(parsed.sourceSubtitlesUrl, {
              timeoutMs: 15_000,
              maxBytes: 6 * 1024 * 1024,
            });
            cachedRawSrt = srtRes?.text || null;
          } catch {
            cachedRawSrt = null;
          }
        }

        for (const turn of parsed.contributions) {
          if (clipSyncState.cancelRequested) break;
          if (clipSyncState.clipsCreated >= maxClipsPerRun) break;

          if (existingSiIds.has(turn.speakerIndexId) || dismissedSiIds.has(turn.speakerIndexId)) {
            clipSyncState.clipsSkippedExisting++;
            continue;
          }

          const clipId = `nbclip-${turn.meetingId}-${turn.speakerIndexId}`;
          const clipStartSec = Math.max(0, turn.startOffset - DEFAULT_CLIP_PAD_BEFORE_SEC);
          const clipEndSec = turn.endOffset + DEFAULT_CLIP_PAD_AFTER_SEC;

          clipSyncState.currentAction = `Knippen: ${turn.speakerName} — ${turn.agendaItemTitle} (${formatSecondsToHms(turn.durationSec)})...`;

          try {
            const clipRes = await clipNotubizContributionWithFfmpeg({
              clipId,
              sourceVideoUrl: turn.sourceVideoUrl,
              fallbackVideoUrl: turn.fallbackVideoUrl,
              sourceSubtitlesUrl: turn.sourceSubtitlesUrl,
              clipStartSec,
              clipEndSec,
              burnSubtitles,
              cachedRawSrt,
            });

            const suggestedDescription =
              turn.transcriptExcerpt ||
              (clipRes.subtitlesPlainText ? clipRes.subtitlesPlainText.slice(0, 600) : "") ||
              `Bijdrage van ${turn.speakerName} tijdens ${turn.meetingTitle} (${turn.meetingDate}) over ${turn.agendaItemTitle}.`;

            const suggestedWijkSlug = suggestWijkSlugForText(
              `${turn.agendaItemTitle} ${suggestedDescription}`
            );

            const nowIso = new Date().toISOString();
            const pendingClip: PendingNotubizClip = {
              id: clipId,
              status: "pending",
              speakerIndexId: turn.speakerIndexId,
              speakerId: turn.speakerId,
              speakerName: turn.speakerName,
              speakerParty: turn.speakerParty,
              trackedSpeakerId: turn.matchedTrackedSpeakerId,
              fractielidId: turn.fractielidId,
              meetingId: turn.meetingId,
              meetingTitle: turn.meetingTitle,
              meetingDate: turn.meetingDate,
              meetingUrl: turn.meetingUrl,
              agendaItemId: turn.agendaItemId,
              agendaItemTitle: turn.agendaItemTitle,
              suggestedTitle: turn.agendaItemTitle,
              suggestedDescription,
              suggestedWijkSlug,
              startOffset: turn.startOffset,
              endOffset: turn.endOffset,
              clipStartSec,
              clipEndSec,
              durationSec: Math.max(1, clipEndSec - clipStartSec),
              sourceVideoUrl: turn.sourceVideoUrl,
              fallbackVideoUrl: turn.fallbackVideoUrl,
              sourceSubtitlesUrl: turn.sourceSubtitlesUrl,
              localVideoUrl: clipRes.localVideoUrl,
              subtitleUrl: clipRes.subtitleUrl,
              subtitleCueCount: clipRes.subtitleCueCount,
              subtitlesPlainText: clipRes.subtitlesPlainText,
              burnedSubtitles: clipRes.burnedSubtitles,
              clipError: clipRes.clipError,
              createdAt: nowIso,
              updatedAt: nowIso,
            };

            existingClips.unshift(pendingClip);
            existingSiIds.add(turn.speakerIndexId);
            savePendingNotubizClips(existingClips);

            clipSyncState.clipsCreated++;
            clipSyncState.pendingCount = existingClips.filter((c) => c.status === "pending").length;
            appendClipLog(
              `✓ ${turn.speakerName} — "${turn.agendaItemTitle}" (${formatSecondsToHms(pendingClip.durationSec)}${clipRes.subtitleCueCount > 0 ? `, ${clipRes.subtitleCueCount} CC-regels` : ""}) klaargezet in /admin.`,
              "success"
            );
          } catch (clipErr: any) {
            clipSyncState.clipsFailed++;
            appendClipLog(
              `Fout bij knippen van ${turn.speakerName} (${turn.agendaItemTitle}): ${clipErr?.message || "onbekende fout"}`,
              "error"
            );
          }
        }
      } catch (mErr: any) {
        appendClipLog(`Fout bij vergadering ${meeting.meetingId}: ${mErr?.message || "onbekende fout"}`, "warn");
      }

      clipSyncState.processedMeetings++;
    }

    clipSyncState.currentAction = clipSyncState.cancelRequested
      ? "Gestopt op verzoek"
      : `Voltooid: ${clipSyncState.clipsCreated} nieuwe clip(s) klaargezet in /admin → Video's`;
    clipSyncState.completedAt = new Date().toISOString();
    appendClipLog(clipSyncState.currentAction, "success");
  } catch (err: any) {
    clipSyncState.error = err?.message || "Onbekende fout tijdens NotuBiz bijdragen-scan.";
    clipSyncState.currentAction = `Fout: ${clipSyncState.error}`;
    appendClipLog(clipSyncState.error, "error");
  } finally {
    clipSyncState.isRunning = false;
    clipSyncState.pendingCount = getPendingNotubizClips().length;
  }
}

// ---------- Reclip, Publish & Dismiss Actions ----------

export async function reclipPendingNotubizClip(
  clipId: string,
  params: { clipStartSec?: number; clipEndSec?: number; burnSubtitles?: boolean }
): Promise<PendingNotubizClip> {
  const all = getPendingNotubizClips({ includeAll: true });
  const idx = all.findIndex((c) => c.id === clipId);
  if (idx === -1) {
    throw new Error("Bijdrage niet gevonden in de wachtrij.");
  }
  const existing = all[idx];
  const nextStart =
    params.clipStartSec !== undefined && Number.isFinite(Number(params.clipStartSec))
      ? Math.max(0, Math.floor(Number(params.clipStartSec)))
      : existing.clipStartSec;
  const nextEnd =
    params.clipEndSec !== undefined && Number.isFinite(Number(params.clipEndSec))
      ? Math.max(nextStart + 1, Math.floor(Number(params.clipEndSec)))
      : existing.clipEndSec;
  const burnSubtitles =
    params.burnSubtitles !== undefined ? Boolean(params.burnSubtitles) : existing.burnedSubtitles;

  const oldVideo = existing.localVideoUrl;
  const oldSub = existing.subtitleUrl;

  const clipRes = await clipNotubizContributionWithFfmpeg({
    clipId: existing.id,
    sourceVideoUrl: existing.sourceVideoUrl,
    fallbackVideoUrl: existing.fallbackVideoUrl,
    sourceSubtitlesUrl: existing.sourceSubtitlesUrl,
    clipStartSec: nextStart,
    clipEndSec: nextEnd,
    burnSubtitles,
  });

  // Remove replaced local files cleanly
  if (oldVideo && oldVideo !== clipRes.localVideoUrl) safeRemoveLocalVideoAsset(oldVideo);
  if (oldSub && oldSub !== clipRes.subtitleUrl) safeRemoveLocalVideoAsset(oldSub);

  const updated: PendingNotubizClip = {
    ...existing,
    clipStartSec: nextStart,
    clipEndSec: nextEnd,
    durationSec: Math.max(1, nextEnd - nextStart),
    localVideoUrl: clipRes.localVideoUrl || existing.localVideoUrl,
    subtitleUrl: clipRes.subtitleUrl || existing.subtitleUrl,
    subtitleCueCount: clipRes.subtitleCueCount,
    subtitlesPlainText: clipRes.subtitlesPlainText || existing.subtitlesPlainText,
    burnedSubtitles: clipRes.burnedSubtitles,
    clipError: clipRes.clipError,
    updatedAt: new Date().toISOString(),
  };

  all[idx] = updated;
  savePendingNotubizClips(all);
  return updated;
}

export interface PublishPendingClipInput {
  title: string;
  description?: string;
  category?: string;
  date?: string;
  wijkSlug?: string | null;
  fractieledenIds?: string[];
  hoofdstukNr?: number | string | null;
  standpuntNr?: number | string | null;
  standpuntTitel?: string | null;
}

export async function publishPendingNotubizClip(
  clipId: string,
  input: PublishPendingClipInput,
  deps: { getDb: () => any; saveDb: (db: any) => void }
): Promise<{ video: any; clip: PendingNotubizClip }> {
  const all = getPendingNotubizClips({ includeAll: true });
  const idx = all.findIndex((c) => c.id === clipId);
  if (idx === -1) {
    throw new Error("Bijdrage niet gevonden in de wachtrij.");
  }
  const pending = all[idx];
  if (pending.status === "published") {
    throw new Error("Deze bijdrage is al gepubliceerd.");
  }

  const cleanTitle = String(input.title || pending.suggestedTitle || "").trim();
  if (!cleanTitle) {
    throw new Error("Vul een titel in voordat u de video opslaat.");
  }

  const videoUrl = pending.localVideoUrl || pending.sourceVideoUrl;
  if (!videoUrl) {
    throw new Error("Geen videobestand beschikbaar om te publiceren.");
  }

  const db = deps.getDb();
  if (!Array.isArray(db.videos)) db.videos = [];

  const parsedFractieIds = Array.isArray(input.fractieledenIds)
    ? input.fractieledenIds.map(String).filter(Boolean)
    : pending.fractielidId
      ? [String(pending.fractielidId)]
      : [];

  const videoId = String(Date.now());
  const parsedHoofdstuk =
    input.hoofdstukNr !== undefined && input.hoofdstukNr !== null && String(input.hoofdstukNr).trim() !== ""
      ? parseInt(String(input.hoofdstukNr), 10)
      : null;
  const parsedStandpunt =
    input.standpuntNr !== undefined && input.standpuntNr !== null && String(input.standpuntNr).trim() !== ""
      ? parseInt(String(input.standpuntNr), 10)
      : null;

  const newVideo = {
    id: videoId,
    title: cleanTitle,
    burgerraadslidTitle: cleanTitle,
    description: String(input.description ?? pending.suggestedDescription ?? "").trim(),
    category: String(input.category || "Raadsdebat").trim() || "Raadsdebat",
    date: String(input.date || pending.meetingDate || new Date().toISOString().slice(0, 10)).trim(),
    videoUrl,
    subtitleUrl: pending.subtitleUrl || undefined,
    thumbnailUrl: `/api/videos/${videoId}/thumbnail.jpg`,
    fractieledenIds: parsedFractieIds,
    wijkSlug: input.wijkSlug ? String(input.wijkSlug).trim() : null,
    hoofdstukNr: Number.isInteger(parsedHoofdstuk) ? parsedHoofdstuk : null,
    standpuntNr: Number.isInteger(parsedStandpunt) ? parsedStandpunt : null,
    standpuntTitel: input.standpuntTitel ? String(input.standpuntTitel).trim() : null,
    notubizSourceUrl: pending.meetingUrl,
    notubizMeetingTitle: pending.meetingTitle,
    notubizSpeakerIndexId: pending.speakerIndexId,
    hasBurnedSubtitles: Boolean(pending.burnedSubtitles),
  };

  db.videos.push(newVideo);
  invalidateVideoThumbnailCache(videoId);
  deps.saveDb(db);
  invalidatePublicSiteSnapshot(db);
  prebakeVideoThumbnailToDisk(newVideo, db, true).catch(() => {});

  const updatedClip: PendingNotubizClip = {
    ...pending,
    status: "published",
    publishedVideoId: videoId,
    updatedAt: new Date().toISOString(),
  };
  all[idx] = updatedClip;
  savePendingNotubizClips(all);

  return { video: newVideo, clip: updatedClip };
}

export function dismissPendingNotubizClip(clipId: string): { deleted: boolean; clipId: string } {
  const all = getPendingNotubizClips({ includeAll: true });
  const idx = all.findIndex((c) => c.id === clipId);
  if (idx === -1) {
    return { deleted: false, clipId };
  }
  const target = all[idx];
  if (target.status !== "published") {
    safeRemoveLocalVideoAsset(target.localVideoUrl);
    safeRemoveLocalVideoAsset(target.subtitleUrl);
  }
  addDismissedSpeakerIndexId(target.speakerIndexId);

  const next = all.filter((c) => c.id !== clipId);
  savePendingNotubizClips(next);
  return { deleted: true, clipId };
}
