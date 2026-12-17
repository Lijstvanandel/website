import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Save,
  History,
  Copy,
  Download,
  ExternalLink,
  PanelLeftClose,
  PanelLeftOpen,
  MessageSquare,
  CheckCircle2,
  RotateCcw,
  Users,
  Plus,
  Send,
  Loader2,
  Radar,
  X,
  RefreshCw,
  Building2,
} from "lucide-react";
import { toast } from "sonner";
import { fetchWithAuth, getAuthToken, safeJson } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  SHARED_MOTION_POLL_STANCE_LABELS,
  SHARED_MOTION_SECTION_LABELS,
  SHARED_MOTION_STATUS_LABELS,
  SharedMotionCommentSection,
  SharedMotionDiscussionDto,
  SharedMotionPartnerEntryDto,
  SharedMotionPollStance,
  SharedMotionRevisionItemDto,
  SharedMotionStatus,
  SharedWorkspacePartnerStatusDto,
  formatNlDate,
  formatNlDateTime,
  toSafeHttpUrl,
} from "./motieRadarTypes";

interface SharedMotionWorkspaceProps {
  discussionId: string;
  token?: string;
  user?: any;
  actorInfo?: {
    partyId: string;
    partyName: string;
    isInternal: boolean;
  } | null;
  partnerStatus?: SharedWorkspacePartnerStatusDto | null;
  onBack: () => void;
  onOpenRadarCluster?: (clusterId: string) => void;
  onUpdated?: () => void;
}

const POLL_STANCES: SharedMotionPollStance[] = [
  "mee_indienen",
  "steunen",
  "aanpassen_nodig",
  "geen_steun",
  "in_beraad",
];

const STATUS_OPTIONS: SharedMotionStatus[] = [
  "nieuw_uit_radar",
  "in_overleg",
  "concept_gereed",
  "klaar_voor_indiening",
  "ingediend",
  "gearchiveerd",
];

const COMMENT_SECTIONS: Array<"alle" | SharedMotionCommentSection> = [
  "alle",
  "algemeen",
  "constaterende",
  "overwegende",
  "verzoekt",
];

function stanceBadgeClass(stance: SharedMotionPollStance): string {
  switch (stance) {
    case "mee_indienen":
      return "border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300";
    case "steunen":
      return "border-sky-500/40 bg-sky-500/15 text-sky-800 dark:text-sky-300";
    case "aanpassen_nodig":
      return "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300";
    case "geen_steun":
      return "border-destructive/40 bg-destructive/15 text-destructive";
    case "in_beraad":
    default:
      return "border-border bg-muted text-muted-foreground";
  }
}

