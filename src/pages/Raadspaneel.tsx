import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Navigate, Link, useSearchParams, useParams } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { usePartySettings } from "@/context/PartySettingsContext";
import { DossierOverview } from "@/components/council/DossierOverview";
import { SharedEnvironmentHub } from "@/components/council/SharedEnvironmentHub";
import { MotieRadarPanel } from "@/components/council/MotieRadarPanel";
import {
  FileText,
  Calendar,
  UserCheck,
  CheckCircle2,
  Circle,
  MessageSquare,
  RefreshCw,
  Search,
  Filter,
  ExternalLink,
  Shield,
  Eye,
  Trash2,
  Send,
  Sparkles,
  Archive,
  ChevronRight,
  Clock,
  Layers,
  FileCheck,
  AlertCircle,
  Download,
  X,
  Plus,
  RotateCcw,
  PauseCircle,
  AlertTriangle,
  FolderArchive,
  ThumbsUp,
  ThumbsDown,
  Scale,
  BookOpen,
  Building2,
  Waves,
  FileQuestion,
  Loader2,
  FileSearch,
  Check,
  UserPlus,
  ShieldCheck,
  Upload,
  ChevronDown,
  ChevronUp,
  Users,
  Share2,
  Radar,
} from "lucide-react";
import { safeLocalStorage, safeSessionStorage } from "@/lib/safeStorage";
import { indexedDbStorage } from "@/lib/indexedDbStorage";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  CouncilAgendaTopic,
  CouncilDocument,
  CouncilTopicNote,
  CouncilMeetingScrapeSummary,
  CouncilStructuredContribution,
} from "@/types/council";
import { StructuredContributionModal } from "@/components/council/StructuredContributionModal";
import { SupportDossierPanel } from "@/components/SupportDossierPanel";
import { TopicAmendmentScannerPanel } from "@/components/council/TopicAmendmentScannerPanel";
import { SecureDocumentViewer } from "@/components/SecureDocumentViewer";
import { TopicStandpuntenSection } from "@/components/council/TopicStandpuntenSection";
import { OverijsselNotubizManager } from "@/components/council/OverijsselNotubizManager";
import { WaterschapManager } from "@/components/council/WaterschapManager";
import { VragenFormulatorWizard } from "@/components/council/VragenFormulatorWizard";
import { ToezeggingenManager } from "@/components/council/ToezeggingenManager";
import { MemberDocument } from "@/types/document";
import { CouncilResearchManager } from "@/components/council/CouncilResearchManager";
import { matchOtherPartiesForDocument } from "@/lib/standpuntMatcher";
import type { OtherPartyManifesto } from "@/data/otherPartiesPrograms";
import { isDefaultOslParty } from "@/context/PartySettingsContext";


const PROCEDURAL_KEYWORDS = [
  "opening",
  "sluiting",
  "agenda",
  "spreekrecht",
  "vragen",
  "besluitenlijst",
  "notulen",
  "mededelingen",
  "beediging",
  "beëdiging",
  "installatie",
  "afscheid",
  "toezegging",
  "advies van de commissie",
  "besluit",
  "pauze",
  "schorsing",
  "hervatting",
  "rondvraag",
  "insprekers",
  "onderwerp",
  "vragenhalfuur",
  "vragenhalfuurtje",
  "vragenkwartier",
];

const SECTION_HEADER_PATTERNS = [
  "oordeelvorming - hamerstukken",
  "oordeelvorming - bespreekstukken",
  "beeldvorming - bespreekstukken",
  "beeldvorming - hamerstukken",
  "besluitvorming - hamerstukken",
  "besluitvorming - bespreekstukken",
  "hamerstukken",
  "bespreekstukken",
  "politieke markt",
  "raadsvergadering",
  "gemeenteraad",
  "raadsbijeenkomst",
  "presidium",
  "commissie",
  "informatief",
  "informatieve bijeenkomst",
  "algemeen",
];

function isSectionHeader(rawTitle: string): boolean {
  if (!rawTitle) return true;
  const clean = rawTitle.toLowerCase().replace(/^\d+[.\s-]+/, "").replace(/\s+/g, " ").trim();
  return SECTION_HEADER_PATTERNS.some((h) => clean === h);
}

function isProceduralTopic(rawTitle: string): boolean {
  if (!rawTitle) return true;
  const clean = rawTitle.toLowerCase().replace(/^\d+[.\s-]+/, "").replace(/\s+/g, " ").trim();
  
  if (
    clean === "opening" ||
    clean.startsWith("opening en") ||
    clean.startsWith("opening van") ||
    clean === "sluiting" ||
    clean.startsWith("sluiting van") ||
    clean === "vaststelling agenda" ||
    clean === "vaststellen agenda" ||
    clean === "vaststelling van de agenda" ||
    clean === "vaststellen van de agenda" ||
    clean === "spreekrecht" ||
    clean.startsWith("spreekrecht voor") ||
    clean.startsWith("spreekrecht burgers") ||
    clean === "rondvraag" ||
    clean === "vragenhalfuur" ||
    clean === "vragenhalfuurtje" ||
    clean === "vragenkwartier" ||
    clean.startsWith("gelegenheid om vragen") ||
    clean.startsWith("gelegenheid tot het stellen van vragen") ||
    clean.startsWith("vaststelling besluitenlijst") ||
    clean.startsWith("vaststellen besluitenlijst") ||
    clean.startsWith("vaststelling van de besluitenlijst") ||
    clean.startsWith("vaststellen van de besluitenlijst") ||
    clean.startsWith("vaststelling notulen") ||
    clean.startsWith("vaststellen notulen") ||
    clean === "pauze" ||
    clean === "schorsing" ||
    clean === "hervatting" ||
    clean === "mededelingen" ||
    clean === "ingekomen stukken en mededelingen" ||
    clean === "beediging" ||
    clean === "beëdiging" ||
    clean === "installatie" ||
    clean === "afscheid"
  ) {
    return true;
  }
  return false;
}

function isRawDocumentFileName(rawTitle: string): boolean {
  if (!rawTitle) return true;
  const clean = rawTitle.toLowerCase().trim();
  if (/\d+\s*(kb|mb|gb)$/i.test(clean)) return true;
  if (/\.(pdf|docx|xlsx)$/i.test(clean)) return true;
  if (clean.includes("- raadsvoorstel") || clean.includes("- besluitenlijst") || clean.includes("- adviesnota")) return true;
  if (/^zienswijze\s+\d+/i.test(clean) || /^nieuw\s*-\s*/i.test(clean) || /^bijlage\s+\d+/i.test(clean)) return true;
  return false;
}

function isInvalidOrJunkTopic(rawTitle: string): boolean {
  if (!rawTitle) return true;
  const tLower = rawTitle.toLowerCase().trim();
  if (tLower.startsWith("http://") || tLower.startsWith("https://")) return true;
  if (tLower.includes("de voorzitter sluit") || tLower.includes("de voorzitter opent") || tLower.includes("de voorzitter vermeld") || tLower.includes("zegt toe") || tLower.includes("toezegging")) {
    return true;
  }
  const JUNK = [
    "welkom",
    "vergaderingen",
    "overzichten",
    "wie is wie",
    "uw invloed",
    "veel gestelde vragen",
    "de griffie",
    "ibabs vergadermanagement",
    "bijlagen",
    "inloggen",
    "cookie",
    "cookies",
    "zoek",
    "zoeken",
    "privacy",
    "contact",
  ];
  if (JUNK.includes(tLower)) return true;
  if (/^(dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|maandag)\s+\d{1,2}\s+[a-z]+\s+\d{4}$/i.test(rawTitle)) return true;
  if (isSectionHeader(rawTitle)) return true;
  if (isProceduralTopic(rawTitle)) return true;
  if (isRawDocumentFileName(rawTitle)) return true;
  return false;
}

