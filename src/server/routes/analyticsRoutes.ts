import express from "express";
import rateLimit from "express-rate-limit";
import {
  recordPerformanceLog,
  getPerformanceLogs,
  getPerformanceStats,
  clearPerformanceLogs,
  exportPerformanceLogs,
} from "../sqliteDatabase.js";
import {
  recordPrivacySafeEngagement,
  getAdminContentAnalyticsReport,
  exportAdminContentAnalyticsCsv,
  clearAllContentAnalytics,
} from "../contentAnalyticsService.js";
import {
  getLastAvgRetentionResult,
  runAvgRetentionPass,
} from "../avgRetentionService.js";

export interface AnalyticsRouterDeps {
  getDb: () => any;
  requireAuth: express.RequestHandler;
  requireAdmin: express.RequestHandler;
  getClientIp: (req: any) => string;
  realIpKeyGenerator: (req: any) => string;
}

/**
 * Modular Express Router for:
 * - Visitor performance diagnostics (admin-protected read/export/clear)
 * - AVG Art. 9 cookie-free, RAM-deduplicated video & article reach/dwell analytics
 * - AVG automated retention status & manual trigger (admin-protected)
 */
export function createAnalyticsRouter(deps: AnalyticsRouterDeps): express.Router {
  const { getDb, requireAuth, requireAdmin, getClientIp, realIpKeyGenerator } = deps;
  const router = express.Router();

  const analyticsPingLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: realIpKeyGenerator,
    message: { error: "Te veel verzoeken" },
  });

  // Public endpoint for browser telemetry & client-side transition monitoring
  router.post("/api/telemetry/performance-logs", analyticsPingLimiter, (req: any, res: any) => {
    try {
      const ip = getClientIp(req);
      const userAgent = String(req.headers["user-agent"] || "");
      const body = req.body;

      if (!body) {
        return res.status(400).json({ error: "Geen logdata ontvangen" });
      }

      const items = Array.isArray(body) ? body.slice(0, 50) : [body];
      let recordedCount = 0;

      for (const item of items) {
        if (item && typeof item === "object") {
          recordPerformanceLog({
            ...item,
            ip,
            userAgent,
          });
          recordedCount++;
        }
      }

      return res.status(200).json({ success: true, recordedCount });
    } catch (err: any) {
      console.error("[TELEMETRY] Fout bij verwerken prestatielogs:", err);
      return res.status(500).json({ error: "Fout bij opslaan prestatielog" });
    }
  });

  // Admin endpoint: retrieve filtered logs & aggregate performance metrics
  router.get("/api/admin/performance-logs", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit || "500", 10)));
      const visitorId = req.query.visitorId ? String(req.query.visitorId).trim() : undefined;
      const status = req.query.status ? String(req.query.status).trim() : undefined;
      const logPath = req.query.path ? String(req.query.path).trim() : undefined;
      const hasErrorsOnly = req.query.hasErrorsOnly === "true" || req.query.hasErrorsOnly === "1";

      const logs = getPerformanceLogs({
        limit,
        visitorId,
        status,
        path: logPath,
        hasErrorsOnly,
      });

      const stats = getPerformanceStats();

      return res.json({
        logs,
        stats,
        total: logs.length,
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Fout bij ophalen prestatielogs: " + err.message });
    }
  });

  // Admin endpoint: Export logs as CSV or JSON file download
  router.get("/api/admin/performance-logs/export", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const format = req.query.format === "json" ? "json" : "csv";
      const dateStr = new Date().toISOString().split("T")[0];
      const exportedData = exportPerformanceLogs(format);

      if (format === "json") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="bezoekers_laadtijden_logs_${dateStr}.json"`);
      } else {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="bezoekers_laadtijden_logs_${dateStr}.csv"`);
      }

      return res.send(exportedData);
    } catch (err: any) {
      return res.status(500).json({ error: "Fout bij exporteren prestatielogs: " + err.message });
    }
  });

  // Admin endpoint: Clear all stored performance logs
  router.delete("/api/admin/performance-logs", requireAuth, requireAdmin, (_req: any, res: any) => {
    try {
      const success = clearPerformanceLogs();
      return res.json({ success, message: "Alle bezoeker prestatielogs zijn succesvol gewist." });
    } catch (err: any) {
      return res.status(500).json({ error: "Fout bij wissen prestatielogs: " + err.message });
    }
  });

  // AVG Art. 9 Compliant Video & Article Reach / Dwell Analytics
  // Strictly ignores Authorization / Cookie headers — zero member/account linkage
  router.post(
    "/api/analytics/engagement",
    analyticsPingLimiter,
    express.text({ type: ["text/plain"], limit: "8kb" }),
    (req: any, res: any) => {
      try {
        let payload = req.body;
        if (typeof payload === "string") {
          try {
            payload = JSON.parse(payload);
          } catch {
            return res.status(400).json({ recorded: false, reason: "invalid_json" });
          }
        }
        if (!payload || typeof payload !== "object") {
          return res.status(400).json({ recorded: false, reason: "invalid_payload" });
        }

        const result = recordPrivacySafeEngagement(
          {
            contentType: payload.contentType,
            contentId: payload.contentId,
            visitToken: payload.visitToken,
            title: payload.title,
            memberId: payload.memberId,
            dwellSeconds: payload.dwellSeconds,
            watchSeconds: payload.watchSeconds,
            durationSeconds: payload.durationSeconds,
            progressPct: payload.progressPct,
          },
          {
            clientIp: getClientIp(req),
            userAgent: String(req.headers["user-agent"] || ""),
            dntHeader: String(req.headers["dnt"] || ""),
            gpcHeader: String(req.headers["sec-gpc"] || ""),
          }
        );

        res.setHeader("Cache-Control", "no-store");
        return res.status(200).json(result);
      } catch {
        return res.status(200).json({ recorded: false });
      }
    }
  );

  router.get("/api/admin/analytics/content", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const rawDays = String(req.query.days || "30").toLowerCase().trim();
      let rangeDays: number | "all" = 30;
      if (rawDays === "all") {
        rangeDays = "all";
      } else {
        const parsed = parseInt(rawDays, 10);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 3650) {
          rangeDays = parsed;
        }
      }

      const db = getDb();
      const report = getAdminContentAnalyticsReport(db, rangeDays);
      res.setHeader("Cache-Control", "no-store");
      return res.json(report);
    } catch (err: any) {
      return res.status(500).json({ error: "Kon bereikstatistieken niet laden: " + (err?.message || err) });
    }
  });

  router.get("/api/admin/analytics/content/export", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const rawDays = String(req.query.days || "30").toLowerCase().trim();
      const rangeDays: number | "all" =
        rawDays === "all" ? "all" : Math.max(1, Math.min(3650, parseInt(rawDays, 10) || 30));
      const db = getDb();
      const csv = exportAdminContentAnalyticsCsv(db, rangeDays);
      const dateStr = new Date().toISOString().split("T")[0];

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="bereik_videos_artikelen_${rangeDays}d_${dateStr}.csv"`
      );
      res.setHeader("Cache-Control", "no-store");
      return res.send(csv);
    } catch (err: any) {
      return res.status(500).json({ error: "Fout bij exporteren statistieken: " + (err?.message || err) });
    }
  });

  router.delete("/api/admin/analytics/content", requireAuth, requireAdmin, (_req: any, res: any) => {
    try {
      const success = clearAllContentAnalytics();
      return res.json({
        success,
        message: "Alle anonieme video- en artikelstatistieken zijn gewist.",
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Fout bij wissen statistieken: " + (err?.message || err) });
    }
  });

  // AVG Art. 9 Retention Scheduler Status & On-Demand Trigger (Admin only)
  router.get("/api/admin/avg/retention-status", requireAuth, requireAdmin, (_req: any, res: any) => {
    return res.json(getLastAvgRetentionResult());
  });

  router.post("/api/admin/avg/retention-run", requireAuth, requireAdmin, (_req: any, res: any) => {
    const result = runAvgRetentionPass();
    return res.json({ success: true, result });
  });

  return router;
}
