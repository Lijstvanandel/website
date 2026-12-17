import crypto from "node:crypto";
import express from "express";
import type { ServerRouteContext } from "../serverContext.js";
import {
  enqueueRaadkijkerSync,
  fetchMotionFullDetails,
  getRaadkijkerStatus,
  RAADKIJKER_BASE_URL,
  RaadkijkerRateLimitError,
  type RaadkijkerSyncType,
} from "../raadkijkerSyncService.js";
import {
  getMotieRadarConfig,
  getRadarClusterDetail,
  queryRadarClusters,
  recomputeMotieRadarClusters,
  saveMotieRadarConfig,
  type MotieRadarConfig,
} from "../motieRadarDecisionEngine.js";
import {
  draftSteenwijkerlandMotion,
  FreeLlmNotConfiguredError,
  isFreeLlmConfigured,
} from "../optionalFreeLlmService.js";
import { saveVaultItem } from "../vaultDatabase.js";

function safeParseJson<T = any>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function recordMotieRadarAudit(
  req: any,
  action: string,
  details: Record<string, unknown> = {}
): void {
  try {
    saveVaultItem("auditLogs", {
      id: `mrad-${crypto.randomUUID()}`,
      type: "motie_radar",
      action,
      actor: String(req?.user?.username || req?.user?.fullName || "onbekend"),
      actorId: String(req?.user?.id || ""),
      role: String(req?.user?.role || ""),
      details,
      ip: String(req?.ip || req?.socket?.remoteAddress || ""),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.warn("[MOTIE-RADAR AUDIT WARN]:", err);
  }
}

function parseOptionalInt(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n) : undefined;
}

function parseOptionalBool(raw: unknown): boolean | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const s = String(raw).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes") return true;
  if (s === "false" || s === "0" || s === "no") return false;
  return undefined;
}

function validateConfigPatch(body: any): { ok: true; patch: Partial<MotieRadarConfig> } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Ongeldig configuratie-object ontvangen." };
  }

  const patch: Partial<MotieRadarConfig> = {};

  if (body.periodMonths !== undefined) {
    const n = Number(body.periodMonths);
    if (!Number.isFinite(n) || n < 1 || n > 36) {
      return { ok: false, error: "periodMonths moet een getal tussen 1 en 36 zijn." };
    }
    patch.periodMonths = Math.round(n);
  }

  if (body.minSupportPct !== undefined) {
    const n = Number(body.minSupportPct);
    if (!Number.isFinite(n) || n < 50 || n > 100) {
      return { ok: false, error: "minSupportPct moet tussen 50 en 100 liggen." };
    }
    patch.minSupportPct = n;
  }

  if (body.broadMultiFactionMinSupportPct !== undefined) {
    const n = Number(body.broadMultiFactionMinSupportPct);
    if (!Number.isFinite(n) || n < 55 || n > 100) {
      return { ok: false, error: "broadMultiFactionMinSupportPct moet tussen 55 en 100 liggen." };
    }
    patch.broadMultiFactionMinSupportPct = n;
  }

  if (body.minMunicipalities !== undefined) {
    const n = Number(body.minMunicipalities);
    if (!Number.isFinite(n) || n < 2 || n > 25) {
      return { ok: false, error: "minMunicipalities moet tussen 2 en 25 liggen." };
    }
    patch.minMunicipalities = Math.round(n);
  }

  if (body.similarityThreshold !== undefined) {
    const n = Number(body.similarityThreshold);
    if (!Number.isFinite(n) || n < 0.25 || n > 0.92) {
      return { ok: false, error: "similarityThreshold moet tussen 0.25 en 0.92 liggen." };
    }
    patch.similarityThreshold = n;
  }

  if (body.maxDocFreqRatio !== undefined) {
    const n = Number(body.maxDocFreqRatio);
    if (!Number.isFinite(n) || n < 0.1 || n > 0.6) {
      return { ok: false, error: "maxDocFreqRatio moet tussen 0.10 en 0.60 liggen." };
    }
    patch.maxDocFreqRatio = n;
  }

  if (body.customKeywords !== undefined) {
    if (!Array.isArray(body.customKeywords) || body.customKeywords.length > 50) {
      return { ok: false, error: "customKeywords moet een lijst van maximaal 50 trefwoorden zijn." };
    }
    patch.customKeywords = body.customKeywords.map((s: any) => String(s ?? "").trim()).filter(Boolean);
  }

  if (body.customVetoTerms !== undefined) {
    if (!Array.isArray(body.customVetoTerms) || body.customVetoTerms.length > 50) {
      return { ok: false, error: "customVetoTerms moet een lijst van maximaal 50 veto-termen zijn." };
    }
    patch.customVetoTerms = body.customVetoTerms.map((s: any) => String(s ?? "").trim()).filter(Boolean);
  }

  if (body.weights !== undefined) {
    if (!body.weights || typeof body.weights !== "object" || Array.isArray(body.weights)) {
      return { ok: false, error: "weights moet een geldig object zijn." };
    }
    const keys = [
      "programMatch",
      "crossPartyBreadth",
      "nationalTrend",
      "ruralRelevance",
      "localNovelty",
    ] as const;
    const weightsPatch: Partial<MotieRadarConfig["weights"]> = {};
    for (const k of keys) {
      if (body.weights[k] !== undefined) {
        const n = Number(body.weights[k]);
        if (!Number.isFinite(n) || n < 0 || n > 3) {
          return { ok: false, error: `weights.${k} moet tussen 0 en 3 liggen.` };
        }
        weightsPatch[k] = n;
      }
    }
    patch.weights = weightsPatch as MotieRadarConfig["weights"];
  }

  return { ok: true, patch };
}

