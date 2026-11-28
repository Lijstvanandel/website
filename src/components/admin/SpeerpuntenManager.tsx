import React, { useState, useEffect, useCallback, useMemo } from "react";
import { SpeerpuntItem } from "@/types/speerpunt";
import { SPEERPUNT_PRESET_IMAGES } from "@/data/defaultSpeerpunten";
import { hoofdstukken } from "@/data/partijprogramma";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Compass,
  Plus,
  Pencil,
  Trash2,
  ChevronUp,
  ChevronDown,
  Eye,
  EyeOff,
  RefreshCw,
  ExternalLink,
  Upload,
  Check,
  BookOpen,
} from "lucide-react";
import { toast } from "sonner";
import { fetchWithAuth } from "@/lib/api";

interface SpeerpuntenManagerProps {
  token: string | null;
}

export function SpeerpuntenManager({ token }: SpeerpuntenManagerProps) {
  const [speerpunten, setSpeerpunten] = useState<SpeerpuntItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Modal state
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<SpeerpuntItem | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formImageUrl, setFormImageUrl] = useState("/assets/speerpunt-voorrang.webp");
  const [formHoofdstukNr, setFormHoofdstukNr] = useState<number>(5);
  const [formStandpuntNrs, setFormStandpuntNrs] = useState<number[]>([]);
  const [formOrder, setFormOrder] = useState<number>(1);
  const [formPublished, setFormPublished] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Delete dialog state
  const [itemToDelete, setItemToDelete] = useState<SpeerpuntItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const fetchSpeerpunten = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchWithAuth("/api/admin/speerpunten");
      if (res.ok) {
        const data = await res.json().catch(() => []);
        setSpeerpunten(Array.isArray(data) ? data : []);
      } else {
        toast.error("Kon speerpunten niet ophalen");
      }
    } catch {
      toast.error("Verbindingsfout bij ophalen speerpunten");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSpeerpunten();
  }, [fetchSpeerpunten]);

  const activeChapter = useMemo(() => {
    return hoofdstukken.find((h) => h.nr === formHoofdstukNr) || hoofdstukken[0];
  }, [formHoofdstukNr]);

  const handleOpenCreate = () => {
    setEditingItem(null);
    setFormTitle("");
    setFormDescription("");
    setFormImageUrl("/assets/speerpunt-voorrang.webp");
    setFormHoofdstukNr(5);
    setFormStandpuntNrs([]);
    const nextOrder =
      speerpunten.length > 0 ? Math.max(...speerpunten.map((s) => Number(s.order) || 0)) + 1 : 1;
    setFormOrder(nextOrder);
    setFormPublished(true);
    setIsDialogOpen(true);
  };

  const handleOpenEdit = (item: SpeerpuntItem) => {
    setEditingItem(item);
    setFormTitle(item.title || "");
    setFormDescription(item.description || "");
    setFormImageUrl(item.imageUrl || "/assets/speerpunt-voorrang.webp");
    setFormHoofdstukNr(Number(item.hoofdstukNr) || 5);
    setFormStandpuntNrs(Array.isArray(item.standpuntNrs) ? item.standpuntNrs.map(Number) : []);
    setFormOrder(Number(item.order) || 1);
    setFormPublished(item.published !== false);
    setIsDialogOpen(true);
  };

  const handleChapterChange = (nextChapterNr: number) => {
    if (nextChapterNr !== formHoofdstukNr) {
      setFormHoofdstukNr(nextChapterNr);
      // Reset selections when switching chapter so standpunt numbers never collide with old chapter
      if (editingItem && Number(editingItem.hoofdstukNr) === nextChapterNr) {
        setFormStandpuntNrs(Array.isArray(editingItem.standpuntNrs) ? editingItem.standpuntNrs.map(Number) : []);
      } else {
        setFormStandpuntNrs([]);
      }
    }
  };

  const toggleStandpuntNr = (nr: number) => {
    setFormStandpuntNrs((prev) =>
      prev.includes(nr) ? prev.filter((n) => n !== nr) : [...prev, nr].sort((a, b) => a - b)
    );
  };

  const handleSelectAllStandpunten = () => {
    if (!activeChapter) return;
    setFormStandpuntNrs(activeChapter.standpunten.map((s) => s.nr));
  };

  const handleClearStandpunten = () => {
    setFormStandpuntNrs([]);
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !token) return;

    setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetchWithAuth("/api/admin/speerpunten/upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.url) {
        setFormImageUrl(data.url);
        toast.success("Afbeelding geüpload");
      } else {
        toast.error(data.error || "Upload mislukt");
      }
    } catch {
      toast.error("Verbindingsfout bij uploaden van afbeelding");
    } finally {
      setIsUploading(false);
      e.target.value = "";
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;

    const cleanTitle = formTitle.trim();
    const cleanDesc = formDescription.trim();
    const cleanImg = formImageUrl.trim() || "/assets/speerpunt-voorrang.webp";

    if (!cleanTitle || !cleanDesc) {
      toast.error("Vul zowel een titel als een korte omschrijving in.");
      return;
    }
    if (formStandpuntNrs.length === 0) {
      toast.error("Selecteer minimaal één standpunt in het gekozen hoofdstuk.");
      return;
    }

    setIsSaving(true);
    try {
      const payload = {
        title: cleanTitle,
        description: cleanDesc,
        imageUrl: cleanImg,
        hoofdstukNr: formHoofdstukNr,
        standpuntNrs: formStandpuntNrs,
        order: Number(formOrder) || 1,
        published: formPublished,
      };

      const url = editingItem
        ? `/api/admin/speerpunten/${editingItem.id}`
        : "/api/admin/speerpunten";
      const method = editingItem ? "PUT" : "POST";

      const res = await fetchWithAuth(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        toast.success(editingItem ? "Speerpunt bijgewerkt" : "Speerpunt toegevoegd");
        setIsDialogOpen(false);
        fetchSpeerpunten();
      } else {
        toast.error(data.error || "Opslaan mislukt");
      }
    } catch {
      toast.error("Verbindingsfout tijdens opslaan");
    } finally {
      setIsSaving(false);
    }
  };

  const handleMove = async (index: number, direction: "up" | "down") => {
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= speerpunten.length) return;

    const updated = [...speerpunten];
    const [moved] = updated.splice(index, 1);
    updated.splice(swapIndex, 0, moved);
    const reordered = updated.map((item, idx) => ({ ...item, order: idx + 1 }));
    setSpeerpunten(reordered);

    try {
      const res = await fetchWithAuth("/api/admin/speerpunten-reorder", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: reordered.map((item) => item.id) }),
      });
      if (!res.ok) {
        toast.error("Volgorde opslaan mislukt");
        fetchSpeerpunten();
      }
    } catch {
      toast.error("Verbindingsfout bij herordenen");
      fetchSpeerpunten();
    }
  };

  const handleTogglePublished = async (item: SpeerpuntItem) => {
    try {
      const res = await fetchWithAuth(`/api/admin/speerpunten/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ published: !(item.published !== false) }),
      });
      if (res.ok) {
        toast.success(
          item.published !== false
            ? `"${item.title}" verborgen op de voorpagina`
            : `"${item.title}" gepubliceerd op de voorpagina`
        );
        fetchSpeerpunten();
      } else {
        toast.error("Status bijwerken mislukt");
      }
    } catch {
      toast.error("Verbindingsfout");
    }
  };

  const handleDeleteConfirm = async () => {
    if (!itemToDelete || !token) return;
    setIsDeleting(true);
    try {
      const res = await fetchWithAuth(`/api/admin/speerpunten/${itemToDelete.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        toast.success("Speerpunt verwijderd");
        setItemToDelete(null);
        fetchSpeerpunten();
      } else {
        toast.error("Verwijderen mislukt");
      }
    } catch {
      toast.error("Verbindingsfout bij verwijderen");
    } finally {
      setIsDeleting(false);
    }
  };

  const previewUrl = useMemo(() => {
    if (formStandpuntNrs.length > 0) {
      return `/standpunten?hoofdstuk=${formHoofdstukNr}&standpunten=${formStandpuntNrs.join(",")}`;
    }
    return `/standpunten?hoofdstuk=${formHoofdstukNr}`;
  }, [formHoofdstukNr, formStandpuntNrs]);

  return (
    <div className="bg-card rounded-xl border border-border p-6 shadow-sm space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border/60">
        <div>
          <h2 className="text-2xl font-display text-foreground flex items-center gap-2.5">
            <Compass className="w-6 h-6 text-accent shrink-0" />
            <span>Speerpunten Beheer (Voorpagina)</span>
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            Beheer de speerpunten op de startpagina en koppel ze aan meerdere standpunten binnen één hoofdstuk van het partijprogramma.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={fetchSpeerpunten}
            disabled={loading}
            className="gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Verversen
          </Button>
          <Button
            type="button"
            onClick={handleOpenCreate}
            className="bg-accent text-accent-foreground hover:bg-accent/90 gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            Nieuw Speerpunt
          </Button>
        </div>
      </div>

      {/* Lijst van Speerpunten */}
      {loading ? (
        <div className="py-12 text-center text-sm text-muted-foreground">Speerpunten laden...</div>
      ) : speerpunten.length === 0 ? (
        <div className="py-12 text-center border border-dashed border-border rounded-lg space-y-3">
          <p className="text-sm text-muted-foreground">Er zijn nog geen speerpunten geconfigureerd.</p>
          <Button onClick={handleOpenCreate} variant="outline" size="sm" className="gap-1.5">
            <Plus className="w-4 h-4" /> Eerste Speerpunt aanmaken
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {speerpunten.map((item, idx) => {
            const chapter = hoofdstukken.find((h) => h.nr === Number(item.hoofdstukNr));
            const linkedStandpunten = (item.standpuntNrs || [])
              .map((nr) => chapter?.standpunten.find((s) => s.nr === Number(nr)))
              .filter(Boolean);
            const targetHref =
              item.standpuntNrs && item.standpuntNrs.length > 0
                ? `/standpunten?hoofdstuk=${item.hoofdstukNr}&standpunten=${item.standpuntNrs.join(",")}`
                : `/standpunten?hoofdstuk=${item.hoofdstukNr}`;

            return (
              <div
                key={item.id}
                className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-4 rounded-lg border transition-colors ${
                  item.published === false
                    ? "bg-muted/30 border-border/60 opacity-75"
                    : "bg-background/60 border-border hover:border-accent/50"
                }`}
              >
                <div className="flex items-start gap-4 min-w-0 flex-1">
                  {/* Volgorde knoppen */}
                  <div className="flex flex-col items-center gap-1 pt-0.5 shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      disabled={idx === 0}
                      onClick={() => handleMove(idx, "up")}
                      title="Omhoog verplaatsen"
                    >
                      <ChevronUp className="w-4 h-4" />
                    </Button>
                    <span className="text-xs font-mono tabular-nums text-muted-foreground font-semibold">
                      #{idx + 1}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      disabled={idx === speerpunten.length - 1}
                      onClick={() => handleMove(idx, "down")}
                      title="Omlaag verplaatsen"
                    >
                      <ChevronDown className="w-4 h-4" />
                    </Button>
                  </div>

                  {/* Thumbnail */}
                  <div className="w-28 h-20 rounded-md overflow-hidden border border-border bg-muted shrink-0">
                    <img
                      src={item.imageUrl || "/assets/speerpunt-voorrang.webp"}
                      alt={item.title}
                      className="w-full h-full object-cover"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.src = "/assets/speerpunt-voorrang.webp";
                      }}
                    />
                  </div>

                  {/* Info & Koppelingen */}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-lg font-bold text-foreground leading-snug">
                        {item.title}
                      </h3>
                      <span className="text-xs text-muted-foreground">·</span>
                      <span className="text-xs font-medium text-accent">
                        Hoofdstuk {item.hoofdstukNr}: {chapter?.titel || "Onbekend"}
                      </span>
                      {item.published === false && (
                        <>
                          <span className="text-xs text-muted-foreground">·</span>
                          <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
                            Verborgen
                          </span>
                        </>
                      )}
                    </div>

                    <p className="text-sm text-muted-foreground line-clamp-2">{item.description}</p>

                    <div className="pt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
                        <BookOpen className="w-3.5 h-3.5 text-accent shrink-0" />
                        <span className="tabular-nums">
                          {linkedStandpunten.length}{" "}
                          {linkedStandpunten.length === 1 ? "standpunt" : "standpunten"} gekoppeld:
                        </span>
                      </span>
                      {linkedStandpunten.length > 0 ? (
                        <span className="text-foreground/75 truncate max-w-2xl">
                          {linkedStandpunten
                            .map((s: any) => `${item.hoofdstukNr}.${s.nr} ${s.titel}`)
                            .join(" · ")}
                        </span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">
                          Geen standpunten geselecteerd
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Acties */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <a
                    href={targetHref}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1.5 rounded-md border border-border hover:border-accent text-foreground transition-colors whitespace-nowrap shrink-0"
                    title="Test doorklik naar /standpunten"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-accent" />
                    Test link
                  </a>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleTogglePublished(item)}
                    className="gap-1.5 whitespace-nowrap shrink-0"
                    title={item.published !== false ? "Verberg op voorpagina" : "Publiceer op voorpagina"}
                  >
                    {item.published !== false ? (
                      <>
                        <Eye className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        Zichtbaar
                      </>
                    ) : (
                      <>
                        <EyeOff className="w-3.5 h-3.5 text-muted-foreground" />
                        Verborgen
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleOpenEdit(item)}
                    className="gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Bewerken
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setItemToDelete(item)}
                    className="gap-1.5 text-destructive hover:text-destructive border-destructive/30 hover:bg-destructive/10 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Verwijderen
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Dialog */}
      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">
              {editingItem ? "Speerpunt Bewerken" : "Nieuw Speerpunt Aanmaken"}
            </DialogTitle>
            <DialogDescription>
              Stel titel, omschrijving en afbeelding in en selecteer welke standpunten binnen één hoofdstuk oplichten bij doorklikken.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSave} className="space-y-5 pt-2">
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="sp-title">Titel speerpunt *</Label>
                <Input
                  id="sp-title"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="Bijv. Voorrang voor inwoners"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="sp-order">Volgorde</Label>
                  <Input
                    id="sp-order"
                    type="number"
                    min={1}
                    value={formOrder}
                    onChange={(e) => setFormOrder(Number(e.target.value) || 1)}
                  />
                </div>
                <div className="space-y-2 flex flex-col justify-end pb-1.5">
                  <div className="flex items-center gap-2.5">
                    <Switch
                      id="sp-published"
                      checked={formPublished}
                      onCheckedChange={setFormPublished}
                    />
                    <Label htmlFor="sp-published" className="cursor-pointer">
                      Zichtbaar op home
                    </Label>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="sp-desc">Korte omschrijving op voorpagina *</Label>
              <Textarea
                id="sp-desc"
                rows={3}
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder="Korte, krachtige toelichting voor op de speerpunt-tegel..."
                required
              />
            </div>

            {/* Afbeelding kiezen / uploaden */}
            <div className="space-y-3 p-4 rounded-lg border border-border bg-muted/20">
              <Label>Afbeelding speerpunt</Label>
              <div className="flex flex-col sm:flex-row gap-4 items-start">
                <div className="w-36 h-24 rounded-md overflow-hidden border border-border bg-muted shrink-0">
                  <img
                    src={formImageUrl || "/assets/speerpunt-voorrang.webp"}
                    alt="Voorbeeld"
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      e.currentTarget.src = "/assets/speerpunt-voorrang.webp";
                    }}
                  />
                </div>
                <div className="flex-1 w-full space-y-2.5">
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background hover:border-accent cursor-pointer text-xs font-medium whitespace-nowrap">
                      <Upload className="w-3.5 h-3.5 text-accent" />
                      <span>{isUploading ? "Uploaden..." : "Eigen afbeelding uploaden"}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={handleImageUpload}
                        disabled={isUploading}
                      />
                    </label>
                  </div>
                  <Input
                    value={formImageUrl}
                    onChange={(e) => setFormImageUrl(e.target.value)}
                    placeholder="/assets/speerpunt-voorrang.webp of https://..."
                    className="text-xs"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {SPEERPUNT_PRESET_IMAGES.map((preset) => {
                      const active = formImageUrl === preset.url;
                      return (
                        <button
                          key={preset.url}
                          type="button"
                          onClick={() => setFormImageUrl(preset.url)}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border transition-colors ${
                            active
                              ? "border-accent bg-accent/15 text-accent font-semibold"
                              : "border-border bg-background text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {active && <Check className="w-3 h-3" />}
                          <span>{preset.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Hoofdstuk & Standpunten koppeling */}
            <div className="space-y-3 p-4 rounded-lg border border-border bg-muted/20">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <Label htmlFor="sp-hoofdstuk" className="text-sm font-semibold">
                    Gekoppeld hoofdstuk &amp; standpunten *
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    Kies één hoofdstuk en vink alle standpunten aan die bij aanklikken moeten oplichten op /standpunten.
                  </p>
                </div>
                <span className="text-xs font-medium tabular-nums text-accent whitespace-nowrap shrink-0">
                  {formStandpuntNrs.length} van {activeChapter?.standpunten.length || 0} geselecteerd
                </span>
              </div>

              <select
                id="sp-hoofdstuk"
                value={formHoofdstukNr}
                onChange={(e) => handleChapterChange(Number(e.target.value))}
                className="w-full h-10 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-accent"
              >
                {hoofdstukken.map((h) => (
                  <option key={h.nr} value={h.nr}>
                    Hoofdstuk {h.nr}: {h.titel} ({h.standpunten.length} standpunten)
                  </option>
                ))}
              </select>

              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleSelectAllStandpunten}
                    className="h-7 text-xs whitespace-nowrap"
                  >
                    Alles selecteren
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleClearStandpunten}
                    className="h-7 text-xs whitespace-nowrap"
                  >
                    Selectie wissen
                  </Button>
                </div>
                <span className="text-[11px] font-mono text-muted-foreground truncate max-w-xs" title={previewUrl}>
                  {previewUrl}
                </span>
              </div>

              <div className="max-h-64 overflow-y-auto border border-border rounded-md bg-background divide-y divide-border/60">
                {activeChapter?.standpunten.map((s) => {
                  const checked = formStandpuntNrs.includes(s.nr);
                  const checkboxId = `sp-chk-h${activeChapter.nr}-s${s.nr}`;
                  return (
                    <label
                      key={s.nr}
                      htmlFor={checkboxId}
                      className={`flex items-start gap-3 p-3 cursor-pointer transition-colors ${
                        checked ? "bg-accent/10" : "hover:bg-muted/40"
                      }`}
                    >
                      <Checkbox
                        id={checkboxId}
                        checked={checked}
                        onCheckedChange={() => toggleStandpuntNr(s.nr)}
                        className="mt-0.5 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-foreground leading-snug">
                          <span className="font-mono tabular-nums text-accent mr-1.5">
                            {activeChapter.nr}.{s.nr}
                          </span>
                          {s.titel}
                        </div>
                        <p className="text-xs text-muted-foreground line-clamp-2 mt-0.5">
                          {s.standpunt}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsDialogOpen(false)}
                disabled={isSaving}
              >
                Annuleren
              </Button>
              <Button
                type="submit"
                disabled={isSaving || formStandpuntNrs.length === 0}
                className="bg-accent text-accent-foreground hover:bg-accent/90"
              >
                {isSaving
                  ? "Opslaan..."
                  : editingItem
                    ? "Wijzigingen opslaan"
                    : "Speerpunt aanmaken"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog open={Boolean(itemToDelete)} onOpenChange={(open) => !open && setItemToDelete(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Speerpunt verwijderen?</DialogTitle>
            <DialogDescription>
              Weet u zeker dat u <strong>{itemToDelete?.title}</strong> wilt verwijderen van de voorpagina? De gekoppelde standpunten in het partijprogramma blijven gewoon bestaan.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setItemToDelete(null)}
              disabled={isDeleting}
            >
              Annuleren
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleDeleteConfirm}
              disabled={isDeleting}
            >
              {isDeleting ? "Verwijderen..." : "Definitief verwijderen"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
