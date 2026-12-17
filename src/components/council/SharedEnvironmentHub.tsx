import React, { useCallback, useEffect, useState } from "react";
import {
  Share2,
  FileText,
  Users,
  Plus,
  Search,
  RefreshCw,
  MessageSquare,
  CheckCircle2,
  Loader2,
  X,
  Radar,
  ArrowRight,
} from "lucide-react";
import { toast } from "sonner";
import { fetchWithAuth, safeJson } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import DeelpuntLibrary from "./DeelpuntLibrary";
import { SharedMotionWorkspace } from "./SharedMotionWorkspace";
import {
  SHARED_MOTION_STATUS_LABELS,
  SharedMotionDiscussionDto,
  SharedMotionStatus,
  SharedWorkspacePartnerStatusDto,
  formatNlDateTime,
} from "./motieRadarTypes";

interface SharedEnvironmentHubProps {
  token: string;
  user: any;
  initialMotionId?: string | null;
  onClearInitialMotion?: () => void;
  onOpenRadarCluster?: (clusterId: string) => void;
}

const ALL_STATUSES: SharedMotionStatus[] = [
  "nieuw_uit_radar",
  "in_overleg",
  "concept_gereed",
  "klaar_voor_indiening",
  "ingediend",
  "gearchiveerd",
];

function statusBadgeClass(status: SharedMotionStatus): string {
  switch (status) {
    case "nieuw_uit_radar":
      return "border-primary/30 bg-primary/10 text-primary";
    case "in_overleg":
      return "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300";
    case "concept_gereed":
      return "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300";
    case "klaar_voor_indiening":
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    case "ingediend":
      return "border-emerald-600/40 bg-emerald-600/15 text-emerald-800 dark:text-emerald-200";
    case "gearchiveerd":
    default:
      return "border-border bg-muted text-muted-foreground";
  }
}

