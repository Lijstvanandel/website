import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Search,
  FolderPlus,
  Upload,
  Calendar,
  Layers,
  FileText,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  ArrowRight,
  Filter,
  RefreshCw,
  FolderOpen,
  FolderEdit,
  Edit3,
  MapPin,
  FileSpreadsheet,
  AlertTriangle,
  FolderTree,
  Download,
  Clock,
  PauseCircle,
  ShieldCheck,
  Copy,
  Check,
  Landmark,
  Building2,
  Waves,
} from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DossierBulkUploadModal } from "./DossierBulkUploadModal";
import { MissingFilesExportModal } from "./MissingFilesExportModal";
import { CreateDossierModal } from "./CreateDossierModal";
import { EditDossierModal } from "./EditDossierModal";
import { DossierDetail } from "./DossierDetail";
import { FavoritesCarousel } from "./FavoritesCarousel";
import { MeiliSearchBar, type SearchFilterState } from "./MeiliSearchBar";
import { SearchResultsView } from "./SearchResultsView";
import { DossierDocumentViewer } from "./DossierDocumentViewer";
import type { Dossier, DossierDocument, SearchHit, CouncilSearchResponse, DocumentFavorite } from "@/types/dossier";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { usePartySettings } from "@/context/PartySettingsContext";
import { safeLocalStorage, safeSessionStorage } from "@/lib/safeStorage";
import {
  useCouncilPreferences,
  type SortByOption,
  type PageSizeOption,
} from "@/lib/councilPreferences";

interface DossierOverviewProps {
  initialDossierSlug?: string | null;
  initialWijkSlug?: string | null;
}