export default function Raadspaneel() {
  const { user, token, isAuthenticated } = useAuth();
  const { settings: party } = usePartySettings();
  const councilSourceLabel = party.councilProvider === "notubiz" ? "NotuBiz" : "iBabs";
  const { slug } = useParams<{ slug?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();

  const isAdmin = Boolean(user && user.role === "admin");

  const isCouncilOrAdmin = Boolean(
    user && (
      user.role === "admin" || 
      user.role === "key-user" || 
      user.role === "raadslid" || 
      user.role === "fractielid" || 
      user.role === "voorzitter" || 
      user.role === "bestuur" || 
      user.role === "secretaris" || 
      user.role === "penningmeester"
    )
  );

  const isKeyUserOrAdmin = Boolean(
    user && (
      user.role === "admin" ||
      user.role === "key-user" ||
      user.role === "voorzitter"
    )
  );

  // Dynamic council scope based on active provider (preserves "steenwijkerland" cache keys for iBabs OSL)
  const isNotubizProvider = party.councilProvider === "notubiz";
  const activeMunicipality = isNotubizProvider
    ? `notubiz_${(party.notubizOrganisationId || party.municipalityName || "hoogeveen")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")}`
    : "steenwijkerland";
  const activePortalUrl = isNotubizProvider
    ? party.notubizPortalUrl || "https://hoogeveen.raadsinformatie.nl"
    : "https://steenwijkerland.bestuurlijkeinformatie.nl";

  const resolveClientDocUrl = useCallback(
    (doc: any, topic?: CouncilAgendaTopic | null): string => {
      const rawUrl = doc?.url || doc?.bestand_url || doc?.fileUrl || "";
      let effectiveUrl = rawUrl && rawUrl !== "undefined" && rawUrl !== "null" ? String(rawUrl).trim() : "";
      const isNb =
        isNotubizProvider ||
        topic?.source === "notubiz" ||
        String(topic?.id || "").startsWith("notubiz-") ||
        String(doc?.id || "").startsWith("nbdoc-");

      if (effectiveUrl.startsWith("/")) {
        if (effectiveUrl.startsWith("/uploads/") || effectiveUrl.startsWith("/public/")) {
          return effectiveUrl;
        }
        if (!isNb) {
          effectiveUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl${effectiveUrl}`;
        }
      }
      if (!effectiveUrl && doc?.id) {
        const idStr = String(doc.id);
        if (isNb) {
          const numericId = idStr.replace(/^nbdoc-/, "");
          if (/^\d+$/.test(numericId)) {
            effectiveUrl = `https://api.notubiz.nl/document/${numericId}/1`;
          }
        } else {
          effectiveUrl = `https://steenwijkerland.bestuurlijkeinformatie.nl/Document/LoadAgendaItemDocument/${idStr}`;
        }
      }
      return effectiveUrl;
    },
    [isNotubizProvider]
  );

  const initialDossierSlug = slug || searchParams.get("dossier") || null;
  const tabParam = searchParams.get("tab");
  type PanelTabType = "dossiers" | "agenda" | "motie-radar" | "gedeelde-omgeving" | "toezeggingen" | "vragenformulator" | "overijssel" | "waterschap" | "onderzoeken" | "approvals";

  const activePanelTab: PanelTabType =
    tabParam === "approvals" && isKeyUserOrAdmin
      ? "approvals"
      : tabParam === "motie-radar" && isCouncilOrAdmin
      ? "motie-radar"
      : (tabParam === "gedeelde-omgeving" || tabParam === "deelpunt") && isCouncilOrAdmin
      ? "gedeelde-omgeving"
      : tabParam === "toezeggingen" && isCouncilOrAdmin
      ? "toezeggingen"
      : tabParam === "onderzoeken" && isCouncilOrAdmin
      ? "onderzoeken"
      : tabParam === "vragenformulator" && isCouncilOrAdmin
      ? "vragenformulator"
      : tabParam === "waterschap" && isAdmin
      ? "waterschap"
      : tabParam === "overijssel" && isAdmin
      ? "overijssel"
      : tabParam === "agenda" && isCouncilOrAdmin
      ? "agenda"
      : "dossiers";

  const [selectedSharedMotionId, setSelectedSharedMotionId] = useState<string | null>(
    () => searchParams.get("motion") || null
  );
  const [selectedRadarClusterId, setSelectedRadarClusterId] = useState<string | null>(null);

  const setActivePanelTab = (tab: PanelTabType) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("tab", tab);
      const currentTopic = searchParams.get("topic") || localStorage.getItem(`osl_last_selected_topic_id_${activeMunicipality}`) || localStorage.getItem(`lva_last_selected_topic_id_${activeMunicipality}`);
      if (tab === "agenda" && currentTopic) {
        next.set("topic", currentTopic);
      }
      if (tab !== "gedeelde-omgeving") {
        next.delete("motion");
      }
      return next;
    }, { preventScrollReset: true });
  };

  const [topics, setTopics] = useState<CouncilAgendaTopic[]>(() => {
    try {
      const cached =
        safeSessionStorage.getItem(`osl_cached_topics_${activeMunicipality}`) ||
        safeLocalStorage.getItem(`osl_cached_topics_${activeMunicipality}`) ||
        safeSessionStorage.getItem(`lva_cached_topics_${activeMunicipality}`) ||
        safeLocalStorage.getItem(`lva_cached_topics_${activeMunicipality}`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore storage error
    }
    return [];
  });
  const [summary, setSummary] = useState<CouncilMeetingScrapeSummary | null>(() => {
    try {
      const cached =
        safeSessionStorage.getItem(`osl_cached_summary_${activeMunicipality}`) ||
        safeLocalStorage.getItem(`osl_cached_summary_${activeMunicipality}`) ||
        safeSessionStorage.getItem(`lva_cached_summary_${activeMunicipality}`) ||
        safeLocalStorage.getItem(`lva_cached_summary_${activeMunicipality}`);
      if (cached) return JSON.parse(cached);
    } catch {
      // ignore storage error
    }
    return null;
  });
  const [councilMembers, setCouncilMembers] = useState<{ id: string; username: string; fullName: string; role?: string; municipality?: string }[]>(() => {
    try {
      const cached =
        safeSessionStorage.getItem(`osl_cached_members_${activeMunicipality}`) ||
        safeLocalStorage.getItem(`osl_cached_members_${activeMunicipality}`) ||
        safeSessionStorage.getItem(`lva_cached_members_${activeMunicipality}`) ||
        safeLocalStorage.getItem(`lva_cached_members_${activeMunicipality}`);
      if (cached) return JSON.parse(cached);
    } catch {
      // ignore storage error
    }
    return [];
  });
  const inFlightTopicRequests = useRef<Set<string>>(new Set());

  // Asynchronous hydration from IndexedDB (scoped per active provider/municipality)
  useEffect(() => {
    let isMounted = true;
    setTopics([]);
    (async () => {
      try {
        const idbTopics =
          (await indexedDbStorage.getItem<CouncilAgendaTopic[]>(`osl_idb_topics_${activeMunicipality}`)) ||
          (!isNotubizProvider
            ? await indexedDbStorage.getItem<CouncilAgendaTopic[]>(`lva_idb_topics_${activeMunicipality}`)
            : null);
        if (isMounted && Array.isArray(idbTopics) && idbTopics.length > 0) {
          setTopics((prev) => (prev.length === 0 ? idbTopics : prev));
        }
        const idbMembers =
          (await indexedDbStorage.getItem<any[]>(`osl_idb_members_${activeMunicipality}`)) ||
          (!isNotubizProvider
            ? await indexedDbStorage.getItem<any[]>(`lva_idb_members_${activeMunicipality}`)
            : null);
        if (isMounted && Array.isArray(idbMembers) && idbMembers.length > 0) {
          setCouncilMembers((prev) => (prev.length === 0 ? idbMembers : prev));
        }
        const idbSummary =
          (await indexedDbStorage.getItem<CouncilMeetingScrapeSummary>(`osl_idb_summary_${activeMunicipality}`)) ||
          (!isNotubizProvider
            ? await indexedDbStorage.getItem<CouncilMeetingScrapeSummary>(`lva_idb_summary_${activeMunicipality}`)
            : null);
        if (isMounted && idbSummary) {
          setSummary(idbSummary);
        }
      } catch {
        // ignore hydration error
      }
    })();
    return () => {
      isMounted = false;
    };
  }, [activeMunicipality, isNotubizProvider]);
  const [loading, setLoading] = useState(true);
  const [isScraping, setIsScraping] = useState(false);
  const [isBulkDownloading, setIsBulkDownloading] = useState(false);
  const [isDiffChecking, setIsDiffChecking] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isDismissingAllDiffs, setIsDismissingAllDiffs] = useState(false);
  const [dismissingTopicId, setDismissingTopicId] = useState<string | null>(null);

  // Key-User & Admin Pending Users State
  const [pendingUsers, setPendingUsers] = useState<any[]>([]);
  const [loadingPendingUsers, setLoadingPendingUsers] = useState(false);
  const [activeJobs, setActiveJobs] = useState<any[]>([]);

  // Intelligent Adaptive Polling for background jobs
  useEffect(() => {
    if (!token || !isCouncilOrAdmin) return;

    let isMounted = true;
    let timerId: NodeJS.Timeout;

    const fetchJobs = async () => {
      let hasActive = isScraping || isBulkDownloading;
      try {
        const res = await fetch("/api/admin/jobs?limit=5", {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok && isMounted) {
          const data = await res.json();
          const runningOrPending = (data.jobs || []).filter((j: any) => {
            const isRunning = j.status === "running" || j.status === "pending";
            if (!isRunning) return false;
            return j.type?.includes("IBABS");
          });
          setActiveJobs(runningOrPending);
          if (runningOrPending.length > 0) {
            hasActive = true;
          }
        }
      } catch {
        // ignore transient network errors
      }

      if (isMounted) {
        // Adaptive polling interval: 3000ms if active jobs or user-initiated action, 20000ms (20s) when idle
        const nextInterval = hasActive ? 3000 : 20000;
        timerId = setTimeout(fetchJobs, nextInterval);
      }
    };

    fetchJobs();
    return () => {
      isMounted = false;
      clearTimeout(timerId);
    };
  }, [token, isCouncilOrAdmin, activeMunicipality, isScraping, isBulkDownloading]);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("oordeelvorming"); // "all" | "oordeelvorming" | "mine" | "unassigned" | "archived"
  const [meetingDateFilter, setMeetingDateFilter] = useState<string>("all");
  const [standpuntFilter, setStandpuntFilter] = useState<"all" | "negatief" | "positief" | "genuanceerd">("all");

  // Summary statistics for party standpoints across active topics
  const standpuntStats = useMemo(() => {
    let negatief = 0;
    let positief = 0;
    let genuanceerd = 0;
    topics.forEach((t) => {
      if (t.isArchived) return;
      if ((t.standpuntSummary?.negatiefCount || 0) > 0 || (t.matchedStandpunten && t.matchedStandpunten.some((m) => m.stance === "negatief"))) {
        negatief++;
      }
      if ((t.standpuntSummary?.positiefCount || 0) > 0 || (t.matchedStandpunten && t.matchedStandpunten.some((m) => m.stance === "positief"))) {
        positief++;
      }
      if ((t.standpuntSummary?.genuanceerdCount || 0) > 0 || (t.matchedStandpunten && t.matchedStandpunten.some((m) => m.stance === "genuanceerd"))) {
        genuanceerd++;
      }
    });
    return { negatief, positief, genuanceerd };
  }, [topics]);

  // Document modal viewer
  const [activeDoc, setActiveDoc] = useState<{ doc: CouncilDocument; topic: CouncilAgendaTopic } | null>(null);
  const [modalNoteText, setModalNoteText] = useState("");
  const [submittingModalNote, setSubmittingModalNote] = useState(false);
  const [showModalNotes, setShowModalNotes] = useState(true);
  const [isIframeLoading, setIsIframeLoading] = useState(true);
  const [iframeLoadError, setIframeLoadError] = useState(false);
  const [expandedDocParties, setExpandedDocParties] = useState<Record<string, boolean>>({});
  const [configuredOtherParties, setConfiguredOtherParties] = useState<OtherPartyManifesto[] | undefined>(undefined);
  const isDefaultOsl = isDefaultOslParty(party);

  useEffect(() => {
    if (!token) return;
    let active = true;
    fetch("/api/party-settings/other-parties", {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data || !Array.isArray(data.manifestos)) return;
        setConfiguredOtherParties(data.manifestos);
      })
      .catch(() => {
        // Fallback to topic.otherPartiesStances from API
      });
    return () => {
      active = false;
    };
  }, [token, party.partyName, party.municipalityName, party.updatedAt]);

  useEffect(() => {
    if (activeDoc) {
      setIsIframeLoading(true);
      setIframeLoadError(false);
    }
  }, [activeDoc?.doc?.id]);

  // Contributions state (Politieke Markt & Raadsvergadering)
  const [isPolitiekeMarktModalOpen, setIsPolitiekeMarktModalOpen] = useState(false);
  const [politiekeMarktText, setPolitiekeMarktText] = useState("");
  const [isRaadsvergaderingModalOpen, setIsRaadsvergaderingModalOpen] = useState(false);
  const [raadsvergaderingText, setRaadsvergaderingText] = useState("");
  const [isSavingContribution, setIsSavingContribution] = useState(false);

  // Council Vault & Git Immunity State
  const [isVaultModalOpen, setIsVaultModalOpen] = useState(false);
  const [isSyncingVault, setIsSyncingVault] = useState(false);
  const [isExportingVault, setIsExportingVault] = useState(false);
  const [isImportingVault, setIsImportingVault] = useState(false);

  // Active topic for note dialog or details - strictly scoped per municipality
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(() => {
    try {
      const fromUrl = searchParams.get("topic");
      if (fromUrl) return fromUrl;
      const fromStorage =
        localStorage.getItem(`osl_last_selected_topic_id_${activeMunicipality}`) ||
        localStorage.getItem(`lva_last_selected_topic_id_${activeMunicipality}`);
      if (fromStorage) return fromStorage;
    } catch (_e) {
      // ignore
    }
    return null;
  });

  const handleSelectTopic = useCallback((topicId: string) => {
    setSelectedTopicId(topicId);
    try {
      localStorage.setItem(`osl_last_selected_topic_id_${activeMunicipality}`, topicId);
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set("topic", topicId);
        return next;
      }, { preventScrollReset: true });
    } catch (_e) {
      // ignore
    }
    if (typeof window !== "undefined" && window.innerWidth >= 1024) {
      window.requestAnimationFrame(() => {
        const detailEl = document.getElementById("agenda-topic-detail-section");
        if (detailEl) {
          const rect = detailEl.getBoundingClientRect();
          if (rect.top > window.innerHeight * 0.65) {
            detailEl.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }
      });
    }
  }, [setSearchParams, activeMunicipality]);

  // Single Source of Truth: update any topic in the authoritative topics array and sync IndexedDB & activeDoc immediately
  const updateTopic = useCallback((updatedTopic: CouncilAgendaTopic) => {
    setTopics((prev) => {
      const next = prev.map((t) => (t.id === updatedTopic.id ? { ...t, ...updatedTopic } : t));
      indexedDbStorage.setItem(`osl_idb_topics_${activeMunicipality}`, next);
      try {
        safeSessionStorage.setItem(`osl_cached_topics_${activeMunicipality}`, JSON.stringify(next));
      } catch {
        // ignore storage error
      }
      return next;
    });

    // If activeDoc modal is currently open and viewing this topic, sync activeDoc immediately!
    setActiveDoc((currentActive) => {
      if (!currentActive || String(currentActive.topic.id) !== String(updatedTopic.id)) {
        return currentActive;
      }
      const syncedDoc =
        (updatedTopic.documents || []).find((d: any) => String(d.id) === String(currentActive.doc.id)) ||
        currentActive.doc;
      return {
        doc: syncedDoc,
        topic: updatedTopic,
      };
    });

    // Mirror to persistent browser vault cache if it has user contributions or is parked
    if (updatedTopic.isParked || updatedTopic.bijdragePolitiekeMarkt || updatedTopic.bijdrageRaadsvergadering || (updatedTopic.notes && updatedTopic.notes.length > 0) || updatedTopic.assignedTo) {
      try {
        const raw =
          localStorage.getItem("osl_council_vault_contributions") ||
          localStorage.getItem("lva_council_vault_contributions") ||
          "[]";
        const list = JSON.parse(raw);
        const map = new Map(list.map((item: any) => [item.topicId, item]));
        map.set(updatedTopic.id, {
          topicId: updatedTopic.id,
          topicTitle: updatedTopic.title,
          meetingDate: updatedTopic.meetingDate,
          municipality: updatedTopic.municipality,
          bijdragePolitiekeMarkt: updatedTopic.bijdragePolitiekeMarkt,
          bijdrageRaadsvergadering: updatedTopic.bijdrageRaadsvergadering,
          isParked: updatedTopic.isParked,
          parkedReason: updatedTopic.parkedReason,
          parkedAt: updatedTopic.parkedAt,
          parkedBy: updatedTopic.parkedBy,
          notes: updatedTopic.notes,
          assignedTo: updatedTopic.assignedTo,
          assignedName: updatedTopic.assignedName,
          category: updatedTopic.category,
          status: updatedTopic.status,
          updatedAt: new Date().toISOString()
        });
        localStorage.setItem("osl_council_vault_contributions", JSON.stringify(Array.from(map.values())));
      } catch (_e) {
        // ignore
      }
    }
  }, [activeMunicipality]);

  const updateSingleTopic = updateTopic;

  // Auto-sync client-side vault with server (guarantees survival across git pulls / container rebuilds)
  const syncLocalVaultWithServer = useCallback(async (serverTopics: CouncilAgendaTopic[]) => {
    if (!token || !Array.isArray(serverTopics) || serverTopics.length === 0) return;

    try {
      const legacyRaw = localStorage.getItem("lva_council_vault_contributions");
      const oslRaw = localStorage.getItem("osl_council_vault_contributions");
      let cachedVault: any[] = [];
      for (const rawCandidate of [legacyRaw, oslRaw]) {
        if (rawCandidate) {
          try {
            const parsed = JSON.parse(rawCandidate);
            if (Array.isArray(parsed)) cachedVault = [...cachedVault, ...parsed];
          } catch {
            // ignore malformed vault JSON
          }
        }
      }

      // Check if any cached items are missing from server
      const missingOnServer = cachedVault.filter((cached) => {
        if (!cached || !cached.topicId) return false;
        const sTopic = serverTopics.find((t) => t.id === cached.topicId);
        if (!sTopic) return true;
        if (cached.bijdragePolitiekeMarkt && !sTopic.bijdragePolitiekeMarkt) return true;
        if (cached.bijdrageRaadsvergadering && !sTopic.bijdrageRaadsvergadering) return true;
        if (cached.isParked && !sTopic.isParked) return true;
        if ((cached.notes?.length || 0) > (sTopic.notes?.length || 0)) return true;
        return false;
      });

      if (missingOnServer.length > 0) {
        console.log(`[RAADSKLUIS] 🛡️ ${missingOnServer.length} bijdrage(n) ontbreken op de server (mogelijk na git pull). Automatisch herstellen...`);
        const res = await fetch("/api/council/contributions/sync-from-client", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ contributions: cachedVault })
        });
        const data = await res.json();
        if (data.success && data.importedCount > 0) {
          toast.success(`🛡️ Auto-Recovery: ${data.importedCount} bijdrage(n) en geparkeerde stukken automatisch hersteld na git pull!`);
          fetchCouncilData(true);
        }
      }

      // Update local cache with current server state
      const currentServerContribs = serverTopics
        .filter((t) => Boolean(t.isParked || t.bijdragePolitiekeMarkt || t.bijdrageRaadsvergadering || (t.notes && t.notes.length > 0) || t.assignedTo))
        .map((t) => ({
          topicId: t.id,
          topicTitle: t.title,
          meetingDate: t.meetingDate,
          municipality: t.municipality,
          bijdragePolitiekeMarkt: t.bijdragePolitiekeMarkt,
          bijdrageRaadsvergadering: t.bijdrageRaadsvergadering,
          isParked: t.isParked,
          parkedReason: t.parkedReason,
          parkedAt: t.parkedAt,
          parkedBy: t.parkedBy,
          notes: t.notes,
          assignedTo: t.assignedTo,
          assignedName: t.assignedName,
          category: t.category,
          status: t.status,
          updatedAt: new Date().toISOString()
        }));

      const mergedMap = new Map();
      for (const item of cachedVault) {
        if (item?.topicId) mergedMap.set(item.topicId, item);
      }
      for (const item of currentServerContribs) {
        if (item?.topicId) mergedMap.set(item.topicId, item);
      }
      localStorage.setItem("osl_council_vault_contributions", JSON.stringify(Array.from(mergedMap.values())));
    } catch (vaultErr) {
      console.warn("[RAADSKLUIS AUTO-SYNC FOUT]:", vaultErr);
    }
  }, [token]);

  // Export full JSON vault download
  const handleExportVaultJson = async () => {
    if (!token) return;
    setIsExportingVault(true);
    try {
      const res = await fetch("/api/council/contributions/export", {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error("Fout bij ophalen kluisbestand");
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `raadspaneel-bijdragen-kluis-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      toast.success("🛡️ Kluisbestand succesvol gedownload!");
    } catch (err: any) {
      toast.error(err.message || "Fout bij downloaden van kluisbestand");
    } finally {
      setIsExportingVault(false);
    }
  };

  // Import JSON vault backup
  const handleImportVaultJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !token) return;
    setIsImportingVault(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) throw new Error("Ongeldig kluisbestand: verwacht een JSON-lijst met bijdragen.");
      const res = await fetch("/api/council/contributions/sync-from-client", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ contributions: parsed })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Fout bij importeren");
      toast.success(data.message || `Succesvol ${data.importedCount} bijdragen hersteld!`);
      fetchCouncilData(true);
    } catch (err: any) {
      toast.error(err.message || "Fout bij importeren van kluisbestand");
    } finally {
      setIsImportingVault(false);
      e.target.value = "";
    }
  };

  // Force manual sync
  const handleForceSyncVault = async () => {
    if (!token) return;
    setIsSyncingVault(true);
    try {
      const cachedVaultRaw =
        localStorage.getItem("osl_council_vault_contributions") ||
        localStorage.getItem("lva_council_vault_contributions") ||
        "[]";
      const cachedVault = JSON.parse(cachedVaultRaw);
      const res = await fetch("/api/council/contributions/sync-from-client", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ contributions: cachedVault })
      });
      const data = await res.json();
      toast.success(data.message || "Kluis succesvol gesynchroniseerd met de server.");
      fetchCouncilData(true);
    } catch (err: any) {
      toast.error(err.message || "Fout bij synchroniseren");
    } finally {
      setIsSyncingVault(false);
    }
  };

  const [newNoteText, setNewNoteText] = useState("");
  const [submittingNote, setSubmittingNote] = useState(false);
  const [noteTargetDocId, setNoteTargetDocId] = useState<string | null>(null);

  // Secure Document Viewer for click-to-verify
  const [secureViewerDoc, setSecureViewerDoc] = useState<MemberDocument | null>(null);
  const [secureViewerPage, setSecureViewerPage] = useState<number>(1);

  // Park topic modal state
  const [isParkModalOpen, setIsParkModalOpen] = useState(false);
  const [parkTargetTopic, setParkTargetTopic] = useState<CouncilAgendaTopic | null>(null);
  const [parkReason, setParkReason] = useState("");
  const [isParking, setIsParking] = useState(false);


  // Safe JSON parser for API responses to prevent HTML syntax errors and raw doctype dumps
  const parseApiResponse = async (res: Response) => {
    const text = await res.text();
    const trimmed = text.trim();
    const isHtml = trimmed.startsWith("<") || res.headers.get("content-type")?.includes("text/html");

    if (isHtml) {
      if (res.status === 504 || res.status === 502) {
        throw new Error("De externe gemeenteserver reageerde te traag (timeout). Probeer het over een momentje nogmaals.");
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error("Uw inlogsessie is verlopen of niet geldig. Log opnieuw in.");
      }
      if (res.status === 404) {
        throw new Error("De opgevraagde gegevens zijn niet gevonden op de server.");
      }
      throw new Error("SERVER_WARMING_UP");
    }

    try {
      return JSON.parse(text);
    } catch (_err) {
      if (res.status === 504 || res.status === 502) {
        throw new Error("De externe gemeenteserver reageerde te traag (timeout). Probeer het over een momentje nogmaals.");
      }
      throw new Error(`Serverfout (${res.status}): Ongeldig antwoord van de server.`);
    }
  };

  const fetchCouncilMembersOnly = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`/api/council/members?municipality=${activeMunicipality}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.members) && data.members.length > 0) {
          setCouncilMembers(data.members);
          indexedDbStorage.setItem(`osl_idb_members_${activeMunicipality}`, data.members);
          try {
            safeSessionStorage.setItem(`osl_cached_members_${activeMunicipality}`, JSON.stringify(data.members));
          } catch {
            // ignore cache write error
          }
        }
      }
    } catch {
      // ignore silent fetch error
    }
  }, [token, activeMunicipality]);

  const fetchCouncilData = useCallback(async (quiet = false, retryCount = 0) => {
    if (!token) return;
    if (!quiet && retryCount === 0) setLoading(true);
    let isRetrying = false;
    try {
      const res = await fetch(`/api/council/topics?municipality=${activeMunicipality}&portal=${activeMunicipality}`, {
        signal: AbortSignal.timeout(45000),
        headers: {
          Authorization: `Bearer ${token}`,
          "x-portal-tenant": activeMunicipality,
          "x-municipality": activeMunicipality,
        },
      });
      const data = await parseApiResponse(res);
      if (!res.ok) {
        throw new Error(data.error || "Kon raadsstukken niet ophalen");
      }
      // Server strictly scopes topics to the active council provider (iBabs or NotuBiz)
      const scopedTopics: CouncilAgendaTopic[] = Array.isArray(data.topics) ? data.topics : [];
      setTopics(scopedTopics);
      indexedDbStorage.setItem(`osl_idb_topics_${activeMunicipality}`, scopedTopics);
      if (scopedTopics.length > 0) {
        syncLocalVaultWithServer(scopedTopics);
      }
      try {
        safeSessionStorage.setItem(`osl_cached_topics_${activeMunicipality}`, JSON.stringify(scopedTopics));
      } catch {
        // ignore cache write error
      }

      if (data.summary) {
        setSummary(data.summary);
        indexedDbStorage.setItem(`osl_idb_summary_${activeMunicipality}`, data.summary);
        try {
          safeSessionStorage.setItem(`osl_cached_summary_${activeMunicipality}`, JSON.stringify(data.summary));
        } catch {
          // ignore cache write error
        }
      }

      const rawMembers = Array.isArray(data.councilMembers) ? data.councilMembers : [];
      if (rawMembers.length > 0) {
        setCouncilMembers(rawMembers);
        indexedDbStorage.setItem(`osl_idb_members_${activeMunicipality}`, rawMembers);
        try {
          safeSessionStorage.setItem(`osl_cached_members_${activeMunicipality}`, JSON.stringify(rawMembers));
        } catch {
          // ignore cache write error
        }
      }
      
      // Auto-select topic: preserve current selection if valid for this municipality, or fallback to first bespreekstuk
      if (scopedTopics.length > 0) {
        const preferredId =
          selectedTopicId ||
          searchParams.get("topic") ||
          localStorage.getItem(`osl_last_selected_topic_id_${activeMunicipality}`) ||
          localStorage.getItem(`lva_last_selected_topic_id_${activeMunicipality}`);
        const foundPreferred = preferredId ? scopedTopics.find((t: CouncilAgendaTopic) => t.id === preferredId) : null;

        if (foundPreferred) {
          setSelectedTopicId(foundPreferred.id);
        } else {
          const firstBespreek = scopedTopics.find((t: CouncilAgendaTopic) => !t.isArchived && !t.isParked && t.category?.includes("Oordeelvorming"));
          const fallback = firstBespreek ? firstBespreek.id : scopedTopics[0].id;
          setSelectedTopicId(fallback);
        }
      } else {
        setSelectedTopicId(null);
      }
    } catch (err: any) {
      if (retryCount < 3 && (err?.message?.includes("SERVER_WARMING_UP") || err?.message?.includes("initialiseren") || err?.message?.includes("herstarten"))) {
        isRetrying = true;
        setTimeout(() => {
          fetchCouncilData(true, retryCount + 1);
        }, 1200);
        return;
      }
      console.error(err);
      // Preserve cached data from IndexedDB / Storage if network times out or server is temporarily unreachable
      try {
        const cachedIdbTopics =
          (await indexedDbStorage.getItem<CouncilAgendaTopic[]>(`osl_idb_topics_${activeMunicipality}`)) ||
          (await indexedDbStorage.getItem<CouncilAgendaTopic[]>(`lva_idb_topics_${activeMunicipality}`));
        if (Array.isArray(cachedIdbTopics) && cachedIdbTopics.length > 0) {
          setTopics((prev) => (prev.length === 0 ? cachedIdbTopics : prev));
        } else {
          const cachedT =
            safeSessionStorage.getItem(`osl_cached_topics_${activeMunicipality}`) ||
            safeLocalStorage.getItem(`osl_cached_topics_${activeMunicipality}`) ||
            safeSessionStorage.getItem(`lva_cached_topics_${activeMunicipality}`) ||
            safeLocalStorage.getItem(`lva_cached_topics_${activeMunicipality}`);
          if (cachedT) {
            const parsedT = JSON.parse(cachedT);
            if (Array.isArray(parsedT) && parsedT.length > 0) {
              setTopics((prev) => (prev.length === 0 ? parsedT : prev));
            }
          }
        }

        const cachedIdbSummary =
          (await indexedDbStorage.getItem<CouncilMeetingScrapeSummary>(`osl_idb_summary_${activeMunicipality}`)) ||
          (await indexedDbStorage.getItem<CouncilMeetingScrapeSummary>(`lva_idb_summary_${activeMunicipality}`));
        if (cachedIdbSummary) {
          setSummary((prev) => prev || cachedIdbSummary);
        } else {
          const cachedS =
            safeSessionStorage.getItem(`osl_cached_summary_${activeMunicipality}`) ||
            safeLocalStorage.getItem(`osl_cached_summary_${activeMunicipality}`) ||
            safeSessionStorage.getItem(`lva_cached_summary_${activeMunicipality}`) ||
            safeLocalStorage.getItem(`lva_cached_summary_${activeMunicipality}`);
          if (cachedS) {
            const parsedS = JSON.parse(cachedS);
            if (parsedS) setSummary((prev) => prev || parsedS);
          }
        }

        const cachedIdbMembers =
          (await indexedDbStorage.getItem<any[]>(`osl_idb_members_${activeMunicipality}`)) ||
          (await indexedDbStorage.getItem<any[]>(`lva_idb_members_${activeMunicipality}`));
        if (Array.isArray(cachedIdbMembers) && cachedIdbMembers.length > 0) {
          setCouncilMembers((prev) => (prev.length === 0 ? cachedIdbMembers : prev));
        } else {
          const cachedM =
            safeSessionStorage.getItem(`osl_cached_members_${activeMunicipality}`) ||
            safeLocalStorage.getItem(`osl_cached_members_${activeMunicipality}`) ||
            safeSessionStorage.getItem(`lva_cached_members_${activeMunicipality}`) ||
            safeLocalStorage.getItem(`lva_cached_members_${activeMunicipality}`);
          if (cachedM) {
            const parsedM = JSON.parse(cachedM);
            if (Array.isArray(parsedM) && parsedM.length > 0) {
              setCouncilMembers((prev) => (prev.length === 0 ? parsedM : prev));
            }
          }
        }
      } catch {
        // ignore cache fallback error
      }

      // If members are still missing after cache lookup, fetch them directly
      fetchCouncilMembersOnly();

      const isTimeout =
        err?.name === "AbortError" ||
        err?.name === "TimeoutError" ||
        String(err?.message || "").toLowerCase().includes("timeout") ||
        String(err?.message || "").toLowerCase().includes("signal time") ||
        String(err?.message || "").toLowerCase().includes("aborted");

      const friendlyMsg = err?.message === "SERVER_WARMING_UP"
        ? "De server is bezig met inladen. Vernieuw de pagina over enkele seconden."
        : isTimeout
        ? "De verbinding met de server duurde te lang. Gegevens uit het geheugen worden getoond."
        : err?.message || "Fout bij inladen";

      if (!quiet) {
        if (isTimeout) {
          toast.info(friendlyMsg);
        } else {
          toast.error(friendlyMsg);
        }
      }
    } finally {
      if (!isRetrying && !quiet) setLoading(false);
    }
  }, [token, activeMunicipality, fetchCouncilMembersOnly]);

  useEffect(() => {
    if (isAuthenticated && isCouncilOrAdmin) {
      fetchCouncilMembersOnly();
    }
  }, [isAuthenticated, isCouncilOrAdmin, activeMunicipality, fetchCouncilMembersOnly]);

  useEffect(() => {
    if (isAuthenticated && isCouncilOrAdmin) {
      fetchCouncilData();
    }
  }, [isAuthenticated, isCouncilOrAdmin, fetchCouncilData]);

  // Key-User & Admin: Fetch and manage pending portal registrations
  const fetchPendingUsers = useCallback(async () => {
    if (!token || !isKeyUserOrAdmin) return;
    try {
      setLoadingPendingUsers(true);
      const res = await fetch("/api/portal/pending-users", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setPendingUsers(Array.isArray(data) ? data : []);
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingPendingUsers(false);
    }
  }, [token, isKeyUserOrAdmin]);

  useEffect(() => {
    if (isAuthenticated && isKeyUserOrAdmin) {
      fetchPendingUsers();
    }
  }, [isAuthenticated, isKeyUserOrAdmin, fetchPendingUsers]);

  const handleApprovePortalUser = async (userId: string, name: string) => {
    try {
      const res = await fetch(`/api/portal/users/${userId}/approve`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        toast.error("Fout bij accepteren van gebruiker");
        return;
      }
      const data = await res.json();
      toast.success(data.message || `Gebruiker ${name} is succesvol geaccepteerd!`);
      setPendingUsers((prev) => prev.filter((u) => u.id !== userId));
    } catch {
      toast.error("Fout bij accepteren van gebruiker");
    }
  };

  const handleRejectPortalUser = async (userId: string, name: string) => {
    if (!window.confirm(`Weet u zeker dat u de aanmelding van ${name} wilt afwijzen?`)) return;
    try {
      const res = await fetch(`/api/portal/users/${userId}/reject`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        toast.error("Fout bij afwijzen");
        return;
      }
      toast.info(`Aanmelding van ${name} is afgewezen`);
      setPendingUsers((prev) => prev.filter((u) => u.id !== userId));
    } catch {
      toast.error("Fout bij afwijzen");
    }
  };

  // Trigger manual scrape
  const handleTriggerScrape = async () => {
    if (!token) return;
    setIsScraping(true);
    try {
      const res = await fetch("/api/council/scrape-now", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "x-portal-tenant": activeMunicipality,
          "x-municipality": activeMunicipality,
        },
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Scrapen mislukt");
      toast.success(data.message || "Agenda's en documenten succesvol gescraped!");
      await fetchCouncilData(true);
    } catch (err: any) {
      toast.error(err.message || "Fout bij scrapen");
    } finally {
      setIsScraping(false);
    }
  };

  const [isSyncingDossiers, setIsSyncingDossiers] = useState(false);

  // Trigger manual dossier synchronization
  const handleTriggerSyncDossiers = async () => {
    if (!token) return;
    setIsSyncingDossiers(true);
    try {
      const res = await fetch("/api/council/sync-dossiers", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "x-portal-tenant": activeMunicipality,
          "x-municipality": activeMunicipality,
        },
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Synchronisatie mislukt");
      toast.success(data.message || "Dossiers succesvol gesynchroniseerd!");
      await fetchCouncilData(true);
    } catch (err: any) {
      toast.error(err.message || "Fout bij synchroniseren van dossiers");
    } finally {
      setIsSyncingDossiers(false);
    }
  };

  // Trigger manual diff-check (Watchdog)
  const handleDiffCheckNow = async () => {
    if (!token) return;
    setIsDiffChecking(true);
    try {
      const res = await fetch("/api/council/diff-check-now", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "x-portal-tenant": activeMunicipality,
          "x-municipality": activeMunicipality,
        },
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Diff-check mislukt");

      if (data.topicsWithDumpsCount > 0) {
        toast.warning("Update(s) gedetecteerd!", {
          description: data.message,
        });
        setCategoryFilter("dumps");
      } else {
        toast.success(`${councilSourceLabel} Watchdog: Up-to-date`, {
          description: data.message,
        });
      }
      if (data.topics) setTopics(data.topics);
      if (data.summary) setSummary(data.summary);
    } catch (err: any) {
      toast.error(err.message || "Fout bij diff-check");
    } finally {
      setIsDiffChecking(false);
    }
  };

  // Dismiss diff alerts on a specific topic
  const handleDismissTopicDiff = async (topicId: string) => {
    const effectiveToken =
      token ||
      safeLocalStorage.getItem("auth_token") ||
      safeSessionStorage.getItem("auth_token");

    if (!effectiveToken) {
      toast.error("U bent niet ingelogd.");
      return;
    }

    setDismissingTopicId(topicId);

    // Optimistic UI update: immediately clear indicators on this topic
    setTopics((prev) =>
      prev.map((t) => {
        if (t.id !== topicId) return t;
        return {
          ...t,
          hasRecentDump: false,
          hasDocumentDiff: false,
          hasNewDocumentsSinceCompile: false,
          newDocumentsCountSinceCompile: 0,
          diffAlerts: Array.isArray(t.diffAlerts)
            ? t.diffAlerts.map((a) => ({ ...a, dismissed: true }))
            : [],
          documents: Array.isArray(t.documents)
            ? t.documents.map((d) => ({ ...d, isLateDump: false, isNewAfterCompile: false }))
            : [],
        };
      })
    );

    try {
      const res = await fetch(`/api/council/topics/${encodeURIComponent(topicId)}/dismiss-diff`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${effectiveToken}`,
        },
      });
      const data = await parseApiResponse(res);
      if (res.ok && data.topic) {
        setTopics((prev) => prev.map((t) => (t.id === topicId ? data.topic : t)));
        toast.success("Melding gemarkeerd als gecontroleerd");
      } else {
        throw new Error(data.error || "Kon melding niet markeren");
      }
    } catch (err: any) {
      console.error("[DISMISS TOPIC DIFF ERROR]", err);
      toast.error(err.message || "Kon melding niet markeren");
      fetchCouncilData(true);
    } finally {
      setDismissingTopicId(null);
    }
  };

  // Dismiss all diff alerts across all topics
  const handleDismissAllDiffs = async () => {
    const effectiveToken =
      token ||
      safeLocalStorage.getItem("auth_token") ||
      safeSessionStorage.getItem("auth_token");

    if (!effectiveToken) {
      toast.error("U bent niet ingelogd.");
      return;
    }

    setIsDismissingAllDiffs(true);

    // Optimistic UI update: immediately clear all dump/diff indicators across all topics
    setTopics((prev) =>
      prev.map((t) => ({
        ...t,
        hasRecentDump: false,
        hasDocumentDiff: false,
        hasNewDocumentsSinceCompile: false,
        newDocumentsCountSinceCompile: 0,
        diffAlerts: Array.isArray(t.diffAlerts)
          ? t.diffAlerts.map((a) => ({ ...a, dismissed: true }))
          : [],
        documents: Array.isArray(t.documents)
          ? t.documents.map((d) => ({ ...d, isLateDump: false, isNewAfterCompile: false }))
          : [],
      }))
    );

    if (categoryFilter === "dumps") {
      setCategoryFilter("oordeelvorming");
    }

    try {
      const res = await fetch("/api/council/dismiss-all-diffs", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${effectiveToken}`,
        },
      });
      const data = await parseApiResponse(res);
      if (res.ok) {
        toast.success(
          data.updatedCount > 0
            ? `${data.updatedCount} melding(en) gemarkeerd als gecontroleerd`
            : "Alle agendapunten gemarkeerd als gecontroleerd"
        );
        if (Array.isArray(data.topics) && data.topics.length > 0) {
          setTopics(data.topics);
        }
      } else {
        throw new Error(data.error || "Kon meldingen niet wissen");
      }
    } catch (err: any) {
      console.error("[DISMISS ALL DIFFS ERROR]", err);
      toast.error(err.message || "Kon meldingen niet wissen");
      fetchCouncilData(true);
    } finally {
      setIsDismissingAllDiffs(false);
    }
  };

  // Clear unassigned topics handler (preserves assigned topics and notes)
  const handleClearUnassigned = async () => {
    if (!token) return;
    setIsClearing(true);
    try {
      const res = await fetch("/api/council/clear-unassigned", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Wissen mislukt");
      
      toast.success(data.message || "Onverdeelde stukken succesvol gewist!");
      setTopics(data.topics || []);
      setSummary(data.summary || null);
      setShowClearConfirm(false);
    } catch (err: any) {
      toast.error(err.message || "Fout bij wissen");
    } finally {
      setIsClearing(false);
    }
  };

  // Assign topic handler
  const handleAssignTopic = async (topicId: string, assignedTo: string) => {
    if (!token) return;
    try {
      const value = assignedTo === "none" ? null : assignedTo;
      const res = await fetch(`/api/council/topics/${topicId}/assign`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ assignedTo: value }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Kon toewijzing niet aanpassen");
      
      const updatedTopic = data.topic;
      updateTopic(updatedTopic);
      toast.success(data.message || "Toewijzing bijgewerkt");
    } catch (err: any) {
      toast.error(err.message || "Fout bij toewijzen");
    }
  };

  // Save Structured Politieke Markt contribution / Mark as hamerstuk
  const handleSaveStructuredPolitiekeMarkt = async (
    topicId: string,
    payload: {
      rawText: string;
      structured: CouncilStructuredContribution;
      markAsHamerstuk?: boolean;
    }
  ) => {
    if (!token) return;
    setIsSavingContribution(true);
    try {
      const res = await fetch(`/api/council/topics/${topicId}/contributions`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          bijdragePolitiekeMarkt: payload.rawText,
          bijdragePolitiekeMarktStructured: payload.structured,
          markAsHamerstuk: payload.markAsHamerstuk,
        }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Kon bijdrage niet opslaan");

      if (data.topic) updateTopic(data.topic);
      toast.success(
        payload.markAsHamerstuk
          ? "Bijdrage opgeslagen en gemarkeerd als afgehandeld hamerstuk!"
          : "Bijdrage Politieke Markt succesvol opgeslagen!"
      );
    } catch (err: any) {
      toast.error(err.message || "Fout bij opslaan");
      throw err;
    } finally {
      setIsSavingContribution(false);
    }
  };

  // Save Structured Raadsvergadering contribution
  const handleSaveStructuredRaadsvergadering = async (
    topicId: string,
    payload: {
      rawText: string;
      structured: CouncilStructuredContribution;
    }
  ) => {
    if (!token) return;
    setIsSavingContribution(true);
    try {
      const res = await fetch(`/api/council/topics/${topicId}/contributions`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          bijdrageRaadsvergadering: payload.rawText,
          bijdrageRaadsvergaderingStructured: payload.structured,
        }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Kon bijdrage niet opslaan");

      if (data.topic) updateTopic(data.topic);
      toast.success("Bijdrage Raadsvergadering succesvol opgeslagen!");
    } catch (err: any) {
      toast.error(err.message || "Fout bij opslaan");
      throw err;
    } finally {
      setIsSavingContribution(false);
    }
  };

  // Park topic handlers
  const handleOpenParkModal = (topic: CouncilAgendaTopic) => {
    setParkTargetTopic(topic);
    setParkReason(topic.parkedReason || "");
    setIsParkModalOpen(true);
  };

  const handleConfirmPark = async () => {
    if (!token || !parkTargetTopic) return;
    if (!parkReason.trim()) {
      toast.error("Geef een reden op voor het parkeren van dit onderwerp.");
      return;
    }

    setIsParking(true);
    try {
      const res = await fetch(`/api/council/topics/${parkTargetTopic.id}/park`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ reason: parkReason.trim() }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Kon onderwerp niet parkeren");

      if (data.topic) updateTopic(data.topic);
      setIsParkModalOpen(false);
      setParkTargetTopic(null);
      setParkReason("");
      toast.success(data.message || "Onderwerp succesvol op 'geparkeerd' gezet!");
    } catch (err: any) {
      toast.error(err.message || "Fout bij parkeren");
    } finally {
      setIsParking(false);
    }
  };

  const handleUnparkTopic = async (topicId: string) => {
    if (!token) return;
    try {
      const res = await fetch(`/api/council/topics/${topicId}/unpark`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Kon parkering niet opheffen");

      if (data.topic) updateTopic(data.topic);
      toast.success(data.message || "Onderwerp teruggezet naar Oordeelvorming - Bespreekstukken!");
    } catch (err: any) {
      toast.error(err.message || "Fout bij terugzetten");
    }
  };



  const handleDirectSaveContribution = async (topicId: string, payload: { bijdragePolitiekeMarkt?: string; bijdrageRaadsvergadering?: string }) => {
    if (!token) return;
    try {
      const res = await fetch(`/api/council/topics/${topicId}/contributions`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await parseApiResponse(res);
      if (res.ok && data.topic) {
        updateTopic(data.topic);
        toast.success("Inbreng bijgewerkt met klemzet-vraag.");
      }
    } catch (e) {
      console.warn("Kon bijdrage niet direct opslaan:", e);
    }
  };

  // Mark document as viewed toggle

  const handleToggleDocViewed = async (topicId: string, docId: string, isCurrentlyViewed: boolean) => {
    if (!token) return;
    try {
      const res = await fetch(`/api/council/topics/${topicId}/documents/${docId}/view`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ toggleOff: isCurrentlyViewed }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Kon bekeken-status niet updaten");

      if (data.topic) updateTopic(data.topic);
      toast.success(isCurrentlyViewed ? "Gemarkeerd als ongelezen" : "Gemarkeerd als gelezen/bekeken!");
    } catch (err: any) {
      toast.error(err.message || "Fout bij markeren");
    }
  };

  // Add note handler
  const handleAddNote = async (topicId: string) => {
    if (!token || !newNoteText.trim()) return;
    setSubmittingNote(true);
    try {
      let docTitle: string | undefined;
      if (noteTargetDocId) {
        const topic = topics.find((t) => t.id === topicId);
        const doc = topic?.documents.find((d) => d.id === noteTargetDocId);
        docTitle = doc?.title;
      }

      const res = await fetch(`/api/council/topics/${topicId}/notes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          note: newNoteText.trim(),
          documentId: noteTargetDocId || null,
          documentTitle: docTitle || null,
        }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Kon notitie niet opslaan");

      if (data.topic) updateTopic(data.topic);
      setNewNoteText("");
      setNoteTargetDocId(null);
      toast.success("Notitie succesvol toegevoegd!");
    } catch (err: any) {
      toast.error(err.message || "Fout bij notitie toevoegen");
    } finally {
      setSubmittingNote(false);
    }
  };

  // Add modal note handler
  const handleAddModalNote = async () => {
    if (!activeDoc || !modalNoteText.trim() || !token) return;
    setSubmittingModalNote(true);
    try {
      const res = await fetch(`/api/council/topics/${activeDoc.topic.id}/notes`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          note: modalNoteText.trim(),
          documentId: activeDoc.doc.id,
          documentTitle: activeDoc.doc.title,
        }),
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Kon opmerking niet opslaan");

      if (data.topic) updateTopic(data.topic);
      setModalNoteText("");
      toast.success("Opmerking bij dit document geplaatst!");
    } catch (err: any) {
      toast.error(err.message || "Fout bij opmerking plaatsen");
    } finally {
      setSubmittingModalNote(false);
    }
  };

  // Export topic documents as single .ZIP
  const [exportingTopicZipId, setExportingTopicZipId] = useState<string | null>(null);

  const handleExportTopicZip = async (topic: CouncilAgendaTopic) => {
    if (!token) return;
    const hasAgendaDocs = Boolean(topic.documents && topic.documents.length > 0);
    const hasSupportDossier = Boolean(topic.compiledDossier);
    if (!hasAgendaDocs && !hasSupportDossier) {
      toast.info("Dit onderwerp bevat geen documenten of steundossier om te downloaden.");
      return;
    }

    setExportingTopicZipId(topic.id);
    const toastId = toast.loading(
      `ZIP-archief (stukken, steundossier & standpuntenoverzicht) voor "${topic.title.slice(0, 30)}..." samenstellen...`
    );

    try {
      const res = await fetch(`/api/council/topics/${encodeURIComponent(topic.id)}/export-zip`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!res.ok) {
        let errMessage = "Downloaden mislukt.";
        try {
          const errData = await res.json();
          if (errData?.error) errMessage = errData.error;
        } catch {
          // ignore
        }
        throw new Error(errMessage);
      }

      const agendaDocsCount = Number(res.headers.get("X-Export-Agenda-Docs")) || (topic.documents?.length || 0);
      const supportDocsCount =
        Number(res.headers.get("X-Export-Support-Docs")) ||
        (topic.compiledDossier?.gefilterdeDocumenten?.length || 0);

      const blob = await res.blob();
      const contentDisposition = res.headers.get("Content-Disposition");
      let filename = `Raadsstukken_${topic.meetingDate || "datum"}_${topic.title.slice(0, 30).replace(/[^a-zA-Z0-9_-]/g, "_")}.zip`;

      if (contentDisposition) {
        const match = contentDisposition.match(/filename="?([^";]+)"?/i);
        if (match && match[1]) {
          filename = match[1];
        }
      }

      // Trigger browser download
      const downloadUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(downloadUrl);

      const supportPart =
        supportDocsCount > 0 ? ` + ${supportDocsCount} steundossierbestand(en)` : "";
      toast.success(
        `ZIP-archief met ${agendaDocsCount} agendastuk(ken)${supportPart} en standpuntenoverzicht gedownload!`,
        { id: toastId }
      );
    } catch (err: any) {
      console.error("[EXPORT TOPIC ZIP ERROR]:", err);
      toast.error(err.message || "Fout bij downloaden van ZIP archief", { id: toastId });
    } finally {
      setExportingTopicZipId(null);
    }
  };

  // Delete note handler
  const handleDeleteNote = async (topicId: string, noteId: string) => {
    if (!token) return;
    try {
      const res = await fetch(`/api/council/topics/${topicId}/notes/${noteId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await parseApiResponse(res);
      if (!res.ok) throw new Error(data.error || "Kon notitie niet verwijderen");

      if (data.topic) updateTopic(data.topic);
      toast.success("Notitie verwijderd");
    } catch (err: any) {
      toast.error(err.message || "Fout bij verwijderen");
    }
  };

  // Distinct meeting dates for filter dropdown
  const uniqueDates = useMemo(() => {
    const set = new Set<string>();
    topics.forEach((t) => {
      if (t.meetingDate && !isInvalidOrJunkTopic(t.title)) set.add(t.meetingDate);
    });
    return Array.from(set).sort();
  }, [topics]);

  // Topics with dumps or new documents since compilation
  const topicsWithDumps = useMemo(() => {
    return topics.filter(
      (t) => !isInvalidOrJunkTopic(t.title) && (t.hasRecentDump || t.hasDocumentDiff || t.hasNewDocumentsSinceCompile)
    );
  }, [topics]);

  // Parked topics (never hidden by auto-archiving or junk filters)
  const parkedTopics = useMemo(() => {
    return topics.filter((t) => Boolean(t.isParked));
  }, [topics]);

  // Topics with debate contributions or notes (politieke markt or raadsvergadering speech)
  const contributionTopics = useMemo(() => {
    return topics.filter(
      (t) => Boolean(t.bijdragePolitiekeMarkt || t.bijdrageRaadsvergadering || (t.notes && t.notes.length > 0))
    );
  }, [topics]);

  // Filtered topics (excluding procedural items & section headers UNLESS user contributed, has notes, or is parked)
  const filteredTopics = useMemo(() => {
    return topics.filter((t) => {
      // User-authored content, parked state and assignments are strictly git-immune and visible
      const hasUserData = Boolean(t.isParked || t.bijdragePolitiekeMarkt || t.bijdrageRaadsvergadering || (t.notes && t.notes.length > 0) || t.assignedTo);
      if (!hasUserData && isInvalidOrJunkTopic(t.title)) {
        return false;
      }

      // Search
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchTitle = Boolean(t.title && String(t.title).toLowerCase().includes(q));
        const matchDesc = Boolean(t.description && String(t.description).toLowerCase().includes(q));
        const matchMeeting = Boolean(t.meetingTitle && String(t.meetingTitle).toLowerCase().includes(q));
        const matchAssigned = Boolean((t.assignedName || t.assignedTo) && String(t.assignedName || t.assignedTo).toLowerCase().includes(q));
        const matchDocs = (t.documents || []).some((d) => d?.title && String(d.title).toLowerCase().includes(q));
        const matchNotes = (t.notes || []).some((n) => n?.note && String(n.note).toLowerCase().includes(q));
        const matchStandpunten = (t.matchedStandpunten || []).some(
          (m) =>
            (m?.standpuntTitel && String(m.standpuntTitel).toLowerCase().includes(q)) ||
            (m?.explanation && String(m.explanation).toLowerCase().includes(q)) ||
            (m?.hoofdstukTitel && String(m.hoofdstukTitel).toLowerCase().includes(q)) ||
            (m?.matchedKeywords || []).some((kw) => kw && String(kw).toLowerCase().includes(q))
        );
        if (!matchTitle && !matchDesc && !matchMeeting && !matchAssigned && !matchDocs && !matchNotes && !matchStandpunten) {
          return false;
        }
      }

      // Standpunt Stance filter
      if (standpuntFilter === "negatief") {
        const hasNeg =
          (t.standpuntSummary?.negatiefCount || 0) > 0 ||
          (t.matchedStandpunten && t.matchedStandpunten.some((m) => m.stance === "negatief"));
        if (!hasNeg) return false;
      } else if (standpuntFilter === "positief") {
        const hasPos =
          (t.standpuntSummary?.positiefCount || 0) > 0 ||
          (t.matchedStandpunten && t.matchedStandpunten.some((m) => m.stance === "positief"));
        if (!hasPos) return false;
      } else if (standpuntFilter === "genuanceerd") {
        const hasNuanced =
          (t.standpuntSummary?.genuanceerdCount || 0) > 0 ||
          (t.matchedStandpunten && t.matchedStandpunten.some((m) => m.stance === "genuanceerd"));
        if (!hasNuanced) return false;
      }

      // Date filter
      if (meetingDateFilter !== "all" && t.meetingDate !== meetingDateFilter) {
        return false;
      }

      // Category tab filter
      if (categoryFilter === "dumps") {
        return !t.isArchived && (t.hasRecentDump || t.hasDocumentDiff || t.hasNewDocumentsSinceCompile);
      }
      if (categoryFilter === "oordeelvorming") {
        return !t.isArchived && !t.isParked && t.category === "Oordeelvorming - bespreekstukken";
      }
      if (categoryFilter === "mine") {
        return !t.isArchived && !t.isParked && t.assignedTo === user?.username;
      }
      if (categoryFilter === "parked") {
        return Boolean(t.isParked);
      }
      if (categoryFilter === "contributions") {
        return Boolean(t.bijdragePolitiekeMarkt || t.bijdrageRaadsvergadering);
      }
      if (categoryFilter === "unassigned") {
        return !t.isArchived && !t.isParked && !t.assignedTo;
      }
      if (categoryFilter === "archived") {
        return t.isArchived;
      }
      if (categoryFilter === "all_active") {
        return !t.isArchived && !t.isParked;
      }

      return true;
    });
  }, [topics, searchQuery, categoryFilter, meetingDateFilter, standpuntFilter, user?.username]);

  // Virtual list windowing: render initial 20 items and auto-expand on scroll / demand
  const [visibleTopicsCount, setVisibleTopicsCount] = useState(20);

  // Reset windowing whenever search query or filters change
  useEffect(() => {
    setVisibleTopicsCount(20);
  }, [searchQuery, categoryFilter, meetingDateFilter, standpuntFilter]);

  const [loadingTopicDetail, setLoadingTopicDetail] = useState(false);

  // Active selected topic: directly derived from single source of truth topics
  const selectedTopic = useMemo(() => {
    return topics.find((t) => t.id === selectedTopicId) || filteredTopics[0] || null;
  }, [topics, selectedTopicId, filteredTopics]);

  // Lazy-load complete topic detail on selection if not yet fully loaded
  useEffect(() => {
    const currentId = selectedTopic?.id;
    if (!currentId || !token || !isCouncilOrAdmin) return;
    if ((selectedTopic as any).fullDetailsLoaded || inFlightTopicRequests.current.has(currentId)) {
      return;
    }

    inFlightTopicRequests.current.add(currentId);
    let isMounted = true;
    setLoadingTopicDetail(true);

    fetch(`/api/council/topics/${encodeURIComponent(currentId)}?municipality=${activeMunicipality}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        "x-portal-tenant": activeMunicipality,
        "x-municipality": activeMunicipality,
      },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (isMounted && data && data.topic) {
          updateTopic({ ...data.topic, fullDetailsLoaded: true });
        }
      })
      .catch((err) => {
        console.warn("[TOPIC DETAIL LAZY LOAD WARN]:", err);
      })
      .finally(() => {
        // ALWAYS remove from inFlightTopicRequests so temporary network dropouts can be recovered
        inFlightTopicRequests.current.delete(currentId);
        if (isMounted) setLoadingTopicDetail(false);
      });

    return () => {
      isMounted = false;
    };
  }, [selectedTopic?.id, (selectedTopic as any)?.fullDetailsLoaded, token, isCouncilOrAdmin, activeMunicipality, updateTopic]);

  return (
    <div className="pt-3 sm:pt-4 pb-20 min-h-screen bg-background text-foreground">
      <div className="container mx-auto px-4 sm:px-6 max-w-7xl">
        
        {/* Top Banner & Header */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-6 border-b border-border/80 pb-5 animate-fade-up">
          <div>
            <div className="flex items-center gap-2.5 mb-1.5 flex-wrap">
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold uppercase tracking-wider bg-accent/20 text-accent border border-accent/40 flex items-center gap-1">
                <Shield className="w-3.5 h-3.5" />
                {isCouncilOrAdmin ? "Interne Fractietool" : "Openbare Raadsinformatie"}
              </span>

              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-primary/10 text-primary border border-primary/20 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-accent" />
                Gemeenteraad {party.municipalityName}
              </span>
            </div>
            <h1 className="text-3xl sm:text-4xl font-display text-zinc-950 dark:text-white font-bold">
              {isCouncilOrAdmin
                ? `Raadspaneel ${party.municipalityName}`
                : "Gemeentelijke Dossiers & Raadsstukken"}
            </h1>
            <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
              {isCouncilOrAdmin
                ? `Vergaderstukken, bespreekstukken en voorbereiding voor de fractie van ${party.partyName}${party.partyShortName ? ` (${party.partyShortName})` : ""}. Verdeel onderwerpen onder fractieleden, markeer gelezen documenten en deel interne notities.`
                : `Openbaar inzicht in alle gemeentelijke beleidsdossiers, raadsstukken en besluitvorming van ${party.municipalityName} en haar wijken en kernen.`}
            </p>
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {isCouncilOrAdmin && (
              <>
                <Button
                  onClick={handleClearUnassigned}
                  disabled={isClearing || isScraping}
                  variant="outline"
                  className="border-destructive/40 text-destructive hover:bg-destructive/10 text-xs font-semibold h-9 rounded-xl shadow-xs"
                  title="Wis alle binnengehaalde onverdeelde stukken en behoud toegewezen stukken"
                >
                  <RotateCcw className={`w-3.5 h-3.5 mr-1.5 ${isClearing ? "animate-spin" : ""}`} />
                  {isClearing ? "Wissen..." : "Onverdeelde Stukken Wissen"}
                </Button>
                <Button
                  onClick={handleDiffCheckNow}
                  disabled={isDiffChecking || isScraping}
                  variant="outline"
                  className={`text-xs font-semibold h-9 rounded-xl shadow-xs ${
                    topicsWithDumps.length > 0
                      ? "border-rose-500/50 bg-rose-500/10 text-rose-700 dark:text-rose-400 hover:bg-rose-500/20"
                      : "border-sky-500/40 text-sky-600 dark:text-sky-400 hover:bg-sky-500/10"
                  }`}
                  title={`Controleer ${councilSourceLabel} direct op nieuwe documenten of 'vrijdagmiddag-dumps'`}
                >
                  <Search className={`w-3.5 h-3.5 mr-1.5 ${isDiffChecking ? "animate-spin" : ""}`} />
                  {isDiffChecking ? "Controleren..." : `${councilSourceLabel} Diff-Check`}
                  {topicsWithDumps.length > 0 && (
                    <span className="ml-1.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-rose-500 text-white">
                      {topicsWithDumps.length}
                    </span>
                  )}
                </Button>
                <Button
                  onClick={handleTriggerScrape}
                  disabled={isScraping || isClearing || isDiffChecking}
                  variant="outline"
                  className="border-accent/40 text-accent hover:bg-accent/15 text-xs font-semibold h-9 rounded-xl shadow-xs cursor-pointer"
                  title={`Ophalen van alle vergaderstukken van ${party.municipalityName}`}
                >
                  <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isScraping ? "animate-spin" : ""}`} />
                  {isScraping ? "Scrapen..." : "Vergaderstukken Nu Ophalen"}
                </Button>
                <Button
                  onClick={handleTriggerSyncDossiers}
                  disabled={isSyncingDossiers || isScraping || isClearing}
                  variant="outline"
                  className="border-emerald-600/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 text-xs font-semibold h-9 rounded-xl shadow-xs cursor-pointer"
                  title="Verdeel alle gescrapede agenda- en bespreekstukken direct over de sub(dossiers)"
                >
                  <Layers className={`w-3.5 h-3.5 mr-1.5 ${isSyncingDossiers ? "animate-spin" : ""}`} />
                  {isSyncingDossiers ? "Synchroniseren..." : "Dossiers Synchroniseren"}
                </Button>
                <Button
                  onClick={() => setIsVaultModalOpen(true)}
                  variant="outline"
                  className="border-emerald-600/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 text-xs font-semibold h-9 rounded-xl shadow-xs cursor-pointer"
                  title="Raadskluis: Beveiliging van fractiebijdragen en geparkeerde stukken tegen git pulls"
                >
                  <ShieldCheck className="w-3.5 h-3.5 mr-1.5 text-emerald-600 dark:text-emerald-400" />
                  Kluis & Back-up ({contributionTopics.length + parkedTopics.length})
                </Button>
              </>
            )}
            {isAuthenticated ? (
              <Link to="/dashboard">
                <Button variant="ghost" className="text-xs h-9 text-muted-foreground hover:text-foreground">
                  Mijn Dashboard
                </Button>
              </Link>
            ) : (
              <Link to="/login">
                <Button variant="outline" className="text-xs h-9 border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground">
                  Inloggen als Raadslid
                </Button>
              </Link>
            )}
          </div>
        </div>

        {/* Key-User / Admin: Notification banner for pending portal user registrations */}
        {isKeyUserOrAdmin && pendingUsers.length > 0 && (
          <div className="mb-6 p-4 sm:p-5 rounded-2xl bg-amber-500/10 border-2 border-amber-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm animate-in fade-in slide-in-from-top-2">
            <div className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <UserPlus className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-bold text-foreground">
                  {pendingUsers.length === 1 ? "1 nieuwe aanmelding wacht op goedkeuring" : `${pendingUsers.length} nieuwe aanmeldingen wachten op goedkeuring`}
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Als key-user kunt u geregistreerde fractieleden direct accepteren voor het portaal.
                </p>
              </div>
            </div>
            <Button
              onClick={() => setActivePanelTab("approvals")}
              className="bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs h-9 px-4 shrink-0 shadow-sm"
            >
              <UserCheck className="w-4 h-4 mr-1.5" />
              Bekijken & Accepteren ({pendingUsers.length})
            </Button>
          </div>
        )}

        {/* Raadspaneel Main Modules Tab Navigation */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 mb-8 border-b border-border pb-3">
          <button
            id="tab-btn-panel-dossiers"
            onClick={() => setActivePanelTab("dossiers")}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all shrink-0 ${
              activePanelTab === "dossiers"
                ? "bg-accent text-accent-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
            }`}
          >
            <FolderArchive className="w-4 h-4" />
            Dossiers & Raadsstukken Archief
          </button>

          {isCouncilOrAdmin && (
            <button
              id="tab-btn-panel-agenda"
              onClick={() => setActivePanelTab("agenda")}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all whitespace-nowrap shrink-0 ${
                activePanelTab === "agenda"
                  ? "bg-accent text-accent-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
              }`}
            >
              <Calendar className="w-4 h-4" />
              Vergaderagenda & Bespreekstukken
            </button>
          )}

          {isCouncilOrAdmin && (
            <button
              id="tab-btn-panel-motie-radar"
              onClick={() => setActivePanelTab("motie-radar")}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all whitespace-nowrap shrink-0 ${
                activePanelTab === "motie-radar"
                  ? "bg-accent text-accent-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
              }`}
            >
              <Radar className="w-4 h-4" />
              Motie-Radar
            </button>
          )}

          {isCouncilOrAdmin && (
            <button
              id="tab-btn-panel-gedeelde-omgeving"
              onClick={() => setActivePanelTab("gedeelde-omgeving")}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all whitespace-nowrap shrink-0 ${
                activePanelTab === "gedeelde-omgeving"
                  ? "bg-accent text-accent-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
              }`}
            >
              <Share2 className="w-4 h-4" />
              Gedeelde omgeving
            </button>
          )}

          {isCouncilOrAdmin && (
            <button
              id="tab-btn-panel-toezeggingen"
              onClick={() => setActivePanelTab("toezeggingen")}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all shrink-0 ${
                activePanelTab === "toezeggingen"
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
              }`}
            >
              <ShieldCheck className="w-4 h-4 text-indigo-400" />
              LTA Toezeggingen
            </button>
          )}

          {isKeyUserOrAdmin && (
            <button
              id="tab-btn-panel-approvals"
              onClick={() => setActivePanelTab("approvals")}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all shrink-0 ${
                activePanelTab === "approvals"
                  ? "bg-purple-600 text-white shadow-sm"
                  : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
              }`}
            >
              <UserCheck className="w-4 h-4 text-purple-300" />
              <span>Aanmeldingen goedkeuren</span>
              {pendingUsers.length > 0 && (
                <span className="ml-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500 text-black">
                  {pendingUsers.length}
                </span>
              )}
            </button>
          )}

          {isCouncilOrAdmin && (
            <button
              id="tab-btn-panel-onderzoeken"
              onClick={() => setActivePanelTab("onderzoeken")}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all shrink-0 ${
                activePanelTab === "onderzoeken"
                  ? "bg-accent text-accent-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
              }`}
            >
              <FileSearch className="w-4 h-4 text-accent" />
              Onderzoeken
            </button>
          )}

          {isCouncilOrAdmin && (
            <button
              id="tab-btn-panel-vragenformulator"
              onClick={() => setActivePanelTab("vragenformulator")}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all shrink-0 ${
                activePanelTab === "vragenformulator"
                  ? "bg-accent text-accent-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
              }`}
            >
              <FileQuestion className="w-4 h-4 text-amber-500" />
              Vragen Formulator & Dossier (Art. 41)
            </button>
          )}

          {isAdmin && (
            <>
              {party.provinceProvider !== "disabled" && (
                <button
                  id="tab-btn-panel-overijssel"
                  onClick={() => setActivePanelTab("overijssel")}
                  className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all shrink-0 ${
                    activePanelTab === "overijssel"
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
                  }`}
                >
                  <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  Provincie {party.provinceName || "Overijssel"}
                </button>
              )}

              <button
                id="tab-btn-panel-waterschap"
                onClick={() => setActivePanelTab("waterschap")}
                className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all shrink-0 ${
                  activePanelTab === "waterschap"
                    ? "bg-accent text-accent-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground hover:bg-card border border-border/70"
                }`}
              >
                <Waves className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Waterschap Drents Overijsselse Delta
              </button>
            </>
          )}
        </div>

        {activePanelTab === "approvals" && isKeyUserOrAdmin ? (
          <div className="space-y-6">
            <div className="bg-card border border-border rounded-2xl p-6 sm:p-8 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-border">
                <div>
                  <div className="text-xs uppercase tracking-wider font-semibold text-purple-600 dark:text-purple-400 mb-1 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4" />
                    Key-User Portaalbeheer
                  </div>
                  <h2 className="text-2xl sm:text-3xl font-display font-bold text-foreground">
                    Aanmeldingen goedkeuren
                  </h2>
                  <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
                    Als key-user keurt u geregistreerde gebruikers goed voor toegang tot het raadsportaal. Na acceptatie krijgen zij direct de rol 'raadslid' en toegang tot alle besloten dossiers.
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={fetchPendingUsers}
                  disabled={loadingPendingUsers}
                  className="text-xs h-9 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loadingPendingUsers ? "animate-spin" : ""}`} />
                  Vernieuwen
                </Button>
              </div>

              {pendingUsers.length === 0 ? (
                <div className="py-16 text-center space-y-4">
                  <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto ring-8 ring-emerald-500/5">
                    <CheckCircle2 className="w-8 h-8" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="font-display font-bold text-lg text-foreground">
                      Geen openstaande aanmeldingen
                    </h3>
                    <p className="text-xs text-muted-foreground max-w-md mx-auto">
                      Alle geregistreerde gebruikers zijn geaccepteerd of er zijn momenteel geen nieuwe aanmeldingen via het portaal.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-6">
                  {pendingUsers.map((pUser) => (
                    <div
                      key={pUser.id}
                      className="bg-muted/30 border border-border rounded-xl p-5 flex flex-col justify-between gap-4 hover:border-purple-500/40 transition-colors shadow-xs"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <h3 className="font-bold text-base text-foreground">
                              {pUser.salutation ? `${pUser.salutation} ` : ""}{pUser.fullName}
                            </h3>
                            <div className="text-xs text-muted-foreground font-mono">
                              @{pUser.username}
                            </div>
                          </div>
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 flex items-center gap-1 shrink-0">
                            <Clock className="w-3 h-3" />
                            In afwachting
                          </span>
                        </div>

                        <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                          <div>
                            <span className="font-medium text-foreground">E-mail:</span> {pUser.email || "Niet opgegeven"}
                          </div>
                          <div>
                            <span className="font-medium text-foreground">Woonplaats:</span> {pUser.city || party.mapCenterName || party.municipalityName}
                          </div>
                          <div>
                            <span className="font-medium text-foreground">Gemeente:</span> {pUser.municipality || party.municipalityName}
                          </div>
                          {pUser.createdAt && (
                            <div>
                              <span className="font-medium text-foreground">Geregistreerd op:</span> {new Date(pUser.createdAt).toLocaleDateString("nl-NL", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                            </div>
                          )}
                          {pUser.remarks && (
                            <div className="p-2.5 mt-2 rounded bg-background/80 border border-border text-xs italic">
                              "{pUser.remarks}"
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="pt-3 border-t border-border/80 flex items-center justify-end gap-2.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleRejectPortalUser(pUser.id, pUser.fullName)}
                          className="text-xs h-9 border-destructive/40 text-destructive hover:bg-destructive/10 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5 mr-1" />
                          Weigeren
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => handleApprovePortalUser(pUser.id, pUser.fullName)}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs h-9 px-4 shadow-sm cursor-pointer"
                        >
                          <Check className="w-4 h-4 mr-1.5" />
                          Accepteren voor portaal
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : activePanelTab === "dossiers" ? (
          <DossierOverview initialDossierSlug={initialDossierSlug} forcedMunicipality={activeMunicipality} />
        ) : activePanelTab === "motie-radar" && isCouncilOrAdmin ? (
          <MotieRadarPanel
            token={token || undefined}
            user={user}
            initialClusterId={selectedRadarClusterId}
            onClearInitialCluster={() => setSelectedRadarClusterId(null)}
            onNavigateToSharedMotion={(motionId) => {
              setSelectedSharedMotionId(motionId);
              setSearchParams(
                (prev) => {
                  const next = new URLSearchParams(prev);
                  next.set("tab", "gedeelde-omgeving");
                  next.set("motion", motionId);
                  return next;
                },
                { preventScrollReset: true }
              );
            }}
          />
        ) : activePanelTab === "gedeelde-omgeving" && isCouncilOrAdmin ? (
          <SharedEnvironmentHub
            token={token || ""}
            user={user}
            initialMotionId={selectedSharedMotionId}
            onClearInitialMotion={() => {
              setSelectedSharedMotionId(null);
              setSearchParams(
                (prev) => {
                  const next = new URLSearchParams(prev);
                  next.delete("motion");
                  return next;
                },
                { preventScrollReset: true }
              );
            }}
            onOpenRadarCluster={(clusterId) => {
              setSelectedRadarClusterId(clusterId);
              setActivePanelTab("motie-radar");
            }}
          />
        ) : activePanelTab === "toezeggingen" && isCouncilOrAdmin ? (
          <ToezeggingenManager
            municipality={activeMunicipality}
            onNavigateToWizard={(prefill) => {
              setActivePanelTab("vragenformulator");
            }}
          />
        ) : activePanelTab === "onderzoeken" && isCouncilOrAdmin ? (
          <CouncilResearchManager token={token || undefined} />
        ) : activePanelTab === "vragenformulator" && isCouncilOrAdmin ? (
          <VragenFormulatorWizard
            token={token || undefined}
            currentUser={user}
            initialTopic={selectedTopic ? { id: selectedTopic.id, title: selectedTopic.title, meetingDate: selectedTopic.meetingDate } : null}
          />
        ) : activePanelTab === "waterschap" && isAdmin ? (
          <WaterschapManager token={token || undefined} />
        ) : activePanelTab === "overijssel" && isAdmin ? (
          <OverijsselNotubizManager token={token || undefined} />
        ) : isCouncilOrAdmin ? (
          <>
            {/* 🚨 VRIJDAGMIDDAG-DUMP ALERT BANNER */}
            {topicsWithDumps.length > 0 && (
              <div className="mb-6 p-4 rounded-2xl bg-rose-500/10 border-2 border-rose-500/40 dark:bg-rose-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-fade-in shadow-xs">
                <div className="flex items-start sm:items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-rose-500/20 text-rose-700 dark:text-rose-400 flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 animate-pulse" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-foreground flex items-center gap-2">
                      <span className="text-rose-700 dark:text-rose-400">
                        🚨 {topicsWithDumps.length} Agendapunt{topicsWithDumps.length > 1 ? "en" : ""} met 'Vrijdagmiddag-dump' of document-update!
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5 max-w-3xl">
                      Het college heeft recent een Nota van Inlichtingen, gewijzigd raadsvoorstel of financiële bijlage aan {councilSourceLabel} toegevoegd. Controleer de stukken om te voorkomen dat u in de raadszaal verrast wordt met nieuwere stukken.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setCategoryFilter("dumps")}
                    className="h-8 text-xs font-bold border-rose-500/50 bg-rose-500/15 text-rose-700 dark:text-rose-300 hover:bg-rose-500/25 rounded-xl"
                  >
                    Bekijk Gewijzigde Stukken ({topicsWithDumps.length})
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={handleDismissAllDiffs}
                    disabled={isDismissingAllDiffs}
                    className="h-8 text-xs text-muted-foreground hover:text-foreground rounded-xl"
                  >
                    {isDismissingAllDiffs ? (
                      <span className="flex items-center gap-1.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Markeren...
                      </span>
                    ) : (
                      "Alles Markeren"
                    )}
                  </Button>
                </div>
              </div>
            )}

            {/* Active Background Jobs Live Progress Monitor */}
            {activeJobs.length > 0 && (
              <div className="mb-6 p-5 rounded-2xl bg-purple-500/10 border-2 border-purple-500/40 dark:bg-purple-950/20 space-y-4 animate-pulse shadow-sm">
                {activeJobs.map((job) => (
                  <div key={job.id} className="space-y-2">
                    <div className="flex items-center justify-between text-xs sm:text-sm">
                      <div className="flex items-center gap-2">
                        <RefreshCw className="w-4 h-4 text-purple-600 dark:text-purple-400 animate-spin" />
                        <span className="font-bold text-foreground">
                          🔄 Bezig met {councilSourceLabel} {party.municipalityName} Synchronisatie...
                        </span>
                      </div>
                      <span className="font-bold text-purple-700 dark:text-purple-300">
                        {job.progress}%
                      </span>
                    </div>
                    <div className="w-full bg-purple-200 dark:bg-purple-950 rounded-full h-2.5 overflow-hidden">
                      <div
                        className="bg-purple-600 dark:bg-purple-400 h-2.5 rounded-full transition-all duration-500 ease-out"
                        style={{ width: `${job.progress}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <p className="text-[11.5px] text-muted-foreground italic truncate">
                        {job.currentAction || "Initialiseren..."}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Watchdog Status & Polling Bar */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-muted/40 border border-border/80 text-xs">
              <div className="flex items-center gap-2 flex-wrap text-muted-foreground">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                <span className="font-semibold text-foreground">{councilSourceLabel} Watchdog Diff-Checker:</span>
                <span>
                  {summary?.activePollingIntervalMinutes
                    ? `Actief (Controleert elke ${summary.activePollingIntervalMinutes} minuten ivm vergaderritme)`
                    : "Actief (Dagelijks + elk uur binnen 24u voor debat)"}
                </span>
                <span className="hidden sm:inline text-border">|</span>
                <a
                  href={activePortalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
                >
                  <span>
                    {isNotubizProvider
                      ? `${party.notubizMunicipalityName || party.municipalityName}${party.notubizOrganisationId ? ` (ID ${party.notubizOrganisationId})` : ""}`
                      : `Raadsportaal ${party.municipalityName}`}
                  </span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              {summary?.lastDiffCheckAt && (
                <div className="text-[11px] text-muted-foreground">
                  Laatste controle: {new Date(summary.lastDiffCheckAt).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" })}
                  {summary.nextExpectedCheckAt && (
                    <span className="ml-1.5 opacity-80">
                      • Volgende: {new Date(summary.nextExpectedCheckAt).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* KPI / Status Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mb-8">
              <div
                onClick={() => setCategoryFilter("oordeelvorming")}
                className={`p-4 rounded-2xl bg-card border border-border shadow-xs cursor-pointer transition-all hover:border-amber-500/40 ${
                  categoryFilter === "oordeelvorming" ? "ring-2 ring-accent border-accent/40" : ""
                }`}
              >
                <div className="flex items-center justify-between text-muted-foreground mb-1">
                  <span className="text-xs font-semibold">Bespreekstukken</span>
                  <AlertCircle className="w-4 h-4 text-amber-500" />
                </div>
                <div className="text-2xl font-bold text-foreground">
                  {topics.filter((t) => !isInvalidOrJunkTopic(t.title) && t.category === "Oordeelvorming - bespreekstukken" && !t.isArchived && !t.isParked).length}
                </div>
                <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                  Oordeelsvorming
                </span>
              </div>

              <div
                onClick={() => setCategoryFilter("mine")}
                className={`p-4 rounded-2xl bg-card border border-border shadow-xs cursor-pointer transition-all hover:border-accent/40 ${
                  categoryFilter === "mine" ? "ring-2 ring-accent border-accent/40" : ""
                }`}
              >
                <div className="flex items-center justify-between text-muted-foreground mb-1">
                  <span className="text-xs font-semibold">Aan Mij Toegewezen</span>
                  <UserCheck className="w-4 h-4 text-accent" />
                </div>
                <div className="text-2xl font-bold text-accent">
                  {topics.filter((t) => !isInvalidOrJunkTopic(t.title) && !t.isArchived && !t.isParked && t.assignedTo === user?.username).length}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  Jouw agendapunten
                </span>
              </div>

              <div
                onClick={() => setCategoryFilter("parked")}
                className={`p-4 rounded-2xl bg-card border border-border shadow-xs cursor-pointer transition-all hover:border-amber-500/50 ${
                  categoryFilter === "parked" ? "ring-2 ring-amber-500 border-amber-500/50 bg-amber-500/5" : ""
                }`}
              >
                <div className="flex items-center justify-between text-muted-foreground mb-1">
                  <span className="text-xs font-semibold text-amber-800 dark:text-amber-300">Geparkeerd</span>
                  <PauseCircle className="w-4 h-4 text-amber-500" />
                </div>
                <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">
                  {parkedTopics.length}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  Tijdelijk on hold
                </span>
              </div>

              <div
                onClick={() => setCategoryFilter("unassigned")}
                className={`p-4 rounded-2xl bg-card border border-border shadow-xs cursor-pointer transition-all hover:border-accent/40 ${
                  categoryFilter === "unassigned" ? "ring-2 ring-accent border-accent/40" : ""
                }`}
              >
                <div className="flex items-center justify-between text-muted-foreground mb-1">
                  <span className="text-xs font-semibold">Nog Onverdeeld</span>
                  <Layers className="w-4 h-4 text-sky-500" />
                </div>
                <div className="text-2xl font-bold text-foreground">
                  {topics.filter((t) => !isInvalidOrJunkTopic(t.title) && !t.isArchived && !t.isParked && !t.assignedTo).length}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  Kies een fractielid
                </span>
              </div>

              <div
                onClick={() => setCategoryFilter("archived")}
                className={`p-4 rounded-2xl bg-card border border-border shadow-xs cursor-pointer transition-all hover:border-accent/40 ${
                  categoryFilter === "archived" ? "ring-2 ring-accent border-accent/40" : ""
                }`}
              >
                <div className="flex items-center justify-between text-muted-foreground mb-1">
                  <span className="text-xs font-semibold">Gearchiveerd</span>
                  <Archive className="w-4 h-4 text-muted-foreground" />
                </div>
                <div className="text-2xl font-bold text-foreground">
                  {topics.filter((t) => !isInvalidOrJunkTopic(t.title) && t.isArchived).length}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  &gt; 7 dagen na vergadering
                </span>
              </div>
            </div>

        {/* Filters & Search */}
        <div className="bg-card rounded-2xl border border-border p-4 shadow-sm mb-6 space-y-3">
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            {/* Search */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Zoek op onderwerp, raadsvoorstel, fractielid of notities..."
                className="pl-9 text-xs h-9 rounded-xl bg-background"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground text-xs"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Date filter dropdown */}
            <div className="w-full md:w-56 shrink-0">
              <Select value={meetingDateFilter} onValueChange={setMeetingDateFilter}>
                <SelectTrigger className="h-9 text-xs rounded-xl bg-background">
                  <Calendar className="w-3.5 h-3.5 mr-1.5 text-accent" />
                  <SelectValue placeholder="Filter op vergaderdatum" />
                </SelectTrigger>
                <SelectContent className="text-xs">
                  <SelectItem value="all">Alle vergaderingen</SelectItem>
                  {uniqueDates.map((d) => (
                    <SelectItem key={d} value={d}>
                      {d}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Category Tabs */}
          <div className="flex flex-wrap gap-1.5 pt-1 border-t border-border/50 text-xs">
            {[
              { id: "oordeelvorming", label: "Oordeelvorming - Bespreekstukken", icon: AlertCircle },
              {
                id: "dumps",
                label: `🚨 Dumps / Gewijzigd (${topicsWithDumps.length})`,
                icon: AlertTriangle,
                highlight: topicsWithDumps.length > 0,
              },
              { id: "mine", label: "Aan Mij Toegewezen", icon: UserCheck },
              {
                id: "parked",
                label: `Geparkeerd (${parkedTopics.length})`,
                icon: PauseCircle,
                badge: parkedTopics.length > 0 ? parkedTopics.length : undefined,
              },
              {
                id: "contributions",
                label: `Mijn Bijdragen (${contributionTopics.length})`,
                icon: FileText,
                badge: contributionTopics.length > 0 ? contributionTopics.length : undefined,
              },
              { id: "unassigned", label: "Onverdeeld", icon: Layers },
              { id: "all_active", label: "Alle Actieve Punten", icon: FileCheck },
              { id: "archived", label: "Archief (> 7 dagen)", icon: Archive },
            ].map((tab) => {
              const Icon = tab.icon;
              const isActive = categoryFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setCategoryFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-xl font-medium flex items-center gap-1.5 transition-all ${
                    isActive
                      ? "bg-accent text-accent-foreground font-semibold shadow-xs"
                      : tab.highlight
                      ? "bg-rose-500/15 text-rose-700 dark:text-rose-400 border border-rose-500/40 hover:bg-rose-500/25 font-bold animate-pulse"
                      : "bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Standpunten Partijprogramma Filter Row */}
          <div className="flex items-center gap-2 pt-2 border-t border-border/40 text-xs flex-wrap">
            <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1 shrink-0">
              <BookOpen className="w-3.5 h-3.5 text-accent" />
              <span>Standpunten:</span>
            </span>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setStandpuntFilter("all")}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                  standpuntFilter === "all"
                    ? "bg-foreground text-background font-semibold shadow-2xs"
                    : "bg-muted/40 text-muted-foreground hover:text-foreground hover:bg-muted"
                }`}
              >
                Alle ({topics.filter((t) => !t.isArchived).length})
              </button>

              <button
                type="button"
                onClick={() => setStandpuntFilter("negatief")}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                  standpuntFilter === "negatief"
                    ? "bg-rose-600 text-white shadow-2xs"
                    : "bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/30 hover:bg-rose-500/20"
                }`}
                title={`Toon onderwerpen waar ${party.partyName} kritisch of negatief tegenover staat`}
              >
                <ThumbsDown className="w-3 h-3" />
                <span>Kritisch / Negatief ({standpuntStats.negatief})</span>
              </button>

              <button
                type="button"
                onClick={() => setStandpuntFilter("positief")}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                  standpuntFilter === "positief"
                    ? "bg-emerald-600 text-white shadow-2xs"
                    : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/20"
                }`}
                title={`Toon onderwerpen waar ${party.partyName} positief of ondersteunend tegenover staat`}
              >
                <ThumbsUp className="w-3 h-3" />
                <span>Positief / Voor ({standpuntStats.positief})</span>
              </button>

              <button
                type="button"
                onClick={() => setStandpuntFilter("genuanceerd")}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                  standpuntFilter === "genuanceerd"
                    ? "bg-amber-600 text-white shadow-2xs"
                    : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/30 hover:bg-amber-500/20"
                }`}
                title="Toon onderwerpen met een genuanceerd of gemengd standpunt"
              >
                <Scale className="w-3 h-3" />
                <span>Genuanceerd ({standpuntStats.genuanceerd})</span>
              </button>
            </div>
          </div>
        </div>

        {/* Main Agenda Layout: Mobile vertical list + detail; Laptop/PC responsive tile grid above full-width detail */}
        <div className="grid grid-cols-1 gap-6 items-start">
          
          {/* Agenda Topics Overview */}
          <div id="agenda-topics-found-section" className="space-y-3">
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground px-1">
              <span>Gevonden onderwerpen ({filteredTopics.length})</span>
              <span>Klik om stukken in te zien</span>
            </div>

            {loading ? (
              <div className="p-12 text-center bg-card rounded-2xl border border-border">
                <RefreshCw className="w-6 h-6 animate-spin mx-auto text-accent mb-2" />
                <p className="text-xs text-muted-foreground">Vergaderstukken inladen...</p>
              </div>
            ) : filteredTopics.length === 0 ? (
              <div className="p-12 text-center bg-card rounded-2xl border border-dashed border-border space-y-3">
                <FileText className="w-8 h-8 text-muted-foreground mx-auto" />
                <h3 className="font-display text-base text-foreground font-semibold">Geen onderwerpen gevonden</h3>
                <p className="text-xs text-muted-foreground max-w-xs mx-auto">
                  Er zijn geen agendapunten gevonden voor deze selectie. Klik op 'Vergaderstukken Nu Ophalen' om de meest actuele raadsagenda te scrapen.
                </p>
                <Button onClick={handleTriggerScrape} size="sm" variant="outline" className="text-xs">
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                  Nu Scrapen
                </Button>
              </div>
            ) : (
              <div
                className="space-y-2.5 max-h-[720px] overflow-y-auto pr-1 lg:space-y-0 lg:max-h-none lg:overflow-visible lg:pr-0 lg:grid lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 lg:gap-3"
                onScroll={(e) => {
                  const target = e.currentTarget;
                  if (target.scrollTop + target.clientHeight >= target.scrollHeight - 150) {
                    if (filteredTopics.length > visibleTopicsCount) {
                      setVisibleTopicsCount((prev) => Math.min(prev + 20, filteredTopics.length));
                    }
                  }
                }}
              >
                {filteredTopics.slice(0, visibleTopicsCount).map((topic) => {
                  const isSelected = selectedTopic?.id === topic.id;
                  const isBespreek = topic.category === "Oordeelvorming - bespreekstukken";
                  const totalDocs = (topic.documents || []).length;
                  const viewedDocsCount = (topic.documents || []).filter((d) =>
                    d.viewedBy?.some((v) => v.username === user?.username)
                  ).length;
                  const isFullyViewed = totalDocs > 0 && viewedDocsCount === totalDocs;

                  return (
                    <div
                      key={topic.id}
                      onClick={() => handleSelectTopic(topic.id)}
                      className={`p-4 rounded-2xl border text-left cursor-pointer transition-all duration-200 relative group lg:flex lg:flex-col lg:h-full ${
                        isSelected
                          ? "bg-accent/10 border-accent shadow-sm ring-1 ring-accent"
                          : "bg-card hover:bg-muted/40 border-border"
                      }`}
                    >
                      {/* Top labels */}
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {topic.hasRecentDump ? (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/20 text-rose-700 dark:text-rose-400 border border-rose-500/40 flex items-center gap-1 animate-pulse">
                              <AlertTriangle className="w-3 h-3 text-rose-500" />
                              Vrijdagmiddag-dump!
                            </span>
                          ) : topic.hasDocumentDiff ? (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/40 flex items-center gap-1">
                              <AlertCircle className="w-3 h-3 text-amber-500" />
                              Nieuwe Stukken
                            </span>
                          ) : null}
                          {topic.hasNewDocumentsSinceCompile && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-purple-500/20 text-purple-700 dark:text-purple-300 border border-purple-500/40 flex items-center gap-1">
                              Update na compilatie
                            </span>
                          )}
                          {topic.isParked ? (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/40 flex items-center gap-1">
                              <PauseCircle className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                              Geparkeerd
                            </span>
                          ) : isBespreek ? (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                              Bespreekstuk
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-muted text-muted-foreground">
                              {topic.category}
                            </span>
                          )}
                          {topic.isArchived && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-muted/80 text-muted-foreground">
                              Archief
                            </span>
                          )}
                          {topic.compiledDossier && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-accent/15 text-accent border border-accent/30 flex items-center gap-1">
                              <Sparkles className="w-2.5 h-2.5" />
                              Dossier
                            </span>
                          )}

                        </div>
                        <span className="text-[10.5px] font-medium text-muted-foreground shrink-0">
                          {topic.meetingDateDisplay || topic.meetingDate}
                        </span>
                      </div>

                      {/* Title (not bold) */}
                      <h3 className="font-normal text-sm text-foreground mb-2 line-clamp-2 leading-snug">
                        {topic.title}
                      </h3>

                      {/* Parked reason callout if parked */}
                      {topic.isParked && topic.parkedReason && (
                        <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2 py-1 rounded-md mb-2 italic line-clamp-2">
                          Reden: "{topic.parkedReason}"
                        </div>
                      )}

                      {/* Standpunt badges preview */}
                      {topic.standpuntSummary && topic.standpuntSummary.total > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap mb-2">
                          {topic.standpuntSummary.negatiefCount > 0 && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-400 border border-rose-500/30 flex items-center gap-1">
                              <ThumbsDown className="w-2.5 h-2.5 text-rose-600 dark:text-rose-400" />
                              <span>{topic.standpuntSummary.negatiefCount} Kritisch</span>
                            </span>
                          )}
                          {topic.standpuntSummary.positiefCount > 0 && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                              <ThumbsUp className="w-2.5 h-2.5 text-emerald-600 dark:text-emerald-400" />
                              <span>{topic.standpuntSummary.positiefCount} Positief</span>
                            </span>
                          )}
                          {topic.standpuntSummary.genuanceerdCount > 0 && topic.standpuntSummary.negatiefCount === 0 && topic.standpuntSummary.positiefCount === 0 && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30 flex items-center gap-1">
                              <Scale className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
                              <span>Genuanceerd</span>
                            </span>
                          )}
                        </div>
                      )}

                      {/* Footer Info: Assignment & Read Progress */}
                      <div className="flex items-center justify-between pt-2.5 border-t border-border/50 text-[11px] gap-2 lg:mt-auto">
                        {/* Assignee */}
                        <div className="flex items-center gap-1.5 min-w-0 truncate text-foreground/85">
                          <UserCheck className="w-3.5 h-3.5 text-accent shrink-0" />
                          <span className="truncate">
                            {topic.assignedName ? (
                              <span className="font-medium text-accent">{topic.assignedName}</span>
                            ) : (
                              <span className="text-muted-foreground italic">Nog niet verdeeld</span>
                            )}
                          </span>
                        </div>

                        {/* Document read status & ZIP export */}
                        <div className="flex items-center gap-2 shrink-0">
                          {/* Quick Park / Unpark Action */}
                          {isCouncilOrAdmin && (
                            topic.isParked ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleUnparkTopic(topic.id);
                                }}
                                className="px-2 py-0.5 rounded-md text-[10.5px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/25 border border-emerald-500/30 flex items-center gap-1 transition-colors"
                                title="Parkering opheffen (terug naar Oordeelvorming - Bespreekstukken)"
                              >
                                <RotateCcw className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                <span>Herstel</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenParkModal(topic);
                                }}
                                className="px-1.5 py-0.5 rounded-md text-[10.5px] text-muted-foreground hover:text-amber-700 dark:hover:text-amber-400 hover:bg-amber-500/10 transition-colors flex items-center gap-1"
                                title="Parkeer dit onderwerp (reden verplicht)"
                              >
                                <PauseCircle className="w-3 h-3 text-amber-500" />
                                <span className="hidden sm:inline 2xl:hidden">Parkeer</span>
                              </button>
                            )
                          )}

                          {totalDocs > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleExportTopicZip(topic);
                              }}
                              disabled={exportingTopicZipId === topic.id}
                              className="p-1 rounded-md text-muted-foreground hover:text-accent hover:bg-accent/10 transition-colors"
                              title={`Download alle ${totalDocs} document(en) in .zip`}
                            >
                              <Download className={`w-3.5 h-3.5 ${exportingTopicZipId === topic.id ? "animate-bounce text-accent" : ""}`} />
                            </button>
                          )}
                          {totalDocs > 0 && (
                            <span
                              className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${
                                isFullyViewed
                                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                  : viewedDocsCount > 0
                                  ? "bg-amber-500/15 text-amber-600"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              <FileCheck className="w-3 h-3" />
                              <span>
                                {viewedDocsCount}/{totalDocs}
                              </span>
                            </span>
                          )}
                          {(topic.notes || []).length > 0 && (
                            <span className="flex items-center gap-0.5 text-muted-foreground font-semibold">
                              <MessageSquare className="w-3 h-3 text-accent" />
                              <span>{(topic.notes || []).length}</span>
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {filteredTopics.length > visibleTopicsCount && (
                  <div className="pt-2 text-center lg:col-span-full lg:pt-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setVisibleTopicsCount((prev) => Math.min(prev + 20, filteredTopics.length))}
                      className="w-full text-xs text-muted-foreground hover:text-foreground bg-muted/40 hover:bg-muted/70 border border-dashed border-border py-2.5 rounded-xl transition-all font-semibold"
                    >
                      Toon volgende 20 agendapunten ({filteredTopics.length - visibleTopicsCount} resterend)
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Topic Details, Document Viewer & Fractienotities */}
          <div id="agenda-topic-detail-section" className="space-y-6 scroll-mt-24">
            {selectedTopic ? (
              <div className="bg-card rounded-2xl border border-border p-6 shadow-sm space-y-6">
                
                {/* Header & Category info */}
                <div className="border-b border-border/80 pb-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider ${
                        selectedTopic.isParked
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30"
                          : "bg-accent/15 text-accent border border-accent/30"
                      }`}>
                        {selectedTopic.isParked ? "Geparkeerd" : selectedTopic.category}
                      </span>
                      {selectedTopic.meetingType && (
                        <span className="text-xs text-muted-foreground">
                          • {selectedTopic.meetingType}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
                      <span className="text-xs text-muted-foreground flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-accent" />
                        {selectedTopic.meetingDateDisplay || selectedTopic.meetingDate}
                      </span>
                      {selectedTopic.documents && selectedTopic.documents.length > 0 && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleExportTopicZip(selectedTopic)}
                          disabled={exportingTopicZipId === selectedTopic.id}
                          className="h-7 px-2.5 text-xs rounded-lg border-accent/40 bg-accent/5 hover:bg-accent/15 text-accent font-semibold flex items-center gap-1.5 transition-all shadow-2xs"
                          title="Download alle vergaderstukken van dit onderwerp in één .ZIP bestand"
                        >
                          <Download className={`w-3.5 h-3.5 ${exportingTopicZipId === selectedTopic.id ? "animate-bounce" : ""}`} />
                          <span>{exportingTopicZipId === selectedTopic.id ? "Exporteren..." : "Export ZIP"}</span>
                        </Button>
                      )}

                      {isCouncilOrAdmin && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setActivePanelTab("vragenformulator");
                          }}
                          className="h-7 px-2.5 text-xs rounded-lg border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-400 font-semibold flex items-center gap-1.5 transition-all shadow-2xs"
                          title="Start het opstellen van schriftelijke vragen (Art. 41 RvO) op basis van dit agendapunt"
                        >
                          <FileQuestion className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          <span>Schriftelijke Vragen (Art. 41)</span>
                        </Button>
                      )}

                      {/* Park / Unpark Action Button */}
                      {isCouncilOrAdmin && (
                        selectedTopic.isParked ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleUnparkTopic(selectedTopic.id)}
                            className="h-7 px-2.5 text-xs rounded-lg border-emerald-500/50 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 font-semibold flex items-center gap-1.5 transition-all shadow-2xs"
                            title="Parkering opheffen en terugzetten naar Oordeelvorming - Bespreekstukken"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            <span>Parkering Opheffen</span>
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleOpenParkModal(selectedTopic)}
                            className="h-7 px-2.5 text-xs rounded-lg border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-400 font-semibold flex items-center gap-1.5 transition-all shadow-2xs"
                            title="Parkeer dit onderwerp (reden verplicht)"
                          >
                            <PauseCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                            <span>Parkeren</span>
                          </Button>
                        )
                      )}
                    </div>
                  </div>

                  <h2 className="text-xl sm:text-2xl font-display font-bold text-foreground leading-snug">
                    {selectedTopic.title}
                  </h2>

                  <div className="text-xs text-muted-foreground mt-1 flex items-center gap-2">
                    <span>Vergadering: {selectedTopic.meetingTitle}</span>
                    {selectedTopic.sourceUrl && (
                      <a
                        href={selectedTopic.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-accent hover:underline font-semibold"
                      >
                        Bronpagina <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>

                {/* 📌 Geparkeerd Status Banner */}
                {selectedTopic.isParked && (
                  <div className="p-4 rounded-xl bg-amber-500/10 border-2 border-amber-500/40 text-xs space-y-2.5 animate-fade-in">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-bold text-amber-800 dark:text-amber-300 text-sm">
                        <PauseCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                        <span>GEPARKEERD ONDERWERP</span>
                      </div>
                      {isCouncilOrAdmin && (
                        <Button
                          size="sm"
                          onClick={() => handleUnparkTopic(selectedTopic.id)}
                          className="h-7 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 shadow-xs"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Parkering Opheffen & Terugzetten naar Bespreekstukken</span>
                        </Button>
                      )}
                    </div>
                    <div className="bg-card/90 rounded-lg p-3 border border-amber-500/20 space-y-1">
                      <div className="text-[10.5px] font-bold text-amber-800 dark:text-amber-300 uppercase tracking-wide">
                        Opgegeven reden voor parkeren:
                      </div>
                      <p className="text-xs text-foreground font-medium italic">
                        "{selectedTopic.parkedReason || "Geen toelichting opgegeven."}"
                      </p>
                    </div>
                    {(selectedTopic.parkedBy || selectedTopic.parkedAt) && (
                      <div className="text-[11px] text-muted-foreground flex items-center gap-1.5 pt-0.5">
                        <Clock className="w-3.5 h-3.5 text-amber-600" />
                        <span>
                          Geparkeerd door <strong>{selectedTopic.parkedBy || "Fractielid"}</strong>
                          {selectedTopic.parkedAt && ` op ${new Date(selectedTopic.parkedAt).toLocaleString("nl-NL", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}`}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* 🚨 Topic-Specifieke Vrijdagmiddag-Dump Alert Box */}
                {(selectedTopic.hasRecentDump || selectedTopic.hasDocumentDiff || (selectedTopic.diffAlerts && selectedTopic.diffAlerts.some((a) => !a.dismissed))) && (
                  <div className="p-4 rounded-xl bg-rose-500/10 border-2 border-rose-500/40 text-xs space-y-2.5 animate-fade-in">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-bold text-rose-700 dark:text-rose-400 text-sm">
                        <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 animate-pulse shrink-0" />
                        <span>
                          {selectedTopic.hasRecentDump
                            ? "VRIJDAGMIDDAG-DUMP: Nieuwe documenten toegevoegd kort voor de vergadering!"
                            : "UPDATE DETECTIE: Gewijzigde of nieuwe raadsstukken gevonden!"}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleDismissTopicDiff(selectedTopic.id)}
                        disabled={dismissingTopicId === selectedTopic.id}
                        className="h-7 text-[11px] font-semibold border-rose-500/40 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20"
                      >
                        {dismissingTopicId === selectedTopic.id ? (
                          <span className="flex items-center gap-1.5">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Bezig...
                          </span>
                        ) : (
                          "Markeer als Gecontroleerd"
                        )}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      De {councilSourceLabel} Diff-Checker heeft geconstateerd dat de documentstructuur van dit agendapunt is gewijzigd na de initiële publicatie. Bekijk de nieuw toegevoegde documenten hieronder zorgvuldig.
                    </p>
                    {selectedTopic.diffAlerts && selectedTopic.diffAlerts.length > 0 && (
                      <div className="pt-2 border-t border-rose-500/20 space-y-1">
                        {selectedTopic.diffAlerts.filter((a) => !a.dismissed).map((alert) => (
                          <div key={alert.id} className="text-foreground/90 pl-3 border-l-2 border-rose-500 text-[11.5px]">
                            <span className="font-semibold">{alert.summary}</span>
                            {alert.detectedAt && (
                              <span className="text-[10px] text-muted-foreground ml-2">
                                (Gedetecteerd: {new Date(alert.detectedAt).toLocaleString("nl-NL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Assignment Box */}
                <div className="p-4 rounded-xl bg-muted/40 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      <UserCheck className="w-4 h-4 text-accent" />
                      <span>Verantwoordelijk Fractielid:</span>
                    </div>
                    {selectedTopic.assignedName ? (
                      <div className="flex items-center gap-2 mt-2">
                        <div className="w-7 h-7 rounded-full overflow-hidden bg-muted shrink-0 border border-accent/30">
                          <img
                            src={selectedTopic.assignedMemberAvatar || "/assets/sammy.png"}
                            alt={selectedTopic.assignedName}
                            className="w-full h-full object-cover"
                            onError={(e) => {
                              (e.target as HTMLImageElement).src = "/assets/sammy.png";
                            }}
                          />
                        </div>
                        <span className="text-xs font-medium text-foreground">
                          {selectedTopic.assignedName}
                          <span className="text-muted-foreground ml-1.5 font-normal">
                            • {selectedTopic.assignedMemberRole || "Fractielid"}
                          </span>
                        </span>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground mt-1 italic">
                        Dit onderwerp is nog door niemand binnen de fractie geadopteerd.
                      </p>
                    )}
                  </div>

                  {/* Toewijzen Dropdown */}
                  <div className="w-full sm:w-64 shrink-0">
                    <div className="space-y-1">
                      <Select
                        value={selectedTopic.assignedTo || "none"}
                        onValueChange={(val) => handleAssignTopic(selectedTopic.id, val)}
                      >
                        <SelectTrigger className="h-9 text-xs rounded-xl bg-background border-border">
                          <SelectValue placeholder="Kies raadslid..." />
                        </SelectTrigger>
                        <SelectContent className="text-xs">
                          <SelectItem value="none">Geen (Onverdeeld)</SelectItem>
                          {councilMembers.map((m) => (
                            <SelectItem key={m.username} value={m.username}>
                              {m.fullName} (@{m.username})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {councilMembers.length === 0 && (
                        <p className="text-[10px] text-muted-foreground italic">
                          Geen (burger)raadsleden geregistreerd.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* 🏛️ Standpunten & Partijlijn Koppeling (Positief / Negatief / Genuanceerd) */}
                <TopicStandpuntenSection
                  topic={selectedTopic}
                  token={token}
                  otherPartiesManifestos={configuredOtherParties}
                  onTopicUpdated={updateTopic}
                  onOpenDocumentViewer={(doc) => {
                    setActiveDoc({ doc, topic: selectedTopic });
                  }}
                />

                {/* ⚙️ Zero-Hallucination Ondersteuningsdossier per agendapunt */}
                <SupportDossierPanel
                  topic={selectedTopic}
                  token={token}
                  otherPartiesManifestos={configuredOtherParties}
                  onDossierUpdated={updateTopic}
                  onOpenDocumentViewer={(doc, page) => {
                    setSecureViewerDoc(doc);
                    setSecureViewerPage(page || 1);
                  }}
                  onOpenDossierTab={(slug) => {
                    setSearchParams((prev) => {
                      const next = new URLSearchParams(prev);
                      next.set("tab", "dossiers");
                      next.set("dossier", slug);
                      if (selectedTopicId) next.set("topic", selectedTopicId);
                      return next;
                    });
                    setActivePanelTab("dossiers");
                  }}
                  onAppendToInbreng={async (textToAppend, target) => {
                    if (!selectedTopic) return;
                    if (target === "markt") {
                      const current = selectedTopic.bijdragePolitiekeMarkt || "";
                      const next = current ? `${current}\n\n${textToAppend}` : textToAppend;
                      setPolitiekeMarktText(next);
                      await handleDirectSaveContribution(selectedTopic.id, { bijdragePolitiekeMarkt: next });
                    } else {
                      const current = selectedTopic.bijdrageRaadsvergadering || "";
                      const next = current ? `${current}\n\n${textToAppend}` : textToAppend;
                      setRaadsvergaderingText(next);
                      await handleDirectSaveContribution(selectedTopic.id, { bijdrageRaadsvergadering: next });
                    }
                  }}
                />

                {/* ⚖️ Amendementen-Scanner op Raadsvoorstellen (RaadKijker + Gemini Anti-Hallucinatie) */}
                <TopicAmendmentScannerPanel
                  topic={selectedTopic}
                  token={token}
                  onNavigateToSharedMotion={(motionId) => {
                    setSelectedSharedMotionId(motionId);
                    setSearchParams(
                      (prev) => {
                        const next = new URLSearchParams(prev);
                        next.set("tab", "gedeelde-omgeving");
                        next.set("motion", motionId);
                        return next;
                      },
                      { preventScrollReset: true }
                    );
                    setActivePanelTab("gedeelde-omgeving");
                  }}
                />

                {/* Fractie Bijdragen & Behandeling Actieknoppen */}

                <div className="p-4 rounded-xl bg-background border border-border/90 shadow-2xs space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4 text-accent" />
                      <span>Fractie-Inbreng & Behandeling</span>
                    </div>
                    {selectedTopic.status === "hamerstuk_afgehandeld" ? (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Afgehandeld als hamerstuk {selectedTopic.hamerstukAfgehandeldBy ? `door ${selectedTopic.hamerstukAfgehandeldBy}` : ""}
                      </span>
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground border border-border">
                        In behandeling (Bespreekstuk)
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Knop 1: Bijdrage Politieke Markt */}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setIsPolitiekeMarktModalOpen(true);
                      }}
                      className="h-auto py-2.5 px-3.5 text-xs rounded-xl border-accent/40 bg-accent/5 hover:bg-accent/15 text-foreground justify-start text-left flex items-start gap-2.5 group transition-all"
                    >
                      <MessageSquare className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-accent group-hover:underline flex items-center justify-between">
                          <span>Bijdrage Politieke Markt</span>
                          {selectedTopic.bijdragePolitiekeMarktStructured || selectedTopic.bijdragePolitiekeMarkt ? (
                            <span className="text-[10px] bg-accent/20 px-1.5 py-0.2 rounded font-semibold text-accent">6-Vaks Ingevuld</span>
                          ) : (
                            <span className="text-[10px] text-muted-foreground font-normal">Nog leeg</span>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground line-clamp-1 mt-0.5">
                          {selectedTopic.bijdragePolitiekeMarktStructured
                            ? `Pijn: ${selectedTopic.bijdragePolitiekeMarktStructured.pijn || ""} | Spons: ${selectedTopic.bijdragePolitiekeMarktStructured.spons || ""}`
                            : (selectedTopic.bijdragePolitiekeMarkt || "6-vaks model: Pijn, Eis, Pivot & Spons, Klemzet, Dictum...")}
                        </p>
                      </div>
                    </Button>

                    {/* Knop 2: Bijdrage Raadsvergadering */}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setIsRaadsvergaderingModalOpen(true);
                      }}
                      className="h-auto py-2.5 px-3.5 text-xs rounded-xl border-border bg-card hover:bg-muted/40 text-foreground justify-start text-left flex items-start gap-2.5 group transition-all"
                    >
                      <FileCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-foreground group-hover:text-accent flex items-center justify-between">
                          <span>Bijdrage Raadsvergadering</span>
                          {selectedTopic.bijdrageRaadsvergaderingStructured || selectedTopic.bijdrageRaadsvergadering ? (
                            <span className="text-[10px] bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.2 rounded font-semibold">6-Vaks Ingevuld</span>
                          ) : (
                            <span className="text-[10px] text-muted-foreground font-normal">Nog leeg</span>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground line-clamp-1 mt-0.5">
                          {selectedTopic.bijdrageRaadsvergaderingStructured
                            ? `Pijn: ${selectedTopic.bijdrageRaadsvergaderingStructured.pijn || ""} | Spons: ${selectedTopic.bijdrageRaadsvergaderingStructured.spons || ""}`
                            : (selectedTopic.bijdrageRaadsvergadering || "6-vaks model: Pijn, Eis, Pivot & Spons, Klemzet, Dictum...")}
                        </p>
                      </div>
                    </Button>
                  </div>
                </div>

                {/* Documentenlijst (Direct te bekijken en af te vinken) */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display font-bold text-base text-foreground flex items-center gap-2">
                      <FileText className="w-4 h-4 text-accent" />
                      <span>Bijbehorende Vergaderstukken ({(selectedTopic.documents || []).length})</span>
                      {loadingTopicDetail && (
                        <RefreshCw className="w-3 h-3 text-accent animate-spin" title="Documentdetails ophalen..." />
                      )}
                    </h3>
                    <div className="flex items-center gap-2">
                      {((selectedTopic.documents || []).length > 0 || Boolean(selectedTopic.compiledDossier)) && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleExportTopicZip(selectedTopic)}
                          disabled={exportingTopicZipId === selectedTopic.id}
                          className="h-7 px-2.5 text-xs rounded-lg border-border hover:border-accent/40 bg-card hover:bg-muted text-foreground flex items-center gap-1.5 transition-all shadow-2xs"
                          title="Download alle agendastukken, steundossierbestanden en het standpuntenoverzicht per document in 1 ZIP-archief"
                        >
                          <Download className={`w-3.5 h-3.5 text-accent ${exportingTopicZipId === selectedTopic.id ? "animate-bounce" : ""}`} />
                          <span className="font-medium text-[11.5px]">{exportingTopicZipId === selectedTopic.id ? "Inpakken..." : "Download alles (.zip)"}</span>
                        </Button>
                      )}
                      <span className="text-xs text-muted-foreground hidden sm:inline">
                        Vink aan zodra doorgenomen
                      </span>
                    </div>
                  </div>

                  {(selectedTopic.documents || []).length === 0 ? (
                    <div className="p-4 rounded-xl bg-muted/20 border border-dashed border-border text-center text-xs text-muted-foreground">
                      {loadingTopicDetail ? "Bijbehorende stukken inladen..." : "Geen afzonderlijke PDF bijlagen gekoppeld aan dit agendapunt."}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {(selectedTopic.documents || []).map((doc) => {
                        const isViewedByMe = doc.viewedBy?.some((v) => v.username === user?.username);
                        const otherViewers = (doc.viewedBy || []).filter((v) => v.username !== user?.username);
                        const docOtherParties = (() => {
                          if (Array.isArray(configuredOtherParties)) {
                            if (configuredOtherParties.length === 0) return [];
                            if (
                              Array.isArray(doc.otherPartiesStances) &&
                              doc.otherPartiesStances.length === configuredOtherParties.length &&
                              doc.otherPartiesStances.every(
                                (item, idx) => item.partyId === configuredOtherParties[idx]?.partyId
                              )
                            ) {
                              return doc.otherPartiesStances;
                            }
                            return matchOtherPartiesForDocument(doc, selectedTopic, configuredOtherParties);
                          }
                          if (Array.isArray(doc.otherPartiesStances)) {
                            return doc.otherPartiesStances;
                          }
                          return isDefaultOsl ? matchOtherPartiesForDocument(doc, selectedTopic) : [];
                        })();
                        const isDocPartiesExpanded = Boolean(expandedDocParties[doc.id]);
                        const docMatchedPartiesCount = docOtherParties.filter((p) => p.stance !== "geen_standpunt").length;
                        const docTotalPartiesCount = docOtherParties.length;

                        return (
                          <div
                            key={doc.id}
                            className={`p-3.5 rounded-xl border flex flex-col gap-3 transition-all ${
                              isViewedByMe
                                ? "bg-emerald-500/5 border-emerald-500/20"
                                : "bg-card border-border/80 hover:border-accent/40"
                            }`}
                          >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="flex items-start gap-3 min-w-0">
                              <button
                                type="button"
                                onClick={() => handleToggleDocViewed(selectedTopic.id, doc.id, !!isViewedByMe)}
                                className={`mt-0.5 p-1 rounded-lg transition-colors ${
                                  isViewedByMe
                                    ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-400"
                                    : "bg-muted text-muted-foreground hover:text-foreground"
                                }`}
                                title={isViewedByMe ? "Klik om op ongelezen te zetten" : "Klik om te markeren als bekeken"}
                              >
                                {isViewedByMe ? (
                                  <CheckCircle2 className="w-4 h-4" />
                                ) : (
                                  <Circle className="w-4 h-4" />
                                )}
                              </button>

                              <div className="min-w-0">
                                <div className="font-semibold text-xs text-foreground truncate flex items-center gap-1.5 flex-wrap" title={doc.title}>
                                  <span>{doc.title}</span>
                                  {doc.isLateDump && (
                                    <span className="px-1.5 py-0.2 rounded text-[9.5px] font-bold bg-rose-500/20 text-rose-700 dark:text-rose-400 border border-rose-500/40 inline-flex items-center gap-1 shrink-0 animate-pulse">
                                      <AlertTriangle className="w-2.5 h-2.5" />
                                      Vrijdagmiddag-dump
                                    </span>
                                  )}
                                  {doc.isNewAfterCompile && !doc.isLateDump && (
                                    <span className="px-1.5 py-0.2 rounded text-[9.5px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/40 inline-flex items-center gap-1 shrink-0">
                                      <AlertCircle className="w-2.5 h-2.5" />
                                      Nieuw na compilatie
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-2 flex-wrap">
                                  <span className="uppercase font-mono text-[10px] px-1.5 py-0.2 bg-muted rounded">
                                    {doc.fileType || "PDF"}
                                  </span>
                                  {doc.firstDetectedAt && (
                                    <span className="text-[10px] text-muted-foreground">
                                      Toegevoegd: {new Date(doc.firstDetectedAt).toLocaleDateString("nl-NL")}
                                    </span>
                                  )}
                                  {doc.viewedBy && doc.viewedBy.length > 0 && (
                                    <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                                      Bekeken door: {doc.viewedBy.map((v) => v.fullName || v.username).join(", ")}
                                    </span>
                                  )}
                                </div>

                                {/* Matched standpunten for this specific document */}
                                {doc.matchedStandpunten && doc.matchedStandpunten.length > 0 && (
                                  <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
                                    {doc.matchedStandpunten.map((dsp, dIdx) => (
                                      <Link
                                        key={dIdx}
                                        to={`/standpunten?hoofdstuk=${dsp.hoofdstukNr}&standpunt=${dsp.standpuntNr}`}
                                        className={`px-2 py-0.5 rounded text-[10px] font-semibold inline-flex items-center gap-1 border transition-all hover:scale-105 ${
                                          dsp.stance === "negatief"
                                            ? "bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-500/30 hover:bg-rose-500/25"
                                            : dsp.stance === "positief"
                                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/25"
                                            : "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/25"
                                        }`}
                                        title={`Standpunt H${dsp.hoofdstukNr}.${dsp.standpuntNr}: ${dsp.standpuntTitel}${dsp.matchedReason ? `\n${dsp.matchedReason}` : (dsp as any).explanation ? `\n${(dsp as any).explanation}` : ''}${dsp.citedPassage ? `\n\nCitaat: "${dsp.citedPassage}"` : ''}`}
                                      >
                                        {dsp.stance === "negatief" ? (
                                          <ThumbsDown className="w-2.5 h-2.5 text-rose-600 dark:text-rose-400" />
                                        ) : dsp.stance === "positief" ? (
                                          <ThumbsUp className="w-2.5 h-2.5 text-emerald-600 dark:text-emerald-400" />
                                        ) : (
                                          <Scale className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
                                        )}
                                        <span>H{dsp.hoofdstukNr}.{dsp.standpuntNr} {dsp.standpuntTitel}</span>
                                        <ExternalLink className="w-2.5 h-2.5 opacity-60 ml-0.5" />
                                      </Link>
                                    ))}
                                  </div>
                                )}

                                {/* Toggle button for per-document other parties stances */}
                                <div className="mt-2">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedDocParties((prev) => ({
                                        ...prev,
                                        [doc.id]: !prev[doc.id],
                                      }))
                                    }
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10.5px] font-medium bg-muted/60 hover:bg-muted text-foreground border border-border/80 transition-colors cursor-pointer"
                                  >
                                    <Users className="w-3 h-3 text-accent shrink-0" />
                                    <span>
                                      {docTotalPartiesCount > 0
                                        ? `Posities andere partijen bij dit stuk (${docMatchedPartiesCount}/${docTotalPartiesCount} met programmapassage)`
                                        : "Posities andere partijen bij dit stuk (nog niet ingesteld)"}
                                    </span>
                                    {isDocPartiesExpanded ? (
                                      <ChevronUp className="w-3 h-3 text-muted-foreground" />
                                    ) : (
                                      <ChevronDown className="w-3 h-3 text-muted-foreground" />
                                    )}
                                  </button>
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                              {/* Open in modal viewer */}
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  const fullTopic = selectedTopic;
                                  const cachedDoc = (fullTopic.documents || []).find((d: any) => String(d.id) === String(doc.id));
                                  const effectiveUrl = resolveClientDocUrl(cachedDoc || doc, fullTopic);
                                  const mergedDoc = {
                                    ...doc,
                                    ...(cachedDoc || {}),
                                    url: effectiveUrl || doc.url || "",
                                  };
                                  setActiveDoc({ doc: mergedDoc, topic: fullTopic });
                                }}
                                className="h-8 text-xs px-3 border-accent/40 text-accent hover:bg-accent/10 rounded-lg cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5 mr-1" />
                                Inzien
                              </Button>

                              {/* Direct download link */}
                              {(() => {
                                const effectiveUrl = resolveClientDocUrl(doc, selectedTopic);
                                const isAvailable = Boolean(effectiveUrl);

                                return (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    asChild={isAvailable}
                                    disabled={!isAvailable}
                                    className="h-8 text-xs px-2.5 text-muted-foreground hover:text-foreground rounded-lg"
                                  >
                                    {isAvailable ? (
                                      <a href={effectiveUrl} target="_blank" rel="noreferrer" title="Open originele link">
                                        <ExternalLink className="w-3.5 h-3.5" />
                                      </a>
                                    ) : (
                                      <span title="Originele link niet beschikbaar">
                                        <ExternalLink className="w-3.5 h-3.5 opacity-40" />
                                      </span>
                                    )}
                                  </Button>
                                );
                              })()}
                            </div>
                            </div>

                            {/* Uitvouwbaar overzicht van andere partijen voor dit specifieke vergaderstuk */}
                            {isDocPartiesExpanded && (
                              <div className="pt-3 border-t border-border/60 space-y-2.5">
                                {docOtherParties.length === 0 ? (
                                  <div className="p-3 rounded-lg border border-dashed border-border bg-muted/20 text-xs text-muted-foreground flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <span>
                                      Er zijn nog geen andere raadsfracties ingesteld voor deze gemeente. Configureer ze in Partij-instellingen → Raadsfracties &amp; Programma&apos;s.
                                    </span>
                                    <Link
                                      to="/admin"
                                      className="inline-flex items-center gap-1 text-accent font-semibold hover:underline shrink-0"
                                    >
                                      <span>Naar Partij-instellingen</span>
                                      <ExternalLink className="w-3 h-3" />
                                    </Link>
                                  </div>
                                ) : (
                                  <>
                                <div className="flex items-center justify-between flex-wrap gap-2">
                                  <span className="text-[11px] font-semibold text-foreground flex items-center gap-1.5">
                                    <Scale className="w-3.5 h-3.5 text-accent" />
                                    Hoe benaderen andere partijen &ldquo;{doc.title}&rdquo; o.b.v. hun verkiezingsprogramma?
                                  </span>
                                  <span className="text-[10px] text-muted-foreground">
                                    {docOtherParties.map((p) => p.partyName).join(" • ")}
                                  </span>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                  {docOtherParties.map((partyItem) => {
                                    const isPos = partyItem.stance === "positief";
                                    const isNeg = partyItem.stance === "negatief";
                                    const isGen = partyItem.stance === "genuanceerd";

                                    const cardBorder = isPos
                                      ? "border-emerald-500/30 bg-emerald-500/[0.04]"
                                      : isNeg
                                      ? "border-rose-500/30 bg-rose-500/[0.04]"
                                      : isGen
                                      ? "border-amber-500/30 bg-amber-500/[0.04]"
                                      : "border-border/60 bg-muted/15";

                                    const badgeCls = isPos
                                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
                                      : isNeg
                                      ? "bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-500/30"
                                      : isGen
                                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30"
                                      : "bg-muted text-muted-foreground border-border";

                                    return (
                                      <div
                                        key={partyItem.partyId}
                                        className={`p-2.5 rounded-lg border ${cardBorder} flex flex-col justify-between gap-1.5`}
                                      >
                                        <div className="space-y-1">
                                          <div className="flex items-center justify-between gap-1.5 flex-wrap">
                                            <span className="font-display font-bold text-[11px] px-1.5 py-0.5 rounded bg-background border border-border text-foreground">
                                              {partyItem.partyName}
                                            </span>
                                            <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold border inline-flex items-center gap-1 ${badgeCls}`}>
                                              {isPos && <ThumbsUp className="w-2.5 h-2.5" />}
                                              {isNeg && <ThumbsDown className="w-2.5 h-2.5" />}
                                              {isGen && <Scale className="w-2.5 h-2.5" />}
                                              <span>{partyItem.stanceLabel}</span>
                                            </span>
                                          </div>

                                          <p className="text-[11px] text-foreground/90 leading-relaxed">
                                            {partyItem.explanation}
                                          </p>

                                          {partyItem.verbatimQuote ? (
                                            <div className="mt-1 p-2 rounded bg-background/90 border-l-2 border-accent border border-border/50 text-[10.5px] space-y-0.5">
                                              <div className="flex items-center justify-between text-[9.5px] font-semibold text-accent">
                                                <span>Citaat verkiezingsprogramma:</span>
                                                {partyItem.chapterOrSection && (
                                                  <span className="font-mono text-muted-foreground">{partyItem.chapterOrSection}</span>
                                                )}
                                              </div>
                                              <p className="italic text-foreground/90">
                                                &ldquo;{partyItem.verbatimQuote}&rdquo;
                                              </p>
                                            </div>
                                          ) : (
                                            <p className="text-[10.5px] text-muted-foreground italic">
                                              Het verkiezingsprogramma van {partyItem.partyName} zegt niets specifieks over dit raadsstuk.
                                            </p>
                                          )}
                                        </div>

                                        {partyItem.programPdfUrl && (
                                          <div className="pt-1 border-t border-border/40 flex justify-end">
                                            <a
                                              href={partyItem.programPdfUrl}
                                              target="_blank"
                                              rel="noreferrer"
                                              className="inline-flex items-center gap-1 text-[10px] text-accent hover:underline"
                                            >
                                              <span>Programma PDF</span>
                                              <ExternalLink className="w-2.5 h-2.5" />
                                            </a>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Fractienotities & Interne Afstemming */}
                <div className="pt-4 border-t border-border/80 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display font-bold text-base text-foreground flex items-center gap-2">
                      <MessageSquare className="w-4 h-4 text-accent" />
                      <span>Fractienotities & Standpuntbepaling ({selectedTopic.notes.length})</span>
                    </h3>
                    <span className="text-xs text-muted-foreground">
                      Zichtbaar voor de fractie
                    </span>
                  </div>

                  {/* Bestaande notities */}
                  {selectedTopic.notes.length === 0 ? (
                    <div className="p-4 rounded-xl bg-muted/20 border border-dashed border-border text-center text-xs text-muted-foreground">
                      Nog geen notities of vragen geplaatst bij dit raadsvoorstel.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {selectedTopic.notes.map((note) => {
                        const isMemberFeedback = note.source === "ledenfeedback";
                        const isAuthor = note.authorUsername === user?.username;
                        const canDelete = isAuthor || user?.role === "admin";

                        return (
                          <div
                            key={note.id}
                            className={`p-3.5 rounded-xl border space-y-1.5 transition-all ${
                              isMemberFeedback
                                ? "bg-blue-500/5 border-blue-500/30"
                                : "bg-muted/40 border-border/70"
                            }`}
                          >
                            <div className="flex items-center justify-between text-xs flex-wrap gap-2">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-foreground">
                                  {note.authorName || note.authorUsername}
                                </span>
                                {isMemberFeedback && (
                                  <span className="text-[10px] px-2 py-0.5 bg-blue-500/15 text-blue-600 dark:text-blue-400 rounded-full font-bold border border-blue-500/30">
                                    Ledenfeedback / Inbreng
                                  </span>
                                )}
                                {note.memberEmail && (
                                  <span className="text-[10.5px] text-muted-foreground">
                                    ({note.memberEmail})
                                  </span>
                                )}
                                {note.documentTitle && (
                                  <span className="text-[10.5px] px-2 py-0.5 bg-accent/15 text-accent rounded-full font-medium truncate max-w-xs">
                                    Bij stuk: {note.documentTitle}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] text-muted-foreground">
                                  {new Date(note.createdAt).toLocaleString("nl-NL", {
                                    day: "numeric",
                                    month: "short",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </span>
                                {canDelete && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteNote(selectedTopic.id, note.id)}
                                    className="text-muted-foreground hover:text-destructive p-0.5 rounded transition-colors"
                                    title="Notitie verwijderen"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                            <p className="text-xs text-foreground/90 leading-relaxed whitespace-pre-wrap">
                              {note.note}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Nieuwe notitie invoer */}
                  <div className="p-4 rounded-xl bg-background border border-border/80 space-y-3 shadow-2xs">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                        <Plus className="w-3.5 h-3.5 text-accent" />
                        <span>Notitie toevoegen voor de fractie</span>
                      </label>

                      {/* Optioneel koppelen aan document */}
                      {(selectedTopic.documents || []).length > 0 && (
                        <div className="w-48">
                          <Select
                            value={noteTargetDocId || "none"}
                            onValueChange={(v) => setNoteTargetDocId(v === "none" ? null : v)}
                          >
                            <SelectTrigger className="h-7 text-[11px] rounded-lg">
                              <SelectValue placeholder="Koppel aan stuk..." />
                            </SelectTrigger>
                            <SelectContent className="text-xs">
                              <SelectItem value="none">Algemeen agendapunt</SelectItem>
                              {(selectedTopic.documents || []).map((d) => (
                                <SelectItem key={d.id} value={d.id}>
                                  {d.title}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                    </div>

                    <Textarea
                      rows={3}
                      value={newNoteText}
                      onChange={(e) => setNewNoteText(e.target.value)}
                      placeholder="Bijv. Vragen over financiële onderbouwing par. 3; fractiestandpunt: voorstel steunen onder voorwaarde van..."
                      className="text-xs bg-muted/20"
                    />

                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        disabled={submittingNote || !newNoteText.trim()}
                        onClick={() => handleAddNote(selectedTopic.id)}
                        className="text-xs h-8 px-4 rounded-lg bg-accent text-accent-foreground font-semibold"
                      >
                        <Send className="w-3.5 h-3.5 mr-1.5" />
                        {submittingNote ? "Opslaan..." : "Plaats Notitie"}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-16 text-center bg-card rounded-2xl border border-dashed border-border space-y-2">
                <FileText className="w-10 h-10 text-muted-foreground mx-auto" />
                <h3 className="font-display text-lg text-foreground">Selecteer een agendapunt</h3>
                <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                  Klik in de linkerlijst op een voorstel of bespreekstuk om de vergaderstukken en fractienotities in te zien.
                </p>
              </div>
            )}
          </div>
        </div>
          </>
        ) : (
          <div className="py-16 text-center max-w-md mx-auto">
            <div className="w-12 h-12 rounded-full bg-accent/15 text-accent flex items-center justify-center mx-auto mb-3">
              <Shield className="w-6 h-6" />
            </div>
            <h3 className="text-xl font-display font-bold mb-2">Toegang Vergaderagenda</h3>
            <p className="text-xs text-muted-foreground mb-4">
              De interne bespreekstukken en agendaplanning zijn voorbehouden aan raads- en fractieleden. U kunt wel alle dossiers en raadsstukken inzien.
            </p>
            <Button onClick={() => setActivePanelTab("dossiers")} className="text-xs">
              Bekijk Dossiers
            </Button>
          </div>
        )}
      </div>

      {/* Document Viewer Modal Dialog met geïntegreerde Fractie-notities */}
      {activeDoc && (() => {
        const currentModalTopic = topics.find((t) => String(t.id) === String(activeDoc.topic.id)) || activeDoc.topic;
        const currentModalDoc =
          (currentModalTopic?.documents || []).find((d: any) => String(d.id) === String(activeDoc.doc.id)) ||
          activeDoc.doc;

        const isDocViewedByMe = currentModalDoc?.viewedBy?.some((v: any) => v.username === user?.username);
        const docNotes = currentModalTopic?.notes?.filter((n: any) => String(n.documentId) === String(currentModalDoc?.id)) || [];
        const generalNotes = currentModalTopic?.notes?.filter((n: any) => !n.documentId) || [];

        // Resilient document URL resolution (provider-aware: preserves /uploads/ and NotuBiz API links)
        const docTitle = currentModalDoc?.title || activeDoc.doc?.title || "Raadsdocument";
        const docId = String(currentModalDoc?.id || activeDoc.doc?.id || "");
        const resolvedDocUrl = resolveClientDocUrl(currentModalDoc || activeDoc.doc, currentModalTopic);

        const proxyUrl = resolvedDocUrl
          ? `/api/council/document-proxy?url=${encodeURIComponent(resolvedDocUrl)}&documentId=${encodeURIComponent(docId)}&title=${encodeURIComponent(docTitle)}`
          : `/api/council/document-proxy?documentId=${encodeURIComponent(docId)}&title=${encodeURIComponent(docTitle)}`;

        const isOriginAvailable = Boolean(
          resolvedDocUrl &&
            (resolvedDocUrl.startsWith("http://") ||
              resolvedDocUrl.startsWith("https://") ||
              resolvedDocUrl.startsWith("/uploads/"))
        );

        return (
          <Dialog open={!!activeDoc} onOpenChange={(open) => !open && setActiveDoc(null)}>
            <DialogContent className="max-w-6xl w-[96vw] h-[92vh] max-h-[95vh] flex flex-col p-4 sm:p-6 rounded-2xl bg-card border-border">
              <DialogHeader className="pb-3 border-b border-border/80 shrink-0">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="px-2 py-0.5 rounded text-[10.5px] font-bold uppercase tracking-wider bg-accent/20 text-accent border border-accent/40">
                        {currentModalDoc.fileType || "PDF"}
                      </span>
                      <span className="text-xs text-muted-foreground truncate">
                        {currentModalTopic.meetingTitle} • {currentModalTopic.meetingDateDisplay || currentModalTopic.meetingDate}
                      </span>
                    </div>
                    <DialogTitle className="font-display text-base sm:text-lg text-foreground truncate" title={currentModalDoc.title}>
                      {currentModalDoc.title}
                    </DialogTitle>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button
                      size="sm"
                      variant={isDocViewedByMe ? "default" : "outline"}
                      onClick={() => handleToggleDocViewed(currentModalTopic.id, currentModalDoc.id, !!isDocViewedByMe)}
                      className={`h-8 text-xs font-semibold ${
                        isDocViewedByMe
                          ? "bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600"
                          : "border-accent/40 text-accent hover:bg-accent/15"
                      }`}
                    >
                      {isDocViewedByMe ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                          Gelezen
                        </>
                      ) : (
                        <>
                          <Circle className="w-3.5 h-3.5 mr-1 text-muted-foreground" />
                          Gelezen markeren
                        </>
                      )}
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setShowModalNotes(!showModalNotes)}
                      className="h-8 text-xs relative"
                    >
                      <MessageSquare className="w-3.5 h-3.5 mr-1 text-accent" />
                      <span>Notities ({docNotes.length})</span>
                      {docNotes.length > 0 && (
                        <span className="ml-1.5 px-1.5 py-0.2 rounded-full text-[10px] font-extrabold bg-accent text-accent-foreground">
                          {docNotes.length}
                        </span>
                      )}
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      asChild
                      className="h-8 text-xs"
                    >
                      <a href={proxyUrl} target="_blank" rel="noreferrer">
                        <ExternalLink className="w-3.5 h-3.5 mr-1" />
                        Nieuw tabblad
                      </a>
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      asChild
                      className="h-8 text-xs"
                    >
                      <a href={proxyUrl} download>
                        <Download className="w-3.5 h-3.5 mr-1" />
                        Downloaden
                      </a>
                    </Button>

                    {isOriginAvailable && (
                      <Button
                        size="sm"
                        variant="secondary"
                        asChild
                        className="h-8 text-xs"
                      >
                        <a href={resolvedDocUrl} target="_blank" rel="noreferrer">
                          <ExternalLink className="w-3.5 h-3.5 mr-1" />
                          Origineel
                        </a>
                      </Button>
                    )}
                  </div>
                </div>

                {/* Gelezen door badge indicator */}
                {currentModalDoc.viewedBy && currentModalDoc.viewedBy.length > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground pt-1.5">
                    <Eye className="w-3 h-3 text-emerald-500" />
                    <span>Gelezen door fractieleden:</span>
                    <span className="font-medium text-foreground">
                      {currentModalDoc.viewedBy.map((v) => v.fullName || v.username).join(", ")}
                    </span>
                  </div>
                )}

                {/* Standpunten banner in modal */}
                {((currentModalDoc.matchedStandpunten && currentModalDoc.matchedStandpunten.length > 0) || (currentModalTopic.matchedStandpunten && currentModalTopic.matchedStandpunten.length > 0)) && (
                  <div className="mt-2 p-2.5 rounded-xl bg-accent/5 border border-accent/20 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-foreground flex items-center gap-1">
                        <BookOpen className="w-3.5 h-3.5 text-accent" />
                        <span>Partijstandpunt:</span>
                      </span>
                      {((currentModalDoc.matchedStandpunten && currentModalDoc.matchedStandpunten.length > 0) ? currentModalDoc.matchedStandpunten : currentModalTopic.matchedStandpunten || []).map((sp, idx) => (
                        <span
                          key={idx}
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold inline-flex items-center gap-1 border ${
                            sp.stance === "negatief"
                              ? "bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-500/30"
                              : sp.stance === "positief"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
                              : "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30"
                          }`}
                        >
                          {sp.stance === "negatief" ? <ThumbsDown className="w-3 h-3" /> : sp.stance === "positief" ? <ThumbsUp className="w-3 h-3" /> : <Scale className="w-3 h-3" />}
                          <span>H{sp.hoofdstukNr}.{sp.standpuntNr} {sp.standpuntTitel} ({sp.stance.toUpperCase()})</span>
                        </span>
                      ))}
                    </div>
                    <Link
                      to={`/standpunten?hoofdstuk=${(currentModalDoc.matchedStandpunten?.[0] || currentModalTopic.matchedStandpunten?.[0])?.hoofdstukNr || 1}&standpunt=${(currentModalDoc.matchedStandpunten?.[0] || currentModalTopic.matchedStandpunten?.[0])?.standpuntNr || 1}`}
                      target="_blank"
                      className="text-xs font-semibold text-accent hover:underline flex items-center gap-1 shrink-0"
                    >
                      <span>Bekijk standpunt in verkiezingsprogramma</span>
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                  </div>
                )}
              </DialogHeader>

              {/* Hoofdsectie: Documentviewer + Notities Paneel */}
              <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4 mt-3 overflow-hidden">
                {/* Linkerzijde: Document Iframe */}
                <div className="flex-1 min-h-[350px] h-full bg-muted/30 rounded-xl overflow-hidden border border-border relative flex flex-col">
                  <div className="px-3 py-1.5 bg-background/80 border-b border-border text-[11px] text-muted-foreground flex items-center justify-between">
                    <div className="flex items-center gap-2 truncate">
                      <span className="truncate">Beveiligde viewer • Raadsstuk</span>
                      {isIframeLoading && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-accent font-medium">
                          <Loader2 className="w-3 h-3 animate-spin" /> Inladen...
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 shrink-0 ml-2">
                      <a
                        href={proxyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 font-medium text-[11px]"
                      >
                        <ExternalLink className="w-3 h-3" /> Nieuw venster
                      </a>
                      <a
                        href={resolvedDocUrl || proxyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-accent hover:underline inline-flex items-center gap-1 font-semibold text-[11px]"
                      >
                        Direct downloaden <Download className="w-3 h-3" />
                      </a>
                    </div>
                  </div>

                  {/* Loading overlay indicator */}
                  {isIframeLoading && (
                    <div className="absolute inset-0 top-8 bg-background/85 z-10 flex flex-col items-center justify-center p-6 text-center animate-fade-in">
                      <Loader2 className="w-8 h-8 text-accent animate-spin mb-3" />
                      <p className="text-xs font-semibold text-foreground">Document wordt veilig opgehaald via raadsproxy...</p>
                      <p className="text-[11px] text-muted-foreground mt-1 max-w-sm">
                        Bestanden worden rechtstreeks vanaf het gemeentelijk portaal gestreamd.
                      </p>
                    </div>
                  )}

                  {/* Error fallback banner if iframe can't render embedded PDF */}
                  {iframeLoadError && (
                    <div className="p-3 bg-amber-500/10 border-b border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>Wordt het document niet getoond? Browsers blokkeren soms ingebedde weergave van externe PDFs.</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <a
                          href={proxyUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 font-semibold inline-flex items-center gap-1 transition-colors"
                        >
                          <ExternalLink className="w-3 h-3" /> Open in nieuw venster
                        </a>
                        <a
                          href={proxyUrl}
                          download
                          className="px-2.5 py-1 rounded bg-accent text-accent-foreground font-semibold inline-flex items-center gap-1 transition-colors"
                        >
                          <Download className="w-3 h-3" /> Downloaden
                        </a>
                      </div>
                    </div>
                  )}

                  <iframe
                    src={proxyUrl}
                    className="w-full flex-1 border-0 bg-white"
                    title={currentModalDoc.title}
                    onLoad={() => setIsIframeLoading(false)}
                    onError={() => {
                      setIsIframeLoading(false);
                      setIframeLoadError(true);
                    }}
                  />
                </div>

                {/* Rechterzijde: Direct Notities & Opmerkingen achterlaten */}
                {showModalNotes && (
                  <div className="w-full lg:w-84 xl:w-96 flex flex-col h-full bg-background rounded-xl border border-border p-3.5 space-y-3 shrink-0 overflow-hidden shadow-2xs">
                    <div className="flex items-center justify-between border-b border-border pb-2 shrink-0">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                        <MessageSquare className="w-3.5 h-3.5 text-accent" />
                        <span>Opmerkingen bij dit stuk ({docNotes.length})</span>
                      </div>
                      <span className="text-[10px] text-muted-foreground">Fractie intern</span>
                    </div>

                    {/* Scrollable list of notes */}
                    <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
                      {docNotes.length === 0 ? (
                        <div className="p-4 rounded-xl bg-muted/20 border border-dashed border-border text-center text-xs text-muted-foreground">
                          Nog geen notities bij dit specifieke document. Typ hieronder een opmerking of vraag om met de fractie af te stemmen.
                        </div>
                      ) : (
                        docNotes.map((note) => {
                          const isAuthor = note.authorUsername === user?.username;
                          const canDelete = isAuthor || user?.role === "admin";
                          return (
                            <div
                              key={note.id}
                              className="p-2.5 rounded-xl bg-muted/40 border border-border text-xs space-y-1 relative group"
                            >
                              <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                                <span className="font-semibold text-foreground">
                                  {note.authorName || note.authorUsername}
                                </span>
                                <div className="flex items-center gap-1">
                                  <span>{new Date(note.createdAt).toLocaleDateString("nl-NL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                                  {canDelete && (
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteNote(currentModalTopic.id, note.id)}
                                      className="text-muted-foreground hover:text-destructive opacity-80 hover:opacity-100 p-0.5"
                                      title="Verwijder notitie"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                              <p className="text-foreground/90 whitespace-pre-wrap leading-relaxed text-[11.5px]">
                                {note.note}
                              </p>
                            </div>
                          );
                        })
                      )}

                      {/* Algemene notities van het hoofdonderwerp */}
                      {generalNotes.length > 0 && (
                        <div className="pt-2 border-t border-border/60">
                          <span className="text-[10.5px] font-semibold text-muted-foreground block mb-1.5">
                            Algemene agendapunt-notities ({generalNotes.length})
                          </span>
                          <div className="space-y-1.5">
                            {generalNotes.map((gn) => (
                              <div key={gn.id} className="p-2 rounded-lg bg-muted/20 border border-border/60 text-[11px]">
                                <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-0.5">
                                  <span className="font-medium text-foreground">{gn.authorName}</span>
                                  <span>{new Date(gn.createdAt).toLocaleDateString("nl-NL", { day: "numeric", month: "short" })}</span>
                                </div>
                                <p className="text-foreground/80">{gn.note}</p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Nieuwe notitie invoer bij dit document */}
                    <div className="pt-2 border-t border-border shrink-0 space-y-2">
                      <Textarea
                        rows={3}
                        value={modalNoteText}
                        onChange={(e) => setModalNoteText(e.target.value)}
                        placeholder="Schrijf een opmerking, vraag of stemadvies bij dit stuk..."
                        className="text-xs bg-muted/20 resize-none"
                      />
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] text-muted-foreground">Koppeling: Dit document</span>
                        <Button
                          size="sm"
                          disabled={submittingModalNote || !modalNoteText.trim()}
                          onClick={handleAddModalNote}
                          className="text-xs h-7 px-3 rounded-lg bg-accent text-accent-foreground font-semibold"
                        >
                          <Send className="w-3 h-3 mr-1" />
                          {submittingModalNote ? "Opslaan..." : "Plaats Notitie"}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </DialogContent>
          </Dialog>
        );
      })()}

      {/* Clear Unassigned Confirmation Dialog */}
      <Dialog open={showClearConfirm} onOpenChange={setShowClearConfirm}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="w-12 h-12 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-2">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <DialogTitle className="text-xl font-display">Onverdeelde stukken wissen?</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground pt-2 space-y-2">
              <span>
                Hiermee verwijdert u alle binnengehaalde agendapunten die <strong>nog niet zijn toegewezen</strong> en waar <strong>geen fractie-notities</strong> bij staan.
              </span>
              <span className="block text-xs p-2.5 rounded-lg bg-accent/10 border border-accent/20 text-accent font-medium mt-2">
                ✓ Alle onderwerpen die aan een fractielid zijn toegekend, gelezen markeringen en geschreven notities blijven <strong>100% veilig bewaard</strong>.
              </span>
              <span className="block text-xs text-muted-foreground mt-1">
                Hierna kunt u met een schone lei opnieuw vergaderstukken ophalen.
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-4 gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setShowClearConfirm(false)}
              disabled={isClearing}
            >
              Annuleren
            </Button>
            <Button
              variant="destructive"
              onClick={handleClearUnassigned}
              disabled={isClearing}
              className="gap-1.5"
            >
              <RotateCcw className={`w-4 h-4 ${isClearing ? "animate-spin" : ""}`} />
              {isClearing ? "Bezig met wissen..." : "Ja, onverdeelde stukken wissen"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 6-Vaks Gestructureerde Bijdrage Politieke Markt Dialog */}
      {selectedTopic && (
        <StructuredContributionModal
          isOpen={isPolitiekeMarktModalOpen}
          onClose={() => setIsPolitiekeMarktModalOpen(false)}
          topicTitle={selectedTopic.title}
          type="politieke_markt"
          initialStructured={selectedTopic.bijdragePolitiekeMarktStructured || null}
          initialRawText={selectedTopic.bijdragePolitiekeMarkt || ""}
          updatedAt={selectedTopic.bijdragePolitiekeMarktUpdatedAt}
          updatedBy={selectedTopic.bijdragePolitiekeMarktUpdatedBy}
          status={selectedTopic.status}
          onSave={async (payload) => {
            await handleSaveStructuredPolitiekeMarkt(selectedTopic.id, payload);
          }}
          isSaving={isSavingContribution}
        />
      )}

      {/* 6-Vaks Gestructureerde Bijdrage Raadsvergadering Dialog */}
      {selectedTopic && (
        <StructuredContributionModal
          isOpen={isRaadsvergaderingModalOpen}
          onClose={() => setIsRaadsvergaderingModalOpen(false)}
          topicTitle={selectedTopic.title}
          type="raadsvergadering"
          initialStructured={selectedTopic.bijdrageRaadsvergaderingStructured || null}
          initialRawText={selectedTopic.bijdrageRaadsvergadering || ""}
          updatedAt={selectedTopic.bijdrageRaadsvergaderingUpdatedAt}
          updatedBy={selectedTopic.bijdrageRaadsvergaderingUpdatedBy}
          status={selectedTopic.status}
          onSave={async (payload) => {
            await handleSaveStructuredRaadsvergadering(selectedTopic.id, payload);
          }}
          isSaving={isSavingContribution}
        />
      )}

      {/* Parkeer Onderwerp Dialog (met verplichte reden) */}
      <Dialog
        open={isParkModalOpen}
        onOpenChange={(open) => {
          if (!open) {
            setIsParkModalOpen(false);
            setParkTargetTopic(null);
            setParkReason("");
          }
        }}
      >
        <DialogContent className="max-w-md flex flex-col">
          <DialogHeader>
            <div className="flex items-center gap-2 mb-1">
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30 flex items-center gap-1">
                <PauseCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                Onderwerp Parkeren
              </span>
            </div>
            <DialogTitle className="text-lg font-display font-bold leading-snug">
              Onderwerp parkeren
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {parkTargetTopic?.title ? `"${parkTargetTopic.title}"` : "Geef een reden op voor het tijdelijk parkeren van dit onderwerp."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground flex items-center justify-between">
                <span>Reden van parkeren <span className="text-destructive">*</span></span>
                <span className="text-[10.5px] text-muted-foreground font-normal">Verplicht veld</span>
              </label>
              <Textarea
                rows={4}
                value={parkReason}
                onChange={(e) => setParkReason(e.target.value)}
                placeholder="Bijv. Wachten op nader collegevoorstel; geen fractie-actie benodigd; voorlopig hamerstuk..."
                className="text-xs bg-muted/20"
                autoFocus
              />
            </div>
            <div className="p-3 rounded-lg bg-muted/40 border border-border text-[11.5px] text-muted-foreground space-y-1">
              <p>
                Het onderwerp wordt verplaatst naar het tabblad <strong>Geparkeerd</strong> (tussen <em>'Aan mij toegewezen'</em> en <em>'Onverdeeld'</em>).
              </p>
              <p className="text-[11px] text-foreground/80">
                U of een ander fractielid kan de status op elk moment weer opheffen, waarna het onderwerp direct terugkeert bij <strong>Oordeelvorming - Bespreekstukken</strong>.
              </p>
            </div>
          </div>

          <DialogFooter className="flex items-center justify-between gap-2 pt-3 border-t border-border">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setIsParkModalOpen(false);
                setParkTargetTopic(null);
                setParkReason("");
              }}
              disabled={isParking}
              className="text-xs"
            >
              Annuleren
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isParking || !parkReason.trim()}
              onClick={handleConfirmPark}
              className="text-xs bg-amber-600 hover:bg-amber-700 text-white font-semibold flex items-center gap-1.5"
            >
              <PauseCircle className="w-3.5 h-3.5" />
              <span>{isParking ? "Bezig met parkeren..." : "Onderwerp Parkeren"}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Secure Document Viewer voor Click-to-Verify & Pagina-Archief */}
      <SecureDocumentViewer
        document={secureViewerDoc}
        isOpen={!!secureViewerDoc}
        onClose={() => setSecureViewerDoc(null)}
        user={user}
        initialPage={secureViewerPage}
      />

      {/* Raadskluis & Git-Immuniteit Dialog */}
      <Dialog open={isVaultModalOpen} onOpenChange={setIsVaultModalOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col">
          <DialogHeader>
            <div className="flex items-center gap-2 mb-1">
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                Git-Immune Raadskluis
              </span>
            </div>
            <DialogTitle className="text-xl font-display font-bold leading-snug">
              Veilige Raadskluis & Back-up Beheer
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Bescherming van al uw raadsbijdragen, geparkeerde bespreekstukken en fractienotities tegen overschrijving bij git pulls of server-updates.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2 flex-1 min-h-0 overflow-y-auto">
            {/* Status cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-xl bg-card border border-border">
                <div className="text-[11px] text-muted-foreground mb-1">Bewaarde Bijdragen</div>
                <div className="text-2xl font-bold text-foreground">{contributionTopics.length}</div>
                <div className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">Beveiligd in kluis</div>
              </div>
              <div className="p-3.5 rounded-xl bg-card border border-border">
                <div className="text-[11px] text-muted-foreground mb-1">Geparkeerde Stukken</div>
                <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">{parkedTopics.length}</div>
                <div className="text-[10px] text-muted-foreground">Blijven altijd behouden</div>
              </div>
              <div className="p-3.5 rounded-xl bg-card border border-border">
                <div className="text-[11px] text-muted-foreground mb-1">Browser Auto-Recovery</div>
                <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">Actief</div>
                <div className="text-[10px] text-muted-foreground">Herstelt server automatisch</div>
              </div>
            </div>

            {/* Redundancy explanation */}
            <div className="p-3.5 rounded-xl bg-muted/40 border border-border space-y-2 text-xs">
              <div className="font-semibold text-foreground flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>3-Voudige Redundantie tegen Dataverlies</span>
              </div>
              <p className="text-muted-foreground text-[11.5px] leading-relaxed">
                Elke fractiebijdrage (Politieke Markt, Raadsvergadering, fractienotitie en parkeerstatus) wordt gelijktijdig opgeslagen in:
              </p>
              <ul className="list-disc pl-5 space-y-1 text-[11px] text-foreground/80">
                <li><strong>De SQLite productiedatabase</strong> (tabel <code className="text-xs bg-muted px-1 py-0.5 rounded">councilContributions</code>)</li>
                <li><strong>De externe git-veilige serverkluis</strong> (<code className="text-xs bg-muted px-1 py-0.5 rounded">.council_vault/</code> en <code className="text-xs bg-muted px-1 py-0.5 rounded">data/</code>, uitgesloten van git pulls)</li>
                <li><strong>Uw lokale browser-cache</strong> (bij een herstart of lege database herstelt uw browser de data direct stil op de achtergrond)</li>
              </ul>
            </div>

            {/* CLI Instructions banner for the user */}
            <div className="p-3.5 rounded-xl bg-slate-900 text-slate-100 dark:bg-slate-950 border border-slate-800 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">Terminal commando vóór git pull op productieserver:</span>
                <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono">Aanbevolen</span>
              </div>
              <pre className="p-2.5 rounded-lg bg-black/60 font-mono text-[11px] text-emerald-400 overflow-x-auto select-all">
npm run backup:council && git pull origin main && npm run restore:council
              </pre>
              <p className="text-[10.5px] text-slate-400 leading-normal">
                Dit commando maakt een momentopname van <code className="text-slate-300">database.sqlite</code>, <code className="text-slate-300">vault_crm_sensitive.sqlite</code>, <code className="text-slate-300">.vault_master.key</code> en de kluisbestanden in <code className="text-slate-300">backups/council_snapshots/</code>. Mocht er na de pull iets ontbreken, dan herstelt het direct de nieuwste staat.
              </p>
            </div>

            {/* Quick Action Buttons */}
            <div className="space-y-2 pt-1">
              <label className="text-xs font-semibold text-foreground">Directe Kluis-acties:</label>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={handleExportVaultJson}
                  disabled={isExportingVault}
                  variant="outline"
                  size="sm"
                  className="text-xs font-semibold gap-1.5 h-8.5"
                >
                  <Download className={`w-3.5 h-3.5 ${isExportingVault ? "animate-pulse" : ""}`} />
                  {isExportingVault ? "Bezig met exporteren..." : "Exporteer Kluis (.json)"}
                </Button>

                <label className="cursor-pointer">
                  <input
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={handleImportVaultJson}
                    disabled={isImportingVault}
                  />
                  <span className="inline-flex items-center justify-center gap-1.5 px-3 h-8.5 rounded-md border border-input bg-background hover:bg-accent hover:text-accent-foreground text-xs font-semibold shadow-xs transition-colors">
                    <Upload className={`w-3.5 h-3.5 ${isImportingVault ? "animate-pulse" : ""}`} />
                    {isImportingVault ? "Bezig met herstellen..." : "Herstel Back-up (.json)"}
                  </span>
                </label>

                <Button
                  onClick={handleForceSyncVault}
                  disabled={isSyncingVault}
                  variant="ghost"
                  size="sm"
                  className="text-xs font-semibold gap-1.5 h-8.5 text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncingVault ? "animate-spin" : ""}`} />
                  {isSyncingVault ? "Synchroniseren..." : "Nu Synchroniseren"}
                </Button>
              </div>
            </div>
          </div>

          <DialogFooter className="pt-3 border-t border-border">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsVaultModalOpen(false)}
              className="text-xs"
            >
              Sluiten
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

