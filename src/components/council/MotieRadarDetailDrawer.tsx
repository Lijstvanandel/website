import React, { useEffect, useRef, useState } from "react";
import {
  X,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  FileText,
  Users,
  ShieldCheck,
  Sparkles,
  Plus,
  Send,
  Building2,
  BookOpen,
} from "lucide-react";
import { toast } from "sonner";
import { fetchWithAuth, safeJson } from "@/lib/api";
import { logMotieRadarAction } from "@/lib/councilAuditLogger";
import { usePartySettings } from "@/context/PartySettingsContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ClusterMotionDetailDto,
  FreeLlmDraftDto,
  PARTY_BLOCK_LABELS,
  RadarClusterItem,
  SharedWorkspacePartnerStatusDto,
  formatNlDate,
  toSafeHttpUrl,
} from "./motieRadarTypes";

interface MotieRadarDetailDrawerProps {
  clusterId: string | null;
  initialFocusForward?: boolean;
  onClose: () => void;
  onCreatedSharedMotion: (discussionId: string) => void;
}

const LOCAL_MATCH_SOURCE_LABELS: Record<string, string> = {
  rk_motion: "RaadKijker motie",
  rk_local_doc: "RaadKijker document",
  dossier: "Raadsdossier",
  toezegging: "Toezegging",
  agenda_topic: "Agendapunt",
};