export function createMotieRadarRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();

  // GET /api/council/motie-radar/status — Raadspaneel status, laatste sync-run, voortgang & tabel-aantallen
  router.get(
    "/api/council/motie-radar/status",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    (_req: any, res: any) => {
      try {
        const status = getRaadkijkerStatus();
        return res.json({
          ...status,
          freeLlmConfigured: isFreeLlmConfigured(),
        });
      } catch (err: any) {
        console.error("[MOTIE-RADAR STATUS FOUT]:", err);
        return res.status(500).json({
          error: "Kon Motie-Radar status niet ophalen.",
        });
      }
    }
  );

  // POST /api/council/motie-radar/sync — Start asynchrone bulk of incrementele sync (alleen voorzitter/admin)
  router.post(
    "/api/council/motie-radar/sync",
    ctx.requireAuth,
    ctx.requireChairmanOrAdmin,
    (req: any, res: any) => {
      try {
        const rawType = req.body?.type ?? "bulk";
        if (rawType !== "bulk" && rawType !== "incremental") {
          return res.status(400).json({
            error: "Ongeldig synchronisatietype. Kies 'bulk' of 'incremental'.",
          });
        }
        const syncType: RaadkijkerSyncType = rawType;

        if (
          syncType === "bulk" &&
          String(process.env.RAADKIJKER_BULK_SYNC_ENABLED ?? "true").toLowerCase() === "false"
        ) {
          return res.status(400).json({
            error:
              "RaadKijker bulk-synchronisatie staat uitgeschakeld via RAADKIJKER_BULK_SYNC_ENABLED=false.",
          });
        }

        if (syncType === "incremental" && !String(process.env.RAADKIJKER_API_KEY || "").trim()) {
          return res.status(400).json({
            error:
              "RAADKIJKER_API_KEY is niet geconfigureerd. Vul een gratis sleutel in voor incrementele sync of start een bulk-sync.",
          });
        }

        const initiatedBy = String(req.user?.username || req.user?.fullName || "admin");
        const { job, isDuplicate } = enqueueRaadkijkerSync(syncType, {
          initiatedBy,
          onSyncCompleted: async (_syncResult, reportProgress) => {
            reportProgress(95, "5-poorts beslisboom herberekenen op nieuwe RaadKijker-data...");
            const recomputed = await recomputeMotieRadarClusters();
            reportProgress(
              100,
              `Synchronisatie & beslisboom voltooid (${recomputed.clustersSaved} landelijke clusters).`
            );
          },
        });

        recordMotieRadarAudit(req, "sync_started", {
          syncType,
          jobId: job.id,
          isDuplicate,
        });

        return res.status(isDuplicate ? 200 : 202).json({
          ok: true,
          isDuplicate,
          message: isDuplicate
            ? "Er loopt al een RaadKijker-synchronisatie."
            : syncType === "incremental"
              ? "Incrementele RaadKijker-synchronisatie gestart op de achtergrond."
              : "RaadKijker bulk-synchronisatie gestart op de achtergrond.",
          job: {
            id: job.id,
            type: job.type,
            status: job.status,
            progressPercent: job.progressPercent,
            currentAction: job.currentAction,
            queuedAt: job.queuedAt,
            startedAt: job.startedAt,
          },
        });
      } catch (err: any) {
        console.error("[MOTIE-RADAR SYNC START FOUT]:", err);
        return res.status(500).json({
          error: err?.message || "Kon RaadKijker-synchronisatie niet starten.",
        });
      }
    }
  );

  // GET /api/council/motie-radar/clusters — Gefilterde lijst van winnende 5-poorts clusters
  router.get(
    "/api/council/motie-radar/clusters",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    (req: any, res: any) => {
      try {
        const periodMonths = parseOptionalInt(req.query?.periodMonths);
        const minMunicipalities = parseOptionalInt(req.query?.minMunicipalities);
        const broadOnly = parseOptionalBool(req.query?.broadOnly);
        const limit = parseOptionalInt(req.query?.limit);
        const themeCategory = String(req.query?.themeCategory || "").trim() || undefined;
        const steenwijkerlandStatus =
          String(req.query?.steenwijkerlandStatus || "").trim() || undefined;
        const directionStatus = String(req.query?.directionStatus || "").trim() || undefined;
        const q = String(req.query?.q || "").trim().slice(0, 160) || undefined;

        const { clusters, total } = queryRadarClusters({
          periodMonths,
          minMunicipalities,
          broadOnly,
          themeCategory,
          steenwijkerlandStatus,
          directionStatus,
          q,
          limit,
        });

        return res.json({
          clusters,
          total,
          freeLlmConfigured: isFreeLlmConfigured(),
          attribution: {
            label: "Bron: RaadKijker",
            url: RAADKIJKER_BASE_URL,
          },
        });
      } catch (err: any) {
        console.error("[MOTIE-RADAR CLUSTERS FOUT]:", err);
        return res.status(500).json({
          error: "Kon Motie-Radar clusters niet ophalen.",
        });
      }
    }
  );

  // GET /api/council/motie-radar/clusters/:id — Detailweergave cluster + onderliggende moties + decision trace
  router.get(
    "/api/council/motie-radar/clusters/:id",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    (req: any, res: any) => {
      try {
        const clusterId = String(req.params?.id || "").trim();
        if (!clusterId || clusterId.length > 64 || !/^[a-zA-Z0-9._:-]+$/.test(clusterId)) {
          return res.status(400).json({ error: "Ongeldig cluster-ID opgegeven." });
        }

        const detail = getRadarClusterDetail(clusterId);
        if (!detail) {
          return res.status(404).json({ error: "Motie-cluster niet gevonden." });
        }

        return res.json({
          cluster: detail.cluster,
          motions: detail.motions,
          freeLlmConfigured: isFreeLlmConfigured(),
          attribution: {
            label: "Bron: RaadKijker",
            url: RAADKIJKER_BASE_URL,
          },
        });
      } catch (err: any) {
        console.error("[MOTIE-RADAR CLUSTER DETAIL FOUT]:", err);
        return res.status(500).json({
          error: "Kon details van het motie-cluster niet ophalen.",
        });
      }
    }
  );

  // POST /api/council/motie-radar/recompute — Herbereken de 5-poorts beslisboom in Worker Thread (voorzitter/admin)
  router.post(
    "/api/council/motie-radar/recompute",
    ctx.requireAuth,
    ctx.requireChairmanOrAdmin,
    async (req: any, res: any) => {
      try {
        const result = await recomputeMotieRadarClusters();

        recordMotieRadarAudit(req, "recompute", {
          targetMunicipality: result.targetMunicipality,
          scannedMotions: result.scannedMotions,
          clustersSaved: result.clustersSaved,
          clustersExcludedByVeto: result.clustersExcludedByVeto,
          durationMs: result.workerStats.durationMs,
        });

        return res.json({
          ok: true,
          computedAt: result.computedAt,
          targetMunicipality: result.targetMunicipality,
          scannedMotions: result.scannedMotions,
          gate1Passed: result.gate1Passed,
          gate2Passed: result.gate2Passed,
          clustersBeforeGate4: result.clustersBeforeGate4,
          clustersExcludedByVeto: result.clustersExcludedByVeto,
          clustersSaved: result.clustersSaved,
          workerStats: result.workerStats,
        });
      } catch (err: any) {
        console.error("[MOTIE-RADAR RECOMPUTE FOUT]:", err);
        return res.status(500).json({
          error: err?.message || "Herberekening van de Motie-Radar beslisboom is mislukt.",
        });
      }
    }
  );

  // GET /api/council/motie-radar/config — Actieve drempels, wegingen, trefwoorden & veto-termen
  router.get(
    "/api/council/motie-radar/config",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    (_req: any, res: any) => {
      try {
        const { config, updatedAt } = getMotieRadarConfig();
        return res.json({
          config,
          updatedAt,
          freeLlmConfigured: isFreeLlmConfigured(),
        });
      } catch (err: any) {
        console.error("[MOTIE-RADAR CONFIG GET FOUT]:", err);
        return res.status(500).json({
          error: "Kon Motie-Radar configuratie niet ophalen.",
        });
      }
    }
  );

  // PUT /api/council/motie-radar/config — Pas drempels, wegingen, customKeywords of customVetoTerms aan (voorzitter/admin)
  router.put(
    "/api/council/motie-radar/config",
    ctx.requireAuth,
    ctx.requireChairmanOrAdmin,
    async (req: any, res: any) => {
      try {
        const validation = validateConfigPatch(req.body);
        if (!validation.ok) {
          return res.status(400).json({ error: validation.error });
        }

        const { config, updatedAt } = saveMotieRadarConfig(validation.patch);
        const shouldRecompute = req.body?.recompute === true;

        let recomputeSummary: any = null;
        if (shouldRecompute) {
          const r = await recomputeMotieRadarClusters();
          recomputeSummary = {
            computedAt: r.computedAt,
            clustersSaved: r.clustersSaved,
            clustersExcludedByVeto: r.clustersExcludedByVeto,
            durationMs: r.workerStats.durationMs,
          };
        }

        recordMotieRadarAudit(req, "config_updated", {
          updatedFields: Object.keys(validation.patch),
          recomputed: shouldRecompute,
        });

        return res.json({
          ok: true,
          config,
          updatedAt,
          ...(recomputeSummary ? { recompute: recomputeSummary } : {}),
        });
      } catch (err: any) {
        console.error("[MOTIE-RADAR CONFIG PUT FOUT]:", err);
        return res.status(500).json({
          error: err?.message || "Kon Motie-Radar configuratie niet opslaan.",
        });
      }
    }
  );

  // POST /api/council/motie-radar/clusters/:id/draft-ai — Optionele gratis LLM conceptmotie (alleen actief bij FREE_LLM_BASE_URL)
  router.post(
    "/api/council/motie-radar/clusters/:id/draft-ai",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    async (req: any, res: any) => {
      try {
        if (!isFreeLlmConfigured()) {
          return res.status(503).json({
            error:
              "Optionele AI-conceptmotie is niet ingeschakeld. Configureer een gratis OpenAI-compatibele endpoint (FREE_LLM_BASE_URL) in .env om deze optie te gebruiken.",
            freeLlmConfigured: false,
          });
        }

        const clusterId = String(req.params?.id || "").trim();
        if (!clusterId || clusterId.length > 64 || !/^[a-zA-Z0-9._:-]+$/.test(clusterId)) {
          return res.status(400).json({ error: "Ongeldig cluster-ID opgegeven." });
        }

        const detail = getRadarClusterDetail(clusterId);
        if (!detail) {
          return res.status(404).json({ error: "Motie-cluster niet gevonden." });
        }

        const repMotion =
          detail.motions.find((m) => m.id === detail.cluster.representativeMotionId) ||
          detail.motions[0];
        const providedText =
          typeof req.body?.fullMotionText === "string" && req.body.fullMotionText.trim()
            ? req.body.fullMotionText.trim().slice(0, 12_000)
            : repMotion?.fullText || repMotion?.summaryText || null;

        const draft = await draftSteenwijkerlandMotion(detail.cluster, providedText);

        recordMotieRadarAudit(req, "draft_ai_generated", {
          clusterId,
          municipalityName: draft.municipalityName,
          model: draft.model,
        });

        return res.json({
          ok: true,
          draft,
        });
      } catch (err: any) {
        if (err instanceof FreeLlmNotConfiguredError) {
          return res.status(503).json({
            error: err.message,
            freeLlmConfigured: false,
          });
        }
        console.error("[MOTIE-RADAR DRAFT-AI FOUT]:", err);
        return res.status(502).json({
          error:
            err?.message ||
            "Kon geen conceptmotie genereren via de geconfigureerde gratis LLM-endpoint.",
        });
      }
    }
  );

  // GET /api/council/motie-radar/motions/:id — Gecachete motie of on-demand volledige tekst via RaadKijker API v2
  router.get(
    "/api/council/motie-radar/motions/:id",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    async (req: any, res: any) => {
      try {
        const motionId = String(req.params?.id || "").trim();
        if (!motionId || motionId.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(motionId)) {
          return res.status(400).json({ error: "Ongeldig motie-ID opgegeven." });
        }

        const result = await fetchMotionFullDetails(motionId);
        if (!result.motion) {
          return res.status(404).json({
            error: result.error || "Motie niet gevonden in de lokale cache of bij RaadKijker.",
            fullTextAvailable: false,
            missingApiKey: result.missingApiKey,
          });
        }

        return res.status(200).json({
          motion: {
            ...result.motion,
            fullText: result.motion.full_text || null,
            proposers: safeParseJson(result.motion.proposers_json),
            votesSummary: safeParseJson(result.motion.votes_summary_json),
          },
          fullTextAvailable: result.fullTextAvailable,
          missingApiKey: result.missingApiKey,
          fromCache: result.fromCache,
          ...(result.error ? { warning: result.error } : {}),
          attribution: {
            label: "Bron: RaadKijker",
            url: RAADKIJKER_BASE_URL,
          },
        });
      } catch (err: any) {
        if (err instanceof RaadkijkerRateLimitError) {
          return res.status(429).json({
            error: err.message,
            code: err.code,
            retryAfterMs: err.retryAfterMs,
          });
        }
        console.error("[MOTIE-RADAR MOTION DETAIL FOUT]:", err);
        return res.status(500).json({
          error: err?.message || "Kon motiedetails niet ophalen.",
        });
      }
    }
  );

  return router;
}
