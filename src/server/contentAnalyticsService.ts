import crypto from "crypto";
import { getRawSqliteDb, scheduleSqlitePersist } from "./sqliteDatabase.js";

/**
 * AVG / GDPR & Telecommunicatiewet (art. 11.7a) Privacy-by-Design Analytics Service
 *
 * Key privacy guarantees:
 * 1. ZERO cookies, ZERO localStorage, ZERO cross-site or cross-day tracking.
 * 2. IP addresses and User-Agents are NEVER stored on disk, in SQLite, or in logs.
 * 3. Daily unique visitor deduplication uses an ephemeral 256-bit HMAC salt kept
 *    strictly in server RAM and rotated automatically every UTC day at 00:00.
 * 4. Ephemeral session deduplication rows (`contentAnalyticsSessions`) are
 *    automatically purged once their UTC date passes, leaving ONLY anonymous
 *    daily aggregate totals (`contentAnalyticsDaily`) in SQLite.
 * 5. Respects browser Do-Not-Track (`DNT: 1`) and Global Privacy Control (`Sec-GPC: 1`).
 */

export type TrackedContentType = "video" | "article";

export interface EngagementPingInput {
  contentType: TrackedContentType;
  contentId: string;
  visitToken: string;
  title?: string;
  memberId?: string;
  dwellSeconds?: number;
  watchSeconds?: number;
  durationSeconds?: number;
  progressPct?: number;
}

interface DailySaltState {
  dateKey: string;
  salt: Buffer;
}

// Ephemeral in-memory daily salt — never written to disk or logged
let currentDailySalt: DailySaltState = {
  dateKey: getUtcDateKey(),
  salt: crypto.randomBytes(32),
};

let lastPrunedDateKey = "";

export function getUtcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10); // YYYY-MM-DD
}

function getActiveDailySalt(dateKey: string): Buffer {
  if (currentDailySalt.dateKey !== dateKey) {
    currentDailySalt = {
      dateKey,
      salt: crypto.randomBytes(32),
    };
  }
  return currentDailySalt.salt;
}

function coarseBrowserFamily(userAgent: string): string {
  const ua = (userAgent || "").toLowerCase();
  if (ua.includes("edg/")) return "edge";
  if (ua.includes("firefox/")) return "firefox";
  if (ua.includes("chrome/") || ua.includes("crios/")) return "chrome";
  if (ua.includes("safari/")) return "safari";
  return "other";
}

function isAutomatedBot(userAgent: string): boolean {
  const ua = (userAgent || "").toLowerCase();
  if (!ua) return true;
  return /bot|crawler|spider|slurp|headless|lighthouse|pingdom|uptimerobot|curl|wget|python-requests|go-http-client|ahrefs|semrush|mj12bot|yandex|bingpreview|facebookexternalhit|whatsapp|telegrambot/i.test(
    ua
  );
}

function computeDailyAnonHash(salt: Buffer, parts: string[]): string {
  return crypto
    .createHmac("sha256", salt)
    .update(parts.join("|"))
    .digest("hex")
    .slice(0, 24);
}

function ensureAnalyticsTables(sqlite: any): void {
  sqlite.run(
    "CREATE TABLE IF NOT EXISTS contentAnalyticsDaily (id TEXT PRIMARY KEY, dateKey TEXT NOT NULL, contentType TEXT NOT NULL, contentId TEXT NOT NULL, memberId TEXT, title TEXT, uniqueVisitors INTEGER DEFAULT 0, totalVisits INTEGER DEFAULT 0, totalDwellSeconds REAL DEFAULT 0, totalWatchSeconds REAL DEFAULT 0, maxDurationSeconds REAL DEFAULT 0, completedCount INTEGER DEFAULT 0, p25Count INTEGER DEFAULT 0, p50Count INTEGER DEFAULT 0, p75Count INTEGER DEFAULT 0, p100Count INTEGER DEFAULT 0, updatedAt TEXT)"
  );
  sqlite.run(
    "CREATE TABLE IF NOT EXISTS contentAnalyticsSessions (sessionKey TEXT PRIMARY KEY, dateKey TEXT NOT NULL, contentType TEXT NOT NULL, contentId TEXT NOT NULL, visitorHash TEXT NOT NULL, dwellSeconds REAL DEFAULT 0, watchSeconds REAL DEFAULT 0, durationSeconds REAL DEFAULT 0, maxProgressPct REAL DEFAULT 0, p25Reached INTEGER DEFAULT 0, p50Reached INTEGER DEFAULT 0, p75Reached INTEGER DEFAULT 0, p100Reached INTEGER DEFAULT 0, updatedAt TEXT)"
  );
}

function pruneExpiredSessions(sqlite: any, todayKey: string): void {
  if (lastPrunedDateKey === todayKey) return;
  try {
    sqlite.run("DELETE FROM contentAnalyticsSessions WHERE dateKey < ?", [todayKey]);
    lastPrunedDateKey = todayKey;
  } catch {
    // Ignore transient prune errors
  }
}

