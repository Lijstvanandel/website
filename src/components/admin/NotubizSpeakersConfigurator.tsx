import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Scissors,
  Users,
  Search,
  Plus,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Square,
  Subtitles,
  Play,
  Terminal,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { safeJson } from "@/lib/api";
import type {
  NotubizTrackedSpeaker,
  PublicPartySettings,
} from "@/context/PartySettingsContext";

interface DiscoveredSpeaker {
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

interface FractielidLite {
  id: string | number;
  name: string;
  role?: string;
}

interface ClipSyncStatus {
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
  logs: Array<{ timestamp: string; message: string; level: "info" | "success" | "warn" | "error" }>;
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
}

interface NotubizSpeakersConfiguratorProps {
  token: string;
  form: PublicPartySettings;
  setForm: React.Dispatch<React.SetStateAction<PublicPartySettings | null>>;
  onSaveSettings: (overridePatch?: Partial<PublicPartySettings>) => Promise<void>;
  saving: boolean;
}

export const NotubizSpeakersConfigurator: React.FC<NotubizSpeakersConfiguratorProps> = ({
  token,
  form,
  setForm,
  onSaveSettings,
  saving,
}) => {
  const [fractieleden, setFractieleden] = useState<FractielidLite[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredSpeaker[]>([]);
  const [discoverFilter, setDiscoverFilter] = useState("");
  const [onlyOwnPartyFilter, setOnlyOwnPartyFilter] = useState(true);

  const [manualName, setManualName] = useState("");
  const [manualProfileUrl, setManualProfileUrl] = useState("");
  const [manualFractielidId, setManualFractielidId] = useState("");

  const [syncStatus, setSyncStatus] = useState<ClipSyncStatus | null>(null);
  const [startingSync, setStartingSync] = useState(false);
  const [includeHistorical, setIncludeHistorical] = useState(true);
  const [maxMeetings, setMaxMeetings] = useState(15);

  const trackedSpeakers = useMemo(
    () => (Array.isArray(form.notubizTrackedSpeakers) ? form.notubizTrackedSpeakers : []),
    [form.notubizTrackedSpeakers]
  );

  // Load local fractieleden for speaker mapping
  useEffect(() => {
    let active = true;
    fetch("/api/fractieleden")
      .then((r) => safeJson(r))
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data) ? data : [];
        setFractieleden(
          list.map((m: any) => ({
            id: m.id,
            name: String(m.name || "").trim(),
            role: m.role,
          }))
        );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const fetchClipSyncStatus = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/admin/notubiz-clips/status", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = await safeJson(res);
      if (data && typeof data === "object") {
        setSyncStatus(data as ClipSyncStatus);
      }
    } catch {
      // ignore transient network errors
    }
  }, [token]);

  useEffect(() => {
    void fetchClipSyncStatus();
  }, [fetchClipSyncStatus]);

