import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Radar,
  RefreshCw,
  SlidersHorizontal,
  Search,
  CheckCircle2,
  AlertTriangle,
  Building2,
  Users,
  BookOpen,
  ArrowRight,
  Loader2,
  ExternalLink,
  Layers,
  Clock,
} from "lucide-react";
import { toast } from "sonner";
import { fetchWithAuth, safeJson } from "@/lib/api";
import { usePartySettings } from "@/context/PartySettingsContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  PARTY_BLOCK_LABELS,
  RadarClusterItem,
  RadarStatusResponse,
  formatNlDateTime,
  isCouncilChairmanOrAdmin,
} from "./motieRadarTypes";
import { MotieRadarDetailDrawer } from "./MotieRadarDetailDrawer";
import { MotieRadarSettingsModal } from "./MotieRadarSettingsModal";

interface MotieRadarPanelProps {
  token?: string;
  user?: any;
  initialClusterId?: string | null;
  onClearInitialCluster?: () => void;
  onNavigateToSharedMotion: (discussionId: string) => void;
}

export const MotieRadarPanel: React.FC<MotieRadarPanelProps> = ({
  user,
  initialClusterId,
  onClearInitialCluster,
  onNavigateToSharedMotion,
}) => {
  const { party } = usePartySettings();
  const canManage = isCouncilChairmanOrAdmin(user);

  const [status, setStatus] = useState<RadarStatusResponse | null>(null);
  const [clusters, setClusters] = useState<RadarClusterItem[]>([]);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [loadingClusters, setLoadingClusters] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [recomputing, setRecomputing] = useState(false);

  // Filters
  const [periodMonths, setPeriodMonths] = useState<number>(12);
  const [minMunicipalities, setMinMunicipalities] = useState<number>(3);
  const [broadOnly, setBroadOnly] = useState<boolean>(false);
  const [themeCategory, setThemeCategory] = useState<string>("");
  const [directionStatus, setDirectionStatus] = useState<string>("");
  const [localStatusFilter, setLocalStatusFilter] = useState<"nieuw" | "">("nieuw");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");

  // Drawer & Settings Modal
  const [activeClusterId, setActiveClusterId] = useState<string | null>(initialClusterId || null);
  const [focusForwardOnOpen, setFocusForwardOnOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const wasJobActiveRef = useRef(false);

  const municipalityName =
    status?.targetMunicipality?.name || party?.municipalityName || "Steenwijkerland";
  const partyName = party?.partyName || "Lijst van Andel";

  useEffect(() => {
    if (initialClusterId) {
      setActiveClusterId(initialClusterId);
      setFocusForwardOnOpen(false);
    }
  }, [initialClusterId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const fetchStatus = useCallback(async (silent = false) => {
    if (!silent) setLoadingStatus(true);
    try {
      const res = await fetchWithAuth("/api/council/motie-radar/status");
      const data = await safeJson<RadarStatusResponse | null>(res, null);
      if (res.ok && data) {
        setStatus(data);
      }
    } catch {
      // ignore transient polling failure
    } finally {
      if (!silent) setLoadingStatus(false);
    }
  }, []);

  const fetchClusters = useCallback(async () => {
    setLoadingClusters(true);
    try {
      const params = new URLSearchParams();
      params.set("periodMonths", String(periodMonths));
      params.set("minMunicipalities", String(minMunicipalities));
      if (broadOnly) params.set("broadOnly", "true");
      if (themeCategory) params.set("themeCategory", themeCategory);
      if (directionStatus) params.set("directionStatus", directionStatus);
      if (localStatusFilter) params.set("steenwijkerlandStatus", localStatusFilter);
      if (debouncedQuery) params.set("q", debouncedQuery);

      const res = await fetchWithAuth(`/api/council/motie-radar/clusters?${params.toString()}`);
      const data = await safeJson(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Clusters ophalen mislukt.");
      }
      setClusters(Array.isArray(data?.clusters) ? data.clusters : []);
    } catch (err: any) {
      toast.error(err?.message || "Laden van Motie-Radar clusters mislukt.");
    } finally {
      setLoadingClusters(false);
    }
  }, [
    periodMonths,
    minMunicipalities,
    broadOnly,
    themeCategory,
    directionStatus,
    localStatusFilter,
    debouncedQuery,
  ]);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    fetchClusters();
  }, [fetchClusters]);

  // Poll status while a background RaadKijker sync job is running
  const hasActiveJob = Boolean(status?.activeJob);
  useEffect(() => {
    if (hasActiveJob) {
      wasJobActiveRef.current = true;
      const interval = window.setInterval(() => {
        fetchStatus(true);
      }, 2500);
      return () => window.clearInterval(interval);
    } else if (wasJobActiveRef.current) {
      wasJobActiveRef.current = false;
      fetchClusters();
    }
  }, [hasActiveJob, fetchStatus, fetchClusters]);

  const handleStartSync = async (type: "bulk" | "incremental") => {
    if (!canManage || syncing) return;
    setSyncing(true);
    try {
      const res = await fetchWithAuth("/api/council/motie-radar/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type }),
      });
      const data = await safeJson(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Synchronisatie starten mislukt.");
      }
      toast.success(
        data?.message ||
          (type === "incremental"
            ? "Incrementele RaadKijker-sync gestart."
            : "RaadKijker-synchronisatie gestart op de achtergrond.")
      );
      await fetchStatus(true);
    } catch (err: any) {
      toast.error(err?.message || "Synchronisatie kon niet worden gestart.");
    } finally {
      setSyncing(false);
    }
  };

  const handleRecompute = async () => {
    if (!canManage || recomputing) return;
    setRecomputing(true);
    try {
      const res = await fetchWithAuth("/api/council/motie-radar/recompute", {
        method: "POST",
      });
      const data = await safeJson(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Herberekenen mislukt.");
      }
      toast.success(
        `Beslisboom herberekend (${data?.clustersSaved ?? 0} landelijke clusters opgeslagen).`
      );
      await Promise.all([fetchStatus(true), fetchClusters()]);
    } catch (err: any) {
      toast.error(err?.message || "Herberekenen van beslisboom mislukt.");
    } finally {
      setRecomputing(false);
    }
  };

  const newChancesCount = useMemo(
    () => clusters.filter((c) => c.steenwijkerlandStatus === "nieuw").length,
    [clusters]
  );

  const openDrawer = (clusterId: string, focusForward = false) => {
    setActiveClusterId(clusterId);
    setFocusForwardOnOpen(focusForward);
  };

  const closeDrawer = () => {
    setActiveClusterId(null);
    setFocusForwardOnOpen(false);
    onClearInitialCluster?.();
  };

  return (
    <div className="space-y-5">
      {/* Top Header & Actions */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-0.5 min-w-0">
          <h2 className="text-xl font-bold tracking-tight flex items-center gap-2">
            <Radar className="h-5 w-5 text-primary shrink-0" />
            <span>Motie-Radar</span>
          </h2>
          <p className="text-sm text-muted-foreground">
            Landelijk aangenomen, raadsbrede moties getoetst via de 5-poorts beslisboom voor{" "}
            {municipalityName}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canManage && (
            <>
              <Button
                type="button"
                size="sm"
                disabled={syncing || hasActiveJob}
                onClick={() => handleStartSync("bulk")}
                className="whitespace-nowrap shrink-0"
              >
                {syncing || hasActiveJob ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    Synchroniseren...
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-4 w-4 mr-1.5" />
                    Synchroniseer RaadKijker
                  </>
                )}
              </Button>
              {status?.apiKeyConfigured && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={syncing || hasActiveJob}
                  onClick={() => handleStartSync("incremental")}
                  className="whitespace-nowrap shrink-0"
                  title="Haal alleen recente wijzigingen op via de RaadKijker API"
                >
                  Delta-sync
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={recomputing || hasActiveJob}
                onClick={handleRecompute}
                className="whitespace-nowrap shrink-0"
              >
                {recomputing ? (
                  <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                ) : (
                  <Layers className="h-4 w-4 mr-1.5" />
                )}
                Herbereken
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setSettingsOpen(true)}
            className="whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="h-4 w-4 mr-1.5" />
            Beslisboom-instellingen
          </Button>
        </div>
      </div>

      {/* Live Progress Bar when sync job is active */}
      {status?.activeJob && (
        <div className="rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
              {status.activeJob.currentAction || "RaadKijker-data wordt gesynchroniseerd..."}
            </span>
            <span className="font-semibold tabular-nums text-primary">
              {Math.max(0, Math.min(100, Math.round(status.activeJob.progressPercent || 0)))}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary transition-all duration-300"
              style={{
                width: `${Math.max(4, Math.min(100, Math.round(status.activeJob.progressPercent || 0)))}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* KPI Top Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-border bg-card p-3.5">
          <div className="text-xs text-muted-foreground">Geanalyseerde moties</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {loadingStatus ? "—" : (status?.counts.motions ?? 0).toLocaleString("nl-NL")}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
            {status?.counts.municipalities
              ? `uit ${status.counts.municipalities.toLocaleString("nl-NL")} gemeenten`
              : "RaadKijker open data"}
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-3.5">
          <div className="text-xs text-muted-foreground">Raadsbrede clusters</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {loadingStatus ? "—" : (status?.counts.clusters ?? 0).toLocaleString("nl-NL")}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
            {clusters.length} zichtbaar met huidige filters
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-3.5">
          <div className="text-xs text-muted-foreground truncate">
            Nieuwe kansen voor {municipalityName}
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
            {loadingClusters ? "—" : newChancesCount.toLocaleString("nl-NL")}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            Nog niet eerder lokaal behandeld
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-3.5">
          <div className="text-xs text-muted-foreground flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" />
            Laatste RaadKijker-sync
          </div>
          <div className="mt-1 text-sm font-semibold leading-snug">
            {loadingStatus
              ? "—"
              : status?.latestRun?.finished_at
              ? formatNlDateTime(status.latestRun.finished_at)
              : status?.latestRun?.started_at
              ? formatNlDateTime(status.latestRun.started_at)
              : "Nog niet gesynchroniseerd"}
          </div>
          <div className="mt-1 text-[11px] text-muted-foreground">
            {status?.latestRun?.status === "failed"
              ? "Laatste run mislukt"
              : status?.latestRun?.type === "incremental"
              ? "Incrementele update"
              : status?.latestRun?.type === "bulk"
              ? "Volledige bulk-import"
              : "Start een sync om te beginnen"}
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Zoek op onderwerp, gemeente, trefwoord of standpunt..."
              className="pl-9"
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="mr-filter-period" className="text-xs text-muted-foreground whitespace-nowrap">
              Periode
            </label>
            <select
              id="mr-filter-period"
              value={periodMonths}
              onChange={(e) => setPeriodMonths(Number(e.target.value))}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            >
              <option value={3}>Laatste 3 maanden</option>
              <option value={6}>Laatste 6 maanden</option>
              <option value={12}>Laatste 12 maanden</option>
              <option value={18}>Laatste 18 maanden</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="mr-filter-munis" className="text-xs text-muted-foreground whitespace-nowrap">
              Min. gemeenten
            </label>
            <select
              id="mr-filter-munis"
              value={minMunicipalities}
              onChange={(e) => setMinMunicipalities(Number(e.target.value))}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground tabular-nums"
            >
              {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                <option key={n} value={n}>
                  Minimaal {n} gemeenten
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-1 border-t border-border/70">
          <select
            aria-label="Categorie filter"
            value={themeCategory}
            onChange={(e) => setThemeCategory(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
          >
            <option value="">Alle categorieën</option>
            <option value="brug_thema">Raadsbrede Brug-thema&apos;s</option>
            <option value="kernthema">Profilerende Kernthema&apos;s</option>
          </select>

          <select
            aria-label="Richting filter"
            value={directionStatus}
            onChange={(e) => setDirectionStatus(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
          >
            <option value="">Alle richtingen</option>
            <option value="positief">Zeker positief</option>
            <option value="richting_onduidelijk">Richting checken</option>
          </select>

          <select
            aria-label={`Status in ${municipalityName}`}
            value={localStatusFilter}
            onChange={(e) => setLocalStatusFilter(e.target.value as "nieuw" | "")}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
          >
            <option value="nieuw">Alleen nieuw voor {municipalityName}</option>
            <option value="">Alle lokale statussen</option>
          </select>

          <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none ml-auto">
            <input
              type="checkbox"
              checked={broadOnly}
              onChange={(e) => setBroadOnly(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-border accent-primary"
            />
            Alleen geverifieerd raadsbreed
          </label>
        </div>
      </div>

      {/* Cluster Results */}
      {loadingClusters ? (
        <div className="flex items-center justify-center rounded-lg border border-border bg-card py-16 text-sm text-muted-foreground gap-2">
          <Loader2 className="h-5 w-5 animate-spin" />
          Motie-clusters ophalen...
        </div>
      ) : clusters.length === 0 ? (
        <div className="rounded-lg border border-border bg-card px-6 py-12 text-center space-y-3">
          <Radar className="mx-auto h-9 w-9 text-muted-foreground/60" />
          <div className="space-y-1 max-w-md mx-auto">
            <h3 className="text-sm font-semibold">
              {(status?.counts.motions ?? 0) === 0
                ? "Nog geen RaadKijker-moties gesynchroniseerd"
                : "Geen motieclusters gevonden met deze filters"}
            </h3>
            <p className="text-xs text-muted-foreground">
              {(status?.counts.motions ?? 0) === 0
                ? canManage
                  ? "Klik op 'Synchroniseer RaadKijker' om landelijk aangenomen moties in te laden en automatisch via de 5-poorts beslisboom te analyseren."
                  : "Vraag een fractievoorzitter of beheerder om de eerste RaadKijker-synchronisatie te starten."
                : "Verruim het aantal gemeenten, de periode of de lokale statusfilter om meer resultaten te zien."}
            </p>
          </div>
          {(status?.counts.motions ?? 0) > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setPeriodMonths(18);
                setMinMunicipalities(2);
                setBroadOnly(false);
                setThemeCategory("");
                setDirectionStatus("");
                setLocalStatusFilter("");
                setSearchQuery("");
              }}
            >
              Filters resetten
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {clusters.map((cluster) => {
            const blocks = cluster.decisionTrace?.gate2?.blocksRepresented || [];
            const isBrug = cluster.themeCategory === "brug_thema";
            const isUncertain = cluster.directionStatus === "richting_onduidelijk";

            return (
              <article
                key={cluster.id}
                className="rounded-lg border border-border bg-card p-4 hover:border-primary/40 transition-colors space-y-3"
              >
                {/* Card top row: title + score */}
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={
                          isBrug
                            ? "font-medium text-primary"
                            : "font-medium text-indigo-600 dark:text-indigo-400"
                        }
                      >
                        {isBrug ? "Brug-thema" : cluster.themeCategory === "kernthema" ? "Kernthema" : "Thema"}
                      </span>
                      <span className="text-muted-foreground">·</span>
                      {cluster.steenwijkerlandStatus === "nieuw" ? (
                        <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Nieuwe kans voor {municipalityName}
                        </span>
                      ) : cluster.steenwijkerlandStatus === "al_ingediend" ? (
                        <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
                          Al ingediend in {municipalityName}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Mogelijk al behandeld
                        </span>
                      )}

                      {isUncertain && (
                        <>
                          <span className="text-muted-foreground">·</span>
                          <span className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                            <AlertTriangle className="h-3 w-3" />
                            Richting checken
                          </span>
                        </>
                      )}
                    </div>

                    <h3 className="text-base font-semibold leading-snug text-foreground">
                      <button
                        type="button"
                        onClick={() => openDrawer(cluster.id, false)}
                        className="text-left hover:text-primary transition-colors"
                      >
                        {cluster.canonicalTitle}
                      </button>
                    </h3>
                  </div>

                  {/* Score box */}
                  <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-start shrink-0 rounded-md border border-border bg-muted/30 px-3 py-1.5">
                    <span className="text-[11px] text-muted-foreground">Score</span>
                    <span className="text-lg font-bold tabular-nums leading-tight text-foreground">
                      {Math.round(cluster.totalScore)}
                    </span>
                  </div>
                </div>

                {/* Metrics row */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 tabular-nums">
                    <Building2 className="h-3.5 w-3.5 text-foreground/70" />
                    <strong className="text-foreground">{cluster.municipalityCount}</strong> gemeenten
                  </span>
                  <span className="inline-flex items-center gap-1.5 tabular-nums">
                    <Users className="h-3.5 w-3.5 text-foreground/70" />
                    Gem. <strong className="text-foreground">{Math.round(cluster.avgSupportPct)}%</strong> steun
                  </span>
                  {blocks.length > 0 && (
                    <span className="text-xs text-muted-foreground">
                      Blokken:{" "}
                      <span className="text-foreground">
                        {blocks.map((b) => PARTY_BLOCK_LABELS[b] || b).join(", ")}
                      </span>
                    </span>
                  )}
                </div>

                {/* Matched party standpunten */}
                {cluster.matchedStandpunten.length > 0 && (
                  <div className="flex items-start gap-2 text-xs text-foreground">
                    <BookOpen className="h-3.5 w-3.5 text-primary mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <span className="text-muted-foreground">{partyName}-standpunten: </span>
                      {cluster.matchedStandpunten.slice(0, 2).map((sp, idx) => (
                        <span key={`${sp.hoofdstukNr}-${sp.standpuntNr}`}>
                          {idx > 0 ? "; " : ""}
                          <span className="font-medium">
                            H{sp.hoofdstukNr}.{sp.standpuntNr} {sp.titel}
                          </span>
                        </span>
                      ))}
                      {cluster.matchedStandpunten.length > 2 && (
                        <span className="text-muted-foreground">
                          {" "}
                          (+{cluster.matchedStandpunten.length - 2} meer)
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Subtle local party overlaps + Action buttons */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-border/70">
                  <div className="text-[11px] text-muted-foreground min-w-0">
                    {cluster.localPartyOverlaps.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>Lokale raakvlakken:</span>
                        {cluster.localPartyOverlaps.slice(0, 5).map((o) => (
                          <span
                            key={o.partyId}
                            title={o.summary || `${o.partyName}: ${o.stance}`}
                            className="inline-flex items-center rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] text-foreground/85"
                          >
                            {o.partyName}
                          </span>
                        ))}
                        {cluster.localPartyOverlaps.length > 5 && (
                          <span className="text-muted-foreground">
                            +{cluster.localPartyOverlaps.length - 5}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span>Bekijk de 5-poorts beslisboom voor alle voorbeeldgemeenten en onderbouwing.</span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openDrawer(cluster.id, false)}
                      className="h-8 text-xs whitespace-nowrap shrink-0"
                    >
                      Details &amp; beslisboom
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => openDrawer(cluster.id, true)}
                      className="h-8 text-xs whitespace-nowrap shrink-0"
                    >
                      Bespreek in Gedeelde omgeving
                      <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Mandatory Attribution Footer */}
      <footer className="rounded-md border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2">
        <span>
          Bron:{" "}
          <a
            href="https://raadkijker.nl"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-foreground underline underline-offset-2 hover:text-primary inline-flex items-center gap-1"
          >
            RaadKijker (https://raadkijker.nl)
            <ExternalLink className="h-3 w-3" />
          </a>{" "}
          — de officiële gemeentelijke bron is altijd leidend.
        </span>
      </footer>

      {/* Detail Drawer */}
      <MotieRadarDetailDrawer
        clusterId={activeClusterId}
        initialFocusForward={focusForwardOnOpen}
        onClose={closeDrawer}
        onCreatedSharedMotion={onNavigateToSharedMotion}
      />

      {/* Decision Tree Settings Modal */}
      <MotieRadarSettingsModal
        open={settingsOpen}
        canEdit={canManage}
        onClose={() => setSettingsOpen(false)}
        onSaved={() => {
          fetchStatus(true);
          fetchClusters();
        }}
      />
    </div>
  );
};

export default MotieRadarPanel;