function clampNumber(val: unknown, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function sanitizeId(raw: unknown, maxLen = 140): string {
  return String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9._:/-]/g, "")
    .slice(0, maxLen);
}

function sanitizeLabel(raw: unknown, maxLen = 220): string {
  return String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Record a privacy-safe engagement heartbeat or page/video close beacon.
 * Returns { recorded: boolean, reason?: string }.
 */
export function recordPrivacySafeEngagement(
  input: EngagementPingInput,
  requestMeta: {
    clientIp: string;
    userAgent: string;
    dntHeader?: string;
    gpcHeader?: string;
  }
): { recorded: boolean; reason?: string } {
  // Respect Do-Not-Track and Global Privacy Control signals (AVG / ePrivacy best practice)
  if (requestMeta.dntHeader === "1" || requestMeta.gpcHeader === "1") {
    return { recorded: false, reason: "privacy_signal_respected" };
  }

  // Exclude bots and crawlers from visitor stats
  if (isAutomatedBot(requestMeta.userAgent)) {
    return { recorded: false, reason: "bot_ignored" };
  }

  const contentType: TrackedContentType | null =
    input.contentType === "video" || input.contentType === "article" ? input.contentType : null;
  const contentId = sanitizeId(input.contentId, 140);
  const visitToken = sanitizeId(input.visitToken, 80);

  if (!contentType || !contentId || visitToken.length < 8) {
    return { recorded: false, reason: "invalid_payload" };
  }

  const sqlite = getRawSqliteDb();
  if (!sqlite) {
    return { recorded: false, reason: "db_unavailable" };
  }

  try {
    ensureAnalyticsTables(sqlite);

    const todayKey = getUtcDateKey();
    pruneExpiredSessions(sqlite, todayKey);

    const dailySalt = getActiveDailySalt(todayKey);

    // Ephemeral anonymous daily visitor hash (cannot be linked across days or reversed to IP)
    const visitorHash = computeDailyAnonHash(dailySalt, [
      todayKey,
      requestMeta.clientIp || "unknown",
      coarseBrowserFamily(requestMeta.userAgent),
      contentType,
      contentId,
    ]);

    // Ephemeral session key scoped to this single page/video visit
    const sessionKey = computeDailyAnonHash(dailySalt, [
      "session",
      todayKey,
      contentType,
      contentId,
      visitToken,
    ]);

    // Cap dwell/watch to realistic bounds (max 4 hours per visit)
    const dwellSeconds = Math.round(clampNumber(input.dwellSeconds ?? 0, 0, 14400) * 10) / 10;
    const watchSeconds = Math.round(clampNumber(input.watchSeconds ?? 0, 0, 14400) * 10) / 10;
    const durationSeconds = Math.round(clampNumber(input.durationSeconds ?? 0, 0, 43200) * 10) / 10;
    const progressPct = Math.round(clampNumber(input.progressPct ?? 0, 0, 100) * 10) / 10;

    const cleanMemberId = sanitizeId(input.memberId || "", 80);
    const cleanTitle = sanitizeLabel(input.title || "", 220);
    const nowIso = new Date().toISOString();
    const dailyRowId = `${todayKey}::${contentType}::${contentId}`;

    // Check existing ephemeral session for delta calculation
    const existingSessStmt = sqlite.prepare(
      "SELECT dwellSeconds, watchSeconds, durationSeconds, maxProgressPct, p25Reached, p50Reached, p75Reached, p100Reached FROM contentAnalyticsSessions WHERE sessionKey = ?"
    );
    existingSessStmt.bind([sessionKey]);
    let prevSession: {
      dwellSeconds: number;
      watchSeconds: number;
      durationSeconds: number;
      maxProgressPct: number;
      p25Reached: number;
      p50Reached: number;
      p75Reached: number;
      p100Reached: number;
    } | null = null;

    if (existingSessStmt.step()) {
      const row = existingSessStmt.getAsObject();
      prevSession = {
        dwellSeconds: Number(row.dwellSeconds) || 0,
        watchSeconds: Number(row.watchSeconds) || 0,
        durationSeconds: Number(row.durationSeconds) || 0,
        maxProgressPct: Number(row.maxProgressPct) || 0,
        p25Reached: Number(row.p25Reached) || 0,
        p50Reached: Number(row.p50Reached) || 0,
        p75Reached: Number(row.p75Reached) || 0,
        p100Reached: Number(row.p100Reached) || 0,
      };
    }
    existingSessStmt.free();

    const isNewVisit = !prevSession;
    let isNewUniqueVisitorToday = false;

    if (isNewVisit) {
      const uniqStmt = sqlite.prepare(
        "SELECT 1 FROM contentAnalyticsSessions WHERE dateKey = ? AND contentType = ? AND contentId = ? AND visitorHash = ? LIMIT 1"
      );
      uniqStmt.bind([todayKey, contentType, contentId, visitorHash]);
      isNewUniqueVisitorToday = !uniqStmt.step();
      uniqStmt.free();
    }

    const nextDwell = Math.max(prevSession?.dwellSeconds || 0, dwellSeconds);
    const nextWatch = Math.max(prevSession?.watchSeconds || 0, watchSeconds);
    const nextDuration = Math.max(prevSession?.durationSeconds || 0, durationSeconds);
    const nextProgress = Math.max(prevSession?.maxProgressPct || 0, progressPct);

    const deltaDwell = Math.max(0, nextDwell - (prevSession?.dwellSeconds || 0));
    const deltaWatch = Math.max(0, nextWatch - (prevSession?.watchSeconds || 0));

    const nextP25 = prevSession?.p25Reached || (nextProgress >= 25 ? 1 : 0);
    const nextP50 = prevSession?.p50Reached || (nextProgress >= 50 ? 1 : 0);
    const nextP75 = prevSession?.p75Reached || (nextProgress >= 75 ? 1 : 0);
    const nextP100 = prevSession?.p100Reached || (nextProgress >= 90 ? 1 : 0);

    const deltaP25 = nextP25 - (prevSession?.p25Reached || 0);
    const deltaP50 = nextP50 - (prevSession?.p50Reached || 0);
    const deltaP75 = nextP75 - (prevSession?.p75Reached || 0);
    const deltaP100 = nextP100 - (prevSession?.p100Reached || 0);

    // Upsert ephemeral session (purged automatically the next UTC day)
    sqlite.run(
      `INSERT OR REPLACE INTO contentAnalyticsSessions
        (sessionKey, dateKey, contentType, contentId, visitorHash, dwellSeconds, watchSeconds, durationSeconds, maxProgressPct, p25Reached, p50Reached, p75Reached, p100Reached, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sessionKey,
        todayKey,
        contentType,
        contentId,
        visitorHash,
        nextDwell,
        nextWatch,
        nextDuration,
        nextProgress,
        nextP25,
        nextP50,
        nextP75,
        nextP100,
        nowIso,
      ]
    );

    // Upsert anonymous daily aggregate row
    const dailyCheck = sqlite.prepare("SELECT id, memberId, title, maxDurationSeconds FROM contentAnalyticsDaily WHERE id = ?");
    dailyCheck.bind([dailyRowId]);
    const hasDailyRow = dailyCheck.step();
    const existingDaily = hasDailyRow ? dailyCheck.getAsObject() : null;
    dailyCheck.free();

    if (!hasDailyRow) {
      sqlite.run(
        `INSERT INTO contentAnalyticsDaily
          (id, dateKey, contentType, contentId, memberId, title, uniqueVisitors, totalVisits, totalDwellSeconds, totalWatchSeconds, maxDurationSeconds, completedCount, p25Count, p50Count, p75Count, p100Count, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          dailyRowId,
          todayKey,
          contentType,
          contentId,
          cleanMemberId,
          cleanTitle,
          isNewUniqueVisitorToday ? 1 : 0,
          isNewVisit ? 1 : 0,
          deltaDwell,
          deltaWatch,
          nextDuration,
          deltaP100,
          deltaP25,
          deltaP50,
          deltaP75,
          deltaP100,
          nowIso,
        ]
      );
    } else {
      const mergedMemberId = cleanMemberId || String(existingDaily?.memberId || "");
      const mergedTitle = cleanTitle || String(existingDaily?.title || "");
      const mergedMaxDuration = Math.max(Number(existingDaily?.maxDurationSeconds) || 0, nextDuration);

      sqlite.run(
        `UPDATE contentAnalyticsDaily
         SET memberId = ?,
             title = ?,
             uniqueVisitors = uniqueVisitors + ?,
             totalVisits = totalVisits + ?,
             totalDwellSeconds = totalDwellSeconds + ?,
             totalWatchSeconds = totalWatchSeconds + ?,
             maxDurationSeconds = ?,
             completedCount = completedCount + ?,
             p25Count = p25Count + ?,
             p50Count = p50Count + ?,
             p75Count = p75Count + ?,
             p100Count = p100Count + ?,
             updatedAt = ?
         WHERE id = ?`,
        [
          mergedMemberId,
          mergedTitle,
          isNewUniqueVisitorToday ? 1 : 0,
          isNewVisit ? 1 : 0,
          deltaDwell,
          deltaWatch,
          mergedMaxDuration,
          deltaP100,
          deltaP25,
          deltaP50,
          deltaP75,
          deltaP100,
          nowIso,
          dailyRowId,
        ]
      );
    }

    scheduleSqlitePersist();
    return { recorded: true };
  } catch (err) {
    console.error("[CONTENT ANALYTICS] Fout bij opslaan anonieme meting:", err);
    return { recorded: false, reason: "internal_error" };
  }
}

