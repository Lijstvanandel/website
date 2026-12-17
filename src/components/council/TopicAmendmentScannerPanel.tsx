import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileSearch,
  FileText,
  FileUp,
  Handshake,
  Info,
  Loader2,
  Quote,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CouncilAgendaTopic } from "@/types/council";
import { useAuth } from "@/context/AuthContext";
import { usePartySettings } from "@/context/PartySettingsContext";
import { safeLocalStorage, safeSessionStorage } from "@/lib/safeStorage";
import { safeJson } from "@/lib/api";
import { logAmendmentScanAction } from "@/lib/councilAuditLogger";

interface ProposalDecisionPoint {
  index: number;
  letterlijke_tekst: string;
  amendabel_onderwerp: string;
}

interface ProposalAnatomy {
  titel: string;
  gemeente: string | null;
  beleidsdomein: string;
  beslispunten: ProposalDecisionPoint[];
  beleidskaders_en_instrumenten: string[];
  draaiknoppen: string[];
  zoektermen: string[];
}

interface ConfidentialityWarning {
  hasSignals: boolean;
  severity: "none" | "attachment_reference" | "high";
  isAttachmentReferenceOnly: boolean;
  summary: string;
  matches: Array<{
    label: string;
    excerpt: string;
    location: "header" | "body" | "filename";
  }>;
}

interface VerifiedAmendmentMatch {
  amendment_id: string;
  title: string;
  municipality_code: string;
  municipality_name: string;
  meeting_date: string | null;
  result: string | null;
  party: string | null;
  source_url: string;
  full_text: string | null;
  relevant: true;
  relevance_score: number;
  target_decision_point_index: number;
  target_decision_point_text: string;
  proposal_quote: string;
  amendment_quote: string;
  rationale: string;
  standpunt_alignment: "sluit_aan" | "neutraal" | "strijdig";
  standpunt_note: string;
  adaptation_hint: string;
}

interface RejectedAmendmentItem {
  amendment_id: string;
  title: string;
  municipality_name: string;
  code: string;
  reason: string;
  score?: number;
}

interface RejectedAmendmentSummary {
  totalCandidatesEvaluated: number;
  totalBeforeJudge: number;
  rejectedByJudge: number;
  rejectedLowScore: number;
  rejectedInvalidId: number;
  rejectedMissingDecisionPoint: number;
  rejectedHallucinatedQuote: number;
  noCandidatesReason?: string;
  items: RejectedAmendmentItem[];
}

interface AmendmentScanProgress {
  step: 1 | 2 | 3;
  stageLabel: string;
  percent: number;
  detail: string;
}

interface AmendmentScanRecord {
  id: string;
  topicId: string | null;
  sourceType: "topic_document" | "uploaded_pdf";
  sourceFilename: string;
  sourceSha256: string;
  proposalAnatomy: ProposalAnatomy | null;
  queriesUsed: string[];
  candidatesScanned: number;
  matches: VerifiedAmendmentMatch[];
  rejectedSummary: RejectedAmendmentSummary | null;
  status: "queued" | "running" | "completed" | "failed";
  errorMessage: string | null;
  createdByUserId: string | null;
  createdAt: string;
  finishedAt: string | null;
  fromCache?: boolean;
  progress?: AmendmentScanProgress;
}

interface PendingScanRequest {
  mode: "topic_document" | "uploaded_pdf";
  documentId?: string;
  file?: File;
  forceRescan?: boolean;
}

interface TopicAmendmentScannerPanelProps {
  topic: CouncilAgendaTopic;
  token?: string | null;
  onNavigateToSharedMotion?: (motionId: string) => void;
}

const MAX_PDF_BYTES = 25 * 1024 * 1024;

function toSafeExternalUrl(raw: string | null | undefined): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "https://raadkijker.nl";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    // fall through
  }
  return "https://raadkijker.nl";
}

function formatDutchDate(iso: string | null | undefined): string {
  if (!iso) return "Datum onbekend";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("nl-NL", { day: "numeric", month: "short", year: "numeric" });
}

function getResultBadgeMeta(result: string | null | undefined): {
  label: string;
  className: string;
} {
  const norm = String(result || "").trim().toLowerCase();
  if (norm === "adopted" || norm.includes("aangenomen")) {
    return {
      label: "Aangenomen",
      className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
    };
  }
  if (norm === "rejected" || norm.includes("verworpen") || norm.includes("afgewezen")) {
    return {
      label: "Verworpen",
      className: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
    };
  }
  if (norm === "withdrawn" || norm.includes("ingetrokken")) {
    return {
      label: "Ingetrokken",
      className: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
    };
  }
  return {
    label: result ? result : "Uitslag onbekend",
    className: "bg-muted text-muted-foreground border-border",
  };
}