export const MotieRadarDetailDrawer: React.FC<MotieRadarDetailDrawerProps> = ({
  clusterId,
  initialFocusForward = false,
  onClose,
  onCreatedSharedMotion,
}) => {
  const { party } = usePartySettings();
  const municipalityName = party?.municipalityName || "Steenwijkerland";
  const partyName = party?.partyName || "Lijst van Andel";

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cluster, setCluster] = useState<RadarClusterItem | null>(null);
  const [motions, setMotions] = useState<ClusterMotionDetailDto[]>([]);
  const [freeLlmConfigured, setFreeLlmConfigured] = useState(false);

  // Full text loading per motion ID
  const [loadingMotionIds, setLoadingMotionIds] = useState<Record<string, boolean>>({});
  const [motionWarnings, setMotionWarnings] = useState<Record<string, string>>({});
  const [expandedMotionIds, setExpandedMotionIds] = useState<Record<string, boolean>>({});

  // Optional Free LLM draft
  const [generatingDraft, setGeneratingDraft] = useState(false);
  const [aiDraft, setAiDraft] = useState<FreeLlmDraftDto | null>(null);

  // Forward to Shared Environment state
  const [partnerStatus, setPartnerStatus] = useState<SharedWorkspacePartnerStatusDto | null>(null);
  const [selectedPartnerIds, setSelectedPartnerIds] = useState<string[]>([]);
  const [customLocalFactions, setCustomLocalFactions] = useState<string[]>([]);
  const [newFactionName, setNewFactionName] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [forwarding, setForwarding] = useState(false);

  const forwardSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!clusterId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCluster(null);
    setMotions([]);
    setAiDraft(null);
    setMotionWarnings({});
    setExpandedMotionIds({});
    setCustomLocalFactions([]);
    setSelectedPartnerIds([]);

    logMotieRadarAction({
      action: "inspect_cluster",
      clusterId,
    });

    Promise.all([
      fetchWithAuth(`/api/council/motie-radar/clusters/${encodeURIComponent(clusterId)}`).then(
        async (res) => {
          const data = await safeJson(res, {});
          if (!res.ok) throw new Error(data?.error || "Clusterdetails ophalen mislukt.");
          return data;
        }
      ),
      fetchWithAuth("/api/gedeelde-omgeving/partners/status")
        .then(async (res) => (res.ok ? safeJson(res, null) : null))
        .catch(() => null),
    ])
      .then(([clusterData, partnersData]) => {
        if (cancelled) return;
        const loadedCluster: RadarClusterItem | null = clusterData?.cluster || null;
        setCluster(loadedCluster);
        setMotions(Array.isArray(clusterData?.motions) ? clusterData.motions : []);
        setFreeLlmConfigured(Boolean(clusterData?.freeLlmConfigured));
        setCustomTitle(loadedCluster?.canonicalTitle || "");
        if (partnersData) {
          setPartnerStatus(partnersData);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError(err?.message || "Clusterdetails konden niet worden geladen.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [clusterId]);

  useEffect(() => {
    if (!loading && cluster && initialFocusForward && forwardSectionRef.current) {
      forwardSectionRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [loading, cluster, initialFocusForward]);

  useEffect(() => {
    if (!clusterId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !forwarding) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clusterId, forwarding, onClose]);

  if (!clusterId) return null;

  const handleLoadFullMotionText = async (motionId: string) => {
    if (loadingMotionIds[motionId]) return;
    setLoadingMotionIds((prev) => ({ ...prev, [motionId]: true }));
    setMotionWarnings((prev) => {
      const next = { ...prev };
      delete next[motionId];
      return next;
    });

    logMotieRadarAction({
      action: "load_motion_full_text",
      clusterId,
      motionId,
    });

    try {
      const res = await fetchWithAuth(
        `/api/council/motie-radar/motions/${encodeURIComponent(motionId)}`
      );
      const data = await safeJson(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Volledige motietekst ophalen mislukt.");
      }

      if (data?.motion) {
        const resolvedFullText = data.motion.fullText ?? data.motion.full_text ?? null;
        setMotions((prev) =>
          prev.map((m) =>
            m.id === motionId
              ? {
                  ...m,
                  fullText: resolvedFullText || m.fullText,
                  fullTextAvailable: Boolean(data.fullTextAvailable || resolvedFullText),
                  proposers: data.motion.proposers || m.proposers,
                  votesSummary: data.motion.votesSummary || m.votesSummary,
                  sourceUrl: data.motion.sourceUrl || data.motion.source_url || m.sourceUrl,
                  documentUrl: data.motion.documentUrl || data.motion.document_url || m.documentUrl,
                }
              : m
          )
        );
      }

      if (data?.missingApiKey) {
        setMotionWarnings((prev) => ({
          ...prev,
          [motionId]:
            data.warning ||
            "Volledige motietekst ophalen vereist een gratis RAADKIJKER_API_KEY. Open de officiële RaadKijker-link om de tekst direct in te zien.",
        }));
      } else if (data?.warning && !data?.fullTextAvailable) {
        setMotionWarnings((prev) => ({
          ...prev,
          [motionId]: data.warning,
        }));
      } else if (data?.fullTextAvailable) {
        setExpandedMotionIds((prev) => ({ ...prev, [motionId]: true }));
      } else {
        setMotionWarnings((prev) => ({
          ...prev,
          [motionId]: "Voor deze motie is bij RaadKijker geen volledige brontekst beschikbaar.",
        }));
      }
    } catch (err: any) {
      const msg = err?.message || "Ophalen van motietekst mislukt.";
      setMotionWarnings((prev) => ({ ...prev, [motionId]: msg }));
      toast.error(msg);
    } finally {
      setLoadingMotionIds((prev) => ({ ...prev, [motionId]: false }));
    }
  };

  const handleGenerateFreeLlmDraft = async () => {
    if (!cluster || generatingDraft) return;
    setGeneratingDraft(true);
    try {
      const firstFullText = motions.find((m) => m.fullText)?.fullText || undefined;
      const res = await fetchWithAuth(
        `/api/council/motie-radar/clusters/${encodeURIComponent(cluster.id)}/draft-ai`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(firstFullText ? { fullMotionText: firstFullText } : {}),
        }
      );
      const data = await safeJson(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Conceptvoorstel genereren mislukt.");
      }
      if (data?.draft) {
        setAiDraft(data.draft);
        if (data.draft.titel) setCustomTitle(data.draft.titel);
        toast.success("Conceptvoorstel aangemaakt. U kunt dit direct meenemen naar de Gedeelde omgeving.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Conceptvoorstel aanmaken mislukt.");
    } finally {
      setGeneratingDraft(false);
    }
  };

  const togglePartnerId = (siteId: string) => {
    setSelectedPartnerIds((prev) =>
      prev.includes(siteId) ? prev.filter((id) => id !== siteId) : [...prev, siteId]
    );
  };

  const handleAddLocalFaction = () => {
    const clean = newFactionName.trim();
    if (!clean) return;
    if (!customLocalFactions.some((f) => f.toLowerCase() === clean.toLowerCase())) {
      setCustomLocalFactions((prev) => [...prev, clean]);
    }
    setNewFactionName("");
  };

  const handleForwardToSharedEnvironment = async () => {
    if (!cluster || forwarding) return;
    setForwarding(true);
    try {
      const partnerEntries = [
        ...selectedPartnerIds.map((siteId) => {
          const found = partnerStatus?.configuredPartners.find((p) => p.siteId === siteId);
          return {
            partnerId: siteId,
            partnerName: found?.siteName || siteId,
            type: "federated_partner" as const,
          };
        }),
        ...customLocalFactions.map((name) => ({
          partnerId: name
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, ""),
          partnerName: name,
          type: "local_faction" as const,
        })),
      ];

      const payload: Record<string, any> = {
        sourceClusterId: cluster.id,
        title: (customTitle || cluster.canonicalTitle).trim(),
        partnerIds: partnerEntries,
      };

      if (aiDraft) {
        payload.draftConstaterende = aiDraft.constaterende.map((s) => `- ${s}`).join("\n");
        payload.draftOverwegende = aiDraft.overwegende.map((s) => `- ${s}`).join("\n");
        payload.draftVerzoekt = aiDraft.verzoekt.map((s) => `- ${s}`).join("\n");
        payload.draftToelichting = aiDraft.toelichting || "";
      }

      const res = await fetchWithAuth("/api/gedeelde-omgeving/motions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await safeJson(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Doorzetten naar Gedeelde omgeving mislukt.");
      }

      const createdId = data?.motion?.id;
      toast.success("Motie-overleg gestart in de Gedeelde omgeving.");
      onClose();
      if (createdId) {
        onCreatedSharedMotion(createdId);
      }
    } catch (err: any) {
      toast.error(err?.message || "Starten van overleg mislukt.");
    } finally {
      setForwarding(false);
    }
  };

  const trace = cluster?.decisionTrace;
  const breakdown = trace?.scoreBreakdown;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Details en beslisboom"
      onClick={() => {
        if (!forwarding) onClose();
      }}
    >
      <div
        className="relative flex h-full w-full max-w-3xl flex-col border-l border-border bg-card text-foreground shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>Motie-Radar · 5-Poorts Beslisboom</span>
              {cluster && (
                <>
                  <span>·</span>
                  <span className="font-semibold text-foreground tabular-nums">
                    Score {Math.round(cluster.totalScore)} / 100
                  </span>
                </>
              )}
            </div>
            <h3 className="text-lg font-semibold leading-snug">
              {cluster?.canonicalTitle || "Clusterdetails laden..."}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={forwarding}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors shrink-0"
            aria-label="Sluiten"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-sm text-muted-foreground gap-2">
              <Loader2 className="h-5 w-5 animate-spin" />
              Beslisboom en voorbeeldmoties ophalen...
            </div>
          ) : error ? (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
              {error}
            </div>
          ) : cluster && trace ? (
            <>
              {/* 5-Gate Visual Decision Tree */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold">5-Poorts Beslisboom &amp; Score-opbouw</h4>
                  {breakdown && (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      Totaalscore: <strong className="text-foreground">{Math.round(breakdown.totalScore)}</strong>
                    </span>
                  )}
                </div>

                <div className="divide-y divide-border rounded-lg border border-border bg-background/60">
                  {/* Poort 1 */}
                  <div className="p-3.5 flex items-start gap-3">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold">Poort 1 · Status &amp; Recente periode</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {trace.gate1.motionCount} aangenomen moties ({trace.gate1.periodMonths} mnd)
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Periode: {formatNlDate(trace.gate1.earliestDate)} t/m {formatNlDate(trace.gate1.latestDate)}.
                      </p>
                    </div>
                  </div>

                  {/* Poort 2 */}
                  <div className="p-3.5 flex items-start gap-3">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold">Poort 2 · Raadsbreed draagvlak</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          Gem. {Math.round(trace.gate2.avgSupportPct)}% steun · Breedte {Math.round(trace.gate2.breadthScore)}/100
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {trace.gate2.verifiedVoteMotionCount} met geverifieerde stemcijfers
                        {trace.gate2.textualFallbackMotionCount > 0
                          ? `, ${trace.gate2.textualFallbackMotionCount} via tekstuele indicatie`
                          : ""}
                        {trace.gate2.leftRightBridgeMotionCount > 0
                          ? ` · ${trace.gate2.leftRightBridgeMotionCount} met links-rechts brug`
                          : ""}
                        .
                      </p>
                      {trace.gate2.blocksRepresented.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {trace.gate2.blocksRepresented.map((block) => (
                            <span
                              key={block}
                              className="rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[11px] text-foreground"
                            >
                              {PARTY_BLOCK_LABELS[block] || block}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Poort 3 */}
                  <div className="p-3.5 flex items-start gap-3">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold">Poort 3 · Landelijke trend &amp; plattelandsrelevantie</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {trace.gate3.municipalityCount} gemeenten (min. {trace.gate3.minMunicipalitiesRequired})
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        Trendscore {Math.round(trace.gate3.trendScore)}/100 · Regio-/plattelandsscore{" "}
                        {Math.round(trace.gate3.ruralRelevanceScore)}/100 · Gem. gelijkenis{" "}
                        {Math.round(trace.gate3.avgIntraSimilarity * 100)}%.
                      </p>
                      {trace.gate3.topTerms.length > 0 && (
                        <p className="text-[11px] text-muted-foreground">
                          Clustertermen: {trace.gate3.topTerms.slice(0, 8).join(", ")}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Poort 4 */}
                  <div className="p-3.5 flex items-start gap-3">
                    {trace.gate4.directionStatus === "richting_onduidelijk" ? (
                      <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold">
                          Poort 4 · Programma-match ({partyName}) &amp; Richtingcheck
                        </span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          Programmascore {Math.round(trace.gate4.programMatchScore)}/100
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground">{trace.gate4.reason}</p>
                      {cluster.matchedStandpunten.length > 0 && (
                        <div className="pt-1 space-y-1">
                          {cluster.matchedStandpunten.slice(0, 3).map((sp) => (
                            <div
                              key={`${sp.hoofdstukNr}-${sp.standpuntNr}`}
                              className="text-[11px] text-foreground flex items-start gap-1.5"
                            >
                              <BookOpen className="h-3.5 w-3.5 text-primary mt-0.5 shrink-0" />
                              <span>
                                <strong>
                                  H{sp.hoofdstukNr}.{sp.standpuntNr} {sp.titel}
                                </strong>{" "}
                                — <span className="text-muted-foreground">{sp.hoofdstukTitel}</span>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Poort 5 */}
                  <div className="p-3.5 flex items-start gap-3">
                    {trace.gate5.status === "nieuw" ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold">
                          Poort 5 · Dubbelcheck {municipalityName}
                        </span>
                        <span className="text-xs font-medium tabular-nums">
                          {trace.gate5.status === "nieuw"
                            ? "Nieuwe kans"
                            : trace.gate5.status === "al_ingediend"
                            ? "Al ingediend"
                            : "Mogelijk al behandeld"}
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {trace.gate5.matchCount === 0
                          ? `Geen recente moties, dossiers of toezeggingen met dit onderwerp gevonden in ${municipalityName}.`
                          : `${trace.gate5.matchCount} mogelijke lokale overeenkomst(en) gevonden (hoogste gelijkenis ${Math.round(
                              trace.gate5.highestSimilarity * 100
                            )}%).`}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Score breakdown row */}
                {breakdown && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                    <div className="rounded-md border border-border bg-muted/30 px-2.5 py-2">
                      <div className="text-[11px] text-muted-foreground">Programma</div>
                      <div className="text-sm font-semibold tabular-nums">
                        {Math.round(breakdown.programMatchScore)}
                      </div>
                    </div>
                    <div className="rounded-md border border-border bg-muted/30 px-2.5 py-2">
                      <div className="text-[11px] text-muted-foreground">Raadsbreedte</div>
                      <div className="text-sm font-semibold tabular-nums">
                        {Math.round(breakdown.crossPartyBreadthScore)}
                      </div>
                    </div>
                    <div className="rounded-md border border-border bg-muted/30 px-2.5 py-2">
                      <div className="text-[11px] text-muted-foreground">Trend</div>
                      <div className="text-sm font-semibold tabular-nums">
                        {Math.round(breakdown.trendScore)}
                      </div>
                    </div>
                    <div className="rounded-md border border-border bg-muted/30 px-2.5 py-2">
                      <div className="text-[11px] text-muted-foreground">Regio/Platteland</div>
                      <div className="text-sm font-semibold tabular-nums">
                        {Math.round(breakdown.ruralRelevanceScore)}
                      </div>
                    </div>
                    <div className="rounded-md border border-border bg-muted/30 px-2.5 py-2">
                      <div className="text-[11px] text-muted-foreground">Nieuwheidsbonus</div>
                      <div className="text-sm font-semibold tabular-nums">
                        +{Math.round(breakdown.localNoveltyBonus)}
                      </div>
                    </div>
                  </div>
                )}
              </section>

              {/* Local Double-Check Matches */}
              {cluster.steenwijkerlandMatches.length > 0 && (
                <section className="space-y-2.5">
                  <h4 className="text-sm font-semibold">
                    Mogelijke eerdere behandeling in {municipalityName}
                  </h4>
                  <div className="divide-y divide-border rounded-lg border border-border bg-background/60">
                    {cluster.steenwijkerlandMatches.map((match) => {
                      const safeUrl = toSafeHttpUrl(match.sourceUrl);
                      return (
                        <div key={match.id} className="p-3 flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-xs font-medium text-foreground">{match.title}</p>
                            <p className="text-[11px] text-muted-foreground tabular-nums">
                              {LOCAL_MATCH_SOURCE_LABELS[match.sourceType] || match.sourceType}
                              {match.date ? ` · ${formatNlDate(match.date)}` : ""} · Gelijkenis{" "}
                              {Math.round(match.similarity * 100)}%
                            </p>
                          </div>
                          {safeUrl && (
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-primary hover:underline whitespace-nowrap shrink-0"
                            >
                              Bron <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Example Municipalities & Motions */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-primary" />
                    Voorbeeldgemeenten &amp; aangenomen moties ({motions.length})
                  </h4>
                </div>
                <div className="space-y-2.5">
                  {motions.map((motion) => {
                    const safeUrl = toSafeHttpUrl(motion.sourceUrl);
                    const safeDocUrl = toSafeHttpUrl(motion.documentUrl);
                    const votes = motion.votesSummary;
                    const isLoadingText = Boolean(loadingMotionIds[motion.id]);
                    const warning = motionWarnings[motion.id];
                    const hasFullText = Boolean(motion.fullText);
                    const isExpanded = Boolean(expandedMotionIds[motion.id]);

                    return (
                      <div
                        key={motion.id}
                        className="rounded-lg border border-border bg-background/60 p-3.5 space-y-2"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                              <span>{motion.municipalityName}</span>
                              {motion.province && (
                                <span className="font-normal text-muted-foreground">
                                  ({motion.province})
                                </span>
                              )}
                              {motion.meetingDate && (
                                <span className="font-normal text-muted-foreground">
                                  · {formatNlDate(motion.meetingDate)}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-foreground">{motion.title}</p>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {votes && (
                              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 tabular-nums whitespace-nowrap">
                                {votes.votes_for} voor / {votes.votes_against} tegen
                              </span>
                            )}
                            {safeUrl && (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs text-primary hover:underline whitespace-nowrap"
                              >
                                RaadKijker <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                            {safeDocUrl && safeDocUrl !== safeUrl && (
                              <a
                                href={safeDocUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline whitespace-nowrap"
                              >
                                PDF <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>
                        </div>

                        {motion.summaryText && (
                          <p className="text-xs text-muted-foreground line-clamp-3">
                            {motion.summaryText}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span className="text-[11px] text-muted-foreground">
                            {motion.party ? `Indiener(s): ${motion.party}` : "Indiener niet gespecificeerd"}
                          </span>

                          {hasFullText ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setExpandedMotionIds((prev) => ({
                                  ...prev,
                                  [motion.id]: !prev[motion.id],
                                }))
                              }
                              className="h-7 text-xs whitespace-nowrap shrink-0"
                            >
                              <FileText className="h-3.5 w-3.5 mr-1.5" />
                              {isExpanded ? "Verberg motietekst" : "Toon volledige motietekst"}
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isLoadingText}
                              onClick={() => handleLoadFullMotionText(motion.id)}
                              className="h-7 text-xs whitespace-nowrap shrink-0"
                            >
                              {isLoadingText ? (
                                <>
                                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                  Ophalen...
                                </>
                              ) : (
                                <>
                                  <FileText className="h-3.5 w-3.5 mr-1.5" />
                                  Laad volledige motietekst
                                </>
                              )}
                            </Button>
                          )}
                        </div>

                        {warning && (
                          <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                            {warning}
                          </div>
                        )}

                        {hasFullText && isExpanded && (
                          <div className="rounded border border-border bg-muted/40 p-3 text-xs whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                            {motion.fullText}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Optional Free LLM Draft — ONLY visible if backend reports freeLlmConfigured === true */}
              {freeLlmConfigured && (
                <section className="rounded-lg border border-border bg-muted/20 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <h4 className="text-sm font-semibold flex items-center gap-1.5">
                        <Sparkles className="h-4 w-4 text-primary" />
                        Optioneel conceptvoorstel (gratis LLM)
                      </h4>
                      <p className="text-xs text-muted-foreground">
                        Zet deze landelijke voorbeeldmoties om naar een eerste lokaal concept voor {municipalityName}.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={generatingDraft}
                      onClick={handleGenerateFreeLlmDraft}
                      className="whitespace-nowrap shrink-0"
                    >
                      {generatingDraft ? (
                        <>
                          <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                          Opstellen...
                        </>
                      ) : (
                        <>
                          <Sparkles className="h-4 w-4 mr-1.5" />
                          Maak conceptvoorstel (gratis LLM)
                        </>
                      )}
                    </Button>
                  </div>

                  {aiDraft && (
                    <div className="rounded-md border border-border bg-card p-3.5 space-y-2 text-xs">
                      <div className="font-semibold text-foreground">{aiDraft.titel}</div>
                      {aiDraft.constaterende.length > 0 && (
                        <div>
                          <div className="font-medium text-muted-foreground">Constaterende dat:</div>
                          <ul className="list-disc pl-4 space-y-0.5">
                            {aiDraft.constaterende.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {aiDraft.overwegende.length > 0 && (
                        <div>
                          <div className="font-medium text-muted-foreground">Overwegende dat:</div>
                          <ul className="list-disc pl-4 space-y-0.5">
                            {aiDraft.overwegende.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {aiDraft.verzoekt.length > 0 && (
                        <div>
                          <div className="font-medium text-muted-foreground">Verzoekt het college:</div>
                          <ul className="list-disc pl-4 space-y-0.5">
                            {aiDraft.verzoekt.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <p className="text-[11px] text-muted-foreground pt-1">
                        Dit concept wordt automatisch meegenomen wanneer u hieronder overleg start in de Gedeelde omgeving.
                      </p>
                    </div>
                  )}
                </section>
              )}

              {/* Forward to Gedeelde omgeving */}
              <section
                ref={forwardSectionRef}
                className="rounded-lg border border-primary/30 bg-primary/5 p-4 space-y-4"
              >
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold flex items-center gap-2">
                    <Users className="h-4 w-4 text-primary" />
                    Start overleg in Gedeelde omgeving
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    Kies met welke partnerfracties u deze motie wilt bespreken en gezamenlijk wilt opstellen.
                  </p>
                </div>

                <div className="rounded-md border border-border bg-card px-3 py-2.5 flex items-start gap-2 text-xs text-muted-foreground">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                  <span>
                    <strong className="text-foreground">Strategische privacy gewaarborgd:</strong> alleen de
                    openbare motietitel, landelijke voorbeeldgemeenten en stemcijfers worden meegenomen. Interne
                    radar-scores, {partyName}-standpuntmatches en veto-regels blijven strikt privé.
                  </span>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="mr-forward-title" className="text-xs font-medium">
                    Werktitel voor het motie-overleg
                  </label>
                  <Input
                    id="mr-forward-title"
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    disabled={forwarding}
                    placeholder="Titel van de conceptmotie..."
                  />
                </div>

                {/* Configured partner sites checkboxes */}
                {partnerStatus && partnerStatus.configuredPartners.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium">Gekoppelde partnerfracties</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {partnerStatus.configuredPartners.map((partner) => {
                        const checked = selectedPartnerIds.includes(partner.siteId);
                        return (
                          <label
                            key={partner.siteId}
                            className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs cursor-pointer hover:bg-muted/40"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => togglePartnerId(partner.siteId)}
                              className="h-3.5 w-3.5 rounded border-border accent-primary"
                            />
                            <span className="truncate font-medium">{partner.siteName}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Free local council factions */}
                <div className="space-y-2">
                  <div className="text-xs font-medium">
                    Lokale raadsfracties uitnodigen / bijhouden (optioneel)
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      value={newFactionName}
                      onChange={(e) => setNewFactionName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddLocalFaction();
                        }
                      }}
                      disabled={forwarding}
                      placeholder="Bijv. CPB, VVD, CDA, GroenLinks-PvdA..."
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={forwarding || !newFactionName.trim()}
                      onClick={handleAddLocalFaction}
                      className="whitespace-nowrap shrink-0"
                    >
                      <Plus className="h-4 w-4 mr-1" />
                      Toevoegen
                    </Button>
                  </div>
                  {customLocalFactions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {customLocalFactions.map((faction) => (
                        <span
                          key={faction}
                          className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-xs"
                        >
                          {faction}
                          <button
                            type="button"
                            onClick={() =>
                              setCustomLocalFactions((prev) => prev.filter((f) => f !== faction))
                            }
                            className="text-muted-foreground hover:text-foreground"
                            aria-label={`Verwijder ${faction}`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    disabled={forwarding || !customTitle.trim()}
                    onClick={handleForwardToSharedEnvironment}
                    className="whitespace-nowrap shrink-0"
                  >
                    {forwarding ? (
                      <>
                        <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                        Overleg starten...
                      </>
                    ) : (
                      <>
                        <Send className="h-4 w-4 mr-1.5" />
                        Start overleg in Gedeelde omgeving
                      </>
                    )}
                  </Button>
                </div>
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default MotieRadarDetailDrawer;