export interface AggregatedVideoAnalytics {
  id: string;
  title: string;
  category: string;
  date: string;
  videoUrl: string;
  memberIds: string[];
  speakers: { id: string; name: string; role: string; type: "Raadslid" | "Burgerraadslid" }[];
  uniqueVisitors: number;
  totalVisits: number;
  avgStaySeconds: number;
  avgWatchSeconds: number;
  totalStaySeconds: number;
  totalWatchSeconds: number;
  durationSeconds: number;
  completionRatePct: number;
  p25Pct: number;
  p50Pct: number;
  p75Pct: number;
  p100Pct: number;
  lastActivityAt: string | null;
}

export interface AggregatedMemberVideoAnalytics {
  memberId: string;
  name: string;
  role: string;
  type: "Raadslid" | "Burgerraadslid";
  photoUrl?: string;
  videoCount: number;
  uniqueVisitors: number;
  totalVisits: number;
  avgStaySeconds: number;
  avgWatchSeconds: number;
  totalWatchSeconds: number;
  completionRatePct: number;
  topVideoTitle: string | null;
  topVideoId: string | null;
  topVideoUniqueVisitors: number;
}

export interface AggregatedArticleAnalytics {
  id: string;
  slug: string;
  title: string;
  category: string;
  authorName: string;
  date: string;
  estimatedReadingMinutes: number;
  uniqueVisitors: number;
  totalVisits: number;
  avgDwellSeconds: number;
  totalDwellSeconds: number;
  completionRatePct: number;
  p25Pct: number;
  p50Pct: number;
  p75Pct: number;
  p100Pct: number;
  lastActivityAt: string | null;
}