export const DossierOverview: React.FC<DossierOverviewProps> = ({
  initialDossierSlug,
  initialWijkSlug,
}) => {
  const { user } = useAuth();
  const { settings: party } = usePartySettings();
  const isAdmin = Boolean(user && user.role === "admin");
  const isCouncilOrAdmin = Boolean(
    user && (user.role === "admin" || user.role === "raadslid" || user.role === "fractielid")
  );

  const [searchParams, setSearchParams] = useSearchParams();
  const effectiveMuni = "steenwijkerland";
  const { pageSize, sortBy, setPageSize, setSortBy } = useCouncilPreferences();

  const [dossiers, setDossiers] = useState<Dossier[]>(() => {
    try {
      const cached =
        safeSessionStorage.getItem(`osl_cached_dossiers_${effectiveMuni}`) ||
        safeLocalStorage.getItem(`osl_cached_dossiers_${effectiveMuni}`) ||
        safeSessionStorage.getItem(`lva_cached_dossiers_${effectiveMuni}`) ||
        safeLocalStorage.getItem(`lva_cached_dossiers_${effectiveMuni}`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore JSON parse error
    }
    return [];
  });
  const [categories, setCategories] = useState<string[]>([]);
  const [stats, setStats] = useState<{
    totalDossiers: number;
    totalSubdossiers?: number;
    totalDocuments: number;
    totalUploadedFiles: number;
    classifiedSuccessCount?: number;
    unclassifiedFailCount?: number;
    sourceBreakdown?: {
      gemeente: {
        dossiersCount: number;
        scrapedTopicsCount: number;
        scrapedDocsCount: number;
        filesOnDisk: number;
      };
      provincie: {
        savedCount: number;
        scannedCount: number;
        filesOnDisk: number;
      };
      waterschap: {
        savedCount: number;
        scannedCount: number;
        filesOnDisk: number;
      };
    };
  }>(() => {
    try {
      const cached =
        safeLocalStorage.getItem(`osl_dossier_stats_${effectiveMuni}`) ||
        safeSessionStorage.getItem(`osl_dossier_stats_${effectiveMuni}`) ||
        safeLocalStorage.getItem(`lva_dossier_stats_${effectiveMuni}`) ||
        safeSessionStorage.getItem(`lva_dossier_stats_${effectiveMuni}`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed.totalDossiers === "number" && parsed.totalDossiers > 0) return parsed;
      }
    } catch {
      // ignore JSON parse error
    }
    return {
      totalDossiers: 0,
      totalSubdossiers: 0,
      totalDocuments: 0,
      totalUploadedFiles: 0,
      classifiedSuccessCount: 0,
      unclassifiedFailCount: 0,
    };
  });

  const [loading, setLoading] = useState(() => dossiers.length === 0);
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [hasFilesOnly, setHasFilesOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  // Meilisearch & advanced filter state
  const [searchFilters, setSearchFilters] = useState<SearchFilterState>({
    query: "",
    exactPhrase: true,
    startDate: "",
    endDate: "",
    minFiles: 0,
    maxFiles: 35,
    category: "all",
    hasFilesOnly: false,
    type: "all",
  });
  const [searchResponse, setSearchResponse] = useState<CouncilSearchResponse | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);

  // Favorites carousel sync state
  const [favoritesRefresh, setFavoritesRefresh] = useState(0);
  const [favoritesSet, setFavoritesSet] = useState<Set<string>>(new Set());

  // Document viewer modal
  const [activeViewerDoc, setActiveViewerDoc] = useState<DossierDocument | null>(null);
  const [isViewerOpen, setIsViewerOpen] = useState(false);

  // Check if search or custom filters are currently active
  const isSearchActive = Boolean(
    searchFilters.query.trim() ||
      searchFilters.startDate ||
      searchFilters.endDate ||
      searchFilters.minFiles > 0 ||
      searchFilters.maxFiles < 35 ||
      searchFilters.category !== "all" ||
      searchFilters.hasFilesOnly ||
      searchFilters.type !== "all"
  );

  // Selected dossier for drill-down view (from query param or prop)
  const urlDossier =
    searchParams.get("dossier") ||
    initialDossierSlug ||
    searchParams.get("subdossier") ||
    null;
  const [activeDossierSlug, setActiveDossierSlug] = useState<string | null>(urlDossier);

  const fetchDossiers = useCallback(async () => {
    // Only set loading if no cached dossiers are showing to prevent jarring flicker
    if (dossiers.length === 0) setLoading(true);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    try {
      const token = localStorage.getItem("auth_token") || localStorage.getItem("token");
      const params = new URLSearchParams({
        portal: effectiveMuni,
        municipality: effectiveMuni,
        page: page.toString(),
        limit: pageSize.toString(),
        sortBy: sortBy,
        search,
        category: selectedCategory === "all" ? "" : selectedCategory,
        hasFiles: hasFilesOnly ? "true" : "false",
        _t: Date.now().toString(),
      });

      const res = await fetch(`/api/council/dossiers?${params.toString()}`, {
        signal: controller.signal,
        headers: {
          "x-portal-tenant": effectiveMuni,
          "x-municipality": effectiveMuni,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        throw new Error("Kon dossiers niet ophalen");
      }

      const data = await res.json();
      const received = data.dossiers || [];
      setDossiers(received);
      setTotalPages(data.totalPages || 1);
      setTotalCount(data.total || 0);
      setCategories(data.categories || []);
      if (data.stats) {
        setStats(data.stats);
        try {
          safeLocalStorage.setItem(`osl_dossier_stats_${effectiveMuni}`, JSON.stringify(data.stats));
        } catch {
          // ignore storage error
        }
      }
      try {
        if (received.length > 0) {
          safeSessionStorage.setItem(`osl_cached_dossiers_${effectiveMuni}`, JSON.stringify(received));
        }
      } catch {
        // ignore storage error
      }
    } catch (err: any) {
      clearTimeout(timeoutId);
      console.error(err);
      // Seamless fallback to cached data so numbers never revert to 0
      try {
        const cached =
          safeSessionStorage.getItem(`osl_cached_dossiers_${effectiveMuni}`) ||
          safeSessionStorage.getItem(`lva_cached_dossiers_${effectiveMuni}`);
        const cachedStats =
          safeLocalStorage.getItem(`osl_dossier_stats_${effectiveMuni}`) ||
          safeLocalStorage.getItem(`lva_dossier_stats_${effectiveMuni}`);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0 && dossiers.length === 0) {
            setDossiers(parsed);
          }
        }
        if (cachedStats) {
          const parsedStats = JSON.parse(cachedStats);
          if (parsedStats && parsedStats.totalDossiers > 0) {
            setStats(parsedStats);
          }
        }
      } catch {
        // ignore storage read error
      }
      const msg = err.name === "AbortError"
        ? "Het ophalen van de dossiers duurde langer dan verwacht. Gegevens uit het geheugen worden getoond."
        : (err.message || "Fout bij ophalen dossiers");
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }, [effectiveMuni, page, pageSize, sortBy, search, selectedCategory, hasFilesOnly]);

  useEffect(() => {
    fetchDossiers();
  }, [fetchDossiers]);

  useEffect(() => {
    const qDossier =
      searchParams.get("dossier") ||
      initialDossierSlug ||
      searchParams.get("subdossier") ||
      null;
    if (qDossier && qDossier !== activeDossierSlug) {
      setActiveDossierSlug(qDossier);
    }
  }, [searchParams, initialDossierSlug]);

  const handleSelectDossier = (slug: string) => {
    setActiveDossierSlug(slug);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("dossier", slug);
      return next;
    });
  };

  const handleBackToOverview = () => {
    setActiveDossierSlug(null);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("dossier");
      next.delete("subdossier");
      return next;
    });
    fetchDossiers();
  };

  // Modals
  const [isBulkUploadOpen, setIsBulkUploadOpen] = useState(false);
  const [isMissingFilesModalOpen, setIsMissingFilesModalOpen] = useState(false);
  const [isCreateDossierOpen, setIsCreateDossierOpen] = useState(false);
  const [isEditDossierOpen, setIsEditDossierOpen] = useState(false);
  const [isImportLogOpen, setIsImportLogOpen] = useState(false);
  const [selectedLogFile, setSelectedLogFile] = useState<File | null>(null);
  const [importLogText, setImportLogText] = useState("");
  const [isImportingLog, setIsImportingLog] = useState(false);
  const [editingDossier, setEditingDossier] = useState<Dossier | null>(null);
  const [isClassifying, setIsClassifying] = useState(false);
  const isClassifyingRef = useRef(false);
  const [filesystemScan, setFilesystemScan] = useState<{
    totalFiles: number;
    rootCount: number;
    waterschapCount: number;
    overijsselCount: number;
    drentheCount: number;
    metadataCount: number;
    needsSync: boolean;
  } | null>(null);
  const [isSyncingFilesystem, setIsSyncingFilesystem] = useState(false);
  const [bulkStatus, setBulkStatus] = useState<{
    isRunning: boolean;
    isPaused?: boolean;
    pauseReason?: string;
    pauseRemainingSeconds?: number;
    pauseResumesAt?: string;
    ratePerMinute?: number;
    rpdLimit?: number;
    dailyRequestsUsed?: number;
    dailyRequestsRemaining?: number;
    modelName?: string;
    privacySanitized?: boolean;
    total: number;
    processed: number;
    newlyClassified: number;
    alreadyProcessed: number;
    deadLetterCount?: number;
    activeFile: string;
    logs: string[];
    limit?: number;
    lastResults?: Array<{
      filename: string;
      source: "gemini" | "fallback";
      modelUsed: string;
      timestamp: string;
      originalRawResponse: string;
      dossier: string;
      subdossier: string;
      titel: string;
      wijk_of_kern?: string;
      entiteiten?: string;
      relaties?: string;
      skos_tags?: string[];
    }>;
  } | null>(null);
  const [isBulkStatusDismissed, setIsBulkStatusDismissed] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [copiedAllLogs, setCopiedAllLogs] = useState(false);
  const [isSyncingAgenda, setIsSyncingAgenda] = useState(false);

  const handleSyncAgendaTopics = async () => {
    setIsSyncingAgenda(true);
    try {
      const token = localStorage.getItem("auth_token") || localStorage.getItem("token");
      const res = await fetch("/api/council/sync-dossiers", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-portal-tenant": effectiveMuni,
          "x-municipality": effectiveMuni,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Synchronisatie mislukt");
      toast.success(data.message || "Agendastukken succesvol gesynchroniseerd met dossiers!");
      await fetchDossiers();
    } catch (err: any) {
      toast.error(err.message || "Fout bij synchroniseren");
    } finally {
      setIsSyncingAgenda(false);
    }
  };

  const fetchBulkStatus = useCallback(async () => {
    const token = localStorage.getItem("auth_token") || localStorage.getItem("token");
    try {
      const res = await fetch(`/api/council/classify-bulk-status?portal=${portalConfig.tenantId}&municipality=${portalConfig.tenantId}`, {
        headers: {
          Authorization: token ? `Bearer ${token}` : "",
          "x-portal-tenant": portalConfig.tenantId,
          "x-municipality": portalConfig.tenantId,
        },
      });
      if (res.ok) {
        const contentType = res.headers.get("content-type");
        if (contentType && contentType.includes("application/json")) {
          const data = await res.json();
          const wasRunning = isClassifyingRef.current;
          setBulkStatus(data);
          if (data && data.isRunning) {
            isClassifyingRef.current = true;
            setIsClassifying(true);
            setIsBulkStatusDismissed(false);
          } else {
            if (wasRunning && !data.isRunning) {
              fetchDossiers();
              toast.success("Herstructurering en taxonomie-classificatie succesvol voltooid!");
            }
            isClassifyingRef.current = false;
            setIsClassifying(false);
          }
        }
      }
    } catch (_err) {
      // Silently ignore transient network or parsing errors during polling
    }
  }, [fetchDossiers]);

  useEffect(() => {
    fetchBulkStatus();
    // Poll every 1.5s while active/paused for responsive countdown, otherwise every 5s
    const pollTime = bulkStatus?.isRunning || isClassifying ? 1500 : 5000;
    const interval = setInterval(() => {
      fetchBulkStatus();
    }, pollTime);
    return () => clearInterval(interval);
  }, [fetchBulkStatus, bulkStatus?.isRunning, isClassifying]);

  const handleBulkClassify = async (limit?: number, force: boolean = false) => {
    isClassifyingRef.current = true;
    setIsClassifying(true);
    const token = localStorage.getItem("auth_token") || localStorage.getItem("token");
    try {
      const res = await fetch("/api/council/classify-bulk-documents", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: token ? `Bearer ${token}` : "",
          "x-portal-tenant": portalConfig.tenantId,
          "x-municipality": portalConfig.tenantId,
        },
        body: JSON.stringify({
          force: !!force,
          limit: limit && limit > 0 ? limit : undefined,
          municipality: portalConfig.tenantId,
          portal: portalConfig.tenantId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Fout bij herstructurering");
      }
      toast.info(
        limit
          ? `Herstructurering gestart voor batch van ${limit} documenten.`
          : force
          ? "Volledige herstructurering (alles opnieuw) gestart in de achtergrond."
          : "Slimme herclassificatie gestart: conforme documenten worden overgeslagen, generieke wijk 'Steenwijk' en DLQ worden gericht hersteld."
      );
      fetchBulkStatus();
    } catch (err: any) {
      toast.error(err.message || "Fout bij uitvoeren herstructurering");
      setIsClassifying(false);
    }
  };

  const handleImportLog = async () => {
    if (!selectedLogFile && !importLogText.trim()) {
      toast.error("Selecteer een logbestand van schijf of plak de logtekst.");
      return;
    }
    setIsImportingLog(true);
    const token = localStorage.getItem("auth_token") || localStorage.getItem("token");
    try {
      let res: Response;
      if (selectedLogFile) {
        const formData = new FormData();
        formData.append("logFile", selectedLogFile);
        res = await fetch("/api/council/import-execution-log", {
          method: "POST",
          headers: {
            Authorization: token ? `Bearer ${token}` : "",
          },
          body: formData,
        });
      } else {
        res = await fetch("/api/council/import-execution-log", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: token ? `Bearer ${token}` : "",
          },
          body: JSON.stringify({ logText: importLogText }),
        });
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Fout bij synchroniseren van het uitvoeringslog");
      }
      toast.success(data.message || "Uitvoeringslog succesvol gesynchroniseerd!");
      setIsImportLogOpen(false);
      setSelectedLogFile(null);
      setImportLogText("");
      fetchDossiers();
    } catch (err: any) {
      toast.error(err.message || "Kon uitvoeringslog niet importeren");
    } finally {
      setIsImportingLog(false);
    }
  };

  const handleCancelBulkClassify = async () => {
    const token = localStorage.getItem("auth_token") || localStorage.getItem("token");
    try {
      const res = await fetch(`/api/council/classify-bulk-cancel?portal=${portalConfig.tenantId}&municipality=${portalConfig.tenantId}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: token ? `Bearer ${token}` : "",
          "x-portal-tenant": "steenwijkerland",
          "x-municipality": "steenwijkerland",
        },
        body: JSON.stringify({
          municipality: "steenwijkerland",
        }),
      });
      if (res.ok) {
        toast.success("Bulk-classificatie wordt geannuleerd...");
        fetchBulkStatus();
      }
    } catch (err: any) {
      toast.error("Kon annulering niet verzenden");
    }
  };

  const fetchFilesystemScanStatus = useCallback(async () => {
    try {
      const token = localStorage.getItem("auth_token") || localStorage.getItem("token");
      const headers: Record<string, string> = {};
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
      const res = await fetch("/api/council/filesystem-scan-status", {
        credentials: "include",
        headers,
      });
      if (res.ok) {
        const data = await res.json();
        if (data.diskStats) {
          setFilesystemScan({
            totalFiles: data.diskStats.totalFiles,
            rootCount: data.diskStats.rootCount,
            waterschapCount: data.diskStats.waterschapCount,
            overijsselCount: data.diskStats.overijsselCount,
            drentheCount: data.diskStats.drentheCount ?? 0,
            metadataCount: data.metadataCount,
            needsSync: !!data.needsSync,
          });
        }
        if (data.sourceBreakdown) {
          setStats((prev) => ({
            ...prev,
            sourceBreakdown: data.sourceBreakdown,
          }));
        }
      }
    } catch (_e) {
      // Ignore background filesystem scan fetch errors
    }
  }, []);

  useEffect(() => {
    fetchFilesystemScanStatus();
  }, [fetchFilesystemScanStatus]);

  const handleSyncFilesystem = async () => {
    setIsSyncingFilesystem(true);
    const token = localStorage.getItem("auth_token") || localStorage.getItem("token");
    try {
      const res = await fetch("/api/council/sync-filesystem-documents", {
        method: "POST",
        headers: {
          Authorization: token ? `Bearer ${token}` : "",
        },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Fout bij synchroniseren");
      }
      toast.success(data.message || "Serverbestanden succesvol gesynchroniseerd!");
      await fetchFilesystemScanStatus();
      await fetchDossiers();
    } catch (err: any) {
      toast.error(err.message || "Fout bij synchroniseren serverbestanden");
    } finally {
      setIsSyncingFilesystem(false);
    }
  };

  // Reset page when search or filters change
  const handleSearchChange = (val: string) => {
    setSearch(val);
    setPage(1);
  };

  const handleCategoryChange = (cat: string) => {
    setSelectedCategory(cat);
    setPage(1);
  };

  // Fetch user favorites list to populate favoritesSet
  const fetchFavorites = useCallback(async () => {
    if (!user) {
      setFavoritesSet(new Set());
      return;
    }
    const token =
      localStorage.getItem("auth_token") ||
      sessionStorage.getItem("auth_token") ||
      localStorage.getItem("token") ||
      sessionStorage.getItem("token");
    if (!token) return;

    try {
      const res = await fetch("/api/council/documents/favorites", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        const set = new Set<string>();
        for (const item of data.favorites || []) {
          if (item.filename) set.add(item.filename.toLowerCase().trim());
        }
        setFavoritesSet(set);
      }
    } catch {
      // Ignore background error
    }
  }, [user]);

  useEffect(() => {
    fetchFavorites();
  }, [fetchFavorites, favoritesRefresh]);

  // Execute search when searchFilters change
  useEffect(() => {
    if (!isSearchActive) {
      setSearchResponse(null);
      setSearchLoading(false);
      return;
    }

    setSearchLoading(true);
    const abortController = new AbortController();

    const timeoutId = setTimeout(async () => {
      try {
        const token =
          localStorage.getItem("auth_token") ||
          sessionStorage.getItem("auth_token") ||
          localStorage.getItem("token") ||
          sessionStorage.getItem("token");

        const params = new URLSearchParams({
          municipality: effectiveMuni,
          portal: effectiveMuni,
          q: searchFilters.query,
          exact: searchFilters.exactPhrase ? "true" : "false",
          startDate: searchFilters.startDate,
          endDate: searchFilters.endDate,
          minFiles: searchFilters.minFiles.toString(),
          maxFiles: searchFilters.maxFiles.toString(),
          category: searchFilters.category,
          hasFiles: searchFilters.hasFilesOnly ? "true" : "false",
          type: searchFilters.type,
        });

        const res = await fetch(`/api/council/search?${params.toString()}`, {
          signal: abortController.signal,
          headers: {
            "x-portal-tenant": effectiveMuni,
            "x-municipality": effectiveMuni,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        });

        if (res.ok) {
          const data: CouncilSearchResponse = await res.json();
          setSearchResponse(data);
        } else {
          setSearchResponse(null);
        }
      } catch (err: any) {
        const isAbortOrTimeout =
          err?.name === "AbortError" ||
          err?.name === "TimeoutError" ||
          String(err?.message || "").toLowerCase().includes("abort") ||
          String(err?.message || "").toLowerCase().includes("timeout");
        if (!isAbortOrTimeout) {
          console.error("Search error:", err);
        }
      } finally {
        if (!abortController.signal.aborted) {
          setSearchLoading(false);
        }
      }
    }, 250);

    return () => {
      clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [
    effectiveMuni,
    isSearchActive,
    searchFilters.query,
    searchFilters.exactPhrase,
    searchFilters.startDate,
    searchFilters.endDate,
    searchFilters.minFiles,
    searchFilters.maxFiles,
    searchFilters.category,
    searchFilters.hasFilesOnly,
    searchFilters.type,
  ]);

  const handleOpenDocument = (doc: {
    bestandsnaam: string;
    titel: string;
    dossier?: string;
    datum?: string | null;
    fileExists?: boolean;
    fileUrl?: string;
    fileSize?: number;
  }) => {
    setActiveViewerDoc({
      bestandsnaam: doc.bestandsnaam,
      titel: doc.titel,
      dossier: doc.dossier || "Dossier",
      datum: doc.datum || undefined,
      fileExists: doc.fileExists ?? true,
      fileUrl: doc.fileUrl,
      fileSize: doc.fileSize,
    });
    setIsViewerOpen(true);
  };

  const handleToggleFavorite = async (doc: {
    bestandsnaam: string;
    titel: string;
    dossier?: string;
    datum?: string | null;
    fileExists?: boolean;
    fileUrl?: string;
    fileSize?: number;
  }) => {
    if (!user) {
      toast.error("Log in om raadsstukken als favoriet te bewaren.");
      return;
    }
    const token =
      localStorage.getItem("auth_token") ||
      sessionStorage.getItem("auth_token") ||
      localStorage.getItem("token") ||
      sessionStorage.getItem("token");
    if (!token) return;

    const fnKey = String(doc?.bestandsnaam || doc?.id || "").toLowerCase().trim();
    const willBeFav = !favoritesSet.has(fnKey);

    // Optimistic state
    setFavoritesSet((prev) => {
      const next = new Set(prev);
      if (willBeFav) next.add(fnKey);
      else next.delete(fnKey);
      return next;
    });

    try {
      const res = await fetch("/api/council/documents/favorites/toggle", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          filename: doc.bestandsnaam,
          title: doc.titel,
          dossier: doc.dossier,
          date: doc.datum,
          fileExists: doc.fileExists,
          fileUrl: doc.fileUrl,
          fileSize: doc.fileSize,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setFavoritesRefresh((r) => r + 1);
        toast.success(
          data.isFavorite
            ? `'${doc.titel || doc.bestandsnaam}' toegevoegd aan favorieten carrousel`
            : `'${doc.titel || doc.bestandsnaam}' verwijderd uit favorieten`
        );
      } else {
        fetchFavorites();
      }
    } catch {
      fetchFavorites();
      toast.error("Fout bij bijwerken favoriet");
    }
  };

  const handleFilterChange = useCallback((updated: Partial<SearchFilterState>) => {
    setSearchFilters((prev) => ({ ...prev, ...updated }));
  }, []);

  const handleResetSearch = () => {
    setSearchFilters({
      query: "",
      exactPhrase: true,
      startDate: "",
      endDate: "",
      minFiles: 0,
      maxFiles: 35,
      category: "all",
      hasFilesOnly: false,
      type: "all",
    });
    setSearchResponse(null);
  };

  if (activeDossierSlug) {
    return (
      <DossierDetail
        dossierSlug={activeDossierSlug}
        initialSubdossierSlug={searchParams.get("subdossier") || null}
        initialWijk={searchParams.get("wijk") || searchParams.get("kern") || searchParams.get("wijkSlug") || null}
        onBack={handleBackToOverview}
      />
    );
  }

  return (
    <div id="dossier-overview-page" className="space-y-6">
      {/* Top Banner with Actions */}
      <div className="bg-card border border-border p-6 rounded-3xl shadow-xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-accent font-bold text-xs uppercase tracking-wider mb-1">
              <FolderOpen className="w-4 h-4" />
              {isCouncilOrAdmin ? "Raadspaneel Dossiersysteem" : "Openbaar Dossierarchief"}
            </div>
            <h2 className="text-xl sm:text-2xl font-bold text-foreground tracking-tight">
              Raadsdossiers & Stukkenarchief
            </h2>
            <p className="text-xs sm:text-sm text-muted-foreground mt-1 max-w-2xl leading-relaxed">
              {isCouncilOrAdmin
                ? `Interactief netwerk van gemeentelijke dossiers, besluitvormingslijnen en gekoppelde raadsstukken uit de gemeenteraad van ${party.municipalityName || "Steenwijkerland"}.`
                : `Bekijk gemeentelijke dossiers, besluitvorming, tijdlijnen en officiële raadsstukken van ${party.municipalityName || "Steenwijkerland"} en haar wijken en kernen.`}
            </p>
          </div>

          {isCouncilOrAdmin && (
            <div className="shrink-0 flex items-center gap-2">
              <Button
                id="btn-sync-agenda-topics"
                onClick={handleSyncAgendaTopics}
                disabled={isSyncingAgenda}
                variant="outline"
                className="border-accent/40 text-accent hover:bg-accent/15 text-xs font-semibold h-9 rounded-xl shadow-xs"
                title="Synchroniseer alle gescrapede vergaderagenda- en bespreekstukken automatisch naar de sub(dossiers)"
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isSyncingAgenda ? "animate-spin" : ""}`} />
                {isSyncingAgenda ? "Synchroniseren..." : "Agendastukken Synchroniseren"}
              </Button>

              <Button
                id="btn-open-create-dossier"
                onClick={() => setIsCreateDossierOpen(true)}
                className="bg-accent hover:bg-accent/90 text-accent-foreground text-xs font-semibold h-9 rounded-xl shadow-xs"
              >
                <FolderPlus className="w-3.5 h-3.5 mr-1.5" />
                Dossier Aanmaken
              </Button>
            </div>
          )}
        </div>

        {/* Global Beheer & Synchronisatie Toolbar - Exclusief voor Admins */}
        {isAdmin && (
          <div className="pt-4 border-t border-border/70 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider mr-1">
              Beheer & Data:
            </span>

            <Button
              id="btn-sync-filesystem-docs"
              onClick={handleSyncFilesystem}
              disabled={isSyncingFilesystem}
              variant="outline"
              className="border-sky-500/40 text-sky-600 dark:text-sky-400 hover:bg-sky-500/10 text-xs font-semibold h-8 rounded-xl shadow-2xs"
              title="Scan direct alle 5000+ fysieke bestanden op de server en neem ze op in de master metadata catalogus"
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isSyncingFilesystem ? 'animate-spin' : ''}`} />
              {isSyncingFilesystem ? "Scannen..." : "Serverbestanden Scannen"}
              {filesystemScan && (
                <span className={`ml-1.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold ${filesystemScan.needsSync ? 'bg-amber-500 text-white animate-pulse' : 'bg-sky-500/20 text-sky-600 dark:text-sky-300'}`}>
                  {filesystemScan.totalFiles > 0 ? `${filesystemScan.totalFiles}` : "Scan"}
                </span>
              )}
            </Button>

            <Button
              id="btn-open-bulk-upload"
              onClick={() => setIsBulkUploadOpen(true)}
              variant="outline"
              className="border-accent/40 text-accent hover:bg-accent/15 text-xs font-semibold h-8 rounded-xl shadow-2xs"
              title="Upload alle bestanden herkenbaar door de metadata in één keer"
            >
              <Upload className="w-3.5 h-3.5 mr-1.5" />
              Documenten Bulk-Uploaden
            </Button>

            <Button
              id="btn-run-bulk-classify-smart"
              onClick={() => handleBulkClassify(undefined, false)}
              disabled={isClassifying}
              className="bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold h-8 rounded-xl shadow-2xs"
              title="Hervat de classificatie zonder opnieuw te beginnen: slaat conforme documenten over en herclassificeert alleen wijk 'Steenwijk' en DLQ-bestanden"
            >
              <Sparkles className={`w-3.5 h-3.5 mr-1.5 ${isClassifying ? 'animate-spin' : ''}`} />
              {isClassifying 
                ? "Verwerken..." 
                : "Hervatten & Wijk 'Steenwijk' Corrigeren"}
            </Button>

            <Button
              id="btn-run-bulk-classify-50"
              onClick={() => handleBulkClassify(50, false)}
              disabled={isClassifying}
              variant="outline"
              className="border-emerald-600/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 text-xs font-semibold h-8 rounded-xl shadow-2xs"
              title="Test & herstructureer maximaal 50 bestanden om kosten te beheersen en Gemini-output direct te inspecteren"
            >
              <Sparkles className={`w-3.5 h-3.5 mr-1.5 ${isClassifying ? 'animate-spin' : ''}`} />
              {isClassifying ? "Verwerken..." : "Batch 50 Bestanden"}
            </Button>

            <Button
              id="btn-open-import-log"
              onClick={() => setIsImportLogOpen(true)}
              variant="outline"
              className="border-blue-600/40 text-blue-700 dark:text-blue-400 hover:bg-blue-500/10 text-xs font-semibold h-8 rounded-xl shadow-2xs"
              title="Importeer of synchroniseer een eerdere uitvoeringslog (bijv. herstructurering_uitvoeringslog_*.txt)"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5 text-blue-500" />
              Uitvoeringslog Synchroniseren
            </Button>

            <Button
              id="btn-run-bulk-classify-force"
              onClick={() => {
                const confirmMsg = "Weet je zeker dat je ALLES opnieuw wilt classificeren? Dit verbruikt veel API-calls. Kies anders voor 'Hervatten & Wijk Steenwijk Corrigeren'.";
                if (window.confirm(confirmMsg)) {
                  handleBulkClassify(undefined, true);
                }
              }}
              disabled={isClassifying}
              variant="ghost"
              className="text-muted-foreground hover:text-foreground text-xs font-normal h-8 rounded-xl"
              title="Volledige herclassificatie forceren vanaf nul"
            >
              Alles Opnieuw (Force)
            </Button>

            <a
              id="btn-download-master-csv"
              href="/api/council/metadata.csv?municipality=steenwijkerland"
              download
              className="inline-flex items-center justify-center border border-border bg-card hover:bg-muted text-foreground text-xs font-semibold h-8 px-3 rounded-xl shadow-2xs transition-colors"
              title="Download het complete master CSV-bestand met alle geregistreerde bestanden"
            >
              <Download className="w-3.5 h-3.5 mr-1.5 text-muted-foreground" />
              Complete CSV
            </a>

            <a
              id="btn-download-processed-csv"
              href="/api/council/metadata/processed.csv?municipality=steenwijkerland"
              download
              className="inline-flex items-center justify-center border border-emerald-500/30 bg-emerald-500/5 hover:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-semibold h-8 px-3 rounded-xl shadow-2xs transition-colors"
              title="Download een CSV-bestand van uitsluitend de reeds succesvol via Gemini geclassificeerde bestanden"
            >
              <Download className="w-3.5 h-3.5 mr-1.5 text-emerald-500" />
              Reeds Verwerkte CSV
            </a>

            <a
              id="btn-download-unprocessed-csv"
              href="/api/council/metadata/unprocessed.csv?municipality=steenwijkerland"
              download
              className="inline-flex items-center justify-center border border-amber-500/30 bg-amber-500/5 hover:bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs font-semibold h-8 px-3 rounded-xl shadow-2xs transition-colors"
              title="Download een CSV-bestand van uitsluitend de nog te verwerken / ongeclassificeerde bestanden"
            >
              <Download className="w-3.5 h-3.5 mr-1.5 text-amber-500" />
              Nog Te Verwerken CSV
            </a>

            <a
              id="btn-download-execution-log"
              href="/api/council/classification-log/download?municipality=steenwijkerland"
              download
              className="inline-flex items-center justify-center border border-border bg-card hover:bg-muted text-foreground text-xs font-semibold h-8 px-3 rounded-xl shadow-2xs transition-colors"
              title="Download het volledige uitvoeringslogboek van de herstructurering"
            >
              <FileText className="w-3.5 h-3.5 mr-1.5 text-muted-foreground" />
              Uitvoeringslog (.txt)
            </a>

            <Button
              id="btn-export-missing-files"
              onClick={() => setIsMissingFilesModalOpen(true)}
              variant="outline"
              className="border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 text-xs font-semibold h-8 rounded-xl shadow-2xs"
              title="Exporteer en bekijk de raadsstukken die gekoppeld zijn maar ontbreken op de server"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5 text-amber-500" />
              Ontbrekende Bestanden
              {stats.totalDocuments > stats.totalUploadedFiles && (
                <span className="ml-1.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-500 text-white">
                  {stats.totalDocuments - stats.totalUploadedFiles}
                </span>
              )}
            </Button>
          </div>
        )}
      </div>

      {/* Alert banner if physical files on disk exceed metadata catalog */}
      {isAdmin && filesystemScan && filesystemScan.needsSync && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs">
              <p className="font-bold text-amber-900 dark:text-amber-200">
                Serverbestanden niet volledig gesynchroniseerd ({filesystemScan.totalFiles} bestanden op server vs {filesystemScan.metadataCount} in catalogus)
              </p>
              <p className="text-amber-800 dark:text-amber-300 mt-0.5">
                Er staan {filesystemScan.totalFiles} documenten op de server (waarvan {filesystemScan.rootCount} algemeen, {filesystemScan.waterschapCount} waterschap, {party.provinceProvider === "drenthe_go" ? filesystemScan.drentheCount : filesystemScan.overijsselCount} provincie {(party.provinceName || "Overijssel").toLowerCase()}).
              </p>
            </div>
          </div>
          <Button
            size="sm"
            onClick={handleSyncFilesystem}
            disabled={isSyncingFilesystem}
            className="bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs rounded-xl shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isSyncingFilesystem ? 'animate-spin' : ''}`} />
            {isSyncingFilesystem ? "Synchroniseren..." : "Nu Alles Synchroniseren"}
          </Button>
        </div>
      )}
      
      {/* Realtime Bulk Classification Progress Panel */}
      {bulkStatus && (bulkStatus.isRunning || bulkStatus.processed > 0) && !isBulkStatusDismissed && (
        <div className="bg-card border-2 border-emerald-600/20 p-6 rounded-3xl shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-3">
              <div className={`p-2 rounded-xl ${bulkStatus.isPaused ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"}`}>
                {bulkStatus.isPaused ? (
                  <Clock className="w-5 h-5 animate-spin" />
                ) : (
                  <Sparkles className={`w-5 h-5 ${bulkStatus.isRunning ? "animate-spin" : ""}`} />
                )}
              </div>
              <div>
                <div className="flex items-center flex-wrap gap-2">
                  <h3 className="font-bold text-foreground text-sm sm:text-base flex items-center gap-2">
                    Dossier Samenbrengingsproces (Taxonomie-AI)
                  </h3>
                  <span className="px-2 py-0.5 text-[10px] font-mono font-bold bg-primary/10 text-primary border border-primary/20 rounded-md">
                    {bulkStatus.modelName || "gemini-3.5-flash-lite"}
                  </span>
                  {bulkStatus.limit && (
                    <span className="px-2 py-0.5 text-[10px] font-bold bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-500/30 rounded-full">
                      Batch-limiet: max {bulkStatus.limit} bestanden
                    </span>
                  )}
                  {bulkStatus.isPaused ? (
                    <span className="px-2.5 py-0.5 text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 rounded-full dark:bg-amber-950 dark:text-amber-200 dark:border-amber-800 animate-pulse">
                      ⏸️ Quotum Pauze ({bulkStatus.pauseRemainingSeconds || 60}s)
                    </span>
                  ) : !bulkStatus.isRunning ? (
                    <span className="px-2 py-0.5 text-[10px] font-bold bg-emerald-100 text-emerald-800 rounded-full dark:bg-emerald-950 dark:text-emerald-300">
                      Voltooid
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800">
                      {`Max ${bulkStatus.ratePerMinute || 60} RPM • ${bulkStatus.rpdLimit && bulkStatus.rpdLimit >= 10000 ? "Onbeperkt (Pay-As-You-Go)" : `${bulkStatus.rpdLimit || 250} RPD`}`}
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {bulkStatus.isPaused
                    ? `Gepauzeerd wegens Gemini API rate limit (${bulkStatus.ratePerMinute || 60} RPM limiet). Het script wacht op quotum-reset en hervat automatisch...`
                    : bulkStatus.isRunning 
                    ? `Actief bezig met analyseren en classificeren volgens de gemeentelijke datataxonomie van ${party.municipalityName || "Steenwijkerland"} (${bulkStatus.modelName || "gemini-3.5-flash-lite"}, max ${bulkStatus.ratePerMinute || 60} RPM)...` 
                    : "Alle bestanden zijn geanalyseerd en ingedeeld volgens de ontologische routeringsregels."}
                </p>
              </div>
            </div>
            
            <div className="flex items-center gap-2">
              {bulkStatus.isRunning ? (
                <Button 
                  onClick={handleCancelBulkClassify}
                  variant="destructive"
                  className="h-8 text-xs font-semibold rounded-xl px-3"
                >
                  Annuleren
                </Button>
              ) : (
                <Button 
                  onClick={() => setIsBulkStatusDismissed(true)}
                  variant="ghost"
                  className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground rounded-full"
                >
                  ✕
                </Button>
              )}
            </div>
          </div>

          {/* Privacy & AVG Waarborg Banner */}
          <div className="bg-blue-500/10 border border-blue-500/20 text-blue-950 dark:text-blue-200 p-3 rounded-2xl flex items-start gap-3 text-xs leading-relaxed">
            <div className="p-1.5 bg-blue-500/20 text-blue-700 dark:text-blue-300 rounded-lg shrink-0 mt-0.5">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="space-y-0.5">
              <span className="font-bold text-blue-900 dark:text-blue-200">
                {bulkStatus.rpdLimit && bulkStatus.rpdLimit >= 10000 
                  ? "Privacy- & AVG-waarborg (Pay-As-You-Go Zakelijk)" 
                  : "Privacy- & AVG-waarborg (Gratis Gemini 2.5 Flash Quotum)"}
              </span>
              <p className="text-blue-800/90 dark:text-blue-300/90 text-[11px]">
                {bulkStatus.rpdLimit && bulkStatus.rpdLimit >= 10000
                  ? "In Pay-As-You-Go modus worden prompts niet gebruikt voor modeltraining door Google. Voor maximale AVG- en Wob/Woo-conformiteit worden alle privacygevoelige gegevens (BSN, persoonsnamen, IBAN, contactgegevens) alsnog vooraf automatisch geanonimiseerd en gemaskeerd vóór verzending naar het taalmodel."
                  : "Bij het gratis abonnement mag Google prompts gebruiken om AI-modellen te verbeteren. Daarom worden alle privacygevoelige gegevens (BSN, persoonsnamen, IBAN, contactgegevens en vertrouwelijke passages) vooraf automatisch geanonimiseerd en gemaskeerd vóór verzending naar het taalmodel."}
              </p>
            </div>
          </div>

          {/* Prominent Rate-Limit Pause Banner with Live Countdown */}
          {bulkStatus.isPaused && (
            <div className="bg-amber-500/10 border-2 border-amber-500/40 text-amber-950 dark:text-amber-100 p-4 rounded-2xl flex items-start gap-3.5 shadow-xs animate-in fade-in duration-300">
              <div className="p-2.5 bg-amber-500/20 text-amber-700 dark:text-amber-300 rounded-xl shrink-0 mt-0.5">
                <Clock className="w-5 h-5 animate-spin" />
              </div>
              <div className="space-y-1.5 text-xs flex-1">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="font-bold text-sm text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                    <PauseCircle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    Gemini API Quotum Pauze (429 RESOURCE_EXHAUSTED / {bulkStatus.ratePerMinute || 60} RPM)
                  </span>
                  {bulkStatus.pauseRemainingSeconds !== undefined && bulkStatus.pauseRemainingSeconds > 0 && (
                    <span className="px-2.5 py-1 rounded-lg bg-amber-200/90 dark:bg-amber-950 text-amber-950 dark:text-amber-100 font-mono font-bold text-xs tracking-wider border border-amber-400/50 shadow-2xs">
                      Hervatting in {bulkStatus.pauseRemainingSeconds}s
                    </span>
                  )}
                </div>
                <p className="text-amber-800 dark:text-amber-300 leading-relaxed text-xs">
                  {bulkStatus.pauseReason || `De Gemini API heeft de ${bulkStatus.ratePerMinute || 60} RPM limiet bereikt. Het proces pauzeert en hervat automatisch zodra het venster vrij is. De data wordt niet overgeslagen.`}
                </p>
                {bulkStatus.pauseResumesAt && (
                  <div className="flex items-center gap-3 text-[11px] text-amber-700 dark:text-amber-400 font-mono pt-1.5 border-t border-amber-500/20">
                    <span>Verwachte hervatting: <strong>{bulkStatus.pauseResumesAt}</strong></span>
                    <span>•</span>
                    <span className="truncate max-w-[280px]">In de AI-wachtrij: <strong>{bulkStatus.activeFile}</strong></span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Counts Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-muted/30 p-3 rounded-2xl border border-border">
            <div className="text-center p-2">
              <span className="block text-[11px] text-muted-foreground font-medium">Voortgang</span>
              <span className="text-lg font-bold text-foreground">
                {bulkStatus.processed} <span className="text-xs text-muted-foreground">/ {bulkStatus.total}</span>
              </span>
            </div>
            <div className="text-center p-2 border-l border-border">
              <span className="block text-[11px] text-muted-foreground font-medium">Nieuw Ingedeeld</span>
              <span className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                {bulkStatus.newlyClassified}
              </span>
            </div>
            <div className="text-center p-2 border-l border-border">
              <span className="block text-[11px] text-muted-foreground font-medium">
                {bulkStatus.rpdLimit && bulkStatus.rpdLimit >= 10000 ? "Dagquotum (Pay-As-You-Go)" : "Dagquotum (250 RPD)"}
              </span>
              <span className="text-base font-bold text-foreground">
                {bulkStatus.dailyRequestsUsed ?? 0} <span className="text-xs text-muted-foreground font-normal">/ {bulkStatus.rpdLimit && bulkStatus.rpdLimit >= 10000 ? "Onbeperkt" : (bulkStatus.rpdLimit || 250)}</span>
              </span>
            </div>
            <div className="text-center p-2 border-l border-border">
              <span className="block text-[11px] text-muted-foreground font-medium">Status</span>
              <span className="text-sm font-bold flex items-center justify-center gap-1.5 mt-1">
                {bulkStatus.isPaused ? (
                  <>
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-ping inline-block" />
                    <span className="text-amber-600 dark:text-amber-400 font-bold">
                      Pauze ({bulkStatus.pauseRemainingSeconds !== undefined ? `${bulkStatus.pauseRemainingSeconds}s` : "60s"})
                    </span>
                  </>
                ) : bulkStatus.isRunning ? (
                  <>
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse inline-block" />
                    <span className="text-emerald-600 dark:text-emerald-400">Bezig...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 inline-block" />
                    <span className="text-foreground">Klaar</span>
                  </>
                )}
              </span>
            </div>
          </div>

          {/* Progress Bar */}
          {bulkStatus.total > 0 && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-semibold text-muted-foreground px-1">
                <span className="truncate max-w-[70%]">
                  {bulkStatus.isPaused 
                    ? `⏸️ Gepauzeerd voor: ${bulkStatus.activeFile} (wachten op quotum)`
                    : bulkStatus.activeFile 
                    ? `Verwerkt nu: ${bulkStatus.activeFile}` 
                    : "Bestanden verwerkt"}
                </span>
                <span>
                  {bulkStatus.total > 0 ? (function() {
                    const pct = (bulkStatus.processed / bulkStatus.total) * 100;
                    if (pct === 0) return "0%";
                    if (pct === 100) return "100%";
                    return pct.toFixed(1) + "%";
                  })() : "0%"}
                </span>
              </div>
              <div className="w-full bg-muted rounded-full h-2.5 overflow-hidden border border-border">
                <div 
                  className={`h-2.5 rounded-full transition-all duration-300 ${bulkStatus.isPaused ? "bg-amber-500 animate-pulse" : "bg-emerald-600"}`}
                  style={{ width: `${(bulkStatus.processed / bulkStatus.total) * 100}%` }}
                />
              </div>
            </div>
          )}

          {/* Realtime Terminal Log with Copy Feature */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-muted-foreground flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 bg-foreground rounded-full" />
                Activiteitenlog & Gemini API Output (Realtime)
              </span>
              {bulkStatus.logs && bulkStatus.logs.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const textToCopy = bulkStatus.logs.join("\n");
                    navigator.clipboard.writeText(textToCopy);
                    setCopiedAllLogs(true);
                    toast.success("Volledige activiteitenlog gekopieerd naar klembord!");
                    setTimeout(() => setCopiedAllLogs(false), 2000);
                  }}
                  className="h-6 px-2.5 text-[10px] font-semibold rounded-lg text-muted-foreground hover:text-foreground"
                  title="Kopieer alle logregels inclusief Gemini-output naar het klembord om hier in de chat te plakken"
                >
                  {copiedAllLogs ? (
                    <>
                      <Check className="w-3 h-3 mr-1 text-emerald-500" />
                      Gekopieerd!
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3 mr-1" />
                      Kopieer Log voor Prompt-Beoordeling
                    </>
                  )}
                </Button>
              )}
            </div>
            <div className="bg-neutral-900 text-neutral-100 font-mono text-[11px] p-4 rounded-xl h-48 overflow-y-auto space-y-1 border border-neutral-800 shadow-inner scrollbar-thin scrollbar-thumb-neutral-800">
              {bulkStatus.logs && bulkStatus.logs.length > 0 ? (
                bulkStatus.logs.map((log, index) => (
                  <div key={index} className="leading-relaxed whitespace-pre-wrap select-text selection:bg-emerald-600/50">
                    {log}
                  </div>
                ))
              ) : (
                <div className="text-neutral-500 italic">Nog geen logs beschikbaar...</div>
              )}
              {/* Scroll anchor */}
              <div ref={(el) => el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })} />
            </div>
          </div>

          {/* Detailed Gemini Output Cards & Inspector for Prompt Review */}
          {bulkStatus.lastResults && bulkStatus.lastResults.length > 0 && (
            <div className="space-y-3 pt-2 border-t border-border">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    Gemini Output Inspectie ({bulkStatus.lastResults.length} recentste resultaten)
                  </h4>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Controleer of de Gemini API goed heeft gepakt. Kopieer de output en plak hem in de chat voor beoordeling.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const allOutputs = bulkStatus.lastResults?.map((r, i) => `=== DOCUMENT ${i + 1}: ${r.filename} (${r.modelUsed}) ===\nIndeling: ${r.dossier} / ${r.subdossier}\nRaw Gemini Output:\n${r.originalRawResponse}`).join("\n\n") || "";
                    navigator.clipboard.writeText(allOutputs);
                    toast.success("Alle geclassificeerde Gemini resultaten gekopieerd!");
                  }}
                  className="h-6 px-2.5 text-[10px] font-semibold rounded-lg"
                >
                  <Copy className="w-3 h-3 mr-1" />
                  Kopieer Alle {bulkStatus.lastResults.length} Gemini Resultaten
                </Button>
              </div>

              <div className="space-y-2 max-h-60 overflow-y-auto pr-1 scrollbar-thin">
                {bulkStatus.lastResults.map((result, idx) => (
                  <div 
                    key={idx} 
                    className="p-3 bg-muted/40 rounded-xl border border-border text-xs space-y-1.5 transition-colors hover:border-emerald-500/40"
                  >
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-2 max-w-[75%]">
                        <span className="font-bold text-foreground truncate" title={result.filename}>
                          {result.filename}
                        </span>
                        <span className={`px-2 py-0.2 rounded-md text-[10px] font-mono font-bold ${result.source === 'gemini' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'}`}>
                          {result.source === 'gemini' ? 'Gemini API Actief' : 'Heuristisch'}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          navigator.clipboard.writeText(result.originalRawResponse);
                          setCopiedIndex(idx);
                          toast.success(`Gemini output voor ${result.filename} gekopieerd!`);
                          setTimeout(() => setCopiedIndex(null), 2000);
                        }}
                        className="h-6 px-2 text-[10px] font-medium"
                      >
                        {copiedIndex === idx ? (
                          <>
                            <Check className="w-3 h-3 mr-1 text-emerald-500" />
                            Gekopieerd
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3 mr-1" />
                            Kopieer JSON
                          </>
                        )}
                      </Button>
                    </div>

                    <div className="flex items-center flex-wrap gap-2 text-[11px] text-muted-foreground">
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                        {result.dossier}
                      </span>
                      <span>➔</span>
                      <span className="font-medium text-foreground">
                        {result.subdossier || "Geen subdossier"}
                      </span>
                      {result.wijk_of_kern && (
                        <>
                          <span>•</span>
                          <span>Kern: <strong>{result.wijk_of_kern}</strong></span>
                        </>
                      )}
                    </div>

                    <details className="mt-1">
                      <summary className="text-[10px] font-mono font-bold text-primary cursor-pointer hover:underline select-none">
                        Bekijk Ruwe Gemini Output (JSON)
                      </summary>
                      <pre className="mt-1.5 p-2 rounded-lg bg-neutral-900 text-neutral-200 text-[10px] font-mono overflow-x-auto whitespace-pre-wrap select-text">
                        {result.originalRawResponse}
                      </pre>
                    </details>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      
      {/* KPI Stats Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="p-4 rounded-2xl bg-card border border-border shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground mb-1">
            <span className="text-xs font-semibold">Totaal Dossiers</span>
            <Layers className="w-4 h-4 text-accent" />
          </div>
          <div className="text-2xl font-bold text-foreground">
            {stats.totalDossiers}
          </div>
          <span className="text-[11px] text-muted-foreground">
            Gedefinieerde hoofddossiers
          </span>
        </div>

        <div className="p-4 rounded-2xl bg-card border border-border shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground mb-1">
            <span className="text-xs font-semibold">Totaal Subdossiers</span>
            <FolderTree className="w-4 h-4 text-amber-500" />
          </div>
          <div className="text-2xl font-bold text-foreground">
            {stats.totalSubdossiers ?? 0}
          </div>
          <span className="text-[11px] text-muted-foreground">
            Deeldossiers & beleidsthema's
          </span>
        </div>

        <div className="p-4 rounded-2xl bg-card border border-border shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground mb-1">
            <span className="text-xs font-semibold">Gekoppelde Raadsstukken</span>
            <FileText className="w-4 h-4 text-blue-500" />
          </div>
          <div className="text-2xl font-bold text-foreground">
            {stats.totalDocuments.toLocaleString('nl-NL')}
          </div>
          <div className="flex items-center justify-between mt-0.5">
            <span className="text-[11px] text-muted-foreground">
              Stukken in metadatagraaf
            </span>
            {isAdmin && stats.totalDocuments > stats.totalUploadedFiles && (
              <button
                onClick={() => setIsMissingFilesModalOpen(true)}
                className="text-[10px] font-bold text-amber-600 dark:text-amber-400 hover:underline flex items-center gap-1 cursor-pointer"
                title="Klik om ontbrekende bestanden te exporteren"
              >
                <AlertTriangle className="w-3 h-3 text-amber-500" />
                {stats.totalDocuments - stats.totalUploadedFiles} ontbreken
              </button>
            )}
          </div>
        </div>

        {/* Goed Verwerkt (Geclassificeerd) */}
        <div className="p-4 rounded-2xl bg-emerald-500/10 border-2 border-emerald-500/30 dark:bg-emerald-950/30 shadow-xs">
          <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-300 mb-1">
            <span className="text-xs font-bold">Goed Verwerkt</span>
            <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="text-2xl font-extrabold text-emerald-700 dark:text-emerald-300 flex items-baseline gap-1.5">
            <span>{(stats.classifiedSuccessCount || 0).toLocaleString('nl-NL')}</span>
            <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
              {stats.totalDocuments > 0 
                ? (function() {
                    const pct = ((stats.classifiedSuccessCount || 0) / stats.totalDocuments) * 100;
                    if (pct === 0) return "0%";
                    if (pct < 1) return pct.toFixed(2) + "%";
                    return pct.toFixed(1) + "%";
                  })()
                : "0%"}
            </span>
          </div>
          <div className="flex items-center justify-between mt-0.5">
            <span className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80 font-medium flex items-center gap-1">
              <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              Taxonomie compleet
            </span>
            {(stats.unclassifiedFailCount || 0) > 0 && (
              <span className="text-[10px] font-bold text-amber-700 dark:text-amber-400 bg-amber-500/20 px-1.5 py-0.2 rounded-md">
                {stats.unclassifiedFailCount} in DLQ
              </span>
            )}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-card border border-border shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground mb-1">
            <span className="text-xs font-semibold">PDF's Live op Server</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
            {stats.totalUploadedFiles.toLocaleString('nl-NL')}
          </div>
          <div className="flex items-center justify-between mt-0.5">
            <span className="text-[11px] text-muted-foreground">
              Fysiek aanwezig op schijf
            </span>
            {isAdmin && stats.totalDocuments > stats.totalUploadedFiles && (
              <button
                onClick={() => setIsMissingFilesModalOpen(true)}
                className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 hover:underline"
              >
                Exporteer audit
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Opgenomen documenten via scraping per bestuurslaag */}
      {(() => {
        const sb = stats.sourceBreakdown;
        const gemCount = sb?.gemeente?.dossiersCount ?? filesystemScan?.rootCount ?? 0;
        const gemScrapedDocs = sb?.gemeente?.scrapedDocsCount ?? 0;
        const gemScrapedTopics = sb?.gemeente?.scrapedTopicsCount ?? 0;
        const gemDisk = sb?.gemeente?.filesOnDisk ?? filesystemScan?.rootCount ?? 0;

        const activeProvDiskFallback =
          party.provinceProvider === "drenthe_go"
            ? filesystemScan?.drentheCount ?? 0
            : filesystemScan?.overijsselCount ?? 0;
        const provSaved = sb?.provincie?.savedCount ?? activeProvDiskFallback;
        const provScanned = sb?.provincie?.scannedCount ?? provSaved;
        const provDisk = sb?.provincie?.filesOnDisk ?? activeProvDiskFallback;
        const activeProvName = party.provinceName || (party.provinceProvider === "drenthe_go" ? "Drenthe" : "Overijssel");
        const activeProvSourceLabel = party.provinceProvider === "drenthe_go" ? "Drents Parlement" : "OpenRaadsinformatie";
        const activeCouncilSystemLabel = party.councilProvider === "notubiz" ? "NotuBiz-stukken" : "iBabs-stukken";

        const wsSaved = sb?.waterschap?.savedCount ?? filesystemScan?.waterschapCount ?? 0;
        const wsScanned = sb?.waterschap?.scannedCount ?? wsSaved;
        const wsDisk = sb?.waterschap?.filesOnDisk ?? filesystemScan?.waterschapCount ?? 0;

        return (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Opgenomen documenten via scraping (per bestuurslaag)
              </h3>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {/* Gemeente */}
              <div className="p-4 rounded-2xl bg-card border border-border shadow-xs flex flex-col justify-between gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-muted-foreground">
                    Gemeente {party.municipalityName || "Steenwijkerland"}
                  </span>
                  <Landmark className="w-4 h-4 text-accent shrink-0" />
                </div>
                <div className="flex items-baseline gap-2">
                  <span className="text-2xl font-bold text-foreground">
                    {gemCount.toLocaleString("nl-NL")}
                  </span>
                  <span className="text-[11px] font-medium text-muted-foreground">
                    opgenomen stukken
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>
                    {gemScrapedDocs.toLocaleString("nl-NL")} {activeCouncilSystemLabel} ({gemScrapedTopics} agendapunten) · {gemDisk.toLocaleString("nl-NL")} PDF's lokaal
                  </span>
                  {isCouncilOrAdmin && (
                    <button
                      type="button"
                      onClick={() =>
                        setSearchParams((prev) => {
                          const next = new URLSearchParams(prev);
                          next.set("tab", "agenda");
                          return next;
                        })
                      }
                      className="text-accent hover:underline font-semibold shrink-0 cursor-pointer"
                    >
                      Agenda
                    </button>
                  )}
                </div>
              </div>

              {/* Provincie */}
              <div className="p-4 rounded-2xl bg-card border border-border shadow-xs flex flex-col justify-between gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-muted-foreground">
                    Provincie {activeProvName}
                  </span>
                  <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                </div>
                <div className="flex items-baseline gap-2">
                  <span className="text-2xl font-bold text-foreground">
                    {provSaved.toLocaleString("nl-NL")}
                  </span>
                  <span className="text-[11px] font-medium text-muted-foreground">
                    opgenomen stukken
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>
                    {provDisk.toLocaleString("nl-NL")} PDF's lokaal · {provScanned.toLocaleString("nl-NL")} gescand ({activeProvSourceLabel})
                  </span>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() =>
                        setSearchParams((prev) => {
                          const next = new URLSearchParams(prev);
                          next.set("tab", "overijssel");
                          return next;
                        })
                      }
                      className="text-emerald-600 dark:text-emerald-400 hover:underline font-semibold shrink-0 cursor-pointer"
                    >
                      Beheer
                    </button>
                  )}
                </div>
              </div>

              {/* Waterschap Drents Overijsselse Delta */}
              <div className="p-4 rounded-2xl bg-card border border-border shadow-xs flex flex-col justify-between gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-muted-foreground">
                    Waterschap (WDODelta)
                  </span>
                  <Waves className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                </div>
                <div className="flex items-baseline gap-2">
                  <span className="text-2xl font-bold text-foreground">
                    {wsSaved.toLocaleString("nl-NL")}
                  </span>
                  <span className="text-[11px] font-medium text-muted-foreground">
                    opgenomen stukken
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>
                    {wsDisk.toLocaleString("nl-NL")} PDF's lokaal · {wsScanned.toLocaleString("nl-NL")} gescand (NotuBiz)
                  </span>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() =>
                        setSearchParams((prev) => {
                          const next = new URLSearchParams(prev);
                          next.set("tab", "waterschap");
                          return next;
                        })
                      }
                      className="text-blue-600 dark:text-blue-400 hover:underline font-semibold shrink-0 cursor-pointer"
                    >
                      Beheer
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Missing Files Reconciliation Banner (Alleen zichtbaar voor beheerders/admins) */}
      {isAdmin && stats.totalDocuments > stats.totalUploadedFiles && (
        <div className="p-4 rounded-2xl bg-amber-500/10 border-2 border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs animate-fade-in">
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/40 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400" />
            </div>
            <div>
              <div className="text-xs sm:text-sm font-bold text-foreground flex items-center gap-2">
                <span className="text-amber-700 dark:text-amber-400">
                  {stats.totalDocuments - stats.totalUploadedFiles} raadsstukken gekoppeld zonder fysiek PDF-bestand
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                  Audit vereist
                </span>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5 max-w-2xl">
                Er zijn {stats.totalDocuments} stukken gekoppeld in de metadata graaf, maar slechts {stats.totalUploadedFiles} bestanden aanwezig op de server. Download een Excel (CSV) export om exact te zien welke bestandsnamen ontbreken.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            <Button
              size="sm"
              onClick={() => setIsMissingFilesModalOpen(true)}
              className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold h-9 rounded-xl shadow-xs"
              id="btn-open-missing-files-modal"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 mr-1.5" />
              Exporteer Ontbrekende Bestanden ({stats.totalDocuments - stats.totalUploadedFiles})
            </Button>
          </div>
        </div>
      )}

      {/* 1. Favorites Carousel (positioned directly above the search bar as requested) */}
      <FavoritesCarousel
        key={`fav-carousel-${favoritesRefresh}`}
        onOpenDocument={handleOpenDocument}
        onSelectDossier={handleSelectDossier}
      />

      {/* 2. MeiliSearch & Advanced Filters Bar */}
      <MeiliSearchBar
        filters={searchFilters}
        categories={categories}
        onFilterChange={handleFilterChange}
        onChange={handleFilterChange}
        onResetFilters={handleResetSearch}
        onReset={handleResetSearch}
        onRefreshAll={() => {
          fetchDossiers();
          fetchFavorites();
        }}
        isSearching={searchLoading}
        searchStats={
          searchResponse
            ? {
                tookMs: searchResponse.tookMs,
                totalHits: searchResponse.totalHits,
                documentsCount: searchResponse.totalDocuments ?? searchResponse.documents?.length ?? 0,
                dossiersCount: searchResponse.totalDossiers ?? searchResponse.dossiers?.length ?? 0,
              }
            : undefined
        }
      />

      {/* 3. Search Results OR Standard Dossier Grid */}
      {isSearchActive ? (
        <SearchResultsView
          response={searchResponse}
          isLoading={searchLoading}
          query={searchFilters.query}
          favoritesSet={favoritesSet}
          onOpenDocument={handleOpenDocument}
          onSelectDossier={handleSelectDossier}
          onToggleFavorite={handleToggleFavorite}
          onClearSearch={handleResetSearch}
        />
      ) : (
        <>
          {/* Controls Bar for Dossier Grid: Counts, Sorting & Page Size */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-2xl bg-card border border-border/80 shadow-xs text-xs mb-4">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold text-foreground">
                {totalCount} dossiers
              </span>
              <span className="text-muted-foreground/60">•</span>
              <span className="text-muted-foreground">
                Toont {(page - 1) * pageSize + 1} t/m {Math.min(page * pageSize, totalCount)}
              </span>
            </div>

            <div className="flex items-center gap-2.5 flex-wrap self-end sm:self-auto">
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground text-[11px]">Sorteer:</span>
                <select
                  id="select-dossiers-sort"
                  value={sortBy}
                  onChange={(e) => {
                    setSortBy(e.target.value as SortByOption);
                    setPage(1);
                  }}
                  className="h-8 px-2.5 rounded-xl bg-background border border-border text-foreground text-xs font-medium focus:outline-hidden focus:ring-1 focus:ring-accent cursor-pointer"
                >
                  <option value="az">Titel (A tot Z)</option>
                  <option value="za">Titel (Z tot A)</option>
                  <option value="date_desc">Datum (Nieuw naar oud)</option>
                  <option value="date_asc">Datum (Oud naar nieuw)</option>
                </select>
              </div>

              <div className="flex items-center gap-1 bg-muted/50 p-0.5 rounded-xl border border-border/60">
                <span className="text-[11px] text-muted-foreground pl-2 pr-1">Per pagina:</span>
                {([10, 20, 50] as PageSizeOption[]).map((size) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => {
                      setPageSize(size);
                      setPage(1);
                    }}
                    className={`h-7 px-2.5 rounded-lg text-xs font-bold transition-all ${
                      pageSize === size
                        ? "bg-accent text-accent-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground hover:bg-background/80"
                    }`}
                    title={`Toon ${size} dossiers per pagina`}
                  >
                    {size}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Dossier Tiles Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 py-8">
          {[...Array(6)].map((_, i) => (
            <div
              key={i}
              className="bg-card border border-border rounded-3xl h-80 animate-pulse"
            />
          ))}
        </div>
      ) : dossiers.length === 0 ? (
        <div className="p-12 text-center bg-card border border-border rounded-3xl my-6">
          <Layers className="w-12 h-12 text-muted-foreground mx-auto mb-3 opacity-50" />
          <h3 className="text-base font-bold text-foreground mb-1">Geen dossiers gevonden</h3>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto mb-4">
            Geen dossiers die voldoen aan uw zoekopdracht of filter. Probeer een andere term of maak een nieuw dossier aan.
          </p>
          <Button
            onClick={() => {
              setSearch("");
              setSelectedCategory("all");
              setHasFilesOnly(false);
            }}
            variant="outline"
            size="sm"
            className="rounded-xl text-xs"
          >
            Filters wissen
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {dossiers.map((dossier) => (
            <div
              key={dossier.id}
              id={`dossier-card-${dossier.slug}`}
              onClick={() => handleSelectDossier(dossier.slug)}
              className="group bg-card border border-border rounded-3xl overflow-hidden hover:border-accent/50 hover:shadow-md transition-all duration-200 flex flex-col justify-between cursor-pointer"
            >
              <div>
                {/* Thumbnail Header */}
                <div className="relative h-44 w-full bg-muted overflow-hidden">
                  <img
                    src={dossier.thumbnail}
                    alt={dossier.title}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    loading="lazy"
                    onError={(e) => {
                      (e.target as HTMLImageElement).src =
                        "https://images.unsplash.com/photo-1541872703-74c5e44368f9?w=800&auto=format&fit=crop&q=80";
                    }}
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />

                  {/* Badges on image */}
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-black/60 text-white backdrop-blur-xs border border-white/20">
                      {dossier.category}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {dossier.wijkNaam && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-accent/90 text-accent-foreground flex items-center gap-1 shadow-xs">
                          <MapPin className="w-2.5 h-2.5" />
                          {dossier.wijkNaam}
                        </span>
                      )}
                      {dossier.isCustom && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-accent text-accent-foreground shadow-xs">
                          Aangemaakt
                        </span>
                      )}
                      {isCouncilOrAdmin && (
                        <button
                          type="button"
                          title="Dossier bewerken"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingDossier(dossier);
                            setIsEditDossierOpen(true);
                          }}
                          className="p-1.5 rounded-full bg-black/60 text-white hover:bg-accent hover:text-accent-foreground backdrop-blur-xs border border-white/20 transition-all opacity-80 group-hover:opacity-100"
                        >
                          <Edit3 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between text-white text-xs">
                    <div className="flex items-center gap-2 font-medium drop-shadow-xs">
                      <span className="flex items-center gap-1">
                        <FileText className="w-3.5 h-3.5" />
                        {dossier.documentCount} {dossier.documentCount === 1 ? "stuk" : "stukken"}
                      </span>
                      {dossier.subdossierCount ? (
                        <span className="flex items-center gap-1 text-[11px] bg-black/40 px-1.5 py-0.5 rounded backdrop-blur-xs text-white/90">
                          <FolderTree className="w-3 h-3 text-accent" />
                          {dossier.subdossierCount} subdossiers
                        </span>
                      ) : null}
                    </div>
                    {dossier.uploadedCount > 0 ? (
                      <span className="flex items-center gap-1 font-semibold text-emerald-300 drop-shadow-xs text-[11px]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {dossier.uploadedCount} PDF's live
                      </span>
                    ) : (
                      <span className="text-[11px] text-white/70">
                        In afwachting van upload
                      </span>
                    )}
                  </div>
                </div>

                {/* Card Body */}
                <div className="p-5">
                  {dossier.dateRange?.start && (
                    <div className="flex items-center gap-1 text-[11px] text-muted-foreground mb-1.5 font-medium">
                      <Calendar className="w-3 h-3" />
                      {dossier.dateRange.start} {dossier.dateRange.end && `– ${dossier.dateRange.end}`}
                    </div>
                  )}

                  <h3 className="font-bold text-foreground text-base group-hover:text-accent transition-colors line-clamp-2 leading-snug mb-2">
                    {dossier.title}
                  </h3>

                  <p className="text-xs text-muted-foreground line-clamp-3 leading-relaxed mb-4">
                    {dossier.description}
                  </p>

                  {/* Tags */}
                  {dossier.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {dossier.tags.slice(0, 3).map((tag, i) => (
                        <span
                          key={i}
                          className="px-2 py-0.5 rounded-md text-[10px] bg-muted text-muted-foreground border border-border"
                        >
                          #{tag}
                        </span>
                      ))}
                      {dossier.tags.length > 3 && (
                        <span className="text-[10px] text-muted-foreground self-center">
                          +{dossier.tags.length - 3}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Card Footer */}
              <div className="px-5 py-3 border-t border-border bg-muted/20 flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingDossier(dossier);
                    setIsEditDossierOpen(true);
                  }}
                  className="text-[11px] text-muted-foreground hover:text-accent font-medium flex items-center gap-1 transition-colors"
                >
                  <FolderEdit className="w-3.5 h-3.5" />
                  Bewerken
                </button>
                <span className="text-accent font-semibold flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                  Open dossier
                  <ArrowRight className="w-3.5 h-3.5" />
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination Controls */}
      {totalPages > 1 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-border text-xs text-muted-foreground">
          <div>
            Toont {(page - 1) * pageSize + 1} t/m {Math.min(page * pageSize, totalCount)} van de {totalCount} dossiers
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              id="btn-pagination-prev"
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="h-8 px-2.5 text-xs rounded-xl"
            >
              <ChevronLeft className="w-3.5 h-3.5 mr-1" />
              Vorige
            </Button>

            {/* Page number buttons */}
            <div className="flex items-center gap-1">
              {[...Array(totalPages)].map((_, i) => {
                const pNum = i + 1;
                // Show first, last, and window around current page
                if (
                  pNum === 1 ||
                  pNum === totalPages ||
                  (pNum >= page - 2 && pNum <= page + 2)
                ) {
                  return (
                    <button
                      key={pNum}
                      onClick={() => setPage(pNum)}
                      className={`h-8 w-8 rounded-xl text-xs font-semibold transition-colors ${
                        page === pNum
                          ? "bg-accent text-accent-foreground"
                          : "text-muted-foreground hover:text-foreground hover:bg-muted"
                      }`}
                    >
                      {pNum}
                    </button>
                  );
                }
                if (pNum === page - 3 || pNum === page + 3) {
                  return <span key={pNum} className="px-1 text-muted-foreground">...</span>;
                }
                return null;
              })}
            </div>

            <Button
              id="btn-pagination-next"
              variant="outline"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="h-8 px-2.5 text-xs rounded-xl"
            >
              Volgende
              <ChevronRight className="w-3.5 h-3.5 ml-1" />
            </Button>
          </div>
        </div>
      )}
        </>
      )}

      {/* Document Viewer Modal */}
      <DossierDocumentViewer
        document={activeViewerDoc}
        isOpen={isViewerOpen}
        onClose={() => {
          setIsViewerOpen(false);
          setActiveViewerDoc(null);
        }}
      />

      {/* Bulk Upload Modal */}
      <DossierBulkUploadModal
        isOpen={isBulkUploadOpen}
        onClose={() => setIsBulkUploadOpen(false)}
        onUploadSuccess={() => {
          fetchDossiers();
        }}
      />

      {/* Missing Files Export & Audit Modal */}
      <MissingFilesExportModal
        isOpen={isMissingFilesModalOpen}
        onClose={() => setIsMissingFilesModalOpen(false)}
        onOpenBulkUpload={() => setIsBulkUploadOpen(true)}
        onRepairCompleted={() => {
          fetchDossiers();
          fetchFilesystemScanStatus();
        }}
      />

      {/* Create Dossier Modal */}
      <CreateDossierModal
        isOpen={isCreateDossierOpen}
        onClose={() => setIsCreateDossierOpen(false)}
        onCreated={(newDossier) => {
          fetchDossiers();
          setActiveDossierSlug(newDossier.slug);
        }}
      />

      {/* Edit Dossier Modal */}
      <EditDossierModal
        isOpen={isEditDossierOpen}
        dossier={editingDossier}
        onClose={() => {
          setIsEditDossierOpen(false);
          setEditingDossier(null);
        }}
        onUpdated={() => {
          fetchDossiers();
        }}
        onDeleted={() => {
          fetchDossiers();
        }}
      />

      {/* Uitvoeringslog Synchroniseren Modal */}
      {isImportLogOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-150">
          <div className="bg-card border border-border rounded-2xl shadow-2xl max-w-2xl w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-blue-500" />
                <h3 className="text-base font-semibold text-foreground">
                  Uitvoeringslog Importeren & Synchroniseren
                </h3>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setIsImportLogOpen(false)}
                className="h-8 w-8 p-0 rounded-full"
              >
                ✕
              </Button>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              Heb je al een eerdere uitvoeringslog (zoals <code className="text-foreground bg-muted px-1.5 py-0.5 rounded font-mono text-[11px]">herstructurering_uitvoeringslog_*.txt</code>)?
              Upload het bestand of plak de tekst hieronder. Het systeem leest alle <code className="text-foreground bg-muted px-1.5 py-0.5 rounded font-mono text-[11px]">[GEMINI OUTPUT ...]</code> blokken uit, saneert wijk-toewijzingen (geen generiek 'Steenwijk') en actualiseert de master metadata direct zonder extra API-calls of wachttijden.
            </p>

            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
                <label className="text-xs font-semibold text-foreground cursor-pointer">
                  <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-blue-500/40 bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-xs font-semibold text-blue-700 dark:text-blue-300 shadow-2xs transition-colors">
                    <Upload className="w-3.5 h-3.5" />
                    Kies .txt / .log bestand van schijf
                  </span>
                  <input
                    type="file"
                    accept=".txt,.log"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setSelectedLogFile(file);
                      if (file.size < 1024 * 1024) {
                        const reader = new FileReader();
                        reader.onload = (event) => {
                          const content = event.target?.result;
                          if (typeof content === "string") {
                            setImportLogText(content);
                          }
                        };
                        reader.readAsText(file);
                      } else {
                        setImportLogText("");
                      }
                      toast.success(`Logbestand geselecteerd: ${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} MB)`);
                    }}
                  />
                </label>
                {selectedLogFile && (
                  <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-500/30 px-2.5 py-1.5 rounded-lg">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>
                      <strong>{selectedLogFile.name}</strong> ({(selectedLogFile.size / (1024 * 1024)).toFixed(2)} MB) klaar voor directe verwerking
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedLogFile(null);
                        setImportLogText("");
                      }}
                      className="ml-1 text-muted-foreground hover:text-foreground text-xs"
                      title="Verwijder selectie"
                    >
                      ✕
                    </button>
                  </div>
                )}
                {!selectedLogFile && importLogText && (
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                    ✓ {importLogText.length.toLocaleString()} tekens handmatig ingevoerd
                  </span>
                )}
              </div>

              <textarea
                value={importLogText}
                onChange={(e) => {
                  setImportLogText(e.target.value);
                  if (selectedLogFile) setSelectedLogFile(null);
                }}
                placeholder={selectedLogFile ? `Bestand ${selectedLogFile.name} wordt direct geüpload. Je hoeft hier niets meer in te plakken.` : "Of plak hier de inhoud van het uitvoeringslogbestand..."}
                rows={selectedLogFile ? 4 : 8}
                disabled={!!selectedLogFile}
                className="w-full text-xs font-mono p-3 bg-muted/40 border border-border rounded-xl focus:outline-hidden focus:ring-1 focus:ring-primary resize-y disabled:opacity-60"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setIsImportLogOpen(false);
                  setSelectedLogFile(null);
                  setImportLogText("");
                }}
                disabled={isImportingLog}
              >
                Annuleren
              </Button>
              <Button
                size="sm"
                onClick={handleImportLog}
                disabled={isImportingLog || (!selectedLogFile && !importLogText.trim())}
                className="bg-blue-600 hover:bg-blue-700 text-white font-medium"
              >
                {isImportingLog ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                    Synchroniseren...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                    Log Verwerken & Synchroniseren
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