export const SharedMotionWorkspace: React.FC<SharedMotionWorkspaceProps> = ({
  discussionId,
  token,
  actorInfo,
  partnerStatus,
  onBack,
  onOpenRadarCluster,
  onUpdated,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [motion, setMotion] = useState<SharedMotionDiscussionDto | null>(null);
  const [localActorInfo, setLocalActorInfo] = useState<{
    partyId: string;
    partyName: string;
    isInternal: boolean;
  } | null>(actorInfo || null);
  const effectiveActor = actorInfo || localActorInfo;

  // Layout state
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [mobilePane, setMobilePane] = useState<"concept" | "overleg" | "brondata">("concept");

  // Draft editor fields
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<SharedMotionStatus>("in_overleg");
  const [constaterende, setConstaterende] = useState("");
  const [overwegende, setOverwegende] = useState("");
  const [verzoekt, setVerzoekt] = useState("");
  const [toelichting, setToelichting] = useState("");
  const [changeSummary, setChangeSummary] = useState("");
  const [savingDraft, setSavingDraft] = useState(false);
  const [remoteNewerAvailable, setRemoteNewerAvailable] = useState(false);

  // Revisions modal
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [loadingRevisions, setLoadingRevisions] = useState(false);
  const [revisions, setRevisions] = useState<SharedMotionRevisionItemDto[]>([]);

  // Partner management (internal users)
  const [newLocalFaction, setNewLocalFaction] = useState("");
  const [savingPartners, setSavingPartners] = useState(false);

  // Poll form (own party)
  const [myStance, setMyStance] = useState<SharedMotionPollStance>("in_beraad");
  const [myPollNote, setMyPollNote] = useState("");
  const [savingPoll, setSavingPoll] = useState(false);

  // Poll form for recording a local faction's stance (internal users)
  const [showLocalPollForm, setShowLocalPollForm] = useState(false);
  const [localPollPartyName, setLocalPollPartyName] = useState("");
  const [localPollStance, setLocalPollStance] = useState<SharedMotionPollStance>("steunen");
  const [localPollNote, setLocalPollNote] = useState("");
  const [savingLocalPoll, setSavingLocalPoll] = useState(false);

  // Comments
  const [sectionFilter, setSectionFilter] = useState<"alle" | SharedMotionCommentSection>("alle");
  const [commentSection, setCommentSection] = useState<SharedMotionCommentSection>("algemeen");
  const [commentBody, setCommentBody] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [togglingCommentId, setTogglingCommentId] = useState<string | null>(null);

  // Realtime WebSocket state
  const [wsConnected, setWsConnected] = useState(false);
  const [activePresence, setActivePresence] = useState<
    Array<{ userId: string; name: string; partyName: string }>
  >([]);

  const isDirty = useMemo(() => {
    if (!motion) return false;
    return (
      title !== motion.title ||
      status !== motion.status ||
      constaterende !== motion.draftConstaterende ||
      overwegende !== motion.draftOverwegende ||
      verzoekt !== motion.draftVerzoekt ||
      toelichting !== motion.draftToelichting
    );
  }, [motion, title, status, constaterende, overwegende, verzoekt, toelichting]);

  const isDirtyRef = useRef(false);
  useEffect(() => {
    isDirtyRef.current = isDirty;
  }, [isDirty]);

  const applyMotionToForm = useCallback((m: SharedMotionDiscussionDto) => {
    setTitle(m.title || "");
    setStatus(m.status || "in_overleg");
    setConstaterende(m.draftConstaterende || "");
    setOverwegende(m.draftOverwegende || "");
    setVerzoekt(m.draftVerzoekt || "");
    setToelichting(m.draftToelichting || "");
    setRemoteNewerAvailable(false);
  }, []);

  const syncOwnPollFromMotion = useCallback(
    (m: SharedMotionDiscussionDto, partyIdOverride?: string) => {
      const targetPartyId = partyIdOverride || effectiveActor?.partyId;
      if (!targetPartyId) return;
      const ownPoll = m.polls.find(
        (p) => p.partyId.toLowerCase() === targetPartyId.toLowerCase()
      );
      if (ownPoll) {
        setMyStance(ownPoll.stance);
        setMyPollNote(ownPoll.note || "");
      }
    },
    [effectiveActor?.partyId]
  );

  const fetchMotion = useCallback(
    async (silent = false, forceReplaceForm = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetchWithAuth(
          `/api/gedeelde-omgeving/motions/${encodeURIComponent(discussionId)}`
        );
        const data = await safeJson(res, {});
        if (!res.ok) {
          throw new Error(data?.error || "Motie-overleg ophalen mislukt.");
        }
        if (data?.actor) {
          setLocalActorInfo(data.actor);
        }
        const loaded: SharedMotionDiscussionDto | null = data?.motion || null;
        if (loaded) {
          setMotion(loaded);
          syncOwnPollFromMotion(loaded, data?.actor?.partyId);
          if (!silent || forceReplaceForm || !isDirtyRef.current) {
            applyMotionToForm(loaded);
          } else {
            setRemoteNewerAvailable(true);
          }
          setError(null);
        }
      } catch (err: any) {
        if (!silent) {
          setError(err?.message || "Motie-overleg kon niet worden geladen.");
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [discussionId, applyMotionToForm, syncOwnPollFromMotion]
  );

  useEffect(() => {
    fetchMotion(false, true);
  }, [fetchMotion]);

  // Realtime WebSocket connection to /ws/gedeelde-omgeving
  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${protocol}//${window.location.host}/ws/gedeelde-omgeving`;

      try {
        ws = new WebSocket(wsUrl);
      } catch {
        setWsConnected(false);
        return;
      }

      ws.onopen = () => {
        attempt = 0;
        const authToken = token || getAuthToken();
        if (authToken) {
          ws?.send(JSON.stringify({ type: "auth", token: authToken }));
        } else {
          ws?.send(JSON.stringify({ type: "motion:join", discussionId }));
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "auth:ok") {
            setWsConnected(true);
            ws?.send(JSON.stringify({ type: "motion:join", discussionId }));
          } else if (msg.type === "motion:state" && msg.discussion) {
            setWsConnected(true);
            const incoming: SharedMotionDiscussionDto = msg.discussion;
            setMotion(incoming);
            syncOwnPollFromMotion(incoming);
            if (Array.isArray(msg.participants)) {
              setActivePresence(msg.participants);
            }
            if (!isDirtyRef.current) {
              applyMotionToForm(incoming);
            }
          } else if (msg.type === "motion:presence") {
            const list = Array.isArray(msg.participants)
              ? msg.participants
              : Array.isArray(msg.users)
              ? msg.users
              : null;
            if (list) setActivePresence(list);
          } else if (msg.type === "motion:updated") {
            if (isDirtyRef.current) {
              setRemoteNewerAvailable(true);
            } else {
              fetchMotion(true, true);
            }
          } else if (msg.type === "motion:poll_updated" && msg.polls && msg.pollSummary) {
            setMotion((prev) =>
              prev
                ? {
                    ...prev,
                    polls: msg.polls,
                    pollSummary: msg.pollSummary,
                  }
                : prev
            );
          } else if (msg.type === "motion:comment_added" && msg.comment) {
            setMotion((prev) => {
              if (!prev) return prev;
              if (prev.comments.some((c) => c.id === msg.comment.id)) return prev;
              return { ...prev, comments: [...prev.comments, msg.comment] };
            });
          } else if (msg.type === "motion:comment_resolved" && msg.comment) {
            setMotion((prev) =>
              prev
                ? {
                    ...prev,
                    comments: prev.comments.map((c) =>
                      c.id === msg.comment.id ? msg.comment : c
                    ),
                  }
                : prev
            );
          } else if (msg.type === "motion:access_revoked") {
            toast.error("Toegang tot dit motie-overleg is ingetrokken.");
            onBack();
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) {
          const delay = Math.min(15000, 1500 * Math.pow(2, attempt));
          attempt += 1;
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };

      ws.onerror = () => {
        setWsConnected(false);
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "motion:leave", discussionId }));
        }
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, [discussionId, token, applyMotionToForm, fetchMotion, syncOwnPollFromMotion, onBack]);

  // 15s polling fallback when WebSocket is disconnected
  useEffect(() => {
    if (wsConnected) return;
    const interval = window.setInterval(() => {
      fetchMotion(true, false);
    }, 15000);
    return () => window.clearInterval(interval);
  }, [wsConnected, fetchMotion]);

  const handleSaveDraft = async () => {
    if (!motion || savingDraft || !title.trim()) return;
    setSavingDraft(true);
    try {
      const res = await fetchWithAuth(
        `/api/gedeelde-omgeving/motions/${encodeURIComponent(motion.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: title.trim(),
            status,
            draftConstaterende: constaterende,
            draftOverwegende: overwegende,
            draftVerzoekt: verzoekt,
            draftToelichting: toelichting,
            changeSummary: changeSummary.trim() || undefined,
          }),
        }
      );
      const data = await safeJson(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Concept opslaan mislukt.");
      }
      if (data?.motion) {
        setMotion(data.motion);
        applyMotionToForm(data.motion);
      }
      setChangeSummary("");
      toast.success("Conceptversie opgeslagen.");
      onUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || "Opslaan mislukt.");
    } finally {
      setSavingDraft(false);
    }
  };

  const handleOpenRevisions = async () => {
    if (!motion) return;
    setRevisionsOpen(true);
    setLoadingRevisions(true);
    try {
      const res = await fetchWithAuth(
        `/api/gedeelde-omgeving/motions/${encodeURIComponent(motion.id)}/revisions`
      );
      const data = await safeJson(res, {});
      if (!res.ok) throw new Error(data?.error || "Versiehistorie ophalen mislukt.");
      setRevisions(Array.isArray(data?.revisions) ? data.revisions : []);
    } catch (err: any) {
      toast.error(err?.message || "Versiehistorie kon niet worden geladen.");
    } finally {
      setLoadingRevisions(false);
    }
  };

  const handleCopyAsCouncilMotion = async () => {
    const sections: string[] = [
      `MOTIE: ${title.trim() || "Conceptmotie"}`,
      "",
      "De gemeenteraad in vergadering bijeen,",
      "",
      "Constaterende dat:",
      constaterende.trim() || "- ...",
      "",
      "Overwegende dat:",
      overwegende.trim() || "- ...",
      "",
      "Verzoekt het college:",
      verzoekt.trim() || "- ...",
      "",
      "En gaat over tot de orde van de dag.",
    ];
    if (toelichting.trim()) {
      sections.push("", "Toelichting:", toelichting.trim());
    }

    try {
      await navigator.clipboard.writeText(sections.join("\n"));
      toast.success("Raadsmotie gekopieerd naar klembord.");
    } catch {
      toast.error("Kopiëren naar klembord mislukt.");
    }
  };

  const handleExport = async (format: "markdown" | "txt") => {
    if (!motion) return;
    try {
      const res = await fetchWithAuth(
        `/api/gedeelde-omgeving/motions/${encodeURIComponent(motion.id)}/export?format=${format}`
      );
      if (!res.ok) {
        const data = await safeJson(res, {});
        throw new Error(data?.error || "Exporteren mislukt.");
      }
      const text = await res.text();
      const blob = new Blob([text], {
        type: format === "markdown" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const slug = (motion.title || "motie")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60);
      a.download = `${slug || "motie"}.${format === "markdown" ? "md" : "txt"}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(
        format === "markdown" ? "Geëxporteerd als Markdown (.md)." : "Geëxporteerd als tekstbestand (.txt)."
      );
    } catch (err: any) {
      toast.error(err?.message || "Exporteren mislukt.");
    }
  };

  const handleSaveOwnPoll = async (stanceToSave: SharedMotionPollStance, noteToSave: string) => {
    if (!motion || savingPoll) return;
    setSavingPoll(true);
    setMyStance(stanceToSave);
    try {
      const res = await fetchWithAuth(
        `/api/gedeelde-omgeving/motions/${encodeURIComponent(motion.id)}/poll`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stance: stanceToSave,
            note: noteToSave.trim(),
          }),
        }
      );
      const data = await safeJson(res, {});
      if (!res.ok) throw new Error(data?.error || "Peiling opslaan mislukt.");
      if (data?.polls && data?.pollSummary) {
        setMotion((prev) =>
          prev ? { ...prev, polls: data.polls, pollSummary: data.pollSummary } : prev
        );
      }
      toast.success("Fractiestandpunt opgeslagen.");
      onUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || "Peiling opslaan mislukt.");
    } finally {
      setSavingPoll(false);
    }
  };

  const handleSaveLocalFactionPoll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!motion || savingLocalPoll || !localPollPartyName.trim()) return;
    setSavingLocalPoll(true);
    try {
      const cleanName = localPollPartyName.trim();
      const slug = cleanName
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "");
      const res = await fetchWithAuth(
        `/api/gedeelde-omgeving/motions/${encodeURIComponent(motion.id)}/poll`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            partyId: slug,
            partyName: cleanName,
            stance: localPollStance,
            note: localPollNote.trim(),
          }),
        }
      );
      const data = await safeJson(res, {});
      if (!res.ok) throw new Error(data?.error || "Peiling lokale fractie opslaan mislukt.");
      if (data?.polls && data?.pollSummary) {
        setMotion((prev) =>
          prev ? { ...prev, polls: data.polls, pollSummary: data.pollSummary } : prev
        );
      }
      setLocalPollPartyName("");
      setLocalPollNote("");
      setShowLocalPollForm(false);
      toast.success(`Peiling voor ${cleanName} opgeslagen.`);
      onUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || "Peiling opslaan mislukt.");
    } finally {
      setSavingLocalPoll(false);
    }
  };

  const handleUpdatePartners = async (nextPartners: SharedMotionPartnerEntryDto[]) => {
    if (!motion || savingPartners) return;
    setSavingPartners(true);
    try {
      const res = await fetchWithAuth(
        `/api/gedeelde-omgeving/motions/${encodeURIComponent(motion.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ partnerIds: nextPartners }),
        }
      );
      const data = await safeJson(res, {});
      if (!res.ok) throw new Error(data?.error || "Deelnemende fracties bijwerken mislukt.");
      if (data?.motion) {
        setMotion((prev) =>
          prev ? { ...prev, sharedWithPartners: data.motion.sharedWithPartners } : data.motion
        );
      }
      toast.success("Deelnemende fracties bijgewerkt.");
      onUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || "Bijwerken van fracties mislukt.");
    } finally {
      setSavingPartners(false);
    }
  };

  const handleAddLocalPartner = () => {
    if (!motion) return;
    const clean = newLocalFaction.trim();
    if (!clean) return;
    const slug = clean
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (motion.sharedWithPartners.some((p) => p.partnerId === slug)) {
      setNewLocalFaction("");
      return;
    }
    const next: SharedMotionPartnerEntryDto[] = [
      ...motion.sharedWithPartners,
      { partnerId: slug, partnerName: clean, type: "local_faction" },
    ];
    setNewLocalFaction("");
    handleUpdatePartners(next);
  };

  const handleToggleFederatedPartner = (siteId: string, siteName: string) => {
    if (!motion) return;
    const exists = motion.sharedWithPartners.some((p) => p.partnerId === siteId);
    const next = exists
      ? motion.sharedWithPartners.filter((p) => p.partnerId !== siteId)
      : [
          ...motion.sharedWithPartners,
          { partnerId: siteId, partnerName: siteName, type: "federated_partner" as const },
        ];
    handleUpdatePartners(next);
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!motion || submittingComment || !commentBody.trim()) return;
    setSubmittingComment(true);
    try {
      const res = await fetchWithAuth(
        `/api/gedeelde-omgeving/motions/${encodeURIComponent(motion.id)}/comments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            section: commentSection,
            body: commentBody.trim(),
          }),
        }
      );
      const data = await safeJson(res, {});
      if (!res.ok) throw new Error(data?.error || "Opmerking plaatsen mislukt.");
      if (data?.comment) {
        setMotion((prev) => {
          if (!prev) return prev;
          if (prev.comments.some((c) => c.id === data.comment.id)) return prev;
          return { ...prev, comments: [...prev.comments, data.comment] };
        });
      }
      setCommentBody("");
      toast.success("Opmerking geplaatst.");
    } catch (err: any) {
      toast.error(err?.message || "Opmerking plaatsen mislukt.");
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleToggleCommentResolved = async (commentId: string, resolved: boolean) => {
    if (!motion || togglingCommentId) return;
    setTogglingCommentId(commentId);
    try {
      const res = await fetchWithAuth(
        `/api/gedeelde-omgeving/motions/${encodeURIComponent(
          motion.id
        )}/comments/${encodeURIComponent(commentId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resolved }),
        }
      );
      const data = await safeJson(res, {});
      if (!res.ok) throw new Error(data?.error || "Status van opmerking bijwerken mislukt.");
      if (data?.comment) {
        setMotion((prev) =>
          prev
            ? {
                ...prev,
                comments: prev.comments.map((c) => (c.id === commentId ? data.comment : c)),
              }
            : prev
        );
      }
    } catch (err: any) {
      toast.error(err?.message || "Bijwerken mislukt.");
    } finally {
      setTogglingCommentId(null);
    }
  };

  const filteredComments = useMemo(() => {
    if (!motion) return [];
    if (sectionFilter === "alle") return motion.comments;
    return motion.comments.filter((c) => c.section === sectionFilter);
  }, [motion, sectionFilter]);

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-border bg-card py-20 text-sm text-muted-foreground gap-2">
        <Loader2 className="h-5 w-5 animate-spin" />
        Motie-overleg laden...
      </div>
    );
  }

  if (error || !motion) {
    return (
      <div className="rounded-lg border border-border bg-card p-6 space-y-3">
        <p className="text-sm text-destructive">{error || "Motie-overleg niet gevonden."}</p>
        <Button type="button" variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4 mr-1.5" />
          Terug naar Motie-overleg
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top workspace bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onBack}
            className="whitespace-nowrap shrink-0 px-2"
          >
            <ArrowLeft className="h-4 w-4 mr-1" />
            Overzicht
          </Button>
          <div className="h-5 w-px bg-border hidden sm:block" />
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">
              Gedeelde omgeving · Motie-overleg
              {activePresence.length > 1 && (
                <span className="ml-2 text-foreground">
                  · {activePresence.length} aanwezig
                </span>
              )}
            </div>
            <h3 className="text-sm font-semibold truncate">{motion.title}</h3>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setLeftCollapsed((v) => !v)}
            className="hidden lg:inline-flex h-8 text-xs whitespace-nowrap shrink-0"
            title={leftCollapsed ? "Toon brondata" : "Verberg brondata"}
          >
            {leftCollapsed ? (
              <>
                <PanelLeftOpen className="h-3.5 w-3.5 mr-1.5" />
                Brondata
              </>
            ) : (
              <>
                <PanelLeftClose className="h-3.5 w-3.5 mr-1.5" />
                Brondata verbergen
              </>
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleOpenRevisions}
            className="h-8 text-xs whitespace-nowrap shrink-0"
          >
            <History className="h-3.5 w-3.5 mr-1.5" />
            Versies ({motion.revisionsCount})
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCopyAsCouncilMotion}
            className="h-8 text-xs whitespace-nowrap shrink-0"
          >
            <Copy className="h-3.5 w-3.5 mr-1.5" />
            Kopieer als raadsmotie
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => handleExport("markdown")}
            className="h-8 text-xs whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 mr-1.5" />
            Markdown
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => handleExport("txt")}
            className="h-8 text-xs whitespace-nowrap shrink-0"
          >
            TXT
          </Button>
        </div>
      </div>

      {/* Remote conflict banner when dirty */}
      {remoteNewerAvailable && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          <span>
            Een andere deelnemer heeft het concept zojuist bijgewerkt. Sla uw wijzigingen op of laad de nieuwste versie.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fetchMotion(true, true)}
            className="h-7 text-xs whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3 w-3 mr-1" />
            Laad nieuwste versie
          </Button>
        </div>
      )}

      {/* Mobile pane tabs */}
      <div className="flex lg:hidden rounded-lg border border-border bg-muted/40 p-1 gap-1">
        {(
          [
            { id: "concept", label: "Concept" },
            { id: "overleg", label: `Overleg & Peiling (${motion.comments.length})` },
            { id: "brondata", label: "Brondata" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setMobilePane(tab.id)}
            className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mobilePane === tab.id
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 3-column desktop / tabbed mobile layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN: Brondata & Context */}
        {!leftCollapsed && (
          <aside
            className={`lg:col-span-3 space-y-4 ${
              mobilePane === "brondata" ? "block" : "hidden lg:block"
            }`}
          >
            <div className="rounded-lg border border-border bg-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold flex items-center gap-1.5">
                  <Building2 className="h-4 w-4 text-primary" />
                  Brondata &amp; context
                </h4>
              </div>

              {motion.sourceClusterId && onOpenRadarCluster && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenRadarCluster(motion.sourceClusterId!)}
                  className="w-full justify-center h-8 text-xs whitespace-nowrap"
                >
                  <Radar className="h-3.5 w-3.5 mr-1.5" />
                  Bekijk in Motie-Radar
                </Button>
              )}

              {motion.originSummary ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 text-center">
                    <div className="rounded border border-border bg-muted/30 p-2">
                      <div className="text-[11px] text-muted-foreground">Gemeenten</div>
                      <div className="text-base font-bold tabular-nums">
                        {motion.originSummary.municipalityCount}
                      </div>
                    </div>
                    <div className="rounded border border-border bg-muted/30 p-2">
                      <div className="text-[11px] text-muted-foreground">Gem. steun</div>
                      <div className="text-base font-bold tabular-nums">
                        {Math.round(motion.originSummary.avgSupportPct)}%
                      </div>
                    </div>
                  </div>

                  {motion.originSummary.exampleMotions.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-muted-foreground">
                        Voorbeeldgemeenten
                      </div>
                      <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                        {motion.originSummary.exampleMotions.map((ex, idx) => {
                          const safeUrl = toSafeHttpUrl(ex.sourceUrl);
                          return (
                            <div
                              key={`${ex.municipalityName}-${idx}`}
                              className="rounded border border-border bg-background/60 p-2.5 space-y-1 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold truncate">{ex.municipalityName}</span>
                                {ex.meetingDate && (
                                  <span className="text-[11px] text-muted-foreground shrink-0">
                                    {formatNlDate(ex.meetingDate)}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-muted-foreground line-clamp-2">
                                {ex.title}
                              </p>
                              <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
                                <span className="tabular-nums text-foreground/80">
                                  {ex.votesFor !== null && ex.votesAgainst !== null
                                    ? `${ex.votesFor} voor / ${ex.votesAgainst} tegen`
                                    : ex.supportPct !== null
                                    ? `${Math.round(ex.supportPct)}% steun`
                                    : ex.result || "Aangenomen"}
                                </span>
                                {safeUrl && (
                                  <a
                                    href={safeUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary hover:underline inline-flex items-center gap-0.5 whitespace-nowrap"
                                  >
                                    Bron <ExternalLink className="h-3 w-3" />
                                  </a>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <p className="text-[11px] text-muted-foreground border-t border-border pt-2">
                    Bron:{" "}
                    <a
                      href={toSafeHttpUrl(motion.originSummary.attribution?.url) || "https://raadkijker.nl"}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:text-primary"
                    >
                      RaadKijker
                    </a>{" "}
                    — de officiële gemeentelijke bron is altijd leidend.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Dit motie-overleg is rechtstreeks gestart in de Gedeelde omgeving zonder externe RaadKijker-brondata.
                </p>
              )}
            </div>

            {/* Participating Factions */}
            <div className="rounded-lg border border-border bg-card p-4 space-y-3">
              <h4 className="text-sm font-semibold flex items-center gap-1.5">
                <Users className="h-4 w-4 text-primary" />
                Uitgenodigde fracties
              </h4>

              {motion.sharedWithPartners.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Nog geen partnerfracties geselecteerd.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {motion.sharedWithPartners.map((p) => (
                    <span
                      key={p.partnerId}
                      className="inline-flex items-center gap-1 rounded border border-border bg-muted/50 px-2 py-0.5 text-xs"
                    >
                      {p.partnerName}
                      {effectiveActor?.isInternal && (
                        <button
                          type="button"
                          disabled={savingPartners}
                          onClick={() =>
                            handleUpdatePartners(
                              motion.sharedWithPartners.filter((x) => x.partnerId !== p.partnerId)
                            )
                          }
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`Verwijder ${p.partnerName}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}

              {effectiveActor?.isInternal && (
                <div className="space-y-2.5 pt-2 border-t border-border">
                  {partnerStatus && partnerStatus.configuredPartners.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        Gekoppelde partnerpartijen
                      </div>
                      {partnerStatus.configuredPartners.map((cp) => {
                        const checked = motion.sharedWithPartners.some(
                          (p) => p.partnerId === cp.siteId
                        );
                        return (
                          <label
                            key={cp.siteId}
                            className="flex items-center gap-2 text-xs cursor-pointer py-0.5"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={savingPartners}
                              onChange={() => handleToggleFederatedPartner(cp.siteId, cp.siteName)}
                              className="h-3.5 w-3.5 rounded border-border accent-primary"
                            />
                            <span className="truncate">{cp.siteName}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <Input
                      value={newLocalFaction}
                      onChange={(e) => setNewLocalFaction(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddLocalPartner();
                        }
                      }}
                      placeholder="Lokale fractie toevoegen..."
                      className="h-8 text-xs"
                      disabled={savingPartners}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={savingPartners || !newLocalFaction.trim()}
                      onClick={handleAddLocalPartner}
                      className="h-8 px-2.5 shrink-0"
                      aria-label="Fractie toevoegen"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}

        {/* CENTER COLUMN: Gezamenlijk concept */}
        <section
          className={`${leftCollapsed ? "lg:col-span-7" : "lg:col-span-5"} ${
            mobilePane === "concept" ? "block" : "hidden lg:block"
          }`}
        >
          <div className="rounded-lg border border-border bg-card p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <div>
                <h4 className="text-sm font-semibold">Gezamenlijk concept</h4>
                <p className="text-[11px] text-muted-foreground">
                  Laatst opgeslagen: {formatNlDateTime(motion.updatedAt)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="sm-status" className="text-xs text-muted-foreground">
                  Status
                </label>
                <select
                  id="sm-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as SharedMotionStatus)}
                  className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                >
                  {STATUS_OPTIONS.map((st) => (
                    <option key={st} value={st}>
                      {SHARED_MOTION_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sm-title" className="text-xs font-medium">
                Titel van de motie
              </label>
              <Input
                id="sm-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Titel van de conceptmotie..."
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sm-constaterende" className="text-xs font-medium">
                Constaterende dat
              </label>
              <Textarea
                id="sm-constaterende"
                rows={4}
                value={constaterende}
                onChange={(e) => setConstaterende(e.target.value)}
                placeholder="- Feitelijke aanleiding of landelijke ontwikkeling..."
                className="text-sm leading-relaxed"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sm-overwegende" className="text-xs font-medium">
                Overwegende dat
              </label>
              <Textarea
                id="sm-overwegende"
                rows={4}
                value={overwegende}
                onChange={(e) => setOverwegende(e.target.value)}
                placeholder="- Politieke argumenten en belang voor onze inwoners..."
                className="text-sm leading-relaxed"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sm-verzoekt" className="text-xs font-medium">
                Verzoekt het college
              </label>
              <Textarea
                id="sm-verzoekt"
                rows={4}
                value={verzoekt}
                onChange={(e) => setVerzoekt(e.target.value)}
                placeholder="- Concrete opdracht en gewenste terugkoppeling aan de raad..."
                className="text-sm leading-relaxed"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sm-toelichting" className="text-xs font-medium">
                Toelichting (optioneel)
              </label>
              <Textarea
                id="sm-toelichting"
                rows={3}
                value={toelichting}
                onChange={(e) => setToelichting(e.target.value)}
                placeholder="Korte mondelinge of schriftelijke toelichting bij de motie..."
                className="text-sm leading-relaxed"
              />
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 border-t border-border pt-3">
              <Input
                value={changeSummary}
                onChange={(e) => setChangeSummary(e.target.value)}
                placeholder="Korte samenvatting wijziging (optioneel)..."
                className="h-9 text-xs flex-1"
              />
              <Button
                type="button"
                disabled={savingDraft || !title.trim()}
                onClick={handleSaveDraft}
                className="whitespace-nowrap shrink-0"
              >
                {savingDraft ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    Opslaan...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4 mr-1.5" />
                    {isDirty ? "Wijzigingen opslaan" : "Versie opslaan"}
                  </>
                )}
              </Button>
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN: Partnerfractie-overleg (Steunpeiling + Opmerkingen per onderdeel) */}
        <aside
          className={`${leftCollapsed ? "lg:col-span-5" : "lg:col-span-4"} space-y-4 ${
            mobilePane === "overleg" ? "block" : "hidden lg:block"
          }`}
        >
          {/* Steunpeiling per fractie */}
          <div className="rounded-lg border border-border bg-card p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold">Steunpeiling per fractie</h4>
              <span className="text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                {motion.pollSummary.supportiveTotal} / {motion.pollSummary.total} steun
              </span>
            </div>

            {/* Own faction stance picker */}
            <div className="space-y-2 rounded-md border border-border bg-background/60 p-3">
              <div className="text-xs font-medium">
                Standpunt {effectiveActor?.partyName ? `(${effectiveActor.partyName})` : "uw fractie"}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {POLL_STANCES.map((st) => {
                  const active = myStance === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      disabled={savingPoll}
                      onClick={() => handleSaveOwnPoll(st, myPollNote)}
                      className={`rounded-md border px-2 py-1.5 text-left text-xs font-medium transition-colors ${
                        active
                          ? stanceBadgeClass(st)
                          : "border-border bg-card text-foreground hover:bg-muted/60"
                      }`}
                    >
                      {SHARED_MOTION_POLL_STANCE_LABELS[st]}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1.5 pt-1">
                <Input
                  value={myPollNote}
                  onChange={(e) => setMyPollNote(e.target.value)}
                  placeholder="Korte toelichting bij uw fractiestandpunt..."
                  className="h-8 text-xs"
                  disabled={savingPoll}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={savingPoll}
                  onClick={() => handleSaveOwnPoll(myStance, myPollNote)}
                  className="h-8 text-xs whitespace-nowrap shrink-0"
                >
                  Opslaan
                </Button>
              </div>
            </div>

            {/* Live overview of all polled factions */}
            <div className="space-y-2">
              {motion.polls.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  Nog geen fractiestandpunten vastgelegd.
                </p>
              ) : (
                motion.polls.map((poll) => (
                  <div
                    key={poll.id}
                    className="rounded-md border border-border bg-background/40 px-3 py-2 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate">{poll.partyName}</span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap shrink-0 ${stanceBadgeClass(
                          poll.stance
                        )}`}
                      >
                        {SHARED_MOTION_POLL_STANCE_LABELS[poll.stance]}
                      </span>
                    </div>
                    {poll.note && <p className="text-xs text-muted-foreground">{poll.note}</p>}
                  </div>
                ))
              )}
            </div>

            {/* Record local faction stance (internal users) */}
            {effectiveActor?.isInternal && (
              <div className="pt-2 border-t border-border">
                {!showLocalPollForm ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowLocalPollForm(true)}
                    className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    Peiling lokale fractie vastleggen
                  </Button>
                ) : (
                  <form onSubmit={handleSaveLocalFactionPoll} className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium">Lokale fractie peilen</span>
                      <button
                        type="button"
                        onClick={() => setShowLocalPollForm(false)}
                        className="text-muted-foreground hover:text-foreground"
                        aria-label="Sluiten"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <Input
                      value={localPollPartyName}
                      onChange={(e) => setLocalPollPartyName(e.target.value)}
                      placeholder="Naam fractie (bijv. CPB, VVD, CDA)..."
                      className="h-8 text-xs"
                      required
                    />
                    <select
                      value={localPollStance}
                      onChange={(e) => setLocalPollStance(e.target.value as SharedMotionPollStance)}
                      className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    >
                      {POLL_STANCES.map((st) => (
                        <option key={st} value={st}>
                          {SHARED_MOTION_POLL_STANCE_LABELS[st]}
                        </option>
                      ))}
                    </select>
                    <Input
                      value={localPollNote}
                      onChange={(e) => setLocalPollNote(e.target.value)}
                      placeholder="Toelichting (optioneel)..."
                      className="h-8 text-xs"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={savingLocalPoll || !localPollPartyName.trim()}
                      className="w-full h-8 text-xs"
                    >
                      {savingLocalPoll ? "Opslaan..." : "Peiling vastleggen"}
                    </Button>
                  </form>
                )}
              </div>
            )}
          </div>

          {/* Opmerkingen per onderdeel */}
          <div className="rounded-lg border border-border bg-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold flex items-center gap-1.5">
                <MessageSquare className="h-4 w-4 text-primary" />
                Opmerkingen ({motion.comments.length})
              </h4>
            </div>

            {/* Section filter tabs */}
            <div className="flex flex-wrap gap-1 border-b border-border pb-2">
              {COMMENT_SECTIONS.map((sec) => {
                const active = sectionFilter === sec;
                const label =
                  sec === "alle" ? "Alle" : SHARED_MOTION_SECTION_LABELS[sec];
                return (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => {
                      setSectionFilter(sec);
                      if (sec !== "alle") setCommentSection(sec);
                    }}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted/50 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {/* Comments list */}
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {filteredComments.length === 0 ? (
                <p className="text-xs text-muted-foreground py-3 text-center">
                  Nog geen opmerkingen voor dit onderdeel.
                </p>
              ) : (
                filteredComments.map((comment) => (
                  <div
                    key={comment.id}
                    className={`rounded-md border p-2.5 space-y-1.5 text-xs ${
                      comment.resolved
                        ? "border-border/60 bg-muted/30 opacity-75"
                        : "border-border bg-background/60"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold text-foreground">{comment.authorName}</span>
                        <span className="text-muted-foreground"> · {comment.authorParty}</span>
                      </div>
                      <span className="rounded border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground whitespace-nowrap shrink-0">
                        {SHARED_MOTION_SECTION_LABELS[comment.section] || comment.section}
                      </span>
                    </div>
                    <p
                      className={`text-xs whitespace-pre-wrap leading-relaxed ${
                        comment.resolved ? "line-through text-muted-foreground" : "text-foreground"
                      }`}
                    >
                      {comment.body}
                    </p>
                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
                      <span>{formatNlDateTime(comment.createdAt)}</span>
                      <button
                        type="button"
                        disabled={togglingCommentId === comment.id}
                        onClick={() => handleToggleCommentResolved(comment.id, !comment.resolved)}
                        className="inline-flex items-center gap-1 font-medium text-foreground/80 hover:text-primary transition-colors"
                      >
                        {comment.resolved ? (
                          <>
                            <RotateCcw className="h-3 w-3" />
                            Heropenen
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                            Opgelost
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* New comment form */}
            <form onSubmit={handleAddComment} className="space-y-2 border-t border-border pt-3">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="sm-comment-sec" className="text-[11px] text-muted-foreground">
                  Onderdeel
                </label>
                <select
                  id="sm-comment-sec"
                  value={commentSection}
                  onChange={(e) => setCommentSection(e.target.value as SharedMotionCommentSection)}
                  className="h-7 rounded border border-input bg-background px-2 text-[11px] text-foreground"
                >
                  {(["algemeen", "constaterende", "overwegende", "verzoekt"] as const).map((sec) => (
                    <option key={sec} value={sec}>
                      {SHARED_MOTION_SECTION_LABELS[sec]}
                    </option>
                  ))}
                </select>
              </div>
              <Textarea
                rows={2}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="Plaats een suggestie of vraag bij dit onderdeel..."
                className="text-xs"
                disabled={submittingComment}
              />
              <div className="flex justify-end">
                <Button
                  type="submit"
                  size="sm"
                  disabled={submittingComment || !commentBody.trim()}
                  className="h-8 text-xs whitespace-nowrap shrink-0"
                >
                  {submittingComment ? (
                    <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5 mr-1" />
                  )}
                  Plaats opmerking
                </Button>
              </div>
            </form>
          </div>
        </aside>
      </div>

      {/* Revisions Modal */}
      {revisionsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Versiehistorie"
          onClick={() => setRevisionsOpen(false)}
        >
          <div
            className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-lg border border-border bg-card text-foreground shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-4">
              <h4 className="text-base font-semibold flex items-center gap-2">
                <History className="h-4 w-4 text-primary" />
                Versiehistorie ({revisions.length})
              </h4>
              <button
                type="button"
                onClick={() => setRevisionsOpen(false)}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="Sluiten"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              {loadingRevisions ? (
                <div className="flex items-center justify-center py-10 text-sm text-muted-foreground gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Versies laden...
                </div>
              ) : revisions.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">
                  Geen opgeslagen revisies gevonden.
                </p>
              ) : (
                revisions.map((rev, idx) => (
                  <div
                    key={rev.id}
                    className="rounded-md border border-border bg-background/60 p-3.5 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        Versie {revisions.length - idx} · {rev.editorName} ({rev.editorParty})
                      </span>
                      <span className="text-muted-foreground">
                        {formatNlDateTime(rev.createdAt)}
                      </span>
                    </div>
                    {rev.changeSummary && (
                      <p className="text-muted-foreground">{rev.changeSummary}</p>
                    )}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-muted-foreground">
                        Status: {SHARED_MOTION_STATUS_LABELS[rev.snapshot.status] || rev.snapshot.status}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setTitle(rev.snapshot.title);
                          setStatus(rev.snapshot.status);
                          setConstaterende(rev.snapshot.draftConstaterende);
                          setOverwegende(rev.snapshot.draftOverwegende);
                          setVerzoekt(rev.snapshot.draftVerzoekt);
                          setToelichting(rev.snapshot.draftToelichting);
                          setChangeSummary(`Hersteld naar versie ${revisions.length - idx}`);
                          setRevisionsOpen(false);
                          toast.info("Versie geladen in de editor. Klik op 'Wijzigingen opslaan' om te bevestigen.");
                        }}
                        className="h-7 text-xs whitespace-nowrap"
                      >
                        Laad in editor
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SharedMotionWorkspace;