export interface ContentAnalyticsReport {
  rangeDays: number | "all";
  generatedAt: string;
  privacyNotice: {
    cookieFree: boolean;
    ipStored: boolean;
    dailyRotatingSalt: boolean;
    respectsDntAndGpc: boolean;
    sessionRetentionHours: number;
  };
  totals: {
    videoUniqueVisitors: number;
    videoTotalVisits: number;
    videoAvgStaySeconds: number;
    videoAvgWatchSeconds: number;
    videoCompletionRatePct: number;
    articleUniqueVisitors: number;
    articleTotalVisits: number;
    articleAvgDwellSeconds: number;
    articleCompletionRatePct: number;
    trackedVideosCount: number;
    trackedArticlesCount: number;
  };
  dailyTrend: {
    date: string;
    videoUniqueVisitors: number;
    videoVisits: number;
    articleUniqueVisitors: number;
    articleVisits: number;
  }[];
  members: AggregatedMemberVideoAnalytics[];
  videos: AggregatedVideoAnalytics[];
  articles: AggregatedArticleAnalytics[];
}

function classifyMemberType(member: any): "Raadslid" | "Burgerraadslid" {
  const combined = `${member?.type || ""} ${member?.role || ""}`.toLowerCase();
  return combined.includes("burgerraadslid") ? "Burgerraadslid" : "Raadslid";
}

function computeReadingMinutesFallback(article: any): number {
  if (typeof article?.readingTimeMinutes === "number" && article.readingTimeMinutes > 0) {
    return article.readingTimeMinutes;
  }
  const plain = `${article?.title || ""} ${article?.description || article?.excerpt || ""} ${article?.content || ""}`
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = plain ? plain.split(/\s+/).length : 0;
  return Math.max(1, Math.ceil(words / 200));
}

