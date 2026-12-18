import crypto from "node:crypto";
import path from "node:path";
import express from "express";
import multer from "multer";
import type { ServerRouteContext } from "../serverContext.js";
import {
  enqueueRaadkijkerSync,
  fetchMotionFullDetails,
  getRaadkijkerStatus,
  normalizeRaadkijkerSourceUrl,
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
import {
  ConfidentialityConfirmationRequiredError,
  createPendingAmendmentScanRow,
  detectConfidentialitySignals,
  findCachedAmendmentScan,
  GeminiApiKeyMissingError,
  GeminiBillingRequiredError,
  GeminiQuotaExceededError,
  getAmendmentScanById,
  InsufficientProposalTextError,
  isAmendmentScannerGeminiConfigured,
  listAmendmentScansForTopic,
  MIN_PROPOSAL_TEXT_CHARS,
  resolveTopicDocumentText,
  runAmendmentScan,
} from "../amendmentScannerService.js";
import { validateUploadedFileBuffer } from "../uploadValidation.js";
import { parsePdfBuffer } from "../documentTextExtractor.js";
import { globalBackgroundJobQueue } from "../backgroundJobQueue.js";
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

        const normalizedSourceUrl = normalizeRaadkijkerSourceUrl(
          result.motion.source_url,
          result.motion.id
        );

        return res.status(200).json({
          motion: {
            ...result.motion,
            source_url: normalizedSourceUrl,
            sourceUrl: normalizedSourceUrl,
            documentUrl: result.motion.document_url || null,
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

  // ============================================================================
  // AMENDEMENTEN-SCANNER OP RAADSVOORSTELLEN (RAADKIJKER + GEMINI API)
  // ============================================================================

  const amendmentPdfUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 25 * 1024 * 1024, // 25 MB max
      files: 1,
    },
  });

  const handleOptionalPdfUpload: express.RequestHandler = (req, res, next) => {
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    if (!contentType.includes("multipart/form-data")) {
      return next();
    }
    amendmentPdfUpload.any()(req, res, (err: any) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({
            error: "Het geüploade PDF-bestand is te groot (maximaal 25 MB toegestaan).",
          });
        }
        return res.status(400).json({
          error: err?.message || "Bestandsupload kon niet worden verwerkt.",
        });
      }
      return next();
    });
  };

  function getUploadedPdfFile(req: any): Express.Multer.File | null {
    if (req.file) return req.file as Express.Multer.File;
    if (Array.isArray(req.files) && req.files.length > 0) {
      return req.files[0] as Express.Multer.File;
    }
    return null;
  }

  async function executeAmendmentScanRequest(
    req: any,
    res: any,
    explicitTopicId: string | null
  ) {
    try {
      const confirmedPublic = parseOptionalBool(req.body?.confirmedPublic) === true;
      const forceRescan = parseOptionalBool(req.body?.forceRescan) === true;
      const topicId =
        explicitTopicId ||
        (typeof req.body?.topicId === "string" && req.body.topicId.trim()
          ? req.body.topicId.trim()
          : null);
      const uploadedFile = getUploadedPdfFile(req);
      const documentId =
        typeof req.body?.documentId === "string" && req.body.documentId.trim()
          ? req.body.documentId.trim()
          : null;

      let sourceType: "topic_document" | "uploaded_pdf";
      let sourceFilename: string;
      let proposalText = "";
      let pdfBuffer: Buffer | undefined;
      let sourceSha256 = "";

      if (uploadedFile) {
        const origName = String(uploadedFile.originalname || "raadsvoorstel.pdf").trim();
        const ext = path.extname(origName).toLowerCase();
        if (ext !== ".pdf") {
          return res.status(400).json({
            error: "Alleen PDF-bestanden (.pdf) worden ondersteund voor de Amendementen-Scanner.",
          });
        }
        const validation = validateUploadedFileBuffer(uploadedFile.buffer, origName, "document");
        if (!validation.valid) {
          return res.status(400).json({
            error: validation.reason || "Geüpload bestand is geen geldige PDF.",
          });
        }

        sourceType = "uploaded_pdf";
        sourceFilename = path.basename(origName);
        pdfBuffer = uploadedFile.buffer;
        sourceSha256 = crypto.createHash("sha256").update(pdfBuffer).digest("hex");
        proposalText = (await parsePdfBuffer(pdfBuffer)).trim();
      } else if (topicId && documentId) {
        const dbJson = ctx.getDb();
        const rawTopics = Array.isArray(dbJson?.councilAgendaTopics) ? dbJson.councilAgendaTopics : [];
        const decodedTopicId = decodeURIComponent(topicId);
        const topic = rawTopics.find(
          (t: any) => String(t.id) === topicId || String(t.id) === decodedTopicId
        );
        if (!topic) {
          return res.status(404).json({ error: "Agendapunt niet gevonden." });
        }

        const resolved = await resolveTopicDocumentText(topic, documentId);
        sourceType = "topic_document";
        sourceFilename = resolved.filename;
        proposalText = resolved.text.trim();
        sourceSha256 = resolved.sha256;
      } else {
        return res.status(400).json({
          error: "Selecteer een gekoppeld raadsdocument of upload een Raadsvoorstel-PDF.",
        });
      }

      if (proposalText.length < MIN_PROPOSAL_TEXT_CHARS) {
        return res.status(422).json({
          error: `Dit document bevat te weinig leesbare tekst (${proposalText.length} tekens; minimaal ${MIN_PROPOSAL_TEXT_CHARS} vereist). Mogelijk is de PDF een gescande afbeelding zonder tekstlaag (OCR).`,
          code: "INSUFFICIENT_TEXT",
          extractedChars: proposalText.length,
        });
      }

      // Confidentiality protection BEFORE sending anything to Gemini
      const confCheck = detectConfidentialitySignals(proposalText, sourceFilename);
      if (confCheck.hasSignals && !confirmedPublic) {
        recordMotieRadarAudit(req, "amendment_scan_confidentiality_blocked", {
          topicId,
          sourceFilename,
          severity: confCheck.severity,
          isAttachmentReferenceOnly: confCheck.isAttachmentReferenceOnly,
        });
        return res.status(409).json({
          requiresPublicConfirmation: true,
          confidentialityWarning: confCheck,
          sourceFilename,
          sourceSha256,
          error: confCheck.summary,
        });
      }

      // Check SQLite cache on (topic_id, source_sha256) before spending Gemini quota
      if (!forceRescan) {
        const cached = findCachedAmendmentScan(topicId, sourceSha256);
        if (cached) {
          recordMotieRadarAudit(req, "amendment_scan_cache_hit", {
            scanId: cached.id,
            topicId,
            sourceFilename,
          });
          return res.status(200).json({
            ok: true,
            fromCache: true,
            scanId: cached.id,
            scan: cached,
            attribution: {
              label: "Bron: RaadKijker — de officiële gemeentelijke bron is altijd leidend.",
              url: RAADKIJKER_BASE_URL,
            },
          });
        }
      }

      // Verify a Gemini API key (free-tier or default) upfront so the user receives immediate feedback
      if (!isAmendmentScannerGeminiConfigured()) {
        return res.status(503).json({
          error:
            "Geen Gemini API-sleutel gevonden op de server. Stel een gratis Google Gemini API-sleutel in via GEMINI_FREE_API_KEY (of GEMINI_API_KEY) in .env om de Amendementen-Scanner te gebruiken.",
          code: "GEMINI_API_KEY_MISSING",
        });
      }

      const scanId = `amscan_${crypto.randomUUID()}`;
      const pendingScan = createPendingAmendmentScanRow({
        scanId,
        topicId,
        sourceType,
        sourceFilename,
        sourceSha256,
        createdByUserId: req.user?.id ? String(req.user.id) : null,
      });

      recordMotieRadarAudit(req, "amendment_scan_started", {
        scanId,
        topicId,
        sourceType,
        sourceFilename,
        confirmedPublic,
        forceRescan,
      });

      const runTask = () =>
        runAmendmentScan(
          {
            scanId,
            topicId,
            sourceType,
            sourceFilename,
            sourceSha256,
            proposalText,
            pdfBuffer,
            confirmedPublic: true,
            forceRescan: true,
            createdByUserId: req.user?.id ? String(req.user.id) : null,
          },
          {
            onProgress: (p) => {
              // Progress is tracked live in-memory by amendmentScannerService & surfaced via GET /amendment-scans/:scanId
              void p;
            },
          }
        );

      if (parseOptionalBool(req.query?.sync) === true) {
        const completed = await runTask();
        return res.status(200).json({
          ok: true,
          fromCache: false,
          scanId: completed.id,
          scan: completed,
          attribution: {
            label: "Bron: RaadKijker — de officiële gemeentelijke bron is altijd leidend.",
            url: RAADKIJKER_BASE_URL,
          },
        });
      }

      // Queue asynchronously on backgroundJobQueue for clean lifecycle management & zero proxy timeout risk
      globalBackgroundJobQueue.enqueue(
        "AMENDMENT_SCAN",
        `amendment-scan-${scanId}`,
        async (job) => {
          globalBackgroundJobQueue.updateProgress(job.id, 15, "1. Raadsvoorstel ontleden...");
          const completed = await runAmendmentScan(
            {
              scanId,
              topicId,
              sourceType,
              sourceFilename,
              sourceSha256,
              proposalText,
              pdfBuffer,
              confirmedPublic: true,
              forceRescan: true,
              createdByUserId: req.user?.id ? String(req.user.id) : null,
            },
            {
              onProgress: (p) => {
                globalBackgroundJobQueue.updateProgress(job.id, p.percent, `${p.stageLabel}: ${p.detail}`);
              },
            }
          );
          globalBackgroundJobQueue.updateProgress(
            job.id,
            100,
            `Scan voltooid (${completed.matches.length} geverifieerde amendementen).`
          );
          return completed;
        },
        {
          initiatedBy: String(req.user?.username || req.user?.fullName || "raadslid"),
          initialAction: `Amendementen-Scanner gestart voor ${sourceFilename}`,
        }
      );

      return res.status(202).json({
        ok: true,
        fromCache: false,
        scanId,
        scan: pendingScan,
        attribution: {
          label: "Bron: RaadKijker — de officiële gemeentelijke bron is altijd leidend.",
          url: RAADKIJKER_BASE_URL,
        },
      });
    } catch (err: any) {
      if (err instanceof ConfidentialityConfirmationRequiredError) {
        return res.status(409).json({
          requiresPublicConfirmation: true,
          confidentialityWarning: err.check,
          sourceFilename: err.sourceFilename,
          sourceSha256: err.sourceSha256,
          error: err.message,
        });
      }
      if (err instanceof InsufficientProposalTextError) {
        return res.status(422).json({
          error: err.message,
          code: "INSUFFICIENT_TEXT",
          extractedChars: err.extractedChars,
        });
      }
      if (err instanceof GeminiApiKeyMissingError) {
        return res.status(503).json({
          error: err.message,
          code: "GEMINI_API_KEY_MISSING",
        });
      }
      if (err instanceof GeminiQuotaExceededError) {
        return res.status(429).json({
          error: err.message,
          code: "GEMINI_QUOTA_EXCEEDED",
          retryAfterMs: err.retryAfterMs,
        });
      }
      if (err instanceof GeminiBillingRequiredError) {
        return res.status(402).json({
          error: err.message,
          code: "GEMINI_BILLING_REQUIRED",
          keySource: err.keySource,
        });
      }
      console.error("[AMENDEMENTEN-SCANNER ROUTE FOUT]:", err);
      return res.status(500).json({
        error: err?.message || "Fout bij het starten van de Amendementen-Scanner.",
      });
    }
  }

  // POST /api/council/topics/:topicId/amendment-scan
  router.post(
    "/api/council/topics/:topicId/amendment-scan",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    handleOptionalPdfUpload,
    async (req: any, res: any) => {
      const topicId = String(req.params?.topicId || "").trim();
      if (!topicId || topicId.length > 200) {
        return res.status(400).json({ error: "Ongeldig agendapunt-ID." });
      }
      return executeAmendmentScanRequest(req, res, topicId);
    }
  );

  // POST /api/council/amendment-scan/upload
  router.post(
    "/api/council/amendment-scan/upload",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    handleOptionalPdfUpload,
    async (req: any, res: any) => {
      return executeAmendmentScanRequest(req, res, null);
    }
  );

  // GET /api/council/topics/:topicId/amendment-scans
  router.get(
    "/api/council/topics/:topicId/amendment-scans",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    (req: any, res: any) => {
      try {
        const topicId = String(req.params?.topicId || "").trim();
        if (!topicId || topicId.length > 200) {
          return res.status(400).json({ error: "Ongeldig agendapunt-ID." });
        }
        const scans = listAmendmentScansForTopic(topicId);
        return res.json({
          scans,
          geminiConfigured: isAmendmentScannerGeminiConfigured(),
          attribution: {
            label: "Bron: RaadKijker — de officiële gemeentelijke bron is altijd leidend.",
            url: RAADKIJKER_BASE_URL,
          },
        });
      } catch (err: any) {
        console.error("[AMENDEMENTEN-SCANNER LIST FOUT]:", err);
        return res.status(500).json({ error: "Kon eerdere amendement-scans niet ophalen." });
      }
    }
  );

  // GET /api/council/amendment-scans/:scanId
  router.get(
    "/api/council/amendment-scans/:scanId",
    ctx.requireAuth,
    ctx.requireCouncilOrAdmin,
    (req: any, res: any) => {
      try {
        const scanId = String(req.params?.scanId || "").trim();
        if (!scanId || scanId.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(scanId)) {
          return res.status(400).json({ error: "Ongeldig scan-ID." });
        }
        const scan = getAmendmentScanById(scanId);
        if (!scan) {
          return res.status(404).json({ error: "Amendement-scan niet gevonden." });
        }
        return res.json({
          scan,
          attribution: {
            label: "Bron: RaadKijker — de officiële gemeentelijke bron is altijd leidend.",
            url: RAADKIJKER_BASE_URL,
          },
        });
      } catch (err: any) {
        console.error("[AMENDEMENTEN-SCANNER DETAIL FOUT]:", err);
        return res.status(500).json({ error: "Kon scanstatus niet ophalen." });
      }
    }
  );

  return router;
}
