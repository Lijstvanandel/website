import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Users,
  Plus,
  Trash2,
  Save,
  Upload,
  FileText,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Loader2,
  AlertCircle,
  BookOpen,
  RotateCcw,
  CheckCircle2,
  ThumbsUp,
  ThumbsDown,
  Scale,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { safeJson } from "@/lib/api";
import type { OtherPartyManifesto, PartyManifestoPassage } from "@/data/otherPartiesPrograms";

interface OtherPartiesMeta {
  isCustom: boolean;
  count: number;
  updatedAt?: string;
  updatedBy?: string;
  presetName?: string;
}

interface OtherPartiesProgramsManagerProps {
  token: string;
  municipalityName?: string;
  onUpdated?: () => void;
}

const DOMAIN_SUGGESTIONS = [
  "wonen",
  "financien",
  "economie",
  "mobiliteit",
  "duurzaamheid",
  "bestuur",
  "sociaal",
  "natuur",
  "veiligheid",
  "onderwijs",
  "algemeen",
];

function createEmptyPassage(partyId: string): PartyManifestoPassage {
  const cleanId = (partyId || "partij").toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return {
    id: `${cleanId}_passage_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    domain: "algemeen",
    chapterOrSection: "",
    keywords: [],
    defaultStance: "genuanceerd",
    stanceSummary: "",
    verbatimQuote: "",
    controlQuestionTemplate: "",
  };
}

function createEmptyParty(): OtherPartyManifesto {
  const suffix = Math.floor(10 + Math.random() * 89);
  return {
    partyId: `PARTIJ_${suffix}`,
    partyName: "Nieuwe Fractie",
    partyFullName: "Nieuwe Raadsfractie",
    programTitle: "Verkiezingsprogramma",
    programPdfUrl: "",
    generalProfile: "",
    passages: [createEmptyPassage(`partij_${suffix}`)],
  };
}

export const OtherPartiesProgramsManager: React.FC<OtherPartiesProgramsManagerProps> = ({
  token,
  municipalityName,
  onUpdated,
}) => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [manifestos, setManifestos] = useState<OtherPartyManifesto[]>([]);
  const [meta, setMeta] = useState<OtherPartiesMeta | null>(null);
  const [expandedPartyIds, setExpandedPartyIds] = useState<Record<string, boolean>>({});
  const [rawKeywordsMap, setRawKeywordsMap] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applyingPreset, setApplyingPreset] = useState<string | null>(null);
  const [uploadingPdfIdx, setUploadingPdfIdx] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const pdfInputRefs = useRef<Record<number, HTMLInputElement | null>>({});

  const syncRawKeywords = useCallback((list: OtherPartyManifesto[]) => {
    const map: Record<string, string> = {};
    for (const party of list) {
      for (const passage of party.passages || []) {
        map[passage.id] = (passage.keywords || []).join(", ");
      }
    }
    setRawKeywordsMap(map);
  }, []);

  const loadManifestos = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/party-settings/other-parties", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.error || "Kon raadsfracties niet laden.");
      }
      const list: OtherPartyManifesto[] = Array.isArray(data.manifestos) ? data.manifestos : [];
      setManifestos(list);
      setMeta(data.meta || null);
      syncRawKeywords(list);
      setDirty(false);
    } catch (err: any) {
      setLoadError(err?.message || "Laden van raadsfracties mislukt.");
    } finally {
      setLoading(false);
    }
  }, [token, syncRawKeywords]);

  useEffect(() => {
    void loadManifestos();
  }, [loadManifestos]);

  const totalPassages = useMemo(
    () => manifestos.reduce((acc, item) => acc + (item.passages?.length || 0), 0),
    [manifestos]
  );

  const filteredIndexedManifestos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return manifestos
      .map((party, index) => ({ party, index }))
      .filter(({ party }) => {
        if (!q) return true;
        return (
          party.partyId.toLowerCase().includes(q) ||
          party.partyName.toLowerCase().includes(q) ||
          party.partyFullName.toLowerCase().includes(q) ||
          party.generalProfile.toLowerCase().includes(q) ||
          (party.passages || []).some(
            (p) =>
              p.domain.toLowerCase().includes(q) ||
              p.chapterOrSection.toLowerCase().includes(q) ||
              p.stanceSummary.toLowerCase().includes(q) ||
              (p.keywords || []).some((k) => k.toLowerCase().includes(q))
          )
        );
      });
  }, [manifestos, searchQuery]);

  const toggleExpand = (key: string) => {
    setExpandedPartyIds((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const updatePartyField = <K extends keyof OtherPartyManifesto>(
    partyIndex: number,
    field: K,
    value: OtherPartyManifesto[K]
  ) => {
    setManifestos((prev) =>
      prev.map((item, idx) => (idx === partyIndex ? { ...item, [field]: value } : item))
    );
    setDirty(true);
  };

  const handleAddParty = () => {
    const created = createEmptyParty();
    setManifestos((prev) => [created, ...prev]);
    setRawKeywordsMap((prev) => ({ ...prev, [created.passages[0].id]: "" }));
    setExpandedPartyIds((prev) => ({ ...prev, [created.partyId]: true }));
    setDirty(true);
  };

  const handleRemoveParty = (partyIndex: number) => {
    const target = manifestos[partyIndex];
    if (!target) return;
    if (!confirm(`Weet u zeker dat u fractie "${target.partyName}" wilt verwijderen?`)) return;
    setManifestos((prev) => prev.filter((_, idx) => idx !== partyIndex));
    setDirty(true);
  };

  const handleAddPassage = (partyIndex: number) => {
    const target = manifestos[partyIndex];
    if (!target) return;
    const newPassage = createEmptyPassage(target.partyId);
    setManifestos((prev) =>
      prev.map((item, idx) =>
        idx === partyIndex
          ? { ...item, passages: [...(item.passages || []), newPassage] }
          : item
      )
    );
    setRawKeywordsMap((prev) => ({ ...prev, [newPassage.id]: "" }));
    setDirty(true);
  };

  const handleUpdatePassage = <K extends keyof PartyManifestoPassage>(
    partyIndex: number,
    passageIndex: number,
    field: K,
    value: PartyManifestoPassage[K]
  ) => {
    setManifestos((prev) =>
      prev.map((party, pIdx) => {
        if (pIdx !== partyIndex) return party;
        const nextPassages = (party.passages || []).map((ps, sIdx) =>
          sIdx === passageIndex ? { ...ps, [field]: value } : ps
        );
        return { ...party, passages: nextPassages };
      })
    );
    setDirty(true);
  };

  const handleKeywordsChange = (
    partyIndex: number,
    passageIndex: number,
    passageId: string,
    rawValue: string
  ) => {
    setRawKeywordsMap((prev) => ({ ...prev, [passageId]: rawValue }));
    const parsed = rawValue
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);
    handleUpdatePassage(partyIndex, passageIndex, "keywords", parsed);
  };

  const handleRemovePassage = (partyIndex: number, passageIndex: number) => {
    setManifestos((prev) =>
      prev.map((party, pIdx) => {
        if (pIdx !== partyIndex) return party;
        return {
          ...party,
          passages: (party.passages || []).filter((_, sIdx) => sIdx !== passageIndex),
        };
      })
    );
    setDirty(true);
  };

  const handleUploadPdf = async (partyIndex: number, file: File) => {
    setUploadingPdfIdx(partyIndex);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/admin/party-settings/other-parties/upload-pdf", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.error || "Uploaden van verkiezingsprogramma PDF mislukt.");
      }
      updatePartyField(partyIndex, "programPdfUrl", data.url || "");
      toast.success(data.message || "PDF geüpload. Vergeet niet onderaan op te slaan.");
    } catch (err: any) {
      toast.error(err?.message || "PDF-upload mislukt.");
    } finally {
      setUploadingPdfIdx(null);
    }
  };

  const handleSaveAll = async () => {
    // Validate unique non-empty partyId and partyName
    const seenIds = new Set<string>();
    for (const party of manifestos) {
      const cleanId = String(party.partyId || "").trim().toUpperCase();
      if (!cleanId) {
        toast.error("Elke fractie moet een korte afkorting (ID) hebben.");
        return;
      }
      if (seenIds.has(cleanId)) {
        toast.error(`Dubbele fractie-afkorting gevonden: "${cleanId}". Maak elke afkorting uniek.`);
        return;
      }
      seenIds.add(cleanId);
      if (!String(party.partyName || "").trim()) {
        toast.error(`Fractie "${cleanId}" mist een weergavenaam.`);
        return;
      }
    }

    setSaving(true);
    try {
      const res = await fetch("/api/admin/party-settings/other-parties", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ manifestos }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.error || "Opslaan van raadsfracties mislukt.");
      }
      const savedList: OtherPartyManifesto[] = Array.isArray(data.manifestos) ? data.manifestos : manifestos;
      setManifestos(savedList);
      setMeta(data.meta || null);
      syncRawKeywords(savedList);
      setDirty(false);
      toast.success(
        data.message ||
          `Opgeslagen (${savedList.length} fracties) en ${data.topicsUpdated || 0} raadsonderwerpen bijgewerkt.`
      );
      onUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || "Opslaan mislukt.");
    } finally {
      setSaving(false);
    }
  };

  const handleApplyPreset = async (preset: "hoogeveen" | "steenwijkerland" | "empty") => {
    const labelMap: Record<typeof preset, string> = {
      hoogeveen: "de Hoogeveen basislijst (9 fracties)",
      steenwijkerland: "de Steenwijkerland standaardlijst (8 fracties)",
      empty: "een lege lijst (alle overige fracties verwijderen)",
    };
    if (
      !confirm(
        `Weet u zeker dat u wilt overschakelen naar ${labelMap[preset]}? Alle raadsonderwerpen in het Raadspaneel worden direct opnieuw berekend.`
      )
    ) {
      return;
    }

    setApplyingPreset(preset);
    try {
      const res = await fetch("/api/admin/party-settings/other-parties/preset", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ preset }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.error || "Preset laden mislukt.");
      }
      const nextList: OtherPartyManifesto[] = Array.isArray(data.manifestos) ? data.manifestos : [];
      setManifestos(nextList);
      setMeta(data.meta || null);
      syncRawKeywords(nextList);
      setExpandedPartyIds({});
      setDirty(false);
      toast.success(data.message || "Preset toegepast en raadsonderwerpen bijgewerkt.");
      onUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || "Preset toepassen mislukt.");
    } finally {
      setApplyingPreset(null);
    }
  };

  if (loading) {
    return (
      <div className="p-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>Raadsfracties &amp; verkiezingsprogramma&apos;s laden...</span>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="p-6 rounded-xl border border-destructive/30 bg-destructive/5 text-center space-y-3">
        <AlertCircle className="w-6 h-6 text-destructive mx-auto" />
        <p className="text-sm text-foreground">{loadError}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void loadManifestos()}>
          Opnieuw proberen
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Intro & Status bar */}
      <div className="p-4 rounded-xl border border-border bg-muted/20 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Users className="w-4 h-4 text-accent" />
            <h3 className="font-semibold text-sm text-foreground">
              Overige raadsfracties &amp; verkiezingsprogramma&apos;s ({municipalityName || "Gemeenteraad"})
            </h3>
            <span className="text-[11px] px-2 py-0.5 rounded bg-background border border-border font-mono text-foreground">
              {manifestos.length} fracties • {totalPassages} passages
            </span>
            {dirty && (
              <span className="text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-semibold">
                Niet-opgeslagen wijzigingen
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Configureer welke andere partijen in uw gemeenteraad zitten, upload hun lokale verkiezingsprogramma-PDF en leg programmapassages met trefwoorden vast. Na opslaan worden de posities en debatvragen bij alle raadsstukken op{" "}
            <strong className="text-foreground">/raadspaneel?tab=agenda</strong> direct opnieuw berekend.
          </p>
          {meta?.updatedAt && (
            <p className="text-[11px] text-muted-foreground">
              Laatst bijgewerkt: {new Date(meta.updatedAt).toLocaleString("nl-NL")}
              {meta.updatedBy ? ` door ${meta.updatedBy}` : ""}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleAddParty}
            className="h-9 text-xs gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Nieuwe fractie
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving}
            onClick={() => void handleSaveAll()}
            className="h-9 text-xs gap-1.5"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Opslaan &amp; Raadsstukken Bijwerken
          </Button>
        </div>
      </div>

      {/* Quick Presets Bar */}
      <div className="p-4 rounded-xl border border-border bg-background space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <Sparkles className="w-3.5 h-3.5 text-accent" />
            <span>Snelle startsets (presets)</span>
          </div>
          <span className="text-[11px] text-muted-foreground">
            Handig om direct met de juiste lokale raadsfracties te starten en daarna passages aan te vullen.
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={applyingPreset !== null}
            onClick={() => void handleApplyPreset("hoogeveen")}
            className="h-8 text-xs gap-1.5"
          >
            {applyingPreset === "hoogeveen" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <BookOpen className="w-3.5 h-3.5 text-accent" />
            )}
            Laad Hoogeveen basislijst (9 fracties)
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={applyingPreset !== null}
            onClick={() => void handleApplyPreset("steenwijkerland")}
            className="h-8 text-xs gap-1.5"
          >
            {applyingPreset === "steenwijkerland" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RotateCcw className="w-3.5 h-3.5 text-muted-foreground" />
            )}
            Laad Steenwijkerland (8 fracties)
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={applyingPreset !== null}
            onClick={() => void handleApplyPreset("empty")}
            className="h-8 text-xs gap-1.5 text-muted-foreground hover:text-destructive"
          >
            {applyingPreset === "empty" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trash2 className="w-3.5 h-3.5" />
            )}
            Leeg maken
          </Button>
        </div>
      </div>

      {/* Filter bar */}
      {manifestos.length > 0 && (
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter op fractienaam, domein of trefwoord..."
            className="max-w-sm h-9 text-xs"
          />
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => {
                const allOpen: Record<string, boolean> = {};
                manifestos.forEach((m, i) => {
                  allOpen[`${m.partyId}_${i}`] = true;
                });
                setExpandedPartyIds(allOpen);
              }}
              className="text-muted-foreground hover:text-foreground underline"
            >
              Alles uitklappen
            </button>
            <span className="text-muted-foreground">•</span>
            <button
              type="button"
              onClick={() => setExpandedPartyIds({})}
              className="text-muted-foreground hover:text-foreground underline"
            >
              Alles inklappen
            </button>
          </div>
        </div>
      )}

      {/* Empty state */}
      {manifestos.length === 0 ? (
        <div className="p-8 rounded-xl border border-dashed border-border bg-muted/15 text-center space-y-3">
          <Users className="w-8 h-8 text-muted-foreground mx-auto" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-foreground">
              Nog geen overige raadsfracties geconfigureerd
            </p>
            <p className="text-xs text-muted-foreground max-w-lg mx-auto">
              Voor deze partij-omgeving zijn nog geen verkiezingsprogramma&apos;s van andere lokale partijen ingesteld. Laad een startset (bijv. Hoogeveen) of voeg handmatig een fractie toe.
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 flex-wrap">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleApplyPreset("hoogeveen")}
              disabled={applyingPreset !== null}
              className="text-xs gap-1.5"
            >
              <BookOpen className="w-3.5 h-3.5 text-accent" />
              Start met Hoogeveen (9 fracties)
            </Button>
            <Button type="button" size="sm" onClick={handleAddParty} className="text-xs gap-1.5">
              <Plus className="w-3.5 h-3.5" />
              Handmatig fractie toevoegen
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredIndexedManifestos.map(({ party, index: partyIndex }) => {
            const expandKey = `${party.partyId}_${partyIndex}`;
            const isExpanded = Boolean(expandedPartyIds[expandKey] || expandedPartyIds[party.partyId]);

            return (
              <div
                key={expandKey}
                className="rounded-xl border border-border bg-background overflow-hidden"
              >
                {/* Accordion Header */}
                <div
                  onClick={() => toggleExpand(expandKey)}
                  className="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-muted/30 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                    <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-accent/15 text-accent border border-accent/30">
                      {party.partyId || "?"}
                    </span>
                    <span className="font-semibold text-sm text-foreground truncate">
                      {party.partyName || "Naamloze fractie"}
                    </span>
                    {party.partyFullName && party.partyFullName !== party.partyName && (
                      <span className="text-xs text-muted-foreground truncate hidden sm:inline">
                        — {party.partyFullName}
                      </span>
                    )}
                    <span className="text-[11px] px-2 py-0.5 rounded bg-muted text-muted-foreground font-mono">
                      {(party.passages || []).length} passage{(party.passages || []).length === 1 ? "" : "s"}
                    </span>
                    {party.programPdfUrl && (
                      <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />
                        PDF
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveParty(partyIndex);
                      }}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                      title="Fractie verwijderen"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                    {isExpanded ? (
                      <ChevronUp className="w-4 h-4 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-muted-foreground" />
                    )}
                  </div>
                </div>

                {/* Expanded Body */}
                {isExpanded && (
                  <div className="p-4 border-t border-border space-y-5 bg-card/40">
                    {/* Party metadata fields */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-foreground">
                          Afkorting / ID (uniek)
                        </label>
                        <Input
                          value={party.partyId}
                          onChange={(e) =>
                            updatePartyField(
                              partyIndex,
                              "partyId",
                              e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24)
                            )
                          }
                          placeholder="Bijv. GBH, CDA, VVD"
                          className="h-8 text-xs font-mono"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-foreground">
                          Weergavenaam
                        </label>
                        <Input
                          value={party.partyName}
                          onChange={(e) => updatePartyField(partyIndex, "partyName", e.target.value)}
                          placeholder="Bijv. Gemeentebelangen Hoogeveen"
                          className="h-8 text-xs"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-foreground">
                          Volledige fractienaam
                        </label>
                        <Input
                          value={party.partyFullName}
                          onChange={(e) => updatePartyField(partyIndex, "partyFullName", e.target.value)}
                          placeholder="Bijv. Gemeentebelangen Hoogeveen (GBH)"
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-foreground">
                          Titel verkiezingsprogramma
                        </label>
                        <Input
                          value={party.programTitle}
                          onChange={(e) => updatePartyField(partyIndex, "programTitle", e.target.value)}
                          placeholder="Bijv. Verkiezingsprogramma Hoogeveen 2026–2030"
                          className="h-8 text-xs"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-foreground">
                          Verkiezingsprogramma PDF (URL of upload)
                        </label>
                        <div className="flex items-center gap-2">
                          <Input
                            value={party.programPdfUrl}
                            onChange={(e) => updatePartyField(partyIndex, "programPdfUrl", e.target.value)}
                            placeholder="/uploads/party-programs/... of https://..."
                            className="h-8 text-xs flex-1"
                          />
                          <input
                            ref={(el) => {
                              pdfInputRefs.current[partyIndex] = el;
                            }}
                            type="file"
                            accept="application/pdf,.pdf"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              e.target.value = "";
                              if (file) void handleUploadPdf(partyIndex, file);
                            }}
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={uploadingPdfIdx === partyIndex}
                            onClick={() => pdfInputRefs.current[partyIndex]?.click()}
                            className="h-8 text-xs gap-1 shrink-0"
                          >
                            {uploadingPdfIdx === partyIndex ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Upload className="w-3.5 h-3.5" />
                            )}
                            Upload PDF
                          </Button>
                          {party.programPdfUrl && (
                            <a
                              href={party.programPdfUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="p-1.5 rounded border border-border hover:bg-muted text-accent"
                              title="Open verkiezingsprogramma PDF"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-foreground">
                        Algemeen profiel van deze fractie
                      </label>
                      <Textarea
                        value={party.generalProfile}
                        onChange={(e) => updatePartyField(partyIndex, "generalProfile", e.target.value)}
                        rows={2}
                        placeholder="Korte typering van de fractie in de lokale gemeenteraad (coalitie/oppositie, speerpunten)..."
                        className="text-xs"
                      />
                    </div>

                    {/* Programmapassages */}
                    <div className="space-y-3 pt-2 border-t border-border/70">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-2">
                          <FileText className="w-3.5 h-3.5 text-accent" />
                          <h4 className="text-xs font-semibold text-foreground">
                            Programmapassages ({(party.passages || []).length})
                          </h4>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => handleAddPassage(partyIndex)}
                          className="h-7 text-[11px] gap-1"
                        >
                          <Plus className="w-3 h-3" />
                          Passage toevoegen
                        </Button>
                      </div>

                      {(party.passages || []).length === 0 ? (
                        <div className="p-4 rounded-lg border border-dashed border-border text-center text-xs text-muted-foreground">
                          Nog geen programmapassages voor {party.partyName}. Voeg een passage met trefwoorden toe zodat het Raadspaneel raadsstukken automatisch kan matchen.
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {(party.passages || []).map((passage, passageIndex) => (
                            <div
                              key={passage.id}
                              className="p-3.5 rounded-lg border border-border bg-background space-y-3"
                            >
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className="text-[11px] font-semibold text-muted-foreground">
                                  Passage #{passageIndex + 1}
                                </span>
                                <div className="flex items-center gap-1.5">
                                  {(["positief", "genuanceerd", "negatief"] as const).map((st) => {
                                    const active = passage.defaultStance === st;
                                    return (
                                      <button
                                        key={st}
                                        type="button"
                                        onClick={() =>
                                          handleUpdatePassage(
                                            partyIndex,
                                            passageIndex,
                                            "defaultStance",
                                            st
                                          )
                                        }
                                        className={`px-2 py-0.5 rounded text-[10.5px] font-semibold border inline-flex items-center gap-1 transition-colors ${
                                          active
                                            ? st === "positief"
                                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40"
                                              : st === "negatief"
                                              ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40"
                                              : "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40"
                                            : "bg-muted/30 text-muted-foreground border-border hover:bg-muted"
                                        }`}
                                      >
                                        {st === "positief" && <ThumbsUp className="w-2.5 h-2.5" />}
                                        {st === "negatief" && <ThumbsDown className="w-2.5 h-2.5" />}
                                        {st === "genuanceerd" && <Scale className="w-2.5 h-2.5" />}
                                        <span>
                                          {st === "positief"
                                            ? "Voor"
                                            : st === "negatief"
                                            ? "Kritisch"
                                            : "Genuanceerd"}
                                        </span>
                                      </button>
                                    );
                                  })}
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleRemovePassage(partyIndex, passageIndex)}
                                    className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive ml-1"
                                    title="Passage verwijderen"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </Button>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                                <div className="space-y-1">
                                  <label className="text-[10.5px] font-medium text-muted-foreground">
                                    Domein / thema
                                  </label>
                                  <Input
                                    list="other-party-domain-suggestions"
                                    value={passage.domain}
                                    onChange={(e) =>
                                      handleUpdatePassage(
                                        partyIndex,
                                        passageIndex,
                                        "domain",
                                        e.target.value
                                      )
                                    }
                                    placeholder="Bijv. wonen, financien"
                                    className="h-8 text-xs"
                                  />
                                </div>

                                <div className="space-y-1 md:col-span-2">
                                  <label className="text-[10.5px] font-medium text-muted-foreground">
                                    Hoofdstuk / paginareferentie
                                  </label>
                                  <Input
                                    value={passage.chapterOrSection}
                                    onChange={(e) =>
                                      handleUpdatePassage(
                                        partyIndex,
                                        passageIndex,
                                        "chapterOrSection",
                                        e.target.value
                                      )
                                    }
                                    placeholder="Bijv. Hoofdstuk Wonen (p. 12)"
                                    className="h-8 text-xs"
                                  />
                                </div>
                              </div>

                              <div className="space-y-1">
                                <label className="text-[10.5px] font-medium text-muted-foreground">
                                  Trefwoorden voor automatische matching (komma-gescheiden)
                                </label>
                                <Input
                                  value={
                                    rawKeywordsMap[passage.id] !== undefined
                                      ? rawKeywordsMap[passage.id]
                                      : (passage.keywords || []).join(", ")
                                  }
                                  onChange={(e) =>
                                    handleKeywordsChange(
                                      partyIndex,
                                      passageIndex,
                                      passage.id,
                                      e.target.value
                                    )
                                  }
                                  placeholder="wonen, woningbouw, starters, omgevingsplan, kernen"
                                  className="h-8 text-xs"
                                />
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                <div className="space-y-1">
                                  <label className="text-[10.5px] font-medium text-muted-foreground">
                                    Samenvatting standpunt
                                  </label>
                                  <Textarea
                                    value={passage.stanceSummary}
                                    onChange={(e) =>
                                      handleUpdatePassage(
                                        partyIndex,
                                        passageIndex,
                                        "stanceSummary",
                                        e.target.value
                                      )
                                    }
                                    rows={2}
                                    placeholder="Korte samenvatting van het standpunt van deze fractie..."
                                    className="text-xs"
                                  />
                                </div>

                                <div className="space-y-1">
                                  <label className="text-[10.5px] font-medium text-muted-foreground">
                                    Letterlijk citaat uit verkiezingsprogramma
                                  </label>
                                  <Textarea
                                    value={passage.verbatimQuote}
                                    onChange={(e) =>
                                      handleUpdatePassage(
                                        partyIndex,
                                        passageIndex,
                                        "verbatimQuote",
                                        e.target.value
                                      )
                                    }
                                    rows={2}
                                    placeholder="Plak hier de letterlijke tekst uit het verkiezingsprogramma..."
                                    className="text-xs"
                                  />
                                </div>
                              </div>

                              <div className="space-y-1">
                                <label className="text-[10.5px] font-medium text-muted-foreground">
                                  Optionele controlevraag voor in het debat
                                </label>
                                <Input
                                  value={passage.controlQuestionTemplate || ""}
                                  onChange={(e) =>
                                    handleUpdatePassage(
                                      partyIndex,
                                      passageIndex,
                                      "controlQuestionTemplate",
                                      e.target.value
                                    )
                                  }
                                  placeholder="Bijv. Hoe verhoudt dit voorstel zich tot uw programmapunt over...?"
                                  className="h-8 text-xs"
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <datalist id="other-party-domain-suggestions">
        {DOMAIN_SUGGESTIONS.map((d) => (
          <option key={d} value={d} />
        ))}
      </datalist>

      {/* Bottom Save Action */}
      {manifestos.length > 0 && (
        <div className="flex items-center justify-between pt-4 border-t border-border flex-wrap gap-3">
          <p className="text-xs text-muted-foreground">
            Wijzigingen worden veilig opgeslagen in de lokale database en direct doorgevoerd op alle raadsonderwerpen.
          </p>
          <Button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveAll()}
            className="gap-2"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Opslaan &amp; Raadsstukken Bijwerken
          </Button>
        </div>
      )}
    </div>
  );
};

export default OtherPartiesProgramsManager;
