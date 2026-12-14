import React, { useCallback, useEffect, useState } from "react";
import {
  Scissors,
  Subtitles,
  ExternalLink,
  CheckCircle2,
  Trash2,
  Loader2,
  RefreshCw,
  Clock,
  SlidersHorizontal,
  AlertTriangle,
  Sparkles,
  Play,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { VideoPlayer } from "@/components/VideoPlayer";
import { safeJson } from "@/lib/api";
import { hoofdstukken } from "@/data/partijprogramma";
import { usePartySettings } from "@/context/PartySettingsContext";

export interface PendingNotubizClipItem {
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
  sourceSubtitlesUrl: string;
  localVideoUrl: string;
  subtitleUrl: string;
  subtitleCueCount: number;
  subtitlesPlainText: string;
  burnedSubtitles: boolean;
  clipError: string | null;
  createdAt: string;
}

interface ClipDraftForm {
  title: string;
  description: string;
  category: string;
  date: string;
  wijkSlug: string;
  fractielidId: string;
  hoofdstukNr: string;
  standpuntNr: string;
  clipStartSec: number;
  clipEndSec: number;
  burnSubtitles: boolean;
  showTrim: boolean;
}

interface NotubizPendingClipsPanelProps {
  token: string;
  fractieleden: Array<{ id: string | number; name: string; role?: string }>;
  stadswijken: Array<{ slug: string; naam: string; type?: string }>;
  dorpenEnKernen: Array<{ slug: string; naam: string; type?: string }>;
  overigeWijken: Array<{ slug: string; naam: string; type?: string }>;
  onVideoPublished: () => void;
  onPendingCountChange?: (count: number) => void;
}

function formatHms(sec: number): string {
  const safe = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const NotubizPendingClipsPanel: React.FC<NotubizPendingClipsPanelProps> = ({
  token,
  fractieleden,
  stadswijken,
  dorpenEnKernen,
  overigeWijken,
  onVideoPublished,
  onPendingCountChange,
}) => {
  const { settings: party } = usePartySettings();
  const [clips, setClips] = useState<PendingNotubizClipItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncRunning, setSyncRunning] = useState(false);
  const [syncAction, setSyncAction] = useState("");
  const [drafts, setDrafts] = useState<Record<string, ClipDraftForm>>({});
  const [busyClipId, setBusyClipId] = useState<string | null>(null);
  const [reclippingId, setReclippingId] = useState<string | null>(null);

  const loadPendingClips = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/admin/notubiz-clips", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = await safeJson(res);
      const list: PendingNotubizClipItem[] = Array.isArray(data?.clips) ? data.clips : [];
      setClips(list);
      onPendingCountChange?.(list.length);

      if (data?.syncStatus) {
        setSyncRunning(Boolean(data.syncStatus.isRunning));
        setSyncAction(String(data.syncStatus.currentAction || ""));
      }

      setDrafts((prev) => {
        const next = { ...prev };
        for (const clip of list) {
          if (!next[clip.id]) {
            next[clip.id] = {
              title: clip.suggestedTitle || clip.agendaItemTitle || "",
              description: clip.suggestedDescription || "",
              category: "Raadsdebat",
              date: clip.meetingDate || new Date().toISOString().slice(0, 10),
              wijkSlug: clip.suggestedWijkSlug || "",
              fractielidId: clip.fractielidId || "",
              hoofdstukNr: "",
              standpuntNr: "",
              clipStartSec: clip.clipStartSec,
              clipEndSec: clip.clipEndSec,
              burnSubtitles: clip.burnedSubtitles,
              showTrim: false,
            };
          }
        }
        return next;
      });
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [token, onPendingCountChange]);

  useEffect(() => {
    void loadPendingClips();
  }, [loadPendingClips]);

  // Auto-refresh while a background NotuBiz clip scan is running
  useEffect(() => {
    if (!syncRunning) return;
    const timer = window.setInterval(() => {
      void loadPendingClips();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [syncRunning, loadPendingClips]);

  const updateDraft = (clipId: string, patch: Partial<ClipDraftForm>) => {
    setDrafts((prev) => ({
      ...prev,
      [clipId]: { ...(prev[clipId] || ({} as ClipDraftForm)), ...patch },
    }));
  };

  const handleStartQuickScan = async () => {
    try {
      const res = await fetch("/api/admin/notubiz-clips/sync", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          includeHistorical: true,
          maxMeetings: 15,
          maxClipsPerRun: 15,
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        toast.error(data?.error || "Configureer eerst insprekers in Partij-instellingen → Raadsstukken.");
        return;
      }
      setSyncRunning(true);
      setSyncAction(data?.status?.currentAction || "Bezig met ophalen & knippen...");
      toast.success(data?.message || "NotuBiz bijdragen-scan gestart!");
    } catch (err: any) {
      toast.error(err?.message || "Kon scan niet starten.");
    }
  };

  const handleReclip = async (clip: PendingNotubizClipItem) => {
    const draft = drafts[clip.id];
    if (!draft) return;
    setReclippingId(clip.id);
    try {
      const res = await fetch(`/api/admin/notubiz-clips/${encodeURIComponent(clip.id)}/reclip`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          clipStartSec: Number(draft.clipStartSec),
          clipEndSec: Number(draft.clipEndSec),
          burnSubtitles: Boolean(draft.burnSubtitles),
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.error || "Opnieuw knippen mislukt.");
      }
      if (data?.clip) {
        setClips((prev) => prev.map((c) => (c.id === clip.id ? data.clip : c)));
      }
      toast.success("Clip en CC-ondertiteling opnieuw bijgesneden!");
    } catch (err: any) {
      toast.error(err?.message || "Opnieuw knippen mislukt.");
    } finally {
      setReclippingId(null);
    }
  };

  const handlePublish = async (clip: PendingNotubizClipItem) => {
    const draft = drafts[clip.id];
    if (!draft || !draft.title.trim()) {
      toast.error("Vul eerst een titel in voor deze videobijdrage.");
      return;
    }
    setBusyClipId(clip.id);
    try {
      const selH = hoofdstukken.find((h) => String(h.nr) === String(draft.hoofdstukNr));
      const selS = selH?.standpunten.find((s) => String(s.nr) === String(draft.standpuntNr));

      const res = await fetch(`/api/admin/notubiz-clips/${encodeURIComponent(clip.id)}/publish`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: draft.title.trim(),
          description: draft.description.trim(),
          category: draft.category.trim() || "Raadsdebat",
          date: draft.date,
          wijkSlug: draft.wijkSlug || null,
          fractieledenIds: draft.fractielidId ? [draft.fractielidId] : [],
          hoofdstukNr: draft.hoofdstukNr ? Number(draft.hoofdstukNr) : null,
          standpuntNr: draft.standpuntNr ? Number(draft.standpuntNr) : null,
          standpuntTitel: selS ? selS.titel : null,
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.error || "Opslaan & publiceren mislukt.");
      }
      toast.success(`"${draft.title.trim()}" is opgeslagen en gepubliceerd inclusief CC-ondertiteling!`);
      setClips((prev) => {
        const next = prev.filter((c) => c.id !== clip.id);
        onPendingCountChange?.(next.length);
        return next;
      });
      onVideoPublished();
    } catch (err: any) {
      toast.error(err?.message || "Publiceren mislukt.");
    } finally {
      setBusyClipId(null);
    }
  };

  const handleDismiss = async (clip: PendingNotubizClipItem) => {
    setBusyClipId(clip.id);
    try {
      const res = await fetch(`/api/admin/notubiz-clips/${encodeURIComponent(clip.id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await safeJson(res);
        throw new Error(data?.error || "Verwijderen mislukt.");
      }
      toast.success("Bijdrage genegeerd en verwijderd uit de wachtrij.");
      setClips((prev) => {
        const next = prev.filter((c) => c.id !== clip.id);
        onPendingCountChange?.(next.length);
        return next;
      });
    } catch (err: any) {
      toast.error(err?.message || "Verwijderen mislukt.");
    } finally {
      setBusyClipId(null);
    }
  };

  const isNotubizParty = party.councilProvider === "notubiz";
  if (!isNotubizParty && clips.length === 0 && !syncRunning) {
    return null;
  }

  return (
    <div className="mb-8 rounded-xl border border-accent/35 bg-card overflow-hidden shadow-sm">
      <div className="p-5 border-b border-border bg-accent/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-display flex items-center gap-2 text-foreground">
            <Scissors className="w-5 h-5 text-accent" />
            Nog in te stellen (NotuBiz bijdragen)
            {clips.length > 0 && (
              <span className="ml-1 px-2 py-0.5 rounded-md text-xs font-bold bg-accent text-accent-foreground tabular-nums">
                {clips.length}
              </span>
            )}
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            Automatisch geknipte spreekbijdragen uit NotuBiz inclusief CC-ondertiteling. Kies titel, wijk/kern en standpunt en klik op <strong className="text-foreground">Opslaan &amp; Publiceren</strong>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadPendingClips()}
            className="h-8 text-xs gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncRunning ? "animate-spin" : ""}`} />
            Vernieuwen
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={syncRunning}
            onClick={() => void handleStartQuickScan()}
            className="h-8 text-xs gap-1.5"
          >
            {syncRunning ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            {syncRunning ? "Bezig met knippen..." : "Scan NotuBiz bijdragen"}
          </Button>
        </div>
      </div>

      {syncRunning && (
        <div className="px-5 py-2.5 bg-accent/10 border-b border-accent/20 text-xs text-foreground flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" />
          <span className="font-medium">{syncAction || "Bezig met scannen en knippen van bijdragen..."}</span>
        </div>
      )}

      <div className="p-5">
        {loading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="w-4 h-4 animate-spin" />
            Wachtrij laden...
          </div>
        ) : clips.length === 0 ? (
          <div className="py-6 text-center space-y-2">
            <div className="text-sm font-medium text-foreground">
              Geen openstaande NotuBiz-bijdragen om in te stellen
            </div>
            <p className="text-xs text-muted-foreground max-w-lg mx-auto">
              Zorg dat uw fractie-insprekers zijn geselecteerd in{" "}
              <strong className="text-foreground">Partij-instellingen → Raadsstukken</strong> en klik op{" "}
              <strong className="text-foreground">Scan NotuBiz bijdragen</strong> om bijdragen automatisch te knippen.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {clips.map((clip) => {
              const draft = drafts[clip.id] || {
                title: clip.suggestedTitle,
                description: clip.suggestedDescription,
                category: "Raadsdebat",
                date: clip.meetingDate,
                wijkSlug: clip.suggestedWijkSlug || "",
                fractielidId: clip.fractielidId || "",
                hoofdstukNr: "",
                standpuntNr: "",
                clipStartSec: clip.clipStartSec,
                clipEndSec: clip.clipEndSec,
                burnSubtitles: clip.burnedSubtitles,
                showTrim: false,
              };
              const selHoofdstuk = hoofdstukken.find((h) => String(h.nr) === String(draft.hoofdstukNr));
              const isBusy = busyClipId === clip.id;
              const isReclipping = reclippingId === clip.id;
              const previewUrl = clip.localVideoUrl || clip.sourceVideoUrl;

              return (
                <div
                  key={clip.id}
                  className="rounded-xl border border-border bg-background/70 p-4 lg:p-5 grid grid-cols-1 lg:grid-cols-12 gap-5"
                >
                  {/* Left column: Video preview with CC + metadata + trim */}
                  <div className="lg:col-span-5 space-y-3">
                    <div className="aspect-video bg-black rounded-lg overflow-hidden border border-border relative">
                      {previewUrl ? (
                        <VideoPlayer
                          url={previewUrl}
                          title={draft.title || clip.agendaItemTitle}
                          subtitleUrl={clip.burnedSubtitles ? undefined : (clip.subtitleUrl || undefined)}
                          hasBurnedSubtitles={Boolean(clip.burnedSubtitles)}
                          disableTracking
                          className="w-full h-full"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-xs text-white/70 p-4 text-center">
                          Geen videobron beschikbaar
                        </div>
                      )}
                    </div>

                    {clip.clipError && (
                      <div className="p-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{clip.clipError}</span>
                      </div>
                    )}

                    <div className="text-xs space-y-1.5 bg-muted/30 rounded-lg p-3 border border-border/60">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">
                          {clip.speakerName}
                          {clip.speakerParty ? ` (${clip.speakerParty})` : ""}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-mono text-muted-foreground">
                          <Clock className="w-3 h-3 text-accent" />
                          {formatHms(clip.clipStartSec)} – {formatHms(clip.clipEndSec)} ({formatHms(clip.durationSec)})
                        </span>
                      </div>

                      <div className="text-[11px] text-muted-foreground">
                        {clip.meetingTitle} · {clip.meetingDate}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {clip.subtitleUrl ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                            <Subtitles className="w-3 h-3" />
                            CC actief ({clip.subtitleCueCount} regels{clip.burnedSubtitles ? " + ingebrand" : ""})
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-muted border border-border text-muted-foreground text-[10px]">
                            Geen CC-ondertiteling gevonden bij vergadering
                          </span>
                        )}

                        {clip.meetingUrl && (
                          <a
                            href={clip.meetingUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
                          >
                            <span>Origineel op NotuBiz</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>

                    {/* Optional trim / re-clip controls */}
                    <div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => updateDraft(clip.id, { showTrim: !draft.showTrim })}
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground gap-1.5"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        {draft.showTrim ? "Verberg bijknip-opties" : "Start/eindtijd of CC-inbranden bijstellen"}
                      </Button>

                      {draft.showTrim && (
                        <div className="mt-2 p-3 rounded-lg border border-border bg-muted/20 space-y-2.5 text-xs">
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="text-[10px] font-semibold text-muted-foreground block mb-1">
                                Start (sec. in opname)
                              </label>
                              <Input
                                type="number"
                                min={0}
                                value={draft.clipStartSec}
                                onChange={(e) =>
                                  updateDraft(clip.id, { clipStartSec: Math.max(0, Number(e.target.value) || 0) })
                                }
                                className="h-8 text-xs font-mono"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] font-semibold text-muted-foreground block mb-1">
                                Einde (sec. in opname)
                              </label>
                              <Input
                                type="number"
                                min={1}
                                value={draft.clipEndSec}
                                onChange={(e) =>
                                  updateDraft(clip.id, { clipEndSec: Math.max(1, Number(e.target.value) || 1) })
                                }
                                className="h-8 text-xs font-mono"
                              />
                            </div>
                          </div>
                          <label className="flex items-center gap-2 text-[11px] text-foreground cursor-pointer">
                            <input
                              type="checkbox"
                              checked={draft.burnSubtitles}
                              onChange={(e) => updateDraft(clip.id, { burnSubtitles: e.target.checked })}
                              className="rounded border-border"
                            />
                            CC-ondertiteling ook inbranden in het MP4-beeld
                          </label>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isReclipping}
                            onClick={() => void handleReclip(clip)}
                            className="w-full h-8 text-xs gap-1.5"
                          >
                            {isReclipping ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Scissors className="w-3.5 h-3.5" />
                            )}
                            {isReclipping ? "Opnieuw knippen..." : "Opnieuw knippen met deze tijden"}
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right column: Metadata form to finalize & publish */}
                  <div className="lg:col-span-7 space-y-3.5">
                    <div>
                      <label className="text-xs font-semibold text-foreground mb-1 block">
                        Titel van de videobijdrage *
                      </label>
                      <Input
                        value={draft.title}
                        onChange={(e) => updateDraft(clip.id, { title: e.target.value })}
                        placeholder="Bijv. Wijziging APV of Woningbouw Wolfsbos"
                        className="h-9 text-sm"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-semibold text-foreground mb-1 block">
                          Spreker / Fractielid
                        </label>
                        <select
                          value={draft.fractielidId}
                          onChange={(e) => updateDraft(clip.id, { fractielidId: e.target.value })}
                          className="w-full h-9 px-3 rounded-md border border-input bg-background text-xs"
                        >
                          <option value="">Kies fractielid...</option>
                          {fractieleden.map((fl) => (
                            <option key={fl.id} value={String(fl.id)}>
                              {fl.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-foreground mb-1 block">
                          Wijk / Kern (koppeling wijkpagina)
                        </label>
                        <select
                          value={draft.wijkSlug}
                          onChange={(e) => updateDraft(clip.id, { wijkSlug: e.target.value })}
                          className="w-full h-9 px-3 rounded-md border border-input bg-background text-xs"
                        >
                          <option value="">Geen wijk / kern koppeling</option>
                          {stadswijken.length > 0 && (
                            <optgroup label={`Wijken in ${party.mapCenterName || party.municipalityName}`}>
                              {stadswijken.map((w) => (
                                <option key={w.slug} value={w.slug}>
                                  {w.naam} ({w.type || "Wijk"})
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {dorpenEnKernen.length > 0 && (
                            <optgroup label={`Dorpen & Kernen in ${party.municipalityName}`}>
                              {dorpenEnKernen.map((w) => (
                                <option key={w.slug} value={w.slug}>
                                  {w.naam} ({w.type || "Dorp"})
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {overigeWijken.length > 0 && (
                            <optgroup label="Overige gebieden">
                              {overigeWijken.map((w) => (
                                <option key={w.slug} value={w.slug}>
                                  {w.naam}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-semibold text-foreground mb-1 block">
                          Standpunt — Hoofdstuk (optioneel)
                        </label>
                        <select
                          value={draft.hoofdstukNr}
                          onChange={(e) =>
                            updateDraft(clip.id, {
                              hoofdstukNr: e.target.value,
                              standpuntNr: "",
                            })
                          }
                          className="w-full h-9 px-3 rounded-md border border-input bg-background text-xs"
                        >
                          <option value="">Geen hoofdstuk gekoppeld</option>
                          {hoofdstukken.map((h) => (
                            <option key={h.nr} value={String(h.nr)}>
                              {h.nr}. {h.titel}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-foreground mb-1 block">
                          Specifiek Standpunt
                        </label>
                        <select
                          value={draft.standpuntNr}
                          disabled={!selHoofdstuk}
                          onChange={(e) => updateDraft(clip.id, { standpuntNr: e.target.value })}
                          className="w-full h-9 px-3 rounded-md border border-input bg-background text-xs disabled:opacity-50"
                        >
                          <option value="">Kies standpunt...</option>
                          {selHoofdstuk?.standpunten.map((s) => (
                            <option key={s.nr} value={String(s.nr)}>
                              {selHoofdstuk.nr}.{s.nr} {s.titel}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-semibold text-foreground mb-1 block">Categorie</label>
                        <Input
                          value={draft.category}
                          onChange={(e) => updateDraft(clip.id, { category: e.target.value })}
                          placeholder="Raadsdebat"
                          className="h-9 text-xs"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-foreground mb-1 block">Datum</label>
                        <Input
                          type="date"
                          value={draft.date}
                          onChange={(e) => updateDraft(clip.id, { date: e.target.value })}
                          className="h-9 text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-semibold text-foreground mb-1 block">
                        Beschrijving / samenvatting bijdrage
                      </label>
                      <Textarea
                        rows={3}
                        value={draft.description}
                        onChange={(e) => updateDraft(clip.id, { description: e.target.value })}
                        placeholder="Korte toelichting bij de bijdrage (wordt ook getoond bij delen via WhatsApp)..."
                        className="text-xs"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border/60">
                      <span className="text-[11px] text-muted-foreground inline-flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-accent" />
                        Thumbnail (spreker + titel + wijk) wordt automatisch gegenereerd bij opslaan.
                      </span>

                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void handleDismiss(clip)}
                          className="h-9 text-xs text-destructive hover:text-destructive gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Negeren
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={isBusy || !draft.title.trim()}
                          onClick={() => void handlePublish(clip)}
                          className="h-9 text-xs gap-1.5"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                          Opslaan &amp; Publiceren
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
