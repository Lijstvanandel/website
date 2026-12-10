import fs from "node:fs";
import path from "node:path";
import {
  getRawSqliteDb,
  scheduleSqlitePersist,
  invalidateSqliteMemoryCache,
  bulkAnonymizeOldBelafsprakenInVault,
} from "./sqliteDatabase.js";

export interface AvgRetentionConfig {
  belafspraakRetentionDays: number;
  operationalLogRetentionDays: number;
  analyticsRetentionDays: number;
}

export interface AvgRetentionRunResult {
  ranAt: string;
  config: AvgRetentionConfig;
  belafsprakenAnonymized: number;
  prunedPerformanceLogs: number;
  prunedAuditSearchLogs: number;
  prunedAnalyticsDays: number;
  skippedReason?: string;
}

const RETENTION_LOCK_STALE_MS = 15 * 60 * 1000; // 15 minutes
let isRetentionPassRunning = false;

/**
 * Ensures scheduled AVG retention writes only run on the primary PM2 worker (instance 0)
 * or standalone single-process execution, preventing concurrent SQLITE_BUSY write contention
 * if PM2 is ever scaled to multiple instances.
 */
export function shouldRunAvgRetentionOnThisWorker(
  env: Record<string, string | undefined> = process.env
): boolean {
  const instanceIdx = env.NODE_APP_INSTANCE;
  if (instanceIdx !== undefined && String(instanceIdx).trim() !== "") {
    return String(instanceIdx).trim() === "0";
  }
  return true;
}

function getRetentionLockPath(): string {
  const baseDir = path.join(process.cwd(), "data");
  try {
    if (!fs.existsSync(baseDir)) fs.mkdirSync(baseDir, { recursive: true });
  } catch {
    // Fallback to cwd if data dir cannot be created
    return path.join(process.cwd(), ".avg-retention.lock");
  }
  return path.join(baseDir, ".avg-retention.lock");
}

function tryAcquireRetentionFileLock(lockPath: string): boolean {
  try {
    const fd = fs.openSync(lockPath, "wx");
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    fs.closeSync(fd);
    return true;
  } catch (err: any) {
    if (err?.code !== "EEXIST") {
      // If filesystem doesn't allow lockfile creation, allow single-process execution rather than failing silently
      return true;
    }
    try {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs > RETENTION_LOCK_STALE_MS) {
        fs.unlinkSync(lockPath);
        const fd = fs.openSync(lockPath, "wx");
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), reclaimed: true }));
        fs.closeSync(fd);
        return true;
      }
    } catch {
      // Another worker won the race
    }
    return false;
  }
}

function releaseRetentionFileLock(lockPath: string): void {
  try {
    if (fs.existsSync(lockPath)) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    // Ignore cleanup errors
  }
}

