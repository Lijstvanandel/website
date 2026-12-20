import { useState, useEffect, useCallback, useMemo } from "react";
import { useAuth } from "@/context/AuthContext";
import { fetchWithAuth } from "@/lib/api";
import { safeLocalStorage, safeSessionStorage } from "@/lib/safeStorage";
import { Navigate, Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { getVideoThumbnail } from "@/lib/videoUtils";
import {
  Users,
  Video,
  Activity,
  ShieldCheck,
  Check,
  X,
  Upload,
  Newspaper,
  CalendarDays,
  MapPin,
  Tag,
  Pencil,
  ExternalLink,
  MessageSquare,
  Mail,
  Phone,
  Clock,
  CheckCircle,
  AlertCircle,
  RotateCcw,
  Search,
  Trash2,
  Send,
  Inbox,
  HelpCircle,
  Download,
  Copy,
  FileSpreadsheet,
  Briefcase,
  FileText,
  BookOpen,
  Vote,
  Server,
  User,
  CreditCard,
  Coins,
  Receipt,
  QrCode,
  Ticket,
  BarChart3,
  UserCheck,
  UserX,
  TrendingDown,
  ThumbsUp,
  FileSearch,
  Building2,
  Waves,
  FolderKanban,
  ChevronLeft,
  ChevronRight,
  Gavel,
  Banknote,
  Save,
  Sparkles,
  Loader2,
  Eye,
  EyeOff,
  Headphones,
  Mic,
  Radio,
  Globe,
  Lock,
  Database,
  KeyRound,
  Plus,
  Film,
  Compass,
  SlidersHorizontal,
  SkipForward,
  LayoutGrid,
} from "lucide-react";
import { FractielidBelofte, FractielidMonthlyResult } from "@/components/FractielidWidget";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VideoPlayer } from "@/components/VideoPlayer";
import { NotubizPendingClipsPanel } from "@/components/admin/NotubizPendingClipsPanel";
import { NewsContentEditor } from "@/components/NewsContentEditor";
import { CategoryManager, NewsCategory } from "@/components/CategoryManager";
import { ExternalNewsManager } from "@/components/ExternalNewsManager";
import { FaqManager } from "@/components/FaqManager";
import { WijkManager } from "@/components/WijkManager";
import { VacancyManager } from "@/components/VacancyManager";
import { DocumentManager } from "@/components/DocumentManager";
import { TicketScannerModal } from "@/components/TicketScannerModal";
import { BelafsprakenManager } from "@/components/BelafsprakenManager";
import { StemgedragManager } from "@/components/StemgedragManager";
import { SystemManager } from "@/components/SystemManager";
import NewsletterManager from "@/components/admin/NewsletterManager";
import { StellingenManager } from "@/components/admin/StellingenManager";
import { CouncilAuditManager } from "@/components/admin/CouncilAuditManager";
import { OverijsselNotubizManager } from "@/components/council/OverijsselNotubizManager";
import { WaterschapManager } from "@/components/council/WaterschapManager";
import { TreasurerManager } from "@/components/admin/TreasurerManager";
import { SecretaryManager } from "@/components/admin/SecretaryManager";
import { ChairmanManager } from "@/components/admin/ChairmanManager";
import { BestuurManager } from "@/components/admin/BestuurManager";
import { PodcastManager } from "@/components/admin/PodcastManager";
import { PerformanceLogsManager } from "@/components/admin/PerformanceLogsManager";
import { LoginBenefitsManager } from "@/components/admin/LoginBenefitsManager";
import { SsoAnalyticsManager } from "@/components/admin/SsoAnalyticsManager";
import { SpeerpuntenManager } from "@/components/admin/SpeerpuntenManager";
import { ContentAnalyticsManager } from "@/components/admin/ContentAnalyticsManager";
import { PartySettingsManager } from "@/components/admin/PartySettingsManager";
import { TwoFactorSettingsCard } from "@/components/TwoFactorSettingsCard";
import { safeJson } from "@/lib/api";
import { useFeatureFlags } from "@/lib/featureFlags";
import { useDynamicWijken } from "@/hooks/useDynamicWijken";
import { usePartySettings } from "@/context/PartySettingsContext";
import { NewsItem, LinkedStandpuntItem, NewsSourceDocument, getArticleSourceDocuments } from "@/data/news";
import { PodcastItem } from "@/types/podcast";
import { hoofdstukken } from "@/data/partijprogramma";
import { DEFAULT_FRACTIELEDEN } from "@/data/fractieleden";

interface UserItem {
  id: string;
  salutation?: string;
  fullName: string;
  username: string;
  email?: string;
  city?: string;
  role: string;
  isActive: boolean;
  newsletterSubscribed?: boolean;
  billingStatus?: "paid" | "pending" | "exempt" | "failed" | "cancelled";
  paidAmount?: number;
  paidAt?: string;
  paidUntil?: string;
  stripeCustomerId?: string;
  billingNotes?: string;
  createdAt?: string;
  municipality?: string;
  portalApproved?: boolean;
  isPortalUser?: boolean;
  twoFactorEnabled?: boolean;
  twoFactorEligible?: boolean;
  twoFactorEnabledAt?: string | null;
}

interface FractielidItem {
  id: string;
  name: string;
  firstName?: string;
  role: string;
  type: string;
  bio?: string;
  speerpunten?: string[];
  beloftes?: FractielidBelofte[];
  monthlyResultsMonth?: string;
  monthlyResults?: FractielidMonthlyResult[];
  email?: string;
  facebook?: string;
  instagram?: string;
  linkedin?: string;
  socials?: {
    facebook?: string;
    instagram?: string;
    linkedin?: string;
  };
  imageUrl?: string;
  imgUrl?: string;
  cutoutImageUrl?: string;
}

interface VideoItem {
  id: string;
  title: string;
  burgerraadslidTitle?: string;
  category: string;
  date: string;
  description?: string;
  thumbnailUrl?: string;
  videoUrl?: string;
  subtitleUrl?: string;
  wijkSlug?: string;
  fractieledenIds?: string[];
  hoofdstukNr?: number | null;
  standpuntNr?: number | null;
  standpuntTitel?: string | null;
  isExplainer?: boolean;
  autoPlayNextVideoId?: string | null;
  relatedVideoIds?: string[];
}

interface EventAttendee {
  id: string;
  fullName: string;
  email: string;
  phone?: string;
  ticketCode?: string;
  isMember?: boolean;
  price?: number;
  paid?: boolean;
  status?: string;
  checkedIn?: boolean;
  checkedInAt?: string;
  checkInStatus?: "accepted" | "rejected" | "pending";
  scannedBy?: {
    id: string;
    name: string;
    role: string;
  };
  rejectionReason?: string;
  registeredAt?: string;
  isPartnerTicket?: boolean;
  originSiteName?: string;
}

interface EventCancellationItem {
  id: string;
  eventId: string;
  ticketId?: string;
  ticketCode?: string;
  fullName?: string;
  email?: string;
  isMember?: boolean;
  cancelledAt: string;
  reason: string;
  hoursBeforeEvent?: number;
}

interface EventItem {
  id: string;
  title: string;
  date: string;
  address: string;
  startTime: string;
  endTime: string;
  shortDescription?: string;
  description: string;
  isPublic: boolean;
  isPublished: boolean;
  isCancelled?: boolean;
  thumbnailUrl?: string;
  backgroundUrl?: string;
  headerUrl?: string;
  nonMemberPrice?: number;
  ticketNotes?: string;
  locationHiddenUntil12h?: boolean;
  attendees?: EventAttendee[];
  attendeesCount?: number;
  shareWithPartners?: boolean;
  federationUid?: string;
  isPartnerEvent?: boolean;
  canEditLocally?: boolean;
  partnerSource?: {
    siteId: string;
    siteName: string;
    siteUrl?: string;
    remoteEventId?: string;
  };
}

export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  phone?: string;
  subject?: string;
  message: string;
  status: "moet nog beantwoord worden" | "afgehandeld";
  createdAt: string;
  handledAt?: string | null;
  handledBy?: string | null;
  notes?: string;
}

