import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useParams, Link, useLocation } from "react-router-dom";
import {
  ArrowLeft,
  Calendar,
  Share2,
  MapPin,
  Tag,
  Clock,
  Volume2,
  Play,
  Pause,
  Square,
  ArrowRight,
  Headphones,
  Eye,
  Video,
  Settings,
  Radio,
  ExternalLink,
  BarChart3,
  TrendingUp,
  CheckCircle2,
  Sparkles,
  RefreshCw,
  BookOpen,
  Lock,
  UserPlus,
  LogIn,
  Flag,
  Send,
  FileText,
  Download,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { NewsItem, NewsMediaStats, NewsSourceDocument, getArticleSourceDocuments } from "@/data/news";
import { DEFAULT_FRACTIELEDEN } from "@/data/fractieleden";
import { useAuth } from "@/context/AuthContext";
import { ShareDialog } from "@/components/ShareDialog";
import { InteractiveArticleRenderer } from "@/components/InteractiveArticleRenderer";
import { ChromecastButton } from "@/components/ChromecastButton";
import { BestuurDocumentViewer } from "@/components/BestuurDocumentViewer";
import { getSafeDocumentUrl } from "@/lib/documentUrl";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { hoofdstukken, Hoofdstuk, Standpunt } from "@/data/partijprogramma";
import { FormattedMathText } from "@/utils/mathRenderer";
import {
  buildArticleSpeechNarration,
  extractEmbeddedInteractiveArticleSrc,
  extractReadableSpeechFromHtml,
} from "@/utils/articleSpeech";
import {
  startArticleEngagementTracker,
  createVideoEngagementController,
  type VideoEngagementController,
} from "@/lib/contentTracker";
import { GooglePreferredSourceCard } from "@/components/GooglePreferredSourceCard";
import { AntiSpamCaptcha, AntiSpamHoneypot } from "@/components/AntiSpamCaptcha";
import { fetchWithAuth, safeJson } from "@/lib/api";
import { buildCanonicalUrl, stripHtmlForMeta, updateClientSeoHead } from "@/lib/seoHead";
import { useFeatureFlags } from "@/lib/featureFlags";
import { usePartySettings } from "@/context/PartySettingsContext";

export default function NieuwsDetail() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const { user, isAuthenticated } = useAuth();
  const { settings: party } = usePartySettings();
  const features = useFeatureFlags();
  const [article, setArticle] = useState<NewsItem | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [notFound, setNotFound] = useState<boolean>(false);
  const [shareDialogOpen, setShareDialogOpen] = useState<boolean>(false);
  const [activeSourceDoc, setActiveSourceDoc] = useState<NewsSourceDocument | null>(null);
  const [isGooglePrefVisible, setIsGooglePrefVisible] = useState<boolean>(() => {
    try {
      return (
        localStorage.getItem("osl_google_preferred_source_selected") !== "true" &&
        localStorage.getItem("lvandel_google_preferred_source_selected") !== "true"
      );
    } catch {
      return true;
    }
  });
  const showGooglePref = features.googlePreferredSource && isGooglePrefVisible;

  // Fout melden in artikel state (max 300 tekens + anti-spam)
  const [errorDialogOpen, setErrorDialogOpen] = useState(false);
  const [errorReportText, setErrorReportText] = useState("");
  const [errorReportSending, setErrorReportSending] = useState(false);
  const [errorReportSent, setErrorReportSent] = useState(false);
  const [errorCaptchaToken, setErrorCaptchaToken] = useState<string | null>(null);
  const [errorCaptchaResetKey, setErrorCaptchaResetKey] = useState(0);
  const [errorHoneypot, setErrorHoneypot] = useState("");
  const errorStartedAtRef = useRef(Date.now());

  const handleOpenErrorDialog = () => {
    setErrorReportSent(false);
    setErrorReportText("");
    setErrorHoneypot("");
    errorStartedAtRef.current = Date.now();
    setErrorCaptchaResetKey((k) => k + 1);
    setErrorDialogOpen(true);
  };

  const handleSubmitErrorReport = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = errorReportText.trim();
    if (trimmed.length < 5) {
      toast.error("Omschrijf de fout alstublieft kort (minimaal 5 tekens).");
      return;
    }
    if (trimmed.length > 300) {
      toast.error("Het bericht mag maximaal 300 tekens bevatten.");
      return;
    }
    if (!errorCaptchaToken) {
      toast.error("Bevestig eerst de beveiligingscontrole ('Ik ben geen robot').");
      return;
    }

    setErrorReportSending(true);
    try {
      const res = await fetch("/api/nieuws/report-error", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          articleId: article?.id || id || "",
          articleTitle: article?.title || "",
          message: trimmed,
          captchaToken: errorCaptchaToken,
          website: errorHoneypot,
          formStartedAt: errorStartedAtRef.current,
        }),
      });
      const data = await safeJson(res, {});
      if (!res.ok) {
        setErrorCaptchaResetKey((k) => k + 1);
        throw new Error(data.error || "Kon foutmelding niet verzenden.");
      }

      setErrorReportSent(true);
      setErrorReportText("");
      setErrorHoneypot("");
      toast.success(data.message || "Bedankt! Uw melding is verzonden.");
    } catch (err: any) {
      setErrorCaptchaResetKey((k) => k + 1);
      toast.error(err?.message || "Fout bij verzenden van uw melding.");
    } finally {
      setErrorReportSending(false);
    }
  };

  const isMembersOnly = Boolean(article?.membersOnly || article?.isMembersOnly);

  const hasMemberAccess = useMemo(() => {
    if (!isMembersOnly) return true;
    if (!isAuthenticated || !user) return false;

    // Privileged or staff / board / council roles are always granted access
    const isPrivilegedOrExempt =
      user.role === "admin" ||
      user.role === "superadmin" ||
      user.role === "raadslid" ||
      user.role === "burgerraadslid" ||
      user.role === "bestuur" ||
      user.role === "voorzitter" ||
      user.role === "secretaris" ||
      user.role === "penningmeester" ||
      user.role === "fractielid" ||
      user.billingStatus === "exempt";

    if (isPrivilegedOrExempt) return true;

    // Full members who have paid dues
    return user.billingStatus === "paid" || user.isFullMember === true;
  }, [isMembersOnly, isAuthenticated, user]);

  const hasUnpaidContribution = useMemo(() => {
    if (!isMembersOnly) return false;
    if (!isAuthenticated || !user) return false;
    return !hasMemberAccess;
  }, [isMembersOnly, isAuthenticated, user, hasMemberAccess]);

  // Podcast views state & tracking
  const [podcastViews, setPodcastViews] = useState<number>(0);
  const [hasTrackedPlay, setHasTrackedPlay] = useState<boolean>(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const articleContentRef = useRef<HTMLDivElement | null>(null);

  // Media Retention (ThruPlays: 25%, 50%, 75%, 100%)
  const [mediaStats, setMediaStats] = useState<NewsMediaStats | null>(null);
  const [activeRetentionTab, setActiveRetentionTab] = useState<"podcast" | "video">("podcast");
  const trackedMilestonesRef = useRef<Set<string>>(new Set());
  const mainVideoTrackerRef = useRef<VideoEngagementController | null>(null);

  // Is current viewer an administrator/beheerder?
  const isAdmin = Boolean(
    isAuthenticated &&
      user &&
      (user.role === "admin" ||
        user.role === "voorzitter" ||
        user.role === "secretaris" ||
        user.role === "penningmeester")
  );

  // Strictly 'admin' role only (excludes board roles like voorzitter/secretaris/penningmeester)
  const isStrictAdminRole = Boolean(
    isAuthenticated &&
      user &&
      String(user.role || "").toLowerCase().trim() === "admin"
  );

  // Audio / Speech synthesis state for accessibility
  const [isPlayingSpeech, setIsPlayingSpeech] = useState<boolean>(false);
  const [isPausedSpeech, setIsPausedSpeech] = useState<boolean>(false);
  const [speechSupported, setSpeechSupported] = useState<boolean>(true);
  const [speechRate, setSpeechRate] = useState<number>(1.0);
  const [isDownloadingSpeech, setIsDownloadingSpeech] = useState<boolean>(false);

  // Fractieleden state voor directe raadslidkoppeling
  const [fractieleden, setFractieleden] = useState<any[]>(DEFAULT_FRACTIELEDEN);

  useEffect(() => {
    fetch("/api/fractieleden")
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) {
          setFractieleden(data);
        }
      })
      .catch(() => {});
  }, []);

  // Zoek het specifieke raadslid dat als auteur is ingesteld
  const authorMember = useMemo(() => {
    if (!article) return null;
    if (article.authorId) {
      const found = fractieleden.find((m) => String(m.id) === String(article.authorId));
      if (found) return found;
    }
    const nameToMatch = (article.authorName || article.author || "").trim().toLowerCase();
    if (nameToMatch && nameToMatch !== "redactie" && nameToMatch !== "lijst van andel" && nameToMatch !== "onafhankelijk steenwijkerland") {
      const found = fractieleden.find(
        (m) =>
          m.name.toLowerCase() === nameToMatch ||
          nameToMatch.includes(m.name.toLowerCase()) ||
          m.name.toLowerCase().includes(nameToMatch)
      );
      if (found) return found;
    }
    return null;
  }, [article, fractieleden]);

  // Directe link naar de pagina van het betreffende raadslid
  const authorMemberUrl = useMemo(() => {
    if (authorMember?.id) {
      return `/raadsleden/${authorMember.id}`;
    }
    if (article?.authorId) {
      return `/raadsleden/${article.authorId}`;
    }
    return "/raadsleden";
  }, [authorMember, article]);

  // Gekoppelde standpunten met hoofdstuk- en standpunt-details
  const linkedStandpuntenDetails = useMemo(() => {
    if (!article?.linkedStandpunten || !Array.isArray(article.linkedStandpunten)) return [];
    return article.linkedStandpunten
      .map((ls) => {
        const h = hoofdstukken.find((ch) => Number(ch.nr) === Number(ls.hoofdstukNr));
        const s = h?.standpunten.find((st) => Number(st.nr) === Number(ls.standpuntNr));
        if (!h || !s) return null;
        return {
          hoofdstuk: h,
          standpunt: s,
          type: "bijlage" as const,
        };
      })
      .filter(Boolean) as {
        hoofdstuk: Hoofdstuk;
        standpunt: Standpunt;
        type: "bijlage";
      }[];
  }, [article?.linkedStandpunten]);

  const sourceDocuments = useMemo(() => getArticleSourceDocuments(article), [article]);

  useEffect(() => {
    setLoading(true);
    setNotFound(false);
    setActiveSourceDoc(null);
    fetch(`/api/news/${id}`)
      .then(async (res) => {
        if (!res.ok) {
          setNotFound(true);
          return null;
        }
        return res.json().catch(() => null);
      })
      .then((data: NewsItem | null) => {
        if (data && data.title) {
          setArticle(data);
          const views = Number(data.podcastViews) || 0;
          setPodcastViews(views);
          if (data.mediaStats) {
            setMediaStats(data.mediaStats);
          } else {
            setMediaStats({
              podcast: { starts: views, p25: 0, p50: 0, p75: 0, p100: 0 },
              video: { starts: 0, p25: 0, p50: 0, p75: 0, p100: 0 },
            });
          }

          if (data.videoUrl && !data.podcastAudioUrl && !data.isPodcast) {
            setActiveRetentionTab("video");
          } else {
            setActiveRetentionTab("podcast");
          }

        } else {
          setNotFound(true);
        }
      })
      .catch((err) => {
        console.error(err);
        setNotFound(true);
      })
      .finally(() => setLoading(false));
  }, [id]);

  // Keep article title & SEO metadata synchronized with active party branding
  useEffect(() => {
    if (!article?.title) return;
    const partyLabel =
      party.partyShortName && party.partyShortName.toLowerCase() !== party.partyName.toLowerCase()
        ? `${party.partyName} (${party.partyShortName})`
        : party.partyName;
    const cleanDesc =
      stripHtmlForMeta(article.excerpt || article.description || article.content || "", 160) ||
      `${article.title} — Nieuws en onderzoek van ${partyLabel}.`;
    const rawAuthor = String(article.authorName || article.author || "").trim();
    const safeAuthor =
      !rawAuthor || rawAuthor.toLowerCase().startsWith("tempadmin")
        ? party.partyName
        : rawAuthor;
    updateClientSeoHead(
      {
        title: `${article.title} | ${party.partyName}`,
        description: cleanDesc,
        ogTitle: article.title,
        ogDescription: cleanDesc,
        ogImage: article.thumbnailUrl || article.headerUrl || article.image,
        ogImageAlt: article.title,
        ogType: "article",
        canonicalUrl: buildCanonicalUrl(location.pathname || `/nieuws/${article.slug || article.id}`, party),
        author: safeAuthor,
        publishedTime: article.createdAt || article.date,
        modifiedTime: article.updatedAt || article.createdAt || article.date,
      },
      party
    );
  }, [article, location.pathname, party]);

  // Record playback milestone (start, 25%, 50%, 75%, 100% ThruPlay)
  const recordMilestone = useCallback(
    async (mediaType: "podcast" | "video", milestone: "start" | "p25" | "p50" | "p75" | "p100") => {
      if (!id) return;
      const key = `${mediaType}_${milestone}`;
      if (trackedMilestonesRef.current.has(key)) return;
      trackedMilestonesRef.current.add(key);

      try {
        const res = await fetch(`/api/news/${id}/media-progress`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mediaType, milestone }),
        });
        if (res.ok) {
          const result = await res.json();
          if (result.mediaStats) {
            setMediaStats(result.mediaStats);
          }
          if (typeof result.podcastViews === "number") {
            setPodcastViews(result.podcastViews);
          }
        }
      } catch (err) {
        console.error("Fout bij registreren voortgang:", err);
      }
    },
    [id]
  );

  // Handle podcast playback tracking
  const handlePodcastPlay = async () => {
    if (!hasTrackedPlay && id) {
      setHasTrackedPlay(true);
      recordMilestone("podcast", "start");
    }
  };

  // Audio element time tracking (25%, 50%, 75%, 100%)
  const handleAudioTimeUpdate = (e: React.SyntheticEvent<HTMLAudioElement>) => {
    const el = e.currentTarget;
    if (!el.duration || isNaN(el.duration)) return;
    const ratio = el.currentTime / el.duration;
    if (ratio >= 0.25) recordMilestone("podcast", "p25");
    if (ratio >= 0.5) recordMilestone("podcast", "p50");
    if (ratio >= 0.75) recordMilestone("podcast", "p75");
    if (ratio >= 0.98) recordMilestone("podcast", "p100");
  };

  // AVG-vriendelijke bezoeker- en leestijdmeting voor dit nieuwsartikel (zonder cookies/IP-opslag)
  useEffect(() => {
    if (!article?.id) return;
    return startArticleEngagementTracker({
      articleId: article.id,
      title: article.title,
    });
  }, [article?.id, article?.title]);

  // Cleanup hoofdvideo-tracker bij artikelwissel of sluiten
  useEffect(() => {
    return () => {
      if (mainVideoTrackerRef.current) {
        mainVideoTrackerRef.current.destroy();
        mainVideoTrackerRef.current = null;
      }
    };
  }, [article?.id]);

  const ensureMainVideoTracker = useCallback((): VideoEngagementController | null => {
    if (!article?.id) return null;
    if (!mainVideoTrackerRef.current) {
      mainVideoTrackerRef.current = createVideoEngagementController({
        videoId: `news-video-${article.id}`,
        title: article.videoTitle || article.title,
        memberId: authorMember?.id || article.authorId || undefined,
      });
    }
    return mainVideoTrackerRef.current;
  }, [article?.id, article?.videoTitle, article?.title, article?.authorId, authorMember?.id]);

  // Video element time tracking (25%, 50%, 75%, 100%)
  const handleVideoTimeUpdate = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const el = e.currentTarget;
    if (!el.duration || isNaN(el.duration)) return;
    mainVideoTrackerRef.current?.reportPlaybackProgress(el.currentTime, el.duration);
    const ratio = el.currentTime / el.duration;
    if (ratio >= 0.25) recordMilestone("video", "p25");
    if (ratio >= 0.5) recordMilestone("video", "p50");
    if (ratio >= 0.75) recordMilestone("video", "p75");
    if (ratio >= 0.98) recordMilestone("video", "p100");
  };

  // Attach progress tracking to any videos embedded in HTML article content
  useEffect(() => {
    if (!articleContentRef.current || !article?.id) return;
    const embeddedVideos = articleContentRef.current.querySelectorAll("video");
    const cleanupFns: Array<() => void> = [];

    embeddedVideos.forEach((vid, idx) => {
      const tracker = createVideoEngagementController({
        videoId: idx === 0 ? `news-video-${article.id}` : `news-video-${article.id}-${idx + 1}`,
        title: vid.getAttribute("title") || article.videoTitle || article.title,
        memberId: authorMember?.id || article.authorId || undefined,
      });

      const onPlay = () => {
        recordMilestone("video", "start");
        tracker.markPlayStarted();
      };
      const onPause = () => {
        tracker.markPlayingState(false);
      };
      const onTimeUpdate = () => {
        if (!vid.duration || isNaN(vid.duration)) return;
        tracker.reportPlaybackProgress(vid.currentTime, vid.duration);
        const ratio = vid.currentTime / vid.duration;
        if (ratio >= 0.25) recordMilestone("video", "p25");
        if (ratio >= 0.5) recordMilestone("video", "p50");
        if (ratio >= 0.75) recordMilestone("video", "p75");
        if (ratio >= 0.98) recordMilestone("video", "p100");
      };
      const onEnded = () => {
        recordMilestone("video", "p100");
        tracker.markEnded();
      };

      vid.addEventListener("play", onPlay);
      vid.addEventListener("pause", onPause);
      vid.addEventListener("timeupdate", onTimeUpdate);
      vid.addEventListener("ended", onEnded);

      cleanupFns.push(() => {
        vid.removeEventListener("play", onPlay);
        vid.removeEventListener("pause", onPause);
        vid.removeEventListener("timeupdate", onTimeUpdate);
        vid.removeEventListener("ended", onEnded);
        tracker.destroy();
      });
    });

    return () => {
      cleanupFns.forEach((fn) => fn());
    };
  }, [article?.id, article?.content, article?.title, article?.videoTitle, article?.authorId, authorMember?.id, recordMilestone]);

  // Clean up speech on unmount
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setSpeechSupported(false);
    }
    return () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  // Detect if article contains an interactive HTML dossier/article dataproduct
  const hasInteractiveDossier = useMemo(() => {
    const c = article?.content || "";
    if (!c) return false;
    return (
      /data-type=["'](?:article|interactive_article)["']/i.test(c) ||
      /<!doctype/i.test(c) ||
      /<html/i.test(c) ||
      /pub-topbar/i.test(c) ||
      /dossier/i.test(c)
    );
  }, [article?.content]);

  // Fetch external .html dataproduct text if article embeds a standalone HTML dossier via data-src
  const [embeddedDossierText, setEmbeddedDossierText] = useState<string>("");

  useEffect(() => {
    setEmbeddedDossierText("");
    const c = article?.content || "";
    if (!c) return;

    const extractFromHtml = (html: string): string => {
      // Extract prose from <script> DATA object (factchecks, geoLayers, kpis) if present
      const scriptDataMatches: string[] = [];
      const fieldRegex = /(?:title|subtitle|desc|body|steelman|evidence):\s*"([^"]+)"/g;
      let fm: RegExpExecArray | null;
      while ((fm = fieldRegex.exec(html)) !== null) {
        scriptDataMatches.push(fm[1].replace(/<[^>]*>/g, " "));
      }

      const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      const bodyRaw = bodyMatch ? bodyMatch[1] : html;
      const withoutNonProse = bodyRaw
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
        .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
        .replace(/<h1[^>]*>[\s\S]*?<\/h1>/gi, " ")
        .replace(/<[h2-6][^>]*>(.*?)<\/[h2-6]>/gi, "$1. ")
        .replace(/<p[^>]*>(.*?)<\/p>/gi, "$1. ")
        .replace(/<[^>]*>/g, " ")
        .replace(/&bull;/gi, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "en")
        .replace(/\s+/g, " ")
        .trim();

      return `${withoutNonProse} ${scriptDataMatches.join(". ")}`.replace(/\s+/g, " ").trim();
    };

    if (/<!doctype/i.test(c) || /<html/i.test(c)) {
      setEmbeddedDossierText(extractFromHtml(c));
      return;
    }

    // Only fetch external HTML when it is explicitly an interactive article/dossier embed,
    // NOT an interactive map, chart, or data visualization widget.
    const interactiveArticleSrc = extractEmbeddedInteractiveArticleSrc(c);
    if (interactiveArticleSrc) {
      let isMounted = true;
      const targetUrl =
        interactiveArticleSrc.startsWith("/uploads/")
          ? `/api/dataproduct/view?file=${encodeURIComponent(interactiveArticleSrc)}`
          : interactiveArticleSrc;

      fetch(targetUrl)
        .then((res) => (res.ok ? res.text() : ""))
        .then((html) => {
          if (isMounted && html) {
            setEmbeddedDossierText(extractFromHtml(html));
          }
        })
        .catch(() => {});

      return () => {
        isMounted = false;
      };
    }
  }, [article?.content]);

  // Calculate reading time from actual article prose (excluding map/chart dataproduct HTML and hidden source popups)
  const readingMinutes = useMemo(() => {
    if (!article) return 1;
    const isFullDoc = /<!doctype/i.test(article.content || "") || /<html/i.test(article.content || "");
    const proseContent = isFullDoc
      ? embeddedDossierText || extractReadableSpeechFromHtml(article.content || "")
      : extractReadableSpeechFromHtml(article.content || "") || embeddedDossierText;
    const cleanText = `${article.title || ""} ${extractReadableSpeechFromHtml(
      article.description || article.excerpt || ""
    )} ${proseContent}`.trim();
    const wordCount = cleanText ? cleanText.split(/\s+/).filter(Boolean).length : 0;
    return Math.max(1, Math.ceil(wordCount / 200));
  }, [article, embeddedDossierText]);

  // Compute media retention stats & completion percentages for current active tab (podcast or video)
  const effectiveRetentionTab: "podcast" | "video" =
    !features.podcasts && article?.videoUrl ? "video" : activeRetentionTab;

  const currentRetStats = useMemo(() => {
    const statsObj = effectiveRetentionTab === "video" ? mediaStats?.video : mediaStats?.podcast;
    const fallbackStarts =
      effectiveRetentionTab === "podcast"
        ? Math.max(podcastViews, statsObj?.starts || 0)
        : statsObj?.starts || 0;

    const starts = Math.max(fallbackStarts, statsObj?.starts || 0);
    const p25 = Math.min(starts, statsObj?.p25 || 0);
    const p50 = Math.min(starts, statsObj?.p50 || 0);
    const p75 = Math.min(starts, statsObj?.p75 || 0);
    const p100 = Math.min(starts, statsObj?.p100 || 0);

    const base = Math.max(1, starts);
    const pct25 = starts > 0 ? Math.round((p25 / base) * 100) : 0;
    const pct50 = starts > 0 ? Math.round((p50 / base) * 100) : 0;
    const pct75 = starts > 0 ? Math.round((p75 / base) * 100) : 0;
    const pct100 = starts > 0 ? Math.round((p100 / base) * 100) : 0;

    return {
      starts,
      p25,
      p50,
      p75,
      p100,
      pct25,
      pct50,
      pct75,
      pct100,
    };
  }, [effectiveRetentionTab, mediaStats, podcastViews]);

  const buildArticleSpeechText = useCallback(() => {
    if (!article) return "";
    return buildArticleSpeechNarration(article, embeddedDossierText);
  }, [article, embeddedDossierText]);

  const handleToggleSpeech = () => {
    if (!article) return;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      toast.error("Voorlezen wordt niet ondersteund door uw browser");
      return;
    }

    const synth = window.speechSynthesis;

    if (isPlayingSpeech && !isPausedSpeech) {
      synth.pause();
      setIsPausedSpeech(true);
      return;
    }

    if (isPlayingSpeech && isPausedSpeech) {
      synth.resume();
      setIsPausedSpeech(false);
      return;
    }

    synth.cancel();

    const fullText = buildArticleSpeechText();
    const utterance = new SpeechSynthesisUtterance(fullText);
    utterance.lang = "nl-NL";
    utterance.rate = speechRate;

    const voices = synth.getVoices();
    const dutchVoice = voices.find(
      (v) => v.lang.startsWith("nl") || v.lang.includes("NL") || v.name.toLowerCase().includes("dutch")
    );
    if (dutchVoice) {
      utterance.voice = dutchVoice;
    }

    utterance.onstart = () => {
      setIsPlayingSpeech(true);
      setIsPausedSpeech(false);
    };

    utterance.onend = () => {
      setIsPlayingSpeech(false);
      setIsPausedSpeech(false);
    };

    utterance.onerror = () => {
      setIsPlayingSpeech(false);
      setIsPausedSpeech(false);
    };

    synth.speak(utterance);
  };

  const handleDownloadSpeechAudio = async () => {
    if (!article || !isStrictAdminRole || isDownloadingSpeech) return;
    setIsDownloadingSpeech(true);
    try {
      const fullText = buildArticleSpeechText();
      const res = await fetchWithAuth(`/api/admin/news/${encodeURIComponent(article.id)}/speech-audio`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: fullText }),
      });

      if (!res.ok) {
        const errData = await safeJson<any>(res, {});
        toast.error(errData?.error || "Het afspeelbestand kon niet worden gedownload.");
        return;
      }

      const blob = await res.blob();
      const safeTitle = String(article.title || article.id || "nieuwsbericht")
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 80) || "nieuwsbericht";

      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `voorlezen-${safeTitle}.mp3`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      toast.success("Afspeelbestand (.mp3) gedownload");
    } catch {
      toast.error("Er ging iets mis bij het downloaden van het afspeelbestand.");
    } finally {
      setIsDownloadingSpeech(false);
    }
  };

  const handleStopSpeech = () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsPlayingSpeech(false);
    setIsPausedSpeech(false);
  };

  const handleRateChange = () => {
    const nextRate = speechRate === 1.0 ? 1.25 : speechRate === 1.25 ? 0.9 : 1.0;
    setSpeechRate(nextRate);
    if (isPlayingSpeech) {
      handleStopSpeech();
      toast.info(`Spraaksnelheid ingesteld op ${nextRate}x`);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[70vh] pt-36 pb-24 flex flex-col items-center justify-center text-center px-4">
        <div className="w-10 h-10 border-4 border-accent border-t-transparent rounded-full animate-spin mb-4" />
        <p className="text-muted-foreground text-sm font-medium">Nieuwsbericht laden...</p>
      </div>
    );
  }

  if (notFound || !article) {
    return (
      <div className="min-h-[70vh] pt-36 pb-24 flex flex-col items-center justify-center text-center px-4">
        <div className="max-w-md bg-card border border-border p-8 rounded-2xl shadow-sm">
          <h2 className="text-2xl font-display mb-3">Bericht niet gevonden</h2>
          <p className="text-muted-foreground text-sm mb-6">
            Het opgevraagde nieuwsbericht bestaat niet (meer) of is verplaatst.
          </p>
          <Link
            to="/nieuws"
            className="inline-flex items-center text-sm font-semibold bg-primary text-primary-foreground hover:bg-primary/90 transition-colors px-5 py-2.5 rounded-full"
          >
            <ArrowLeft className="w-4 h-4 mr-2" /> Terug naar nieuwsoverzicht
          </Link>
        </div>
      </div>
    );
  }

  const formattedDate = article.createdAt
    ? new Date(article.createdAt).toLocaleDateString("nl-NL", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : article.date
    ? new Date(article.date).toLocaleDateString("nl-NL", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : "";

  return (
    <div className="pb-12 sm:pb-16 bg-background min-h-screen">
      {/* Header / Hero */}
      <div className="relative w-full h-[50vh] md:h-[60vh] bg-muted">
        {article.headerUrl || article.thumbnailUrl || article.image ? (
          <img
            src={article.headerUrl || article.thumbnailUrl || article.image}
            alt={article.title}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full bg-primary/10" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/60 to-transparent" />
      </div>

      <div
        className={`container mx-auto px-3 sm:px-6 ${
          hasInteractiveDossier ? "max-w-6xl" : "max-w-4xl"
        } -mt-40 relative z-10 transition-all`}
      >
        <Link
          to="/nieuws"
          className="inline-flex items-center text-sm font-semibold text-muted-foreground hover:text-primary transition-colors mb-8 bg-background/80 backdrop-blur px-4 py-2 rounded-full border border-border shadow-sm"
        >
          <ArrowLeft className="w-4 h-4 mr-2" /> Terug naar overzicht
        </Link>

        <div
          className={`bg-card rounded-2xl border border-border ${
            hasInteractiveDossier ? "p-4 sm:p-8 md:p-10" : "p-8 md:p-12"
          } shadow-sm animate-fade-up`}
        >
          {/* Metadata Row with Category, Wijk, Date & Reading Time */}
          <div className="flex flex-wrap items-center gap-3 mb-6">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-accent/15 text-accent text-xs font-semibold uppercase tracking-wider rounded-full">
              <Tag className="w-3 h-3" />
              {article.category || "Algemeen"}
            </span>

            {isMembersOnly && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-500/15 text-amber-600 dark:text-amber-400 text-xs font-semibold rounded-full border border-amber-500/30">
                <Lock className="w-3 h-3 text-amber-500" />
                Alleen voor leden
              </span>
            )}

            {article.wijkNaam && (
              <Link
                to={`/wijken-en-kernen/${article.wijkSlug}`}
                className="inline-flex items-center gap-1.5 px-3 py-1 bg-secondary text-foreground text-xs font-semibold rounded-full hover:bg-secondary/80 transition-colors border border-border"
                title={`Bekijk alle informatie over ${article.wijkNaam}`}
              >
                <MapPin className="w-3.5 h-3.5 text-accent" /> {article.wijkNaam}
              </Link>
            )}

            <div className="flex items-center text-xs sm:text-sm text-muted-foreground font-medium ml-auto gap-3 flex-wrap">
              {isAdmin && features.podcasts && (article.isPodcast || article.podcastAudioUrl) && (
                <div
                  className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-purple-500/15 text-purple-700 dark:text-purple-300 font-semibold text-xs border border-purple-500/30"
                  title="Aantal podcast weergaven (zichtbaar voor beheerders)"
                >
                  <Headphones className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                  <Eye className="w-3.5 h-3.5" />
                  <span className="font-mono font-bold">{podcastViews}</span>
                  <span>{podcastViews === 1 ? "weergave" : "weergaven"}</span>
                </div>
              )}
              {formattedDate && (
                <div className="flex items-center">
                  <Calendar className="w-3.5 h-3.5 mr-1.5 text-accent" />
                  {formattedDate}
                </div>
              )}
              <span className="text-border hidden sm:inline">•</span>
              <div className="flex items-center text-xs">
                <Clock className="w-3.5 h-3.5 mr-1.5 text-accent" />
                {readingMinutes} min leestijd
              </div>
            </div>
          </div>

          <h1 className="text-3xl md:text-5xl font-display leading-tight mb-6">
            <FormattedMathText text={article.title} />
          </h1>

          {/* Beheerderspaneel voor Kijkduur-diepte & ThruPlays (indien ingelogd als admin) */}
          {isAdmin && ((features.podcasts && (article.isPodcast || article.podcastAudioUrl)) || article.videoUrl) && (
            <div className="mb-8 p-5 sm:p-6 rounded-2xl bg-gradient-to-br from-purple-500/10 via-background to-secondary/30 border-2 border-purple-500/40 shadow-sm animate-fade-up">
              {/* Header with Title and Mode Switcher */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-border/80">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-purple-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                    <BarChart3 className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-base text-foreground flex items-center gap-1.5">
                        Kijkduur- &amp; Luisterdiepte (ThruPlays)
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] uppercase font-bold bg-purple-600 text-white tracking-wider">
                        Beheerdersanalyse
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-accent/20 text-accent border border-accent/30">
                        Byron Sharp Model
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Meet conform de Meta ThruPlay-standaard of uw merkboodschap de aandacht vasthoudt en écht blijft hangen.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 self-start sm:self-auto">
                  {/* Toggle between Podcast and Video if both exist */}
                  {features.podcasts && (article.isPodcast || article.podcastAudioUrl) && article.videoUrl && (
                    <div className="flex items-center bg-muted/60 p-1 rounded-xl border border-border">
                      <button
                        type="button"
                        onClick={() => setActiveRetentionTab("podcast")}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                          effectiveRetentionTab === "podcast"
                            ? "bg-purple-600 text-white shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <Headphones className="w-3.5 h-3.5" /> Podcast
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveRetentionTab("video")}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                          effectiveRetentionTab === "video"
                            ? "bg-blue-600 text-white shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <Video className="w-3.5 h-3.5" /> Video
                      </button>
                    </div>
                  )}
                  <Link
                    to="/admin"
                    className="px-3.5 py-1.5 rounded-xl bg-secondary hover:bg-secondary/80 text-foreground font-semibold text-xs border border-border transition-colors flex items-center gap-1.5"
                    title="Beheer nieuws en podcasts op /admin"
                  >
                    <Settings className="w-3.5 h-3.5" /> Naar /admin
                  </Link>
                </div>
              </div>

              {/* Top Summary KPI's */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 my-4">
                <div className="p-3.5 rounded-xl bg-card border border-border/80 shadow-2xs">
                  <span className="text-[11px] text-muted-foreground block font-medium">Gestart (Impressie)</span>
                  <div className="flex items-baseline gap-1 mt-1">
                    <span className="text-xl font-bold font-mono text-foreground">{currentRetStats.starts}</span>
                    <span className="text-[10px] text-muted-foreground font-normal">weergaven</span>
                  </div>
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold block mt-0.5">
                    100% startbasis
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-card border border-border/80 shadow-2xs">
                  <span className="text-[11px] text-muted-foreground block font-medium">50% Halverwege</span>
                  <div className="flex items-baseline gap-1 mt-1">
                    <span className="text-xl font-bold font-mono text-purple-700 dark:text-purple-300">{currentRetStats.p50}</span>
                    <span className="text-[10px] text-muted-foreground font-normal">bezoekers</span>
                  </div>
                  <span className="text-[10px] text-muted-foreground font-medium block mt-0.5">
                    {currentRetStats.pct50}% retentie
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-card border border-border/80 shadow-2xs">
                  <span className="text-[11px] text-muted-foreground block font-medium">100% Voltooid</span>
                  <div className="flex items-baseline gap-1 mt-1">
                    <span className="text-xl font-bold font-mono text-accent">{currentRetStats.p100}</span>
                    <span className="text-[10px] text-muted-foreground font-normal">ThruPlays</span>
                  </div>
                  <span className="text-[10px] text-accent font-semibold block mt-0.5">
                    Volledig afgerond
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-purple-500/15 border border-purple-500/30 shadow-2xs">
                  <span className="text-[11px] text-purple-800 dark:text-purple-200 block font-semibold">ThruPlay Score</span>
                  <div className="flex items-baseline gap-1 mt-1">
                    <span className="text-2xl font-bold font-mono text-purple-700 dark:text-purple-300">
                      {currentRetStats.pct100}%
                    </span>
                  </div>
                  <span className="text-[10px] text-purple-700 dark:text-purple-300 font-medium block mt-0.5">
                    {currentRetStats.pct100 >= 50 ? "Hoge merkbinding ★" : "Actieve doorkijk"}
                  </span>
                </div>
              </div>

              {/* Visual Funnel Bar */}
              <div className="mt-5 p-4 rounded-xl bg-card/60 border border-border/80 space-y-3">
                <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                  <span>Voltooiingspercentage over kijktijd / luistertijd (Milestones)</span>
                  <span className="text-muted-foreground font-normal text-[11px]">
                    {effectiveRetentionTab === "video" ? "Video Retentie" : "Podcast Luisterdiepte"}
                  </span>
                </div>

                <div className="space-y-2.5 pt-1">
                  {/* Step 0: Start */}
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-foreground flex items-center gap-1.5">
                        <Play className="w-3 h-3 text-emerald-500" /> Start (0%)
                      </span>
                      <span className="font-mono text-muted-foreground font-medium">
                        {currentRetStats.starts} weergaven • 100%
                      </span>
                    </div>
                    <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                      <div className="h-full bg-emerald-500 rounded-full transition-all duration-500 w-full" />
                    </div>
                  </div>

                  {/* Step 1: 25% */}
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-foreground flex items-center gap-1.5">
                        <span>🥉 25% Bekeken/Beluisterd</span>
                      </span>
                      <span className="font-mono text-muted-foreground font-medium">
                        {currentRetStats.p25} weergaven • {currentRetStats.pct25}%
                      </span>
                    </div>
                    <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-500 rounded-full transition-all duration-500"
                        style={{ width: `${currentRetStats.pct25}%` }}
                      />
                    </div>
                  </div>

                  {/* Step 2: 50% */}
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-foreground flex items-center gap-1.5">
                        <span>🥈 50% Halverwege</span>
                      </span>
                      <span className="font-mono text-muted-foreground font-medium">
                        {currentRetStats.p50} weergaven • {currentRetStats.pct50}%
                      </span>
                    </div>
                    <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-purple-500 rounded-full transition-all duration-500"
                        style={{ width: `${currentRetStats.pct50}%` }}
                      />
                    </div>
                  </div>

                  {/* Step 3: 75% */}
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-foreground flex items-center gap-1.5">
                        <span>🥇 75% Vergevorderd</span>
                      </span>
                      <span className="font-mono text-muted-foreground font-medium">
                        {currentRetStats.p75} weergaven • {currentRetStats.pct75}%
                      </span>
                    </div>
                    <div className="w-full h-2.5 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-indigo-500 rounded-full transition-all duration-500"
                        style={{ width: `${currentRetStats.pct75}%` }}
                      />
                    </div>
                  </div>

                  {/* Step 4: 100% ThruPlay */}
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-bold text-accent flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-accent" /> 100% Volledig (ThruPlay)
                      </span>
                      <span className="font-mono text-accent font-bold">
                        {currentRetStats.p100} ThruPlays • {currentRetStats.pct100}%
                      </span>
                    </div>
                    <div className="w-full h-3 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-accent rounded-full transition-all duration-500 shadow-xs"
                        style={{ width: `${currentRetStats.pct100}%` }}
                      />
                    </div>
                  </div>
                </div>

                <p className="text-[11px] text-muted-foreground italic pt-1 border-t border-border/60">
                  Inwoners die de 100% ThruPlay-drempel bereiken, hebben de boodschap integraal tot zich genomen. Dit duidt op hoge brand salience en sterke mentale associatie.
                </p>
              </div>
            </div>
          )}

          {/* Podcast Audiospeler & Details */}
          {features.podcasts && (article.isPodcast || article.podcastAudioUrl) && (
            <div className="mb-8 p-5 sm:p-6 rounded-2xl bg-gradient-to-br from-purple-500/10 via-purple-500/5 to-transparent border-2 border-purple-500/30 shadow-md">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl bg-purple-600 text-white flex items-center justify-center shadow-sm shrink-0">
                    <Radio className="w-6 h-6 animate-pulse" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-300 bg-purple-500/20 px-2.5 py-0.5 rounded-full border border-purple-500/30 flex items-center gap-1">
                        <Headphones className="w-3 h-3" /> Podcast Aflevering
                      </span>
                      {article.podcastDuration && (
                        <span className="text-xs text-muted-foreground flex items-center gap-1 font-medium">
                          <Clock className="w-3.5 h-3.5" /> {article.podcastDuration}
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg md:text-xl font-display font-bold mt-1 text-foreground">
                      {article.podcastTitle || article.title}
                    </h3>
                  </div>
                </div>

                {/* Externe streaming links (Spotify, Apple Podcasts) & Chromecast */}
                <div className="flex items-center gap-2 flex-wrap">
                  {article.podcastAudioUrl && (
                    <ChromecastButton
                      mediaUrl={article.podcastAudioUrl}
                      mediaTitle={article.podcastTitle || article.title}
                      audioRef={audioRef}
                    />
                  )}
                  {article.podcastSpotifyUrl && (
                    <a
                      href={article.podcastSpotifyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-[#1DB954] text-white hover:bg-[#1aa34a] transition-all shadow-xs"
                    >
                      <ExternalLink className="w-3 h-3" /> Spotify
                    </a>
                  )}
                  {article.podcastAppleUrl && (
                    <a
                      href={article.podcastAppleUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-zinc-900 text-white hover:bg-zinc-800 transition-all shadow-xs"
                    >
                      <ExternalLink className="w-3 h-3" /> Apple Podcasts
                    </a>
                  )}
                </div>
              </div>

              {/* Audio player met automatische weergaventelling en voortgangstracking bij afspelen */}
              {article.podcastAudioUrl ? (
                <div className="space-y-2 pt-2 border-t border-purple-500/20">
                  <audio
                    ref={audioRef}
                    controls
                    onPlay={handlePodcastPlay}
                    onTimeUpdate={handleAudioTimeUpdate}
                    onEnded={() => recordMilestone("podcast", "p100")}
                    className="w-full h-11 rounded-lg"
                    preload="metadata"
                  >
                    <source src={article.podcastAudioUrl} />
                    Uw browser ondersteunt de HTML5 audiospeler niet.
                  </audio>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between text-xs text-muted-foreground gap-1 px-1">
                    <span>Druk op afspelen om deze podcast direct te beluisteren.</span>
                    {isAdmin && (
                      <span className="font-semibold text-purple-700 dark:text-purple-300 flex items-center gap-1">
                        <Eye className="w-3.5 h-3.5" /> {podcastViews} weergaven • {currentRetStats.pct100}% ThruPlay (zichtbaar voor beheerder)
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground italic pt-2">
                  Deze podcast heeft geen direct audiobestand gekoppeld. Gebruik eventueel de externe Spotify / Apple knoppen hierboven.
                </p>
              )}
            </div>
          )}

          {/* Hoofdvideo Speler (indien meegeleverd als videoUrl en niet reeds in de tekst) */}
          {article.videoUrl && !article.content?.includes("<video") && (
            <figure className="my-8 rounded-2xl overflow-hidden border border-border shadow-md bg-black">
              {article.videoTitle && (
                <div className="p-3 bg-card border-b border-border text-xs font-semibold flex items-center gap-2 text-foreground">
                  <Video className="w-4 h-4 text-blue-500" />
                  <span>{article.videoTitle}</span>
                </div>
              )}
              <video
                ref={videoRef}
                controls
                playsInline
                preload="metadata"
                onPlay={() => {
                  recordMilestone("video", "start");
                  ensureMainVideoTracker()?.markPlayStarted();
                }}
                onPause={() => mainVideoTrackerRef.current?.markPlayingState(false)}
                onTimeUpdate={handleVideoTimeUpdate}
                onEnded={() => {
                  recordMilestone("video", "p100");
                  mainVideoTrackerRef.current?.markEnded();
                }}
                className="w-full max-h-[520px] object-contain bg-black"
              >
                <source src={article.videoUrl} type="video/mp4" />
                Uw browser ondersteunt de HTML5 videospeler niet.
              </video>
            </figure>
          )}

          {/* Alleen voor leden afscherming: content vanaf de auteur komt te vervallen voor niet-ingelogden of leden met open contributie */}
          {isMembersOnly && !hasMemberAccess ? (
            <div className="my-10 rounded-2xl border-2 border-accent/40 bg-gradient-to-b from-card via-card/95 to-secondary/30 p-6 sm:p-10 text-center shadow-xl space-y-6 animate-fade-up">
              <div className="mx-auto w-16 h-16 rounded-2xl bg-accent/15 border border-accent/30 flex items-center justify-center text-accent shadow-inner">
                <Lock className="w-8 h-8" />
              </div>

              <div className="space-y-3 max-w-xl mx-auto">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-accent/15 border border-accent/30 text-accent text-xs font-bold uppercase tracking-wider">
                  <Lock className="w-3.5 h-3.5" />
                  <span>Exclusief voor leden</span>
                </div>
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-foreground tracking-tight">
                  Dit artikel is alleen voor leden
                </h2>
                <p className="text-sm sm:text-base text-muted-foreground leading-relaxed">
                  {hasUnpaidContribution ? (
                    <>
                      U bent momenteel ingelogd als <strong className="text-foreground">{user?.fullName || user?.username}</strong>, maar uw jaarlijkse partijcontributie (€12,00 / jaar) staat momenteel nog open. Voldoe uw contributie om direct volledige toegang te krijgen tot alle ledenartikelen en fractiedossiers.
                    </>
                  ) : (
                    <>
                      Dit diepgaande artikel en de bijbehorende documentatie zijn uitsluitend toegankelijk voor leden van {party.partyName}. Word vandaag nog lid om onze lokale beweging te versterken of log in met uw bestaande partijaccount om direct toegang te krijgen.
                    </>
                  )}
                </p>
              </div>

              {/* Twee knoppen: 'Word lid' en 'Login' */}
              <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2 max-w-md mx-auto">
                <Button
                  asChild
                  size="lg"
                  className="w-full sm:w-auto min-w-[170px] bg-accent text-accent-foreground hover:bg-accent/90 font-bold uppercase tracking-wider text-xs shadow-md"
                >
                  <Link to={hasUnpaidContribution ? "/dashboard" : "/word-lid"}>
                    <UserPlus className="w-4 h-4 mr-2" />
                    Word lid
                  </Link>
                </Button>
                <Button
                  asChild
                  variant="outline"
                  size="lg"
                  className="w-full sm:w-auto min-w-[170px] border-border hover:bg-muted text-foreground font-semibold text-xs uppercase tracking-wider shadow-sm"
                >
                  <Link to={`/login?redirect=${encodeURIComponent(location.pathname)}`}>
                    <LogIn className="w-4 h-4 mr-2" />
                    Login
                  </Link>
                </Button>
              </div>

              <div className="pt-4 border-t border-border/50 text-[11px] text-muted-foreground max-w-lg mx-auto">
                Vragen over uw lidmaatschap of contributiebetaling? Neem contact op met het partijbestuur via{" "}
                <a
                  href={`mailto:${party.contactEmail || "penningmeester@onafhankelijksteenwijkerland.nl"}`}
                  className="text-accent underline hover:opacity-80"
                >
                  {party.contactEmail || "penningmeester@onafhankelijksteenwijkerland.nl"}
                </a>.
              </div>
            </div>
          ) : (
            <>
              {/* Optioneel: Auteur / (Burger)raadslid blok met directe link naar het betreffende raadslid */}
              {(article.authorName || (article.author && article.author !== "Redactie" && article.author !== "Lijst van Andel" && article.author !== "Onafhankelijk Steenwijkerland" && article.author !== party.partyName)) && (
                <div className="pt-2 border-t border-border/60 flex items-center justify-between gap-3 text-xs mb-6">
                  <Link
                    to={authorMemberUrl}
                    className="flex items-center gap-2 min-w-0 group hover:opacity-90 transition-opacity"
                    title={authorMember ? `Bekijk profiel en bijdragen van ${authorMember.name}` : "Bekijk raadslid"}
                  >
                    <div className="w-7 h-7 rounded-full overflow-hidden bg-muted shrink-0 border border-accent/30 group-hover:border-accent transition-colors">
                      {article.authorAvatar || authorMember?.imgUrl ? (
                        <img
                          src={article.authorAvatar || authorMember?.imgUrl}
                          alt={article.authorName || article.author || authorMember?.name}
                          className="w-full h-full object-cover"
                          onError={(e) => {
                            (e.target as HTMLImageElement).src = "/assets/silhouette.png";
                          }}
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center bg-accent/20 text-accent font-semibold text-[10px]">
                          {(article.authorName || article.author || "A").charAt(0)}
                        </div>
                      )}
                    </div>
                    <span className="font-medium text-foreground truncate group-hover:text-accent transition-colors">
                      {article.authorName || article.author || authorMember?.name}
                      {(article.authorRole || authorMember?.role) && (
                        <span className="text-muted-foreground ml-1.5 font-normal">
                          • {article.authorRole || authorMember?.role}
                        </span>
                      )}
                    </span>
                  </Link>
                  <Link
                    to={authorMemberUrl}
                    id="btn-bekijk-raadslid"
                    className="text-accent flex items-center gap-1 shrink-0 text-xs font-semibold hover:translate-x-1 transition-transform"
                  >
                    Bekijk raadslid <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              )}

              {/* Toegankelijkheid: Voorlezen / Audio speler */}
              {speechSupported && (
                <div className="mb-8 p-3.5 sm:p-4 rounded-xl bg-secondary/40 border border-border/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                        isPlayingSpeech && !isPausedSpeech
                          ? "bg-accent text-accent-foreground animate-pulse"
                          : "bg-accent/15 text-accent"
                      }`}
                    >
                      <Volume2 className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-xs sm:text-sm font-semibold text-foreground flex items-center gap-2">
                        <span>Voorlezen voor toegankelijkheid</span>
                        {isPlayingSpeech && !isPausedSpeech && (
                          <span className="flex items-center gap-1 text-[11px] font-normal text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                            Voorlezen actief
                          </span>
                        )}
                        {isPlayingSpeech && isPausedSpeech && (
                          <span className="text-[11px] font-normal text-amber-600 dark:text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20">
                            Gepauzeerd
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] sm:text-xs text-muted-foreground">
                        Beluister dit nieuwsbericht in natuurlijk gesproken Nederlands.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-start sm:self-auto">
                    <button
                      type="button"
                      onClick={handleToggleSpeech}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all shadow-xs ${
                        isPlayingSpeech && !isPausedSpeech
                          ? "bg-amber-600 text-white hover:bg-amber-700"
                          : "bg-primary text-primary-foreground hover:bg-primary/90"
                      }`}
                      title={
                        isPlayingSpeech
                          ? isPausedSpeech
                            ? "Hervat voorlezen"
                            : "Pauzeer voorlezen"
                          : "Start voorlezen"
                      }
                    >
                      {isPlayingSpeech && !isPausedSpeech ? (
                        <>
                          <Pause className="w-3.5 h-3.5" /> Pauzeren
                        </>
                      ) : isPlayingSpeech && isPausedSpeech ? (
                        <>
                          <Play className="w-3.5 h-3.5" /> Hervatten
                        </>
                      ) : (
                        <>
                          <Play className="w-3.5 h-3.5" /> Beluister bericht
                        </>
                      )}
                    </button>

                    {isPlayingSpeech && (
                      <button
                        type="button"
                        onClick={handleStopSpeech}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold bg-secondary text-foreground hover:bg-secondary/80 border border-border transition-colors"
                        title="Voorlezen stoppen"
                      >
                        <Square className="w-3 h-3" /> Stop
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleRateChange}
                      className="px-2.5 py-1.5 rounded-full text-xs font-semibold bg-secondary text-muted-foreground hover:text-foreground border border-border transition-colors"
                      title={`Spraaksnelheid: ${speechRate}x (klik om te wijzigen)`}
                    >
                      {speechRate}x
                    </button>

                    {isStrictAdminRole && (
                      <button
                        type="button"
                        onClick={handleDownloadSpeechAudio}
                        disabled={isDownloadingSpeech}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-accent/15 text-accent hover:bg-accent hover:text-accent-foreground border border-accent/30 transition-colors disabled:opacity-50 cursor-pointer"
                        title="Download het voorlees-afspeelbestand (.mp3) (uitsluitend voor admin)"
                      >
                        {isDownloadingSpeech ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Genereren...
                          </>
                        ) : (
                          <>
                            <Download className="w-3.5 h-3.5" /> Download audio
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="mb-12" ref={articleContentRef}>
                {(article.description || article.excerpt) && (
                  <p className="lead font-medium text-lg md:text-xl text-foreground mb-8 border-l-4 border-accent pl-4 py-1 leading-relaxed bg-accent/5 rounded-r">
                    <FormattedMathText text={article.description || article.excerpt || ""} />
                  </p>
                )}

                {/* Render formatted content with interactive dataproducts, maps and mathematical formulas */}
                <InteractiveArticleRenderer content={article.content || ""} />
              </div>

              {/* Onderliggende verdiepende brondocumenten (.PDF) — uitsluitend zichtbaar indien gekoppeld */}
              {sourceDocuments.length > 0 && (
                <div className="mb-10 rounded-2xl border border-accent/35 bg-gradient-to-br from-accent/10 via-card to-card p-5 sm:p-6 shadow-sm space-y-4">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-accent/15 border border-accent/30 flex items-center justify-center text-accent shrink-0 mt-0.5">
                      <FileText className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-accent/15 text-accent border border-accent/30">
                        {sourceDocuments.length === 1
                          ? "Verdiepend Brondocument (.PDF)"
                          : `${sourceDocuments.length} Verdiepende Brondocumenten (.PDF)`}
                      </span>
                      <h2 className="font-display text-lg sm:text-xl font-bold text-foreground leading-snug">
                        {sourceDocuments.length === 1
                          ? sourceDocuments[0].title || sourceDocuments[0].name || "Onderliggend brondocument"
                          : "Onderliggende verdiepende brondocumenten"}
                      </h2>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        Bekijk {sourceDocuments.length === 1 ? "het volledige onderliggende document" : "alle gekoppelde onderliggende documenten"} direct in de geïntegreerde PDF-viewer.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2.5 pt-1">
                    {sourceDocuments.map((doc) => (
                      <div
                        key={doc.id || doc.url}
                        className="rounded-xl border border-border/80 bg-background/85 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <FileText className="w-4 h-4 text-accent shrink-0" />
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-foreground truncate">
                              {doc.title || doc.name}
                            </div>
                            <div className="text-[11px] text-muted-foreground truncate flex items-center gap-2">
                              <span className="font-mono truncate">{doc.name}</span>
                              {doc.size && (
                                <span className="shrink-0">• {doc.size}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => setActiveSourceDoc(doc)}
                            className="bg-accent text-accent-foreground hover:bg-accent/90 font-semibold text-xs uppercase tracking-wider shadow-xs cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5 mr-1.5" />
                            Bekijk in PDF-viewer
                          </Button>
                          <a
                            href={getSafeDocumentUrl(doc.url, doc.name)}
                            download={doc.name || "brondocument.pdf"}
                            className="inline-flex items-center justify-center h-9 w-9 rounded-md border border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                            title={`Download ${doc.name || "PDF-brondocument"}`}
                            aria-label={`Download ${doc.name || "PDF-brondocument"}`}
                          >
                            <Download className="w-4 h-4" />
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Gekoppeld(e) Standpunt(en) (in identieke kaartstijl als /video/1008) */}
              {linkedStandpuntenDetails.length > 0 && (
                <div className="pt-8 border-t border-border space-y-4 mb-8">
                  <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
                    <div className="min-w-0">
                      <h2 className="font-display text-xl sm:text-2xl font-bold flex items-center gap-2">
                        <BookOpen className="w-5 h-5 text-accent shrink-0" />
                        <span>Gekoppeld{linkedStandpuntenDetails.length > 1 ? "e Standpunten" : " Standpunt"}</span>
                      </h2>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Dit artikel sluit direct aan bij ons partijprogramma
                      </p>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-sm bg-accent/15 border border-accent/30 text-xs font-bold text-accent shrink-0">
                      {linkedStandpuntenDetails.length} {linkedStandpuntenDetails.length === 1 ? "standpunt" : "standpunten"}
                    </span>
                  </div>

                  <div className={`grid grid-cols-1 ${linkedStandpuntenDetails.length > 1 ? "md:grid-cols-2" : "grid-cols-1"} gap-4`}>
                    {linkedStandpuntenDetails.map((item, idx) => (
                      <div
                        key={`${item.hoofdstuk.nr}-${item.standpunt.nr}-${idx}`}
                        className="bg-card border border-accent/30 rounded-xl p-4 sm:p-5 shadow-sm space-y-3.5 flex flex-col justify-between"
                      >
                        <div className="space-y-3">
                          <div className="flex items-start gap-3">
                            <div className="font-display text-2xl sm:text-3xl text-accent leading-none shrink-0 pt-0.5">
                              {item.standpunt.nr.toString().padStart(2, "0")}
                            </div>
                            <div className="min-w-0">
                              <div className="text-[10px] uppercase tracking-widest text-accent font-semibold mb-0.5 flex items-center gap-1.5 flex-wrap">
                                <span>Ons standpunt</span>
                                <span>•</span>
                                <span className="text-muted-foreground">
                                  H{item.hoofdstuk.nr}.{item.standpunt.nr}
                                </span>
                                <span>•</span>
                                <span className="px-1.5 py-0.5 rounded text-[9px] uppercase font-bold tracking-wider bg-accent/15 text-accent border border-accent/30">
                                  Gekoppeld als bijlage
                                </span>
                              </div>
                              <h3 className="font-display text-lg sm:text-xl font-bold text-foreground leading-snug">
                                {item.standpunt.titel}
                              </h3>
                              <p className="text-[11px] text-muted-foreground truncate">
                                Hoofdstuk {item.hoofdstuk.nr}: {item.hoofdstuk.titel}
                              </p>
                            </div>
                          </div>

                          <p className="text-xs sm:text-sm text-foreground/85 leading-relaxed">
                            {item.standpunt.standpunt}
                          </p>
                        </div>

                        <div className="pt-1">
                          <Button
                            asChild
                            size="sm"
                            className="w-full bg-accent text-accent-foreground hover:bg-accent/90 font-semibold text-xs uppercase tracking-wider flex items-center justify-center gap-2"
                          >
                            <Link
                              to={`/standpunten?hoofdstuk=${item.hoofdstuk.nr}&standpunt=${item.standpunt.nr}`}
                            >
                              <span>Bekijk meer over dit standpunt</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </Link>
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* Social Share & Voorkeursbron Sectie */}
          <div className="pt-8 border-t border-border space-y-5">
            <div className={`grid grid-cols-1 ${showGooglePref ? "lg:grid-cols-2" : "grid-cols-1"} gap-5 items-stretch`}>
              {/* Deel dit bericht kaart */}
              <div className={`rounded-2xl border border-border bg-card/70 p-5 sm:p-6 shadow-sm flex ${!showGooglePref ? "flex-col sm:flex-row items-center justify-between" : "flex-col justify-between"} gap-4`}>
                <div>
                  <div className="font-display font-bold text-base sm:text-lg flex items-center text-foreground">
                    <Share2 className="w-5 h-5 mr-2.5 text-accent flex-shrink-0" /> Deel dit bericht
                  </div>
                  <p className="text-xs sm:text-sm text-muted-foreground mt-2 leading-relaxed">
                    Deel dit artikel met dorps- en stadsgenoten via sociale media of directe link.
                  </p>
                </div>
                <div className={!showGooglePref ? "flex-shrink-0" : "pt-4 mt-2 flex items-center justify-end border-t border-border/50"}>
                  <button
                    type="button"
                    onClick={() => setShareDialogOpen(true)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 bg-accent text-accent-foreground font-semibold rounded-xl text-xs hover:bg-accent/90 transition-all shadow-xs active:scale-98"
                  >
                    <Share2 className="w-3.5 h-3.5" /> Deel via sociale media
                  </button>
                </div>
              </div>

              {/* Google Voorkeursbron Component (naast 'Deel dit bericht', beheerbaar via ENABLE_GOOGLE_PREFERRED_SOURCE in .env) */}
              {features.googlePreferredSource && isGooglePrefVisible && (
                <GooglePreferredSourceCard onStateChange={setIsGooglePrefVisible} />
              )}
            </div>

            {/* Fout melden in artikel blok */}
            <div className="rounded-xl border border-border/80 bg-muted/25 px-4 py-3.5 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start sm:items-center gap-3 min-w-0">
                <Flag className="w-4 h-4 text-accent shrink-0 mt-0.5 sm:mt-0" />
                <div className="min-w-0">
                  <span className="text-xs sm:text-sm font-semibold text-foreground block">
                    Ziet u een taal- of feitelijke fout in dit artikel?
                  </span>
                  <span className="text-[11px] sm:text-xs text-muted-foreground block">
                    Laat het ons direct weten met een kort bericht van maximaal 300 tekens.
                  </span>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleOpenErrorDialog}
                className="shrink-0 text-xs font-semibold border-accent/40 bg-background text-foreground hover:bg-accent/15 hover:border-accent hover:text-foreground cursor-pointer"
              >
                <Flag className="w-3.5 h-3.5 mr-1.5 text-accent" />
                Fout melden
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Dialog: Fout melden in artikel (max 300 tekens, komt direct in contactformulier) */}
      <Dialog open={errorDialogOpen} onOpenChange={setErrorDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="font-display text-xl flex items-center gap-2">
              <Flag className="w-5 h-5 text-accent shrink-0" />
              <span>Fout melden in artikel</span>
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              Heeft u een onjuistheid of spelfout gezien in{" "}
              <strong className="text-foreground">{article.title}</strong>? Uw melding komt direct bij ons binnen via het contactformulier.
            </DialogDescription>
          </DialogHeader>

          {errorReportSent ? (
            <div className="py-4 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="font-display text-lg font-semibold text-foreground">
                  Melding ontvangen
                </h3>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Hartelijk dank voor het doorgeven. We bekijken uw melding zo spoedig mogelijk.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => setErrorDialogOpen(false)}
                className="w-full text-xs"
              >
                Sluiten
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmitErrorReport} className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="article-error-msg" className="font-medium text-foreground">
                    Korte omschrijving van de fout *
                  </label>
                  <span
                    className={`text-[11px] font-medium ${
                      errorReportText.length >= 280 ? "text-amber-500" : "text-muted-foreground"
                    }`}
                  >
                    {errorReportText.length} / 300 tekens
                  </span>
                </div>
                <Textarea
                  id="article-error-msg"
                  value={errorReportText}
                  onChange={(e) => setErrorReportText(e.target.value.slice(0, 300))}
                  maxLength={300}
                  rows={4}
                  required
                  placeholder="Bijv. In de tweede alinea staat een verkeerde datum of spelfout..."
                  className="resize-none text-sm"
                />
              </div>

              <AntiSpamHoneypot value={errorHoneypot} onChange={setErrorHoneypot} />
              <AntiSpamCaptcha onTokenChange={setErrorCaptchaToken} resetKey={errorCaptchaResetKey} />

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setErrorDialogOpen(false)}
                  disabled={errorReportSending}
                >
                  Annuleren
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={errorReportSending}
                  className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold"
                >
                  {errorReportSending ? (
                    <>Verzenden...</>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5 mr-1.5" />
                      Foutmelding versturen
                    </>
                  )}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <ShareDialog
        open={shareDialogOpen}
        onOpenChange={setShareDialogOpen}
        title={article.title}
        description={article.description || article.excerpt}
        url={window.location.href}
        imageUrl={article.headerUrl || article.thumbnailUrl || article.image}
      />

      {activeSourceDoc && (!isMembersOnly || hasMemberAccess) && (
        <BestuurDocumentViewer
          isOpen={Boolean(activeSourceDoc)}
          onClose={() => setActiveSourceDoc(null)}
          detailsLabel="Brondocument Details"
          footerNote={`Onderliggend verdiepend brondocument bij dit nieuwsartikel van ${party.partyName}.`}
          document={{
            id: activeSourceDoc.id || article.id,
            titel: activeSourceDoc.title || activeSourceDoc.name || article.title,
            beschrijving: `Onderliggend verdiepend brondocument bij het artikel "${article.title}".`,
            category: article.category || "Nieuws",
            fileUrl: activeSourceDoc.url,
            fileName: activeSourceDoc.name,
            fileSize: activeSourceDoc.size,
            datum:
              article.createdAt || article.date
                ? new Date((article.createdAt || article.date) as string).toLocaleDateString("nl-NL", {
                    day: "numeric",
                    month: "long",
                    year: "numeric",
                  })
                : undefined,
          }}
        />
      )}
    </div>
  );
}
