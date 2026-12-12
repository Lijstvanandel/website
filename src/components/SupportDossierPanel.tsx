import React, { useState } from "react";
import {
  Sparkles,
  ShieldCheck,
  FileText,
  AlertCircle,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  RotateCw,
  Copy,
  Check,
  Search,
  BookOpen,
  ArrowRight,
  HelpCircle,
  Clock,
  Layers,
  CheckCircle2,
  Trash2,
  Lock,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { CouncilAgendaTopic, SupportDossier, DossierEvidenceItem, FactionControlQuestion } from "@/types/council";
import { MemberDocument } from "@/types/document";
import { useAuth } from "@/context/AuthContext";
import { safeLocalStorage, safeSessionStorage } from "@/lib/safeStorage";
import { buildFactionControlQuestionsForTopic } from "@/lib/standpuntMatcher";
import type { OtherPartyManifesto } from "@/data/otherPartiesPrograms";
import { usePartySettings, isDefaultOslParty } from "@/context/PartySettingsContext";

interface SupportDossierPanelProps {
  topic: CouncilAgendaTopic;
  token?: string | null;
  otherPartiesManifestos?: OtherPartyManifesto[];
  onDossierUpdated: (updatedTopic: CouncilAgendaTopic) => void;
  onOpenDocumentViewer: (doc: MemberDocument, initialPage?: number) => void;
  onOpenDossierTab?: (slug: string) => void;
  onAppendToInbreng?: (text: string, target: "markt" | "raad") => void;
}

export const SupportDossierPanel: React.FC<SupportDossierPanelProps> = ({
  topic,
  token: propToken,
  otherPartiesManifestos,
  onDossierUpdated,
  onOpenDocumentViewer,
  onOpenDossierTab,
  onAppendToInbreng,
}) => {
  const { settings: partySettings } = usePartySettings();
  const isDefaultOsl = isDefaultOslParty(partySettings);
  const municipalityLabel = partySettings.municipalityName || "Gemeente";
  const providerLabel = partySettings.councilProvider === "notubiz" ? "NotuBiz" : "iBabs";
  const portalBaseUrl =
    partySettings.councilProvider === "notubiz"
      ? (partySettings.notubizPortalUrl || "https://hoogeveen.raadsinformatie.nl").replace(/\/+$/, "")
      : "https://steenwijkerland.bestuurlijkeinformatie.nl";
  const { token: authContextToken } = useAuth();
  const effectiveToken =
    propToken ||
    authContextToken ||
    safeLocalStorage.getItem("auth_token") ||
    safeSessionStorage.getItem("auth_token") ||
    null;

  const [isCompiling, setIsCompiling] = useState(false);
  const [isExpanded, setIsExpanded] = useState(true);
  const [copiedQuestionIdx, setCopiedQuestionIdx] = useState<number | null>(null);
  const [copiedFactionQuestionId, setCopiedFactionQuestionId] = useState<string | null>(null);
  const [copiedQuoteId, setCopiedQuoteId] = useState<string | null>(null);
  const [showSourcesList, setShowSourcesList] = useState(false);
  const [resetting, setResetting] = useState(false);

  const dossier: SupportDossier | undefined = topic.compiledDossier;
  const fractieVragen: FactionControlQuestion[] =
    dossier?.fractieVragen && dossier.fractieVragen.length > 0
      ? dossier.fractieVragen
      : Array.isArray(otherPartiesManifestos)
      ? buildFactionControlQuestionsForTopic(topic, otherPartiesManifestos)
      : isDefaultOsl
      ? buildFactionControlQuestionsForTopic(topic)
      : [];
  const isBespreek = topic.category === "Oordeelvorming - bespreekstukken" || topic.category.toLowerCase().includes("bespreek");

  // Compile / Recompile Handler
  const handleCompileDossier = async () => {
    if (!effectiveToken) {
      toast.error("Niet geautoriseerd: geen actieve inlogsessie gevonden. Log alstublieft opnieuw in via het menu.");
      return;
    }

    setIsCompiling(true);
    setIsExpanded(true);
    try {
      const res = await fetch(`/api/council/topics/${encodeURIComponent(topic.id)}/compile-dossier`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${effectiveToken}`,
        },
      });

      const responseText = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(responseText);
      } catch (_jsonErr) {
        if (!res.ok) {
          throw new Error(`De server gaf een foutmelding (HTTP ${res.status}). Mogelijk duurde de documentanalyse te lang.`);
        }
        throw new Error("Ongeldig antwoord van de server bij het compileren van het dossier.");
      }

      if (!res.ok || !data.success) {
        throw new Error(data.error || "Fout bij het compileren van het ondersteuningsdossier.");
      }

      toast.success("Ondersteuningsdossier gecompileerd en gekoppeld!", {
        description: `Gekoppeld aan dossiersysteem: "${data.linkedDossier?.title || topic.title}"`,
      });

      onDossierUpdated(data.topic);
    } catch (err: any) {
      console.error("Fout bij compileren dossier:", err);
      toast.error(err.message || "Er is een fout opgetreden bij het compileren.");
    } finally {
      setIsCompiling(false);
    }
  };

  // Reset dossier handler
  const handleResetDossier = async () => {
    if (!confirm("Weet u zeker dat u dit ondersteuningsdossier wilt wissen?")) return;
    if (!effectiveToken) {
      toast.error("Niet geautoriseerd: geen actieve inlogsessie gevonden.");
      return;
    }

    setResetting(true);
    try {
      const res = await fetch(`/api/council/topics/${encodeURIComponent(topic.id)}/support-dossier`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${effectiveToken}`,
        },
      });
      const responseText = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(responseText);
      } catch (_jsonErr) {
        if (!res.ok) {
          throw new Error(`De server gaf een foutmelding (HTTP ${res.status}).`);
        }
        throw new Error("Ongeldig antwoord van de server bij het resetten van het dossier.");
      }
      if (res.ok && data.success) {
        toast.info("Ondersteuningsdossier gereset.");
        onDossierUpdated(data.topic);
      }
    } catch (err: any) {
      toast.error(err.message || "Kon dossier niet resetten.");
    } finally {
      setResetting(false);
    }
  };

  const handleCopyQuestion = (question: string, idx: number) => {
    navigator.clipboard.writeText(question);
    setCopiedQuestionIdx(idx);
    toast.success("Vraag gekopieerd naar klembord!");
    setTimeout(() => setCopiedQuestionIdx(null), 2000);
  };

  const handleCopyQuote = (quote: string, id: string) => {
    navigator.clipboard.writeText(`"${quote}"`);
    setCopiedQuoteId(id);
    toast.success("Citaat gekopieerd!");
    setTimeout(() => setCopiedQuoteId(null), 2000);
  };

  // Helper to normalize external municipal URLs into same-origin PDF proxy URLs
  const normalizeToViewerUrl = (rawUrl: string | undefined, docTitle: string, filename: string, docId?: string): string => {
    const trimmed = (rawUrl || "").trim();
    if (!trimmed || trimmed.startsWith("/uploads/fractiestukken/")) {
      const params = new URLSearchParams();
      if (docId) params.set("documentId", docId);
      if (docTitle) params.set("title", docTitle);
      if (filename) params.set("filename", filename);
      return `/api/council/document-proxy?${params.toString()}`;
    }
    if (trimmed.startsWith("/api/council/document-proxy") || trimmed.startsWith("/uploads/documents/") || trimmed.startsWith("/uploads/stemgedrag/") || trimmed.startsWith("/uploads/research/")) {
      return trimmed;
    }
    const resolvedExternal = trimmed.startsWith("/")
      ? `${portalBaseUrl}${trimmed}`
      : trimmed;
    if (resolvedExternal.startsWith("http://") || resolvedExternal.startsWith("https://")) {
      const params = new URLSearchParams({
        url: resolvedExternal,
        title: docTitle,
        filename,
      });
      if (docId) params.set("documentId", docId);
      return `/api/council/document-proxy?${params.toString()}`;
    }
    return trimmed;
  };

  // Helper to open real document at exact page
  const handleVerifyAtPage = (
    filename: string,
    page: number,
    quote?: string,
    explicitUrl?: string,
    explicitTitle?: string
  ) => {
    const normStr = (s: string) => s.toLowerCase().replace(/\.pdf$/i, "").replace(/[^a-z0-9]+/g, " ").trim();
    const cleanTarget = normStr(filename);

    const matchingTopicDoc = topic.documents?.find((d) => {
      const cleanTitle = normStr(d.title || "");
      return (
        d.id === filename ||
        (cleanTitle && cleanTarget && (cleanTitle === cleanTarget || cleanTitle.includes(cleanTarget) || cleanTarget.includes(cleanTitle)))
      );
    });

    const matchingArchiveDoc = dossier?.gefilterdeDocumenten?.find((d) => {
      const cleanArchiveFile = normStr(d.filename || "");
      const cleanArchiveTitle = normStr(d.title || "");
      return (
        (cleanArchiveFile && (cleanArchiveFile === cleanTarget || cleanArchiveFile.includes(cleanTarget) || cleanTarget.includes(cleanArchiveFile))) ||
        (cleanArchiveTitle && (cleanArchiveTitle === cleanTarget || cleanArchiveTitle.includes(cleanTarget) || cleanTarget.includes(cleanArchiveTitle)))
      );
    });

    const docTitle =
      explicitTitle ||
      matchingTopicDoc?.title ||
      matchingArchiveDoc?.title ||
      filename.replace(/\.pdf$/i, "").replace(/^[\d\s.\-_]+/, "");

    const candidateUrl =
      (explicitUrl && !explicitUrl.startsWith("/uploads/fractiestukken/") ? explicitUrl : undefined) ||
      matchingTopicDoc?.url ||
      (matchingArchiveDoc?.url && !matchingArchiveDoc.url.startsWith("/uploads/fractiestukken/") ? matchingArchiveDoc.url : undefined);

    const targetUrl = normalizeToViewerUrl(
      candidateUrl,
      docTitle,
      matchingArchiveDoc?.filename || filename,
      matchingTopicDoc?.id
    );

    const docObj: MemberDocument = {
      id: matchingTopicDoc?.id || `doc_verify_${filename.replace(/\W+/g, "_")}`,
      title: docTitle,
      fileUrl: targetUrl,
      fileType: "pdf",
      classification: matchingTopicDoc ? "openbaar" : "intern",
      description: quote ? `Verificatiepassage pagina ${page}: "${quote.slice(0, 120)}"` : `Bronverificatie pagina ${page}`,
      pageCount: Math.max(page, 1),
      uploadedAt: new Date().toISOString(),
      uploadedBy: matchingTopicDoc
        ? `${providerLabel} ${municipalityLabel}`
        : `Gemeente ${municipalityLabel} (Raadsarchief)`,
      tags: ["Ondersteuningsdossier", "Verificatie"],
    };

    onOpenDocumentViewer(docObj, page);
  };

  return (
    <div className="rounded-2xl border border-border/80 bg-card/60 backdrop-blur-xs shadow-xs overflow-hidden transition-all duration-300">
      {/* 1. Header & Compileer Blok (Het Strakke Blok met Opties) */}
      <div className="p-4 sm:p-5 bg-gradient-to-r from-accent/5 via-background to-muted/20 border-b border-border/70">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          {/* Linker info */}
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2 flex-wrap text-xs">
              <span className="font-semibold text-muted-foreground uppercase tracking-wider text-[10.5px]">
                Agendapunt:
              </span>
              <span className="font-medium text-foreground truncate max-w-md">
                {topic.title}
              </span>
              <div className="flex items-center gap-1.5 ml-1">
                <span className="text-muted-foreground text-xs">•</span>
                <span className="font-semibold text-muted-foreground text-[10.5px]">Status:</span>
                {isBespreek ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-400 border border-rose-500/30">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500 mr-1 animate-pulse" />
                    Bespreekstuk (Rood)
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-muted text-muted-foreground border border-border">
                    {topic.category || "Hamerstuk"}
                  </span>
                )}

                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                  <Lock className="w-3 h-3 mr-1 text-amber-500 shrink-0" />
                  Fractie-Intern & Vertrouwelijk (Vault-Beveiligd)
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground flex-wrap">
              <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                Zero-Hallucination Garantie
              </span>
              <span>•</span>
              <span>Metadata Term Store + 3.000+ raadsstukken archief</span>
              {dossier && (
                <>
                  <span>•</span>
                  <span className="text-foreground/80 font-mono text-[11px]">
                    Gecompileerd op {new Date(dossier.compiledAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Rechter actieknoppen */}
          <div className="flex items-center gap-2 shrink-0">
            {dossier && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsExpanded(!isExpanded)}
                className="h-9 px-3 text-xs text-muted-foreground hover:text-foreground"
                title={isExpanded ? "Klap dossier in" : "Klap dossier uit"}
              >
                {isExpanded ? (
                  <>
                    <ChevronUp className="w-4 h-4 mr-1 text-accent" />
                    Inklappen
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-4 h-4 mr-1 text-accent" />
                    Uitklappen
                  </>
                )}
              </Button>
            )}

            <Button
              type="button"
              variant={dossier ? "outline" : "default"}
              size="sm"
              disabled={isCompiling}
              onClick={handleCompileDossier}
              className={`h-9 px-4 text-xs font-semibold rounded-xl shadow-xs transition-all ${
                dossier
                  ? "border-accent/40 text-accent hover:bg-accent/10"
                  : "bg-accent hover:bg-accent/90 text-accent-foreground"
              }`}
            >
              {isCompiling ? (
                <>
                  <RotateCw className="w-3.5 h-3.5 mr-2 animate-spin text-accent" />
                  Compileren...
                </>
              ) : dossier ? (
                <>
                  <RotateCw className="w-3.5 h-3.5 mr-1.5" />
                  Hercompileer Dossier
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5 mr-1.5 text-amber-300" />
                  Compileer Ondersteuningsdossier
                </>
              )}
            </Button>
          </div>
        </div>

        {/* Laadanimatie bij compileren */}
        {isCompiling && (
          <div className="mt-4 p-3.5 rounded-xl bg-accent/10 border border-accent/30 flex items-center gap-3 animate-pulse">
            <Search className="w-5 h-5 text-accent animate-spin" />
            <div className="text-xs">
              <div className="font-semibold text-foreground">
                Zoeken in archief en feiten verifiëren...
              </div>
              <div className="text-muted-foreground text-[11px] mt-0.5">
                Hybride filtering over 3.000+ raadsstukken via Term Store tags &amp; kernen, extractie van letterlijke citaten met zero-hallucination controle.
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 2. Gecompileerd Dossier Output (Uitklapbare Sectie) */}
      {dossier && isExpanded && (
        <div className="p-4 sm:p-6 space-y-6">
          {/* Dossiersysteem Koppeling Banner */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-muted/40 border border-border/80">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-accent/15 text-accent flex items-center justify-center shrink-0">
                <Layers className="w-4 h-4" />
              </div>
              <div className="text-xs">
                <span className="text-muted-foreground">Gekoppeld aan Dossiersysteem: </span>
                <span className="font-bold text-foreground">
                  {topic.linkedDossierSlug ? topic.linkedDossierSlug.replace(/-/g, " ") : topic.title}
                </span>
                <span className="ml-2 inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-mono bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                  Actief gekoppeld
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 self-end sm:self-auto">
              {onOpenDossierTab && topic.linkedDossierSlug && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onOpenDossierTab(topic.linkedDossierSlug!)}
                  className="h-7 text-[11px] px-2.5 rounded-lg border-accent/40 text-accent hover:bg-accent/10"
                >
                  <BookOpen className="w-3 h-3 mr-1" />
                  Open in Dossiersysteem
                </Button>
              )}

              <Button
                size="sm"
                variant="ghost"
                disabled={resetting}
                onClick={handleResetDossier}
                className="h-7 text-[11px] px-2 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg"
                title="Wissen / herstarten"
              >
                <Trash2 className="w-3 h-3" />
              </Button>
            </div>
          </div>

          {/* 🚨 VRIJDAGMIDDAG-DUMP / NIEUWE STUKKEN ALERT BANNER */}
          {(topic.hasNewDocumentsSinceCompile || topic.documents.some((d) => d.isNewAfterCompile)) && (
            <div className="p-4 rounded-xl bg-rose-500/15 border-2 border-rose-500/40 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-pulse">
              <div className="flex items-start sm:items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-rose-500/20 text-rose-700 dark:text-rose-300 flex items-center justify-center shrink-0">
                  <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400" />
                </div>
                <div>
                  <div className="font-bold text-foreground text-sm flex items-center gap-2">
                    <span className="text-rose-700 dark:text-rose-400">⚠️ Nieuw document toegevoegd na dossier-compilatie!</span>
                  </div>
                  <p className="text-muted-foreground mt-0.5">
                    Er is recent een nieuw raadsvoorstel, nota van inlichtingen of financiële bijlage aan iBabs toegevoegd. Hercompileer dit ondersteuningsdossier direct zodat uw klemzetvragen en bewijslast gebaseerd zijn op de allernieuwste stukken.
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="default"
                onClick={handleCompileDossier}
                disabled={isCompiling}
                className="h-8 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shrink-0 shadow-xs"
              >
                <RotateCw className="w-3.5 h-3.5 mr-1.5" />
                Hercompileer met Nieuwe Stukken
              </Button>
            </div>
          )}

          {/* Drie Pijlers Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* PIJLER A: Historische Lijn (Context) */}
            <div className="p-4 rounded-xl border border-border bg-background space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between pb-2 border-b border-border/60 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-accent/15 text-accent font-bold text-xs flex items-center justify-center">
                      A
                    </span>
                    <h4 className="font-bold text-xs uppercase tracking-wide text-foreground">
                      Historische Lijn
                    </h4>
                  </div>
                  <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                </div>

                <div className="space-y-2">
                  <p className="text-xs text-foreground/90 leading-relaxed">
                    {dossier.historischeLijn}
                  </p>

                  {dossier.historischeLijn.includes("Geen waterdichte historische referentie") && (
                    <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-700 dark:text-amber-400 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        Strikte zero-hallucination regel actief: er worden geen aannames gedaan zonder directe archiefdekking.
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-border/50 text-[10.5px] text-muted-foreground">
                Bronkoppeling: Actuele vergaderstukken &amp; onderwerpspecifiek raadsarchief.
              </div>
            </div>

            {/* PIJLER B: De Bewijslast (Harde Feiten & Contradicties) */}
            <div className="p-4 rounded-xl border border-border bg-background space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between pb-2 border-b border-border/60 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 font-bold text-xs flex items-center justify-center">
                      B
                    </span>
                    <h4 className="font-bold text-xs uppercase tracking-wide text-foreground">
                      De Bewijslast
                    </h4>
                  </div>
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                </div>

                {dossier.bewijslast.length === 0 ? (
                  <div className="p-3 rounded-lg bg-muted/30 border border-dashed border-border text-center text-xs text-muted-foreground">
                    Geen harde contradicties aangetroffen in de gefilterde documenten.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {dossier.bewijslast.map((item, idx) => (
                      <div
                        key={item.id || idx}
                        className="p-3 rounded-lg border border-rose-500/30 bg-rose-500/5 space-y-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-rose-500/20 text-rose-700 dark:text-rose-300">
                            {item.type || "Contradictie"}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyQuote(item.quote, item.id)}
                            className="text-muted-foreground hover:text-foreground text-[10px] flex items-center gap-1"
                            title="Kopieer citaat"
                          >
                            {copiedQuoteId === item.id ? (
                              <Check className="w-3 h-3 text-emerald-500" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>Citaat</span>
                          </button>
                        </div>

                        {/* Finding description */}
                        <p className="text-[11.5px] font-medium text-foreground leading-snug">
                          {item.finding}
                        </p>

                        {/* Primary Source Reference */}
                        <div className="p-2 rounded bg-background/80 border border-border/70 space-y-1">
                          <div className="flex items-center justify-between text-[10.5px]">
                            <span className="font-semibold text-foreground truncate max-w-[170px]" title={item.sourceDocName}>
                              📄 {item.sourceDocName}
                            </span>
                            <span className="text-muted-foreground font-mono">
                              Pagina {item.page}
                            </span>
                          </div>
                          <p className="text-[11px] italic text-muted-foreground border-l-2 border-accent/70 pl-2">
                            "{item.quote}"
                          </p>

                          {/* CLICK-TO-VERIFY KNOP */}
                          <div className="pt-1.5 flex justify-end">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => handleVerifyAtPage(item.sourceDocName, item.page, item.quote, item.sourceDocUrl)}
                              className="h-6 text-[10.5px] px-2.5 rounded border-accent/40 bg-accent/10 hover:bg-accent/20 text-accent font-semibold flex items-center gap-1 shadow-2xs"
                            >
                              <CheckCircle2 className="w-3 h-3 text-accent" />
                              <span>Bekijk document (Pagina {item.page})</span>
                            </Button>
                          </div>
                        </div>

                        {/* Contradiction secondary source if present */}
                        {item.contradictionWith && (
                          <div className="p-2 rounded bg-background/80 border border-dashed border-rose-500/30 space-y-1">
                            <div className="flex items-center justify-between text-[10.5px]">
                              <span className="font-semibold text-rose-600 dark:text-rose-400 truncate max-w-[170px]" title={item.contradictionWith.sourceDocName}>
                                ⚖️ Archiefstuk: {item.contradictionWith.sourceDocName}
                              </span>
                              <span className="text-muted-foreground font-mono">
                                Pagina {item.contradictionWith.page}
                              </span>
                            </div>
                            <p className="text-[11px] italic text-muted-foreground border-l-2 border-rose-500/50 pl-2">
                              "{item.contradictionWith.quote}"
                            </p>

                            <div className="pt-1.5 flex justify-end">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  handleVerifyAtPage(
                                    item.contradictionWith!.sourceDocName,
                                    item.contradictionWith!.page,
                                    item.contradictionWith!.quote,
                                    item.contradictionWith!.sourceDocUrl
                                  )
                                }
                                className="h-6 text-[10.5px] px-2.5 rounded border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 font-semibold flex items-center gap-1"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Bekijk archiefstuk</span>
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-border/50 text-[10.5px] text-muted-foreground">
                Zero-Hallucination: Citaten zijn 1:1 geverifieerd tegen het PDF-archief.
              </div>
            </div>

            {/* PIJLER C: Klemzet-vragen voor de Wethouder */}
            <div className="p-4 rounded-xl border border-border bg-background space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between pb-2 border-b border-border/60 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-400 font-bold text-xs flex items-center justify-center">
                      C
                    </span>
                    <h4 className="font-bold text-xs uppercase tracking-wide text-foreground">
                      Klemzet-vragen Wethouder
                    </h4>
                  </div>
                  <HelpCircle className="w-3.5 h-3.5 text-amber-500" />
                </div>

                <div className="space-y-3">
                  {dossier.klemzetVragen.map((question, idx) => (
                    <div
                      key={idx}
                      className="p-3 rounded-lg border border-border/80 bg-muted/20 hover:bg-muted/40 transition-colors space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-bold text-accent text-xs">
                          #{idx + 1}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleCopyQuestion(question, idx)}
                            className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted"
                            title="Kopieer vraag"
                          >
                            {copiedQuestionIdx === idx ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-foreground leading-relaxed">
                        {question}
                      </p>

                      {/* Quick insert into inbreng */}
                      {onAppendToInbreng && (
                        <div className="flex items-center gap-2 pt-1 border-t border-border/40 text-[10px]">
                          <span className="text-muted-foreground">Invoegen in:</span>
                          <button
                            type="button"
                            onClick={() => onAppendToInbreng(`Vraag #${idx + 1}: ${question}\n`, "markt")}
                            className="text-accent hover:underline font-medium"
                          >
                            + Politieke Markt
                          </button>
                          <span className="text-muted-foreground">•</span>
                          <button
                            type="button"
                            onClick={() => onAppendToInbreng(`Vraag #${idx + 1}: ${question}\n`, "raad")}
                            className="text-accent hover:underline font-medium"
                          >
                            + Raadsvergadering
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-3 border-t border-border/50 text-[10.5px] text-muted-foreground">
                Geschikt voor Politieke Markt en mondelinge vragen in de raad.
              </div>
            </div>
          </div>

          {/* Blok D: Controlerende vragen aan andere fracties o.b.v. verkiezingsprogramma's 2026-2030 */}
          <div className="p-4 rounded-xl border border-border bg-background space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-border/60 flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-accent/15 text-accent font-bold text-xs flex items-center justify-center">
                  D
                </span>
                <div>
                  <h4 className="font-bold text-xs uppercase tracking-wide text-foreground flex items-center gap-2 flex-wrap">
                    <span>Vragen aan andere fracties</span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono normal-case bg-muted text-muted-foreground border border-border">
                      o.b.v. ingestelde verkiezingsprogramma&apos;s
                    </span>
                  </h4>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Controlerende interruptie- en debatvragen richting andere raadsfracties, uitsluitend geformuleerd wanneer hun eigen verkiezingsprogramma een aantoonbaar aanknopingspunt biedt.
                  </p>
                </div>
              </div>
              <Users className="w-4 h-4 text-accent shrink-0" />
            </div>

            {fractieVragen.length === 0 ? (
              <div className="p-3.5 rounded-lg bg-muted/20 border border-dashed border-border text-xs text-muted-foreground italic">
                Geen feitelijk onderbouwde vragen aan andere fracties geformuleerd: de ingestelde verkiezingsprogramma&apos;s van de andere partijen bevatten voor dit specifieke onderwerp geen concrete passages waarop zij in het debat aangesproken kunnen worden.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {fractieVragen.map((fq) => (
                  <div
                    key={fq.id}
                    className="p-3 rounded-lg border border-border/80 bg-muted/20 hover:bg-muted/35 transition-colors flex flex-col justify-between space-y-2.5"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-2 py-0.5 rounded text-[10.5px] font-display font-bold bg-accent/15 text-accent border border-accent/30">
                            Aan {fq.partyName}
                          </span>
                          {fq.programChapter && (
                            <span className="text-[10px] font-mono text-muted-foreground">
                              {fq.programChapter}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(
                              `Vraag aan ${fq.partyName}: ${fq.question}\n(Bron verkiezingsprogramma ${fq.partyName}, ${fq.programChapter || "2026-2030"}: "${fq.programBasisQuote}")`
                            );
                            setCopiedFactionQuestionId(fq.id);
                            toast.success(`Vraag aan ${fq.partyName} gekopieerd!`);
                            setTimeout(() => setCopiedFactionQuestionId(null), 2000);
                          }}
                          className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted"
                          title="Kopieer vraag + programmabron"
                        >
                          {copiedFactionQuestionId === fq.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      <p className="text-xs text-foreground leading-relaxed font-medium">
                        {fq.question}
                      </p>

                      <div className="p-2 rounded bg-background/90 border-l-2 border-accent border border-border/50 text-[10.5px] space-y-0.5">
                        <div className="flex items-center justify-between gap-2 text-[9.5px] font-semibold text-accent">
                          <span>Basis in verkiezingsprogramma {fq.partyName}:</span>
                          {fq.programPdfUrl && (
                            <a
                              href={fq.programPdfUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-0.5 hover:underline"
                            >
                              <span>PDF</span>
                              <ExternalLink className="w-2.5 h-2.5" />
                            </a>
                          )}
                        </div>
                        <p className="italic text-muted-foreground">
                          &ldquo;{fq.programBasisQuote}&rdquo;
                        </p>
                      </div>
                    </div>

                    {onAppendToInbreng && (
                      <div className="flex items-center gap-2 pt-1.5 border-t border-border/40 text-[10px]">
                        <span className="text-muted-foreground">Invoegen in:</span>
                        <button
                          type="button"
                          onClick={() =>
                            onAppendToInbreng(
                              `Vraag aan ${fq.partyName}: ${fq.question}\n`,
                              "markt"
                            )
                          }
                          className="text-accent hover:underline font-medium"
                        >
                          + Politieke Markt
                        </button>
                        <span className="text-muted-foreground">•</span>
                        <button
                          type="button"
                          onClick={() =>
                            onAppendToInbreng(
                              `Vraag aan ${fq.partyName}: ${fq.question}\n`,
                              "raad"
                            )
                          }
                          className="text-accent hover:underline font-medium"
                        >
                          + Raadsvergadering
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Gefilterde Bronnen & Audit Trail (Hybride Zoekresultaten) */}
          <div className="pt-2 border-t border-border/60">
            <button
              type="button"
              onClick={() => setShowSourcesList(!showSourcesList)}
              className="flex items-center justify-between w-full text-xs font-semibold text-muted-foreground hover:text-foreground py-1"
            >
              <div className="flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-accent" />
                <span>
                  Geraadpleegde Archiefstukken via Hybride Zoekopdracht ({dossier.gefilterdeDocumenten.length} documenten)
                </span>
              </div>
              {showSourcesList ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>

            {showSourcesList && (
              <div className="mt-3 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {dossier.gefilterdeDocumenten.map((doc, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-lg border border-border/70 bg-card/60 text-xs flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-foreground truncate" title={doc.title}>
                        {doc.title}
                      </div>
                      <div className="text-[10px] text-muted-foreground truncate mt-0.5" title={doc.filename}>
                        {doc.filename}
                      </div>
                      <div className="flex items-center gap-1 mt-1 flex-wrap">
                        <span className="px-1.5 py-0.2 rounded text-[9.5px] bg-muted font-medium text-muted-foreground">
                          {doc.dossier}
                        </span>
                        {doc.matchedTags?.slice(0, 2).map((t, i) => (
                          <span key={i} className="px-1.5 py-0.2 rounded text-[9.5px] bg-accent/10 text-accent font-medium">
                            #{t}
                          </span>
                        ))}
                      </div>
                    </div>

                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleVerifyAtPage(doc.filename, 1, undefined, doc.url, doc.title)}
                      className="h-7 w-7 p-0 shrink-0 text-accent hover:bg-accent/10"
                      title="Bekijk archiefstuk"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