function getAlignmentMeta(
  alignment: VerifiedAmendmentMatch["standpunt_alignment"],
  partyLabel: string
): { label: string; className: string } {
  if (alignment === "sluit_aan") {
    return {
      label: `Sluit aan bij ${partyLabel}`,
      className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
    };
  }
  if (alignment === "strijdig") {
    return {
      label: "Let op: strijdig",
      className: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
    };
  }
  return {
    label: "Neutraal",
    className: "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30",
  };
}

export const TopicAmendmentScannerPanel: React.FC<TopicAmendmentScannerPanelProps> = ({
  topic,
  token: propToken,
  onNavigateToSharedMotion,
}) => {
  const { token: authContextToken } = useAuth();
  const { settings: partySettings } = usePartySettings();
  const partyLabel = partySettings?.partyName || "Lijst van Andel";

  const effectiveToken =
    propToken ||
    authContextToken ||
    safeLocalStorage.getItem("auth_token") ||
    safeSessionStorage.getItem("auth_token") ||
    null;

  const pdfDocuments = useMemo(() => {
    const docs = Array.isArray(topic.documents) ? topic.documents : [];
    return docs.filter((d) => {
      const ft = String(d.fileType || "").toLowerCase();
      const title = String(d.title || "").toLowerCase();
      return !ft || ft.includes("pdf") || title.endsWith(".pdf") || !title.match(/\.(mp4|mp3|jpg|png|zip)$/);
    });
  }, [topic.documents]);

  const defaultDocId = useMemo(() => {
    if (pdfDocuments.length === 0) return "";
    const proposalDoc = pdfDocuments.find((d) =>
      /raadsvoorstel|voorstel|raadsbesluit|besluit/i.test(String(d.title || ""))
    );
    return String((proposalDoc || pdfDocuments[0]).id);
  }, [pdfDocuments]);

  const [isExpanded, setIsExpanded] = useState(true);
  const [inputMode, setInputMode] = useState<"topic_document" | "uploaded_pdf">(
    pdfDocuments.length > 0 ? "topic_document" : "uploaded_pdf"
  );
  const [selectedDocId, setSelectedDocId] = useState<string>(defaultDocId);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [scansHistory, setScansHistory] = useState<AmendmentScanRecord[]>([]);
  const [activeScan, setActiveScan] = useState<AmendmentScanRecord | null>(null);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [geminiConfigured, setGeminiConfigured] = useState<boolean>(true);

  const [showAnatomy, setShowAnatomy] = useState(false);
  const [showRejectedDetails, setShowRejectedDetails] = useState(false);
  const [expandedFullTextIds, setExpandedFullTextIds] = useState<Record<string, boolean>>({});
  const [creatingSharedId, setCreatingSharedId] = useState<string | null>(null);

  // Confidentiality confirmation modal state
  const [confDialogOpen, setConfDialogOpen] = useState(false);
  const [confWarning, setConfWarning] = useState<ConfidentialityWarning | null>(null);
  const [confFilename, setConfFilename] = useState<string>("");
  const [confCheckboxChecked, setConfCheckboxChecked] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<PendingScanRequest | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    setSelectedDocId(defaultDocId);
    setInputMode(pdfDocuments.length > 0 ? "topic_document" : "uploaded_pdf");
  }, [topic.id, defaultDocId, pdfDocuments.length]);

  const loadTopicScans = useCallback(async () => {
    if (!effectiveToken || !topic.id) return;
    setIsLoadingHistory(true);
    try {
      const res = await fetch(
        `/api/council/topics/${encodeURIComponent(topic.id)}/amendment-scans`,
        {
          headers: { Authorization: `Bearer ${effectiveToken}` },
        }
      );
      if (!res.ok) return;
      const data = await safeJson<any>(res, {});
      if (typeof data.geminiConfigured === "boolean") {
        setGeminiConfigured(data.geminiConfigured);
      }
      const list: AmendmentScanRecord[] = Array.isArray(data.scans) ? data.scans : [];
      setScansHistory(list);
      if (list.length > 0) {
        setActiveScan((prev) => (prev && prev.topicId === topic.id ? prev : list[0]));
      } else {
        setActiveScan(null);
      }
    } catch {
      // silent load error
    } finally {
      setIsLoadingHistory(false);
    }
  }, [effectiveToken, topic.id]);

  useEffect(() => {
    stopPolling();
    setActiveScan(null);
    setScanError(null);
    setUploadedFile(null);
    setExpandedFullTextIds({});
    loadTopicScans();
    return () => stopPolling();
  }, [topic.id, loadTopicScans, stopPolling]);

  const startPollingScan = useCallback(
    (scanId: string) => {
      stopPolling();
      pollTimerRef.current = setInterval(async () => {
        if (!effectiveToken) return;
        try {
          const res = await fetch(
            `/api/council/amendment-scans/${encodeURIComponent(scanId)}`,
            {
              headers: { Authorization: `Bearer ${effectiveToken}` },
            }
          );
          if (!res.ok) return;
          const data = await safeJson<any>(res, {});
          const scan: AmendmentScanRecord | undefined = data.scan;
          if (!scan) return;

          setActiveScan(scan);
          if (scan.status === "completed") {
            stopPolling();
            setScansHistory((prev) => [scan, ...prev.filter((s) => s.id !== scan.id)]);
            if (scan.matches.length > 0) {
              toast.success(
                `${scan.matches.length} geverifieerde amendement${scan.matches.length === 1 ? "" : "en"} gevonden in RaadKijker.`
              );
            } else {
              toast.info("Scan voltooid: 0 inhoudelijk passende amendementen gevonden.");
            }
          } else if (scan.status === "failed") {
            stopPolling();
            setScanError(scan.errorMessage || "De Amendementen-Scan is mislukt.");
            toast.error(scan.errorMessage || "De Amendementen-Scan is mislukt.");
          }
        } catch {
          // transient polling error; retry on next tick
        }
      }, 1500);
    },
    [effectiveToken, stopPolling]
  );

  // Resume polling if initial loaded scan is still running
  useEffect(() => {
    if (activeScan && (activeScan.status === "running" || activeScan.status === "queued")) {
      startPollingScan(activeScan.id);
    }
  }, [activeScan?.id, activeScan?.status, startPollingScan]);

  const triggerScan = async (
    req: PendingScanRequest,
    confirmedPublic = false
  ) => {
    if (!effectiveToken) {
      toast.error("Niet geautoriseerd: log opnieuw in om de Amendementen-Scanner te gebruiken.");
      return;
    }

    if (req.mode === "topic_document" && !req.documentId) {
      toast.error("Kies eerst een gekoppeld raadsdocument.");
      return;
    }
    if (req.mode === "uploaded_pdf" && !req.file) {
      toast.error("Selecteer eerst een Raadsvoorstel-PDF om te scannen.");
      return;
    }

    setIsSubmitting(true);
    setScanError(null);
    setIsExpanded(true);

    try {
      let res: Response;
      const endpoint = `/api/council/topics/${encodeURIComponent(topic.id)}/amendment-scan`;

      if (req.mode === "uploaded_pdf" && req.file) {
        const formData = new FormData();
        formData.append("file", req.file);
        formData.append("confirmedPublic", confirmedPublic ? "true" : "false");
        if (req.forceRescan) formData.append("forceRescan", "true");
        res = await fetch(endpoint, {
          method: "POST",
          headers: { Authorization: `Bearer ${effectiveToken}` },
          body: formData,
        });
      } else {
        res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${effectiveToken}`,
          },
          body: JSON.stringify({
            documentId: req.documentId,
            confirmedPublic,
            forceRescan: Boolean(req.forceRescan),
          }),
        });
      }

      const data = await safeJson<any>(res, {});

      // Confidentiality confirmation gate (HTTP 409)
      if (res.status === 409 && data.requiresPublicConfirmation && data.confidentialityWarning) {
        setPendingRequest(req);
        setConfWarning(data.confidentialityWarning);
        setConfFilename(data.sourceFilename || req.file?.name || "document.pdf");
        setConfCheckboxChecked(false);
        setConfDialogOpen(true);
        return;
      }

      if (!res.ok) {
        const errMsg = data.error || `Scan starten mislukt (HTTP ${res.status}).`;
        setScanError(errMsg);
        toast.error(errMsg);
        return;
      }

      const scan: AmendmentScanRecord | undefined = data.scan;
      if (scan) {
        setActiveScan({ ...scan, fromCache: Boolean(data.fromCache) });
        logAmendmentScanAction({
          action: data.fromCache ? "scan_cache_hit" : "scan_started",
          topicId: topic.id,
          scanId: scan.id,
          metadata: { sourceType: req.mode, fromCache: Boolean(data.fromCache) },
        });

        if (data.fromCache || scan.status === "completed") {
          setScansHistory((prev) => [scan, ...prev.filter((s) => s.id !== scan.id)]);
          toast.success(
            data.fromCache
              ? "Eerdere scan uit lokale cache geladen (0 Gemini-credits gebruikt)."
              : "Amendementen-Scan voltooid."
          );
        } else {
          startPollingScan(scan.id);
          toast.info("Amendementen-Scanner gestart...");
        }
      }
    } catch (err: any) {
      const msg = err?.message || "Netwerkfout bij starten van de Amendementen-Scanner.";
      setScanError(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFilePicked = (file: File | null) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      toast.error("Alleen PDF-bestanden (.pdf) zijn toegestaan.");
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      toast.error("Het PDF-bestand is groter dan het maximum van 25 MB.");
      return;
    }
    setUploadedFile(file);
    setInputMode("uploaded_pdf");
  };

  const handleConfirmConfidentialityAndScan = async () => {
    if (!pendingRequest || !confCheckboxChecked) return;
    setConfDialogOpen(false);
    await triggerScan(pendingRequest, true);
  };

  const handleDiscussInSharedEnvironment = async (match: VerifiedAmendmentMatch) => {
    if (!effectiveToken) {
      toast.error("Log opnieuw in om een overleg in de Gedeelde omgeving te starten.");
      return;
    }
    setCreatingSharedId(match.amendment_id);
    try {
      const title = `Amendement-idee op "${topic.title.slice(0, 75)}": ${match.title.slice(0, 80)}`;
      const res = await fetch("/api/gedeelde-omgeving/motions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${effectiveToken}`,
        },
        body: JSON.stringify({
          title,
          status: "in_overleg",
          draftConstaterende: `Op de raadsagenda staat het voorstel "${topic.title}", specifiek beslispunt #${match.target_decision_point_index}: "${match.target_decision_point_text}".`,
          draftOverwegende: `In gemeente ${match.municipality_name} (${formatDutchDate(match.meeting_date)}) werd het amendement "${match.title}" ingediend (${getResultBadgeMeta(match.result).label}). Citaat uit ons raadsvoorstel: "${match.proposal_quote}". Citaat uit het voorbeeldamendement: "${match.amendment_quote}".`,
          draftVerzoekt: match.adaptation_hint || match.rationale,
          draftToelichting: `Gevonden via de Amendementen-Scanner (score ${match.relevance_score}/100, standpuntcheck: ${match.standpunt_alignment} — ${match.standpunt_note}).\n\nBron: RaadKijker (${toSafeExternalUrl(match.source_url)}) — de officiële gemeentelijke bron is altijd leidend.`,
        }),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok || !data.motion?.id) {
        throw new Error(data.error || "Kon geen overleg starten in de Gedeelde omgeving.");
      }

      logAmendmentScanAction({
        action: "sent_to_shared_environment",
        topicId: topic.id,
        scanId: activeScan?.id || null,
        amendmentId: match.amendment_id,
      });

      toast.success("Overleg aangemaakt in de Gedeelde omgeving!");
      onNavigateToSharedMotion?.(data.motion.id);
    } catch (err: any) {
      toast.error(err?.message || "Kon overleg niet aanmaken in de Gedeelde omgeving.");
    } finally {
      setCreatingSharedId(null);
    }
  };

  const isRunning =
    isSubmitting || activeScan?.status === "running" || activeScan?.status === "queued";
  const currentStep = activeScan?.progress?.step ?? (isSubmitting ? 1 : 0);

  return (
    <div className="rounded-xl border border-indigo-500/30 bg-card shadow-2xs overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 bg-indigo-500/5 border-b border-indigo-500/20 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center shrink-0">
            <Scale className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="text-xs font-bold text-foreground">
                Amendementen-Scanner (RaadKijker + Gemini)
              </h4>
              <Badge
                variant="outline"
                className="text-[10px] py-0 px-1.5 border-indigo-500/30 text-indigo-700 dark:text-indigo-300 bg-indigo-500/10"
              >
                Anti-hallucinatie
              </Badge>
              {activeScan?.status === "completed" && (
                <Badge
                  variant="outline"
                  className={
                    activeScan.matches.length > 0
                      ? "text-[10px] py-0 px-1.5 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                      : "text-[10px] py-0 px-1.5 bg-muted text-muted-foreground border-border"
                  }
                >
                  {activeScan.matches.length} geverifieerd
                </Badge>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">
              Zoekt echte RaadKijker-amendementen uit andere gemeenten met letterlijke citaatcontrole op de beslispunten.
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setIsExpanded((v) => !v)}
          className="h-7 px-2 text-xs text-muted-foreground"
        >
          {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </Button>
      </div>

      {isExpanded && (
        <div className="p-4 space-y-4">
          {!geminiConfigured && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <strong>Geen Gemini API-sleutel geconfigureerd op de server.</strong> Configureer een gratis Gemini API-sleutel via{" "}
                <code className="px-1 py-0.5 rounded bg-background/60">GEMINI_FREE_API_KEY</code> of{" "}
                <code className="px-1 py-0.5 rounded bg-background/60">GEMINI_API_KEY</code> in{" "}
                <code className="px-1 py-0.5 rounded bg-background/60">.env</code> om raadsvoorstellen te scannen.
              </div>
            </div>
          )}

          {/* Input Mode Switch & Controls */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={inputMode === "topic_document" ? "default" : "outline"}
                onClick={() => setInputMode("topic_document")}
                disabled={pdfDocuments.length === 0}
                className="h-8 text-xs rounded-lg gap-1.5"
              >
                <FileText className="w-3.5 h-3.5" />
                Gekoppeld raadsvoorstel ({pdfDocuments.length})
              </Button>
              <Button
                type="button"
                size="sm"
                variant={inputMode === "uploaded_pdf" ? "default" : "outline"}
                onClick={() => setInputMode("uploaded_pdf")}
                className="h-8 text-xs rounded-lg gap-1.5"
              >
                <FileUp className="w-3.5 h-3.5" />
                Upload raadsvoorstel (PDF)
              </Button>
              {scansHistory.length > 1 && (
                <div className="ml-auto flex items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground">Eerdere scan:</span>
                  <Select
                    value={activeScan?.id || ""}
                    onValueChange={(id) => {
                      const found = scansHistory.find((s) => s.id === id);
                      if (found) setActiveScan(found);
                    }}
                  >
                    <SelectTrigger className="h-8 w-[190px] text-xs rounded-lg">
                      <SelectValue placeholder="Kies scan..." />
                    </SelectTrigger>
                    <SelectContent>
                      {scansHistory.map((s) => (
                        <SelectItem key={s.id} value={s.id} className="text-xs">
                          {s.sourceFilename.slice(0, 26)} ({s.matches.length})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            {inputMode === "topic_document" ? (
              <div className="flex flex-col sm:flex-row gap-2">
                <Select
                  value={selectedDocId}
                  onValueChange={setSelectedDocId}
                  disabled={pdfDocuments.length === 0 || isRunning}
                >
                  <SelectTrigger className="h-9 text-xs rounded-lg flex-1 bg-background">
                    <SelectValue placeholder="Kies een gekoppeld raadsdocument (PDF)..." />
                  </SelectTrigger>
                  <SelectContent>
                    {pdfDocuments.map((doc) => (
                      <SelectItem key={doc.id} value={String(doc.id)} className="text-xs">
                        {doc.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Button
                  type="button"
                  onClick={() =>
                    triggerScan({ mode: "topic_document", documentId: selectedDocId })
                  }
                  disabled={!selectedDocId || isRunning}
                  className="h-9 px-3.5 text-xs rounded-lg gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white shrink-0"
                >
                  {isRunning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Search className="w-3.5 h-3.5" />
                  )}
                  Scan op relevante amendementen
                </Button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    const file = e.dataTransfer.files?.[0] || null;
                    handleFilePicked(file);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={`p-4 rounded-xl border-2 border-dashed cursor-pointer transition-colors text-center ${
                    isDragging
                      ? "border-indigo-500 bg-indigo-500/10"
                      : "border-border hover:border-indigo-500/50 bg-muted/30"
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,application/pdf"
                    className="hidden"
                    onChange={(e) => handleFilePicked(e.target.files?.[0] || null)}
                  />
                  <FileUp className="w-5 h-5 mx-auto mb-1.5 text-indigo-600 dark:text-indigo-400" />
                  {uploadedFile ? (
                    <div className="text-xs font-medium text-foreground">
                      Geselecteerd: <span className="font-bold">{uploadedFile.name}</span>{" "}
                      <span className="text-muted-foreground">
                        ({(uploadedFile.size / (1024 * 1024)).toFixed(2)} MB)
                      </span>
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground">
                      Sleep een <strong>openbaar Raadsvoorstel (PDF)</strong> hierheen of klik om te kiezen (max. 25 MB)
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    Geheimhouding wordt automatisch gecontroleerd vóór verzending naar Gemini.
                  </span>
                  <Button
                    type="button"
                    onClick={() =>
                      triggerScan({ mode: "uploaded_pdf", file: uploadedFile || undefined })
                    }
                    disabled={!uploadedFile || isRunning}
                    className="h-9 px-3.5 text-xs rounded-lg gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white"
                  >
                    {isRunning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FileSearch className="w-3.5 h-3.5" />
                    )}
                    Scan geüploade PDF
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Live 3-Step Progress */}
          {isRunning && (
            <div className="p-3.5 rounded-xl bg-indigo-500/5 border border-indigo-500/20 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                <span className="flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
                  {activeScan?.progress?.stageLabel || "1. Raadsvoorstel ontleden"}
                </span>
                <span className="text-indigo-600 dark:text-indigo-400">
                  {activeScan?.progress?.percent ?? 15}%
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                {[
                  { step: 1, label: "1. Raadsvoorstel ontleden" },
                  { step: 2, label: "2. RaadKijker-amendementen zoeken" },
                  { step: 3, label: "3. Strikte relevantie- & citaatcontrole" },
                ].map((item) => {
                  const done = currentStep > item.step;
                  const active = currentStep === item.step;
                  return (
                    <div
                      key={item.step}
                      className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 ${
                        done
                          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                          : active
                            ? "bg-indigo-500/15 border-indigo-500/40 text-indigo-700 dark:text-indigo-300 font-semibold"
                            : "bg-background/60 border-border text-muted-foreground"
                      }`}
                    >
                      {done ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : active ? (
                        <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                      ) : (
                        <span className="w-3.5 h-3.5 rounded-full border border-current inline-block shrink-0" />
                      )}
                      <span className="truncate">{item.label}</span>
                    </div>
                  );
                })}
              </div>
              {activeScan?.progress?.detail && (
                <p className="text-[11px] text-muted-foreground">{activeScan.progress.detail}</p>
              )}
            </div>
          )}

          {/* Error Banner */}
          {scanError && !isRunning && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1">{scanError}</div>
            </div>
          )}

          {/* Completed Scan Results */}
          {activeScan && activeScan.status === "completed" && !isRunning && (
            <div className="space-y-3 pt-1">
              {/* Scan summary bar & force rescan */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground bg-muted/40 px-3 py-2 rounded-lg border border-border/70">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-foreground">{activeScan.sourceFilename}</span>
                  <span>•</span>
                  <span>{activeScan.candidatesScanned} kandidaten beoordeeld</span>
                  <span>•</span>
                  <span>{formatDutchDate(activeScan.finishedAt || activeScan.createdAt)}</span>
                  {activeScan.fromCache && (
                    <Badge variant="outline" className="text-[10px] py-0 px-1.5">
                      Uit lokale cache
                    </Badge>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (activeScan.sourceType === "topic_document") {
                      const matchedDoc = pdfDocuments.find(
                        (d) => String(d.title || "").trim() === activeScan.sourceFilename.trim()
                      );
                      const targetDocId = matchedDoc ? String(matchedDoc.id) : selectedDocId;
                      if (targetDocId) {
                        triggerScan({ mode: "topic_document", documentId: targetDocId, forceRescan: true });
                        return;
                      }
                    }
                    if (uploadedFile) {
                      triggerScan({ mode: "uploaded_pdf", file: uploadedFile, forceRescan: true });
                    } else {
                      toast.info("Selecteer het bestand opnieuw om een verse scan zonder cache uit te voeren.");
                    }
                  }}
                  className="h-6 px-2 text-[11px] gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  Opnieuw scannen
                </Button>
              </div>

              {/* Collapsible Extracted Decision Points & Queries */}
              {activeScan.proposalAnatomy && (
                <div className="rounded-xl border border-border bg-background/70 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowAnatomy((v) => !v)}
                    className="w-full px-3 py-2 flex items-center justify-between text-xs font-semibold text-foreground hover:bg-muted/40 transition-colors"
                  >
                    <span className="flex items-center gap-1.5">
                      <Info className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      Herkende beslispunten ({activeScan.proposalAnatomy.beslispunten.length}) & gebruikte zoektermen ({activeScan.queriesUsed.length})
                    </span>
                    {showAnatomy ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  {showAnatomy && (
                    <div className="px-3 pb-3 pt-1 border-t border-border/60 space-y-2.5 text-xs">
                      <div className="flex flex-wrap gap-1.5 items-center">
                        <span className="text-[11px] text-muted-foreground font-medium">Beleidsdomein:</span>
                        <Badge variant="secondary" className="text-[10px]">
                          {activeScan.proposalAnatomy.beleidsdomein}
                        </Badge>
                        {activeScan.proposalAnatomy.gemeente && (
                          <Badge variant="outline" className="text-[10px]">
                            {activeScan.proposalAnatomy.gemeente}
                          </Badge>
                        )}
                      </div>

                      {activeScan.proposalAnatomy.beslispunten.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                            Beslispunten in dit raadsvoorstel
                          </div>
                          {activeScan.proposalAnatomy.beslispunten.map((bp) => (
                            <div
                              key={bp.index}
                              className="p-2 rounded-lg bg-muted/40 border border-border/60 space-y-0.5"
                            >
                              <div className="font-semibold text-foreground">
                                Beslispunt #{bp.index}: {bp.letterlijke_tekst}
                              </div>
                              {bp.amendabel_onderwerp && (
                                <div className="text-[11px] text-muted-foreground">
                                  Amendabel onderwerp: {bp.amendabel_onderwerp}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {activeScan.queriesUsed.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                            Gebruikte zoektermen (RaadKijker)
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {activeScan.queriesUsed.map((q) => (
                              <Badge key={q} variant="outline" className="text-[11px] font-normal">
                                {q}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Honest 0-Results Empty State */}
              {activeScan.matches.length === 0 ? (
                <div className="p-4 rounded-xl bg-muted/30 border border-border text-center space-y-2">
                  <ShieldCheck className="w-6 h-6 mx-auto text-muted-foreground" />
                  <div className="text-xs font-semibold text-foreground">
                    Geen inhoudelijk passende amendementen gevonden in RaadKijker
                  </div>
                  <p className="text-xs text-muted-foreground max-w-xl mx-auto">
                    {activeScan.rejectedSummary?.noCandidatesReason
                      ? activeScan.rejectedSummary.noCandidatesReason
                      : `${activeScan.candidatesScanned} kandidaten zijn beoordeeld maar afgewezen wegens onvoldoende raakvlak met de beslispunten (drempel ≥ 75 + letterlijke citaatcontrole).`}
                  </p>
                </div>
              ) : (
                /* Verified Matches List */
                <div className="space-y-3">
                  {activeScan.matches.map((match) => {
                    const resultMeta = getResultBadgeMeta(match.result);
                    const alignMeta = getAlignmentMeta(match.standpunt_alignment, partyLabel);
                    const fullExpanded = Boolean(expandedFullTextIds[match.amendment_id]);
                    const safeUrl = toSafeExternalUrl(match.source_url);

                    return (
                      <div
                        key={match.amendment_id}
                        className="p-3.5 rounded-xl border border-border bg-background shadow-2xs space-y-3"
                      >
                        {/* Top metadata row */}
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant="outline"
                                className="text-[10px] font-bold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30"
                              >
                                Beslispunt #{match.target_decision_point_index}
                              </Badge>
                              <Badge variant="outline" className={`text-[10px] ${resultMeta.className}`}>
                                {resultMeta.label}
                              </Badge>
                              <Badge variant="outline" className={`text-[10px] ${alignMeta.className}`}>
                                {alignMeta.label}
                              </Badge>
                              <Badge variant="secondary" className="text-[10px] font-bold">
                                Score {match.relevance_score}/100
                              </Badge>
                            </div>
                            <h5 className="text-sm font-bold text-foreground leading-snug">
                              {match.title}
                            </h5>
                            <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                              <span className="flex items-center gap-1">
                                <Building2 className="w-3 h-3" />
                                {match.municipality_name}
                              </span>
                              <span className="flex items-center gap-1">
                                <Calendar className="w-3 h-3" />
                                {formatDutchDate(match.meeting_date)}
                              </span>
                              {match.party && <span>Indiener: {match.party}</span>}
                              <span className="font-mono text-[10px]">ID: {match.amendment_id}</span>
                            </div>
                          </div>
                        </div>

                        {/* Linked Decision Point */}
                        <div className="px-3 py-2 rounded-lg bg-indigo-500/5 border border-indigo-500/20 text-xs">
                          <span className="font-semibold text-indigo-700 dark:text-indigo-300">
                            Gekoppeld aan Beslispunt #{match.target_decision_point_index}:{" "}
                          </span>
                          <span className="text-foreground">{match.target_decision_point_text}</span>
                        </div>

                        {/* Side-by-side Verified Evidence Quotes */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          <div className="p-2.5 rounded-lg bg-muted/40 border border-border/80 space-y-1">
                            <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                              <Quote className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                              Geverifieerd citaat uit dit raadsvoorstel
                            </div>
                            <blockquote className="text-xs italic text-foreground border-l-2 border-indigo-500 pl-2">
                              “{match.proposal_quote}”
                            </blockquote>
                          </div>
                          <div className="p-2.5 rounded-lg bg-muted/40 border border-border/80 space-y-1">
                            <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                              <Quote className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                              Geverifieerd citaat uit RaadKijker-amendement
                            </div>
                            <blockquote className="text-xs italic text-foreground border-l-2 border-emerald-500 pl-2">
                              “{match.amendment_quote}”
                            </blockquote>
                          </div>
                        </div>

                        {/* Rationale, Standpunt Note & Adaptation Hint */}
                        <div className="space-y-1.5 text-xs">
                          <p className="text-foreground leading-relaxed">{match.rationale}</p>
                          {match.standpunt_note && (
                            <p className="text-[11px] text-muted-foreground">
                              <strong>Partijlijn ({partyLabel}):</strong> {match.standpunt_note}
                            </p>
                          )}
                          {match.adaptation_hint && (
                            <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[11px] text-foreground flex items-start gap-1.5">
                              <Sparkles className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                              <div>
                                <span className="font-semibold">Inspiratie voor vertaling:</span>{" "}
                                {match.adaptation_hint}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Collapsible Full Amendment Text */}
                        {match.full_text && (
                          <div className="rounded-lg border border-border/70 bg-muted/20 overflow-hidden">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedFullTextIds((prev) => ({
                                  ...prev,
                                  [match.amendment_id]: !prev[match.amendment_id],
                                }))
                              }
                              className="w-full px-3 py-1.5 text-[11px] font-semibold text-foreground flex items-center justify-between hover:bg-muted/40"
                            >
                              <span>Volledige amendementtekst ({match.municipality_name})</span>
                              {fullExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                            {fullExpanded && (
                              <pre className="p-3 pt-1 text-[11px] text-foreground whitespace-pre-wrap font-sans leading-relaxed max-h-72 overflow-y-auto border-t border-border/60">
                                {match.full_text}
                              </pre>
                            )}
                          </div>
                        )}

                        {/* Actions row */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/60">
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            Bekijk bron op RaadKijker
                          </a>

                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={creatingSharedId === match.amendment_id}
                            onClick={() => handleDiscussInSharedEnvironment(match)}
                            className="h-8 px-3 text-xs rounded-lg gap-1.5"
                          >
                            {creatingSharedId === match.amendment_id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Handshake className="w-3.5 h-3.5" />
                            )}
                            Bespreek in Gedeelde omgeving
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Collapsible Transparency Breakdown of Rejected Candidates */}
              {activeScan.rejectedSummary && activeScan.rejectedSummary.items.length > 0 && (
                <div className="rounded-xl border border-border bg-muted/20 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowRejectedDetails((v) => !v)}
                    className="w-full px-3 py-2 text-[11px] font-semibold text-muted-foreground hover:text-foreground flex items-center justify-between"
                  >
                    <span>
                      Transparantie: {activeScan.rejectedSummary.items.length} afgewezen kandidaten bekijken
                      {activeScan.rejectedSummary.rejectedHallucinatedQuote > 0
                        ? ` (${activeScan.rejectedSummary.rejectedHallucinatedQuote} geblokkeerd door citaatcontrole)`
                        : ""}
                    </span>
                    {showRejectedDetails ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {showRejectedDetails && (
                    <div className="px-3 pb-3 pt-1 border-t border-border/60 space-y-1.5">
                      {activeScan.rejectedSummary.items.map((item, idx) => (
                        <div
                          key={`${item.amendment_id}-${idx}`}
                          className="p-2 rounded-lg bg-background/80 border border-border/60 text-[11px] flex flex-col gap-0.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-foreground truncate">
                              {item.title} ({item.municipality_name})
                            </span>
                            {typeof item.score === "number" && (
                              <span className="text-[10px] text-muted-foreground shrink-0">
                                Score {item.score}
                              </span>
                            )}
                          </div>
                          <div className="text-muted-foreground">{item.reason}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {isLoadingHistory && !activeScan && !isRunning && (
            <div className="text-xs text-muted-foreground flex items-center gap-2 py-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Eerdere amendement-scans laden...
            </div>
          )}

          {/* Mandatory RaadKijker Attribution Footer */}
          <div className="pt-2 border-t border-border/60 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>
              Bron:{" "}
              <a
                href="https://raadkijker.nl"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-foreground"
              >
                RaadKijker (https://raadkijker.nl)
              </a>{" "}
              — de officiële gemeentelijke bron is altijd leidend.
            </span>
          </div>
        </div>
      )}

      {/* Confidentiality Warning Confirmation Dialog */}
      <Dialog open={confDialogOpen} onOpenChange={setConfDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <ShieldAlert
                className={`w-5 h-5 shrink-0 ${
                  confWarning?.severity === "high" ? "text-rose-600" : "text-amber-600"
                }`}
              />
              {confWarning?.isAttachmentReferenceOnly
                ? "Verwijzing naar geheime bijlage gedetecteerd"
                : "Waarschuwing: Mogelijke geheimhouding gedetecteerd"}
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed pt-1">
              {confWarning?.summary}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="text-xs text-muted-foreground">
              Bestand: <strong className="text-foreground">{confFilename}</strong>
            </div>

            {confWarning?.matches && confWarning.matches.length > 0 && (
              <div className="space-y-1.5 max-h-44 overflow-y-auto">
                {confWarning.matches.map((m, idx) => (
                  <div
                    key={idx}
                    className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] space-y-0.5"
                  >
                    <div className="font-semibold text-foreground">
                      {m.label}{" "}
                      <span className="font-normal text-muted-foreground">
                        ({m.location === "header" ? "kop/classificatie" : m.location === "filename" ? "bestandsnaam" : "tekst"})
                      </span>
                    </div>
                    <div className="text-muted-foreground italic">{m.excerpt}</div>
                  </div>
                ))}
              </div>
            )}

            <label className="flex items-start gap-2.5 p-3 rounded-lg bg-muted/50 border border-border cursor-pointer">
              <Checkbox
                checked={confCheckboxChecked}
                onCheckedChange={(v) => setConfCheckboxChecked(v === true)}
                className="mt-0.5"
              />
              <span className="text-xs text-foreground leading-snug">
                Ik bevestig dat dit specifieke bestand (<strong>{confFilename}</strong>) volledig{" "}
                <strong>openbaar</strong> is en geen geheime bijlagen of vertrouwelijke stukken bevat die niet naar de externe Gemini API mogen worden verzonden.
              </span>
            </label>
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setConfDialogOpen(false);
                setPendingRequest(null);
              }}
            >
              Annuleren
            </Button>
            <Button
              type="button"
              disabled={!confCheckboxChecked}
              onClick={handleConfirmConfidentialityAndScan}
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              Bevestigen & openbaar scannen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
