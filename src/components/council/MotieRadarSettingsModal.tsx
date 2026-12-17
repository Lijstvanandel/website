import React, { useEffect, useState } from "react";
import { X, Loader2, Plus, SlidersHorizontal, Save, ShieldAlert, Tag } from "lucide-react";
import { toast } from "sonner";
import { fetchWithAuth, safeJson } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MotieRadarConfigDto, formatNlDateTime } from "./motieRadarTypes";

interface MotieRadarSettingsModalProps {
  open: boolean;
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => void;
}

const DEFAULT_CONFIG: MotieRadarConfigDto = {
  periodMonths: 12,
  minSupportPct: 80,
  broadMultiFactionMinSupportPct: 85,
  minMunicipalities: 3,
  similarityThreshold: 0.52,
  maxDocFreqRatio: 0.25,
  customKeywords: [],
  customVetoTerms: [],
  weights: {
    programMatch: 1.0,
    crossPartyBreadth: 1.0,
    nationalTrend: 1.0,
    ruralRelevance: 1.0,
    localNovelty: 1.0,
  },
};

export const MotieRadarSettingsModal: React.FC<MotieRadarSettingsModalProps> = ({
  open,
  canEdit,
  onClose,
  onSaved,
}) => {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<MotieRadarConfigDto>(DEFAULT_CONFIG);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [newKeyword, setNewKeyword] = useState("");
  const [newVetoTerm, setNewVetoTerm] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetchWithAuth("/api/council/motie-radar/config")
      .then(async (res) => {
        const data = await safeJson(res, {});
        if (!res.ok) {
          throw new Error(data?.error || "Instellingen ophalen mislukt.");
        }
        if (!cancelled && data?.config) {
          setConfig({
            ...DEFAULT_CONFIG,
            ...data.config,
            customKeywords: Array.isArray(data.config.customKeywords) ? data.config.customKeywords : [],
            customVetoTerms: Array.isArray(data.config.customVetoTerms) ? data.config.customVetoTerms : [],
          });
          setUpdatedAt(data.updatedAt || null);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError(err?.message || "Instellingen konden niet worden geladen.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const handleAddKeyword = () => {
    const clean = newKeyword.trim().toLowerCase();
    if (!clean) return;
    if (config.customKeywords.some((k) => k.toLowerCase() === clean)) {
      setNewKeyword("");
      return;
    }
    setConfig((prev) => ({
      ...prev,
      customKeywords: [...prev.customKeywords, clean],
    }));
    setNewKeyword("");
  };

  const handleRemoveKeyword = (term: string) => {
    setConfig((prev) => ({
      ...prev,
      customKeywords: prev.customKeywords.filter((k) => k !== term),
    }));
  };

  const handleAddVetoTerm = () => {
    const clean = newVetoTerm.trim().toLowerCase();
    if (!clean) return;
    if (config.customVetoTerms.some((k) => k.toLowerCase() === clean)) {
      setNewVetoTerm("");
      return;
    }
    setConfig((prev) => ({
      ...prev,
      customVetoTerms: [...prev.customVetoTerms, clean],
    }));
    setNewVetoTerm("");
  };

  const handleRemoveVetoTerm = (term: string) => {
    setConfig((prev) => ({
      ...prev,
      customVetoTerms: prev.customVetoTerms.filter((k) => k !== term),
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || saving) return;

    setSaving(true);
    setError(null);
    try {
      const res = await fetchWithAuth("/api/council/motie-radar/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          periodMonths: Number(config.periodMonths),
          minMunicipalities: Number(config.minMunicipalities),
          minSupportPct: Number(config.minSupportPct),
          similarityThreshold: Number(config.similarityThreshold),
          customKeywords: config.customKeywords,
          customVetoTerms: config.customVetoTerms,
          recompute: true,
        }),
      });
      const data = await safeJson(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Opslaan van instellingen mislukt.");
      }

      const recomputedCount =
        typeof data?.recompute?.clustersSaved === "number"
          ? ` (${data.recompute.clustersSaved} clusters herberekend)`
          : "";
      toast.success(`Beslisboom-instellingen opgeslagen${recomputedCount}.`);
      onSaved();
      onClose();
    } catch (err: any) {
      const msg = err?.message || "Opslaan mislukt.";
      setError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="motie-radar-settings-title"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-lg border border-border bg-card text-foreground shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <SlidersHorizontal className="h-5 w-5 text-primary shrink-0" />
            <div className="min-w-0">
              <h3 id="motie-radar-settings-title" className="text-base font-semibold truncate">
                Beslisboom-instellingen
              </h3>
              <p className="text-xs text-muted-foreground">
                Pas drempelwaarden, extra trefwoorden en veto-termen van de 5-poorts analyse aan.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            aria-label="Sluiten"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-5">
          {!canEdit && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
              Alleen een fractievoorzitter of beheerder kan deze drempelwaarden aanpassen en de beslisboom herberekenen. U bekijkt de huidige instellingen in alleen-lezen modus.
            </div>
          )}

          {error && (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
              {error}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-12 text-sm text-muted-foreground gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Instellingen laden...
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="mr-period" className="text-xs font-medium text-foreground">
                    Standaard periode (maanden)
                  </label>
                  <Input
                    id="mr-period"
                    type="number"
                    min={1}
                    max={36}
                    disabled={!canEdit || saving}
                    value={config.periodMonths}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        periodMonths: Math.max(1, Math.min(36, Number(e.target.value) || 12)),
                      }))
                    }
                    className="tabular-nums"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Poort 1: hoeveel maanden terug aangenomen moties meetellen (1–36).
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="mr-min-munis" className="text-xs font-medium text-foreground">
                    Minimaal aantal gemeenten
                  </label>
                  <Input
                    id="mr-min-munis"
                    type="number"
                    min={2}
                    max={25}
                    disabled={!canEdit || saving}
                    value={config.minMunicipalities}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        minMunicipalities: Math.max(2, Math.min(25, Number(e.target.value) || 3)),
                      }))
                    }
                    className="tabular-nums"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Poort 3: minimaal aantal verschillende gemeenten per landelijk cluster (2–25).
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="mr-support" className="text-xs font-medium text-foreground">
                    Minimale steun bij stemming (%)
                  </label>
                  <Input
                    id="mr-support"
                    type="number"
                    min={50}
                    max={100}
                    disabled={!canEdit || saving}
                    value={config.minSupportPct}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        minSupportPct: Math.max(50, Math.min(100, Number(e.target.value) || 80)),
                      }))
                    }
                    className="tabular-nums"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Poort 2: steunpercentage voor raadsbrede moties (standaard 80%).
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="mr-similarity" className="text-xs font-medium text-foreground">
                    Clustering-gelijkenisdrempel ({Math.round(config.similarityThreshold * 100)}%)
                  </label>
                  <Input
                    id="mr-similarity"
                    type="number"
                    step={0.02}
                    min={0.25}
                    max={0.92}
                    disabled={!canEdit || saving}
                    value={config.similarityThreshold}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        similarityThreshold: Math.max(
                          0.25,
                          Math.min(0.92, Number(e.target.value) || 0.52)
                        ),
                      }))
                    }
                    className="tabular-nums"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Poort 3: hogere waarde = strengere groepering (0.25–0.92, standaard 0.52).
                  </p>
                </div>
              </div>

              <div className="border-t border-border pt-4 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Tag className="h-4 w-4 text-primary" />
                  <h4 className="text-sm font-medium">Extra gewenste trefwoorden (Brug- & Kernthema&apos;s)</h4>
                </div>
                <p className="text-xs text-muted-foreground">
                  Moties met deze termen krijgen extra relevantie in Poort 4 (bovenop de standaard programmathema&apos;s).
                </p>
                {canEdit && (
                  <div className="flex items-center gap-2">
                    <Input
                      value={newKeyword}
                      onChange={(e) => setNewKeyword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddKeyword();
                        }
                      }}
                      placeholder="Bijv. zwembad, mantelzorgwoning, brugbediening..."
                      disabled={saving}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleAddKeyword}
                      disabled={saving || !newKeyword.trim()}
                      className="whitespace-nowrap shrink-0"
                    >
                      <Plus className="h-4 w-4 mr-1" />
                      Toevoegen
                    </Button>
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5 min-h-[28px]">
                  {config.customKeywords.length === 0 ? (
                    <span className="text-xs text-muted-foreground italic">
                      Geen extra trefwoorden ingesteld.
                    </span>
                  ) : (
                    config.customKeywords.map((term) => (
                      <span
                        key={term}
                        className="inline-flex items-center gap-1 rounded border border-border bg-muted/60 px-2 py-0.5 text-xs text-foreground"
                      >
                        {term}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => handleRemoveKeyword(term)}
                            className="text-muted-foreground hover:text-foreground"
                            aria-label={`Verwijder ${term}`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    ))
                  )}
                </div>
              </div>

              <div className="border-t border-border pt-4 space-y-2.5">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-destructive" />
                  <h4 className="text-sm font-medium">Extra veto-termen (uitsluiten)</h4>
                </div>
                <p className="text-xs text-muted-foreground">
                  Motieclusters die deze termen bevatten worden in Poort 4 direct uitgesloten. Veto-termen blijven altijd privé voor uw eigen fractie.
                </p>
                {canEdit && (
                  <div className="flex items-center gap-2">
                    <Input
                      value={newVetoTerm}
                      onChange={(e) => setNewVetoTerm(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddVetoTerm();
                        }
                      }}
                      placeholder="Bijv. tolheffing, parkeernorm verlagen..."
                      disabled={saving}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleAddVetoTerm}
                      disabled={saving || !newVetoTerm.trim()}
                      className="whitespace-nowrap shrink-0"
                    >
                      <Plus className="h-4 w-4 mr-1" />
                      Toevoegen
                    </Button>
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5 min-h-[28px]">
                  {config.customVetoTerms.length === 0 ? (
                    <span className="text-xs text-muted-foreground italic">
                      Geen extra veto-termen ingesteld.
                    </span>
                  ) : (
                    config.customVetoTerms.map((term) => (
                      <span
                        key={term}
                        className="inline-flex items-center gap-1 rounded border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-xs text-destructive"
                      >
                        {term}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => handleRemoveVetoTerm(term)}
                            className="hover:opacity-75"
                            aria-label={`Verwijder veto-term ${term}`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    ))
                  )}
                </div>
              </div>

              {updatedAt && (
                <p className="text-[11px] text-muted-foreground pt-1">
                  Laatst gewijzigd: {formatNlDateTime(updatedAt)}
                </p>
              )}
            </>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={saving}
              className="whitespace-nowrap shrink-0"
            >
              Sluiten
            </Button>
            {canEdit && (
              <Button
                type="submit"
                disabled={saving || loading}
                className="whitespace-nowrap shrink-0"
              >
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    Opslaan & herberekenen...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4 mr-1.5" />
                    Opslaan & beslisboom herberekenen
                  </>
                )}
              </Button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

export default MotieRadarSettingsModal;