  // Poll live status while scan is running
  useEffect(() => {
    if (!syncStatus?.isRunning) return;
    const timer = window.setInterval(() => {
      void fetchClipSyncStatus();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [syncStatus?.isRunning, fetchClipSyncStatus]);

  const handleDiscoverSpeakers = async () => {
    setDiscovering(true);
    try {
      const res = await fetch("/api/admin/party-settings/notubiz-speakers/discover", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          organisationId: form.notubizOrganisationId,
          municipalityName: form.notubizMunicipalityName || form.municipalityName,
          portalUrl: form.notubizPortalUrl,
          partyName: form.partyName,
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.error || "Kon raadsleden niet ophalen uit NotuBiz.");
      }
      if (data?.organisationId && !form.notubizOrganisationId) {
        setForm((prev) => (prev ? { ...prev, notubizOrganisationId: String(data.organisationId) } : prev));
      }
      const list: DiscoveredSpeaker[] = Array.isArray(data?.speakers) ? data.speakers : [];
      setDiscovered(list);
      const ownCount = list.filter((s) => s.matchesConfiguredParty).length;
      setOnlyOwnPartyFilter(ownCount > 0);
      toast.success(
        `${list.length} raadsleden gevonden op NotuBiz${ownCount > 0 ? ` (${ownCount} van ${form.partyName})` : ""}.`
      );
    } catch (err: any) {
      toast.error(err?.message || "Ophalen van NotuBiz-raadsleden mislukt.");
    } finally {
      setDiscovering(false);
    }
  };

  const isSpeakerTracked = (cand: DiscoveredSpeaker): boolean => {
    return trackedSpeakers.some(
      (t) =>
        (cand.notubizMemberId && t.notubizMemberId === cand.notubizMemberId) ||
        (cand.notubizSpeakerId && t.notubizSpeakerId === cand.notubizSpeakerId) ||
        t.name.trim().toLowerCase() === cand.name.trim().toLowerCase()
    );
  };

  const toggleDiscoveredSpeaker = (cand: DiscoveredSpeaker) => {
    setForm((prev) => {
      if (!prev) return prev;
      const current = Array.isArray(prev.notubizTrackedSpeakers) ? [...prev.notubizTrackedSpeakers] : [];
      const existingIdx = current.findIndex(
        (t) =>
          (cand.notubizMemberId && t.notubizMemberId === cand.notubizMemberId) ||
          (cand.notubizSpeakerId && t.notubizSpeakerId === cand.notubizSpeakerId) ||
          t.name.trim().toLowerCase() === cand.name.trim().toLowerCase()
      );
      if (existingIdx !== -1) {
        current.splice(existingIdx, 1);
      } else {
        current.push({
          id: cand.id,
          name: cand.name,
          partyName: cand.partyName || prev.partyName,
          notubizMemberId: cand.notubizMemberId,
          notubizPersonId: cand.notubizPersonId,
          notubizSpeakerId: cand.notubizSpeakerId,
          profileUrl: cand.profileUrl,
          fractielidId: cand.suggestedFractielidId,
          photoUrl: cand.photoUrl,
          enabled: true,
        });
      }
      return { ...prev, notubizTrackedSpeakers: current };
    });
  };

  const handleAddManualSpeaker = () => {
    const cleanName = manualName.replace(/\s+/g, " ").trim();
    if (!cleanName) {
      toast.error("Vul de naam van de inspreker in.");
      return;
    }
    const cleanProfile = manualProfileUrl.trim();
    const lidMatch = cleanProfile.match(/\/leden\/lid\/(\d+)/i);
    const newItem: NotubizTrackedSpeaker = {
      id: lidMatch ? `nb-lid-${lidMatch[1]}` : `nb-manual-${Date.now()}`,
      name: cleanName,
      partyName: form.partyName,
      notubizMemberId: lidMatch ? lidMatch[1] : undefined,
      profileUrl: cleanProfile || undefined,
      fractielidId: manualFractielidId || undefined,
      enabled: true,
    };
    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        notubizTrackedSpeakers: [...(prev.notubizTrackedSpeakers || []), newItem],
      };
    });
    setManualName("");
    setManualProfileUrl("");
    setManualFractielidId("");
    toast.success(`${cleanName} toegevoegd. Vergeet niet op te slaan of direct te scannen.`);
  };

  const updateTrackedSpeaker = (id: string, patch: Partial<NotubizTrackedSpeaker>) => {
    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        notubizTrackedSpeakers: (prev.notubizTrackedSpeakers || []).map((s) =>
          s.id === id ? { ...s, ...patch } : s
        ),
      };
    });
  };

  const removeTrackedSpeaker = (id: string) => {
    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        notubizTrackedSpeakers: (prev.notubizTrackedSpeakers || []).filter((s) => s.id !== id),
      };
    });
  };

  const handleSaveAndScanNow = async () => {
    if (trackedSpeakers.filter((s) => s.enabled !== false).length === 0) {
      toast.error("Voeg eerst minimaal één actieve inspreker toe.");
      return;
    }
    setStartingSync(true);
    try {
      // Save latest speaker configuration first so the server uses it immediately
      await onSaveSettings({
        notubizOrganisationId: form.notubizOrganisationId,
        notubizMunicipalityName: form.notubizMunicipalityName,
        notubizPortalUrl: form.notubizPortalUrl,
        notubizTrackedSpeakers: trackedSpeakers,
        notubizClipMinDurationSec: form.notubizClipMinDurationSec,
        notubizClipBurnSubtitles: form.notubizClipBurnSubtitles,
        notubizClipAutoScan: form.notubizClipAutoScan,
      });

      const res = await fetch("/api/admin/notubiz-clips/sync", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          includeHistorical,
          maxMeetings,
          maxClipsPerRun: 15,
          burnSubtitles: form.notubizClipBurnSubtitles,
          minDurationSec: form.notubizClipMinDurationSec,
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.error || "Kon bijdragen-scan niet starten.");
      }
      if (data?.status) {
        setSyncStatus(data.status as ClipSyncStatus);
      }
      toast.success(data?.message || "NotuBiz video-scan gestart!");
    } catch (err: any) {
      toast.error(err?.message || "Starten van NotuBiz bijdragen-scan mislukt.");
    } finally {
      setStartingSync(false);
    }
  };

  const handleCancelSync = async () => {
    try {
      const res = await fetch("/api/admin/notubiz-clips/cancel", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await safeJson(res);
      if (data?.status) setSyncStatus(data.status as ClipSyncStatus);
    } catch {
      // ignore
    }
  };

  const filteredDiscovered = useMemo(() => {
    const q = discoverFilter.trim().toLowerCase();
    return discovered.filter((s) => {
      if (onlyOwnPartyFilter && !s.matchesConfiguredParty) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.partyName.toLowerCase().includes(q) ||
        s.role.toLowerCase().includes(q)
      );
    });
  }, [discovered, discoverFilter, onlyOwnPartyFilter]);

  return (
    <div className="pt-5 border-t border-border space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Scissors className="w-4 h-4 text-accent" />
            Automatische Video-knipper voor Fractie-insprekers (NotuBiz + CC-ondertiteling)
          </h4>
          <p className="text-xs text-muted-foreground mt-0.5 max-w-2xl leading-relaxed">
            Configureer welke raads- of burgerraadsleden voor <strong className="text-foreground">{form.partyName}</strong> het woord voeren op NotuBiz. Elke historische en nieuwe spreekbijdrage wordt automatisch uit de raadsopname geknipt <strong className="text-foreground">inclusief CC-ondertiteling</strong> en klaargezet onder <strong className="text-foreground">/admin → Video&apos;s (Nog in te stellen)</strong>.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={
            discovering ||
            (!form.notubizOrganisationId && !form.notubizPortalUrl && !form.notubizMunicipalityName)
          }
          onClick={() => void handleDiscoverSpeakers()}
          className="shrink-0 h-8 text-xs gap-1.5 border-accent/40 hover:bg-accent/10"
        >
          {discovering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Users className="w-3.5 h-3.5 text-accent" />}
          Haal raadsleden op uit NotuBiz
        </Button>
      </div>

      {/* Discovered speakers picker */}
      {discovered.length > 0 && (
        <div className="rounded-xl border border-accent/30 bg-accent/5 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-foreground">
              Gevonden sprekers op {form.notubizPortalUrl} ({filteredDiscovered.length} weergegeven)
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyOwnPartyFilter}
                  onChange={(e) => setOnlyOwnPartyFilter(e.target.checked)}
                  className="rounded border-border"
                />
                Alleen {form.partyName}
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                <Input
                  value={discoverFilter}
                  onChange={(e) => setDiscoverFilter(e.target.value)}
                  placeholder="Filter op naam of partij..."
                  className="h-7 pl-8 text-xs w-48 bg-background"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-60 overflow-y-auto pr-1">
            {filteredDiscovered.map((cand) => {
              const selected = isSpeakerTracked(cand);
              return (
                <button
                  key={cand.id}
                  type="button"
                  onClick={() => toggleDiscoveredSpeaker(cand)}
                  className={`flex items-center justify-between gap-2 p-2.5 rounded-lg border text-left transition-colors ${
                    selected
                      ? "border-accent bg-accent/15 text-foreground"
                      : "border-border bg-background hover:border-accent/50"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{cand.name}</div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      {cand.partyName || "Onbekende fractie"}
                      {cand.notubizMemberId ? ` · #${cand.notubizMemberId}` : ""}
                    </div>
                  </div>
                  {selected ? (
                    <CheckCircle2 className="w-4 h-4 text-accent shrink-0" />
                  ) : (
                    <Plus className="w-4 h-4 text-muted-foreground shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Active tracked speakers list */}
      <div className="space-y-2.5">
        <div className="text-xs font-semibold text-foreground flex items-center justify-between">
          <span>Geselecteerde fractie-insprekers ({trackedSpeakers.length})</span>
          {syncStatus && syncStatus.pendingCount > 0 && (
            <span className="text-[11px] font-semibold text-accent">
              {syncStatus.pendingCount} bijdrage(n) klaar in Video&apos;s → Nog in te stellen
            </span>
          )}
        </div>

        {trackedSpeakers.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground bg-muted/15">
            Nog geen insprekers geselecteerd. Klik op <strong className="text-foreground">Haal raadsleden op uit NotuBiz</strong> of voeg hieronder handmatig een spreker toe (met eventueel diens NotuBiz-profiel-URL).
          </div>
        ) : (
          <div className="space-y-2">
            {trackedSpeakers.map((spk) => (
              <div
                key={spk.id}
                className="flex flex-col md:flex-row md:items-center gap-3 p-3 rounded-lg border border-border bg-background"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <input
                    type="checkbox"
                    checked={spk.enabled !== false}
                    onChange={(e) => updateTrackedSpeaker(spk.id, { enabled: e.target.checked })}
                    aria-label={`Volg ${spk.name}`}
                    className="rounded border-border"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-foreground flex items-center gap-2">
                      <span className="truncate">{spk.name}</span>
                      {spk.partyName && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-normal">
                          {spk.partyName}
                        </span>
                      )}
                    </div>
                    {spk.profileUrl ? (
                      <a
                        href={spk.profileUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] text-accent hover:underline inline-flex items-center gap-1 truncate max-w-xs"
                      >
                        <span className="truncate">{spk.profileUrl}</span>
                        <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                      </a>
                    ) : (
                      <span className="text-[11px] text-muted-foreground">
                        Koppelt op naam &amp; fractie in vergaderpagina&apos;s
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <select
                    value={spk.fractielidId || ""}
                    onChange={(e) =>
                      updateTrackedSpeaker(spk.id, { fractielidId: e.target.value || undefined })
                    }
                    className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
                    title="Koppel aan lokaal fractielid op de website"
                  >
                    <option value="">Koppel aan fractielid (optioneel)</option>
                    {fractieleden.map((fl) => (
                      <option key={fl.id} value={String(fl.id)}>
                        {fl.name}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => removeTrackedSpeaker(spk.id)}
                    className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                    title="Verwijder inspreker"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Manual add speaker row */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2 pt-2">
          <div className="md:col-span-3">
            <Input
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              placeholder="Naam (bijv. Harald Knegt)"
              className="h-8 text-xs"
            />
          </div>
          <div className="md:col-span-4">
            <Input
              value={manualProfileUrl}
              onChange={(e) => setManualProfileUrl(e.target.value)}
              placeholder="NotuBiz profiel-URL (optioneel, voor archief)"
              className="h-8 text-xs"
            />
          </div>
          <div className="md:col-span-3">
            <select
              value={manualFractielidId}
              onChange={(e) => setManualFractielidId(e.target.value)}
              className="w-full h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
            >
              <option value="">Fractielid koppelen...</option>
              {fractieleden.map((fl) => (
                <option key={fl.id} value={String(fl.id)}>
                  {fl.name}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleAddManualSpeaker}
              className="w-full h-8 text-xs gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              Toevoegen
            </Button>
          </div>
        </div>
      </div>

      {/* Clipper options */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3.5 rounded-xl border border-border bg-muted/20">
        <div className="space-y-1">
          <label className="text-[11px] font-semibold text-foreground block">
            Minimale spreekduur (seconden)
          </label>
          <Input
            type="number"
            min={3}
            max={300}
            value={form.notubizClipMinDurationSec ?? 15}
            onChange={(e) =>
              setForm((prev) =>
                prev ? { ...prev, notubizClipMinDurationSec: Math.max(3, Number(e.target.value) || 15) } : prev
              )
            }
            className="h-8 text-xs"
          />
          <p className="text-[10px] text-muted-foreground">
            Filtert korte stemverklaringen of ordemededelingen (bijv. &lt; 15s).
          </p>
        </div>

        <label className="flex items-start gap-2.5 p-2 rounded-lg hover:bg-background/60 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(form.notubizClipBurnSubtitles)}
            onChange={(e) =>
              setForm((prev) => (prev ? { ...prev, notubizClipBurnSubtitles: e.target.checked } : prev))
            }
            className="mt-0.5 rounded border-border"
          />
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-foreground flex items-center gap-1">
              <Subtitles className="w-3.5 h-3.5 text-accent" />
              CC-ondertiteling ook inbranden
            </div>
            <p className="text-[10px] text-muted-foreground leading-snug">
              WebVTT CC-ondertiteling wordt altijd toegevoegd. Vink aan om ondertitels ook direct in het MP4-beeld te branden (ideaal voor WhatsApp/socials).
            </p>
          </div>
        </label>

        <label className="flex items-start gap-2.5 p-2 rounded-lg hover:bg-background/60 cursor-pointer">
          <input
            type="checkbox"
            checked={form.notubizClipAutoScan !== false}
            onChange={(e) =>
              setForm((prev) => (prev ? { ...prev, notubizClipAutoScan: e.target.checked } : prev))
            }
            className="mt-0.5 rounded border-border"
          />
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-foreground">
              Automatisch nieuwe bijdragen ophalen
            </div>
            <p className="text-[10px] text-muted-foreground leading-snug">
              Controleert na iedere NotuBiz-synchronisatie automatisch op nieuwe opnames en zet clips klaar in /admin.
            </p>
          </div>
        </label>
      </div>

      {/* Scan trigger controls */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label className="text-[11px] font-semibold text-muted-foreground block">Bereik scan</label>
          <select
            value={includeHistorical ? "historical" : "recent"}
            onChange={(e) => setIncludeHistorical(e.target.value === "historical")}
            disabled={syncStatus?.isRunning}
            className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground font-medium"
          >
            <option value="historical">Verleden (profielhistorie) + recente vergaderingen</option>
            <option value="recent">Alleen recente vergaderingen</option>
          </select>
        </div>

        <div className="space-y-1">
          <label className="text-[11px] font-semibold text-muted-foreground block">Max. vergaderingen</label>
          <select
            value={maxMeetings}
            onChange={(e) => setMaxMeetings(Number(e.target.value))}
            disabled={syncStatus?.isRunning}
            className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground font-medium"
          >
            <option value={5}>Laatste 5 vergaderingen</option>
            <option value={15}>Laatste 15 vergaderingen</option>
            <option value={30}>Laatste 30 vergaderingen</option>
          </select>
        </div>

        {syncStatus?.isRunning ? (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => void handleCancelSync()}
            className="h-9 text-xs gap-1.5"
          >
            <Square className="w-3.5 h-3.5" />
            Stop scan
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={startingSync || saving || trackedSpeakers.filter((s) => s.enabled !== false).length === 0}
            onClick={() => void handleSaveAndScanNow()}
            className="h-9 text-xs gap-1.5"
          >
            {startingSync ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            Opslaan &amp; bijdragen ophalen/knippen
          </Button>
        )}

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void fetchClipSyncStatus()}
          className="h-9 text-xs gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncStatus?.isRunning ? "animate-spin" : ""}`} />
          Status verversen
        </Button>
      </div>

      {/* Live status & logs panel */}
      {syncStatus && (syncStatus.isRunning || syncStatus.startedAt || syncStatus.logs.length > 0) && (
        <div className="rounded-xl border border-border bg-background/80 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-foreground">
              {syncStatus.isRunning ? (
                <Loader2 className="w-4 h-4 text-accent animate-spin" />
              ) : syncStatus.error ? (
                <AlertCircle className="w-4 h-4 text-destructive" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              )}
              <span>{syncStatus.currentAction}</span>
            </div>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {syncStatus.processedMeetings}/{syncStatus.totalMeetingsFound} vergaderingen ·{" "}
              <strong className="text-foreground">{syncStatus.clipsCreated} nieuw geknipt</strong> ·{" "}
              {syncStatus.pendingCount} nog in te stellen
            </span>
          </div>

          {syncStatus.logs.length > 0 && (
            <div className="rounded-lg bg-muted/40 border border-border/70 p-2.5 max-h-40 overflow-y-auto font-mono text-[11px] space-y-1">
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground pb-1 border-b border-border/50">
                <Terminal className="w-3 h-3" />
                Live voortgang NotuBiz Video-knipper
              </div>
              {syncStatus.logs.slice(-15).map((log, idx) => (
                <div
                  key={`${log.timestamp}-${idx}`}
                  className={
                    log.level === "error"
                      ? "text-destructive"
                      : log.level === "warn"
                        ? "text-amber-600 dark:text-amber-400"
                        : log.level === "success"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-muted-foreground"
                  }
                >
                  [{new Date(log.timestamp).toLocaleTimeString("nl-NL")}] {log.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