export function getAdminContentAnalyticsReport(
  db: any,
  rangeDays: number | "all" = 30
): ContentAnalyticsReport {
  const sqlite = getRawSqliteDb();
  const rows: any[] = [];

  if (sqlite) {
    try {
      ensureAnalyticsTables(sqlite);
      pruneExpiredSessions(sqlite, getUtcDateKey());

      let cutoffDateKey: string | null = null;
      if (typeof rangeDays === "number" && rangeDays > 0) {
        const cutoff = new Date(Date.now() - (rangeDays - 1) * 24 * 60 * 60 * 1000);
        cutoffDateKey = getUtcDateKey(cutoff);
      }

      const stmt = cutoffDateKey
        ? sqlite.prepare("SELECT * FROM contentAnalyticsDaily WHERE dateKey >= ? ORDER BY dateKey ASC")
        : sqlite.prepare("SELECT * FROM contentAnalyticsDaily ORDER BY dateKey ASC");

      if (cutoffDateKey) {
        stmt.bind([cutoffDateKey]);
      }

      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
      stmt.free();
    } catch (err) {
      console.error("[CONTENT ANALYTICS] Fout bij ophalen statistieken:", err);
    }
  }

  const fractieleden: any[] = Array.isArray(db?.fractieleden) ? db.fractieleden : [];
  const dbVideos: any[] = Array.isArray(db?.videos) ? db.videos : [];
  const dbNews: any[] = Array.isArray(db?.news) ? db.news : [];

  const memberById = new Map<string, any>();
  for (const m of fractieleden) {
    memberById.set(String(m.id), m);
  }

  // Group raw daily rows by contentType + contentId
  type RawBucket = {
    contentId: string;
    memberId: string;
    title: string;
    uniqueVisitors: number;
    totalVisits: number;
    totalDwellSeconds: number;
    totalWatchSeconds: number;
    maxDurationSeconds: number;
    completedCount: number;
    p25Count: number;
    p50Count: number;
    p75Count: number;
    p100Count: number;
    lastActivityAt: string | null;
  };

  const videoBuckets = new Map<string, RawBucket>();
  const articleBuckets = new Map<string, RawBucket>();
  const dailyTrendMap = new Map<
    string,
    { date: string; videoUniqueVisitors: number; videoVisits: number; articleUniqueVisitors: number; articleVisits: number }
  >();

  for (const row of rows) {
    const cType = String(row.contentType || "");
    const cId = String(row.contentId || "");
    const dKey = String(row.dateKey || "");
    if (!cId || !dKey) continue;

    const trendEntry = dailyTrendMap.get(dKey) || {
      date: dKey,
      videoUniqueVisitors: 0,
      videoVisits: 0,
      articleUniqueVisitors: 0,
      articleVisits: 0,
    };

    const u = Number(row.uniqueVisitors) || 0;
    const v = Number(row.totalVisits) || 0;

    if (cType === "video") {
      trendEntry.videoUniqueVisitors += u;
      trendEntry.videoVisits += v;
    } else if (cType === "article") {
      trendEntry.articleUniqueVisitors += u;
      trendEntry.articleVisits += v;
    }
    dailyTrendMap.set(dKey, trendEntry);

    const targetMap = cType === "video" ? videoBuckets : cType === "article" ? articleBuckets : null;
    if (!targetMap) continue;

    const existing = targetMap.get(cId) || {
      contentId: cId,
      memberId: "",
      title: "",
      uniqueVisitors: 0,
      totalVisits: 0,
      totalDwellSeconds: 0,
      totalWatchSeconds: 0,
      maxDurationSeconds: 0,
      completedCount: 0,
      p25Count: 0,
      p50Count: 0,
      p75Count: 0,
      p100Count: 0,
      lastActivityAt: null,
    };

    if (row.memberId && !existing.memberId) existing.memberId = String(row.memberId);
    if (row.title) existing.title = String(row.title);
    existing.uniqueVisitors += u;
    existing.totalVisits += v;
    existing.totalDwellSeconds += Number(row.totalDwellSeconds) || 0;
    existing.totalWatchSeconds += Number(row.totalWatchSeconds) || 0;
    existing.maxDurationSeconds = Math.max(existing.maxDurationSeconds, Number(row.maxDurationSeconds) || 0);
    existing.completedCount += Number(row.completedCount) || 0;
    existing.p25Count += Number(row.p25Count) || 0;
    existing.p50Count += Number(row.p50Count) || 0;
    existing.p75Count += Number(row.p75Count) || 0;
    existing.p100Count += Number(row.p100Count) || 0;
    const upd = row.updatedAt ? String(row.updatedAt) : null;
    if (upd && (!existing.lastActivityAt || upd > existing.lastActivityAt)) {
      existing.lastActivityAt = upd;
    }

    targetMap.set(cId, existing);
  }

  // Merge all catalog videos + any extra tracked videos (e.g. 45s short videos or article videos)
  const videoResults: AggregatedVideoAnalytics[] = [];
  const seenVideoIds = new Set<string>();

  const buildVideoRecord = (catalogVideo: any | null, bucket: RawBucket | null): AggregatedVideoAnalytics => {
    const id = String(catalogVideo?.id || bucket?.contentId || "");
    const memberIdsRaw: string[] = [];
    if (Array.isArray(catalogVideo?.fractieledenIds)) {
      for (const fid of catalogVideo.fractieledenIds) {
        if (fid !== undefined && fid !== null && String(fid).trim()) {
          memberIdsRaw.push(String(fid).trim());
        }
      }
    }
    if (catalogVideo?.personId && !memberIdsRaw.includes(String(catalogVideo.personId))) {
      memberIdsRaw.push(String(catalogVideo.personId));
    }
    if (bucket?.memberId && !memberIdsRaw.includes(bucket.memberId)) {
      memberIdsRaw.push(bucket.memberId);
    }

    const speakers = memberIdsRaw
      .map((fid) => {
        const m = memberById.get(fid);
        if (!m) return null;
        return {
          id: String(m.id),
          name: String(m.name || "Fractielid"),
          role: String(m.role || m.type || "Raadslid"),
          type: classifyMemberType(m),
        };
      })
      .filter(Boolean) as { id: string; name: string; role: string; type: "Raadslid" | "Burgerraadslid" }[];

    const visits = bucket?.totalVisits || 0;
    const uniqueVisitors = bucket?.uniqueVisitors || 0;
    const totalWatch = bucket?.totalWatchSeconds || 0;
    const totalStay = Math.max(bucket?.totalDwellSeconds || 0, totalWatch);
    const avgStay = visits > 0 ? Math.round(totalStay / visits) : 0;
    const avgWatch = visits > 0 ? Math.round(totalWatch / visits) : 0;
    const denom = Math.max(1, visits);

    const p25Pct = visits > 0 ? Math.min(100, Math.round(((bucket?.p25Count || 0) / denom) * 100)) : 0;
    const p50Pct = visits > 0 ? Math.min(100, Math.round(((bucket?.p50Count || 0) / denom) * 100)) : 0;
    const p75Pct = visits > 0 ? Math.min(100, Math.round(((bucket?.p75Count || 0) / denom) * 100)) : 0;
    const p100Pct = visits > 0 ? Math.min(100, Math.round(((bucket?.p100Count || 0) / denom) * 100)) : 0;

    return {
      id,
      title: String(catalogVideo?.burgerraadslidTitle || catalogVideo?.title || bucket?.title || `Video ${id}`),
      category: String(catalogVideo?.category || (id.startsWith("short-") ? "45s Korte Video" : id.startsWith("news-video-") ? "Artikelvideo" : "Raadsvideo")),
      date: String(catalogVideo?.date || ""),
      videoUrl: String(catalogVideo?.videoUrl || ""),
      memberIds: memberIdsRaw,
      speakers,
      uniqueVisitors,
      totalVisits: visits,
      avgStaySeconds: avgStay,
      avgWatchSeconds: avgWatch,
      totalStaySeconds: Math.round(totalStay),
      totalWatchSeconds: Math.round(totalWatch),
      durationSeconds: Math.round(bucket?.maxDurationSeconds || 0),
      completionRatePct: p100Pct,
      p25Pct,
      p50Pct,
      p75Pct,
      p100Pct,
      lastActivityAt: bucket?.lastActivityAt || null,
    };
  };

  for (const v of dbVideos) {
    const vid = String(v.id);
    seenVideoIds.add(vid);
    videoResults.push(buildVideoRecord(v, videoBuckets.get(vid) || null));
  }
  for (const [vid, bucket] of videoBuckets.entries()) {
    if (!seenVideoIds.has(vid)) {
      videoResults.push(buildVideoRecord(null, bucket));
    }
  }

  videoResults.sort((a, b) => {
    if (b.uniqueVisitors !== a.uniqueVisitors) return b.uniqueVisitors - a.uniqueVisitors;
    if (b.totalWatchSeconds !== a.totalWatchSeconds) return b.totalWatchSeconds - a.totalWatchSeconds;
    return b.date.localeCompare(a.date);
  });

  // Aggregate per (burger)raadslid
  const memberStatsMap = new Map<
    string,
    {
      member: any;
      videoCount: number;
      uniqueVisitors: number;
      totalVisits: number;
      totalStaySeconds: number;
      totalWatchSeconds: number;
      completedWeightedSum: number;
      topVideoTitle: string | null;
      topVideoId: string | null;
      topVideoUniqueVisitors: number;
    }
  >();

  for (const m of fractieleden) {
    memberStatsMap.set(String(m.id), {
      member: m,
      videoCount: 0,
      uniqueVisitors: 0,
      totalVisits: 0,
      totalStaySeconds: 0,
      totalWatchSeconds: 0,
      completedWeightedSum: 0,
      topVideoTitle: null,
      topVideoId: null,
      topVideoUniqueVisitors: -1,
    });
  }

  for (const vr of videoResults) {
    for (const sp of vr.speakers) {
      const entry = memberStatsMap.get(sp.id);
      if (!entry) continue;
      entry.videoCount += 1;
      entry.uniqueVisitors += vr.uniqueVisitors;
      entry.totalVisits += vr.totalVisits;
      entry.totalStaySeconds += vr.totalStaySeconds;
      entry.totalWatchSeconds += vr.totalWatchSeconds;
      entry.completedWeightedSum += vr.completionRatePct * vr.totalVisits;
      if (vr.uniqueVisitors > entry.topVideoUniqueVisitors) {
        entry.topVideoUniqueVisitors = vr.uniqueVisitors;
        entry.topVideoTitle = vr.title;
        entry.topVideoId = vr.id;
      }
    }
  }

  const members: AggregatedMemberVideoAnalytics[] = Array.from(memberStatsMap.values())
    .map((entry) => ({
      memberId: String(entry.member.id),
      name: String(entry.member.name || "Fractielid"),
      role: String(entry.member.role || entry.member.type || "Raadslid"),
      type: classifyMemberType(entry.member),
      photoUrl: entry.member.imageUrl || entry.member.photoUrl || undefined,
      videoCount: entry.videoCount,
      uniqueVisitors: entry.uniqueVisitors,
      totalVisits: entry.totalVisits,
      avgStaySeconds: entry.totalVisits > 0 ? Math.round(entry.totalStaySeconds / entry.totalVisits) : 0,
      avgWatchSeconds: entry.totalVisits > 0 ? Math.round(entry.totalWatchSeconds / entry.totalVisits) : 0,
      totalWatchSeconds: Math.round(entry.totalWatchSeconds),
      completionRatePct:
        entry.totalVisits > 0 ? Math.round(entry.completedWeightedSum / entry.totalVisits) : 0,
      topVideoTitle: entry.topVideoTitle,
      topVideoId: entry.topVideoId,
      topVideoUniqueVisitors: Math.max(0, entry.topVideoUniqueVisitors),
    }))
    .sort((a, b) => {
      if (b.uniqueVisitors !== a.uniqueVisitors) return b.uniqueVisitors - a.uniqueVisitors;
      if (b.totalWatchSeconds !== a.totalWatchSeconds) return b.totalWatchSeconds - a.totalWatchSeconds;
      return b.videoCount - a.videoCount;
    });

  // Merge all catalog news articles + any extra tracked article IDs
  const articleResults: AggregatedArticleAnalytics[] = [];
  const seenArticleIds = new Set<string>();

  for (const art of dbNews) {
    const aid = String(art.id);
    const slug = String(art.slug || aid);
    seenArticleIds.add(aid);
    seenArticleIds.add(slug);

    // Combine buckets if article was ever tracked under slug or id
    const bId = articleBuckets.get(aid);
    const bSlug = slug !== aid ? articleBuckets.get(slug) : undefined;
    const visits = (bId?.totalVisits || 0) + (bSlug?.totalVisits || 0);
    const uniqueVisitors = (bId?.uniqueVisitors || 0) + (bSlug?.uniqueVisitors || 0);
    const totalDwell = (bId?.totalDwellSeconds || 0) + (bSlug?.totalDwellSeconds || 0);
    const p25 = (bId?.p25Count || 0) + (bSlug?.p25Count || 0);
    const p50 = (bId?.p50Count || 0) + (bSlug?.p50Count || 0);
    const p75 = (bId?.p75Count || 0) + (bSlug?.p75Count || 0);
    const p100 = (bId?.p100Count || 0) + (bSlug?.p100Count || 0);
    const lastActivityAt = [bId?.lastActivityAt, bSlug?.lastActivityAt].filter(Boolean).sort().pop() || null;

    const denom = Math.max(1, visits);
    const rawAuthor = String(art.authorName || art.author || "").trim();
    const cleanAuthor =
      !rawAuthor || rawAuthor.toLowerCase().startsWith("tempadmin")
        ? "Onafhankelijk Steenwijkerland"
        : rawAuthor;

    articleResults.push({
      id: aid,
      slug,
      title: String(art.title || bId?.title || aid),
      category: String(art.category || "Nieuws"),
      authorName: cleanAuthor,
      date: String(art.date || ""),
      estimatedReadingMinutes: computeReadingMinutesFallback(art),
      uniqueVisitors,
      totalVisits: visits,
      avgDwellSeconds: visits > 0 ? Math.round(totalDwell / visits) : 0,
      totalDwellSeconds: Math.round(totalDwell),
      completionRatePct: visits > 0 ? Math.min(100, Math.round((p100 / denom) * 100)) : 0,
      p25Pct: visits > 0 ? Math.min(100, Math.round((p25 / denom) * 100)) : 0,
      p50Pct: visits > 0 ? Math.min(100, Math.round((p50 / denom) * 100)) : 0,
      p75Pct: visits > 0 ? Math.min(100, Math.round((p75 / denom) * 100)) : 0,
      p100Pct: visits > 0 ? Math.min(100, Math.round((p100 / denom) * 100)) : 0,
      lastActivityAt,
    });
  }

  for (const [aid, bucket] of articleBuckets.entries()) {
    if (seenArticleIds.has(aid)) continue;
    const visits = bucket.totalVisits;
    const denom = Math.max(1, visits);
    articleResults.push({
      id: aid,
      slug: aid,
      title: bucket.title || aid,
      category: "Nieuws",
      authorName: "Onafhankelijk Steenwijkerland",
      date: "",
      estimatedReadingMinutes: 1,
      uniqueVisitors: bucket.uniqueVisitors,
      totalVisits: visits,
      avgDwellSeconds: visits > 0 ? Math.round(bucket.totalDwellSeconds / visits) : 0,
      totalDwellSeconds: Math.round(bucket.totalDwellSeconds),
      completionRatePct: visits > 0 ? Math.min(100, Math.round((bucket.p100Count / denom) * 100)) : 0,
      p25Pct: visits > 0 ? Math.min(100, Math.round((bucket.p25Count / denom) * 100)) : 0,
      p50Pct: visits > 0 ? Math.min(100, Math.round((bucket.p50Count / denom) * 100)) : 0,
      p75Pct: visits > 0 ? Math.min(100, Math.round((bucket.p75Count / denom) * 100)) : 0,
      p100Pct: visits > 0 ? Math.min(100, Math.round((bucket.p100Count / denom) * 100)) : 0,
      lastActivityAt: bucket.lastActivityAt,
    });
  }

  articleResults.sort((a, b) => {
    if (b.uniqueVisitors !== a.uniqueVisitors) return b.uniqueVisitors - a.uniqueVisitors;
    if (b.totalDwellSeconds !== a.totalDwellSeconds) return b.totalDwellSeconds - a.totalDwellSeconds;
    return b.date.localeCompare(a.date);
  });

  // Grand totals
  const totalVideoUniques = videoResults.reduce((sum, v) => sum + v.uniqueVisitors, 0);
  const totalVideoVisits = videoResults.reduce((sum, v) => sum + v.totalVisits, 0);
  const totalVideoStay = videoResults.reduce((sum, v) => sum + v.totalStaySeconds, 0);
  const totalVideoWatch = videoResults.reduce((sum, v) => sum + v.totalWatchSeconds, 0);
  const totalVideoCompletedWeighted = videoResults.reduce(
    (sum, v) => sum + v.completionRatePct * v.totalVisits,
    0
  );

  const totalArticleUniques = articleResults.reduce((sum, a) => sum + a.uniqueVisitors, 0);
  const totalArticleVisits = articleResults.reduce((sum, a) => sum + a.totalVisits, 0);
  const totalArticleDwell = articleResults.reduce((sum, a) => sum + a.totalDwellSeconds, 0);
  const totalArticleCompletedWeighted = articleResults.reduce(
    (sum, a) => sum + a.completionRatePct * a.totalVisits,
    0
  );

  return {
    rangeDays,
    generatedAt: new Date().toISOString(),
    privacyNotice: {
      cookieFree: true,
      ipStored: false,
      dailyRotatingSalt: true,
      respectsDntAndGpc: true,
      sessionRetentionHours: 24,
    },
    totals: {
      videoUniqueVisitors: totalVideoUniques,
      videoTotalVisits: totalVideoVisits,
      videoAvgStaySeconds: totalVideoVisits > 0 ? Math.round(totalVideoStay / totalVideoVisits) : 0,
      videoAvgWatchSeconds: totalVideoVisits > 0 ? Math.round(totalVideoWatch / totalVideoVisits) : 0,
      videoCompletionRatePct:
        totalVideoVisits > 0 ? Math.round(totalVideoCompletedWeighted / totalVideoVisits) : 0,
      articleUniqueVisitors: totalArticleUniques,
      articleTotalVisits: totalArticleVisits,
      articleAvgDwellSeconds: totalArticleVisits > 0 ? Math.round(totalArticleDwell / totalArticleVisits) : 0,
      articleCompletionRatePct:
        totalArticleVisits > 0 ? Math.round(totalArticleCompletedWeighted / totalArticleVisits) : 0,
      trackedVideosCount: videoResults.length,
      trackedArticlesCount: articleResults.length,
    },
    dailyTrend: Array.from(dailyTrendMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    members,
    videos: videoResults,
    articles: articleResults,
  };
}

export function exportAdminContentAnalyticsCsv(db: any, rangeDays: number | "all" = 30): string {
  const report = getAdminContentAnalyticsReport(db, rangeDays);
  const esc = (val: unknown) => `"${String(val ?? "").replace(/"/g, '""')}"`;

  const lines: string[] = [];
  lines.push(
    [
      "Type",
      "ID",
      "Titel",
      "Spreker / Auteur",
      "Rol / Categorie",
      "Unieke Bezoekers",
      "Totaal Weergaven",
      "Gem. Verblijftijd (sec)",
      "Gem. Kijktijd (sec)",
      "Totale Tijd (sec)",
      "Uitgekeken / Uitgelezen (%)",
      "Laatste Activiteit",
    ]
      .map(esc)
      .join(";")
  );

  for (const v of report.videos) {
    lines.push(
      [
        "Video",
        v.id,
        v.title,
        v.speakers.map((s) => `${s.name} (${s.type})`).join(", ") || "-",
        v.category,
        v.uniqueVisitors,
        v.totalVisits,
        v.avgStaySeconds,
        v.avgWatchSeconds,
        v.totalStaySeconds,
        `${v.completionRatePct}%`,
        v.lastActivityAt || "-",
      ]
        .map(esc)
        .join(";")
    );
  }

  for (const a of report.articles) {
    lines.push(
      [
        "Artikel",
        a.id,
        a.title,
        a.authorName,
        a.category,
        a.uniqueVisitors,
        a.totalVisits,
        a.avgDwellSeconds,
        "-",
        a.totalDwellSeconds,
        `${a.completionRatePct}%`,
        a.lastActivityAt || "-",
      ]
        .map(esc)
        .join(";")
    );
  }

  return "\uFEFF" + lines.join("\r\n");
}

export function clearAllContentAnalytics(): boolean {
  const sqlite = getRawSqliteDb();
  if (!sqlite) return false;
  try {
    ensureAnalyticsTables(sqlite);
    sqlite.run("DELETE FROM contentAnalyticsDaily");
    sqlite.run("DELETE FROM contentAnalyticsSessions");
    scheduleSqlitePersist();
    return true;
  } catch (err) {
    console.error("[CONTENT ANALYTICS] Fout bij wissen statistieken:", err);
    return false;
  }
}