export default function AdminDashboard() {
  const { user, token, isAuthenticated, updateUser } = useAuth();
  const { settings: party, isDefaultOsl } = usePartySettings();
  const {
    wijken: dynamicWijken,
    stadswijken,
    dorpenEnKernen,
    overig: overigeWijken,
  } = useDynamicWijken();
  const memberEmailDomain =
    (party.contactEmail && party.contactEmail.includes("@") ? party.contactEmail.split("@")[1] : "") ||
    (typeof window !== "undefined" ? window.location.hostname : "partij.nl");
  const features = useFeatureFlags();
  const [activeTab, setActiveTab] = useState(
    user?.role === "voorzitter"
      ? "voorzitter"
      : user?.role === "secretaris"
      ? "secretaris"
      : user?.role === "penningmeester"
      ? "penningmeester"
      : "users"
  );

  useEffect(() => {
    if (user?.role === "voorzitter") {
      setActiveTab((prev) => (prev === "users" ? "voorzitter" : prev));
    } else if (user?.role === "secretaris") {
      setActiveTab((prev) => (prev === "users" ? "secretaris" : prev));
    } else if (user?.role === "penningmeester") {
      setActiveTab((prev) => (prev === "users" ? "penningmeester" : prev));
    }
  }, [user?.role]);

  useEffect(() => {
    const fallbackTab =
      user?.role === "voorzitter"
        ? "voorzitter"
        : user?.role === "secretaris"
        ? "secretaris"
        : user?.role === "penningmeester"
        ? "penningmeester"
        : "users";

    if (
      (activeTab === "podcasts" && !features.podcasts) ||
      (activeTab === "newsletter" && !features.newsletter) ||
      (activeTab === "council-audit" && !features.councilAuditLogs) ||
      (activeTab === "sso-analytics" && !features.ssoDataproducts)
    ) {
      setActiveTab(fallbackTab);
    }
  }, [activeTab, features.podcasts, features.newsletter, features.councilAuditLogs, features.ssoDataproducts, user?.role]);

  const [users, setUsers] = useState<UserItem[]>([]);
  const [fractieleden, setFractieleden] = useState<FractielidItem[]>([]);
  const [videos, setVideos] = useState<VideoItem[]>([]);
  const [pendingNotubizClipsCount, setPendingNotubizClipsCount] = useState<number>(0);
  const [news, setNews] = useState<NewsItem[]>([]);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [categories, setCategories] = useState<NewsCategory[]>([]);
  const [attendeesMap, setAttendeesMap] = useState<Record<string, EventAttendee[]>>({});
  const [isTicketScannerOpen, setIsTicketScannerOpen] = useState(false);
  const [isPurgingServerCache, setIsPurgingServerCache] = useState(false);
  const [resetPwUser, setResetPwUser] = useState<UserItem | null>(null);
  const [resetPwValue, setResetPwValue] = useState("");
  const [resetPwConfirm, setResetPwConfirm] = useState("");
  const [resetPwShow, setResetPwShow] = useState(false);
  const [resetPwSaving, setResetPwSaving] = useState(false);
  const [isTwoFactorDialogOpen, setIsTwoFactorDialogOpen] = useState(false);
  const [reset2faUser, setReset2faUser] = useState<UserItem | null>(null);
  const [reset2faSaving, setReset2faSaving] = useState(false);

  const handlePurgeServerCache = async () => {
    if (isPurgingServerCache) return;
    try {
      setIsPurgingServerCache(true);
      const res = await fetchWithAuth("/api/admin/cache/purge", {
        method: "POST",
        body: JSON.stringify({ rebuildThumbnails: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        toast.success(
          data.message ||
            `Server-Side Snapshot (${data.snapshotVersion}) & ${data.thumbnailsRebuilt ?? 0} statische thumbnails succesvol ververst!`
        );
      } else {
        toast.error(data.error || "Kon server-side cache niet verversen.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Verbindingsfout bij verversen van server-side cache.");
    } finally {
      setIsPurgingServerCache(false);
    }
  };

  // -- State for Contact Messages --
  const [messages, setMessages] = useState<ContactMessage[]>([]);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [messageFilter, setMessageFilter] = useState<"all" | "moet nog beantwoord worden" | "afgehandeld">("all");
  const [messageSearch, setMessageSearch] = useState("");
  const [adminNoteInput, setAdminNoteInput] = useState("");

  // -- State for new Fractielid --
  const [newFNaam, setNewFNaam] = useState("");
  const [newFVoornaam, setNewFVoornaam] = useState("");
  const [newFRol, setNewFRol] = useState("");
  const [newFType, setNewFType] = useState("Raadslid");
  const [newFBio, setNewFBio] = useState("");
  const [newFSpeerpunten, setNewFSpeerpunten] = useState("");
  const [newFEmail, setNewFEmail] = useState("");
  const [newFFacebook, setNewFFacebook] = useState("");
  const [newFInstagram, setNewFInstagram] = useState("");
  const [newFLinkedin, setNewFLinkedin] = useState("");
  const [newFFile, setNewFFile] = useState<File | null>(null);
  const [newFCutoutFile, setNewFCutoutFile] = useState<File | null>(null);
  const [editingFractielidId, setEditingFractielidId] = useState<string | null>(null);
  const [editingFImgUrl, setEditingFImgUrl] = useState<string>("");
  const [editingFCutoutUrl, setEditingFCutoutUrl] = useState<string>("");
  const [newFBeloftes, setNewFBeloftes] = useState<Array<{ title: string; detail: string }>>([
    { title: "", detail: "" },
    { title: "", detail: "" },
    { title: "", detail: "" },
  ]);
  const [newFMonthlyMonth, setNewFMonthlyMonth] = useState("");
  const [newFMonthlyResults, setNewFMonthlyResults] = useState<
    Array<{
      id: string;
      title: string;
      result: string;
      videoId: string;
      videoUrl: string;
      durationLabel: string;
    }>
  >([]);
  const [uploadingShortVideoIdx, setUploadingShortVideoIdx] = useState<number | null>(null);

  // -- State for new / edit Video --
  const [newVTitle, setNewVTitle] = useState("");
  const [newVBurgerTitle, setNewVBurgerTitle] = useState("");
  const [newVDescription, setNewVDescription] = useState("");
  const [newVCategory, setNewVCategory] = useState("");
  const [newVDate, setNewVDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [newVUrl, setNewVUrl] = useState("");
  const [newVFile, setNewVFile] = useState<File | null>(null);
  const [newVThumbnail, setNewVThumbnail] = useState<File | null>(null);
  const [selectedFleden, setSelectedFleden] = useState<string[]>([]);
  const [newVWijk, setNewVWijk] = useState("");
  const [newVHoofdstuk, setNewVHoofdstuk] = useState<number | "">("");
  const [newVStandpunt, setNewVStandpunt] = useState<number | "">("");
  const [newVIsExplainer, setNewVIsExplainer] = useState<boolean>(false);
  const [newVAutoPlayNextId, setNewVAutoPlayNextId] = useState<string>("");
  const [newVRelatedVideoIds, setNewVRelatedVideoIds] = useState<string[]>([]);
  const [relatedVideoSearch, setRelatedVideoSearch] = useState<string>("");
  const [editingVideoId, setEditingVideoId] = useState<string | null>(null);
  const [isSubmittingVideo, setIsSubmittingVideo] = useState(false);
  const [videoUploadProgress, setVideoUploadProgress] = useState<{
    percent: number;
    loadedMb: string;
    totalMb: string;
    speedMb: string;
  } | null>(null);

  // -- Video search, raadslid filter & paginering (5 per pagina) --
  const VIDEOS_PER_PAGE = 5;
  const [videoSearch, setVideoSearch] = useState("");
  const [videoRaadslidFilter, setVideoRaadslidFilter] = useState<string>("all");
  const [videoCurrentPage, setVideoCurrentPage] = useState<number>(1);

  // Beschikbare fractieleden (state of defaults als fallback voor OSL)
  const availableFractieleden = useMemo(() => {
    if (fractieleden && fractieleden.length > 0) return fractieleden;
    if (!isDefaultOsl) return [];
    return DEFAULT_FRACTIELEDEN.map((df) => ({
      id: df.id,
      name: df.name,
      role: df.role,
      type: df.type,
      bio: df.bio,
      speerpunten: df.speerpunten,
      email: df.email,
      imageUrl: df.imgUrl,
      cutoutImageUrl: df.cutoutImageUrl,
    }));
  }, [fractieleden, isDefaultOsl]);

  // Aantal video's per raadslid
  const raadslidVideoCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const v of videos) {
      if (v.fractieledenIds && Array.isArray(v.fractieledenIds)) {
        for (const rawFid of v.fractieledenIds) {
          const fid = String(rawFid).trim();
          counts[fid] = (counts[fid] || 0) + 1;
          const member = availableFractieleden.find(
            (f) => String(f.id) === fid || f.name.toLowerCase() === fid.toLowerCase()
          );
          if (member && String(member.id) !== fid) {
            counts[String(member.id)] = (counts[String(member.id)] || 0) + 1;
          }
        }
      }
    }
    return counts;
  }, [videos, availableFractieleden]);

  const videosWithoutRaadslidCount = useMemo(() => {
    return videos.filter((v) => !v.isExplainer && (!v.fractieledenIds || v.fractieledenIds.length === 0)).length;
  }, [videos]);

  const explainerVideosCount = useMemo(() => {
    return videos.filter((v) => Boolean(v.isExplainer)).length;
  }, [videos]);

  // Gefilterde video's op basis van zoekbalk en raadslid / type
  const filteredVideos = useMemo(() => {
    return videos.filter((v) => {
      // 1. Filter per raadslid of type
      if (videoRaadslidFilter !== "all") {
        if (videoRaadslidFilter === "explainer") {
          if (!v.isExplainer) {
            return false;
          }
        } else if (videoRaadslidFilter === "none") {
          if (v.isExplainer || (v.fractieledenIds && v.fractieledenIds.length > 0)) {
            return false;
          }
        } else {
          if (v.isExplainer) return false;
          const targetMember = availableFractieleden.find(
            (f) => String(f.id) === String(videoRaadslidFilter)
          );
          const hasMatch = v.fractieledenIds?.some((rawFid) => {
            const fidStr = String(rawFid).trim().toLowerCase();
            const targetId = String(videoRaadslidFilter).trim().toLowerCase();
            if (fidStr === targetId) return true;
            if (targetMember) {
              if (fidStr === targetMember.name.toLowerCase()) return true;
              if (targetMember.firstName && fidStr === targetMember.firstName.toLowerCase()) return true;
            }
            return false;
          });
          if (!hasMatch) {
            return false;
          }
        }
      }

      // 2. Zoekbalk filter
      if (videoSearch.trim()) {
        const query = videoSearch.toLowerCase().trim();
        const displayTitle = (v.isExplainer ? v.title : (v.burgerraadslidTitle || v.title || "")).toLowerCase();
        const originalTitle = (v.title || "").toLowerCase();
        const description = (v.description || "").toLowerCase();
        const category = (v.category || "").toLowerCase();
        const wijk = (v.wijkSlug || "").toLowerCase();
        const standpunt = (v.standpuntTitel || "").toLowerCase();
        const date = (v.date || "").toLowerCase();
        const typeLabel = v.isExplainer ? "explainer uitlegvideo casus" : "";

        const linkedMemberNames = (v.fractieledenIds || [])
          .map((fid) => {
            const member = availableFractieleden.find(
              (f) => String(f.id) === String(fid) || f.name.toLowerCase() === String(fid).toLowerCase()
            );
            return member
              ? `${member.name} ${member.role || ""} ${member.type || ""}`.toLowerCase()
              : String(fid).toLowerCase();
          })
          .join(" ");

        const matches =
          displayTitle.includes(query) ||
          originalTitle.includes(query) ||
          description.includes(query) ||
          category.includes(query) ||
          wijk.includes(query) ||
          standpunt.includes(query) ||
          date.includes(query) ||
          typeLabel.includes(query) ||
          linkedMemberNames.includes(query);

        if (!matches) {
          return false;
        }
      }

      return true;
    });
  }, [videos, videoRaadslidFilter, videoSearch, availableFractieleden]);

  // Paginering berekeningen
  const videoTotalPages = Math.max(1, Math.ceil(filteredVideos.length / VIDEOS_PER_PAGE));
  const activeVideoPage = Math.min(Math.max(1, videoCurrentPage), videoTotalPages);

  const paginatedVideos = useMemo(() => {
    const startIndex = (activeVideoPage - 1) * VIDEOS_PER_PAGE;
    return filteredVideos.slice(startIndex, startIndex + VIDEOS_PER_PAGE);
  }, [filteredVideos, activeVideoPage]);

  // Helper for datetime-local input value (YYYY-MM-DDTHH:mm in local time)
  const toLocalDateTimeInput = useCallback((rawDate?: string) => {
    const d = rawDate
      ? /^\d{4}-\d{2}-\d{2}$/.test(rawDate.trim())
        ? new Date(`${rawDate.trim()}T12:00:00`)
        : new Date(rawDate)
      : new Date();
    const valid = isNaN(d.getTime()) ? new Date() : d;
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${valid.getFullYear()}-${pad(valid.getMonth() + 1)}-${pad(valid.getDate())}T${pad(valid.getHours())}:${pad(valid.getMinutes())}`;
  }, []);

  // -- State for new News --
  const [nTitle, setNTitle] = useState("");
  const [nPublishedAt, setNPublishedAt] = useState(() => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  });
  const [nCategory, setNCategory] = useState("");
  const [nWijkSlug, setNWijkSlug] = useState("");
  const [nAuthorId, setNAuthorId] = useState("");
  const [nDesc, setNDesc] = useState("");
  const [nContent, setNContent] = useState("");
  const [nThumb, setNThumb] = useState<File | null>(null);
  const [nHeader, setNHeader] = useState<File | null>(null);
  const [nIsHidden, setNIsHidden] = useState(false);
  const [nMembersOnly, setNMembersOnly] = useState(false);
  const [editingNewsId, setEditingNewsId] = useState<string | null>(null);
  const [inlineDateEditId, setInlineDateEditId] = useState<string | null>(null);
  const [inlineDateValue, setInlineDateValue] = useState<string>("");

  // Video fields
  const [nVideo, setNVideo] = useState<File | null>(null);
  const [nVideoUrl, setNVideoUrl] = useState("");
  const [nVideoTitle, setNVideoTitle] = useState("");
  const [isUploadingVideoToContent, setIsUploadingVideoToContent] = useState(false);

  // Verdiepende brondocumenten (.PDF) fields (meerdere bestanden ondersteund)
  const [nPendingSourceDocs, setNPendingSourceDocs] = useState<
    Array<{ id: string; file: File; title: string; sizeLabel: string }>
  >([]);
  const [nExistingSourceDocs, setNExistingSourceDocs] = useState<NewsSourceDocument[]>([]);
  const [nUnlinkingDocId, setNUnlinkingDocId] = useState<string | null>(null);
  const [nSourceDocInputKey, setNSourceDocInputKey] = useState(0);

  const [newsMediaTypeFilter, setNewsMediaTypeFilter] = useState<"all" | "videos">("all");

  // Linked standpunten fields
  const [nLinkedStandpunten, setNLinkedStandpunten] = useState<LinkedStandpuntItem[]>([]);
  const [nSelChapter, setNSelChapter] = useState<number>(1);
  const [nSelStandpunt, setNSelStandpunt] = useState<number>(1);

  const addLinkedStandpuntToNews = () => {
    const ch = hoofdstukken.find((c) => c.nr === Number(nSelChapter));
    const sp = ch?.standpunten.find((s) => s.nr === Number(nSelStandpunt));
    if (!ch || !sp) {
      toast.error("Geselecteerd standpunt niet gevonden");
      return;
    }

    const existsIndex = nLinkedStandpunten.findIndex(
      (item) => item.hoofdstukNr === Number(nSelChapter) && item.standpuntNr === Number(nSelStandpunt)
    );

    if (existsIndex >= 0) {
      const next = [...nLinkedStandpunten];
      next[existsIndex] = {
        ...next[existsIndex],
        type: "bijlage",
        standpuntTitel: sp.titel,
      };
      setNLinkedStandpunten(next);
      toast.info(`Standpunt H${nSelChapter}.${nSelStandpunt} is reeds gekoppeld als Bijlage`);
    } else {
      setNLinkedStandpunten([
        ...nLinkedStandpunten,
        {
          hoofdstukNr: Number(nSelChapter),
          standpuntNr: Number(nSelStandpunt),
          standpuntTitel: sp.titel,
          type: "bijlage",
        },
      ]);
      toast.success(`Standpunt H${nSelChapter}.${nSelStandpunt} gekoppeld als Bijlage`);
    }
  };

  const removeLinkedStandpuntFromNews = (hoofdstukNr: number, standpuntNr: number) => {
    setNLinkedStandpunten(
      nLinkedStandpunten.filter((item) => !(item.hoofdstukNr === hoofdstukNr && item.standpuntNr === standpuntNr))
    );
  };

  // -- State for Event --
  const [eTitle, setETitle] = useState("");
  const [eDate, setEDate] = useState("");
  const [eAddress, setEAddress] = useState("");
  const [eStart, setEStart] = useState("");
  const [eEnd, setEEnd] = useState("");
  const [eShortDesc, setEShortDesc] = useState("");
  const [eDesc, setEDesc] = useState("");
  const [ePublic, setEPublic] = useState(true);
  const [ePublish, setEPublish] = useState(true);
  const [eThumb, setEThumb] = useState<File | null>(null);
  const [eBgImage, setEBgImage] = useState<File | null>(null);
  const [eExistingThumbUrl, setEExistingThumbUrl] = useState<string>("");
  const [eExistingBgUrl, setEExistingBgUrl] = useState<string>("");
  const [eRemoveThumb, setERemoveThumb] = useState<boolean>(false);
  const [eRemoveBg, setERemoveBg] = useState<boolean>(false);
  const [eFileResetKey, setEFileResetKey] = useState<number>(0);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [eNonMemberPrice, setENonMemberPrice] = useState("0");
  const [eTicketNotes, setETicketNotes] = useState("");
  const [eLocationHiddenUntil12h, setELocationHiddenUntil12h] = useState(true);
  const [eShareWithPartners, setEShareWithPartners] = useState(false);
  const [federationStatus, setFederationStatus] = useState<{
    configured: boolean;
    hasSecret: boolean;
    ownSite: { siteId: string; siteName: string; baseUrl: string };
    partners: Array<{
      siteId: string;
      siteName: string;
      baseUrl: string;
      lastSyncAt: string | null;
      lastStatus: "ok" | "error" | "never";
      lastError?: string | null;
      eventCount: number;
    }>;
    importedEventsCount: number;
  } | null>(null);
  const [syncingPartners, setSyncingPartners] = useState(false);

  // Cancellation and ticket management states
  const [cancellationsMap, setCancellationsMap] = useState<Record<string, EventCancellationItem[]>>({});
  const [activeAttendeeTab, setActiveAttendeeTab] = useState<Record<string, "attendees" | "cancellations">>({});
  const [eventAnalytics, setEventAnalytics] = useState<{
    summary: {
      totalRegistrations: number;
      activeRegistrations: number;
      totalCancellations: number;
      cancellationRate: number;
      avgHoursBeforeEvent: number;
    };
    reasonsBreakdown: Array<{ reason: string; count: number }>;
    allCancellations: any[];
  } | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [showFullAnalyticsLog, setShowFullAnalyticsLog] = useState(false);

  const effectiveToken =
    token ||
    (typeof window !== "undefined"
      ? safeLocalStorage.getItem("auth_token") || safeSessionStorage.getItem("auth_token")
      : "") ||
    "";
  const headers = useMemo(() => ({ Authorization: `Bearer ${effectiveToken}` }), [effectiveToken]);

  // Membership & Stripe settings state
  const [membershipData, setMembershipData] = useState<{
    settings: {
      enabled: boolean;
      amount: number;
      currency: string;
      interval: string;
      productName: string;
      description: string;
      requirePaymentAtRegistration: boolean;
    };
    stripe: {
      isConfigured: boolean;
      hasWebhookSecret: boolean;
      maskedSecretKey: string;
      publishableKey: string;
      webhookUrl: string;
    };
    stats: {
      totalMembers: number;
      paidMembers: number;
      pendingMembers: number;
      exemptMembers: number;
      totalRevenue: number;
      expectedAnnualRevenue: number;
    };
  } | null>(null);

  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsAmount, setSettingsAmount] = useState("12.00");
  const [settingsEnabled, setSettingsEnabled] = useState(true);
  const [settingsRequirePayment, setSettingsRequirePayment] = useState(true);
  const [settingsProductName, setSettingsProductName] = useState(() => `Lidmaatschap ${party.partyName} (1 jaar)`);
  const [settingsDescription, setSettingsDescription] = useState("Jaarlijkse contributie voor partijleden");

  // Dynamic Word Lid Pop-up & Bank transfer settings
  const [settingsBankIban, setSettingsBankIban] = useState(() => party.donationIban || "");
  const [settingsBankAccountName, setSettingsBankAccountName] = useState(() => party.partyName);
  const [settingsManualPaymentAmount, setSettingsManualPaymentAmount] = useState("25.00");
  const [settingsPopupEnabled, setSettingsPopupEnabled] = useState(true);
  const [settingsPopupDelaySeconds, setSettingsPopupDelaySeconds] = useState("90");
  const [settingsPopupTitle, setSettingsPopupTitle] = useState("Lukt het lid worden niet?");
  const [settingsPopupText, setSettingsPopupText] = useState(
    "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."
  );

  const fetchMembershipSettings = useCallback(() => {
    fetch("/api/admin/membership/settings", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) {
          setMembershipData(data);
          if (data.settings) {
            setSettingsAmount(String(data.settings.amount ?? 12.00));
            setSettingsEnabled(data.settings.enabled !== false);
            setSettingsRequirePayment(data.settings.requirePaymentAtRegistration !== false);
            setSettingsProductName(data.settings.productName || `Lidmaatschap ${party.partyName} (1 jaar)`);
            setSettingsDescription(data.settings.description || "Jaarlijkse contributie voor partijleden");
            
            // Populate bank & popup settings
            if (data.settings.bankIban) setSettingsBankIban(data.settings.bankIban);
            if (data.settings.bankAccountName) setSettingsBankAccountName(data.settings.bankAccountName);
            if (data.settings.manualPaymentAmount !== undefined) setSettingsManualPaymentAmount(String(data.settings.manualPaymentAmount));
            if (data.settings.popupEnabled !== undefined) setSettingsPopupEnabled(Boolean(data.settings.popupEnabled));
            if (data.settings.popupDelaySeconds !== undefined) setSettingsPopupDelaySeconds(String(data.settings.popupDelaySeconds));
            if (data.settings.popupTitle) setSettingsPopupTitle(data.settings.popupTitle);
            if (data.settings.popupText) setSettingsPopupText(data.settings.popupText);
          }
        }
      })
      .catch(console.error);
  }, [token, party.partyName]);

  const handleSaveMembershipSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const res = await fetch("/api/admin/membership/settings", {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: settingsEnabled,
          amount: parseFloat(settingsAmount) || 12.00,
          requirePaymentAtRegistration: settingsRequirePayment,
          productName: settingsProductName,
          description: settingsDescription,
          bankIban: settingsBankIban,
          bankAccountName: settingsBankAccountName,
          manualPaymentAmount: parseFloat(settingsManualPaymentAmount) || 25.00,
          popupEnabled: settingsPopupEnabled,
          popupDelaySeconds: parseInt(settingsPopupDelaySeconds, 10) || 90,
          popupTitle: settingsPopupTitle,
          popupText: settingsPopupText,
        }),
      });
      const data = await safeJson(res, {});
      if (!res.ok) throw new Error(data.error || "Kon instellingen niet opslaan");
      toast.success("Contributie- en 'Word lid' pop-up instellingen succesvol opgeslagen!");
      fetchMembershipSettings();
    } catch (err: unknown) {
      const error = err as Error;
      toast.error(error.message || "Fout bij opslaan van instellingen");
    } finally {
      setSavingSettings(false);
    }
  };

  const changeUserBillingStatus = async (id: string, newBillingStatus: any) => {
    setUsers((prev) =>
      prev.map((u) => (u.id === id ? { ...u, billingStatus: newBillingStatus } : u))
    );
    toast.success("Facturatiestatus direct bijgewerkt");

    try {
      const res = await fetch(`/api/admin/users/${id}/billing`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ billingStatus: newBillingStatus }),
      });
      if (res.ok) {
        fetchMembershipSettings();
      } else {
        toast.error("Kon facturatiestatus niet bijwerken");
        fetchUsers();
      }
    } catch {
      toast.error("Fout bij bijwerken facturatiestatus");
      fetchUsers();
    }
  };

  const fetchUsers = useCallback(() => {
    fetch("/api/admin/users", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json().catch(() => []) : []))
      .then((data: UserItem[]) => {
        if (Array.isArray(data)) setUsers(data);
      })
      .catch(console.error);
  }, [token]);

  const fetchFractieleden = useCallback(() => {
    fetch("/api/fractieleden")
      .then((r) => (r.ok ? r.json().catch(() => []) : []))
      .then((data: FractielidItem[]) => {
        if (Array.isArray(data)) setFractieleden(data);
      })
      .catch(console.error);
  }, []);

  const fetchVideos = useCallback(() => {
    fetch("/api/videos")
      .then((r) => (r.ok ? r.json().catch(() => []) : []))
      .then((data: VideoItem[]) => {
        if (Array.isArray(data)) setVideos(data);
      })
      .catch(console.error);
  }, []);

  const fetchNews = useCallback(() => {
    fetch("/api/news?includeAll=true")
      .then((r) => (r.ok ? r.json().catch(() => []) : []))
      .then((data: NewsItem[]) => {
        if (Array.isArray(data)) setNews(data);
      })
      .catch(console.error);
  }, []);

  const fetchEvents = useCallback(() => {
    fetch("/api/admin/events", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json().catch(() => []) : []))
      .then((data: EventItem[]) => {
        if (Array.isArray(data)) setEvents(data);
      })
      .catch(console.error);
  }, [token]);

  const fetchCategories = useCallback(() => {
    fetch("/api/categories")
      .then((r) => (r.ok ? r.json().catch(() => []) : []))
      .then((data: NewsCategory[]) => {
        if (Array.isArray(data)) {
          setCategories(data);
          if (!nCategory && data.length > 0) {
            setNCategory(data[0].name);
          }
        }
      })
      .catch(console.error);
  }, [nCategory]);

  const fetchMessages = useCallback(() => {
    fetch("/api/admin/contact-messages", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json().catch(() => []) : []))
      .then((data: ContactMessage[]) => {
        if (Array.isArray(data)) {
          setMessages(data);
          setSelectedMessageId((prev) => {
            if (!prev && data.length > 0) return data[0].id;
            return prev;
          });
        }
      })
      .catch(console.error);
  }, [token]);

  const fetchCancellationAnalytics = useCallback(async () => {
    setLoadingAnalytics(true);
    try {
      const res = await fetch("/api/admin/events/cancellations/analytics", { headers });
      if (res.ok) {
        const data = await safeJson(res, null);
        if (data) setEventAnalytics(data);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingAnalytics(false);
    }
  }, [headers]);

  const fetchFederationStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/federation/status", { headers });
      if (res.ok) {
        const data = await safeJson(res, null);
        if (data) setFederationStatus(data);
      }
    } catch (e) {
      console.error(e);
    }
  }, [headers]);

  const handleSyncPartners = async () => {
    setSyncingPartners(true);
    try {
      const res = await fetch("/api/admin/events/sync-partners", { method: "POST", headers });
      const data = await safeJson(res, {});
      if (res.ok && data.success) {
        toast.success(`Partner-evenementen gesynchroniseerd (${data.totalSynced ?? 0} gevonden).`);
        if (data.status) setFederationStatus(data.status);
        fetchEvents();
      } else {
        toast.error(data.error || "Synchroniseren mislukt");
      }
    } catch {
      toast.error("Netwerkfout bij synchroniseren met partnerpartijen");
    } finally {
      setSyncingPartners(false);
    }
  };

  useEffect(() => {
    if (user?.role === "admin") {
      fetchUsers();
      fetchMembershipSettings();
      fetchFractieleden();
      fetchVideos();
      fetchNews();
      fetchEvents();
      fetchCancellationAnalytics();
      fetchFederationStatus();
      fetchCategories();
      fetchMessages();
      if (token) {
        fetch("/api/admin/notubiz-clips", { headers: { Authorization: `Bearer ${token}` } })
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (d && typeof d.pendingCount === "number") {
              setPendingNotubizClipsCount(d.pendingCount);
            }
          })
          .catch(() => {});
      }
    }
  }, [user?.role, token, fetchUsers, fetchMembershipSettings, fetchFractieleden, fetchVideos, fetchNews, fetchEvents, fetchCancellationAnalytics, fetchFederationStatus, fetchCategories, fetchMessages]);

  useEffect(() => {
    if (selectedMessageId) {
      const msg = messages.find((m) => m.id === selectedMessageId);
      if (msg) {
        setAdminNoteInput(msg.notes || "");
      }
    }
  }, [selectedMessageId, messages]);

  const updateMessageStatus = async (id: string, newStatus: "afgehandeld" | "moet nog beantwoord worden") => {
    try {
      const res = await fetch(`/api/admin/contact-messages/${id}`, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (res.ok) {
        toast.success(
          newStatus === "afgehandeld"
            ? "Bericht gemarkeerd als 'Afgehandeld'"
            : "Status teruggezet naar 'Moet nog beantwoord worden'"
        );
        fetchMessages();
      } else {
        toast.error("Fout bij bijwerken status");
      }
    } catch {
      toast.error("Fout bij bijwerken status");
    }
  };

  const saveAdminNote = async (id: string) => {
    try {
      const res = await fetch(`/api/admin/contact-messages/${id}`, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ notes: adminNoteInput }),
      });
      if (res.ok) {
        toast.success("Interne notitie opgeslagen");
        fetchMessages();
      } else {
        toast.error("Fout bij opslaan notitie");
      }
    } catch {
      toast.error("Fout bij opslaan notitie");
    }
  };

  const deleteContactMessage = async (id: string) => {
    if (confirm("Weet u zeker dat u dit contactbericht wilt verwijderen?")) {
      try {
        const res = await fetch(`/api/admin/contact-messages/${id}`, {
          method: "DELETE",
          headers,
        });
        if (res.ok) {
          toast.success("Bericht verwijderd");
          setSelectedMessageId((prev) => (prev === id ? null : prev));
          fetchMessages();
        } else {
          toast.error("Fout bij verwijderen");
        }
      } catch {
        toast.error("Fout bij verwijderen");
      }
    }
  };

  const fetchAttendees = async (eventId: string) => {
    try {
      const res = await fetch(`/api/admin/events/${eventId}/attendees`, { headers });
      const data = await safeJson<EventAttendee[]>(res, []);
      setAttendeesMap((prev) => ({ ...prev, [eventId]: Array.isArray(data) ? data : [] }));
    } catch (e) {
      console.error(e);
    }
  };

  const fetchCancellations = async (eventId: string) => {
    try {
      const res = await fetch(`/api/admin/events/${eventId}/cancellations`, { headers });
      const data = await safeJson(res, []);
      setCancellationsMap((prev) => ({ ...prev, [eventId]: Array.isArray(data) ? data : [] }));
    } catch (e) {
      console.error(e);
    }
  };

  const checkInTicket = async (
    ticketCode: string,
    eventId: string,
    decision: "accepted" | "rejected" | "reset" = "accepted",
    reason?: string
  ) => {
    try {
      const res = await fetch(`/api/admin/events/tickets/${encodeURIComponent(ticketCode)}/checkin`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ decision, reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(
          data.message ||
            (decision === "rejected"
              ? `Ticket #${ticketCode} gemarkeerd als geweigerd.`
              : decision === "reset"
              ? `Ticket #${ticketCode} status gereset.`
              : `Ticket #${ticketCode} succesvol geaccepteerd!`)
        );
        fetchAttendees(eventId);
      } else {
        toast.error(data.error || "Bijwerken mislukt.");
      }
    } catch {
      toast.error("Fout bij bijwerken status.");
    }
  };

  const toggleUserStatus = async (id: string, currentStatus: boolean) => {
    const nextStatus = !currentStatus;
    setUsers((prev) =>
      prev.map((u) => (u.id === id ? { ...u, isActive: nextStatus } : u))
    );
    toast.success("Gebruikersstatus direct bijgewerkt");

    try {
      const res = await fetch(`/api/admin/users/${id}/status`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: nextStatus }),
      });
      if (!res.ok) {
        toast.error("Fout bij bijwerken status op server");
        fetchUsers();
      }
    } catch (error) {
      toast.error("Fout bij bijwerken");
      fetchUsers();
    }
  };

  const openResetPasswordDialog = (targetUser: UserItem) => {
    setResetPwUser(targetUser);
    setResetPwValue("");
    setResetPwConfirm("");
    setResetPwShow(false);
    setResetPwSaving(false);
  };

  const closeResetPasswordDialog = () => {
    setResetPwUser(null);
    setResetPwValue("");
    setResetPwConfirm("");
    setResetPwShow(false);
    setResetPwSaving(false);
  };

  const generateRandomTempPassword = () => {
    const charset = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    const randomBytes = new Uint32Array(12);
    window.crypto.getRandomValues(randomBytes);
    const generated = Array.from(randomBytes, (n) => charset[n % charset.length]).join("");
    setResetPwValue(generated);
    setResetPwConfirm(generated);
    setResetPwShow(true);
  };

  const copyTempPassword = async () => {
    if (!resetPwValue) return;
    try {
      await navigator.clipboard.writeText(resetPwValue);
      toast.success("Nieuw wachtwoord gekopieerd naar klembord");
    } catch {
      toast.error("Kon wachtwoord niet kopiëren");
    }
  };

  const handleResetUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPwUser || resetPwSaving) return;

    const trimmed = resetPwValue.trim();
    if (trimmed.length < 12) {
      toast.error("Het nieuwe wachtwoord moet minimaal 12 tekens lang zijn.");
      return;
    }
    if (trimmed.length > 128) {
      toast.error("Het nieuwe wachtwoord mag maximaal 128 tekens lang zijn.");
      return;
    }
    if (resetPwValue !== resetPwConfirm) {
      toast.error("De ingevoerde wachtwoorden komen niet overeen.");
      return;
    }

    setResetPwSaving(true);
    try {
      const res = await fetch(`/api/admin/users/${resetPwUser.id}/password`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: trimmed }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        toast.error(data.error || "Fout bij resetten van wachtwoord");
        setResetPwSaving(false);
        return;
      }
      toast.success(`Wachtwoord van ${resetPwUser.fullName || resetPwUser.username} succesvol gereset`);
      closeResetPasswordDialog();
    } catch {
      toast.error("Verbindingsfout bij resetten van wachtwoord");
      setResetPwSaving(false);
    }
  };

  const changeUserRole = async (id: string, newRole: string) => {
    setUsers((prev) =>
      prev.map((u) => (u.id === id ? { ...u, role: newRole } : u))
    );
    if (user?.id === id) {
      updateUser({ role: newRole });
    }
    toast.success("Rol direct bijgewerkt");

    try {
      const res = await fetch(`/api/admin/users/${id}/role`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ role: newRole }),
      });
      if (!res.ok) {
        toast.error("Fout bij bijwerken rol op server");
        fetchUsers();
      }
    } catch (error) {
      toast.error("Fout bij bijwerken");
      fetchUsers();
    }
  };

  const handleConfirmResetUser2FA = async () => {
    if (!reset2faUser || reset2faSaving) return;
    try {
      setReset2faSaving(true);
      const res = await fetch(`/api/admin/users/${reset2faUser.id}/reset-2fa`, {
        method: "POST",
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Kon 2FA niet resetten.");
        return;
      }
      setUsers((prev) =>
        prev.map((u) =>
          u.id === reset2faUser.id
            ? { ...u, twoFactorEnabled: false, twoFactorEnabledAt: null }
            : u
        )
      );
      if (user?.id === reset2faUser.id && data.user) {
        updateUser(data.user);
      }
      toast.success(data.message || "Tweestapsverificatie gereset.");
      setReset2faUser(null);
    } catch {
      toast.error("Netwerkfout bij resetten van 2FA.");
    } finally {
      setReset2faSaving(false);
    }
  };

  const changeUserMunicipality = async (id: string, newMunicipality?: string) => {
    const targetMunicipality = (newMunicipality || party.municipalityName || "gemeente").toLowerCase();
    setUsers((prev) =>
      prev.map((u) => (u.id === id ? { ...u, municipality: targetMunicipality } : u))
    );
    if (user?.id === id) {
      updateUser({ municipality: targetMunicipality });
    }
    toast.success(`Gemeente ingesteld op ${party.municipalityName}`);

    try {
      const res = await fetch(`/api/admin/users/${id}/municipality`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ municipality: targetMunicipality }),
      });
      if (!res.ok) {
        toast.error("Fout bij opslaan gemeente op server");
        fetchUsers();
      }
    } catch (error) {
      toast.error("Fout bij bijwerken gemeente");
      fetchUsers();
    }
  };

  const toggleUserNewsletter = async (id: string, currentStatus: boolean) => {
    const nextStatus = !currentStatus;
    setUsers((prev) =>
      prev.map((u) => (u.id === id ? { ...u, newsletterSubscribed: nextStatus } : u))
    );
    toast.success("Nieuwsbriefvoorkeur direct bijgewerkt");

    try {
      const res = await fetch(`/api/admin/users/${id}/newsletter`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ newsletterSubscribed: nextStatus }),
      });
      if (!res.ok) {
        toast.error("Fout bij bijwerken nieuwsbriefvoorkeur op server");
        fetchUsers();
      }
    } catch (error) {
      toast.error("Fout bij bijwerken nieuwsbriefvoorkeur");
      fetchUsers();
    }
  };

  const approvePortalUser = async (id: string) => {
    setUsers((prev) =>
      prev.map((u) =>
        u.id === id
          ? {
              ...u,
              portalApproved: true,
              isActive: true,
              role: u.role === "member" ? "raadslid" : u.role,
            }
          : u
      )
    );
    toast.success("Gebruiker direct geaccepteerd!");

    try {
      const res = await fetch(`/api/portal/users/${id}/approve`, {
        method: "PATCH",
        headers,
      });
      if (!res.ok) {
        toast.error("Fout bij accepteren op server");
        fetchUsers();
      } else {
        const data = await res.json();
        toast.success(data.message || "Gebruiker succesvol geaccepteerd voor het portaal");
      }
    } catch {
      toast.error("Fout bij accepteren");
      fetchUsers();
    }
  };

  const rejectPortalUser = async (id: string, name: string) => {
    if (!window.confirm(`Weet u zeker dat u de aanmelding van ${name} wilt afwijzen?`)) return;
    setUsers((prev) => prev.filter((u) => u.id !== id));
    toast.info(`Aanmelding van ${name} afgewezen`);

    try {
      const res = await fetch(`/api/portal/users/${id}/reject`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok) {
        toast.error("Fout bij afwijzen op server");
        fetchUsers();
      }
    } catch {
      toast.error("Fout bij afwijzen");
      fetchUsers();
    }
  };

  const exportNewsletterCsv = () => {
    const subscribers = users.filter((u) => u.newsletterSubscribed !== false && u.isActive !== false);
    if (subscribers.length === 0) {
      toast.error("Geen actieve leden gevonden die de nieuwsbrief willen ontvangen.");
      return;
    }

    const csvHeader = "Volledige Naam,Aanhef,Gebruikersnaam,E-mailadres,Woonplaats,Rol,Status,Nieuwsbrief,Registratiedatum\r\n";
    const escapeCsv = (str: string | undefined | null) => `"${String(str || "").replace(/"/g, '""')}"`;
    
    const fallbackMemberDomain =
      (party.contactEmail && party.contactEmail.includes("@")
        ? party.contactEmail.split("@")[1].trim().toLowerCase()
        : "") || (typeof window !== "undefined" ? window.location.hostname : "lokaal.nl");
    const muniSlug =
      (party.municipalityName || "leden")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "leden";

    const csvRows = subscribers.map((u) => {
      const email = (u.email && u.email.trim()) || (u.username?.includes("@") ? u.username : `${u.username}@leden.${fallbackMemberDomain}`);
      return [
        escapeCsv(u.fullName || ""),
        escapeCsv(u.salutation || ""),
        escapeCsv(u.username || ""),
        escapeCsv(email),
        escapeCsv(u.city || ""),
        escapeCsv(u.role || "member"),
        escapeCsv(u.isActive ? "Actief" : "Inactief"),
        escapeCsv("Aangemeld"),
        escapeCsv(u.createdAt || "")
      ].join(",");
    }).join("\r\n");

    const blob = new Blob(["\uFEFF" + csvHeader + csvRows], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", `nieuwsbrief-leden-${muniSlug}-${new Date().toISOString().split("T")[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success(`Export voltooid: ${subscribers.length} e-mailadressen geëxporteerd naar CSV!`);
  };

  const copyNewsletterEmails = async () => {
    const subscribers = users.filter((u) => u.newsletterSubscribed !== false && u.isActive !== false);
    const fallbackMemberDomain =
      (party.contactEmail && party.contactEmail.includes("@")
        ? party.contactEmail.split("@")[1].trim().toLowerCase()
        : "") || (typeof window !== "undefined" ? window.location.hostname : "lokaal.nl");
    const emails = subscribers
      .map((u) => (u.email && u.email.trim()) || (u.username?.includes("@") ? u.username : `${u.username}@leden.${fallbackMemberDomain}`))
      .filter(Boolean);

    if (emails.length === 0) {
      toast.error("Geen e-mailadressen gevonden.");
      return;
    }

    try {
      await navigator.clipboard.writeText(emails.join(", "));
      toast.success(`${emails.length} e-mailadressen gekopieerd naar het klembord!`);
    } catch {
      toast.error("Kon e-mailadressen niet naar het klembord kopiëren.");
    }
  };

  const startEditFractielid = (item: FractielidItem) => {
    setEditingFractielidId(item.id);
    setNewFNaam(item.name || "");
    setNewFVoornaam(item.firstName || "");
    setNewFRol(item.role || "");
    setNewFType(item.type || "Raadslid");
    setNewFBio(item.bio || "");
    setNewFSpeerpunten(item.speerpunten ? item.speerpunten.join("\n") : "");
    setNewFEmail(item.email || "");
    setNewFFacebook(item.socials?.facebook || item.facebook || "");
    setNewFInstagram(item.socials?.instagram || item.instagram || "");
    setNewFLinkedin(item.socials?.linkedin || item.linkedin || "");
    setNewFFile(null);
    setNewFCutoutFile(null);
    setEditingFImgUrl(item.imageUrl || item.imgUrl || "");
    setEditingFCutoutUrl(item.cutoutImageUrl || "");

    const sourceBeloftes =
      Array.isArray(item.beloftes) && item.beloftes.length > 0
        ? item.beloftes
        : (item.speerpunten || []).slice(0, 3).map((s) => ({ title: s, detail: "" }));
    setNewFBeloftes(
      [0, 1, 2].map((i) => ({
        title: sourceBeloftes[i]?.title || "",
        detail: sourceBeloftes[i]?.detail || "",
      }))
    );
    setNewFMonthlyMonth(item.monthlyResultsMonth || "");
    setNewFMonthlyResults(
      Array.isArray(item.monthlyResults)
        ? item.monthlyResults.map((mr, i) => ({
            id: mr.id || `mr-${Date.now()}-${i}`,
            title: mr.title || "",
            result: mr.result || "",
            videoId: mr.videoId ? String(mr.videoId) : "",
            videoUrl: mr.videoUrl || "",
            durationLabel: mr.durationLabel || "0:45",
          }))
        : []
    );
    setUploadingShortVideoIdx(null);
  };

  const cancelEditFractielid = () => {
    setEditingFractielidId(null);
    setNewFNaam("");
    setNewFVoornaam("");
    setNewFRol("");
    setNewFType("Raadslid");
    setNewFBio("");
    setNewFSpeerpunten("");
    setNewFEmail("");
    setNewFFacebook("");
    setNewFInstagram("");
    setNewFLinkedin("");
    setNewFFile(null);
    setNewFCutoutFile(null);
    setEditingFImgUrl("");
    setEditingFCutoutUrl("");
    setNewFBeloftes([
      { title: "", detail: "" },
      { title: "", detail: "" },
      { title: "", detail: "" },
    ]);
    setNewFMonthlyMonth("");
    setNewFMonthlyResults([]);
    setUploadingShortVideoIdx(null);
  };

  const handleUploadMonthlyResultVideo = async (idx: number, file: File) => {
    setUploadingShortVideoIdx(idx);
    try {
      const fd = new FormData();
      fd.append("video", file);
      const res = await fetch("/api/admin/news/upload-video", {
        method: "POST",
        headers,
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.url) {
        toast.error(data?.error || "Kon 45-seconden video niet uploaden.");
        return;
      }
      setNewFMonthlyResults((prev) =>
        prev.map((row, i) => (i === idx ? { ...row, videoUrl: data.url } : row))
      );
      toast.success("45-seconden video geüpload!");
    } catch {
      toast.error("Netwerkfout bij uploaden van 45-seconden video.");
    } finally {
      setUploadingShortVideoIdx(null);
    }
  };

  const submitFractielid = async (e: React.FormEvent) => {
    e.preventDefault();
    const formData = new FormData();
    formData.append("name", newFNaam);
    formData.append("firstName", newFVoornaam);
    formData.append("role", newFRol);
    formData.append("type", newFType);
    formData.append("bio", newFBio);
    formData.append(
      "speerpunten",
      JSON.stringify(newFSpeerpunten.split("\n").filter((s) => s.trim()))
    );
    const cleanedBeloftes = newFBeloftes
      .map((b) => ({
        title: b.title.trim(),
        ...(b.detail.trim() ? { detail: b.detail.trim() } : {}),
      }))
      .filter((b) => b.title.length > 0)
      .slice(0, 3);
    formData.append("beloftes", JSON.stringify(cleanedBeloftes));
    formData.append("monthlyResultsMonth", newFMonthlyMonth.trim());
    const cleanedResults = newFMonthlyResults
      .filter((r) => r.title.trim().length > 0)
      .map((r, i) => ({
        id: r.id || `mr-${Date.now()}-${i}`,
        title: r.title.trim(),
        ...(r.result.trim() ? { result: r.result.trim() } : {}),
        ...(r.videoId.trim() ? { videoId: r.videoId.trim() } : {}),
        ...(r.videoUrl.trim() ? { videoUrl: r.videoUrl.trim() } : {}),
        durationLabel: r.durationLabel.trim() || "0:45",
      }));
    formData.append("monthlyResults", JSON.stringify(cleanedResults));

    formData.append("email", newFEmail);
    formData.append("facebook", newFFacebook);
    formData.append("instagram", newFInstagram);
    formData.append("linkedin", newFLinkedin);
    if (newFFile) formData.append("img", newFFile);
    if (newFCutoutFile) formData.append("cutout", newFCutoutFile);
    if (editingFImgUrl) formData.append("imgUrl", editingFImgUrl);
    if (editingFCutoutUrl) formData.append("cutoutImageUrl", editingFCutoutUrl);

    try {
      const url = editingFractielidId
        ? `/api/admin/fractieleden/${editingFractielidId}`
        : "/api/admin/fractieleden";
      const method = editingFractielidId ? "PUT" : "POST";
      const res = await fetch(url, {
        method,
        headers,
        body: formData,
      });
      if (res.ok) {
        toast.success(editingFractielidId ? "Fractielid succesvol bijgewerkt!" : "Lid toegevoegd!");
        cancelEditFractielid();
        fetchFractieleden();
        fetchVideos();
      } else {
        toast.error("Fout bij opslaan van fractielid");
      }
    } catch (error) {
      toast.error("Fout bij opslaan");
    }
  };

  const deleteFractielid = async (id: string) => {
    if (confirm("Lid verwijderen?")) {
      await fetch(`/api/admin/fractieleden/${id}`, { method: "DELETE", headers });
      toast.success("Lid verwijderd");
      fetchFractieleden();
      fetchVideos();
    }
  };

  const handleFledSelect = (id: string) => {
    setSelectedFleden((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const startEditVideo = (item: VideoItem) => {
    setEditingVideoId(item.id);
    setNewVTitle(item.title || "");
    setNewVBurgerTitle(item.burgerraadslidTitle || "");
    setNewVDescription(item.description || "");
    setNewVCategory(item.category || "Algemeen");
    setNewVDate(item.date || new Date().toISOString().slice(0, 10));
    setNewVUrl(item.videoUrl && !item.videoUrl.startsWith("/uploads/") ? item.videoUrl : "");
    setNewVWijk(item.wijkSlug || "");
    setSelectedFleden(item.fractieledenIds ? item.fractieledenIds.map(String) : []);
    setNewVHoofdstuk(item.hoofdstukNr !== undefined && item.hoofdstukNr !== null ? item.hoofdstukNr : "");
    setNewVStandpunt(item.standpuntNr !== undefined && item.standpuntNr !== null ? item.standpuntNr : "");
    setNewVIsExplainer(Boolean(item.isExplainer));
    setNewVAutoPlayNextId(item.autoPlayNextVideoId ? String(item.autoPlayNextVideoId) : "");
    setNewVRelatedVideoIds(
      Array.isArray(item.relatedVideoIds) ? item.relatedVideoIds.map(String) : []
    );
    setRelatedVideoSearch("");
    setNewVFile(null);
    setNewVThumbnail(null);
  };

  const cancelEditVideo = () => {
    setEditingVideoId(null);
    setNewVTitle("");
    setNewVBurgerTitle("");
    setNewVDescription("");
    setNewVCategory("");
    setNewVDate(new Date().toISOString().slice(0, 10));
    setNewVUrl("");
    setNewVFile(null);
    setNewVThumbnail(null);
    setSelectedFleden([]);
    setNewVWijk("");
    setNewVHoofdstuk("");
    setNewVStandpunt("");
    setNewVIsExplainer(false);
    setNewVAutoPlayNextId("");
    setNewVRelatedVideoIds([]);
    setRelatedVideoSearch("");
    setVideoUploadProgress(null);
  };

  const uploadVideoInChunks = async (
    file: File,
    onProgress: (percent: number, loadedMb: string, totalMb: string, speedMb: string) => void
  ): Promise<string> => {
    // 8MB chunks are well below Cloud Run's 32MB HTTP/1 request payload limit
    const CHUNK_SIZE = 8 * 1024 * 1024;
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
    const uploadId = `video_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const startTime = Date.now();

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const startByte = chunkIndex * CHUNK_SIZE;
      const endByte = Math.min(file.size, startByte + CHUNK_SIZE);
      const chunkBlob = file.slice(startByte, endByte);

      let attempts = 0;
      let success = false;
      let lastErr: any = null;

      while (attempts < 3 && !success) {
        attempts++;
        try {
          const chunkFormData = new FormData();
          chunkFormData.append("uploadId", uploadId);
          chunkFormData.append("chunkIndex", String(chunkIndex));
          chunkFormData.append("totalChunks", String(totalChunks));
          chunkFormData.append("fileName", file.name);
          chunkFormData.append("chunk", chunkBlob, file.name);

          const chunkRes = await new Promise<{ success: boolean; isComplete?: boolean; videoUrl?: string }>((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.upload.onprogress = (evt) => {
              if (evt.lengthComputable) {
                const currentLoaded = Math.min(file.size, startByte + evt.loaded);
                const elapsedSec = (Date.now() - startTime) / 1000;
                const speed = elapsedSec > 0.2 ? currentLoaded / (1024 * 1024) / elapsedSec : 0;
                const pct = Math.min(99, Math.round((currentLoaded / file.size) * 100));
                onProgress(
                  pct,
                  (currentLoaded / (1024 * 1024)).toFixed(1),
                  (file.size / (1024 * 1024)).toFixed(1),
                  speed.toFixed(1)
                );
              }
            };

            xhr.onload = () => {
              if (xhr.status >= 200 && xhr.status < 300) {
                try {
                  const data = JSON.parse(xhr.responseText);
                  resolve(data);
                } catch {
                  resolve({ success: true });
                }
              } else {
                let msg = `Upload mislukt (HTTP ${xhr.status})`;
                try {
                  const data = JSON.parse(xhr.responseText);
                  if (data.error) msg = data.error;
                } catch (_parseErr) {
                  // ignore JSON parse error and use default message
                }
                reject(new Error(msg));
              }
            };

            xhr.onerror = () => reject(new Error("Netwerkfout tijdens uploaden van videodeel."));
            xhr.ontimeout = () => reject(new Error("Time-out tijdens uploaden van videodeel."));
            xhr.timeout = 300000; // 5 minuten per 8MB chunk

            xhr.open("POST", "/api/admin/videos/chunk-upload");
            if (effectiveToken) {
              xhr.setRequestHeader("Authorization", `Bearer ${effectiveToken}`);
            }
            xhr.setRequestHeader("X-Upload-Id", uploadId);
            xhr.setRequestHeader("X-Chunk-Index", String(chunkIndex));
            xhr.setRequestHeader("X-Total-Chunks", String(totalChunks));
            xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
            xhr.send(chunkFormData);
          });

          if (chunkIndex === totalChunks - 1 && chunkRes.videoUrl) {
            onProgress(100, (file.size / (1024 * 1024)).toFixed(1), (file.size / (1024 * 1024)).toFixed(1), "0");
            return chunkRes.videoUrl;
          }

          success = true;
        } catch (err: any) {
          lastErr = err;
          console.warn(`[CHUNK RETRY ${attempts}/3] chunk ${chunkIndex + 1}/${totalChunks}:`, err);
          if (attempts < 3) {
            await new Promise((r) => setTimeout(r, 1000 * attempts));
          }
        }
      }

      if (!success) {
        throw new Error(lastErr?.message || `Fout bij uploaden van videodeel ${chunkIndex + 1}/${totalChunks}`);
      }
    }

    throw new Error("Geen video URL ontvangen na afronden van upload");
  };

  const submitVideo = async (e: React.FormEvent) => {
    e.preventDefault();

    // Client-side file size check (max 600MB)
    if (newVFile && newVFile.size > 600 * 1024 * 1024) {
      toast.error(
        "Het gekozen videobestand is te groot (" +
          (newVFile.size / (1024 * 1024)).toFixed(1) +
          " MB). De maximale bestandsgrootte is 600 MB. Gebruik voor langere video's een YouTube of Vimeo link."
      );
      return;
    }

    if (!editingVideoId && !newVUrl && !newVFile) {
      toast.error("Voer een video URL in (YouTube/Vimeo) of selecteer een videobestand om te uploaden.");
      return;
    }

    const selectedBurgerraadsleden = newVIsExplainer
      ? []
      : fractieleden.filter(
          (f) =>
            selectedFleden.includes(f.id) &&
            (f.type?.toLowerCase() === "burgerraadslid" || f.role?.toLowerCase().includes("burgerraadslid"))
        );
    const hasBurgerraadslid = selectedBurgerraadsleden.length > 0;

    const effectiveTitle = (newVIsExplainer ? newVTitle : (newVBurgerTitle || newVTitle)).trim();
    if (hasBurgerraadslid && !effectiveTitle) {
      toast.error("Als de video aan een burgerraadslid is gekoppeld, is een titel verplicht!");
      return;
    }

    setIsSubmittingVideo(true);
    setVideoUploadProgress(null);

    try {
      let finalVideoUrl = newVUrl;

      // Als de gebruiker een lokaal videobestand heeft gekozen, upload dit via 8MB chunks.
      // Hierdoor wordt Google Cloud Run's 32MB HTTP/1 limiet omzeild en werken uploads tot 600MB vlekkeloos!
      if (newVFile) {
        setVideoUploadProgress({
          percent: 0,
          loadedMb: "0.0",
          totalMb: (newVFile.size / (1024 * 1024)).toFixed(1),
          speedMb: "0.0",
        });
        finalVideoUrl = await uploadVideoInChunks(newVFile, (percent, loadedMb, totalMb, speedMb) => {
          setVideoUploadProgress({ percent, loadedMb, totalMb, speedMb });
        });
      }

      const formData = new FormData();
      formData.append("isExplainer", newVIsExplainer ? "true" : "false");
      formData.append("title", effectiveTitle || newVTitle);
      if (!newVIsExplainer && newVBurgerTitle) formData.append("burgerraadslidTitle", newVBurgerTitle);
      if (newVDescription) formData.append("description", newVDescription);
      formData.append("category", newVCategory || (newVIsExplainer ? "Explainer" : "Algemeen"));
      formData.append("date", newVDate || new Date().toISOString().slice(0, 10));
      formData.append("wijkSlug", newVWijk);
      formData.append("fractieledenIds", JSON.stringify(newVIsExplainer ? [] : selectedFleden));
      if (finalVideoUrl) formData.append("videoUrl", finalVideoUrl);
      if (newVThumbnail) formData.append("thumbnail", newVThumbnail);

      // Optionele koppeling met hoofdstuk & standpunt
      if (newVHoofdstuk !== "") {
        formData.append("hoofdstukNr", String(newVHoofdstuk));
      }
      if (newVStandpunt !== "") {
        formData.append("standpuntNr", String(newVStandpunt));
        const selH = hoofdstukken.find((h) => h.nr === Number(newVHoofdstuk));
        const selS = selH?.standpunten.find((s) => s.nr === Number(newVStandpunt));
        if (selS?.titel) {
          formData.append("standpuntTitel", selS.titel);
        }
      }

      // Eindscherm & Automatisch vervolg (optioneel)
      formData.append("autoPlayNextVideoId", newVAutoPlayNextId || "");
      formData.append("relatedVideoIds", JSON.stringify(newVRelatedVideoIds));

      const endpoint = editingVideoId ? `/api/admin/videos/${editingVideoId}` : "/api/admin/videos";
      const method = editingVideoId ? "PUT" : "POST";
      const res = await fetch(endpoint, {
        method,
        headers,
        body: formData,
      });

      if (res.ok) {
        toast.success(editingVideoId ? "Video succesvol bijgewerkt!" : "Video succesvol opgeslagen!");
        fetchVideos();
        cancelEditVideo();
      } else {
        if (res.status === 413) {
          toast.error("Het videobestand is te groot voor de server (max 600 MB). Gebruik een YouTube of Vimeo link.");
          return;
        }
        if (res.status === 401 || res.status === 403) {
          toast.error("U bent niet gemachtigd of uw sessie is verlopen. Log opnieuw in als beheerder.");
          return;
        }
        const errData = await res.json().catch(() => ({}));
        toast.error(errData.error || errData.message || `Fout bij opslaan (HTTP ${res.status})`);
      }
    } catch (error: any) {
      console.error("[SUBMIT VIDEO ERROR]", error);
      toast.error(error?.message || "Netwerkfout bij opslaan van video");
    } finally {
      setIsSubmittingVideo(false);
      setVideoUploadProgress(null);
    }
  };

  const deleteVideo = async (id: string) => {
    if (confirm("Video verwijderen?")) {
      await fetch(`/api/admin/videos/${id}`, { method: "DELETE", headers });
      toast.success("Verwijderd");
      fetchVideos();
    }
  };

  const startEditNews = (item: NewsItem) => {
    setEditingNewsId(item.id);
    setNTitle(item.title);
    setNPublishedAt(toLocalDateTimeInput(item.createdAt || item.date));
    setNCategory(item.category || "Algemeen");
    setNWijkSlug(item.wijkSlug || "");
    setNAuthorId(item.authorId || "");
    setNDesc(item.description || item.excerpt || "");
    setNContent(item.content || "");
    setNIsHidden(Boolean(item.isHidden));
    setNMembersOnly(Boolean(item.membersOnly || item.isMembersOnly));
    setNThumb(null);
    setNHeader(null);

    // Video fields
    setNVideo(null);
    setNVideoUrl(item.videoUrl || "");
    setNVideoTitle(item.videoTitle || "");

    // Verdiepende brondocumenten (.PDF) fields
    setNPendingSourceDocs([]);
    setNExistingSourceDocs(getArticleSourceDocuments(item));
    setNUnlinkingDocId(null);
    setNSourceDocInputKey((k) => k + 1);

    // Linked standpunten fields (normaliseer oude 'verdieping'/'bron' waarden naar 'bijlage')
    if (item.linkedStandpunten && Array.isArray(item.linkedStandpunten)) {
      setNLinkedStandpunten(
        item.linkedStandpunten.map((ls) => ({
          ...ls,
          type: "bijlage",
        }))
      );
    } else {
      setNLinkedStandpunten([]);
    }

    toast.info(`Bericht '${item.title}' geladen in editor`);
  };

  const cancelEditNews = () => {
    setEditingNewsId(null);
    setNTitle("");
    setNPublishedAt(toLocalDateTimeInput());
    setNCategory("");
    setNWijkSlug("");
    setNAuthorId("");
    setNDesc("");
    setNContent("");
    setNIsHidden(false);
    setNMembersOnly(false);
    setNThumb(null);
    setNHeader(null);

    // Video fields
    setNVideo(null);
    setNVideoUrl("");
    setNVideoTitle("");

    // Verdiepende brondocumenten (.PDF) fields
    setNPendingSourceDocs([]);
    setNExistingSourceDocs([]);
    setNUnlinkingDocId(null);
    setNSourceDocInputKey((k) => k + 1);

    // Linked standpunten fields
    setNLinkedStandpunten([]);
  };

  const handleUnlinkExistingSourceDoc = async (doc: NewsSourceDocument) => {
    if (!editingNewsId) {
      setNExistingSourceDocs((prev) => prev.filter((d) => d.id !== doc.id && d.url !== doc.url));
      return;
    }
    setNUnlinkingDocId(doc.id);
    try {
      const res = await fetch(
        `/api/admin/news/${encodeURIComponent(editingNewsId)}/source-documents/${encodeURIComponent(doc.id)}`,
        {
          method: "DELETE",
          headers,
        }
      );
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (Array.isArray(data.sourceDocuments)) {
          setNExistingSourceDocs(data.sourceDocuments);
        } else {
          setNExistingSourceDocs((prev) => prev.filter((d) => d.id !== doc.id && d.url !== doc.url));
        }
        fetchNews();
        toast.success(`Brondocument '${doc.title || doc.name}' ontkoppeld.`);
      } else {
        const errData = await res.json().catch(() => ({}));
        // Always update local list as fallback so clicking Opslaan persists removal cleanly
        setNExistingSourceDocs((prev) => prev.filter((d) => d.id !== doc.id && d.url !== doc.url));
        toast.warning(errData.error || "Document uit lijst gehaald — klik op Wijzigingen Opslaan om te bevestigen.");
      }
    } catch {
      setNExistingSourceDocs((prev) => prev.filter((d) => d.id !== doc.id && d.url !== doc.url));
      toast.warning("Document uit lijst gehaald — klik op Wijzigingen Opslaan om te bevestigen.");
    } finally {
      setNUnlinkingDocId(null);
    }
  };

  const submitNews = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nTitle.trim()) {
      toast.error("Voer een titel in");
      return;
    }
    if (!nContent.trim()) {
      toast.error("Voer tekst of HTML-inhoud in");
      return;
    }

    const selectedWijkObj = dynamicWijken.find((w) => w.slug === nWijkSlug);
    const selectedAuthor = fractieleden.find((f) => String(f.id) === String(nAuthorId));

    const parsedPubDate = nPublishedAt ? new Date(nPublishedAt) : new Date();
    const validPubIso = isNaN(parsedPubDate.getTime())
      ? new Date().toISOString()
      : parsedPubDate.toISOString();
    const validDateOnly = nPublishedAt && nPublishedAt.length >= 10
      ? nPublishedAt.slice(0, 10)
      : validPubIso.slice(0, 10);

    const formData = new FormData();
    formData.append("title", nTitle);
    formData.append("publishedAt", validPubIso);
    formData.append("createdAt", validPubIso);
    formData.append("date", validDateOnly);
    formData.append("category", nCategory || "Algemeen");
    formData.append("wijkSlug", nWijkSlug);
    formData.append("wijkNaam", selectedWijkObj ? selectedWijkObj.naam : "");
    formData.append("authorId", nAuthorId);
    formData.append("authorName", selectedAuthor ? selectedAuthor.name : "");
    formData.append("authorRole", selectedAuthor ? (selectedAuthor.role || selectedAuthor.type || "") : "");
    formData.append("authorAvatar", selectedAuthor ? (selectedAuthor.imageUrl || selectedAuthor.imgUrl || "") : "");
    formData.append("description", nDesc);
    formData.append("content", nContent);
    formData.append("isHidden", String(nIsHidden));
    formData.append("membersOnly", String(nMembersOnly));
    formData.append("isMembersOnly", String(nMembersOnly));
    formData.append("linkedStandpunten", JSON.stringify(nLinkedStandpunten));
    if (nThumb) formData.append("thumbnail", nThumb);
    if (nHeader) formData.append("header", nHeader);

    // Video fields
    if (nVideo) formData.append("video", nVideo);
    formData.append("videoUrl", nVideoUrl);
    formData.append("videoTitle", nVideoTitle);

    // Verdiepende brondocumenten (.PDF) fields
    nPendingSourceDocs.forEach((entry) => {
      formData.append("sourceDocuments", entry.file);
    });
    formData.append(
      "newSourceDocumentTitles",
      JSON.stringify(nPendingSourceDocs.map((entry) => entry.title))
    );
    if (editingNewsId) {
      formData.append("existingSourceDocuments", JSON.stringify(nExistingSourceDocs));
    }

    try {
      let res;
      if (editingNewsId) {
        res = await fetch(`/api/admin/news/${editingNewsId}`, {
          method: "PUT",
          headers,
          body: formData,
        });
      } else {
        res = await fetch("/api/admin/news", {
          method: "POST",
          headers,
          body: formData,
        });
      }

      if (res.ok) {
        toast.success(
          editingNewsId
            ? "Nieuwsbericht succesvol bijgewerkt!"
            : nIsHidden
            ? "Nieuwsbericht opgeslagen als onzichtbaar concept!"
            : "Nieuwsbericht gepubliceerd!"
        );
        fetchNews();
        cancelEditNews();
      } else {
        const errData = await res.json().catch(() => ({}));
        toast.error(errData.error || errData.message || `Fout bij opslaan van nieuwsbericht (HTTP ${res.status})`);
      }
    } catch (error: any) {
      toast.error(error?.message || "Fout bij opslaan");
    }
  };

  const handleUploadAndInsertVideoIntoContent = async () => {
    let targetUrl = nVideoUrl.trim();

    if (nVideo) {
      setIsUploadingVideoToContent(true);
      try {
        const formData = new FormData();
        formData.append("video", nVideo);
        const res = await fetch("/api/admin/news/upload-video", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
          },
          body: formData,
        });
        const data = await res.json();
        if (!res.ok || !data.url) {
          throw new Error(data.error || "Uploaden van videobestand mislukt");
        }
        targetUrl = data.url;
        setNVideoUrl(data.url);
        toast.success("Videobestand geüpload naar server!");
      } catch (err: any) {
        toast.error(err?.message || "Fout bij uploaden video");
        setIsUploadingVideoToContent(false);
        return;
      } finally {
        setIsUploadingVideoToContent(false);
      }
    }

    if (!targetUrl) {
      toast.error("Selecteer eerst een .mp4 videobestand of voer een video-URL in.");
      return;
    }

    const titleAttr = nVideoTitle.trim() ? `title="${nVideoTitle.trim().replace(/"/g, '&quot;')}"` : "";
    const captionHtml = nVideoTitle.trim()
      ? `\n  <figcaption class="p-3 text-xs text-muted-foreground text-center italic bg-muted/40 border-t border-border/60">${nVideoTitle.trim()}</figcaption>`
      : "";

    const videoSnippet = `\n<figure class="my-6 rounded-2xl overflow-hidden border border-border/80 shadow-md bg-black/5 dark:bg-black/40">
  <video controls playsinline preload="metadata" ${titleAttr} class="w-full max-h-[520px] rounded-xl object-contain bg-black">
    <source src="${targetUrl}" type="video/mp4" />
    Uw browser ondersteunt de HTML5 videospeler niet.
  </video>${captionHtml}
</figure>\n<p class="mb-4 leading-relaxed"></p>\n`;

    setNContent((prev) => (prev ? `${prev}\n${videoSnippet}` : videoSnippet));
    toast.success("MP4 Video succesvol ingevoegd in de artikeltekst!");
  };

  const toggleNewsVisibility = async (id: string, currentIsHidden?: boolean) => {
    try {
      const targetIsHidden = !currentIsHidden;
      let res = await fetch(`/api/admin/news/${id}/toggle-visibility`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify({ isHidden: targetIsHidden }),
      });

      // Fallback voor proxies / VPS Nginx configuraties die PATCH blokkeren
      if (res.status === 404 || res.status === 405) {
        res = await fetch(`/api/admin/news/${id}/toggle-visibility`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...headers,
          },
          body: JSON.stringify({ isHidden: targetIsHidden }),
        });
      }

      if (res.ok) {
        toast.success(
          targetIsHidden
            ? "Nieuwsbericht op 'onzichtbaar' gezet (verborgen op /nieuws)"
            : "Nieuwsbericht op 'zichtbaar' gezet (openbaar op /nieuws)"
        );
        fetchNews();
      } else {
        const errData = await res.json().catch(() => ({}));
        toast.error(errData.error || errData.message || `Kon zichtbaarheid niet wijzigen (HTTP ${res.status})`);
      }
    } catch (_err: any) {
      toast.error(_err?.message || "Fout bij wijzigen van zichtbaarheid");
    }
  };

  const toggleNewsMembersOnly = async (id: string, currentMembersOnly?: boolean) => {
    try {
      const target = !currentMembersOnly;
      let res = await fetch(`/api/admin/news/${id}/toggle-members-only`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify({ membersOnly: target }),
      });

      // Fallback voor proxies / VPS Nginx configuraties die PATCH blokkeren
      if (res.status === 404 || res.status === 405) {
        res = await fetch(`/api/admin/news/${id}/toggle-members-only`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...headers,
          },
          body: JSON.stringify({ membersOnly: target }),
        });
      }

      if (res.ok) {
        toast.success(
          target
            ? "Nieuwsbericht ingesteld als 'Alleen voor leden'"
            : "Nieuwsbericht ingesteld als 'Openbaar voor iedereen'"
        );
        fetchNews();
      } else {
        const errData = await res.json().catch(() => ({}));
        toast.error(errData.error || errData.message || `Kon toegangsstatus niet wijzigen (HTTP ${res.status})`);
      }
    } catch (_err: any) {
      toast.error(_err?.message || "Fout bij wijzigen van ledenstatus");
    }
  };

  const deleteNews = async (id: string) => {
    if (confirm("Nieuwsbericht verwijderen?")) {
      await fetch(`/api/admin/news/${id}`, { method: "DELETE", headers });
      toast.success("Nieuwsbericht verwijderd");
      fetchNews();
    }
  };

  const saveInlineNewsDate = async (id: string) => {
    if (!inlineDateValue) {
      toast.error("Kies een geldige datum en tijd");
      return;
    }
    const parsed = new Date(inlineDateValue);
    if (isNaN(parsed.getTime())) {
      toast.error("Ongeldige datum of tijd");
      return;
    }
    const iso = parsed.toISOString();
    const dateOnly = inlineDateValue.slice(0, 10);

    try {
      let res = await fetch(`/api/admin/news/${id}/published-at`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify({ publishedAt: iso, createdAt: iso, date: dateOnly }),
      });

      if (res.status === 404 || res.status === 405) {
        res = await fetch(`/api/admin/news/${id}/published-at`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...headers,
          },
          body: JSON.stringify({ publishedAt: iso, createdAt: iso, date: dateOnly }),
        });
      }

      if (res.ok) {
        toast.success("Publicatiedatum & volgorde bijgewerkt!");
        if (editingNewsId === id) {
          setNPublishedAt(inlineDateValue);
        }
        setInlineDateEditId(null);
        fetchNews();
      } else {
        const errData = await res.json().catch(() => ({}));
        toast.error(errData.error || "Kon publicatiedatum niet wijzigen");
      }
    } catch (err: any) {
      toast.error(err?.message || "Fout bij opslaan van publicatiedatum");
    }
  };

  const startEditEvent = (ev: EventItem) => {
    setEditingEventId(ev.id);
    setETitle(ev.title || "");
    setEDate(ev.date || "");
    setEAddress(ev.address || "");
    setEStart(ev.startTime || "");
    setEEnd(ev.endTime || "");
    setEShortDesc(ev.shortDescription || "");
    setEDesc(ev.description || "");
    setEPublic(ev.isPublic !== false);
    setEPublish(ev.isPublished !== false);
    setENonMemberPrice(ev.nonMemberPrice !== undefined ? String(ev.nonMemberPrice) : "0");
    setETicketNotes(ev.ticketNotes || "");
    setELocationHiddenUntil12h(ev.locationHiddenUntil12h !== false);
    setEShareWithPartners(Boolean(ev.shareWithPartners));
    setEThumb(null);
    setEBgImage(null);
    setEExistingThumbUrl(ev.thumbnailUrl || "");
    setEExistingBgUrl(ev.backgroundUrl || ev.headerUrl || "");
    setERemoveThumb(false);
    setERemoveBg(false);
    setEFileResetKey((k) => k + 1);
    window.scrollTo({ top: 350, behavior: "smooth" });
  };

  const cancelEditEvent = () => {
    setEditingEventId(null);
    setETitle("");
    setEDate("");
    setEAddress("");
    setEStart("");
    setEEnd("");
    setEShortDesc("");
    setEDesc("");
    setEPublic(true);
    setEPublish(true);
    setENonMemberPrice("0");
    setETicketNotes("");
    setELocationHiddenUntil12h(true);
    setEShareWithPartners(false);
    setEThumb(null);
    setEBgImage(null);
    setEExistingThumbUrl("");
    setEExistingBgUrl("");
    setERemoveThumb(false);
    setERemoveBg(false);
    setEFileResetKey((k) => k + 1);
  };

  const submitEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    const formData = new FormData();
    formData.append("title", eTitle);
    formData.append("date", eDate);
    formData.append("address", eAddress);
    formData.append("startTime", eStart);
    formData.append("endTime", eEnd);
    formData.append("shortDescription", eShortDesc);
    formData.append("description", eDesc);
    formData.append("isPublic", String(ePublic));
    formData.append("isPublished", String(ePublish));
    formData.append("nonMemberPrice", eNonMemberPrice || "0");
    formData.append("ticketNotes", eTicketNotes);
    formData.append("locationHiddenUntil12h", String(eLocationHiddenUntil12h));
    formData.append("shareWithPartners", String(eShareWithPartners));
    if (eThumb) {
      formData.append("thumbnail", eThumb);
    } else if (eRemoveThumb) {
      formData.append("removeThumbnail", "true");
    }
    if (eBgImage) {
      formData.append("backgroundImage", eBgImage);
    } else if (eRemoveBg) {
      formData.append("removeBackgroundImage", "true");
    }

    try {
      const url = editingEventId ? `/api/admin/events/${editingEventId}` : "/api/admin/events";
      const method = editingEventId ? "PUT" : "POST";
      const res = await fetch(url, { method, headers, body: formData });
      if (res.ok) {
        toast.success(editingEventId ? "Evenement succesvol bijgewerkt!" : "Evenement toegevoegd!");
        fetchEvents();
        fetchCancellationAnalytics();
        cancelEditEvent();
      } else {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error || "Fout bij opslaan");
      }
    } catch (error) {
      toast.error("Fout bij opslaan");
    }
  };

  const toggleEventField = async (id: string, field: string, value: boolean) => {
    await fetch(`/api/admin/events/${id}`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    fetchEvents();
  };

  const deleteEvent = async (id: string) => {
    if (confirm("Evenement verwijderen?")) {
      await fetch(`/api/admin/events/${id}`, { method: "DELETE", headers });
      toast.success("Verwijderd");
      fetchEvents();
    }
  };

  if (!isAuthenticated) return <Navigate to="/login" />;
  if (
    user?.role !== "admin" &&
    user?.role !== "penningmeester" &&
    user?.role !== "secretaris" &&
    user?.role !== "voorzitter" &&
    user?.role !== "key-user"
  )
    return <Navigate to="/dashboard" />;

  // Dedicated view for Voorzitter: can ONLY see and access their own Voorzitterpaneel
  if (user?.role === "voorzitter") {
    return (
      <div className="min-h-screen pt-32 pb-24 container mx-auto px-6 max-w-6xl">
        <div className="mb-10 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-[0.3em] text-amber-600 dark:text-amber-400 font-semibold mb-2 flex items-center gap-2">
              <Gavel className="w-4 h-4" />
              <span>Partijvoorzitter & Bestuursleiding</span>
            </div>
            <h1 className="text-4xl md:text-5xl font-display text-zinc-950 dark:text-white mb-3">
              Voorzitterpaneel
            </h1>
            <p className="text-muted-foreground text-sm max-w-3xl">
              Exclusief voorzitterportaal: vergaderingleiding (ALV & Bestuur), de 5 fractie-instrumenten, organisatie van het bestuur & commissies, 4-jaarcyclus, integriteitsborging en inwonersverbinding in {party.municipalityName}.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Link to="/dashboard">
              <Button
                variant="outline"
                className="text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 border-border hover:border-accent"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Naar Ledenportaal</span>
              </Button>
            </Link>
          </div>
        </div>

        <ChairmanManager token={token} currentUser={user} headers={headers} />
      </div>
    );
  }

  // Dedicated view for Secretaris: can ONLY see and access their own Secretarispaneel
  if (user?.role === "secretaris") {
    return (
      <div className="min-h-screen pt-32 pb-24 container mx-auto px-6 max-w-6xl">
        <div className="mb-10 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-[0.3em] text-indigo-600 dark:text-indigo-400 font-semibold mb-2 flex items-center gap-2">
              <FolderKanban className="w-4 h-4" />
              <span>Secretariaat & Bestuursorganisatie</span>
            </div>
            <h1 className="text-4xl md:text-5xl font-display text-zinc-950 dark:text-white mb-3">
              Secretarispaneel
            </h1>
            <p className="text-muted-foreground text-sm max-w-3xl">
              Exclusief secretarisportaal: 1-jaars secretariscyclus, ALV- en bestuursvergaderingen, actiepunten, correspondentie, wettelijke compliance (WBTR/KvK) en partijdocumenten.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsTwoFactorDialogOpen(true)}
              className="text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 border-border hover:border-accent"
            >
              <ShieldCheck className={`w-4 h-4 ${user?.twoFactorEnabled ? "text-emerald-500" : "text-accent"}`} />
              <span>{user?.twoFactorEnabled ? "2FA Actief" : "2FA Instellen"}</span>
            </Button>
            <Link to="/dashboard">
              <Button
                variant="outline"
                className="text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 border-border hover:border-accent"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Naar Ledenportaal</span>
              </Button>
            </Link>
          </div>
        </div>

        <SecretaryManager token={token} currentUser={user} headers={headers} />
        <Dialog open={isTwoFactorDialogOpen} onOpenChange={setIsTwoFactorDialogOpen}>
          <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
            <TwoFactorSettingsCard embedded />
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  // Dedicated view for Penningmeester: can ONLY see and access their own Penningmeesterpaneel
  if (user?.role === "penningmeester") {
    return (
      <div className="min-h-screen pt-32 pb-24 container mx-auto px-6 max-w-6xl">
        <div className="mb-10 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-[0.3em] text-emerald-600 dark:text-emerald-400 font-semibold mb-2 flex items-center gap-2">
              <CreditCard className="w-4 h-4" />
              <span>Financieel Beheer & Administratie</span>
            </div>
            <h1 className="text-4xl md:text-5xl font-display text-zinc-950 dark:text-white mb-3">
              Penningmeesterpaneel
            </h1>
            <p className="text-muted-foreground text-sm max-w-3xl">
              Exclusief penningmeesterportaal: financieel kasboek, facturen en declaraties met vierogenprincipe, bankrekeningen, ledencontributies, giftenregister en kascommissie-verantwoording.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsTwoFactorDialogOpen(true)}
              className="text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 border-border hover:border-accent"
            >
              <ShieldCheck className={`w-4 h-4 ${user?.twoFactorEnabled ? "text-emerald-500" : "text-accent"}`} />
              <span>{user?.twoFactorEnabled ? "2FA Actief" : "2FA Instellen"}</span>
            </Button>
            <Link to="/dashboard">
              <Button
                variant="outline"
                className="text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 border-border hover:border-accent"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Naar Ledenportaal</span>
              </Button>
            </Link>
          </div>
        </div>

        <TreasurerManager token={token} currentUser={user} headers={headers} />
        <Dialog open={isTwoFactorDialogOpen} onOpenChange={setIsTwoFactorDialogOpen}>
          <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
            <TwoFactorSettingsCard embedded />
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  const formatMessageDate = (dateStr?: string | null) => {
    if (!dateStr) return "";
    try {
      const d = new Date(dateStr);
      return d.toLocaleDateString("nl-NL", {
        day: "numeric",
        month: "long",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return dateStr;
    }
  };

  const filteredMessages = messages.filter((m) => {
    if (messageFilter !== "all" && m.status !== messageFilter) {
      return false;
    }
    if (messageSearch.trim()) {
      const q = messageSearch.toLowerCase();
      const matchName = m.name?.toLowerCase().includes(q);
      const matchEmail = m.email?.toLowerCase().includes(q);
      const matchSubject = m.subject?.toLowerCase().includes(q);
      const matchMessage = m.message?.toLowerCase().includes(q);
      const matchPhone = m.phone?.toLowerCase().includes(q);
      return Boolean(matchName || matchEmail || matchSubject || matchMessage || matchPhone);
    }
    return true;
  });

  const selectedMsg = messages.find((m) => m.id === selectedMessageId);
  const unansweredCount = messages.filter((m) => m.status === "moet nog beantwoord worden").length;

  return (
    <div className="min-h-screen pt-32 pb-24 container mx-auto px-6 max-w-6xl">
      <div className="mb-10 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="text-xs uppercase tracking-[0.3em] text-accent font-semibold mb-2">
            Beheerdersportaal
          </div>
          <h1 className="text-4xl md:text-5xl font-display text-zinc-950 dark:text-white mb-3">
            Beheerderspaneel
          </h1>
          <p className="text-muted-foreground text-sm">
            Beheer leden, financiën & facturatie, secretariaat, fractieleden, video's, nieuwsberichten, categorieën, agenda-evenementen, stemgedrag en server-updates.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            onClick={() => setActiveTab("voorzitter")}
            variant={activeTab === "voorzitter" ? "default" : "outline"}
            className={`shrink-0 text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 cursor-pointer ${
              activeTab === "voorzitter"
                ? "bg-amber-600 text-white hover:bg-amber-700"
                : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20"
            }`}
          >
            <Gavel className="w-4 h-4 text-amber-600" />
            <span>Voorzitter</span>
          </Button>
          <Button
            type="button"
            onClick={() => setActiveTab("secretaris")}
            variant={activeTab === "secretaris" ? "default" : "outline"}
            className={`shrink-0 text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 cursor-pointer ${
              activeTab === "secretaris"
                ? "bg-indigo-600 text-white hover:bg-indigo-700"
                : "border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20"
            }`}
          >
            <FolderKanban className="w-4 h-4 text-indigo-600" />
            <span>Secretaris</span>
          </Button>
          <Button
            type="button"
            onClick={() => setActiveTab("penningmeester")}
            variant={activeTab === "penningmeester" ? "default" : "outline"}
            className={`shrink-0 text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 cursor-pointer ${
              activeTab === "penningmeester"
                ? "bg-emerald-600 text-white hover:bg-emerald-700"
                : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
            }`}
          >
            <CreditCard className="w-4 h-4 text-emerald-600" />
            <span>Penningmeester</span>
          </Button>
          <Link to="/raadspaneel">
            <Button
              type="button"
              variant="outline"
              className="shrink-0 text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 cursor-pointer border-accent/60 bg-accent/15 text-accent hover:bg-accent/25 hover:border-accent"
            >
              <ShieldCheck className="w-4 h-4 text-accent" />
              <span>Raadspaneel</span>
            </Button>
          </Link>
          <Button
            type="button"
            onClick={() => setIsTwoFactorDialogOpen(true)}
            variant="outline"
            title="Configureer of beheer uw eigen Google Authenticator 2FA"
            className={`shrink-0 text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 cursor-pointer ${
              user?.twoFactorEnabled
                ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                : "border-border hover:border-accent"
            }`}
          >
            <ShieldCheck className={`w-4 h-4 ${user?.twoFactorEnabled ? "text-emerald-500" : "text-accent"}`} />
            <span>{user?.twoFactorEnabled ? "2FA Actief" : "2FA Beveiliging"}</span>
          </Button>
          <Button
            type="button"
            onClick={() => setIsTicketScannerOpen(true)}
            variant="outline"
            className="shrink-0 text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 cursor-pointer border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 hover:border-accent"
          >
            <QrCode className="w-4 h-4 text-accent" />
            <span>Ticket Scanner</span>
          </Button>
          <Button
            type="button"
            onClick={handlePurgeServerCache}
            disabled={isPurgingServerCache}
            variant="outline"
            title="Leeg direct de Server-Side Snapshot Cache, herbouw alle statische videothumbnails (.webp + .jpg) en ververs Cloudflare CDN"
            className="shrink-0 text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 cursor-pointer border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
          >
            <RotateCcw className={`w-4 h-4 text-emerald-500 ${isPurgingServerCache ? "animate-spin" : ""}`} />
            <span>{isPurgingServerCache ? "Cache verversen..." : "Cache Legen"}</span>
          </Button>
          <Button
            type="button"
            onClick={() => setActiveTab("party-settings")}
            variant={activeTab === "party-settings" ? "default" : "outline"}
            className={`shrink-0 text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 cursor-pointer ${
              activeTab === "party-settings"
                ? "bg-primary text-primary-foreground"
                : "border-primary/40 bg-primary/10 text-foreground hover:border-primary"
            }`}
          >
            <SlidersHorizontal className="w-4 h-4 text-accent" />
            <span>Partij-instellingen</span>
          </Button>
          <Button
            type="button"
            onClick={() => setActiveTab("system")}
            variant={activeTab === "system" ? "default" : "outline"}
            className={`shrink-0 text-xs font-semibold uppercase tracking-wider gap-2 h-10 px-4 cursor-pointer ${
              activeTab === "system" ? "bg-accent text-accent-foreground" : "border-border hover:border-accent"
            }`}
          >
            <Server className="w-4 h-4 text-accent" />
            <span>Systeem & Updates</span>
          </Button>
        </div>
      </div>

      {user && !user.twoFactorEnabled && (
        <div className="mb-6 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm text-foreground">
              <span className="font-semibold">Beveiligingsadvies voor beheerders &amp; bestuur:</span>{" "}
              <span className="text-muted-foreground">
                Schakel Google Authenticator (2FA) in om uw beheer- en SSO-account extra te beschermen tegen ongeautoriseerde toegang.
              </span>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => setIsTwoFactorDialogOpen(true)}
            className="shrink-0 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold"
          >
            <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
            Nu 2FA instellen
          </Button>
        </div>
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="mb-8 flex flex-wrap gap-2 h-auto bg-muted/40 p-1.5 rounded-xl border border-border">
          <TabsTrigger value="users" className="gap-2 text-xs">
            <Users className="w-4 h-4" /> Ledenbeheer
          </TabsTrigger>
          <TabsTrigger value="login-beheer" className="gap-2 text-xs font-semibold text-accent">
            <Sparkles className="w-4 h-4 text-accent" /> Inlogpagina (/login)
          </TabsTrigger>
          <TabsTrigger value="voorzitter" className="gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300 bg-amber-500/10 data-[state=active]:bg-amber-600 data-[state=active]:text-white">
            <Gavel className="w-4 h-4 text-amber-600 data-[state=active]:text-white" /> Voorzitterpaneel
          </TabsTrigger>
          <TabsTrigger value="secretaris" className="gap-2 text-xs font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-500/10 data-[state=active]:bg-indigo-600 data-[state=active]:text-white">
            <FolderKanban className="w-4 h-4 text-indigo-600 data-[state=active]:text-white" /> Secretarispaneel
          </TabsTrigger>
          <TabsTrigger value="penningmeester" className="gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 data-[state=active]:bg-emerald-600 data-[state=active]:text-white">
            <CreditCard className="w-4 h-4 text-emerald-600 data-[state=active]:text-white" /> Penningmeesterpaneel
          </TabsTrigger>
          <TabsTrigger value="bestuur" className="gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300 bg-amber-500/10 data-[state=active]:bg-amber-600 data-[state=active]:text-white">
            <Users className="w-4 h-4 text-amber-600 data-[state=active]:text-white" /> Bestuursbeheer
          </TabsTrigger>
          <TabsTrigger value="messages" className="gap-2 text-xs relative">
            <Inbox className="w-4 h-4" /> Berichten
            {messages.filter((m) => m.status === "moet nog beantwoord worden").length > 0 && (
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                {messages.filter((m) => m.status === "moet nog beantwoord worden").length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="fractie" className="gap-2 text-xs">
            <ShieldCheck className="w-4 h-4" /> Fractieleden
          </TabsTrigger>
          <TabsTrigger value="stemgedrag" className="gap-2 text-xs">
            <Vote className="w-4 h-4 text-accent" /> Stemgedrag
          </TabsTrigger>
          <TabsTrigger value="stellingen" className="gap-2 text-xs">
            <ThumbsUp className="w-4 h-4 text-accent" /> Fractie Peilingen
          </TabsTrigger>
          <TabsTrigger value="videos" className="gap-2 text-xs">
            <Video className="w-4 h-4" /> Video's
            {pendingNotubizClipsCount > 0 && (
              <span className="ml-0.5 px-1.5 py-0.2 rounded bg-accent text-accent-foreground text-[10px] font-bold tabular-nums">
                {pendingNotubizClipsCount}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="content-analytics" className="gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
            <BarChart3 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> Bereik &amp; Kijkcijfers (AVG)
          </TabsTrigger>
          {features.podcasts && (
            <TabsTrigger value="podcasts" className="gap-2 text-xs font-semibold text-purple-600 dark:text-purple-400">
              <Headphones className="w-4 h-4 text-purple-600 dark:text-purple-400" /> Podcasts
            </TabsTrigger>
          )}
          <TabsTrigger value="news" className="gap-2 text-xs">
            <Newspaper className="w-4 h-4" /> Nieuws
          </TabsTrigger>
          <TabsTrigger value="external-news" className="gap-2 text-xs font-semibold text-accent">
            <Globe className="w-4 h-4 text-accent" /> Nieuws Extern (In de Media)
          </TabsTrigger>
          <TabsTrigger value="categories" className="gap-2 text-xs">
            <Tag className="w-4 h-4 text-accent" /> Categoriebeheer
          </TabsTrigger>
          <TabsTrigger value="agenda" className="gap-2 text-xs">
            <CalendarDays className="w-4 h-4" /> Agenda
          </TabsTrigger>
          <TabsTrigger value="faqs" className="gap-2 text-xs">
            <HelpCircle className="w-4 h-4 text-accent" /> FAQ Beheer
          </TabsTrigger>
          <TabsTrigger value="speerpunten" className="gap-2 text-xs">
            <Compass className="w-4 h-4 text-accent" /> Speerpunten
          </TabsTrigger>
          <TabsTrigger value="wijken" className="gap-2 text-xs">
            <MapPin className="w-4 h-4 text-accent" /> Wijken & Kernen
          </TabsTrigger>
          <TabsTrigger value="vacatures" className="gap-2 text-xs">
            <Briefcase className="w-4 h-4 text-accent" /> Vacatures & Aanmeldingen
          </TabsTrigger>
          <TabsTrigger value="documents" className="gap-2 text-xs">
            <FileText className="w-4 h-4 text-accent" /> Exclusieve Documenten
          </TabsTrigger>
          <TabsTrigger value="belafspraken" className="gap-2 text-xs">
            <Phone className="w-4 h-4 text-accent" /> Belafspraken
          </TabsTrigger>
          {features.newsletter && (
            <TabsTrigger value="newsletter" className="gap-2 text-xs text-accent">
              <Mail className="w-4 h-4 text-accent" /> Nieuwsbrief & Mailings
            </TabsTrigger>
          )}
          {features.councilAuditLogs && (
            <TabsTrigger value="council-audit" className="gap-2 text-xs text-accent">
              <FileSearch className="w-4 h-4 text-accent" /> Raadsarchief Auditlogs
            </TabsTrigger>
          )}
          <TabsTrigger value="overijssel-notubiz" className="gap-2 text-xs text-emerald-600 dark:text-emerald-400">
            <Building2 className="w-4 h-4" /> Provincie {party.provinceName || "Overijssel"} Sync
          </TabsTrigger>
          <TabsTrigger value="waterschap" className="gap-2 text-xs text-blue-600 dark:text-blue-400">
            <Waves className="w-4 h-4" /> Waterschap Sync
          </TabsTrigger>
          <TabsTrigger value="performance" className="gap-2 text-xs font-semibold text-rose-600 dark:text-rose-400">
            <Activity className="w-4 h-4 text-rose-500" /> Laadtijden &amp; Diagnostiek
          </TabsTrigger>
          {features.ssoDataproducts && (
            <TabsTrigger value="sso-analytics" className="gap-2 text-xs font-semibold text-accent">
              <Database className="w-4 h-4 text-accent" /> SSO &amp; Dataproducten
            </TabsTrigger>
          )}
          <TabsTrigger value="party-settings" className="gap-2 text-xs font-semibold text-foreground">
            <SlidersHorizontal className="w-4 h-4 text-accent" /> Partij-instellingen
          </TabsTrigger>
          <TabsTrigger value="system" className="gap-2 text-xs text-accent">
            <Server className="w-4 h-4" /> Systeem & Updates
          </TabsTrigger>
        </TabsList>

        {/* LEDENBEHEER */}
        <TabsContent value="users">
          <div className="bg-card rounded-xl border border-border p-6 shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border/60">
              <div>
                <h2 className="text-2xl font-display text-foreground">Geregistreerde Leden</h2>
                <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-muted-foreground">
                  <span className="px-2.5 py-0.5 rounded-full bg-muted border border-border font-medium">
                    {users.length} leden totaal
                  </span>
                  {features.newsletter && (
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 font-semibold flex items-center gap-1">
                      <Mail className="w-3 h-3" />
                      {users.filter((u) => u.newsletterSubscribed !== false && u.isActive !== false).length} nieuwsbrief
                    </span>
                  )}
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 font-semibold flex items-center gap-1">
                    <CreditCard className="w-3 h-3" />
                    {users.filter((u) => u.billingStatus === "paid").length} voldaan (€{users.filter((u) => u.billingStatus === "paid").reduce((sum, u) => sum + (u.paidAmount || 12), 0).toFixed(0)})
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 font-semibold flex items-center gap-1">
                    <AlertCircle className="w-3 h-3" />
                    {users.filter((u) => !u.billingStatus || u.billingStatus === "pending").length} openstaand
                  </span>
                </div>
              </div>

              {/* Export Buttons */}
              {features.newsletter && (
                <div className="flex flex-wrap items-center gap-2.5">
                  <Button
                    onClick={copyNewsletterEmails}
                    variant="outline"
                    size="sm"
                    className="h-9 px-3.5 text-xs font-semibold border-border bg-background hover:bg-muted"
                    title="Kopieer alle e-mailadressen van nieuwsbriefontvangers naar klembord"
                  >
                    <Copy className="w-3.5 h-3.5 mr-1.5" />
                    Kopieer E-mails
                  </Button>

                  <Button
                    onClick={exportNewsletterCsv}
                    size="sm"
                    className="h-9 px-4 text-xs font-semibold bg-accent text-accent-foreground hover:bg-accent/90 shadow-sm"
                    title="Download een CSV bestand met alle nieuwsbriefleden voor Excel of Mailchimp"
                  >
                    <Download className="w-3.5 h-3.5 mr-1.5" />
                    Exporteer Nieuwsbrief (CSV)
                  </Button>
                </div>
              )}
            </div>

            {/* Aanmeldingen in afwachting van goedkeuring (Fractieleden) */}
            {users.some((u) => u.portalApproved === false && u.role !== 'admin' && u.role !== 'key-user' && u.role !== 'voorzitter') && (
              <div className="bg-amber-500/10 border-2 border-amber-500/30 rounded-xl p-5 shadow-xs">
                <div className="flex items-center gap-2.5 mb-2">
                  <Clock className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                  <h3 className="font-display font-bold text-lg text-foreground">
                    Aanmeldingen in afwachting van goedkeuring ({users.filter((u) => u.portalApproved === false && u.role !== 'admin' && u.role !== 'key-user' && u.role !== 'voorzitter').length})
                  </h3>
                </div>
                <p className="text-xs text-muted-foreground mb-4">
                  Deze fractieleden hebben zich geregistreerd en wachten op acceptatie door een beheerder.
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {users
                    .filter((u) => u.portalApproved === false && u.role !== 'admin' && u.role !== 'key-user' && u.role !== 'voorzitter')
                    .map((pUser) => (
                      <div
                        key={pUser.id}
                        className="bg-card border border-border p-4 rounded-lg flex items-center justify-between gap-3 shadow-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-sm text-foreground truncate">
                            {pUser.fullName}
                          </div>
                          <div className="text-xs text-muted-foreground truncate">
                            @{pUser.username} &bull; {pUser.email || "Geen e-mail"}
                          </div>
                          <div className="text-[11px] text-amber-700 dark:text-amber-300 font-medium mt-1">
                            {party.municipalityName} &bull; In afwachting
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            size="sm"
                            onClick={() => approvePortalUser(pUser.id)}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs h-8 px-3"
                          >
                            <Check className="w-3.5 h-3.5 mr-1" />
                            Accepteren
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => rejectPortalUser(pUser.id, pUser.fullName)}
                            className="border-destructive/40 text-destructive hover:bg-destructive/10 text-xs h-8 px-2.5"
                          >
                            Weigeren
                          </Button>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-muted/50 text-muted-foreground uppercase text-xs">
                  <tr>
                    <th className="px-4 py-3">Naam</th>
                    <th className="px-4 py-3">Gebruikersnaam</th>
                    <th className="px-4 py-3">E-mailadres</th>
                    <th className="px-4 py-3">Woonplaats</th>
                    <th className="px-4 py-3">Rol</th>
                    <th className="px-4 py-3">Gemeente</th>
                    <th className="px-4 py-3">Contributie</th>
                    {features.newsletter && <th className="px-4 py-3">Nieuwsbrief</th>}
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Acties</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const resolvedEmail = (u.email && u.email.trim()) || (u.username.includes("@") ? u.username : `${u.username.toLowerCase()}@leden.${memberEmailDomain}`);
                    const isSubscribed = u.newsletterSubscribed !== false;

                    return (
                      <tr key={u.id} className="border-b border-border hover:bg-muted/30 transition-colors">
                        <td className="px-4 py-3 font-medium text-foreground">
                          {u.salutation} {u.fullName}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">{u.username}</td>
                        <td className="px-4 py-3 font-mono text-xs text-foreground/90">
                          {resolvedEmail}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">{u.city || "-"}</td>
                        <td className="px-4 py-3">
                          {u.id !== user?.id ? (
                            <select
                              className={`text-xs px-2 py-1 rounded border outline-none cursor-pointer ${
                                u.role === "admin"
                                  ? "bg-accent/20 text-accent border-accent/20 font-semibold"
                                  : u.role === "key-user"
                                  ? "bg-purple-500/20 text-purple-700 dark:text-purple-400 border-purple-500/30 font-semibold"
                                  : u.role === "voorzitter"
                                  ? "bg-amber-500/20 text-amber-700 dark:text-amber-400 border-amber-500/30 font-semibold"
                                  : u.role === "secretaris"
                                  ? "bg-indigo-500/20 text-indigo-700 dark:text-indigo-400 border-indigo-500/30 font-semibold"
                                  : u.role === "penningmeester"
                                  ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 font-semibold"
                                  : u.role === "vrijwilliger"
                                  ? "bg-amber-500/20 text-amber-700 dark:text-amber-400 border-amber-500/30"
                                  : u.role === "raadslid"
                                  ? "bg-primary/20 text-primary border-primary/30"
                                  : "bg-secondary text-secondary-foreground border-border"
                              }`}
                              value={u.role}
                              onChange={(e) => changeUserRole(u.id, e.target.value)}
                            >
                              <option value="admin">admin (beheerder)</option>
                              <option value="key-user">key-user (fractiebeheerder / goedkeurder)</option>
                              <option value="voorzitter">voorzitter (partijvoorzitter & bestuursleiding)</option>
                              <option value="secretaris">secretaris (bestuur & vereniging)</option>
                              <option value="penningmeester">penningmeester (financieel beheerder)</option>
                              <option value="vrijwilliger">vrijwilliger</option>
                              <option value="raadslid">raadslid</option>
                              <option value="member">member (lid)</option>
                            </select>
                          ) : (
                            <span
                              className={`px-2 py-1 rounded text-xs font-semibold ${
                                u.role === "admin"
                                  ? "bg-accent/20 text-accent"
                                  : u.role === "key-user"
                                  ? "bg-purple-500/20 text-purple-700 dark:text-purple-400 font-semibold"
                                  : u.role === "voorzitter"
                                  ? "bg-amber-500/20 text-amber-700 dark:text-amber-400"
                                  : u.role === "secretaris"
                                  ? "bg-indigo-500/20 text-indigo-700 dark:text-indigo-400"
                                  : u.role === "penningmeester"
                                  ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-400"
                                  : u.role === "vrijwilliger"
                                  ? "bg-amber-500/20 text-amber-700 dark:text-amber-400"
                                  : u.role === "raadslid"
                                  ? "bg-primary/20 text-primary"
                                  : "bg-secondary text-secondary-foreground"
                              }`}
                            >
                              {u.role}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span className="text-xs font-medium text-foreground">
                            {party.municipalityName}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <select
                            className={`text-xs px-2 py-1 rounded border outline-none cursor-pointer font-medium ${
                              u.billingStatus === "paid"
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                : u.billingStatus === "exempt"
                                ? "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30"
                                : "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                            }`}
                            value={u.billingStatus || "pending"}
                            onChange={(e) => changeUserBillingStatus(u.id, e.target.value)}
                            title="Klik om de facturatiestatus voor dit lid handmatig aan te passen"
                          >
                            <option value="paid">✓ Voldaan (€12,-)</option>
                            <option value="pending">⏳ Openstaand</option>
                            <option value="exempt">🛡️ Vrijgesteld</option>
                            <option value="failed">✕ Mislukt</option>
                          </select>
                          {u.paidAt && (
                            <div className="text-[10px] text-muted-foreground mt-0.5">
                              {new Date(u.paidAt).toLocaleDateString("nl-NL")}
                            </div>
                          )}
                        </td>
                        {features.newsletter && (
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => toggleUserNewsletter(u.id, isSubscribed)}
                            className="inline-flex items-center gap-1.5 transition-opacity hover:opacity-80 cursor-pointer"
                            title={`Klik om nieuwsbrief voor ${u.fullName} ${isSubscribed ? "uit" : "aan"} te zetten`}
                          >
                            {isSubscribed ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                                <Check className="w-3 h-3" /> Ontvangt
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground border border-border">
                                <X className="w-3 h-3" /> Afgemeld
                              </span>
                            )}
                          </button>
                        </td>
                        )}
                        <td className="px-4 py-3">
                          <div className="flex flex-col gap-1">
                            {u.portalApproved === false ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 w-fit">
                                <Clock className="w-3 h-3" /> In afwachting
                              </span>
                            ) : u.isActive ? (
                              <span className="flex items-center text-green-500 text-xs">
                                <Check className="w-3 h-3 mr-1" /> Actief
                              </span>
                            ) : (
                              <span className="flex items-center text-red-500 text-xs">
                                <X className="w-3 h-3 mr-1" /> Inactief
                              </span>
                            )}
                            {u.twoFactorEnabled && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 w-fit">
                                <ShieldCheck className="w-3 h-3" /> 2FA actief
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {u.portalApproved === false ? (
                            <div className="flex items-center justify-end gap-1.5 flex-wrap">
                              <Button
                                size="sm"
                                className="text-xs h-8 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                                onClick={() => approvePortalUser(u.id)}
                              >
                                <Check className="w-3.5 h-3.5 mr-1" />
                                Accepteren
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                className="text-xs h-8 text-destructive border-destructive/30 hover:bg-destructive/10"
                                onClick={() => rejectPortalUser(u.id, u.fullName)}
                              >
                                Weigeren
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-end gap-1.5 flex-wrap">
                              {u.twoFactorEnabled && (!((u.role === "admin" || u.role === "superadmin") && user?.role !== "admin" && user?.role !== "superadmin")) && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-xs h-8 text-amber-700 dark:text-amber-300 border-amber-500/40 hover:bg-amber-500/10"
                                  title={`2FA voor ${u.fullName || u.username} resetten`}
                                  onClick={() => setReset2faUser(u)}
                                >
                                  <ShieldCheck className="w-3.5 h-3.5 mr-1" />
                                  2FA resetten
                                </Button>
                              )}
                              {(!((u.role === "admin" || u.role === "superadmin") && user?.role !== "admin" && user?.role !== "superadmin")) && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-xs h-8"
                                  title={`Wachtwoord van ${u.fullName || u.username} handmatig resetten`}
                                  onClick={() => openResetPasswordDialog(u)}
                                >
                                  <KeyRound className="w-3.5 h-3.5 mr-1" />
                                  Wachtwoord resetten
                                </Button>
                              )}
                              {u.id !== user?.id && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-xs h-8"
                                  onClick={() => toggleUserStatus(u.id, u.isActive)}
                                >
                                  {u.isActive ? "Deactiveer" : "Activeer"}
                                </Button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* INSTELLINGEN: CONTRIBUTIE, REKENINGNUMMER & 'WORD LID' HULP POP-UP */}
          <div className="bg-card rounded-xl border border-border p-6 shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border/60">
              <div>
                <h3 className="text-xl font-display text-foreground flex items-center gap-2">
                  <Banknote className="w-5 h-5 text-primary" />
                  Instellingen Contributie, Rekeningnummer & 'Word Lid' Pop-up
                </h3>
                <p className="text-xs text-muted-foreground mt-1">
                  Beheer het partijrekeningnummer voor handmatige overboekingen en de automatische hulp pop-up op de /word-lid pagina.
                </p>
              </div>
              <Button
                type="button"
                onClick={handleSaveMembershipSettings}
                disabled={savingSettings}
                className="bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold px-4 h-9 shadow-sm"
              >
                {savingSettings ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <Save className="w-4 h-4 mr-1.5" />}
                Instellingen Opslaan
              </Button>
            </div>

            <form onSubmit={handleSaveMembershipSettings} className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Kolom 1: Bank- en Overboekingsgegevens */}
                <div className="space-y-4 p-5 rounded-xl bg-muted/30 border border-border">
                  <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    1. Bankgegevens voor Handmatige Overboeking
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    Deze gegevens worden getoond in de pop-up en de betaalinstructies op de website.
                  </p>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-foreground">
                      IBAN Rekeningnummer
                    </label>
                    <Input
                      value={settingsBankIban}
                      onChange={(e) => setSettingsBankIban(e.target.value)}
                      placeholder={party.donationIban || "bijv. NL00 BANK 0123 4567 89"}
                      className="text-xs h-9 font-mono"
                    />
                    <span className="text-[11px] text-muted-foreground block">
                      Het officiële partijrekeningnummer van {party.partyName}.
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-foreground">
                      Naam Rekeninghouder (t.n.v.)
                    </label>
                    <Input
                      value={settingsBankAccountName}
                      onChange={(e) => setSettingsBankAccountName(e.target.value)}
                      placeholder={party.partyName}
                      className="text-xs h-9"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-foreground">
                      Aanbevolen Overboekingsbedrag (€)
                    </label>
                    <div className="relative">
                      <span className="absolute left-3 top-2.5 text-xs text-muted-foreground font-mono">€</span>
                      <Input
                        type="number"
                        step="0.50"
                        min="1"
                        value={settingsManualPaymentAmount}
                        onChange={(e) => setSettingsManualPaymentAmount(e.target.value)}
                        placeholder="25.00"
                        className="text-xs h-9 pl-7 font-mono"
                      />
                    </div>
                    <span className="text-[11px] text-muted-foreground block">
                      Het bedrag dat in de pop-up wordt gesuggereerd (bijv. €25,00 voor handmatige overboeking).
                    </span>
                  </div>
                </div>

                {/* Kolom 2: Pop-up Gedrag & Vertraging */}
                <div className="space-y-4 p-5 rounded-xl bg-muted/30 border border-border">
                  <h4 className="text-sm font-bold text-foreground flex items-center gap-2">
                    <Clock className="w-4 h-4 text-primary" />
                    2. 'Word Lid' Hulp Pop-up Configuratie
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    Verschijnt automatisch voor bezoekers die het registratieformulier bekijken.
                  </p>

                  <div className="flex items-center justify-between p-3 rounded-lg bg-background border border-border">
                    <div>
                      <span className="text-xs font-semibold text-foreground block">
                        Automatische Pop-up Inschakelen
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        Toon het hulpvenster automatisch na de ingestelde tijd
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={settingsPopupEnabled}
                      onChange={(e) => setSettingsPopupEnabled(e.target.checked)}
                      className="h-4 w-4 rounded border-border text-primary cursor-pointer"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-foreground">
                      Vertraging voor weergave (seconden)
                    </label>
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        min="5"
                        max="600"
                        value={settingsPopupDelaySeconds}
                        onChange={(e) => setSettingsPopupDelaySeconds(e.target.value)}
                        placeholder="90"
                        className="text-xs h-9 w-32 font-mono"
                      />
                      <span className="text-xs text-muted-foreground font-medium">
                        seconden ({((parseInt(settingsPopupDelaySeconds, 10) || 90) / 60).toFixed(1)} minuten)
                      </span>
                    </div>
                    <span className="text-[11px] text-muted-foreground block">
                      Standaard ingesteld op 90 seconden (1,5 minuut).
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-foreground">
                      Titel van de Pop-up
                    </label>
                    <Input
                      value={settingsPopupTitle}
                      onChange={(e) => setSettingsPopupTitle(e.target.value)}
                      placeholder="Lukt het lid worden niet?"
                      className="text-xs h-9"
                    />
                  </div>
                </div>
              </div>

              {/* Tekst van de Pop-up */}
              <div className="space-y-1.5 p-5 rounded-xl bg-muted/30 border border-border">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-foreground">
                    Tekst van het Pop-up Bericht
                  </label>
                  <span className="text-[11px] text-muted-foreground">
                    Beschikbare tags: <code className="bg-muted px-1 rounded font-mono">{"{iban}"}</code>, <code className="bg-muted px-1 rounded font-mono">{"{accountName}"}</code>, <code className="bg-muted px-1 rounded font-mono">{"{amount}"}</code>
                  </span>
                </div>
                <Textarea
                  rows={3}
                  value={settingsPopupText}
                  onChange={(e) => setSettingsPopupText(e.target.value)}
                  placeholder="U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."
                  className="text-xs font-sans leading-relaxed"
                />
              </div>

              {/* Live Voorbeeld / Preview van de Pop-up */}
              <div className="p-5 rounded-xl bg-gradient-to-br from-primary/5 via-card to-muted/30 border border-primary/20 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    Live Voorbeeld van de Pop-up voor de Bezoeker:
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    Verschijnt op /word-lid na {settingsPopupDelaySeconds} sec
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-card border border-border shadow-md max-w-lg mx-auto space-y-3">
                  <div className="flex items-center gap-2 text-foreground font-bold text-sm">
                    <Banknote className="w-4 h-4 text-primary" />
                    {settingsPopupTitle || "Lukt het lid worden niet?"}
                  </div>
                  <p className="text-xs text-foreground/90 leading-relaxed bg-muted/40 p-3 rounded-lg border border-border/60">
                    {(settingsPopupText || "")
                      .replace(/{iban}/g, settingsBankIban)
                      .replace(/{accountName}/g, settingsBankAccountName)
                      .replace(/{amount}/g, `€${parseFloat(settingsManualPaymentAmount || "25").toFixed(2).replace(".", ",")}`)}
                  </p>
                  <div className="p-2.5 rounded-lg bg-background border border-border text-[11px] flex items-center justify-between">
                    <div>
                      <span className="text-muted-foreground block text-[10px]">IBAN:</span>
                      <span className="font-mono font-bold text-foreground">{settingsBankIban}</span>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-primary/10 text-primary font-semibold text-[10px]">
                      t.n.v. {settingsBankAccountName}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <Button
                  type="submit"
                  disabled={savingSettings}
                  className="bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold px-6 h-10 shadow-sm"
                >
                  {savingSettings ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <Save className="w-4 h-4 mr-1.5" />}
                  Instellingen Opslaan
                </Button>
              </div>
            </form>
          </div>
        </TabsContent>

        {/* VOORZITTERPANEEL */}
        <TabsContent value="voorzitter">
          <ChairmanManager token={token} currentUser={user} headers={headers} />
        </TabsContent>

        {/* SECRETARISPANEEL */}
        <TabsContent value="secretaris">
          <SecretaryManager token={token} currentUser={user} headers={headers} />
        </TabsContent>

        {/* PENNINGMEESTERPANEEL */}
        <TabsContent value="penningmeester">
          <TreasurerManager token={token} currentUser={user} headers={headers} />
        </TabsContent>

        {/* BESTUURSBEHEER & ORGANISATIE-DOCUMENTEN */}
        <TabsContent value="bestuur">
          <BestuurManager token={token} headers={headers} />
        </TabsContent>

        {/* FRACTIELEDEN */}
        <TabsContent value="fractie">
          <div className="grid md:grid-cols-2 gap-8">
            <div className="bg-card rounded-lg border border-border p-6">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-2xl font-display">
                    {editingFractielidId ? "Fractielid Bewerken" : "Nieuw Fractielid Toevoegen"}
                  </h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {editingFractielidId
                      ? "Pas de gegevens, profielfoto of vrijstaande foto aan."
                      : "Voeg een nieuw raadslid of burgerraadslid toe inclusief vrijstaande foto voor video-thumbnails."}
                  </p>
                </div>
                {editingFractielidId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={cancelEditFractielid}
                    className="text-xs"
                  >
                    Annuleren
                  </Button>
                )}
              </div>
              <form onSubmit={submitFractielid} className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium mb-1 block">Volledige Naam</label>
                    <Input
                      required
                      value={newFNaam}
                      onChange={(e) => setNewFNaam(e.target.value)}
                      placeholder="Sammy van Andel"
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">Voornaam (kort)</label>
                    <Input
                      required
                      value={newFVoornaam}
                      onChange={(e) => setNewFVoornaam(e.target.value)}
                      placeholder="sammy"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium mb-1 block">Type</label>
                    <select
                      className="w-full h-10 px-3 py-2 rounded-md border border-input bg-background text-sm"
                      value={newFType}
                      onChange={(e) => setNewFType(e.target.value)}
                    >
                      <option>Raadslid</option>
                      <option>Burgerraadslid</option>
                      <option>Ondersteuner</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">Rol / Functie</label>
                    <Input
                      required
                      value={newFRol}
                      onChange={(e) => setNewFRol(e.target.value)}
                      placeholder="Fractievoorzitter"
                    />
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">Biografie</label>
                  <Textarea
                    required
                    value={newFBio}
                    onChange={(e) => setNewFBio(e.target.value)}
                    className="h-20"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">
                    Speerpunten (1 per regel)
                  </label>
                  <Textarea
                    value={newFSpeerpunten}
                    onChange={(e) => setNewFSpeerpunten(e.target.value)}
                    className="h-20"
                  />
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">E-mailadres</label>
                  <Input
                    type="email"
                    required
                    value={newFEmail}
                    onChange={(e) => setNewFEmail(e.target.value)}
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="text-xs font-medium mb-1 block">Facebook URL</label>
                    <Input
                      value={newFFacebook}
                      onChange={(e) => setNewFFacebook(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium mb-1 block">Instagram URL</label>
                    <Input
                      value={newFInstagram}
                      onChange={(e) => setNewFInstagram(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium mb-1 block">LinkedIn URL</label>
                    <Input
                      value={newFLinkedin}
                      onChange={(e) => setNewFLinkedin(e.target.value)}
                    />
                  </div>
                </div>

                {/* Scanbaar Blok 1: Mijn 3 beloftes voor jou */}
                <div className="space-y-3 pt-3 border-t border-border/60">
                  <div>
                    <div className="text-sm font-semibold">1. Mijn 3 beloftes voor jou</div>
                    <p className="text-xs text-muted-foreground">
                      Zichtbaar naast Profiel &amp; Gegevens op de video-/profielpagina van dit fractielid.
                    </p>
                  </div>
                  <div className="space-y-2.5">
                    {newFBeloftes.map((b, idx) => (
                      <div key={idx} className="p-2.5 rounded-md border border-border/60 bg-background/40 space-y-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-accent tabular-nums">
                            0{idx + 1}
                          </span>
                          <Input
                            value={b.title}
                            onChange={(e) =>
                              setNewFBeloftes((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row))
                              )
                            }
                            placeholder={`Belofte ${idx + 1} (kort & krachtig)`}
                            className="h-8 text-xs"
                          />
                        </div>
                        <Input
                          value={b.detail}
                          onChange={(e) =>
                            setNewFBeloftes((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, detail: e.target.value } : row))
                            )
                          }
                          placeholder="Optionele korte toelichting (1 zin)"
                          className="h-8 text-xs"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {/* Scanbaar Blok 2: Wat ik deze maand concreet heb afgedwongen */}
                <div className="space-y-3 pt-3 border-t border-border/60">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold flex items-center gap-1.5">
                        <Film className="w-4 h-4 text-accent" />
                        <span>2. Wat ik deze maand concreet heb afgedwongen</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Concrete maandresultaten met optioneel een 45-seconden video.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setNewFMonthlyResults((prev) => [
                          ...prev,
                          {
                            id: `mr-${Date.now()}-${prev.length}`,
                            title: "",
                            result: "",
                            videoId: "",
                            videoUrl: "",
                            durationLabel: "0:45",
                          },
                        ])
                      }
                      className="h-8 text-xs shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5 mr-1" /> Resultaat toevoegen
                    </Button>
                  </div>

                  <div>
                    <label className="text-xs font-medium mb-1 block">Maandlabel (bijv. November 2026)</label>
                    <Input
                      value={newFMonthlyMonth}
                      onChange={(e) => setNewFMonthlyMonth(e.target.value)}
                      placeholder="November 2026"
                      className="h-8 text-xs"
                    />
                  </div>

                  {newFMonthlyResults.length === 0 ? (
                    <p className="text-xs text-muted-foreground italic py-1">
                      Nog geen maandresultaten toegevoegd. Klik op &quot;Resultaat toevoegen&quot; om een resultaat + 45s video toe te voegen.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {newFMonthlyResults.map((mr, idx) => (
                        <div key={mr.id || idx} className="p-3 rounded-md border border-border/70 bg-background/50 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-accent tabular-nums">
                              Resultaat #{idx + 1}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setNewFMonthlyResults((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                              title="Verwijder resultaat"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                          <Input
                            value={mr.title}
                            onChange={(e) =>
                              setNewFMonthlyResults((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row))
                              )
                            }
                            placeholder="Wat is er concreet afgedwongen?"
                            className="h-8 text-xs"
                          />
                          <Input
                            value={mr.result}
                            onChange={(e) =>
                              setNewFMonthlyResults((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, result: e.target.value } : row))
                              )
                            }
                            placeholder="Korte toelichting / impact (optioneel)"
                            className="h-8 text-xs"
                          />

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <div>
                              <label className="text-[11px] font-medium mb-1 block text-muted-foreground">
                                Bestaande video koppelen (optioneel)
                              </label>
                              <select
                                value={mr.videoId}
                                onChange={(e) =>
                                  setNewFMonthlyResults((prev) =>
                                    prev.map((row, i) =>
                                      i === idx ? { ...row, videoId: e.target.value } : row
                                    )
                                  )
                                }
                                className="w-full h-8 px-2 rounded-md border border-input bg-background text-xs"
                              >
                                <option value="">-- Geen bestaande video --</option>
                                {videos.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.burgerraadslidTitle || v.title}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="text-[11px] font-medium mb-1 block text-muted-foreground">
                                Duur label (bijv. 0:45)
                              </label>
                              <Input
                                value={mr.durationLabel}
                                onChange={(e) =>
                                  setNewFMonthlyResults((prev) =>
                                    prev.map((row, i) =>
                                      i === idx ? { ...row, durationLabel: e.target.value } : row
                                    )
                                  )
                                }
                                placeholder="0:45"
                                className="h-8 text-xs"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <div>
                              <label className="text-[11px] font-medium mb-1 block text-muted-foreground">
                                45s video-URL (YouTube/Vimeo/MP4)
                              </label>
                              <Input
                                value={mr.videoUrl}
                                onChange={(e) =>
                                  setNewFMonthlyResults((prev) =>
                                    prev.map((row, i) =>
                                      i === idx ? { ...row, videoUrl: e.target.value } : row
                                    )
                                  )
                                }
                                placeholder="https://... of /uploads/videos/..."
                                className="h-8 text-xs"
                              />
                            </div>
                            <div>
                              <label className="text-[11px] font-medium mb-1 block text-muted-foreground">
                                Of upload directe 45s video (.mp4/.mov)
                              </label>
                              <div className="flex items-center gap-2">
                                <Input
                                  type="file"
                                  accept="video/mp4,video/webm,video/quicktime,video/x-m4v,.mp4,.webm,.mov,.m4v"
                                  disabled={uploadingShortVideoIdx === idx}
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) handleUploadMonthlyResultVideo(idx, f);
                                  }}
                                  className="h-8 text-[11px]"
                                />
                                {uploadingShortVideoIdx === idx && (
                                  <Loader2 className="w-4 h-4 animate-spin text-accent shrink-0" />
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-4 pt-2 border-t border-border/50">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="text-xs font-semibold mb-1 block">Profielfoto (standaard)</label>
                      <Input
                        type="file"
                        accept="image/*"
                        onChange={(e) => setNewFFile(e.target.files?.[0] || null)}
                      />
                      <p className="text-[11px] text-muted-foreground mt-1">
                        Getoond op de website, fractiepagina en bij artikelen.
                      </p>
                      {(newFFile || editingFImgUrl) && (
                        <div className="mt-2 flex items-center gap-2.5 p-2 rounded border border-border bg-muted/40">
                          <div className="w-9 h-9 rounded-full overflow-hidden border border-border bg-muted shrink-0">
                            <img
                              src={newFFile ? URL.createObjectURL(newFFile) : editingFImgUrl}
                              alt="Profielfoto"
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <span className="text-xs truncate font-medium text-foreground">
                            {newFFile ? newFFile.name : "Huidige profielfoto"}
                          </span>
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="text-xs font-semibold mb-1 block flex items-center gap-1.5">
                        <span>Foto zonder achtergrond (cutout / vrijstaand)</span>
                        <span className="px-1.5 py-0.2 rounded text-[10px] bg-accent/15 text-accent font-bold">
                          Voor video-thumbnails
                        </span>
                      </label>
                      <Input
                        type="file"
                        accept="image/png,image/webp,image/*"
                        onChange={(e) => setNewFCutoutFile(e.target.files?.[0] || null)}
                      />
                      <p className="text-[11px] text-muted-foreground mt-1">
                        Transparante PNG/WEBP. Wordt over de video-thumbnail en OpenGraph geplaatst.
                      </p>
                      {(newFCutoutFile || editingFCutoutUrl) && (
                        <div className="mt-2 flex items-center gap-2.5 p-2 rounded border border-accent/30 bg-accent/5">
                          <div className="w-9 h-9 rounded-md overflow-hidden border border-dashed border-accent/50 bg-background/80 shrink-0 flex items-center justify-center p-0.5">
                            <img
                              src={newFCutoutFile ? URL.createObjectURL(newFCutoutFile) : editingFCutoutUrl}
                              alt="Cutout Preview"
                              className="w-full h-full object-contain"
                            />
                          </div>
                          <span className="text-xs truncate font-medium text-accent">
                            {newFCutoutFile ? newFCutoutFile.name : "Huidige vrijstaande foto"}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <Button type="submit" className="w-full mt-4">
                  <Upload className="w-4 h-4 mr-2" /> {editingFractielidId ? "Wijzigingen Opslaan" : "Fractielid Opslaan"}
                </Button>
              </form>
            </div>
            <div className="bg-card rounded-lg border border-border p-6 flex flex-col">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-2xl font-display">Bestaande Fractieleden ({fractieleden.length})</h2>
              </div>
              <p className="text-xs text-muted-foreground mb-4">
                Klik op &quot;Bewerken&quot; om een fractielid aan te passen of een foto zonder achtergrond te uploaden voor automatische video-thumbnails.
              </p>
              <div className="space-y-3 overflow-y-auto max-h-[700px] pr-1">
                {fractieleden.map((f) => (
                  <div
                    key={f.id}
                    className={`flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 p-3.5 border rounded-lg transition-colors ${
                      editingFractielidId === f.id
                        ? "border-accent bg-accent/5"
                        : "border-border/60 bg-background/50 hover:bg-background/80"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-full overflow-hidden border border-border bg-muted shrink-0 relative flex items-center justify-center">
                        {f.imageUrl || f.imgUrl || party.logoUrl || isDefaultOsl ? (
                          <img
                            src={f.imageUrl || f.imgUrl || party.logoUrl || "/assets/osl-logo.png?v=osl2"}
                            alt={f.name}
                            className="w-full h-full object-cover"
                            onError={(e) => {
                              const img = e.target as HTMLImageElement;
                              if (party.logoUrl && img.src !== party.logoUrl) {
                                img.src = party.logoUrl;
                              } else if (isDefaultOsl && !img.src.includes("osl-logo")) {
                                img.src = "/assets/osl-logo.png?v=osl2";
                              } else {
                                img.style.display = "none";
                              }
                            }}
                          />
                        ) : (
                          <span className="text-xs font-bold text-muted-foreground uppercase">
                            {(f.name || "RL").slice(0, 2)}
                          </span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-sm leading-tight flex items-center gap-1.5 truncate">
                          <span>{f.name}</span>
                          {editingFractielidId === f.id && (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-accent text-accent-foreground font-bold">
                              Actief
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {f.role} ({f.type})
                        </div>
                        <div className="mt-1 flex items-center gap-2 flex-wrap text-[11px] text-muted-foreground">
                          {f.cutoutImageUrl ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25 font-semibold">
                              <span>✂️</span> Vrijstaande foto aanwezig
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-muted text-muted-foreground border border-border">
                              Geen vrijstaande foto
                            </span>
                          )}
                          <span className="tabular-nums">
                            {Array.isArray(f.beloftes) ? f.beloftes.length : Math.min(3, f.speerpunten?.length || 0)}/3 beloftes · {Array.isArray(f.monthlyResults) ? f.monthlyResults.length : 0} maandresultaten
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                      <Button
                        type="button"
                        variant={editingFractielidId === f.id ? "default" : "outline"}
                        size="sm"
                        onClick={() => startEditFractielid(f)}
                        className="text-xs h-8 px-2.5"
                      >
                        <Pencil className="w-3.5 h-3.5 mr-1" />
                        {editingFractielidId === f.id ? "Aan het bewerken" : "Bewerken"}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => deleteFractielid(f.id)}
                        className="h-8 w-8 p-0"
                        title="Verwijderen"
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </TabsContent>

        {/* VIDEOS */}
        <TabsContent value="videos">
          <NotubizPendingClipsPanel
            token={token || ""}
            fractieleden={availableFractieleden}
            stadswijken={stadswijken}
            dorpenEnKernen={dorpenEnKernen}
            overigeWijken={overigeWijken}
            onVideoPublished={fetchVideos}
            onPendingCountChange={setPendingNotubizClipsCount}
          />
          <div className="grid md:grid-cols-2 gap-8">
            <div className="bg-card rounded-lg border border-border p-6">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-2xl font-display">
                    {editingVideoId ? "Video Bewerken" : "Nieuwe Video Toevoegen"}
                  </h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {editingVideoId
                      ? "Pas de instellingen, koppelingen of bron van deze video aan."
                      : "Upload een videobestand (tot 600 MB) of vul een YouTube / Vimeo link in."}
                  </p>
                </div>
                {editingVideoId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={cancelEditVideo}
                    className="text-xs"
                  >
                    Annuleren
                  </Button>
                )}
              </div>
              <form onSubmit={submitVideo} className="space-y-4">
                {/* Type Video selector: Raadsbijdrage vs Explainer */}
                <div>
                  <label className="text-sm font-medium mb-1.5 block">Type video</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setNewVIsExplainer(false);
                        if (newVCategory === "Explainer") {
                          setNewVCategory("");
                        }
                      }}
                      className={`px-3 py-2.5 rounded-lg border text-left transition-all cursor-pointer ${
                        !newVIsExplainer
                          ? "border-accent bg-accent/10 text-foreground ring-1 ring-accent/40"
                          : "border-border bg-background hover:bg-muted/50 text-muted-foreground"
                      }`}
                    >
                      <div className="text-xs font-semibold flex items-center gap-1.5">
                        <User className="w-3.5 h-3.5 text-accent shrink-0" />
                        <span>Raadsbijdrage</span>
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-0.5 leading-snug">
                        Gekoppeld aan raadslid of burgerraadslid
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setNewVIsExplainer(true);
                        setSelectedFleden([]);
                        setNewVBurgerTitle("");
                        if (!newVCategory || newVCategory === "Raadsdebat" || newVCategory === "Algemeen") {
                          setNewVCategory("Explainer");
                        }
                      }}
                      className={`px-3 py-2.5 rounded-lg border text-left transition-all cursor-pointer ${
                        newVIsExplainer
                          ? "border-accent bg-accent/10 text-foreground ring-1 ring-accent/40"
                          : "border-border bg-background hover:bg-muted/50 text-muted-foreground"
                      }`}
                    >
                      <div className="text-xs font-semibold flex items-center gap-1.5">
                        <Film className="w-3.5 h-3.5 text-accent shrink-0" />
                        <span>Explainer</span>
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-0.5 leading-snug">
                        Casus breder uitgelegd, zonder raadslid
                      </p>
                    </button>
                  </div>
                </div>

                <div>
                  <label className="text-sm font-medium mb-1 block">Titel</label>
                  <Input
                    required
                    value={newVTitle}
                    onChange={(e) => setNewVTitle(e.target.value)}
                    placeholder={
                      newVIsExplainer
                        ? "Bijv. Hoe werkt de verdeling van sociale huurwoningen?"
                        : ""
                    }
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium mb-1 block">Categorie</label>
                    <Input
                      required
                      value={newVCategory}
                      onChange={(e) => setNewVCategory(e.target.value)}
                      placeholder={newVIsExplainer ? "Explainer, Dossier uitleg..." : "Raadsdebat, Interview..."}
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">Datum</label>
                    <Input
                      type="date"
                      required
                      value={newVDate}
                      onChange={(e) => setNewVDate(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">
                    Gekoppelde Wijk / Kern (optioneel)
                  </label>
                  <select
                    className="w-full h-10 px-3 py-2 rounded-md border border-input bg-background text-sm"
                    value={newVWijk}
                    onChange={(e) => setNewVWijk(e.target.value)}
                  >
                    <option value="">Geen wijk / kern koppeling</option>
                    {stadswijken.length > 0 && (
                      <optgroup label={`Wijken in ${party.mapCenterName || party.municipalityName}`}>
                        {stadswijken.map((w) => (
                          <option key={w.slug} value={w.slug}>
                            {w.naam} ({w.type || "Wijk"})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {dorpenEnKernen.length > 0 && (
                      <optgroup label={`Dorpen & Kernen in ${party.municipalityName}`}>
                        {dorpenEnKernen.map((w) => (
                          <option key={w.slug} value={w.slug}>
                            {w.naam} ({w.type || "Dorp"})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {overigeWijken.length > 0 && (
                      <optgroup label="Overige gebieden">
                        {overigeWijken.map((w) => (
                          <option key={w.slug} value={w.slug}>
                            {w.naam}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">
                    Externe Video URL (YouTube, Vimeo, directe MP4...)
                  </label>
                  <Input
                    type="url"
                    placeholder="https://www.youtube.com/watch?v=... of https://vimeo.com/..."
                    value={newVUrl}
                    onChange={(e) => setNewVUrl(e.target.value)}
                  />
                  <p className="text-[11px] text-muted-foreground mt-1">
                    YouTube links en Vimeo video's worden automatisch als werkende speler getoond.
                  </p>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">
                    Of lokaal videobestand uploaden
                  </label>
                  <Input
                    type="file"
                    accept="video/*"
                    disabled={isSubmittingVideo}
                    onChange={(e) => setNewVFile(e.target.files?.[0] || null)}
                  />
                  {newVFile && (
                    <div className="mt-2 text-xs space-y-1">
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span className="truncate max-w-[260px] font-medium text-foreground">{newVFile.name}</span>
                        <span>{(newVFile.size / (1024 * 1024)).toFixed(1)} MB (tot 600 MB)</span>
                      </div>
                      {videoUploadProgress && (
                        <div className="p-2.5 rounded-lg border border-accent/30 bg-accent/5 space-y-1.5 animate-in fade-in-50">
                          <div className="flex items-center justify-between font-semibold text-[11px] text-accent">
                            <span>Uploaden in veilige delen ({videoUploadProgress.percent}%)</span>
                            <span>
                              {videoUploadProgress.loadedMb} / {videoUploadProgress.totalMb} MB
                              {Number(videoUploadProgress.speedMb) > 0 ? ` • ${videoUploadProgress.speedMb} MB/s` : ""}
                            </span>
                          </div>
                          <div className="w-full h-2 bg-accent/20 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-accent rounded-full transition-all duration-200 ease-out"
                              style={{ width: `${Math.max(2, videoUploadProgress.percent)}%` }}
                            />
                          </div>
                          <p className="text-[10px] text-muted-foreground">
                            Upload wordt automatisch in 8 MB chunks verzonden om proxy-limieten te omzeilen.
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {/* Dynamische Thumbnail Live Preview (standaard opgebouwd met lid + wijk/hero + titel, of zonder lid voor Explainers) */}
                <div className="p-4 rounded-xl border border-accent/40 bg-accent/5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-bold text-accent">
                      <Sparkles className="w-4 h-4" />
                      <span>
                        {newVIsExplainer
                          ? "Explainer thumbnail (automatisch opgebouwd, zonder raadslid)"
                          : "Standaard thumbnail (automatisch opgebouwd)"}
                      </span>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-accent/20 text-accent font-semibold">
                      OpenGraph &amp; Website
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {newVIsExplainer ? (
                      <>
                        De thumbnail van deze explainer gebruikt exact dezelfde vormgeving met de foto van de gekoppelde wijk of kern op de achtergrond (of de algemene achtergrond van {party.municipalityName}), maar <strong className="text-foreground">zonder raadslid</strong> en direct met de titel van de casus.
                      </>
                    ) : (
                      <>
                        De thumbnail van elke video wordt standaard automatisch opgebouwd als <strong className="text-foreground">&apos;%naam%&apos; over &apos;%titel van de video%&apos;</strong> met daarnaast de foto zonder achtergrond, en op de achtergrond de foto van de betreffende wijk- of kernpagina (of de algemene achtergrond van {party.municipalityName} indien niet gekoppeld). Dit werkt direct met terugwerkende kracht zodra er een nieuwe vrijstaande foto wordt geüpload.
                      </>
                    )}
                  </p>
                  
                  {/* Live preview canvas image */}
                  <div className="space-y-1.5">
                    <div className="aspect-[1200/630] w-full max-w-[440px] rounded-lg overflow-hidden border border-border bg-black/50 shadow-md relative group">
                      <img
                        key={`${newVIsExplainer ? "exp" : "mem"}_${newVIsExplainer ? newVTitle : (newVBurgerTitle || newVTitle)}_${newVWijk}_${newVIsExplainer ? "" : (selectedFleden[0] || "")}_${newVCategory}`}
                        src={`/api/thumbnail/video/compose?title=${encodeURIComponent(
                          newVIsExplainer
                            ? newVTitle || "Explainer"
                            : newVBurgerTitle || newVTitle || "het raadsvoorstel"
                        )}&wijk=${encodeURIComponent(newVWijk)}&personId=${encodeURIComponent(
                          newVIsExplainer ? "" : selectedFleden[0] || ""
                        )}&category=${encodeURIComponent(
                          newVCategory || (newVIsExplainer ? "Explainer" : "Raadsdebat")
                        )}&isExplainer=${newVIsExplainer ? "1" : "0"}`}
                        alt="Automatisch gegenereerde thumbnail preview"
                        className="w-full h-full object-cover transition-opacity duration-300"
                      />
                      <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-black/75 backdrop-blur-sm text-[10px] text-white font-mono">
                        1200 × 630 HD
                      </div>
                    </div>
                  </div>

                  <div className="text-[11px] text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 pt-1 border-t border-border/40">
                    {newVIsExplainer ? (
                      <span>
                        🎬 Type:{" "}
                        <strong className="text-foreground">Explainer (geen raadslid op thumbnail)</strong>
                      </span>
                    ) : (
                      <span>
                        👤 Spreker:{" "}
                        <strong className="text-foreground">
                          {(() => {
                            const m = fractieleden.find((fl) => String(fl.id) === String(selectedFleden[0]));
                            return m ? `${m.name} (${m.role})` : "Standaard fractielid";
                          })()}
                        </strong>
                      </span>
                    )}
                    <span>
                      📍 Achtergrond:{" "}
                      <strong className="text-foreground">
                        {(() => {
                          const w = dynamicWijken.find((wk) => wk.slug === newVWijk);
                          return w ? `${w.naam} (${w.type || "Gebied"})` : `Algemeen ${party.municipalityName} (standaard)`;
                        })()}
                      </strong>
                    </span>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold mb-1 block">
                    Eigen omslagafbeelding uploaden (optioneel)
                  </label>
                  <Input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setNewVThumbnail(e.target.files?.[0] || null)}
                  />
                  <p className="text-[11px] text-muted-foreground mt-1">
                    {newVIsExplainer
                      ? "Laat leeg om standaard de automatisch samengestelde explainer-thumbnail met wijk/kern-achtergrond te behouden."
                      : "Laat leeg om standaard de automatisch samengestelde thumbnail met raadslid en wijk te behouden."}
                  </p>
                </div>
                <div>
                  <label className="text-sm font-medium mb-1 block">
                    Beschrijving van de video (optioneel)
                  </label>
                  <textarea
                    className="w-full min-h-[80px] p-2.5 rounded-md border border-input bg-background text-sm leading-relaxed focus:outline-none focus:ring-1 focus:ring-accent"
                    placeholder={
                      newVIsExplainer
                        ? "Korte uitleg over de casus, achtergrond en wat inwoners hieraan hebben. Wordt getoond bij de explainer en bij het delen."
                        : "Korte toelichting over de tussenkomst, het agendapunt of raadsdebat. Wordt meegenomen bij het delen op social media en getoond bij de video."
                    }
                    value={newVDescription}
                    onChange={(e) => setNewVDescription(e.target.value)}
                    rows={3}
                  />
                </div>
                {newVIsExplainer ? (
                  <div className="p-3 rounded-lg border border-border/80 bg-muted/20 text-xs text-muted-foreground flex items-start gap-2.5">
                    <Film className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                    <div>
                      <span className="font-semibold text-foreground block">
                        Explainer zonder gekoppeld raadslid
                      </span>
                      Deze video wordt niet gekoppeld aan een fractielid, maar kan wel worden gekoppeld aan een wijk of kern (verschijnt daar onder <em>Nieuws &amp; video&apos;s</em>), een standpunt en eindscherm-vervolgvideo&apos;s.
                    </div>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="text-sm font-medium mb-2 block">
                        Gekoppelde Fractieleden
                      </label>
                      <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto border border-border p-2 rounded">
                        {fractieleden.map((f) => {
                          const isBurger =
                            f.type?.toLowerCase() === "burgerraadslid" ||
                            f.role?.toLowerCase().includes("burgerraadslid");
                          return (
                            <label
                              key={f.id}
                              className="flex items-center gap-2 text-xs cursor-pointer hover:bg-muted/50 p-1 rounded"
                            >
                              <input
                                type="checkbox"
                                checked={selectedFleden.includes(f.id)}
                                onChange={() => handleFledSelect(f.id)}
                              />
                              <span className="font-medium">{f.name}</span>
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded ${
                                  isBurger
                                    ? "bg-accent/20 text-accent font-semibold"
                                    : "text-muted-foreground bg-muted"
                                }`}
                              >
                                {f.role || f.type}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    {/* Banner & titel veld als Burgerraadslid is geselecteerd */}
                    {(() => {
                      const selectedBurgerraadsleden = fractieleden.filter(
                        (f) =>
                          selectedFleden.includes(f.id) &&
                          (f.type?.toLowerCase() === "burgerraadslid" ||
                            f.role?.toLowerCase().includes("burgerraadslid"))
                      );
                      if (selectedBurgerraadsleden.length === 0) return null;
                      return (
                        <div className="p-3 bg-accent/10 border border-accent/40 rounded text-xs space-y-2">
                          <div className="font-semibold text-accent flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-accent" />
                            Gekoppeld aan burgerraadslid ({selectedBurgerraadsleden.map((b) => b.name).join(", ")})
                          </div>
                          <p className="text-muted-foreground">
                            Als de video aan een burgerraadslid is gekoppeld, moet er ook een titel worden meegegeven.
                          </p>
                          <div>
                            <label className="text-[11px] font-semibold block mb-1 text-foreground">
                              Specifieke titel voor Burgerraadslid (optioneel, overschrijft algemene titel):
                            </label>
                            <Input
                              placeholder="Bijv. Tussenkomst Nathan ten Wolde over bereikbaarheid"
                              value={newVBurgerTitle}
                              onChange={(e) => setNewVBurgerTitle(e.target.value)}
                              className="text-xs h-8 bg-background"
                            />
                          </div>
                        </div>
                      );
                    })()}
                  </>
                )}

                {/* Standpunt & Hoofdstuk Koppeling (Optioneel) */}
                {(() => {
                  const selHoofdstuk = hoofdstukken.find((h) => h.nr === Number(newVHoofdstuk));
                  const selStandpunt = selHoofdstuk?.standpunten.find((s) => s.nr === Number(newVStandpunt));

                  return (
                    <div className="p-3.5 bg-muted/20 border border-border/80 rounded space-y-3">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                          <BookOpen className="w-3.5 h-3.5 text-accent" />
                          Koppelen aan Partijprogramma / Standpunt (optioneel)
                        </label>
                        {(newVHoofdstuk !== "" || newVStandpunt !== "") && (
                          <button
                            type="button"
                            onClick={() => {
                              setNewVHoofdstuk("");
                              setNewVStandpunt("");
                            }}
                            className="text-[10px] text-muted-foreground hover:text-destructive underline"
                          >
                            Koppeling wissen
                          </button>
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        Koppel deze video optioneel aan een hoofdstuk en standpunt. De video wordt dan automatisch getoond onder het tabblad <em>'Bijdragen'</em> op de pagina Onze Standpunten.
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="text-[11px] font-medium block mb-1 text-muted-foreground">
                            1. Hoofdstuk
                          </label>
                          <select
                            value={newVHoofdstuk}
                            onChange={(e) => {
                              const val = e.target.value ? Number(e.target.value) : "";
                              setNewVHoofdstuk(val);
                              setNewVStandpunt("");
                            }}
                            className="w-full text-xs h-9 bg-background border border-border rounded px-2 text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                          >
                            <option value="">-- Geen hoofdstuk (optioneel) --</option>
                            {hoofdstukken.map((h) => (
                              <option key={h.nr} value={h.nr}>
                                Hoofdstuk {h.nr}: {h.titel}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-[11px] font-medium block mb-1 text-muted-foreground">
                            2. Standpunt
                          </label>
                          <select
                            value={newVStandpunt}
                            disabled={newVHoofdstuk === ""}
                            onChange={(e) => {
                              const val = e.target.value ? Number(e.target.value) : "";
                              setNewVStandpunt(val);
                            }}
                            className="w-full text-xs h-9 bg-background border border-border rounded px-2 text-foreground focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50"
                          >
                            <option value="">-- Kies een standpunt --</option>
                            {selHoofdstuk?.standpunten.map((s) => (
                              <option key={s.nr} value={s.nr}>
                                Standpunt {s.nr}: {s.titel}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Tekst van het standpunt tonen zodat de beheerder precies weet waaraan gekoppeld wordt */}
                      {selStandpunt && (
                        <div className="p-3 bg-card border border-accent/40 rounded space-y-1.5 animate-fade-in">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 rounded bg-accent/20 text-accent">
                              Hoofdstuk {selHoofdstuk?.nr} • Standpunt {selStandpunt.nr}
                            </span>
                            <span className="text-[10px] text-muted-foreground font-medium">Gekoppeld standpunt</span>
                          </div>
                          <div className="font-semibold text-xs text-foreground pt-0.5">
                            {selStandpunt.titel}
                          </div>
                          <div className="text-[11px] text-foreground/90 bg-muted/60 p-2.5 rounded border border-border/60 leading-relaxed">
                            <span className="font-semibold text-accent block text-[10px] uppercase tracking-wider mb-1">
                              Tekst van het standpunt:
                            </span>
                            "{selStandpunt.standpunt}"
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Eindscherm ('Bekijk ook') & Automatisch vervolg na 10 seconden (Optioneel) */}
                {(() => {
                  const candidateVideos = videos.filter(
                    (v) => String(v.id) !== String(editingVideoId || "")
                  );
                  const formatVideoOptionLabel = (v: VideoItem) => {
                    if (v.isExplainer) {
                      return `Explainer — ${(v.title || "Explainer").trim()}`;
                    }
                    const member =
                      v.fractieledenIds && v.fractieledenIds.length > 0
                        ? availableFractieleden.find(
                            (f) => String(f.id) === String(v.fractieledenIds![0])
                          )
                        : null;
                    const baseTitle = (v.burgerraadslidTitle || v.title || "Video").trim();
                    return member ? `${member.name} — ${baseTitle}` : baseTitle;
                  };

                  const searchLower = relatedVideoSearch.trim().toLowerCase();
                  const filteredCandidateVideos = candidateVideos.filter((v) => {
                    if (!searchLower) return true;
                    const label = formatVideoOptionLabel(v).toLowerCase();
                    return (
                      label.includes(searchLower) ||
                      (v.category || "").toLowerCase().includes(searchLower) ||
                      (v.date || "").toLowerCase().includes(searchLower)
                    );
                  });

                  const selectedRelatedItems = newVRelatedVideoIds
                    .map((rid) => candidateVideos.find((v) => String(v.id) === String(rid)))
                    .filter((v): v is VideoItem => Boolean(v));

                  const toggleRelatedVideo = (vidId: string) => {
                    setNewVRelatedVideoIds((prev) => {
                      if (prev.includes(vidId)) {
                        return prev.filter((id) => id !== vidId);
                      }
                      if (prev.length >= 6) {
                        toast.info("Maximaal 6 video's kunnen worden geselecteerd voor het 'Bekijk ook'-eindscherm.");
                        return prev;
                      }
                      return [...prev, vidId];
                    });
                  };

                  return (
                    <div className="p-3.5 bg-muted/20 border border-border/80 rounded-lg space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                          <SkipForward className="w-3.5 h-3.5 text-accent" />
                          Eindscherm &amp; Automatisch Vervolg (optioneel)
                        </label>
                        {(newVAutoPlayNextId || newVRelatedVideoIds.length > 0) && (
                          <button
                            type="button"
                            onClick={() => {
                              setNewVAutoPlayNextId("");
                              setNewVRelatedVideoIds([]);
                            }}
                            className="text-[10px] text-muted-foreground hover:text-destructive underline cursor-pointer"
                          >
                            Alles wissen
                          </button>
                        )}
                      </div>

                      {candidateVideos.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground">
                          Voeg eerst nog een andere video toe om een vervolgvideo of &apos;Bekijk ook&apos;-tegels te kunnen kiezen.
                        </p>
                      ) : (
                        <>
                          {/* 1. Automatisch vervolg na 10 seconden */}
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-semibold block text-foreground">
                              Volgende video automatisch afspelen (na 10 seconden)
                            </label>
                            <select
                              value={newVAutoPlayNextId}
                              onChange={(e) => setNewVAutoPlayNextId(e.target.value)}
                              className="w-full text-xs h-9 bg-background border border-border rounded px-2.5 text-foreground focus:outline-none focus:ring-1 focus:ring-accent"
                            >
                              <option value="">
                                Geen — niet automatisch een andere video afspelen
                              </option>
                              {candidateVideos.map((v) => (
                                <option key={v.id} value={v.id}>
                                  {formatVideoOptionLabel(v)} ({v.date})
                                </option>
                              ))}
                            </select>
                            <p className="text-[11px] text-muted-foreground leading-relaxed">
                              Als u hier een video kiest, start deze 10 seconden na afloop automatisch met een soepele pagina-overgang. Laat leeg om na afloop te stoppen.
                            </p>
                          </div>

                          {/* 2. YouTube-stijl 'Bekijk ook' tegels op het eindscherm */}
                          <div className="space-y-2 pt-3 border-t border-border/60">
                            <div className="flex items-center justify-between gap-2">
                              <label className="text-[11px] font-semibold text-foreground flex items-center gap-1.5">
                                <LayoutGrid className="w-3.5 h-3.5 text-accent" />
                                &apos;Bekijk ook&apos;-tegels op het eindscherm ({newVRelatedVideoIds.length}/6)
                              </label>
                              {newVRelatedVideoIds.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setNewVRelatedVideoIds([])}
                                  className="text-[10px] text-muted-foreground hover:text-destructive underline cursor-pointer"
                                >
                                  Selectie wissen
                                </button>
                              )}
                            </div>
                            <p className="text-[11px] text-muted-foreground leading-relaxed">
                              Kies optioneel video&apos;s die aan het einde van de video in een tegeloverzicht in beeld verschijnen. Zonder selectie wordt geen &apos;Bekijk ook&apos;-scherm getoond.
                            </p>

                            {/* Geselecteerde tegels in volgorde */}
                            {selectedRelatedItems.length > 0 && (
                              <div className="space-y-1.5">
                                {selectedRelatedItems.map((selVid, idx) => (
                                  <div
                                    key={selVid.id}
                                    className="flex items-center gap-2 p-1.5 rounded-md bg-card border border-accent/35 text-xs"
                                  >
                                    <span className="text-[10px] font-mono text-accent font-bold w-4 text-center shrink-0">
                                      {idx + 1}.
                                    </span>
                                    <img
                                      src={
                                        getVideoThumbnail(
                                          selVid.videoUrl,
                                          selVid.thumbnailUrl,
                                          selVid.id,
                                          selVid.fractieledenIds?.[0]
                                        ) || `/api/videos/${selVid.id}/thumbnail.jpg`
                                      }
                                      alt={selVid.title}
                                      className="w-12 h-7 object-cover rounded shrink-0 bg-black"
                                    />
                                    <span className="flex-1 truncate font-medium text-foreground text-[11px]">
                                      {formatVideoOptionLabel(selVid)}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => toggleRelatedVideo(String(selVid.id))}
                                      className="p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive cursor-pointer"
                                      title="Verwijder uit 'Bekijk ook'"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Zoekfilter + selectielijst */}
                            <div className="relative">
                              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                              <Input
                                value={relatedVideoSearch}
                                onChange={(e) => setRelatedVideoSearch(e.target.value)}
                                placeholder="Filter beschikbare video's voor 'Bekijk ook'..."
                                className="pl-8 h-8 text-xs bg-background"
                              />
                            </div>
                            <div className="max-h-44 overflow-y-auto border border-border rounded-md bg-background divide-y divide-border/50">
                              {filteredCandidateVideos.length === 0 ? (
                                <div className="p-3 text-[11px] text-muted-foreground text-center">
                                  Geen andere video&apos;s gevonden.
                                </div>
                              ) : (
                                filteredCandidateVideos.map((v) => {
                                  const isChecked = newVRelatedVideoIds.includes(String(v.id));
                                  return (
                                    <label
                                      key={v.id}
                                      className={`flex items-center gap-2.5 p-2 text-xs cursor-pointer transition-colors ${
                                        isChecked
                                          ? "bg-accent/10"
                                          : "hover:bg-muted/50"
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={() => toggleRelatedVideo(String(v.id))}
                                        className="shrink-0"
                                      />
                                      <img
                                        src={
                                          getVideoThumbnail(
                                            v.videoUrl,
                                            v.thumbnailUrl,
                                            v.id,
                                            v.fractieledenIds?.[0]
                                          ) || `/api/videos/${v.id}/thumbnail.jpg`
                                        }
                                        alt={v.title}
                                        className="w-12 h-7 object-cover rounded shrink-0 bg-black"
                                      />
                                      <div className="min-w-0 flex-1">
                                        <div className="text-[11px] font-medium text-foreground truncate">
                                          {formatVideoOptionLabel(v)}
                                        </div>
                                        <div className="text-[10px] text-muted-foreground">
                                          {v.category} • {v.date}
                                        </div>
                                      </div>
                                    </label>
                                  );
                                })
                              )}
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}

                <div className="flex items-center gap-2 mt-4">
                  {editingVideoId && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={cancelEditVideo}
                      className="w-1/3"
                      disabled={isSubmittingVideo}
                    >
                      Annuleren
                    </Button>
                  )}
                  <Button
                    type="submit"
                    className={editingVideoId ? "w-2/3" : "w-full"}
                    disabled={isSubmittingVideo}
                  >
                    {isSubmittingVideo ? (
                      <span className="flex items-center gap-2">
                        <Clock className="w-4 h-4 animate-spin" />
                        {videoUploadProgress
                          ? `Uploaden... ${videoUploadProgress.percent}%`
                          : "Bezig met opslaan..."}
                      </span>
                    ) : (
                      <span className="flex items-center gap-2">
                        <Upload className="w-4 h-4" />
                        {editingVideoId ? "Wijzigingen Opslaan" : "Video Opslaan"}
                      </span>
                    )}
                  </Button>
                </div>
              </form>
            </div>

            <div className="bg-card rounded-lg border border-border p-6 flex flex-col">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                <div>
                  <h2 className="text-2xl font-display flex items-center gap-2">
                    Geüploade Video's
                    <span className="text-sm font-sans font-normal text-muted-foreground">
                      {filteredVideos.length === videos.length
                        ? `(${videos.length})`
                        : `(${filteredVideos.length} van ${videos.length})`}
                    </span>
                  </h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Zoek, filter op raadslid en beheer video's ({VIDEOS_PER_PAGE} per pagina).
                  </p>
                </div>
                {(videoSearch || videoRaadslidFilter !== "all") && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setVideoSearch("");
                      setVideoRaadslidFilter("all");
                      setVideoCurrentPage(1);
                    }}
                    className="text-xs h-8 text-muted-foreground hover:text-foreground self-start sm:self-auto cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3 mr-1" />
                    Filters wissen
                  </Button>
                )}
              </div>

              {/* Zoekbalk en Filter per raadslid */}
              <div className="space-y-2.5 mb-5 p-3 rounded-xl bg-muted/30 border border-border/60">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {/* Zoekbalk */}
                  <div className="relative">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                    <Input
                      value={videoSearch}
                      onChange={(e) => {
                        setVideoSearch(e.target.value);
                        setVideoCurrentPage(1);
                      }}
                      placeholder="Zoek op titel, beschrijving, wijk..."
                      className="pl-9 pr-8 text-xs h-9 rounded-lg bg-background"
                    />
                    {videoSearch && (
                      <button
                        type="button"
                        onClick={() => {
                          setVideoSearch("");
                          setVideoCurrentPage(1);
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5 rounded cursor-pointer"
                        title="Zoekopdracht wissen"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Filter per raadslid */}
                  <div className="relative">
                    <select
                      value={videoRaadslidFilter}
                      onChange={(e) => {
                        setVideoRaadslidFilter(e.target.value);
                        setVideoCurrentPage(1);
                      }}
                      className="w-full h-9 px-3 py-1.5 text-xs rounded-lg border border-input bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-ring cursor-pointer"
                    >
                      <option value="all">
                        Alle raadsleden & fractieleden ({videos.length})
                      </option>
                      <optgroup label="Raadsleden & Burgerraadsleden">
                        {availableFractieleden.map((fl) => {
                          const count = raadslidVideoCounts[String(fl.id)] || 0;
                          const isBurger =
                            fl.type?.toLowerCase() === "burgerraadslid" ||
                            fl.role?.toLowerCase().includes("burgerraadslid");
                          return (
                            <option key={fl.id} value={fl.id}>
                              {fl.name} ({isBurger ? "Burgerraadslid" : fl.role || fl.type}) • {count} {count === 1 ? "video" : "video's"}
                            </option>
                          );
                        })}
                      </optgroup>
                      <optgroup label="Overig">
                        <option value="explainer">
                          Explainers ({explainerVideosCount})
                        </option>
                        <option value="none">
                          Zonder gekoppeld raadslid ({videosWithoutRaadslidCount})
                        </option>
                      </optgroup>
                    </select>
                  </div>
                </div>

                {/* Actieve filters & badges */}
                {(videoSearch.trim() || videoRaadslidFilter !== "all") && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
                    <span className="text-muted-foreground font-medium">Actief:</span>
                    {videoSearch.trim() && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                        <Search className="w-3 h-3" />
                        "{videoSearch}"
                        <button
                          type="button"
                          onClick={() => {
                            setVideoSearch("");
                            setVideoCurrentPage(1);
                          }}
                          className="hover:text-destructive cursor-pointer ml-0.5"
                          title="Verwijder zoekterm"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    )}
                    {videoRaadslidFilter !== "all" && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-accent/15 text-accent border border-accent/30 font-medium">
                        {videoRaadslidFilter === "explainer" ? (
                          <Film className="w-3 h-3" />
                        ) : (
                          <User className="w-3 h-3" />
                        )}
                        {videoRaadslidFilter === "explainer"
                          ? "Explainers"
                          : videoRaadslidFilter === "none"
                            ? "Zonder raadslid koppeling"
                            : availableFractieleden.find((f) => String(f.id) === String(videoRaadslidFilter))?.name || "Geselecteerd raadslid"}
                        <button
                          type="button"
                          onClick={() => {
                            setVideoRaadslidFilter("all");
                            setVideoCurrentPage(1);
                          }}
                          className="hover:text-destructive cursor-pointer ml-0.5"
                          title="Verwijder raadslidfilter"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    )}
                    <span className="text-muted-foreground ml-auto">
                      {filteredVideos.length} {filteredVideos.length === 1 ? "video gevonden" : "video's gevonden"}
                    </span>
                  </div>
                )}
              </div>

              {/* Lijst met video's */}
              <div className="space-y-4 flex-1">
                {videos.length === 0 && (
                  <div className="text-sm text-muted-foreground italic py-8 text-center border border-dashed border-border/70 rounded-xl">
                    Nog geen video's geüpload.
                  </div>
                )}

                {videos.length > 0 && filteredVideos.length === 0 && (
                  <div className="text-center py-10 px-4 text-xs text-muted-foreground border border-dashed border-border/80 rounded-xl space-y-3">
                    <div className="flex justify-center">
                      <Search className="w-8 h-8 text-muted-foreground/40" />
                    </div>
                    <p className="font-medium text-foreground">
                      Geen video's gevonden voor de huidige zoekopdracht of filter.
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Probeer een andere zoekterm of hef het raadslidfilter op.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setVideoSearch("");
                        setVideoRaadslidFilter("all");
                        setVideoCurrentPage(1);
                      }}
                      className="text-xs h-8 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3 mr-1.5" />
                      Filters wissen
                    </Button>
                  </div>
                )}

                {paginatedVideos.map((v) => {
                  const isExplainer = Boolean(v.isExplainer);
                  const linkedMember = !isExplainer && v.fractieledenIds && v.fractieledenIds.length > 0
                    ? availableFractieleden.find((f) => String(f.id) === String(v.fractieledenIds[0]))
                    : null;
                  const speakerName = linkedMember ? linkedMember.name : party.partyName;
                  let cleanVTitle = (isExplainer ? v.title : (v.burgerraadslidTitle || v.title || "")).trim();
                  if (!isExplainer) {
                    const escapedSpeakerName = speakerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                    const nameOverRegex = new RegExp(`^${escapedSpeakerName}\\s+over\\s+`, "i");
                    cleanVTitle = cleanVTitle.replace(nameOverRegex, "");
                    cleanVTitle = cleanVTitle.replace(/^(?:videobijdrage|video bijdrage|videobijdragen|video-bijdrage|tussenkomst|bijdrage|inbreng|toelichting)\s*(?:over\s*)?/i, "");
                    cleanVTitle = cleanVTitle.replace(/^['"‘“](.*)['"’”]$/, "$1").trim() || "het raadsvoorstel";
                  }
                  const displayTitle = isExplainer
                    ? cleanVTitle || "Explainer"
                    : `${speakerName} over ‘${cleanVTitle}’`;
                  return (
                    <div
                      key={v.id}
                      className="p-4 border border-border/50 rounded-xl bg-background/50 hover:bg-background/80 transition-colors flex flex-col sm:flex-row gap-4 items-start"
                    >
                      <div className="w-full sm:w-44 aspect-video bg-black rounded-lg overflow-hidden shrink-0 border border-border">
                        <VideoPlayer
                          url={v.videoUrl}
                          poster={
                            getVideoThumbnail(
                              v.videoUrl,
                              v.thumbnailUrl,
                              v.id,
                              isExplainer ? undefined : v.fractieledenIds?.[0]
                            ) ||
                            (isExplainer
                              ? `/api/videos/${v.id}/thumbnail.jpg`
                              : `/api/videos/${v.id}/thumbnail.jpg?personId=${encodeURIComponent(v.fractieledenIds?.[0] || "")}`)
                          }
                          subtitleUrl={v.subtitleUrl}
                          hasBurnedSubtitles={Boolean((v as any).hasBurnedSubtitles)}
                          disableTracking
                          className="w-full h-full"
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-sm leading-snug flex flex-wrap items-center gap-2">
                          {isExplainer && (
                            <span className="text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-accent/20 text-accent border border-accent/30">
                              Explainer
                            </span>
                          )}
                          <span>{displayTitle}</span>
                        </div>
                        {!isExplainer && v.title && v.title !== cleanVTitle && (
                          <div className="text-[11px] text-muted-foreground italic mt-0.5">
                            Oorspronkelijke titel: {v.title}
                          </div>
                        )}
                        <div className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-1.5">
                          <span>{v.category} • {v.date}</span>
                          {v.wijkSlug && <span>• Wijk: {v.wijkSlug}</span>}
                          {v.thumbnailUrl && !v.thumbnailUrl.includes("/thumbnail.jpg") && !v.thumbnailUrl.includes("ytimg") && !v.thumbnailUrl.includes("/uploads/thumbnails/video-") ? (
                            <span className="px-1.5 py-0.2 rounded text-[10px] bg-muted border border-border font-medium">
                              Eigen omslagafbeelding
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.2 rounded text-[10px] bg-accent/15 text-accent border border-accent/25 font-semibold">
                              {isExplainer
                                ? "✨ Automatische thumbnail (Explainer + Wijk/Hero)"
                                : "✨ Automatische thumbnail (Lid + Wijk/Hero)"}
                            </span>
                          )}
                        </div>
                        {v.description && (
                          <p className="text-xs text-foreground/85 line-clamp-2 mt-1.5 leading-relaxed bg-muted/40 p-1.5 rounded-lg border border-border/50">
                            {v.description}
                          </p>
                        )}
                        {v.videoUrl && (
                          <div className="text-[11px] text-accent mt-1 truncate font-mono">
                            {v.videoUrl}
                          </div>
                        )}

                        {/* Gekoppeld standpunt tag */}
                        {v.hoofdstukNr && v.standpuntNr && (
                          <div className="flex items-center gap-1.5 mt-2">
                            <span className="text-[10px] text-muted-foreground font-medium">Standpunt:</span>
                            <Link
                              to={`/standpunten?hoofdstuk=${v.hoofdstukNr}&standpunt=${v.standpuntNr}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[10px] px-2 py-0.5 rounded bg-primary/20 text-primary-foreground border border-primary/30 font-semibold hover:border-accent inline-flex items-center gap-1 transition-colors"
                            >
                              <BookOpen className="w-3 h-3 text-accent" />
                              <span>
                                H{v.hoofdstukNr}, S{v.standpuntNr}: {v.standpuntTitel || `Standpunt ${v.standpuntNr}`} ↗
                              </span>
                            </Link>
                          </div>
                        )}

                        {/* Eindscherm / Automatisch vervolg samenvatting */}
                        {(() => {
                          const nextVid = v.autoPlayNextVideoId
                            ? videos.find((cand) => String(cand.id) === String(v.autoPlayNextVideoId))
                            : null;
                          const relatedCount = Array.isArray(v.relatedVideoIds)
                            ? v.relatedVideoIds.filter((rid) =>
                                videos.some((cand) => String(cand.id) === String(rid))
                              ).length
                            : 0;
                          if (!nextVid && relatedCount === 0) return null;
                          return (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-[11px] text-muted-foreground">
                              {nextVid && (
                                <span className="inline-flex items-center gap-1 text-foreground/90">
                                  <SkipForward className="w-3 h-3 text-accent shrink-0" />
                                  <span>
                                    Vervolg (10s): <strong className="font-medium">{nextVid.burgerraadslidTitle || nextVid.title}</strong>
                                  </span>
                                </span>
                              )}
                              {relatedCount > 0 && (
                                <span className="inline-flex items-center gap-1 text-foreground/90">
                                  <LayoutGrid className="w-3 h-3 text-accent shrink-0" />
                                  <span>
                                    {relatedCount} &apos;Bekijk ook&apos;-{relatedCount === 1 ? "tegel" : "tegels"}
                                  </span>
                                </span>
                              )}
                            </div>
                          );
                        })()}

                        {/* Gekoppelde fractieleden tags met links naar hun videopagina en quick-filter knop */}
                        {v.fractieledenIds && v.fractieledenIds.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                            <span className="text-[10px] text-muted-foreground font-medium">Gekoppeld:</span>
                            {v.fractieledenIds.map((fid) => {
                              const flid = availableFractieleden.find((f) => String(f.id) === String(fid) || f.name.toLowerCase() === String(fid).toLowerCase());
                              if (!flid) return null;
                              const isBurger =
                                flid.type?.toLowerCase() === "burgerraadslid" ||
                                flid.role?.toLowerCase().includes("burgerraadslid");
                              const isFilteredToThis = String(videoRaadslidFilter) === String(flid.id);
                              return (
                                <div key={fid} className="inline-flex items-center gap-1">
                                  <Link
                                    to={`/fractie/${flid.id}/videos`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={`text-[10px] px-1.5 py-0.5 rounded-md border transition-colors inline-flex items-center gap-1 ${
                                      isBurger
                                        ? "bg-accent/20 border-accent/40 text-accent font-semibold hover:bg-accent hover:text-accent-foreground"
                                        : "bg-secondary text-secondary-foreground border-border hover:border-accent"
                                    }`}
                                  >
                                    {flid.name} {isBurger ? "(Burgerraadslid)" : ""} ↗
                                  </Link>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setVideoRaadslidFilter(String(flid.id));
                                      setVideoCurrentPage(1);
                                    }}
                                    title={`Toon alleen video's van ${flid.name}`}
                                    className={`text-[9px] px-1.5 py-0.5 rounded border transition-colors cursor-pointer ${
                                      isFilteredToThis
                                        ? "bg-primary text-primary-foreground border-primary font-bold shadow-2xs"
                                        : "bg-muted/70 text-muted-foreground hover:text-foreground hover:bg-muted border-border"
                                    }`}
                                  >
                                    {isFilteredToThis ? "Gefilterd" : "Filter"}
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                      <div className="flex sm:flex-col gap-1.5 shrink-0">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => startEditVideo(v)}
                          title="Video bewerken"
                          className="h-8 w-8 p-0 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => deleteVideo(v.id)}
                          title="Video verwijderen"
                          className="h-8 w-8 p-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Paginering controls per 5 videos */}
              {filteredVideos.length > 0 && (
                <div className="pt-4 mt-4 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
                  <div className="text-muted-foreground text-[11px] sm:text-xs">
                    Weergave{" "}
                    <span className="font-semibold text-foreground">
                      {(activeVideoPage - 1) * VIDEOS_PER_PAGE + 1}
                    </span>{" "}
                    tot{" "}
                    <span className="font-semibold text-foreground">
                      {Math.min(activeVideoPage * VIDEOS_PER_PAGE, filteredVideos.length)}
                    </span>{" "}
                    van{" "}
                    <span className="font-semibold text-foreground">
                      {filteredVideos.length}
                    </span>{" "}
                    {filteredVideos.length === 1 ? "video" : "video's"}
                    {videoTotalPages > 1 && (
                      <span className="ml-1 text-muted-foreground/80">
                        • Pagina {activeVideoPage} van {videoTotalPages}
                      </span>
                    )}
                  </div>

                  {videoTotalPages > 1 && (
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setVideoCurrentPage((p) => Math.max(1, p - 1))}
                        disabled={activeVideoPage <= 1}
                        className="h-8 px-2.5 text-xs rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        title="Vorige 5 video's"
                      >
                        <ChevronLeft className="w-3.5 h-3.5 mr-1" />
                        Vorige
                      </Button>

                      <div className="flex items-center gap-1">
                        {Array.from({ length: videoTotalPages }, (_, i) => i + 1).map((pageNum) => {
                          const isCurrent = pageNum === activeVideoPage;
                          if (
                            videoTotalPages <= 7 ||
                            pageNum === 1 ||
                            pageNum === videoTotalPages ||
                            Math.abs(pageNum - activeVideoPage) <= 1
                          ) {
                            return (
                              <button
                                key={pageNum}
                                type="button"
                                onClick={() => setVideoCurrentPage(pageNum)}
                                className={`min-w-8 h-8 px-2 text-xs rounded-lg font-medium transition-colors cursor-pointer ${
                                  isCurrent
                                    ? "bg-primary text-primary-foreground shadow-xs font-bold"
                                    : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
                                }`}
                              >
                                {pageNum}
                              </button>
                            );
                          }
                          if (
                            (pageNum === 2 && activeVideoPage > 3) ||
                            (pageNum === videoTotalPages - 1 && activeVideoPage < videoTotalPages - 2)
                          ) {
                            return (
                              <span key={pageNum} className="px-1 text-muted-foreground text-xs select-none">
                                …
                              </span>
                            );
                          }
                          return null;
                        })}
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setVideoCurrentPage((p) => Math.min(videoTotalPages, p + 1))}
                        disabled={activeVideoPage >= videoTotalPages}
                        className="h-8 px-2.5 text-xs rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        title="Volgende 5 video's"
                      >
                        Volgende
                        <ChevronRight className="w-3.5 h-3.5 ml-1" />
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </TabsContent>

        {/* PODCASTS (Zelfstandige beheerpagina) */}
        {features.podcasts && (
          <TabsContent value="podcasts">
            <PodcastManager />
          </TabsContent>
        )}

        {/* NIEUWS */}
        <TabsContent value="news">
          <div className="grid lg:grid-cols-12 gap-8">
            {/* Formulier */}
            <div className="lg:col-span-7 bg-card rounded-xl border border-border p-6 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-2xl font-display flex items-center gap-2">
                    {editingNewsId ? "Nieuwsbericht Bewerken" : "Nieuws Aanmaken"}
                    {editingNewsId && (
                      <span className="text-xs px-2.5 py-0.5 rounded-full bg-accent/20 text-accent font-sans font-semibold">
                        Bewerken actief
                      </span>
                    )}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    {editingNewsId
                      ? "Pas de titel, categorie, inhoud of afbeeldingen van dit bericht aan."
                      : `Publiceer actuele nieuwsberichten voor inwoners van ${party.municipalityName}.`}
                  </p>
                </div>
                {editingNewsId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={cancelEditNews}
                    className="text-xs h-8"
                  >
                    Bewerken annuleren
                  </Button>
                )}
              </div>

              <form onSubmit={submitNews} className="space-y-5">
                <div>
                  <label className="text-sm font-medium mb-1 block">Titel *</label>
                  <Input
                    required
                    value={nTitle}
                    onChange={(e) => setNTitle(e.target.value)}
                    placeholder={`Bijv. ${party.partyName} pleit voor nieuwe impulsen...`}
                  />
                </div>

                {/* Publicatiedatum & Tijdstip (volgorde bepalen) */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-sm font-medium flex items-center gap-1.5">
                      <CalendarDays className="w-3.5 h-3.5 text-accent" />
                      <span>Publicatiedatum &amp; Tijdstip (bepaalt volgorde) *</span>
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setNPublishedAt(toLocalDateTimeInput())}
                      className="text-xs text-accent hover:text-accent/80 h-6 px-2"
                    >
                      <Clock className="w-3 h-3 mr-1" /> Zet op nu
                    </Button>
                  </div>
                  <Input
                    type="datetime-local"
                    required
                    value={nPublishedAt}
                    onChange={(e) => setNPublishedAt(e.target.value)}
                    className="text-sm"
                  />
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Artikelen op <code className="text-accent font-mono">/nieuws</code> en de voorpagina worden van nieuw naar oud gesorteerd op basis van deze publicatiedatum en tijd. Pas de datum of tijd aan om de volgorde te wijzigen.
                  </p>
                </div>

                {/* Categorie met snelle link naar Categoriebeheer */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-sm font-medium">Categorie *</label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setActiveTab("categories")}
                      className="text-xs text-accent hover:text-accent/80 h-6 px-2"
                    >
                      <Tag className="w-3 h-3 mr-1" /> Categorieën beheren
                    </Button>
                  </div>
                  <div className="flex gap-2">
                    <select
                      className="w-full h-10 px-3 py-2 rounded-md border border-input bg-background text-sm"
                      value={nCategory}
                      onChange={(e) => setNCategory(e.target.value)}
                      required
                    >
                      <option value="">-- Kies een categorie --</option>
                      {categories.map((c) => (
                        <option key={c.id} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                      {categories.length === 0 && (
                        <>
                          <option value="Politiek">Politiek</option>
                          <option value="Media">Media</option>
                          <option value="Wijken & Kernen">Wijken & Kernen</option>
                          <option value="Woningbouw">Woningbouw</option>
                          <option value="Evenementen">Evenementen</option>
                          <option value="Algemeen">Algemeen</option>
                        </>
                      )}
                    </select>
                  </div>
                </div>

                {/* Optioneel: Wijk of Kern selecteren */}
                <div>
                  <label className="text-sm font-medium mb-1 block flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-accent" /> Wijk of Kern (optioneel)
                    </span>
                    <span className="text-[11px] text-muted-foreground">Koppel direct aan gebied</span>
                  </label>
                  <select
                    className="w-full h-10 px-3 py-2 rounded-md border border-input bg-background text-sm"
                    value={nWijkSlug}
                    onChange={(e) => setNWijkSlug(e.target.value)}
                  >
                    <option value="">Geen specifieke wijk of kern (Algemeen {party.municipalityName})</option>
                    {stadswijken.length > 0 && (
                      <optgroup label={`Wijken in ${party.mapCenterName || party.municipalityName}`}>
                        {stadswijken.map((w) => (
                          <option key={w.slug} value={w.slug}>
                            {w.naam}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {dorpenEnKernen.length > 0 && (
                      <optgroup label={`Dorpen & Kernen in ${party.municipalityName}`}>
                        {dorpenEnKernen.map((w) => (
                          <option key={w.slug} value={w.slug}>
                            {w.naam}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {overigeWijken.length > 0 && (
                      <optgroup label="Overige gebieden">
                        {overigeWijken.map((w) => (
                          <option key={w.slug} value={w.slug}>
                            {w.naam}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Als u een wijk of kern kiest, wordt dit bericht ook automatisch getoond op de betreffende wijkpagina.
                  </p>
                </div>

                {/* Optioneel: Auteur / (Burger)raadslid selecteren */}
                <div>
                  <label className="text-sm font-medium mb-1 block flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <User className="w-3.5 h-3.5 text-accent" /> Auteur / (Burger)raadslid (optioneel)
                    </span>
                    <span className="text-[11px] text-muted-foreground">Koppel een fractielid</span>
                  </label>
                  <select
                    className="w-full h-10 px-3 py-2 rounded-md border border-input bg-background text-sm"
                    value={nAuthorId}
                    onChange={(e) => setNAuthorId(e.target.value)}
                  >
                    <option value="">Geen specifieke auteur ({party.partyName})</option>
                    <optgroup label="(Burger)raadsleden & Fractieleden">
                      {fractieleden.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name} ({f.role || f.type || "Fractielid"})
                        </option>
                      ))}
                    </optgroup>
                  </select>
                  {nAuthorId && (
                    <div className="mt-2 p-2.5 rounded-lg bg-secondary/50 border border-border/60 flex items-center gap-2.5 text-xs">
                      {(() => {
                        const sel = fractieleden.find((f) => String(f.id) === String(nAuthorId));
                        if (!sel) return null;
                        const avatar = sel.imageUrl || sel.imgUrl;
                        return (
                          <>
                            <div className="w-7 h-7 rounded-full overflow-hidden bg-muted border border-accent/40 shrink-0">
                              {avatar ? (
                                <img src={avatar} alt={sel.name} className="w-full h-full object-cover" />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-[10px] font-bold text-accent">
                                  {sel.name.charAt(0)}
                                </div>
                              )}
                            </div>
                            <div className="min-w-0">
                              <span className="font-semibold text-foreground block truncate">{sel.name}</span>
                              <span className="text-muted-foreground text-[11px] block truncate">{sel.role || sel.type || "Fractielid"}</span>
                            </div>
                          </>
                        );
                      })()}
                    </div>
                  )}
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Kies welk (burger)raadslid als auteur gekoppeld wordt. Deze verschijnt met profielfoto bij het nieuwsbericht.
                  </p>
                </div>

                {/* Standpunten Koppelen (/standpunten als Bijlage) */}
                <div className="p-4 rounded-xl border border-accent/30 bg-accent/5 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-semibold flex items-center gap-2 text-foreground">
                      <BookOpen className="w-4 h-4 text-accent" />
                      Gekoppelde Standpunten uit ons Partijprogramma
                    </label>
                    <span className="text-[11px] font-medium text-accent">
                      {nLinkedStandpunten.length} gekoppeld
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Koppel dit nieuwsbericht aan een of meerdere standpunten uit ons partijprogramma. Het artikel wordt op <code className="text-accent font-mono">/standpunten</code> als <strong>Bijlage</strong> onder het gekozen standpunt getoond.
                  </p>

                  {/* Selector rij */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end pt-1">
                    {/* Hoofdstuk */}
                    <div className="sm:col-span-6">
                      <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Hoofdstuk</label>
                      <select
                        className="w-full h-9 px-2.5 py-1 text-xs rounded-md border border-input bg-background text-foreground"
                        value={nSelChapter}
                        onChange={(e) => {
                          const newCh = Number(e.target.value);
                          setNSelChapter(newCh);
                          setNSelStandpunt(1);
                        }}
                      >
                        {hoofdstukken.map((h) => (
                          <option key={h.nr} value={h.nr}>
                            H{h.nr}. {h.titel}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Standpunt */}
                    <div className="sm:col-span-6">
                      <label className="text-[11px] font-medium text-muted-foreground mb-1 block">Standpunt</label>
                      <select
                        className="w-full h-9 px-2.5 py-1 text-xs rounded-md border border-input bg-background text-foreground"
                        value={nSelStandpunt}
                        onChange={(e) => setNSelStandpunt(Number(e.target.value))}
                      >
                        {(() => {
                          const activeCh = hoofdstukken.find((h) => h.nr === Number(nSelChapter));
                          return (activeCh?.standpunten || []).map((sp) => (
                            <option key={sp.nr} value={sp.nr}>
                              {sp.nr}. {sp.titel}
                            </option>
                          ));
                        })()}
                      </select>
                    </div>
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    onClick={addLinkedStandpuntToNews}
                    className="w-full sm:w-auto bg-accent text-accent-foreground hover:bg-accent/90 text-xs font-semibold"
                  >
                    + Standpunt Koppelen als Bijlage
                  </Button>

                  {/* Lijst met reeds gekoppelde standpunten */}
                  {nLinkedStandpunten.length > 0 && (
                    <div className="pt-2 border-t border-border/60 space-y-2">
                      <div className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                        Actuele koppelingen ({nLinkedStandpunten.length}):
                      </div>
                      <div className="space-y-1.5">
                        {nLinkedStandpunten.map((item, idx) => {
                          const ch = hoofdstukken.find((c) => c.nr === item.hoofdstukNr);
                          const sp = ch?.standpunten.find((s) => s.nr === item.standpuntNr);
                          return (
                            <div
                              key={`${item.hoofdstukNr}-${item.standpuntNr}-${idx}`}
                              className="p-2.5 rounded-lg bg-background border border-border/80 flex items-center justify-between gap-3 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 mb-0.5">
                                  <span className="font-bold text-accent">
                                    H{item.hoofdstukNr}.{item.standpuntNr}
                                  </span>
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-bold uppercase bg-accent/15 text-accent border border-accent/30">
                                    Bijlage
                                  </span>
                                </div>
                                <div className="font-semibold text-foreground truncate">
                                  {sp?.titel || item.standpuntTitel || `Standpunt ${item.standpuntNr}`}
                                </div>
                                <div className="text-[10px] text-muted-foreground truncate">
                                  Hoofdstuk {item.hoofdstukNr}: {ch?.titel || ""}
                                </div>
                              </div>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => removeLinkedStandpuntFromNews(item.hoofdstukNr, item.standpuntNr)}
                                className="h-7 w-7 p-0 text-destructive hover:text-destructive hover:bg-destructive/10 shrink-0"
                                title="Koppeling verwijderen"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-sm font-medium mb-1 block">
                    Korte Beschrijving (intro / excerpt) *
                  </label>
                  <Textarea
                    required
                    value={nDesc}
                    onChange={(e) => setNDesc(e.target.value)}
                    placeholder="Een korte inleidende samenvatting die op het nieuwsoverzicht en in de lead wordt getoond..."
                    className="h-20 text-sm"
                  />
                </div>

                {/* Inhoud met .html invoegen en opmaak wijzigen */}
                <div>
                  <label className="text-sm font-medium mb-1 block flex items-center justify-between">
                    <span>Inhoud & Opmaak (Afbeeldingen, Dataproducten & Kaarten) *</span>
                    <span className="text-xs text-accent font-normal">
                      .html kaarten, Python grafieken & afbeeldingen ondersteund
                    </span>
                  </label>
                  <NewsContentEditor
                    value={nContent}
                    onChange={setNContent}
                    required
                  />
                </div>

                <div className="grid sm:grid-cols-2 gap-4 pt-2">
                  <div>
                    <label className="text-xs font-medium mb-1 block">
                      Thumbnail afbeelding (overzicht)
                    </label>
                    <Input
                      type="file"
                      accept="image/*"
                      onChange={(e) => setNThumb(e.target.files?.[0] || null)}
                      className="text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium mb-1 block">
                      Header banner (bovenaan artikel)
                    </label>
                    <Input
                      type="file"
                      accept="image/*"
                      onChange={(e) => setNHeader(e.target.files?.[0] || null)}
                      className="text-xs"
                    />
                  </div>
                </div>

                {/* Hoofdvideo (.mp4) Bijlage (optioneel) */}
                <div className="p-4 rounded-xl border border-blue-500/30 bg-blue-500/5 dark:bg-blue-950/20 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-semibold flex items-center gap-2 text-foreground">
                      <Video className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                      Hoofdvideo (.mp4) toevoegen
                    </label>
                    <span className="text-[11px] text-muted-foreground">
                      Bovenaan artikel of via editor
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Upload een .mp4 videobestand dat direct als videospeler bij het artikel wordt getoond. (U kunt video's ook tussen de tekst invoegen via de editor).
                  </p>

                  <div className="grid sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-semibold block mb-1 text-foreground">
                        Upload .mp4 videobestand
                      </label>
                      <Input
                        type="file"
                        accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
                        onChange={(e) => setNVideo(e.target.files?.[0] || null)}
                        className="text-xs"
                      />
                      {nVideo && (
                        <span className="text-[11px] text-blue-600 dark:text-blue-400 font-medium block mt-1">
                          ✓ Videobestand geselecteerd: {nVideo.name}
                        </span>
                      )}
                    </div>

                    <div>
                      <label className="text-xs font-semibold block mb-1 text-foreground">
                        Of directe video-URL (.mp4)
                      </label>
                      <Input
                        type="url"
                        value={nVideoUrl}
                        onChange={(e) => setNVideoUrl(e.target.value)}
                        placeholder="/uploads/videos/... of https://.../video.mp4"
                        className="text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold block mb-1 text-foreground">
                      Videotitel (optioneel)
                    </label>
                    <Input
                      type="text"
                      value={nVideoTitle}
                      onChange={(e) => setNVideoTitle(e.target.value)}
                      placeholder="bijv. Videoverslag raadsvergadering 18 april"
                      className="text-xs"
                    />
                  </div>

                  <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-blue-500/20">
                    <span className="text-[11px] text-muted-foreground">
                      Wilt u de .mp4 video direct tussen de alinea's van uw artikel plaatsen?
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isUploadingVideoToContent}
                      onClick={handleUploadAndInsertVideoIntoContent}
                      className="h-8 text-xs font-semibold border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300 hover:bg-blue-500 hover:text-white transition-colors cursor-pointer"
                    >
                      <Video className="w-3.5 h-3.5 mr-1.5" />
                      {isUploadingVideoToContent ? "Uploaden & Invoegen..." : "Video Direct Invoegen in Tekst"}
                    </Button>
                  </div>
                </div>

                {/* Verdiepende onderliggende brondocumenten (.PDF) (optioneel, meerdere mogelijk) */}
                <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/5 dark:bg-amber-950/15 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <label className="text-sm font-semibold flex items-center gap-2 text-foreground">
                      <FileText className="w-4 h-4 text-accent" />
                      Onderliggende Verdiepende Brondocumenten (.PDF)
                    </label>
                    <span className="text-[11px] text-muted-foreground">
                      Optioneel • Meerdere PDF&apos;s mogelijk
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    Upload één of meerdere onderliggende .pdf-documenten (zoals onderzoeksrapporten, raadsvoorstellen of beleidsnotities). De PDF-viewer bij het artikel wordt uitsluitend getoond als er ten minste één document gekoppeld is.
                  </p>

                  <div>
                    <label className="text-xs font-semibold block mb-1.5 text-foreground">
                      Selecteer één of meerdere .pdf-bestanden om toe te voegen
                    </label>
                    <Input
                      key={nSourceDocInputKey}
                      type="file"
                      accept="application/pdf,.pdf"
                      multiple
                      onChange={(e) => {
                        const fileList = Array.from(e.target.files || []);
                        if (fileList.length === 0) return;

                        const validNew: Array<{ id: string; file: File; title: string; sizeLabel: string }> = [];
                        for (const file of fileList) {
                          if (!file.name.toLowerCase().endsWith(".pdf")) {
                            toast.error(`'${file.name}' is overgeslagen: alleen .pdf-bestanden zijn toegestaan.`);
                            continue;
                          }
                          const sizeLabel =
                            file.size >= 1024 * 1024
                              ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
                              : `${Math.max(1, Math.round(file.size / 1024))} KB`;
                          validNew.push({
                            id: `pending_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                            file,
                            title: file.name.replace(/\.pdf$/i, ""),
                            sizeLabel,
                          });
                        }

                        if (validNew.length > 0) {
                          setNPendingSourceDocs((prev) => [...prev, ...validNew]);
                          toast.success(
                            validNew.length === 1
                              ? `PDF '${validNew[0].file.name}' toegevoegd aan de wachtrij.`
                              : `${validNew.length} PDF-documenten toegevoegd.`
                          );
                        }
                        setNSourceDocInputKey((k) => k + 1);
                      }}
                      className="text-xs"
                    />
                  </div>

                  {/* Bestaande gekoppelde documenten (bij bewerken) */}
                  {nExistingSourceDocs.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-accent">
                        Reeds gekoppelde brondocumenten ({nExistingSourceDocs.length})
                      </div>
                      {nExistingSourceDocs.map((doc) => (
                        <div
                          key={doc.id || doc.url}
                          className="p-2.5 rounded-lg border border-accent/30 bg-background/90 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0 text-xs">
                              <FileText className="w-4 h-4 text-accent shrink-0" />
                              <div className="min-w-0">
                                <div className="font-semibold text-foreground truncate">
                                  {doc.name}
                                </div>
                                {doc.size && (
                                  <div className="text-[11px] text-muted-foreground">
                                    Gekoppeld ({doc.size})
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <a
                                href={`/api/document/view?file=${encodeURIComponent(
                                  doc.url.split("/").pop() || doc.url
                                )}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-border text-[11px] font-medium text-foreground hover:bg-muted transition-colors"
                              >
                                <ExternalLink className="w-3 h-3 text-accent" /> Bekijken
                              </a>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={nUnlinkingDocId === doc.id}
                                onClick={() => handleUnlinkExistingSourceDoc(doc)}
                                className="h-7 px-2 text-[11px] text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3 mr-1" />
                                {nUnlinkingDocId === doc.id ? "Ontkoppelen..." : "Ontkoppelen"}
                              </Button>
                            </div>
                          </div>
                          <div>
                            <Input
                              type="text"
                              value={doc.title || ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                setNExistingSourceDocs((prev) =>
                                  prev.map((d) => (d.id === doc.id ? { ...d, title: val } : d))
                                );
                              }}
                              placeholder="Titel voor lezers (optioneel)"
                              maxLength={180}
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Nieuw geselecteerde PDF's klaar om te uploaden bij opslaan */}
                  {nPendingSourceDocs.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                        Klaar om te koppelen bij opslaan ({nPendingSourceDocs.length})
                      </div>
                      {nPendingSourceDocs.map((entry) => (
                        <div
                          key={entry.id}
                          className="p-2.5 rounded-lg border border-emerald-500/35 bg-emerald-500/5 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0 text-xs">
                              <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              <div className="min-w-0">
                                <div className="font-semibold text-foreground truncate">
                                  {entry.file.name}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                  Nieuw PDF-bestand ({entry.sizeLabel})
                                </div>
                              </div>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setNPendingSourceDocs((prev) => prev.filter((p) => p.id !== entry.id))
                              }
                              className="h-7 px-2 text-[11px] text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3 mr-1" /> Ontkoppelen
                            </Button>
                          </div>
                          <div>
                            <Input
                              type="text"
                              value={entry.title}
                              onChange={(e) => {
                                const val = e.target.value;
                                setNPendingSourceDocs((prev) =>
                                  prev.map((p) => (p.id === entry.id ? { ...p, title: val } : p))
                                );
                              }}
                              placeholder="Titel voor lezers (optioneel)"
                              maxLength={180}
                              className="h-8 text-xs bg-background"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Zichtbaarheid op website (Zichtbaar / Onzichtbaar) */}
                <div className="p-3.5 rounded-xl border border-border/80 bg-muted/30 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-sm font-medium flex items-center gap-2">
                      {nIsHidden ? (
                        <EyeOff className="w-4 h-4 text-amber-500" />
                      ) : (
                        <Eye className="w-4 h-4 text-emerald-500" />
                      )}
                      Zichtbaarheid van nieuwsbericht
                    </label>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      nIsHidden ? "bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/30" : "bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                    }`}>
                      {nIsHidden ? "Onzichtbaar (Verborgen)" : "Zichtbaar (Gepubliceerd)"}
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Zet op 'onzichtbaar' als u het bericht wilt opslaan als concept of wilt verbergen op /nieuws.
                  </p>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setNIsHidden(false)}
                      className={`flex items-center justify-center gap-2 p-2.5 rounded-lg border text-xs font-semibold transition-all ${
                        !nIsHidden
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500"
                          : "border-border/60 bg-background text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5 text-emerald-500" />
                      Zichtbaar op /nieuws
                    </button>
                    <button
                      type="button"
                      onClick={() => setNIsHidden(true)}
                      className={`flex items-center justify-center gap-2 p-2.5 rounded-lg border text-xs font-semibold transition-all ${
                        nIsHidden
                          ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300 ring-1 ring-amber-500"
                          : "border-border/60 bg-background text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      <EyeOff className="w-3.5 h-3.5 text-amber-500" />
                      Onzichtbaar (Verborgen)
                    </button>
                  </div>
                </div>

                {/* Toegang voor leden (Alleen voor leden) */}
                <div className="space-y-1.5 p-3 rounded-lg border border-border/60 bg-muted/20">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-accent" />
                      <span>Toegangsniveau (Alleen voor leden)</span>
                    </label>
                    <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-medium">
                      {nMembersOnly ? "🔒 Exclusief voor leden" : "Openbaar voor iedereen"}
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    Wanneer ingeschakeld is de inhoud vanaf de auteur uitsluitend zichtbaar voor ingelogde leden die hun contributie hebben voldaan. Bezoekers en leden met openstaande contributie zien een meldingsscherm met <strong>'Dit artikel is alleen voor leden'</strong> en knoppen <strong>'Word lid'</strong> en <strong>'Login'</strong>.
                  </p>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setNMembersOnly(false)}
                      className={`flex items-center justify-center gap-2 p-2.5 rounded-lg border text-xs font-semibold transition-all ${
                        !nMembersOnly
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500"
                          : "border-border/60 bg-background text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      <Globe className="w-3.5 h-3.5 text-emerald-500" />
                      Openbaar (Iedereen)
                    </button>
                    <button
                      type="button"
                      onClick={() => setNMembersOnly(true)}
                      className={`flex items-center justify-center gap-2 p-2.5 rounded-lg border text-xs font-semibold transition-all ${
                        nMembersOnly
                          ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300 ring-1 ring-amber-500"
                          : "border-border/60 bg-background text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      <Lock className="w-3.5 h-3.5 text-amber-500" />
                      🔒 Alleen voor leden
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-3 mt-4">
                  <Button
                    type="submit"
                    className="flex-1 bg-primary hover:bg-primary/90 text-primary-foreground font-semibold uppercase tracking-wider text-xs h-11"
                  >
                    {editingNewsId ? (
                      <>
                        <Check className="w-4 h-4 mr-2" /> Wijzigingen Opslaan
                      </>
                    ) : nIsHidden ? (
                      <>
                        <EyeOff className="w-4 h-4 mr-2" /> Opslaan als Onzichtbaar Concept
                      </>
                    ) : (
                      <>
                        <Upload className="w-4 h-4 mr-2" /> Nieuwsbericht Publiceren
                      </>
                    )}
                  </Button>
                  {editingNewsId && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={cancelEditNews}
                      className="h-11 px-5 text-xs font-semibold uppercase tracking-wider"
                    >
                      Annuleren
                    </Button>
                  )}
                </div>
              </form>
            </div>

            {/* Overzicht van nieuwsberichten */}
            <div className="lg:col-span-5 bg-card rounded-xl border border-border p-6 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-2xl font-display mb-1">Gepubliceerd Nieuws ({news.length})</h2>
                  <p className="text-xs text-muted-foreground">
                    {features.podcasts
                      ? "Overzicht van alle geplaatste artikelen, podcasts en video's."
                      : "Overzicht van alle geplaatste artikelen en video's."}
                  </p>
                </div>
              </div>

              {/* Filter Tabs: Alle / Podcasts / Video's */}
              <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl mb-4 text-xs font-semibold w-fit flex-wrap">
                <button
                  type="button"
                  onClick={() => setNewsMediaTypeFilter("all")}
                  className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                    newsMediaTypeFilter === "all"
                      ? "bg-accent text-accent-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Alle ({news.length})
                </button>
                <button
                  type="button"
                  onClick={() => setNewsMediaTypeFilter("videos")}
                  className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1 cursor-pointer ${
                    newsMediaTypeFilter === "videos"
                      ? "bg-blue-600 text-white shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Video className="w-3 h-3" /> Met Video ({news.filter((n) => Boolean(n.videoUrl)).length})
                </button>
                {features.podcasts && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("podcasts")}
                    className="px-3 py-1.5 rounded-lg transition-all flex items-center gap-1 cursor-pointer text-purple-600 dark:text-purple-400 hover:bg-purple-500/10 border border-purple-500/20"
                    title="Ga naar het losse Podcast Beheer"
                  >
                    <Headphones className="w-3 h-3" /> Naar Podcasts Beheer →
                  </button>
                )}
              </div>

              <div className="space-y-3">
                {news.filter((n) => {
                  if (newsMediaTypeFilter === "videos") return Boolean(n.videoUrl);
                  return true;
                }).length === 0 && (
                  <div className="text-sm text-muted-foreground italic py-8 text-center">
                    Geen nieuwsberichten gevonden in deze categorie.
                  </div>
                )}
                {news
                  .filter((n) => {
                    if (newsMediaTypeFilter === "videos") return Boolean(n.videoUrl);
                    return true;
                  })
                  .map((n) => (
                  <div
                    key={n.id}
                    className={`p-4 border rounded-lg transition-colors flex gap-3 items-start justify-between ${
                      editingNewsId === n.id
                        ? "border-accent bg-accent/5 ring-1 ring-accent"
                        : "border-border/60 bg-background/60 hover:bg-background"
                    }`}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="font-semibold text-sm leading-snug truncate">
                        {n.title}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-1.5">
                        {n.isHidden ? (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 flex items-center gap-1 border border-amber-500/30">
                            <EyeOff className="w-2.5 h-2.5" /> Onzichtbaar
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 flex items-center gap-1 border border-emerald-500/30">
                            <Eye className="w-2.5 h-2.5" /> Zichtbaar
                          </span>
                        )}
                        {(n.membersOnly || n.isMembersOnly) && (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center gap-1 border border-amber-500/30">
                            <Lock className="w-2.5 h-2.5 text-amber-500" /> Alleen voor leden
                          </span>
                        )}
                        <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-accent/15 text-accent font-semibold">
                          {n.category || "Algemeen"}
                        </span>
                        {/* Podcast Badge & Live Weergaventeller */}
                        {features.podcasts && (n.isPodcast || n.podcastAudioUrl) && (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-700 dark:text-purple-300 flex items-center gap-1 border border-purple-500/30" title={`${n.podcastViews || 0} weergaven geregistreerd`}>
                            <Headphones className="w-2.5 h-2.5" /> Podcast • {n.podcastViews || 0} weergaven
                          </span>
                        )}
                        {/* Video Badge */}
                        {n.videoUrl && (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 flex items-center gap-1 border border-blue-500/30">
                            <Video className="w-2.5 h-2.5" /> Video (.mp4)
                          </span>
                        )}
                        {/* Verdiepend Brondocument (.PDF) Badge */}
                        {(() => {
                          const docCount = getArticleSourceDocuments(n).length;
                          if (docCount === 0) return null;
                          return (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 flex items-center gap-1 border border-amber-500/30">
                              <FileText className="w-2.5 h-2.5" />{" "}
                              {docCount === 1
                                ? "Brondocument (.PDF)"
                                : `${docCount} Brondocumenten (.PDF)`}
                            </span>
                          );
                        })()}
                        {n.wijkNaam && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-secondary text-foreground font-medium flex items-center gap-1">
                            <MapPin className="w-2.5 h-2.5 text-accent" /> {n.wijkNaam}
                          </span>
                        )}
                        {n.authorName && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-accent/10 text-accent font-medium flex items-center gap-1 border border-accent/20">
                            <User className="w-2.5 h-2.5" /> {n.authorName}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (inlineDateEditId === n.id) {
                              setInlineDateEditId(null);
                            } else {
                              setInlineDateEditId(n.id);
                              setInlineDateValue(toLocalDateTimeInput(n.createdAt || n.date));
                            }
                          }}
                          className="text-[11px] text-muted-foreground hover:text-accent inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border/60 hover:border-accent/50 bg-muted/30 transition-colors cursor-pointer"
                          title="Klik om publicatiedatum en volgorde direct aan te passen"
                        >
                          <CalendarDays className="w-3 h-3 text-accent" />
                          <span>
                            {n.createdAt || n.date
                              ? new Date((n.createdAt || n.date) as string).toLocaleDateString("nl-NL", {
                                  day: "2-digit",
                                  month: "2-digit",
                                  year: "numeric",
                                })
                              : "Geen datum"}
                          </span>
                          <Pencil className="w-2.5 h-2.5 opacity-70" />
                        </button>
                      </div>
                      {inlineDateEditId === n.id && (
                        <div className="mt-2 p-2.5 rounded-lg bg-muted/50 border border-accent/40 flex flex-wrap items-center gap-2">
                          <Input
                            type="datetime-local"
                            value={inlineDateValue}
                            onChange={(e) => setInlineDateValue(e.target.value)}
                            className="h-8 text-xs w-auto flex-1 min-w-[185px] bg-background"
                          />
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => saveInlineNewsDate(n.id)}
                            className="h-8 px-3 text-xs bg-accent text-accent-foreground hover:bg-accent/90"
                          >
                            <Check className="w-3.5 h-3.5 mr-1" /> Opslaan
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setInlineDateEditId(null)}
                            className="h-8 px-2 text-xs"
                          >
                            Annuleer
                          </Button>
                        </div>
                      )}
                      {n.description && (
                        <p className="text-xs text-muted-foreground line-clamp-2 mt-2">
                          {n.description}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => toggleNewsVisibility(n.id, n.isHidden)}
                        className={`h-8 w-8 p-0 transition-colors ${
                          n.isHidden
                            ? "text-amber-600 border-amber-500/40 hover:bg-amber-500/10 dark:text-amber-400"
                            : "text-emerald-600 border-emerald-500/40 hover:bg-emerald-500/10 dark:text-emerald-400"
                        }`}
                        title={n.isHidden ? "Maak openbaar zichtbaar op /nieuws" : "Zet op 'onzichtbaar' (verberg op /nieuws)"}
                      >
                        {n.isHidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => toggleNewsMembersOnly(n.id, Boolean(n.membersOnly || n.isMembersOnly))}
                        className={`h-8 w-8 p-0 transition-colors ${
                          n.membersOnly || n.isMembersOnly
                            ? "text-amber-600 border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 dark:text-amber-400"
                            : "text-muted-foreground border-border hover:bg-muted"
                        }`}
                        title={n.membersOnly || n.isMembersOnly ? "Nu 'Alleen voor leden' (klik om openbaar te maken)" : "Nu 'Openbaar' (klik om alleen voor leden te maken)"}
                      >
                        <Lock className="w-3.5 h-3.5" />
                      </Button>
                      <a
                        href={`/nieuws/${n.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center h-8 w-8 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                        title="Bekijk artikel in nieuw tabblad"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <Button
                        type="button"
                        variant={editingNewsId === n.id ? "default" : "outline"}
                        size="sm"
                        onClick={() => startEditNews(n)}
                        className="h-8 w-8 p-0"
                        title="Nieuwsbericht bewerken"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => deleteNews(n.id)}
                        className="h-8 w-8 p-0"
                        title="Nieuwsbericht verwijderen"
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </TabsContent>

        {/* NIEUWS EXTERN (IN DE MEDIA) */}
        <TabsContent value="external-news">
          <ExternalNewsManager token={token} />
        </TabsContent>

        {/* CATEGORIEBEHEER */}
        <TabsContent value="categories">
          <CategoryManager
            token={token}
            initialCategories={categories}
            onCategoriesChange={setCategories}
          />
        </TabsContent>

        {/* AGENDA */}
        <TabsContent value="agenda">
          {/* AFMELDINGEN & TICKETING ANALYSE BANNER */}
          <div className="mb-8 bg-card rounded-2xl border border-border p-6 shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border/80 pb-4">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-accent/10 text-accent">
                  <BarChart3 className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-xl font-display">Bijeenkomsten, Aanmeldingen & Afmeldingsanalyse</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Realtime monitoring van aanmeldingen, opkomst, annuleringen en redenen van afwezigheid.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fetchCancellationAnalytics()}
                  disabled={loadingAnalytics}
                  className="text-xs h-8"
                >
                  <RotateCcw className={`w-3.5 h-3.5 mr-1.5 ${loadingAnalytics ? "animate-spin" : ""}`} />
                  Analyse Verversen
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowFullAnalyticsLog((prev) => !prev)}
                  className="text-xs h-8"
                >
                  <Ticket className="w-3.5 h-3.5 mr-1.5" />
                  {showFullAnalyticsLog ? "Verberg Afmeldingslog" : "Toon Afmeldingslogboek"}
                </Button>
              </div>
            </div>

            {/* Metric KPI cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-muted/40 border border-border/60">
                <span className="text-xs text-muted-foreground font-medium block mb-1">Totaal Aanmeldingen</span>
                <div className="text-2xl font-bold text-foreground">
                  {eventAnalytics?.summary?.totalRegistrations ?? 0}
                </div>
                <span className="text-[11px] text-emerald-600 font-medium">
                  {eventAnalytics?.summary?.activeRegistrations ?? 0} actieve tickets
                </span>
              </div>

              <div className="p-4 rounded-xl bg-muted/40 border border-border/60">
                <span className="text-xs text-muted-foreground font-medium block mb-1">Totaal Afgemeld</span>
                <div className="text-2xl font-bold text-amber-600">
                  {eventAnalytics?.summary?.totalCancellations ?? 0}
                </div>
                <span className="text-[11px] text-muted-foreground">
                  Geregistreerd voor analyse
                </span>
              </div>

              <div className="p-4 rounded-xl bg-muted/40 border border-border/60">
                <span className="text-xs text-muted-foreground font-medium block mb-1">Uitvalpercentage</span>
                <div className="text-2xl font-bold text-foreground flex items-center gap-1.5">
                  <span>{eventAnalytics?.summary?.cancellationRate ?? 0}%</span>
                  <TrendingDown className="w-4 h-4 text-muted-foreground" />
                </div>
                <span className="text-[11px] text-muted-foreground">
                  Percentage geannuleerd
                </span>
              </div>

              <div className="p-4 rounded-xl bg-muted/40 border border-border/60">
                <span className="text-xs text-muted-foreground font-medium block mb-1">Gem. Tijd voor Aanvang</span>
                <div className="text-2xl font-bold text-foreground">
                  {eventAnalytics?.summary?.avgHoursBeforeEvent ?? 0}u
                </div>
                <span className="text-[11px] text-muted-foreground">
                  Vooraf tijdig gemeld
                </span>
              </div>
            </div>

            {/* Redenen breakdown */}
            {eventAnalytics?.reasonsBreakdown && eventAnalytics.reasonsBreakdown.length > 0 && (
              <div className="p-4 rounded-xl bg-background border border-border/70 space-y-3">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Top Opgegeven Redenen van Afmelding
                </span>
                <div className="flex flex-wrap gap-2 pt-1">
                  {eventAnalytics.reasonsBreakdown.map((r, idx) => (
                    <div
                      key={idx}
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-muted border border-border text-xs"
                    >
                      <span className="font-medium text-foreground">{r.reason}</span>
                      <span className="px-1.5 py-0.5 rounded-full bg-accent/20 text-accent font-bold text-[10px]">
                        {r.count}x
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Full Cancellation Log Table */}
            {showFullAnalyticsLog && (
              <div className="border border-border rounded-xl overflow-hidden bg-background">
                <div className="p-3 bg-muted/50 border-b border-border flex items-center justify-between">
                  <span className="text-xs font-semibold">
                    Afmeldingslogboek ({eventAnalytics?.allCancellations?.length || 0} registraties)
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    Inclusief tijdsbestek en motivatie
                  </span>
                </div>
                <div className="max-h-72 overflow-y-auto">
                  {(!eventAnalytics?.allCancellations || eventAnalytics.allCancellations.length === 0) ? (
                    <div className="p-6 text-center text-xs text-muted-foreground italic">
                      Nog geen afmeldingen geregistreerd in het systeem.
                    </div>
                  ) : (
                    <table className="w-full text-left text-xs">
                      <thead className="bg-muted/30 text-muted-foreground border-b border-border text-[11px]">
                        <tr>
                          <th className="p-2.5">Datum Afmelding</th>
                          <th className="p-2.5">Naam / Ticket</th>
                          <th className="p-2.5">Type</th>
                          <th className="p-2.5">Vooraf gemeld</th>
                          <th className="p-2.5">Opgegeven Reden</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {eventAnalytics.allCancellations.map((c: any) => (
                          <tr key={c.id} className="hover:bg-muted/20">
                            <td className="p-2.5 whitespace-nowrap text-muted-foreground">
                              {new Date(c.cancelledAt).toLocaleString("nl-NL", {
                                dateStyle: "short",
                                timeStyle: "short",
                              })}
                            </td>
                            <td className="p-2.5 font-medium">
                              {c.fullName || "Deelnemer"}
                              {c.ticketCode && (
                                <span className="block text-[10px] text-muted-foreground font-mono">
                                  #{c.ticketCode}
                                </span>
                              )}
                            </td>
                            <td className="p-2.5">
                              {c.isMember ? (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 font-semibold text-[10px]">
                                  Partijlid
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-600 font-semibold text-[10px]">
                                  Gast / Niet-lid
                                </span>
                              )}
                            </td>
                            <td className="p-2.5 whitespace-nowrap text-muted-foreground">
                              {c.hoursBeforeEvent !== undefined
                                ? `${c.hoursBeforeEvent} uur voor aanvang`
                                : "-"}
                            </td>
                            <td className="p-2.5 text-foreground max-w-xs truncate" title={c.reason}>
                              {c.reason || "Geen toelichting"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="grid lg:grid-cols-12 gap-8">
            <div className="lg:col-span-7 bg-card rounded-xl border border-border p-6 shadow-sm">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-2xl font-display">
                    {editingEventId ? "Evenement Bewerken" : "Evenement Aanmaken"}
                  </h2>
                  <p className="text-xs text-muted-foreground mt-1">
                    {editingEventId
                      ? "Pas de gegevens van het geselecteerde evenement aan."
                      : "Plaats een nieuwe bijeenkomst of activiteit in de agenda."}
                  </p>
                </div>
                {editingEventId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={cancelEditEvent}
                    className="text-xs border-accent/40 text-accent"
                  >
                    Bewerken annuleren
                  </Button>
                )}
              </div>

              {editingEventId && (
                <div className="mb-5 p-3 rounded-lg bg-accent/10 border border-accent/30 flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">
                    U bewerkt momenteel een bestaand evenement.
                  </span>
                  <button
                    type="button"
                    onClick={cancelEditEvent}
                    className="text-accent underline font-semibold hover:text-accent/80"
                  >
                    Annuleren
                  </button>
                </div>
              )}

              <form onSubmit={submitEvent} className="space-y-4">
                <div>
                  <label className="text-sm font-medium mb-1 block">Titel *</label>
                  <Input
                    required
                    value={eTitle}
                    onChange={(e) => setETitle(e.target.value)}
                    placeholder={`Bijv. Inloopavond ${party.municipalityName} — Tijd voor verbetering`}
                  />
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium mb-1 block">Datum *</label>
                    <Input
                      type="date"
                      required
                      value={eDate}
                      onChange={(e) => setEDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">Adres *</label>
                    <Input
                      required
                      value={eAddress}
                      onChange={(e) => setEAddress(e.target.value)}
                      placeholder={`Bijv. Markt 1, ${party.mapCenterName || party.municipalityName}`}
                    />
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium mb-1 block">Starttijd *</label>
                    <Input
                      type="time"
                      required
                      value={eStart}
                      onChange={(e) => setEStart(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">Eindtijd *</label>
                    <Input
                      type="time"
                      required
                      value={eEnd}
                      onChange={(e) => setEEnd(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <label className="text-sm font-medium mb-1 block">
                    Korte beschrijving (samenvatting op de /Agenda overzichtspagina) *
                  </label>
                  <Textarea
                    required
                    value={eShortDesc}
                    onChange={(e) => setEShortDesc(e.target.value)}
                    placeholder="Korte samenvatting van 1 à 2 zinnen die bezoekers direct zien op de agendapagina..."
                    className="h-20"
                  />
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Deze tekst verschijnt in het overzicht op /Agenda.
                  </p>
                </div>

                <div>
                  <label className="text-sm font-medium mb-1.5 block">
                    Volledige beschrijving / Inhoud (evenement detailpagina) *
                  </label>
                  <NewsContentEditor
                    value={eDesc}
                    onChange={(content) => setEDesc(content)}
                    required
                  />
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Net zoals bij nieuwsberichten kunt u hier HTML, koppen, alinea's of een compleet .html bestand invoegen.
                  </p>
                </div>

                <div key={eFileResetKey} className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium mb-1 block">
                      Thumbnail afbeelding (overzicht &amp; delen)
                    </label>
                    <Input
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0] || null;
                        setEThumb(file);
                        if (file) setERemoveThumb(false);
                      }}
                    />
                    {editingEventId && eExistingThumbUrl && !eRemoveThumb && !eThumb && (
                      <div className="mt-2 flex items-center gap-2 p-2 rounded-lg bg-muted/40 border border-border">
                        <img
                          src={eExistingThumbUrl}
                          alt="Huidige thumbnail"
                          className="w-12 h-9 rounded object-cover shrink-0 border border-border"
                        />
                        <span className="text-[11px] text-muted-foreground truncate flex-1">
                          Huidige thumbnail actief
                        </span>
                        <button
                          type="button"
                          onClick={() => setERemoveThumb(true)}
                          className="text-[11px] text-red-500 hover:underline font-medium shrink-0"
                        >
                          Verwijder
                        </button>
                      </div>
                    )}
                    {eRemoveThumb && !eThumb && (
                      <div className="mt-2 flex items-center justify-between text-[11px] text-amber-600 bg-amber-500/10 border border-amber-500/20 rounded-md px-2.5 py-1.5">
                        <span>Thumbnail wordt verwijderd bij opslaan.</span>
                        <button
                          type="button"
                          onClick={() => setERemoveThumb(false)}
                          className="underline font-semibold"
                        >
                          Herstellen
                        </button>
                      </div>
                    )}
                    <p className="text-[11px] text-muted-foreground mt-1">
                      {editingEventId
                        ? "Laat leeg om de huidige thumbnail te behouden. Wordt gebruikt op /Agenda, bij delen en als standaard achtergrond als er geen aparte achtergrondafbeelding is."
                        : "Wordt getoond op /Agenda, bij sociale media delen en als achtergrondfoto indien geen aparte achtergrondafbeelding is gekozen."}
                    </p>
                  </div>

                  <div>
                    <label className="text-sm font-medium mb-1 block">
                      Achtergrondafbeelding (optioneel, detailpagina)
                    </label>
                    <Input
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0] || null;
                        setEBgImage(file);
                        if (file) setERemoveBg(false);
                      }}
                    />
                    {editingEventId && eExistingBgUrl && !eRemoveBg && !eBgImage && (
                      <div className="mt-2 flex items-center gap-2 p-2 rounded-lg bg-muted/40 border border-border">
                        <img
                          src={eExistingBgUrl}
                          alt="Huidige achtergrondafbeelding"
                          className="w-12 h-9 rounded object-cover shrink-0 border border-border"
                        />
                        <span className="text-[11px] text-muted-foreground truncate flex-1">
                          Aparte achtergrond actief
                        </span>
                        <button
                          type="button"
                          onClick={() => setERemoveBg(true)}
                          className="text-[11px] text-red-500 hover:underline font-medium shrink-0"
                        >
                          Verwijder
                        </button>
                      </div>
                    )}
                    {eRemoveBg && !eBgImage && (
                      <div className="mt-2 flex items-center justify-between text-[11px] text-amber-600 bg-amber-500/10 border border-amber-500/20 rounded-md px-2.5 py-1.5">
                        <span>Achtergrondafbeelding wordt verwijderd (valt terug op thumbnail).</span>
                        <button
                          type="button"
                          onClick={() => setERemoveBg(false)}
                          className="underline font-semibold"
                        >
                          Herstellen
                        </button>
                      </div>
                    )}
                    <p className="text-[11px] text-muted-foreground mt-1">
                      Optioneel: wordt getoond als banner bovenaan de detailpagina. Is er geen achtergrondafbeelding geüpload? Dan gebruikt de detailpagina automatisch de thumbnail.
                    </p>
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-4 p-3 bg-muted/40 rounded-xl border border-border">
                  <div>
                    <label className="text-xs font-semibold mb-1 block text-foreground">
                      Toegangsprijs Niet-leden (€)
                    </label>
                    <Input
                      type="number"
                      step="0.50"
                      min="0"
                      value={eNonMemberPrice}
                      onChange={(e) => setENonMemberPrice(e.target.value)}
                      placeholder="0.00 (gratis)"
                    />
                    <p className="text-[10px] text-muted-foreground mt-1">
                      0.00 = gratis. &gt; 0 = betaling via Stripe Checkout (geen cashback voor niet-leden).
                    </p>
                  </div>

                  <div>
                    <label className="text-xs font-semibold mb-1 block text-foreground">
                      Locatie Vrijgave
                    </label>
                    <label className="flex items-start text-xs gap-2 cursor-pointer mt-2 text-foreground/90">
                      <input
                        type="checkbox"
                        checked={eLocationHiddenUntil12h}
                        onChange={(e) => setELocationHiddenUntil12h(e.target.checked)}
                        className="rounded border-border text-accent focus:ring-accent mt-0.5"
                      />
                      <span>
                        Houd adres geheim tot 12 uur na aanmelding of uiterlijk 12 uur voor aanvang
                      </span>
                    </label>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold mb-1 block text-foreground">
                    Ticket instructies / Notities
                  </label>
                  <Input
                    value={eTicketNotes}
                    onChange={(e) => setETicketNotes(e.target.value)}
                    placeholder="Bijv. Zaal open om 19:00. Toon uw QR-code bij de balie."
                  />
                  <p className="text-[10px] text-muted-foreground mt-1">
                    Wordt vermeld in de e-mail met het QR-ticket.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-6 py-2">
                  <label className="flex items-center text-sm gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ePublic}
                      onChange={(e) => setEPublic(e.target.checked)}
                      className="rounded border-border text-accent focus:ring-accent"
                    />{" "}
                    Publiek toegankelijk (voor iedereen zichtbaar)
                  </label>
                  <label className="flex items-center text-sm gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ePublish}
                      onChange={(e) => setEPublish(e.target.checked)}
                      className="rounded border-border text-accent focus:ring-accent"
                    />{" "}
                    Direct publiceren
                  </label>
                  <label className="flex items-center text-sm gap-2 cursor-pointer font-medium text-indigo-700 dark:text-indigo-300">
                    <input
                      type="checkbox"
                      checked={eShareWithPartners}
                      onChange={(e) => setEShareWithPartners(e.target.checked)}
                      className="rounded border-border text-indigo-600 focus:ring-indigo-500"
                    />{" "}
                    Toon bij partnerpartijen (gezamenlijke agenda & ticketscanner)
                  </label>
                </div>

                <div className="flex gap-3 pt-2">
                  <Button type="submit" className="flex-1">
                    <Upload className="w-4 h-4 mr-2" />
                    {editingEventId ? "Wijzigingen Opslaan" : "Evenement Opslaan"}
                  </Button>
                  {editingEventId && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={cancelEditEvent}
                    >
                      Annuleren
                    </Button>
                  )}
                </div>
              </form>
            </div>

            <div className="lg:col-span-5 bg-card rounded-xl border border-border p-6 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-2xl font-display mb-1">Evenementen Beheer ({events.length})</h2>
                  <p className="text-xs text-muted-foreground">
                    Overzicht van alle geplande en gedeelde partnerbijeenkomsten.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleSyncPartners}
                  disabled={syncingPartners || !federationStatus?.configured}
                  className="text-xs h-8 shrink-0"
                  title={
                    federationStatus?.configured
                      ? "Haal gedeelde evenementen op bij verbonden partnerpartijen"
                      : "Stel PARTNER_SITE_URLS en PARTNER_FEDERATION_SECRET in via .env"
                  }
                >
                  <RotateCcw className={`w-3.5 h-3.5 mr-1.5 ${syncingPartners ? "animate-spin" : ""}`} />
                  Synchroniseer partner-evenementen
                </Button>
              </div>

              {federationStatus && (
                <div className="mb-5 p-3 rounded-lg bg-muted/40 border border-border/70 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold flex items-center gap-1.5 text-foreground">
                      <Globe className="w-3.5 h-3.5 text-indigo-500" />
                      Partnerkoppeling ({federationStatus.ownSite.siteId})
                    </span>
                    {federationStatus.configured ? (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 font-semibold text-[10px]">
                        {federationStatus.partners.length} partner(s) gekoppeld
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 font-semibold text-[10px]">
                        Niet geconfigureerd in .env
                      </span>
                    )}
                  </div>
                  {federationStatus.partners.length > 0 ? (
                    <div className="space-y-1 text-[11px] text-muted-foreground">
                      {federationStatus.partners.map((p) => (
                        <div key={p.baseUrl} className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-foreground/85">{p.siteName} ({p.baseUrl})</span>
                          <span className={p.lastStatus === "error" ? "text-red-500" : "text-emerald-600"}>
                            {p.lastStatus === "ok"
                              ? `${p.eventCount} evenement(en)`
                              : p.lastStatus === "error"
                              ? "Sync fout"
                              : "Wacht op sync"}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      Vul <code>PARTNER_SITE_URLS</code> en <code>PARTNER_FEDERATION_SECRET</code> in uw <code>.env</code> om automatisch evenementen en tickets uit te wisselen.
                    </p>
                  )}
                </div>
              )}

              <div className="space-y-4">
                {events.length === 0 && (
                  <div className="text-sm text-muted-foreground italic py-8 text-center">
                    Nog geen evenementen aangemaakt.
                  </div>
                )}
                {events.map((e) => (
                  <div
                    key={e.id}
                    className={`p-4 border rounded-lg transition-colors ${
                      editingEventId === e.id
                        ? "border-accent bg-accent/5 ring-1 ring-accent"
                        : "border-border/60 bg-background/60 hover:bg-background"
                    }`}
                  >
                    <div className="flex justify-between items-start mb-2 gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-sm leading-snug">{e.title}</div>
                        <div className="text-xs text-muted-foreground mt-1">
                          {e.date} | {e.startTime} - {e.endTime}
                        </div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          Locatie: {e.address || party.mapCenterName || party.municipalityName}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                          <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-accent/15 text-accent font-semibold">
                            {e.isPublic ? "Publiek" : "Alleen leden"}
                          </span>
                          {e.isPartnerEvent && e.partnerSource?.siteName ? (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold">
                              Partner: {e.partnerSource.siteName}
                            </span>
                          ) : e.shareWithPartners ? (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold">
                              Gedeeld met partners
                            </span>
                          ) : null}
                          {e.nonMemberPrice && Number(e.nonMemberPrice) > 0 ? (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 font-semibold">
                              Niet-leden: €{Number(e.nonMemberPrice).toFixed(2)}
                            </span>
                          ) : (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-muted text-muted-foreground font-semibold">
                              Gratis
                            </span>
                          )}
                          {e.locationHiddenUntil12h !== false && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-600 font-semibold" title="Locatie wordt 12u na aanmelden of 12u voor aanvang vrijgegeven">
                              12u Privacy
                            </span>
                          )}
                          {e.isCancelled && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-red-500/15 text-red-500 font-semibold">
                              Gecanceld
                            </span>
                          )}
                          {!e.isPublished && (
                            <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-muted text-muted-foreground font-semibold">
                              Concept
                            </span>
                          )}
                        </div>
                        {e.shortDescription && (
                          <p className="text-xs text-muted-foreground line-clamp-2 mt-2">
                            {e.shortDescription}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <a
                          href={`/agenda/${e.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center justify-center h-8 w-8 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                          title="Bekijk evenementpagina"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                        {!e.isPartnerEvent ? (
                          <>
                            <Button
                              variant={editingEventId === e.id ? "default" : "outline"}
                              size="sm"
                              onClick={() => startEditEvent(e)}
                              className="h-8 w-8 p-0"
                              title="Evenement bewerken"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => toggleEventField(e.id, "isPublished", !e.isPublished)}
                              className="text-xs h-8 px-2"
                              title={e.isPublished ? "Depubliceer" : "Publiceer"}
                            >
                              {e.isPublished ? "Depubliceer" : "Publiceer"}
                            </Button>
                            <Button
                              variant={e.isCancelled ? "secondary" : "destructive"}
                              size="sm"
                              onClick={() => toggleEventField(e.id, "isCancelled", !e.isCancelled)}
                              className="text-xs h-8 px-2"
                              title={e.isCancelled ? "Herstel" : "Cancel"}
                            >
                              {e.isCancelled ? "Herstel" : "Cancel"}
                            </Button>
                            <Button
                              variant="destructive"
                              size="sm"
                              onClick={() => deleteEvent(e.id)}
                              className="h-8 w-8 p-0"
                              title="Verwijderen"
                            >
                              <X className="w-4 h-4" />
                            </Button>
                          </>
                        ) : (
                          <span className="text-[10px] text-muted-foreground px-2 py-1 rounded bg-muted/60 border border-border/50">
                            Alleen-lezen
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 pt-3 border-t border-border/60">
                      <div className="flex items-center gap-2 mb-2">
                        <Button
                          variant={(!activeAttendeeTab[e.id] || activeAttendeeTab[e.id] === "attendees") ? "secondary" : "ghost"}
                          size="sm"
                          onClick={() => {
                            setActiveAttendeeTab((prev) => ({ ...prev, [e.id]: "attendees" }));
                            fetchAttendees(e.id);
                          }}
                          className="flex-1 text-xs h-7"
                        >
                          <Ticket className="w-3 h-3 mr-1.5" />
                          Aanmeldingen ({e.attendeesCount ?? e.attendees?.length ?? 0})
                        </Button>
                        <Button
                          variant={activeAttendeeTab[e.id] === "cancellations" ? "secondary" : "ghost"}
                          size="sm"
                          onClick={() => {
                            setActiveAttendeeTab((prev) => ({ ...prev, [e.id]: "cancellations" }));
                            fetchCancellations(e.id);
                          }}
                          className="flex-1 text-xs h-7 text-amber-600 hover:text-amber-700"
                        >
                          <UserX className="w-3 h-3 mr-1.5" />
                          Afmeldingen
                        </Button>
                      </div>

                      {/* Weergave actieve tickets/aanmeldingen */}
                      {(!activeAttendeeTab[e.id] || activeAttendeeTab[e.id] === "attendees") && attendeesMap[e.id] && (
                        <div className="mt-2 space-y-2 text-xs">
                          {attendeesMap[e.id].length === 0 && (
                            <p className="text-muted-foreground italic py-1">Nog geen actieve aanmeldingen voor deze bijeenkomst.</p>
                          )}
                          {attendeesMap[e.id].map((a: EventAttendee) => {
                            const isAccepted = a.checkInStatus === "accepted" || a.checkedIn;
                            const isRejected = a.checkInStatus === "rejected";

                            return (
                              <div
                                key={a.id}
                                className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                                  isAccepted
                                    ? "bg-emerald-500/10 border-emerald-500/30"
                                    : isRejected
                                    ? "bg-destructive/10 border-destructive/30"
                                    : "bg-muted/40 border-border/60"
                                }`}
                              >
                                <div className="space-y-1 min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-bold text-foreground text-sm">{a.fullName}</span>
                                    {a.isMember ? (
                                      <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-600 font-semibold text-[10px]">
                                        Lid
                                      </span>
                                    ) : (
                                      <span className="px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-600 font-semibold text-[10px]">
                                        Gast
                                      </span>
                                    )}
                                    {a.isPartnerTicket && a.originSiteName && (
                                      <span className="px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-600 font-semibold text-[10px]">
                                        Via {a.originSiteName}
                                      </span>
                                    )}
                                    {a.paid && (
                                      <span className="px-1.5 py-0.2 rounded bg-accent/15 text-accent font-semibold text-[10px]">
                                        Betaald (€{a.price || 0})
                                      </span>
                                    )}

                                    {/* STATUS BADGE */}
                                    {isAccepted ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500 text-white font-bold text-[10px]">
                                        <Check className="w-3 h-3" />
                                        Geaccepteerd
                                      </span>
                                    ) : isRejected ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-destructive text-white font-bold text-[10px]">
                                        <X className="w-3 h-3" />
                                        Geweigerd
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground font-semibold text-[10px] border border-border">
                                        Nog niet gecheckt
                                      </span>
                                    )}
                                  </div>

                                  <div className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
                                    <span>{a.email}</span>
                                    {a.phone && <span>Tel: {a.phone}</span>}
                                    {a.ticketCode && (
                                      <span className="font-mono text-foreground font-semibold flex items-center gap-1">
                                        <QrCode className="w-3 h-3 text-accent" />
                                        #{a.ticketCode}
                                      </span>
                                    )}
                                  </div>

                                  {/* SCAN / CONTROLE DETAILS */}
                                  {(isAccepted || isRejected) && (
                                    <div className="text-[10px] pt-1 border-t border-border/40 text-muted-foreground flex flex-wrap items-center gap-x-2">
                                      {a.checkedInAt && (
                                        <span>
                                          Tijd: {new Date(a.checkedInAt).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" })} ({new Date(a.checkedInAt).toLocaleDateString("nl-NL")})
                                        </span>
                                      )}
                                      {a.scannedBy?.name && (
                                        <span>
                                          • Door: <strong className="text-foreground">{a.scannedBy.name}</strong> ({a.scannedBy.role})
                                        </span>
                                      )}
                                      {isRejected && a.rejectionReason && (
                                        <span className="text-destructive font-semibold">
                                          • Reden: {a.rejectionReason}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>

                                <div className="shrink-0 flex flex-wrap items-center gap-1.5 self-end sm:self-center">
                                  {a.ticketCode && (
                                    <>
                                      {!isAccepted && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => checkInTicket(a.ticketCode!, e.id, "accepted")}
                                          className="h-7 text-[11px] px-2.5 border-emerald-500/50 text-emerald-600 hover:bg-emerald-500/15 font-semibold"
                                        >
                                          <Check className="w-3 h-3 mr-1" />
                                          {isRejected ? "Alsnog Toelaten" : "Accepteren"}
                                        </Button>
                                      )}

                                      {!isRejected && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => {
                                            const reason = prompt("Optionele reden van weigering:", "Niet voldaan aan voorwaarden");
                                            if (reason !== null) {
                                              checkInTicket(a.ticketCode!, e.id, "rejected", reason || undefined);
                                            }
                                          }}
                                          className="h-7 text-[11px] px-2 border-destructive/40 text-destructive hover:bg-destructive/10"
                                        >
                                          <X className="w-3 h-3 mr-1" />
                                          Weigeren
                                        </Button>
                                      )}

                                      {(isAccepted || isRejected) && (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          onClick={() => checkInTicket(a.ticketCode!, e.id, "reset")}
                                          className="h-7 text-[10px] px-2 text-muted-foreground hover:text-foreground"
                                          title="Reset status naar onbeslist"
                                        >
                                          <RotateCcw className="w-3 h-3 mr-1" />
                                          Reset
                                        </Button>
                                      )}
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Weergave afmeldingen & redenen */}
                      {activeAttendeeTab[e.id] === "cancellations" && (
                        <div className="mt-2 space-y-2 text-xs">
                          {(!cancellationsMap[e.id] || cancellationsMap[e.id].length === 0) ? (
                            <p className="text-muted-foreground italic py-1">Geen afmeldingen geregistreerd voor dit evenement.</p>
                          ) : (
                            cancellationsMap[e.id].map((c) => (
                              <div
                                key={c.id}
                                className="p-2.5 bg-amber-500/5 rounded-lg border border-amber-500/20 space-y-1"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 font-medium text-foreground">
                                    <span>{c.fullName || "Deelnemer"}</span>
                                    {c.ticketCode && (
                                      <span className="font-mono text-[10px] text-muted-foreground">
                                        #{c.ticketCode}
                                      </span>
                                    )}
                                    {c.isMember ? (
                                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/10 text-emerald-600 font-semibold">
                                        Lid
                                      </span>
                                    ) : (
                                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-sky-500/10 text-sky-600 font-semibold">
                                        Gast
                                      </span>
                                    )}
                                  </div>
                                  <span className="text-[10px] text-muted-foreground">
                                    {c.hoursBeforeEvent !== undefined ? `${c.hoursBeforeEvent}u vooraf` : ""}
                                  </span>
                                </div>
                                <div className="p-1.5 rounded bg-background/80 border border-border/50 text-[11px] text-foreground">
                                  <span className="text-muted-foreground font-medium mr-1">Reden:</span>
                                  {c.reason || "Geen toelichting opgegeven"}
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </TabsContent>

        {/* CONTACTBERICHTEN BEHEER */}
        <TabsContent value="messages">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Linker kolom: Detailweergave van het aangeklikte bericht */}
            <div className="lg:col-span-7 space-y-6">
              {selectedMsg ? (
                <div className="bg-card rounded-2xl border border-border p-6 shadow-sm space-y-6">
                  {/* Top Bar: Subject & Status */}
                  <div className="border-b border-border/80 pb-5">
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
                      <span className="text-xs uppercase tracking-wider text-accent font-semibold flex items-center gap-1.5">
                        <MessageSquare className="w-3.5 h-3.5" />
                        Contactbericht
                      </span>
                      <span className="text-xs text-muted-foreground flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        Ontvangen: {formatMessageDate(selectedMsg.createdAt)}
                      </span>
                    </div>
                    <h2 className="text-2xl md:text-3xl font-display text-foreground leading-tight">
                      {selectedMsg.subject || "Geen onderwerp opgegeven"}
                    </h2>
                  </div>

                  {/* Status Banner met toggle knop */}
                  <div
                    className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all ${
                      selectedMsg.status === "moet nog beantwoord worden"
                        ? "bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200"
                        : "bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-200"
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2 font-semibold text-sm">
                        {selectedMsg.status === "moet nog beantwoord worden" ? (
                          <>
                            <span className="relative flex h-2.5 w-2.5">
                              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
                              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-500"></span>
                            </span>
                            <span>Status: Moet nog beantwoord worden</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                            <span>Status: Afgehandeld</span>
                          </>
                        )}
                      </div>
                      <p className="text-xs opacity-80 mt-1">
                        {selectedMsg.status === "moet nog beantwoord worden"
                          ? "Dit bericht wacht nog op een reactie of actie vanuit de fractie."
                          : `Afgehandeld${
                              selectedMsg.handledAt ? ` op ${formatMessageDate(selectedMsg.handledAt)}` : ""
                            }${selectedMsg.handledBy ? ` door ${selectedMsg.handledBy}` : ""}.`}
                      </p>
                    </div>

                    <div className="shrink-0">
                      {selectedMsg.status === "moet nog beantwoord worden" ? (
                        <Button
                          onClick={() => updateMessageStatus(selectedMsg.id, "afgehandeld")}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs h-9 px-4 rounded-lg shadow-sm w-full sm:w-auto"
                        >
                          <Check className="w-4 h-4 mr-1.5" />
                          Zet op Afgehandeld
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          onClick={() => updateMessageStatus(selectedMsg.id, "moet nog beantwoord worden")}
                          className="border-amber-500/50 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10 font-medium text-xs h-9 px-3.5 rounded-lg w-full sm:w-auto"
                        >
                          <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                          Terug naar 'Moet nog beantwoord worden'
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Afzender gegevens kaart */}
                  <div className="grid sm:grid-cols-3 gap-3 p-4 rounded-xl bg-muted/40 border border-border/80">
                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium mb-0.5">
                        Afzender
                      </div>
                      <div className="text-sm font-semibold text-foreground truncate">
                        {selectedMsg.name}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium mb-0.5">
                        E-mailadres
                      </div>
                      {selectedMsg.email ? (
                        <a
                          href={`mailto:${selectedMsg.email}?subject=${encodeURIComponent(
                            `Re: ${selectedMsg.subject || `Uw bericht aan ${party.partyName}`}`
                          )}`}
                          className="text-sm text-accent hover:underline flex items-center gap-1 font-medium truncate"
                          title="Klik om e-mail te sturen"
                        >
                          <Mail className="w-3.5 h-3.5 shrink-0 text-accent" />
                          <span className="truncate">{selectedMsg.email}</span>
                        </a>
                      ) : (
                        <span className="text-sm text-muted-foreground">Niet opgegeven</span>
                      )}
                    </div>

                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium mb-0.5">
                        Telefoonnummer
                      </div>
                      {selectedMsg.phone ? (
                        <a
                          href={`tel:${selectedMsg.phone}`}
                          className="text-sm text-foreground hover:text-accent hover:underline flex items-center gap-1 font-medium truncate"
                          title="Klik om te bellen"
                        >
                          <Phone className="w-3.5 h-3.5 shrink-0 text-accent" />
                          <span className="truncate">{selectedMsg.phone}</span>
                        </a>
                      ) : (
                        <span className="text-xs text-muted-foreground italic">Niet opgegeven</span>
                      )}
                    </div>
                  </div>

                  {/* Bericht inhoud */}
                  <div>
                    <div className="text-xs uppercase tracking-wider text-muted-foreground font-semibold mb-2">
                      Bericht van inwoner
                    </div>
                    <div className="bg-muted/20 border border-border/70 rounded-xl p-5 text-sm md:text-base leading-relaxed whitespace-pre-wrap text-foreground selection:bg-accent/20">
                      {selectedMsg.message}
                    </div>
                  </div>

                  {/* Actieknoppen */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border/70">
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedMsg.email && (
                        <Button
                          variant="default"
                          size="sm"
                          asChild
                          className="bg-primary hover:bg-primary/90 text-xs h-9 px-4 rounded-lg"
                        >
                          <a
                            href={`mailto:${selectedMsg.email}?subject=${encodeURIComponent(
                              `Re: ${selectedMsg.subject || `Uw bericht aan ${party.partyName}`}`
                            )}`}
                          >
                            <Send className="w-3.5 h-3.5 mr-1.5" />
                            Beantwoord via e-mail
                          </a>
                        </Button>
                      )}

                      {selectedMsg.phone && (
                        <Button
                          variant="outline"
                          size="sm"
                          asChild
                          className="text-xs h-9 px-3.5 rounded-lg border-border"
                        >
                          <a href={`tel:${selectedMsg.phone}`}>
                            <Phone className="w-3.5 h-3.5 mr-1.5 text-accent" />
                            Bellen ({selectedMsg.phone})
                          </a>
                        </Button>
                      )}
                    </div>

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => deleteContactMessage(selectedMsg.id)}
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive text-xs h-9 px-3 rounded-lg"
                      title="Verwijder dit bericht permanent"
                    >
                      <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                      Verwijder bericht
                    </Button>
                  </div>

                  {/* Interne Notities */}
                  <div className="pt-4 border-t border-border/70">
                    <div className="flex items-center justify-between mb-2">
                      <label htmlFor="adminNote" className="text-xs uppercase tracking-wider text-muted-foreground font-semibold">
                        Interne notities (voor beheerder / fractie)
                      </label>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => saveAdminNote(selectedMsg.id)}
                        className="h-7 text-xs px-3 border-accent/40 text-accent hover:bg-accent/10"
                      >
                        Notitie opslaan
                      </Button>
                    </div>
                    <Textarea
                      id="adminNote"
                      rows={3}
                      value={adminNoteInput}
                      onChange={(e) => setAdminNoteInput(e.target.value)}
                      placeholder="Bijv. 02-09 telefonisch gesproken met indiener. Vraag doorgestuurd naar fractie."
                      className="text-xs bg-muted/20"
                    />
                    <p className="text-[11px] text-muted-foreground mt-1">
                      Deze notities zijn alleen zichtbaar voor beheerders en niet voor de indiener.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="bg-card rounded-2xl border border-dashed border-border p-12 text-center">
                  <div className="w-14 h-14 rounded-full bg-muted/60 text-muted-foreground flex items-center justify-center mx-auto mb-4">
                    <Inbox className="w-7 h-7" />
                  </div>
                  <h3 className="font-display text-xl mb-1 text-foreground">Geen bericht geselecteerd</h3>
                  <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                    Klik in de lijst aan de rechterkant op een bericht om de inhoud te lezen en de status aan te passen.
                  </p>
                </div>
              )}
            </div>

            {/* Rechter kolom: De lijst met berichten met status erbij */}
            <div className="lg:col-span-5 space-y-4">
              <div className="bg-card rounded-2xl border border-border p-5 shadow-sm space-y-4">
                {/* Header lijst */}
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="font-display text-xl text-foreground flex items-center gap-2">
                      <span>Ingekomen berichten</span>
                      <span className="text-xs font-sans font-normal text-muted-foreground">
                        ({filteredMessages.length})
                      </span>
                    </h2>
                  </div>

                  {unansweredCount > 0 ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                      {unansweredCount} onbeantwoord
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
                      <Check className="w-3 h-3" />
                      Alles afgehandeld
                    </span>
                  )}
                </div>

                {/* Zoekveld */}
                <div className="relative">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={messageSearch}
                    onChange={(e) => setMessageSearch(e.target.value)}
                    placeholder="Zoek op naam, e-mail of tekst..."
                    className="pl-9 pr-8 text-xs h-9 rounded-lg"
                  />
                  {messageSearch && (
                    <button
                      onClick={() => setMessageSearch("")}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground text-xs"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Filter tabs */}
                <div className="flex gap-1.5 p-1 bg-muted/40 rounded-lg border border-border/60 text-xs">
                  <button
                    type="button"
                    onClick={() => setMessageFilter("all")}
                    className={`flex-1 py-1 px-2 rounded-md font-medium transition-all ${
                      messageFilter === "all"
                        ? "bg-card text-foreground shadow-sm font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Alle ({messages.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMessageFilter("moet nog beantwoord worden")}
                    className={`flex-1 py-1 px-2 rounded-md font-medium transition-all ${
                      messageFilter === "moet nog beantwoord worden"
                        ? "bg-card text-amber-700 dark:text-amber-400 shadow-sm font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Open ({unansweredCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMessageFilter("afgehandeld")}
                    className={`flex-1 py-1 px-2 rounded-md font-medium transition-all ${
                      messageFilter === "afgehandeld"
                        ? "bg-card text-emerald-700 dark:text-emerald-400 shadow-sm font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Afgehandeld ({messages.length - unansweredCount})
                  </button>
                </div>

                {/* Lijst weergave */}
                <div className="space-y-2.5 max-h-[620px] overflow-y-auto pr-1">
                  {filteredMessages.length === 0 ? (
                    <div className="text-center py-10 px-4 text-xs text-muted-foreground border border-dashed border-border/80 rounded-xl">
                      {messageSearch || messageFilter !== "all"
                        ? "Geen berichten gevonden voor de huidige selectie."
                        : "Er zijn nog geen contactberichten binnengekomen."}
                    </div>
                  ) : (
                    filteredMessages.map((m) => {
                      const isSelected = selectedMessageId === m.id;
                      const isPending = m.status === "moet nog beantwoord worden";

                      return (
                        <div
                          key={m.id}
                          onClick={() => setSelectedMessageId(m.id)}
                          className={`p-3.5 rounded-xl border text-left cursor-pointer transition-all duration-150 relative ${
                            isSelected
                              ? "bg-accent/10 border-accent shadow-sm ring-1 ring-accent"
                              : "bg-background/60 hover:bg-muted/40 border-border/70"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2 mb-1">
                            <div className="font-semibold text-xs text-foreground truncate">
                              {m.name}
                            </div>
                            <span className="text-[10px] text-muted-foreground shrink-0">
                              {formatMessageDate(m.createdAt).split(",")[0]}
                            </span>
                          </div>

                          <div className="text-xs font-medium text-foreground/90 truncate mb-1">
                            {m.subject || "Contactbericht"}
                          </div>

                          <p className="text-xs text-muted-foreground line-clamp-2 leading-snug mb-2.5">
                            {m.message}
                          </p>

                          {/* Status Badge */}
                          <div className="flex items-center justify-between pt-2 border-t border-border/40 text-[11px]">
                            {isPending ? (
                              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full font-medium bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                                Moet nog beantwoord worden
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
                                <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                Afgehandeld
                              </span>
                            )}

                            <span className="text-[10px] text-accent font-medium hover:underline">
                              {isSelected ? "Geopend" : "Bekijk →"}
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
        </TabsContent>

        {/* FAQ BEHEER */}
        <TabsContent value="faqs">
          <FaqManager token={token} />
        </TabsContent>

        {/* SPEERPUNTEN BEHEER */}
        <TabsContent value="speerpunten">
          <SpeerpuntenManager token={token} />
        </TabsContent>

        {/* WIJKEN & KERNEN BEHEER */}
        <TabsContent value="wijken">
          <WijkManager token={token} />
        </TabsContent>

        {/* VACATURES & AANMELDINGEN */}
        <TabsContent value="vacatures">
          <VacancyManager />
        </TabsContent>

        {/* EXCLUSIEVE DOCUMENTEN VOOR LEDEN */}
        <TabsContent value="documents">
          <DocumentManager token={token} currentUser={user} />
        </TabsContent>

        {/* BELAFSPRAKEN OVERZICHT & RAADSLEDEN KOPPELING */}
        <TabsContent value="belafspraken">
          <BelafsprakenManager token={token || effectiveToken} headers={headers} />
        </TabsContent>

        {/* STEMGEDRAG & MOTIES BEHEER */}
        <TabsContent value="stemgedrag">
          <StemgedragManager token={token} />
        </TabsContent>

        {/* FRACTIE PEILINGEN & STELLINGEN (PWA TINDER-STYLE) */}
        <TabsContent value="stellingen">
          <StellingenManager token={token} />
        </TabsContent>

        {/* NIEUWSBRIEF & MAILINGS */}
        {features.newsletter && (
          <TabsContent value="newsletter">
            <NewsletterManager token={token || effectiveToken} />
          </TabsContent>
        )}

        {/* RAADSARCHIEF AUDIT & GEBRUIKSLOGS */}
        {features.councilAuditLogs && (
          <TabsContent value="council-audit">
            <CouncilAuditManager />
          </TabsContent>
        )}

        {/* PROVINCIE OVERIJSSEL NOTUBIZ SCRAPER & EXPORT */}
        <TabsContent value="overijssel-notubiz">
          <OverijsselNotubizManager token={token || effectiveToken} />
        </TabsContent>

        {/* WATERSCHAP DRENTS OVERIJSSELSE DELTA SCRAPER */}
        <TabsContent value="waterschap">
          <WaterschapManager token={token || effectiveToken} />
        </TabsContent>

        {/* BEZOEKERS LAADTIJDEN & DIAGNOSTIEK */}
        <TabsContent value="performance">
          <PerformanceLogsManager />
        </TabsContent>

        {/* BEREIK & KIJKCIJFERS (AVG-PROOF VIDEO'S & ARTIKELEN) */}
        <TabsContent value="content-analytics">
          <ContentAnalyticsManager token={token || effectiveToken} />
        </TabsContent>

        {/* INLOGPAGINA (/LOGIN) AFBEELDINGEN, VOORDELEN & CARROUSEL BEHEER */}
        <TabsContent value="login-beheer">
          <LoginBenefitsManager token={token || effectiveToken} headers={headers} />
        </TabsContent>

        {/* SSO & DATAPRODUCT EXPORTS */}
        {features.ssoDataproducts && (
          <TabsContent value="sso-analytics">
            <SsoAnalyticsManager token={token || effectiveToken} />
          </TabsContent>
        )}

        {/* PARTIJ-INSTELLINGEN (HUISSTIJL, IBAN, STRIPE, SMTP, BUURTKAART & NOTUBIZ) */}
        <TabsContent value="party-settings">
          <PartySettingsManager token={token || effectiveToken} />
        </TabsContent>

        {/* SYSTEEM, CACHE & GITHUB UPDATES */}
        <TabsContent value="system">
          <SystemManager token={token} />
        </TabsContent>
      </Tabs>

      {/* Ticket Scanner Modal */}
      <TicketScannerModal
        open={isTicketScannerOpen}
        onOpenChange={setIsTicketScannerOpen}
        token={token}
      />

      {/* Handmatig Wachtwoord Resetten Modal */}
      <Dialog
        open={Boolean(resetPwUser)}
        onOpenChange={(open) => {
          if (!open && !resetPwSaving) closeResetPasswordDialog();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-accent" />
              <span>Wachtwoord handmatig resetten</span>
            </DialogTitle>
            <DialogDescription>
              Stel een nieuw wachtwoord in voor{" "}
              <span className="font-semibold text-foreground">
                {resetPwUser?.salutation ? `${resetPwUser.salutation} ` : ""}
                {resetPwUser?.fullName || resetPwUser?.username}
              </span>{" "}
              ({resetPwUser?.username}). Eventuele tijdelijke inlogblokkades worden hiermee ook opgeheven.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleResetUserPassword} className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="admin-reset-pw-input" className="text-xs font-semibold text-foreground">
                  Nieuw wachtwoord (minimaal 12 tekens)
                </label>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={generateRandomTempPassword}
                  >
                    Genereer
                  </Button>
                  {resetPwValue && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={copyTempPassword}
                    >
                      <Copy className="w-3.5 h-3.5 mr-1" />
                      Kopieer
                    </Button>
                  )}
                </div>
              </div>
              <div className="relative">
                <Input
                  id="admin-reset-pw-input"
                  type={resetPwShow ? "text" : "password"}
                  autoComplete="new-password"
                  value={resetPwValue}
                  onChange={(e) => setResetPwValue(e.target.value)}
                  placeholder="Voer nieuw wachtwoord in..."
                  className="pr-10"
                  required
                  minLength={6}
                  maxLength={128}
                />
                <button
                  type="button"
                  onClick={() => setResetPwShow((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label={resetPwShow ? "Wachtwoord verbergen" : "Wachtwoord tonen"}
                >
                  {resetPwShow ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="admin-reset-pw-confirm" className="text-xs font-semibold text-foreground">
                Bevestig nieuw wachtwoord
              </label>
              <Input
                id="admin-reset-pw-confirm"
                type={resetPwShow ? "text" : "password"}
                autoComplete="new-password"
                value={resetPwConfirm}
                onChange={(e) => setResetPwConfirm(e.target.value)}
                placeholder="Herhaal nieuw wachtwoord..."
                required
                minLength={6}
                maxLength={128}
              />
              {resetPwConfirm && resetPwValue !== resetPwConfirm && (
                <p className="text-xs text-destructive">De ingevoerde wachtwoorden komen niet overeen.</p>
              )}
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={resetPwSaving}
                onClick={closeResetPasswordDialog}
              >
                Annuleren
              </Button>
              <Button
                type="submit"
                disabled={resetPwSaving || resetPwValue.trim().length < 6 || resetPwValue !== resetPwConfirm}
              >
                {resetPwSaving ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Opslaan...
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4 mr-2" />
                    Wachtwoord opslaan
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Eigen 2FA (Google Authenticator) beheer dialoog */}
      <Dialog open={isTwoFactorDialogOpen} onOpenChange={setIsTwoFactorDialogOpen}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <TwoFactorSettingsCard embedded />
        </DialogContent>
      </Dialog>

      {/* Beheerdersdialoog: 2FA noodreset voor gebruiker */}
      <Dialog open={reset2faUser !== null} onOpenChange={(open) => !open && !reset2faSaving && setReset2faUser(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-amber-500" />
              Tweestapsverificatie resetten
            </DialogTitle>
            <DialogDescription>
              Weet u zeker dat u Google Authenticator (2FA) wilt uitschakelen voor{" "}
              <span className="font-semibold text-foreground">
                {reset2faUser?.fullName || reset2faUser?.username}
              </span>
              ? Deze gebruiker kan daarna weer met alleen wachtwoord inloggen en desgewenst opnieuw 2FA instellen.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={reset2faSaving}
              onClick={() => setReset2faUser(null)}
            >
              Annuleren
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={reset2faSaving}
              onClick={handleConfirmResetUser2FA}
            >
              {reset2faSaving ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Resetten...
                </>
              ) : (
                "2FA resetten"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
