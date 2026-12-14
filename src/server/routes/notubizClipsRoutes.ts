import express from "express";
import type { ServerRouteContext } from "../serverContext.js";
import {
  cancelNotubizClipSync,
  dismissPendingNotubizClip,
  getNotubizClipSyncStatus,
  getPendingNotubizClips,
  publishPendingNotubizClip,
  reclipPendingNotubizClip,
  startNotubizClipSync,
} from "../notubizVideoClipperService.js";

export function createNotubizClipsRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const { getDb, saveDb, requireAuth, requireBoardOrAdmin } = ctx;

  // 1. Live sync status & logs for NotuBiz speaker contribution clipper
  router.get("/api/admin/notubiz-clips/status", requireAuth, requireBoardOrAdmin, (_req, res) => {
    return res.json(getNotubizClipSyncStatus());
  });

  // 2. Start background scan & FFmpeg clip extraction for configured NotuBiz speakers
  router.post("/api/admin/notubiz-clips/sync", requireAuth, requireBoardOrAdmin, (req, res) => {
    const body = req.body || {};
    const maxMeetings =
      body.maxMeetings !== undefined && Number.isFinite(Number(body.maxMeetings))
        ? Math.max(1, Math.min(60, Math.round(Number(body.maxMeetings))))
        : 20;
    const maxClipsPerRun =
      body.maxClipsPerRun !== undefined && Number.isFinite(Number(body.maxClipsPerRun))
        ? Math.max(1, Math.min(40, Math.round(Number(body.maxClipsPerRun))))
        : 15;
    const includeHistorical = body.includeHistorical === undefined ? true : Boolean(body.includeHistorical);
    const onlySpeakerIds = Array.isArray(body.onlySpeakerIds)
      ? body.onlySpeakerIds.map((x: unknown) => String(x || "").trim()).filter(Boolean)
      : undefined;
    const burnSubtitles =
      body.burnSubtitles === undefined ? undefined : Boolean(body.burnSubtitles);
    const minDurationSec =
      body.minDurationSec !== undefined && Number.isFinite(Number(body.minDurationSec))
        ? Math.max(3, Math.min(300, Math.round(Number(body.minDurationSec))))
        : undefined;

    const result = startNotubizClipSync({
      maxMeetings,
      maxClipsPerRun,
      includeHistorical,
      onlySpeakerIds,
      burnSubtitles,
      minDurationSec,
    });

    if (!result.started && result.status.isRunning) {
      return res.status(200).json({ success: true, alreadyRunning: true, ...result });
    }
    if (!result.started) {
      return res.status(400).json({ error: result.message, status: result.status });
    }
    return res.status(202).json({ success: true, ...result });
  });

  // 3. Cancel active clip scan
  router.post("/api/admin/notubiz-clips/cancel", requireAuth, requireBoardOrAdmin, (_req, res) => {
    const status = cancelNotubizClipSync();
    return res.json({ success: true, status });
  });

  // 4. List "Nog in te stellen" pending NotuBiz clips
  router.get("/api/admin/notubiz-clips", requireAuth, requireBoardOrAdmin, (req, res) => {
    const includeAll = req.query.includeAll === "1" || req.query.includeAll === "true";
    const clips = getPendingNotubizClips({ includeAll });
    return res.json({
      clips,
      pendingCount: clips.filter((c) => c.status === "pending").length,
      syncStatus: getNotubizClipSyncStatus(),
    });
  });

  // 5. Re-clip an existing pending item with adjusted timestamps or burned-in CC toggle
  router.post("/api/admin/notubiz-clips/:id/reclip", requireAuth, requireBoardOrAdmin, async (req, res) => {
    try {
      const clipId = String(req.params.id || "").trim();
      const body = req.body || {};
      const updated = await reclipPendingNotubizClip(clipId, {
        clipStartSec: body.clipStartSec !== undefined ? Number(body.clipStartSec) : undefined,
        clipEndSec: body.clipEndSec !== undefined ? Number(body.clipEndSec) : undefined,
        burnSubtitles: body.burnSubtitles !== undefined ? Boolean(body.burnSubtitles) : undefined,
      });
      return res.json({ success: true, clip: updated });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || "Opnieuw knippen mislukt." });
    }
  });

  // 6. Publish a pending clip into db.videos (with title, wijkSlug, standpunt, fractielid & CC track)
  router.post("/api/admin/notubiz-clips/:id/publish", requireAuth, requireBoardOrAdmin, async (req, res) => {
    try {
      const clipId = String(req.params.id || "").trim();
      const body = req.body || {};
      const fractieledenIds = Array.isArray(body.fractieledenIds)
        ? body.fractieledenIds.map((x: unknown) => String(x || "").trim()).filter(Boolean)
        : body.fractielidId
          ? [String(body.fractielidId).trim()]
          : undefined;

      const result = await publishPendingNotubizClip(
        clipId,
        {
          title: String(body.title || "").trim(),
          description: body.description !== undefined ? String(body.description) : undefined,
          category: body.category ? String(body.category).trim() : "Raadsdebat",
          date: body.date ? String(body.date).trim() : undefined,
          wijkSlug: body.wijkSlug ? String(body.wijkSlug).trim() : null,
          fractieledenIds,
          hoofdstukNr: body.hoofdstukNr ?? null,
          standpuntNr: body.standpuntNr ?? null,
          standpuntTitel: body.standpuntTitel ? String(body.standpuntTitel).trim() : null,
        },
        { getDb, saveDb }
      );
      return res.status(201).json({ success: true, video: result.video, clip: result.clip });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || "Publiceren van videobijdrage mislukt." });
    }
  });

  // 7. Dismiss / delete a pending clip (remembers speakerIndexId so it won't be re-imported)
  router.delete("/api/admin/notubiz-clips/:id", requireAuth, requireBoardOrAdmin, (req, res) => {
    const clipId = String(req.params.id || "").trim();
    const resDel = dismissPendingNotubizClip(clipId);
    if (!resDel.deleted) {
      return res.status(404).json({ error: "Bijdrage niet gevonden." });
    }
    return res.json({ success: true, ...resDel });
  });

  return router;
}