export const SharedEnvironmentHub: React.FC<SharedEnvironmentHubProps> = ({
  token,
  user,
  initialMotionId,
  onClearInitialMotion,
  onOpenRadarCluster,
}) => {
  const [activeTab, setActiveTab] = useState<"moties" | "documenten">("moties");
  const [selectedMotionId, setSelectedMotionId] = useState<string | null>(initialMotionId || null);

  // Motions list state
  const [motions, setMotions] = useState<SharedMotionDiscussionDto[]>([]);
  const [actorInfo, setActorInfo] = useState<{
    partyId: string;
    partyName: string;
    isInternal: boolean;
  } | null>(null);
  const [partnerStatus, setPartnerStatus] = useState<SharedWorkspacePartnerStatusDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");

  // Create new motion discussion modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newVerzoekt, setNewVerzoekt] = useState("");
  const [selectedPartnerIds, setSelectedPartnerIds] = useState<string[]>([]);
  const [customFactions, setCustomFactions] = useState<string[]>([]);
  const [factionInput, setFactionInput] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (initialMotionId) {
      setActiveTab("moties");
      setSelectedMotionId(initialMotionId);
    }
  }, [initialMotionId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const fetchMotions = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set("status", statusFilter);
      if (debouncedQuery) params.set("q", debouncedQuery);
      const qs = params.toString();
      const res = await fetchWithAuth(`/api/gedeelde-omgeving/motions${qs ? `?${qs}` : ""}`);
      const data = await safeJson(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Ophalen van motie-overleggen mislukt.");
      }
      setMotions(Array.isArray(data?.motions) ? data.motions : []);
      if (data?.actor) setActorInfo(data.actor);
      if (data?.partnerStatus) setPartnerStatus(data.partnerStatus);
    } catch (err: any) {
      toast.error(err?.message || "Laden van motie-overleggen mislukt.");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, debouncedQuery]);

  useEffect(() => {
    if (activeTab === "moties") {
      fetchMotions();
    }
  }, [activeTab, fetchMotions]);

  const handleAddCustomFaction = () => {
    const clean = factionInput.trim();
    if (!clean) return;
    if (!customFactions.some((f) => f.toLowerCase() === clean.toLowerCase())) {
      setCustomFactions((prev) => [...prev, clean]);
    }
    setFactionInput("");
  };

  const handleCreateMotion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating || !newTitle.trim()) return;
    setCreating(true);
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
        ...customFactions.map((name) => ({
          partnerId: name
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, ""),
          partnerName: name,
          type: "local_faction" as const,
        })),
      ];

      const res = await fetchWithAuth("/api/gedeelde-omgeving/motions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTitle.trim(),
          status: "in_overleg",
          partnerIds: partnerEntries,
          draftVerzoekt: newVerzoekt.trim(),
        }),
      });
      const data = await safeJson(res, {});
      if (!res.ok) throw new Error(data?.error || "Aanmaken van motie-overleg mislukt.");

      const createdId = data?.motion?.id;
      setCreateOpen(false);
      setNewTitle("");
      setNewVerzoekt("");
      setSelectedPartnerIds([]);
      setCustomFactions([]);
      toast.success("Nieuw motie-overleg aangemaakt.");
      fetchMotions();
      if (createdId) {
        setSelectedMotionId(createdId);
      }
    } catch (err: any) {
      toast.error(err?.message || "Aanmaken mislukt.");
    } finally {
      setCreating(false);
    }
  };

  const handleCloseWorkspace = () => {
    setSelectedMotionId(null);
    onClearInitialMotion?.();
    fetchMotions();
  };

  return (
    <div className="space-y-5">
      {/* Unified Header + Tab Switcher */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border pb-4">
        <div className="space-y-0.5 min-w-0">
          <h2 className="text-xl font-bold tracking-tight flex items-center gap-2">
            <Share2 className="h-5 w-5 text-primary shrink-0" />
            <span>Gedeelde omgeving</span>
          </h2>
          <p className="text-sm text-muted-foreground">
            Werk samen met partnerfracties aan gezamenlijke conceptmoties, steunpeilingen en gedeelde documenten.
          </p>
        </div>

        <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-1 shrink-0 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => {
              setActiveTab("moties");
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === "moties"
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Motie-overleg
            {motions.length > 0 && (
              <span className="tabular-nums text-[11px] opacity-80">({motions.length})</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab("documenten");
              setSelectedMotionId(null);
              onClearInitialMotion?.();
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              activeTab === "documenten"
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            Documenten
          </button>
        </div>
      </div>

      {/* TAB 1: MOTIE-OVERLEG */}
      {activeTab === "moties" && (
        <>
          {selectedMotionId ? (
            <SharedMotionWorkspace
              discussionId={selectedMotionId}
              token={token}
              user={user}
              actorInfo={actorInfo}
              partnerStatus={partnerStatus}
              onBack={handleCloseWorkspace}
              onOpenRadarCluster={onOpenRadarCluster}
              onUpdated={fetchMotions}
            />
          ) : (
            <div className="space-y-4">
              {/* Filter & New Action Bar */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Zoek op titel, inhoud of deelnemende fractie..."
                    className="pl-9"
                  />
                </div>

                <select
                  aria-label="Filter op status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="h-9 rounded-md border border-input bg-background px-3 text-xs text-foreground"
                >
                  <option value="">Alle statussen</option>
                  {ALL_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {SHARED_MOTION_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={fetchMotions}
                  className="h-9 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                  Vernieuwen
                </Button>

                <Button
                  type="button"
                  size="sm"
                  onClick={() => setCreateOpen(true)}
                  className="h-9 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4 mr-1.5" />
                  Nieuw motie-overleg
                </Button>
              </div>

              {/* Motions list */}
              {loading ? (
                <div className="flex items-center justify-center rounded-lg border border-border bg-card py-16 text-sm text-muted-foreground gap-2">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  Motie-overleggen laden...
                </div>
              ) : motions.length === 0 ? (
                <div className="rounded-lg border border-border bg-card px-6 py-12 text-center space-y-3">
                  <Users className="mx-auto h-9 w-9 text-muted-foreground/60" />
                  <div className="space-y-1 max-w-md mx-auto">
                    <h3 className="text-sm font-semibold">Nog geen lopende motie-overleggen</h3>
                    <p className="text-xs text-muted-foreground">
                      Zet een kansrijke motie door vanuit de Motie-Radar of start hier direct een nieuw gezamenlijk motie-overleg met partnerfracties.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setCreateOpen(true)}
                    className="whitespace-nowrap"
                  >
                    <Plus className="h-4 w-4 mr-1.5" />
                    Nieuw motie-overleg starten
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3">
                  {motions.map((item) => (
                    <article
                      key={item.id}
                      onClick={() => setSelectedMotionId(item.id)}
                      className="cursor-pointer rounded-lg border border-border bg-card p-4 hover:border-primary/40 transition-colors space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${statusBadgeClass(
                                item.status
                              )}`}
                            >
                              {SHARED_MOTION_STATUS_LABELS[item.status] || item.status}
                            </span>
                            {item.originSummary && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <Radar className="h-3 w-3 text-primary" />
                                Uit Motie-Radar ({item.originSummary.municipalityCount} gemeenten)
                              </span>
                            )}
                          </div>
                          <h3 className="text-base font-semibold leading-snug text-foreground">
                            {item.title}
                          </h3>
                        </div>

                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMotionId(item.id);
                          }}
                          className="h-8 text-xs whitespace-nowrap shrink-0"
                        >
                          Openen
                          <ArrowRight className="h-3.5 w-3.5 ml-1" />
                        </Button>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground pt-1 border-t border-border/70">
                        <span className="inline-flex items-center gap-1.5 tabular-nums text-foreground">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                          <strong>{item.pollSummary.supportiveTotal}</strong> steun
                          {item.pollSummary.total > 0 ? ` / ${item.pollSummary.total} gepeild` : ""}
                        </span>
                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                          <MessageSquare className="h-3.5 w-3.5" />
                          {item.comments.length} opmerkingen
                        </span>
                        {item.sharedWithPartners.length > 0 && (
                          <span className="truncate">
                            Fracties:{" "}
                            <span className="text-foreground">
                              {item.sharedWithPartners.map((p) => p.partnerName).join(", ")}
                            </span>
                          </span>
                        )}
                        <span className="ml-auto text-[11px]">
                          Bijgewerkt {formatNlDateTime(item.updatedAt)}
                        </span>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* TAB 2: DOCUMENTEN (bestaande Deelpunt-documentbibliotheek volledig behouden) */}
      {activeTab === "documenten" && (
        <DeelpuntLibrary token={token} user={user} embedded />
      )}

      {/* Modal: Nieuw motie-overleg */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Nieuw motie-overleg starten"
          onClick={() => {
            if (!creating) setCreateOpen(false);
          }}
        >
          <div
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-lg border border-border bg-card text-foreground shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-4">
              <h3 className="text-base font-semibold">Nieuw motie-overleg starten</h3>
              <button
                type="button"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="Sluiten"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateMotion} className="p-5 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="new-sm-title" className="text-xs font-medium">
                  Titel van de motie
                </label>
                <Input
                  id="new-sm-title"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Bijv. Motie behoud wijkvoorzieningen en dorpshuizen"
                  disabled={creating}
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="new-sm-verzoekt" className="text-xs font-medium">
                  Eerste opzet &ldquo;Verzoekt het college&rdquo; (optioneel)
                </label>
                <Textarea
                  id="new-sm-verzoekt"
                  rows={3}
                  value={newVerzoekt}
                  onChange={(e) => setNewVerzoekt(e.target.value)}
                  placeholder="Korte schets van het verzoek aan het college..."
                  disabled={creating}
                />
              </div>

              {partnerStatus && partnerStatus.configuredPartners.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium">Gekoppelde partnerpartijen</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {partnerStatus.configuredPartners.map((partner) => {
                      const checked = selectedPartnerIds.includes(partner.siteId);
                      return (
                        <label
                          key={partner.siteId}
                          className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedPartnerIds((prev) =>
                                prev.includes(partner.siteId)
                                  ? prev.filter((x) => x !== partner.siteId)
                                  : [...prev, partner.siteId]
                              )
                            }
                            className="h-3.5 w-3.5 rounded border-border accent-primary"
                          />
                          <span className="truncate font-medium">{partner.siteName}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="text-xs font-medium">Lokale raadsfracties toevoegen (optioneel)</div>
                <div className="flex items-center gap-2">
                  <Input
                    value={factionInput}
                    onChange={(e) => setFactionInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddCustomFaction();
                      }
                    }}
                    placeholder="Bijv. CPB, VVD, CDA, GroenLinks-PvdA..."
                    disabled={creating}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleAddCustomFaction}
                    disabled={creating || !factionInput.trim()}
                    className="whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-4 w-4 mr-1" />
                    Toevoegen
                  </Button>
                </div>
                {customFactions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {customFactions.map((f) => (
                      <span
                        key={f}
                        className="inline-flex items-center gap-1 rounded border border-border bg-muted/50 px-2 py-0.5 text-xs"
                      >
                        {f}
                        <button
                          type="button"
                          onClick={() => setCustomFactions((prev) => prev.filter((x) => x !== f))}
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`Verwijder ${f}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCreateOpen(false)}
                  disabled={creating}
                  className="whitespace-nowrap shrink-0"
                >
                  Annuleren
                </Button>
                <Button
                  type="submit"
                  disabled={creating || !newTitle.trim()}
                  className="whitespace-nowrap shrink-0"
                >
                  {creating ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                      Aanmaken...
                    </>
                  ) : (
                    "Start motie-overleg"
                  )}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default SharedEnvironmentHub;