function parsePositiveIntEnv(raw: string | undefined, fallback: number, min = 7, max = 3650): number {
  const parsed = Number.parseInt(String(raw || ""), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

export function getAvgRetentionConfig(): AvgRetentionConfig {
  return {
    belafspraakRetentionDays: parsePositiveIntEnv(process.env.AVG_BELAFSPRAAK_RETENTION_DAYS, 30, 7, 365),
    operationalLogRetentionDays: parsePositiveIntEnv(process.env.AVG_LOG_RETENTION_DAYS, 90, 7, 730),
    analyticsRetentionDays: parsePositiveIntEnv(process.env.AVG_ANALYTICS_RETENTION_DAYS, 365, 30, 1825),
  };
}

let lastRetentionResult: AvgRetentionRunResult | null = null;
let retentionTimer: ReturnType<typeof setInterval> | null = null;

function pruneJsonTableByAge(sqlite: any, tableName: string, cutoffMs: number): number {
  let removed = 0;
  try {
    const stmt = sqlite.prepare(`SELECT id, data FROM ${tableName}`);
    const idsToDelete: string[] = [];
    while (stmt.step()) {
      const row = stmt.getAsObject();
      const id = String(row.id || "");
      if (!id) continue;
      try {
        const parsed = JSON.parse(String(row.data || "{}"));
        const tsRaw = parsed?.timestamp || parsed?.createdAt || parsed?.viewedAt || parsed?.date;
        if (!tsRaw) continue;
        const ts = new Date(tsRaw).getTime();
        if (Number.isFinite(ts) && ts < cutoffMs) {
          idsToDelete.push(id);
        }
      } catch {
        // Ignore malformed JSON row
      }
    }
    stmt.free();

    for (const id of idsToDelete) {
      sqlite.run(`DELETE FROM ${tableName} WHERE id = ?`, [id]);
      removed++;
    }
  } catch {
    // Table may not exist yet on fresh install
  }
  return removed;
}

/**
 * Runs a non-destructive AVG Art. 5(1)(e) & Art. 9 data retention pass:
 * 1. Anonymizes ONLY handled/completed belafspraken older than retentionDays inside the encrypted CRM vault.
 * 2. Prunes operational performance & search audit logs older than operationalLogRetentionDays.
 * 3. Prunes anonymous daily content analytics rows older than analyticsRetentionDays and removes any legacy session table.
 * Active member records, open requests, donations accounting, and council dossiers are NEVER deleted.
 * Protected against concurrent/multi-worker overlap via in-process guard + atomic file lock.
 */
export function runAvgRetentionPass(overrides?: Partial<AvgRetentionConfig>): AvgRetentionRunResult {
  const base = getAvgRetentionConfig();
  const config: AvgRetentionConfig = {
    belafspraakRetentionDays: overrides?.belafspraakRetentionDays ?? base.belafspraakRetentionDays,
    operationalLogRetentionDays: overrides?.operationalLogRetentionDays ?? base.operationalLogRetentionDays,
    analyticsRetentionDays: overrides?.analyticsRetentionDays ?? base.analyticsRetentionDays,
  };

  if (isRetentionPassRunning) {
    return {
      ranAt: new Date().toISOString(),
      config,
      belafsprakenAnonymized: 0,
      prunedPerformanceLogs: 0,
      prunedAuditSearchLogs: 0,
      prunedAnalyticsDays: 0,
      skippedReason: "already_running_in_process",
    };
  }

  const lockPath = getRetentionLockPath();
  if (!tryAcquireRetentionFileLock(lockPath)) {
    return {
      ranAt: new Date().toISOString(),
      config,
      belafsprakenAnonymized: 0,
      prunedPerformanceLogs: 0,
      prunedAuditSearchLogs: 0,
      prunedAnalyticsDays: 0,
      skippedReason: "locked_by_another_worker",
    };
  }

  isRetentionPassRunning = true;
  try {
    let belafsprakenAnonymized = 0;
    try {
      const vaultRes = bulkAnonymizeOldBelafsprakenInVault(config.belafspraakRetentionDays);
      belafsprakenAnonymized = vaultRes.anonymizedCount || 0;
    } catch (err) {
      console.warn("[AVG RETENTION] Vault belafspraak anonimisering overgeslagen:", err);
    }

    let prunedPerformanceLogs = 0;
    let prunedAuditSearchLogs = 0;
    let prunedAnalyticsDays = 0;

    const sqlite = getRawSqliteDb();
    if (sqlite) {
      const logCutoffDate = new Date(Date.now() - config.operationalLogRetentionDays * 24 * 60 * 60 * 1000);
      const logCutoffIso = logCutoffDate.toISOString();
      const logCutoffMs = logCutoffDate.getTime();
      const analyticsCutoffKey = new Date(Date.now() - config.analyticsRetentionDays * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);

      try {
        const beforeRes = sqlite.exec("SELECT COUNT(*) FROM performanceLogs WHERE timestamp < ?", [logCutoffIso]);
        const count = beforeRes?.[0]?.values?.[0]?.[0];
        prunedPerformanceLogs = typeof count === "number" ? count : 0;
        if (prunedPerformanceLogs > 0) {
          sqlite.run("DELETE FROM performanceLogs WHERE timestamp < ?", [logCutoffIso]);
        }
      } catch {
        // Ignore if performanceLogs not present
      }

      prunedAuditSearchLogs += pruneJsonTableByAge(sqlite, "councilSearchLogs", logCutoffMs);
      prunedAuditSearchLogs += pruneJsonTableByAge(sqlite, "navbarSearchLogs", logCutoffMs);
      prunedAuditSearchLogs += pruneJsonTableByAge(sqlite, "councilDocumentViews", logCutoffMs);

      try {
        const beforeAnalytics = sqlite.exec("SELECT COUNT(*) FROM contentAnalyticsDaily WHERE dateKey < ?", [
          analyticsCutoffKey,
        ]);
        const count = beforeAnalytics?.[0]?.values?.[0]?.[0];
        prunedAnalyticsDays = typeof count === "number" ? count : 0;
        if (prunedAnalyticsDays > 0) {
          sqlite.run("DELETE FROM contentAnalyticsDaily WHERE dateKey < ?", [analyticsCutoffKey]);
        }
        sqlite.run("DROP TABLE IF EXISTS contentAnalyticsSessions");
      } catch {
        // Ignore if table not present
      }

      if (
        belafsprakenAnonymized > 0 ||
        prunedPerformanceLogs > 0 ||
        prunedAuditSearchLogs > 0 ||
        prunedAnalyticsDays > 0
      ) {
        invalidateSqliteMemoryCache();
        scheduleSqlitePersist();
      }
    }

    lastRetentionResult = {
      ranAt: new Date().toISOString(),
      config,
      belafsprakenAnonymized,
      prunedPerformanceLogs,
      prunedAuditSearchLogs,
      prunedAnalyticsDays,
    };

    return lastRetentionResult;
  } finally {
    isRetentionPassRunning = false;
    releaseRetentionFileLock(lockPath);
  }
}

export function getLastAvgRetentionResult(): {
  config: AvgRetentionConfig;
  lastRun: AvgRetentionRunResult | null;
  schedulerActiveOnThisWorker: boolean;
} {
  return {
    config: getAvgRetentionConfig(),
    lastRun: lastRetentionResult,
    schedulerActiveOnThisWorker: shouldRunAvgRetentionOnThisWorker(),
  };
}

/**
 * Starts the daily non-blocking AVG retention scheduler (initial run 20s after boot, then every 24h).
 * Only activates on primary PM2 worker 0 (or standalone process) to prevent SQLite write contention.
 */
export function startAvgRetentionScheduler(): void {
  if (retentionTimer) return;
  if (!shouldRunAvgRetentionOnThisWorker()) {
    console.log(
      `[AVG RETENTION] Geplande opschoontaak overgeslagen op secundaire PM2-worker (NODE_APP_INSTANCE=${process.env.NODE_APP_INSTANCE}).`
    );
    return;
  }

  const initialTimer = setTimeout(() => {
    try {
      const res = runAvgRetentionPass();
      if (
        res.belafsprakenAnonymized > 0 ||
        res.prunedPerformanceLogs > 0 ||
        res.prunedAuditSearchLogs > 0 ||
        res.prunedAnalyticsDays > 0
      ) {
        console.log(
          `[AVG RETENTION] Automatische opschoonronde voltooid: ${res.belafsprakenAnonymized} belafspraken geanonimiseerd, ${res.prunedPerformanceLogs + res.prunedAuditSearchLogs} oude logs en ${res.prunedAnalyticsDays} oude statistiekdagen opgeruimd.`
        );
      }
    } catch (err) {
      console.warn("[AVG RETENTION] Fout bij initiële opschoonronde:", err);
    }
  }, 20_000);
  if (typeof initialTimer.unref === "function") initialTimer.unref();

  retentionTimer = setInterval(() => {
    try {
      runAvgRetentionPass();
    } catch (err) {
      console.warn("[AVG RETENTION] Fout bij periodieke opschoonronde:", err);
    }
  }, 24 * 60 * 60 * 1000);
  if (typeof retentionTimer.unref === "function") retentionTimer.unref();
}
