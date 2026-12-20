import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useParams, Link, useNavigate, useLocation } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Video as VideoIcon,
  Calendar,
  MapPin,
  Tag,
  Share2,
  Copy,
  Check,
  ArrowLeft,
  ChevronUp,
  ChevronDown,
  Shuffle,
  Play,
  Pause,
  AlertCircle,
  Phone,
  User,
  Eye,
  BookOpen,
  ArrowRight,
  ExternalLink,
  RotateCcw,
  SkipForward,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { VideoPlayer } from "@/components/VideoPlayer";
import { getVideoThumbnail } from "@/lib/videoUtils";
import { getInitialPublicSnapshot } from "@/lib/publicSnapshotClient";
import { FractielidItem } from "@/components/FractielidWidget";
import { DEFAULT_FRACTIELEDEN } from "@/data/fractieleden";
import { hoofdstukken } from "@/data/partijprogramma";
import { ShareDialog } from "@/components/ShareDialog";
import { BelafspraakDialog } from "@/components/BelafspraakDialog";
import { toast } from "sonner";
import { createEphemeralVisitToken, createVideoEngagementController } from "@/lib/contentTracker";
import { usePartySettings } from "@/context/PartySettingsContext";

interface VideoItem {
  id: string;
  title: string;
  burgerraadslidTitle?: string;
  category?: string;
  date?: string;
  videoUrl?: string;
  subtitleUrl?: string;
  thumbnailUrl?: string;
  description?: string;
  fractieledenIds?: string[];
  wijkSlug?: string;
  views?: number;
  hoofdstukNr?: number | null;
  standpuntNr?: number | null;
  standpuntTitel?: string | null;
  isExplainer?: boolean;
  autoPlayNextVideoId?: string | null;
  relatedVideoIds?: string[];
}

const AUTOPLAY_DELAY_SECONDS = 10;
const VIDEO_TRANSITION_MIDPOINT_MS = 310;
const VIDEO_TRANSITION_TOTAL_MS = 680;

function formatVideoDisplayTitle(video: VideoItem, speakerName: string): {
  cleanTitle: string;
  displayTitle: string;
} {
  if (video.isExplainer) {
    const cleanExplainerTitle = (video.title || "Explainer")
      .trim()
      .replace(/^['"‘“](.*)['"’”]$/, "$1")
      .trim() || "Explainer";
    return {
      cleanTitle: cleanExplainerTitle,
      displayTitle: cleanExplainerTitle,
    };
  }

  let cleanTitle = (video.burgerraadslidTitle || video.title || "").trim();
  const escapedSpeaker = speakerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  cleanTitle = cleanTitle.replace(new RegExp(`^${escapedSpeaker}\\s+over\\s+`, "i"), "");
  cleanTitle = cleanTitle.replace(
    /^(?:videobijdrage|video bijdrage|videobijdragen|video-bijdrage|tussenkomst|bijdrage|inbreng|toelichting)\s*(?:over\s*)?/i,
    ""
  );
  cleanTitle = cleanTitle.replace(/^['"‘“](.*)['"’”]$/, "$1").trim() || "het raadsvoorstel";
  return {
    cleanTitle,
    displayTitle: `${speakerName} over ‘${cleanTitle}’`,
  };
}

/**
 * Clean straight-edged sliding brand curtain for smooth video-to-video page transitions
 * (inspired by the /login <-> /registreren transition).
 */
function VideoTransitionCurtain({
  direction,
  targetLabel,
  targetTitle,
}: {
  direction: "ltr" | "rtl";
  targetLabel: string;
  targetTitle?: string;
}) {
  const startX = direction === "ltr" ? "-100%" : "100%";
  const endX = direction === "ltr" ? "100%" : "-100%";

  return (
    <motion.div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 overflow-hidden"
      initial={{ opacity: 1 }}
      animate={{ opacity: [1, 1, 1, 0] }}
      transition={{
        duration: VIDEO_TRANSITION_TOTAL_MS / 1000,
        times: [0, 0.48, 0.9, 1],
        ease: "linear",
      }}
    >
      <motion.div
        className="absolute inset-0 bg-primary shadow-[0_0_40px_rgba(0,0,0,0.35)] flex items-center justify-center px-6"
        initial={{ x: startX }}
        animate={{ x: [startX, "0%", endX] }}
        transition={{
          duration: VIDEO_TRANSITION_TOTAL_MS / 1000,
          times: [0, 0.45, 1],
          ease: [0.65, 0, 0.35, 1],
        }}
      >
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(circle at 22% 18%, hsl(var(--accent) / 0.16), transparent 52%), linear-gradient(155deg, rgba(255,255,255,0.04) 0%, rgba(0,0,0,0.26) 100%)",
          }}
        />
        {targetTitle && (
          <motion.div
            className="relative z-10 text-center max-w-xl"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: [0, 1, 1, 0], y: [8, 0, 0, -6] }}
            transition={{
              duration: VIDEO_TRANSITION_TOTAL_MS / 1000,
              times: [0, 0.35, 0.65, 1],
              ease: "easeOut",
            }}
          >
            <div className="text-[11px] uppercase tracking-[0.2em] font-semibold !text-accent mb-2">
              {targetLabel}
            </div>
            <div className="font-display text-xl sm:text-2xl md:text-3xl font-bold !text-white leading-snug line-clamp-2">
              {targetTitle}
            </div>
          </motion.div>
        )}
      </motion.div>
    </motion.div>
  );
}

export default function VideoDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const prefersReducedMotion = useReducedMotion();
  const { settings: party, isDefaultOsl } = usePartySettings();
  const initialSnapshot = useMemo(() => getInitialPublicSnapshot(), []);
  const initialVideos: VideoItem[] = Array.isArray(initialSnapshot?.videos) ? initialSnapshot.videos : [];
  const initialTarget = useMemo(
    () => initialVideos.find((v) => String(v.id).toLowerCase() === String(id).toLowerCase()) || null,
    [initialVideos, id]
  );

  const [currentVideo, setCurrentVideo] = useState<VideoItem | null>(initialTarget);
  const [allVideos, setAllVideos] = useState<VideoItem[]>(initialVideos);
  const [fractieleden, setFractieleden] = useState<FractielidItem[]>(
    Array.isArray(initialSnapshot?.fractieleden) && initialSnapshot.fractieleden.length > 0
      ? initialSnapshot.fractieleden
      : DEFAULT_FRACTIELEDEN
  );
  const [loading, setLoading] = useState(!initialTarget);
  const [error, setError] = useState<string | null>(null);

  // Sharing states
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // Belafspraak state
  const [belOpen, setBelOpen] = useState(false);
  const [descExpanded, setDescExpanded] = useState(true);

  // End-screen ("Bekijk ook") + 10s autoplay countdown + smooth video-to-video transition states
  const [showEndScreen, setShowEndScreen] = useState(false);
  const [countdownSeconds, setCountdownSeconds] = useState<number | null>(null);
  const [countdownCancelled, setCountdownCancelled] = useState(false);
  const [replaySignal, setReplaySignal] = useState(0);
  const [videoTransition, setVideoTransition] = useState<{
    id: number;
    direction: "ltr" | "rtl";
    targetLabel: string;
    targetTitle?: string;
  } | null>(null);
  const transitionTimersRef = useRef<{ mid?: number; end?: number }>({});
  const isTransitioningRef = useRef(false);

  const shouldAutoPlay = Boolean((location.state as { autoPlay?: boolean } | null)?.autoPlay);

  // Clean up any active page transition timers on unmount
  useEffect(() => {
    return () => {
      if (transitionTimersRef.current.mid) window.clearTimeout(transitionTimersRef.current.mid);
      if (transitionTimersRef.current.end) window.clearTimeout(transitionTimersRef.current.end);
    };
  }, []);

  // Reset end-screen & countdown whenever video route changes
  useEffect(() => {
    setShowEndScreen(false);
    setCountdownSeconds(null);
    setCountdownCancelled(false);
    setReplaySignal(0);
  }, [id]);

  // Random carousel state for right column
  const [shuffledVideos, setShuffledVideos] = useState<VideoItem[]>(() => {
    if (!initialTarget) return [];
    const others = initialVideos.filter((v) => String(v.id) !== String(initialTarget.id));
    return [...others].sort(() => Math.random() - 0.5);
  });
  const [carouselPage, setCarouselPage] = useState(0);
  const ITEMS_PER_CAROUSEL_PAGE = 5;

  // 1. Fetch fractieleden
  useEffect(() => {
    fetch("/api/fractieleden")
      .then((res) => (res.ok ? res.json() : []))
      .then((data: FractielidItem[]) => {
        if (Array.isArray(data) && data.length > 0) {
          setFractieleden(data);
        }
      })
      .catch(() => {
        // Fallback already set
      });
  }, []);

  // 2. Fetch all videos & select current video (hydrates immediately from memory/snapshot when present)
  const allVideosRef = useRef<VideoItem[]>(initialVideos);
  useEffect(() => {
    allVideosRef.current = allVideos;
  }, [allVideos]);

  useEffect(() => {
    const snap = getInitialPublicSnapshot();
    const snapVideos: VideoItem[] = Array.isArray(snap?.videos) ? snap.videos : [];
    const cachedSource = allVideosRef.current.length > 0 ? allVideosRef.current : snapVideos;
    const cachedTarget =
      cachedSource.find((v) => String(v.id).toLowerCase() === String(id).toLowerCase()) || null;

    if (cachedTarget) {
      setCurrentVideo(cachedTarget);
      const others = cachedSource.filter((v) => String(v.id) !== String(cachedTarget.id));
      setShuffledVideos([...others].sort(() => Math.random() - 0.5));
      setCarouselPage(0);
      setError(null);
      setLoading(false);
    } else {
      setLoading(true);
      setError(null);
    }

    fetch("/api/videos")
      .then((res) => (res.ok ? res.json() : []))
      .then((videos: VideoItem[]) => {
        setAllVideos(videos);

        const target = videos.find((v) => String(v.id).toLowerCase() === String(id).toLowerCase());
        if (target) {
          setCurrentVideo(target);
          setError(null);
          // Initialiseer willekeurige volgorde voor alle overige video's van alle raadsleden (als nog niet gevuld)
          setShuffledVideos((prev) => {
            if (cachedTarget && prev.length > 0) return prev;
            const others = videos.filter((v) => String(v.id) !== String(target.id));
            return [...others].sort(() => Math.random() - 0.5);
          });
          if (!cachedTarget) {
            setCarouselPage(0);
          }
        } else {
          setError(`De opgevraagde video (ID: ${id}) kon niet worden gevonden.`);
        }
      })
      .catch((err) => {
        console.error("Fout bij ophalen van video:", err);
        if (!cachedTarget) {
          setError("Er is een fout opgetreden bij het laden van de video.");
        }
      })
      .finally(() => {
        setLoading(false);
      });
  }, [id]);

  // Update document title, meta description & client-side VideoObject JSON-LD on SPA navigation
  useEffect(() => {
    if (!currentVideo) return;

    const isExp = Boolean(currentVideo.isExplainer);
    const matchedSpeaker =
      !isExp && currentVideo.fractieledenIds && currentVideo.fractieledenIds.length > 0
        ? fractieleden.find((m) => String(m.id).toLowerCase() === String(currentVideo.fractieledenIds![0]).toLowerCase())
        : null;
    const spName = matchedSpeaker?.name || party.partyName;
    const { cleanTitle, displayTitle: formatted } = formatVideoDisplayTitle(currentVideo, spName);

    document.title = `${formatted} | ${party.partyName}`;

    const fullDesc = (currentVideo.description || "").trim();
    const defaultFallbackDesc = isExp
      ? `Bekijk deze explainer van ${party.partyName} over ${cleanTitle} in ${party.municipalityName}.`
      : `Bekijk hoe ${spName} spreekt over ‘${cleanTitle}’ in de gemeenteraad van ${party.municipalityName}.`;
    const shortDesc =
      fullDesc.length > 160
        ? `${fullDesc.slice(0, 157)}...`
        : fullDesc || defaultFallbackDesc;

    const metaDescEl = document.querySelector('meta[name="description"]');
    if (metaDescEl) {
      metaDescEl.setAttribute("content", shortDesc);
    }

    const origin = window.location.origin;
    const canonicalHref = `${origin}/video/${currentVideo.id}`;
    const canonicalEl = document.querySelector('link[rel="canonical"]');
    if (canonicalEl) {
      canonicalEl.setAttribute("href", canonicalHref);
    }

    const poster =
      getVideoThumbnail(
        currentVideo.videoUrl,
        currentVideo.thumbnailUrl,
        currentVideo.id,
        isExp ? undefined : matchedSpeaker?.id
      ) || `${origin}/api/videos/${currentVideo.id}/thumbnail.jpg`;
    const absPoster = poster.startsWith("http") ? poster : `${origin}${poster.startsWith("/") ? "" : "/"}${poster}`;

    const jsonLdId = "video-detail-client-jsonld";
    let scriptEl = document.getElementById(jsonLdId) as HTMLScriptElement | null;
    if (!scriptEl) {
      scriptEl = document.createElement("script");
      scriptEl.id = jsonLdId;
      scriptEl.type = "application/ld+json";
      document.head.appendChild(scriptEl);
    }
    const partyAltNames = isDefaultOsl
      ? ["OSL", "Onafhankelijk Steenwijkerland", "voorheen Lijst van Andel"]
      : [party.partyShortName, party.partyName].filter(Boolean);
    scriptEl.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "VideoObject",
      "name": formatted,
      "description": fullDesc || shortDesc,
      "thumbnailUrl": [absPoster],
      "uploadDate": currentVideo.date ? new Date(currentVideo.date).toISOString() : new Date().toISOString(),
      "inLanguage": "nl-NL",
      "url": canonicalHref,
      "author": isExp
        ? {
            "@type": "PoliticalParty",
            "name": party.partyName,
            "alternateName": partyAltNames,
            "url": origin,
          }
        : {
            "@type": "Person",
            "name": spName,
            "affiliation": {
              "@type": "PoliticalParty",
              "name": party.partyName,
              "alternateName": partyAltNames,
            },
          },
      "publisher": {
        "@type": "PoliticalParty",
        "name": party.partyName,
        "alternateName": partyAltNames,
        "url": origin,
      },
      "contentLocation": {
        "@type": "AdministrativeArea",
        "name": currentVideo.wijkSlug ? `${currentVideo.wijkSlug}, ${party.municipalityName}` : party.municipalityName,
      },
    });

    return () => {
      const existing = document.getElementById(jsonLdId);
      if (existing) existing.remove();
    };
  }, [currentVideo, fractieleden, party, isDefaultOsl]);

  // Gekoppelde spreker (raadslid / burgerraadslid) — Explainers hebben bewust geen spreker
  const speaker = useMemo(() => {
    if (!currentVideo || currentVideo.isExplainer) {
      return null;
    }
    if (!currentVideo.fractieledenIds || currentVideo.fractieledenIds.length === 0) {
      return fractieleden[0] || null;
    }
    const targetId = String(currentVideo.fractieledenIds[0]).toLowerCase();
    return (
      fractieleden.find(
        (m) =>
          String(m.id).toLowerCase() === targetId ||
          m.name.toLowerCase().includes(targetId)
      ) || fractieleden[0]
    );
  }, [currentVideo, fractieleden]);

  // AVG-proof privacyvriendelijke meting: gedeeld sessietoken tussen videopagina en speler
  const videoVisitToken = useMemo(() => createEphemeralVisitToken(), [currentVideo?.id]);
  const effectiveSpeakerId = currentVideo?.isExplainer
    ? undefined
    : (speaker?.id || currentVideo?.fractieledenIds?.[0]);

  useEffect(() => {
    if (!currentVideo?.id) return;
    const controller = createVideoEngagementController({
      videoId: currentVideo.id,
      title: currentVideo.isExplainer
        ? currentVideo.title
        : (currentVideo.burgerraadslidTitle || currentVideo.title),
      memberId: effectiveSpeakerId,
      visitToken: videoVisitToken,
      countPageDwell: true,
    });
    return () => {
      controller.destroy();
    };
  }, [
    currentVideo?.id,
    currentVideo?.isExplainer,
    currentVideo?.burgerraadslidTitle,
    currentVideo?.title,
    effectiveSpeakerId,
    videoVisitToken,
  ]);

  // Gekoppeld standpunt uit het partijprogramma
  const linkedStandpunt = useMemo(() => {
    if (!currentVideo || !currentVideo.hoofdstukNr || !currentVideo.standpuntNr) {
      return null;
    }
    const hNr = Number(currentVideo.hoofdstukNr);
    const sNr = Number(currentVideo.standpuntNr);
    const hoofdstuk = hoofdstukken.find((h) => h.nr === hNr);
    const standpunt = hoofdstuk?.standpunten.find((s) => s.nr === sNr);
    if (!hoofdstuk || !standpunt) return null;
    return { hoofdstuk, standpunt };
  }, [currentVideo]);

  // Helper om een spreker voor een willekeurige video in de carrousel te vinden
  const getSpeakerForVideo = useCallback(
    (vid: VideoItem): FractielidItem | null => {
      if (vid.isExplainer) return null;
      if (!vid.fractieledenIds || vid.fractieledenIds.length === 0) return null;
      const targetId = String(vid.fractieledenIds[0]).toLowerCase();
      return (
        fractieleden.find((m) => String(m.id).toLowerCase() === targetId) ||
        DEFAULT_FRACTIELEDEN.find((m) => String(m.id).toLowerCase() === targetId) ||
        null
      );
    },
    [fractieleden]
  );

  // Willekeurige carrousel navigatie
  const totalCarouselPages = Math.ceil(shuffledVideos.length / ITEMS_PER_CAROUSEL_PAGE) || 1;

  const goToPrevCarousel = useCallback(() => {
    if (totalCarouselPages <= 1) return;
    setCarouselPage((p) => (p - 1 + totalCarouselPages) % totalCarouselPages);
  }, [totalCarouselPages]);

  const goToNextCarousel = useCallback(() => {
    if (totalCarouselPages <= 1) return;
    setCarouselPage((p) => (p + 1) % totalCarouselPages);
  }, [totalCarouselPages]);

  const shuffleVideos = useCallback(() => {
    if (!currentVideo) return;
    const others = allVideos.filter((v) => String(v.id) !== String(currentVideo.id));
    const randomized = [...others].sort(() => Math.random() - 0.5);
    setShuffledVideos(randomized);
    setCarouselPage(0);
    toast.success("Video's opnieuw willekeurig geschud!");
  }, [allVideos, currentVideo]);

  // Strict opt-in: resolve configured 10s autoplay next video ONLY if explicitly configured
  const autoPlayNextVideo = useMemo(() => {
    if (!currentVideo?.autoPlayNextVideoId) return null;
    const targetId = String(currentVideo.autoPlayNextVideoId).trim();
    if (!targetId || targetId === String(currentVideo.id)) return null;
    return allVideos.find((v) => String(v.id) === targetId) || null;
  }, [currentVideo, allVideos]);

  // Strict opt-in: resolve configured YouTube-style 'Bekijk ook' end-screen videos ONLY if explicitly configured
  const endScreenRelatedVideos = useMemo(() => {
    if (!currentVideo || !Array.isArray(currentVideo.relatedVideoIds) || currentVideo.relatedVideoIds.length === 0) {
      return [];
    }
    const seen = new Set<string>();
    const resolved: VideoItem[] = [];
    for (const rawId of currentVideo.relatedVideoIds) {
      const targetId = String(rawId || "").trim();
      if (!targetId || targetId === String(currentVideo.id) || seen.has(targetId)) continue;
      const found = allVideos.find((v) => String(v.id) === targetId);
      if (found) {
        seen.add(targetId);
        resolved.push(found);
      }
      if (resolved.length >= 6) break;
    }
    return resolved;
  }, [currentVideo, allVideos]);

  const hasEndScreenConfig = Boolean(autoPlayNextVideo) || endScreenRelatedVideos.length > 0;

  // Smooth video-to-video page transition (matching /login <-> /registreren sliding curtain)
  const navigateToVideo = useCallback(
    (
      targetVideo: VideoItem,
      options?: { autoPlay?: boolean; direction?: "ltr" | "rtl"; label?: string }
    ) => {
      if (!targetVideo?.id || String(targetVideo.id) === String(id)) return;
      if (isTransitioningRef.current) return;

      const wantAutoPlay = Boolean(options?.autoPlay);
      const direction = options?.direction || "ltr";
      const targetSpeaker = getSpeakerForVideo(targetVideo);
      const targetSpeakerName = targetSpeaker?.name || party.partyName || "Onafhankelijk Steenwijkerland";
      const { displayTitle: targetDisplayTitle } = formatVideoDisplayTitle(
        targetVideo,
        targetSpeakerName
      );

      setCountdownSeconds(null);

      if (prefersReducedMotion) {
        setShowEndScreen(false);
        navigate(`/video/${targetVideo.id}`, {
          state: { autoPlay: wantAutoPlay },
        });
        return;
      }

      isTransitioningRef.current = true;
      if (transitionTimersRef.current.mid) window.clearTimeout(transitionTimersRef.current.mid);
      if (transitionTimersRef.current.end) window.clearTimeout(transitionTimersRef.current.end);

      setVideoTransition({
        id: Date.now(),
        direction,
        targetLabel: options?.label || (wantAutoPlay ? "Volgende video" : "Video laden"),
        targetTitle: targetDisplayTitle,
      });

      transitionTimersRef.current.mid = window.setTimeout(() => {
        setShowEndScreen(false);
        navigate(`/video/${targetVideo.id}`, {
          state: { autoPlay: wantAutoPlay },
        });
      }, VIDEO_TRANSITION_MIDPOINT_MS);

      transitionTimersRef.current.end = window.setTimeout(() => {
        setVideoTransition(null);
        isTransitioningRef.current = false;
      }, VIDEO_TRANSITION_TOTAL_MS);
    },
    [id, getSpeakerForVideo, party.partyName, prefersReducedMotion, navigate]
  );

  // Trigger end-screen / 10s countdown ONLY if configured on this video
  const handleVideoEnded = useCallback(() => {
    if (!hasEndScreenConfig) return;
    setShowEndScreen(true);
    setCountdownCancelled(false);
    if (autoPlayNextVideo) {
      setCountdownSeconds(AUTOPLAY_DELAY_SECONDS);
    } else {
      setCountdownSeconds(null);
    }
  }, [hasEndScreenConfig, autoPlayNextVideo]);

  const handleVideoPlayStart = useCallback(() => {
    setShowEndScreen(false);
    setCountdownSeconds(null);
    setCountdownCancelled(false);
  }, []);

  const handleReplayVideo = useCallback(() => {
    setShowEndScreen(false);
    setCountdownSeconds(null);
    setCountdownCancelled(false);
    setReplaySignal((n) => n + 1);
  }, []);

  const handleCancelAutoPlay = useCallback(() => {
    setCountdownSeconds(null);
    setCountdownCancelled(true);
    // If there are no 'Bekijk ook' tiles configured, close the overlay completely so player stays clean
    if (endScreenRelatedVideos.length === 0) {
      setShowEndScreen(false);
    }
  }, [endScreenRelatedVideos.length]);

  // 10-second countdown ticker for configured autoPlayNextVideo
  useEffect(() => {
    if (!showEndScreen || !autoPlayNextVideo || countdownSeconds === null || countdownCancelled) {
      return;
    }
    if (countdownSeconds <= 0) {
      navigateToVideo(autoPlayNextVideo, {
        autoPlay: true,
        direction: "ltr",
        label: "Automatisch vervolg",
      });
      return;
    }
    const timer = window.setTimeout(() => {
      setCountdownSeconds((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [showEndScreen, autoPlayNextVideo, countdownSeconds, countdownCancelled, navigateToVideo]);

  // URL voor delen
  const shareUrl = typeof window !== "undefined" ? `${window.location.origin}/video/${id}` : "";

  const handleCopyLink = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      toast.success("Link gekopieerd naar klembord!");
      setTimeout(() => setCopied(false), 2500);
    }
  };

  if (loading) {
    return (
      <div className="container max-w-7xl mx-auto px-4 sm:px-6 py-12 min-h-[75vh]">
        <div className="h-4 w-40 bg-muted/60 rounded mb-8 animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-8 space-y-4">
            <div className="aspect-video bg-muted/70 rounded-xl animate-pulse" />
            <div className="h-8 bg-muted/60 rounded w-3/4 animate-pulse" />
            <div className="h-4 bg-muted/40 rounded w-1/3 animate-pulse" />
          </div>
          <div className="lg:col-span-4 space-y-3">
            <div className="h-6 bg-muted/60 rounded w-1/2 animate-pulse" />
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="flex gap-3 h-20 bg-muted/40 rounded p-2 animate-pulse">
                <div className="w-28 bg-muted/70 rounded shrink-0" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="h-3 bg-muted/60 rounded w-4/5" />
                  <div className="h-3 bg-muted/40 rounded w-1/2" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error || !currentVideo) {
    return (
      <div className="container max-w-xl mx-auto px-4 py-24 text-center">
        <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-destructive/10 text-destructive flex items-center justify-center">
          <AlertCircle className="w-8 h-8" />
        </div>
        <h1 className="font-display text-3xl mb-3">Video niet gevonden</h1>
        <p className="text-muted-foreground text-sm mb-6 leading-relaxed">
          {error || "De opgevraagde videobijdrage is niet beschikbaar of verplaatst."}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button asChild className="bg-primary hover:bg-primary/90 font-semibold text-xs uppercase tracking-wider">
            <Link to="/fractie">
              <ArrowLeft className="w-4 h-4 mr-2" /> Bekijk fractieleden
            </Link>
          </Button>
          <Button asChild variant="outline" className="text-xs uppercase tracking-wider">
            <Link to="/nieuws">Naar nieuwsberichten</Link>
          </Button>
        </div>
      </div>
    );
  }

  const isExplainer = Boolean(currentVideo.isExplainer);
  const speakerName = speaker?.name || party.partyName || "Onafhankelijk Steenwijkerland";
  const { cleanTitle: cleanVideoTitle, displayTitle } = formatVideoDisplayTitle(
    currentVideo,
    speakerName
  );
  const formattedWijkLabel = currentVideo.wijkSlug
    ? currentVideo.wijkSlug
        .split("-")
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
    : "";

  const effectivePoster =
    getVideoThumbnail(
      currentVideo.videoUrl,
      currentVideo.thumbnailUrl,
      currentVideo.id,
      isExplainer ? undefined : speaker?.id
    ) ||
    (isExplainer
      ? `/api/videos/${currentVideo.id}/thumbnail.jpg`
      : `/api/videos/${currentVideo.id}/thumbnail.jpg?personId=${encodeURIComponent(speaker?.id || "")}`);

  const formattedDate = currentVideo.date
    ? new Date(currentVideo.date).toLocaleDateString("nl-NL", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : "Recent";

  const isBurger =
    !isExplainer &&
    (speaker?.type?.toLowerCase() === "burgerraadslid" ||
      speaker?.role?.toLowerCase().includes("burgerraadslid"));

  // Huidige zichtbare video's in de verticale carrousel
  const visibleCarouselVideos = shuffledVideos.slice(
    carouselPage * ITEMS_PER_CAROUSEL_PAGE,
    (carouselPage + 1) * ITEMS_PER_CAROUSEL_PAGE
  );

  // Build optional YouTube-style End-Screen overlay (only rendered when configured & video ended)
  const endScreenOverlayNode =
    showEndScreen && hasEndScreenConfig ? (() => {
      const nextSpeaker = autoPlayNextVideo ? getSpeakerForVideo(autoPlayNextVideo) : null;
      const nextSpeakerName = nextSpeaker?.name || party.partyName || "Onafhankelijk Steenwijkerland";
      const nextFormatted = autoPlayNextVideo
        ? formatVideoDisplayTitle(autoPlayNextVideo, nextSpeakerName)
        : null;
      const nextPoster = autoPlayNextVideo
        ? getVideoThumbnail(
            autoPlayNextVideo.videoUrl,
            autoPlayNextVideo.thumbnailUrl,
            autoPlayNextVideo.id,
            nextSpeaker?.id
          ) || `/api/videos/${autoPlayNextVideo.id}/thumbnail.jpg`
        : "";

      const countdownActive =
        Boolean(autoPlayNextVideo) && countdownSeconds !== null && !countdownCancelled;
      const progressRatio = countdownActive
        ? Math.max(0, Math.min(1, (countdownSeconds ?? 0) / AUTOPLAY_DELAY_SECONDS))
        : 0;
      const ringRadius = 18;
      const ringCircumference = 2 * Math.PI * ringRadius;
      const ringDashOffset = ringCircumference * (1 - progressRatio);

      const relatedGridClass =
        endScreenRelatedVideos.length === 1
          ? "grid-cols-1 max-w-sm mx-auto"
          : endScreenRelatedVideos.length === 2
            ? "grid-cols-2 max-w-2xl mx-auto"
            : "grid-cols-2 sm:grid-cols-3";

      return (
        <motion.div
          key={`endscreen-${currentVideo.id}`}
          initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25 }}
          className="absolute inset-0 z-20 bg-neutral-950/92 backdrop-blur-md text-white flex flex-col justify-between p-3 sm:p-5 overflow-y-auto"
          role="region"
          aria-label="Eindscherm met vervolgvideo's"
        >
          {/* CASE 1: Alleen automatisch vervolg (geen 'Bekijk ook'-tegels) */}
          {autoPlayNextVideo && endScreenRelatedVideos.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center max-w-md mx-auto w-full gap-3 sm:gap-4">
              <div className="flex items-center gap-3">
                <div className="relative w-12 h-12 shrink-0 flex items-center justify-center">
                  <svg className="w-12 h-12 -rotate-90" viewBox="0 0 44 44" aria-hidden="true">
                    <circle
                      cx="22"
                      cy="22"
                      r={ringRadius}
                      fill="none"
                      stroke="rgba(255,255,255,0.16)"
                      strokeWidth="3"
                    />
                    <circle
                      cx="22"
                      cy="22"
                      r={ringRadius}
                      fill="none"
                      stroke="hsl(var(--accent))"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringDashOffset}
                      className="transition-[stroke-dashoffset] duration-700 ease-linear"
                    />
                  </svg>
                  <span className="absolute text-sm font-bold tabular-nums !text-white">
                    {countdownSeconds ?? 0}
                  </span>
                </div>
                <div className="text-left">
                  <div className="text-[11px] uppercase tracking-wider font-semibold !text-accent">
                    Volgende video
                  </div>
                  <div className="text-xs text-white/80 tabular-nums">
                    Speelt automatisch af over {countdownSeconds ?? 0}{" "}
                    {(countdownSeconds ?? 0) === 1 ? "seconde" : "seconden"}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  navigateToVideo(autoPlayNextVideo, {
                    autoPlay: true,
                    direction: "ltr",
                    label: "Volgende video",
                  })
                }
                className="group w-full max-w-xs rounded-lg overflow-hidden border border-white/15 hover:border-accent/80 bg-black text-left transition-all shadow-lg cursor-pointer"
              >
                <div className="aspect-video relative overflow-hidden">
                  <img
                    src={nextPoster}
                    alt={nextFormatted?.displayTitle || autoPlayNextVideo.title}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105 opacity-90 group-hover:opacity-100"
                    onError={(e) => {
                      (e.target as HTMLImageElement).src = "/assets/markt-steenwijk.jpg";
                    }}
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent flex items-center justify-center">
                    <div className="w-11 h-11 rounded-full bg-accent text-accent-foreground flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform">
                      <Play className="w-5 h-5 fill-current ml-0.5" />
                    </div>
                  </div>
                </div>
                <div className="p-2.5 bg-neutral-900/95">
                  <div className="font-display text-xs sm:text-sm font-bold !text-white line-clamp-2 leading-snug group-hover:!text-accent transition-colors">
                    {nextFormatted?.displayTitle || autoPlayNextVideo.title}
                  </div>
                </div>
              </button>

              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() =>
                    navigateToVideo(autoPlayNextVideo, {
                      autoPlay: true,
                      direction: "ltr",
                      label: "Volgende video",
                    })
                  }
                  className="bg-accent text-accent-foreground hover:bg-accent/90 font-semibold text-xs h-8 px-3.5 cursor-pointer"
                >
                  <SkipForward className="w-3.5 h-3.5 mr-1.5" />
                  Nu afspelen
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleCancelAutoPlay}
                  className="border-white/25 bg-white/5 hover:bg-white/15 text-white hover:text-white text-xs h-8 px-3 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5 mr-1" />
                  Annuleren
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={handleReplayVideo}
                  className="text-white/80 hover:text-white hover:bg-white/10 text-xs h-8 px-2.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5 mr-1" />
                  Opnieuw
                </Button>
              </div>
            </div>
          ) : (
            /* CASE 2 & 3: 'Bekijk ook' tegeloverzicht (met of zonder 10s automatisch vervolg erboven) */
            <div className="flex flex-col h-full justify-between gap-2.5 sm:gap-3">
              {/* Bovenbalk: compact 10s autoplay-vervolg óf simpele 'Bekijk ook' titel */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10 shrink-0">
                {autoPlayNextVideo && countdownActive ? (
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div className="relative w-9 h-9 shrink-0 flex items-center justify-center">
                      <svg className="w-9 h-9 -rotate-90" viewBox="0 0 44 44" aria-hidden="true">
                        <circle
                          cx="22"
                          cy="22"
                          r={ringRadius}
                          fill="none"
                          stroke="rgba(255,255,255,0.18)"
                          strokeWidth="3.5"
                        />
                        <circle
                          cx="22"
                          cy="22"
                          r={ringRadius}
                          fill="none"
                          stroke="hsl(var(--accent))"
                          strokeWidth="3.5"
                          strokeLinecap="round"
                          strokeDasharray={ringCircumference}
                          strokeDashoffset={ringDashOffset}
                          className="transition-[stroke-dashoffset] duration-700 ease-linear"
                        />
                      </svg>
                      <span className="absolute text-xs font-bold tabular-nums !text-white">
                        {countdownSeconds}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[10px] uppercase tracking-wider font-semibold !text-accent">
                        Volgende video over {countdownSeconds}s
                      </div>
                      <div className="text-xs font-semibold !text-white truncate">
                        {nextFormatted?.displayTitle || autoPlayNextVideo.title}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          navigateToVideo(autoPlayNextVideo, {
                            autoPlay: true,
                            direction: "ltr",
                            label: "Volgende video",
                          })
                        }
                        className="px-2.5 py-1 rounded bg-accent text-accent-foreground hover:bg-accent/90 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
                      >
                        <SkipForward className="w-3 h-3" />
                        <span>Nu afspelen</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleCancelAutoPlay}
                        className="px-2 py-1 rounded border border-white/20 bg-white/5 hover:bg-white/15 text-white text-[11px] font-medium transition-colors cursor-pointer"
                      >
                        Annuleren
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 min-w-0">
                    <h2 className="font-display text-sm sm:text-base font-bold !text-white tracking-wide">
                      Bekijk ook
                    </h2>
                    {countdownCancelled && autoPlayNextVideo && (
                      <span className="text-[11px] text-white/60">
                        • Automatisch vervolg geannuleerd
                      </span>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleReplayVideo}
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-white/85 hover:text-white bg-white/10 hover:bg-white/20 px-2.5 py-1 rounded transition-colors shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Opnieuw afspelen</span>
                </button>
              </div>

              {/* Subkop wanneer zowel 10s autoplay als 'Bekijk ook' actief zijn */}
              {autoPlayNextVideo && countdownActive && (
                <div className="text-[11px] uppercase tracking-wider font-semibold text-white/75 -mb-1 shrink-0">
                  Bekijk ook
                </div>
              )}

              {/* YouTube-stijl 'Bekijk ook' tegeloverzicht */}
              <div className={`grid ${relatedGridClass} gap-2 sm:gap-3 my-auto w-full`}>
                {endScreenRelatedVideos.map((relVid) => {
                  const relSpeaker = getSpeakerForVideo(relVid);
                  const relSpeakerName =
                    relSpeaker?.name || party.partyName || "Onafhankelijk Steenwijkerland";
                  const { displayTitle: relTitle } = formatVideoDisplayTitle(
                    relVid,
                    relSpeakerName
                  );
                  const relPoster =
                    getVideoThumbnail(
                      relVid.videoUrl,
                      relVid.thumbnailUrl,
                      relVid.id,
                      relSpeaker?.id
                    ) || `/api/videos/${relVid.id}/thumbnail.jpg`;

                  return (
                    <button
                      key={relVid.id}
                      type="button"
                      onClick={() =>
                        navigateToVideo(relVid, {
                          autoPlay: true,
                          direction: "ltr",
                          label: "Bekijk ook",
                        })
                      }
                      className="group relative aspect-video rounded-lg overflow-hidden border border-white/15 hover:border-accent/85 bg-black text-left shadow-md transition-all focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer"
                      title={relTitle}
                    >
                      <img
                        src={relPoster}
                        alt={relTitle}
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105 opacity-85 group-hover:opacity-100"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = "/assets/markt-steenwijk.jpg";
                        }}
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-black/10 group-hover:via-black/15 transition-colors" />
                      <div className="absolute inset-0 flex items-center justify-center opacity-85 group-hover:opacity-100 transition-opacity">
                        <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-accent/90 text-accent-foreground flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform">
                          <Play className="w-4 h-4 fill-current ml-0.5" />
                        </div>
                      </div>
                      <div className="absolute inset-x-0 bottom-0 p-2 sm:p-2.5">
                        <div className="font-display text-[11px] sm:text-xs font-bold !text-white line-clamp-2 leading-tight group-hover:!text-accent transition-colors">
                          {relTitle}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </motion.div>
      );
    })() : null;

  return (
    <div className="min-h-screen bg-background relative">
      {/* Smooth sliding brand curtain during video-to-video transitions */}
      <AnimatePresence>
        {videoTransition && (
          <VideoTransitionCurtain
            key={videoTransition.id}
            direction={videoTransition.direction}
            targetLabel={videoTransition.targetLabel}
            targetTitle={videoTransition.targetTitle}
          />
        )}
      </AnimatePresence>

      <motion.div
        key={currentVideo.id}
        initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        className="container max-w-7xl mx-auto px-4 sm:px-6 py-6 md:py-10"
      >
        {/* Navigatie / Terug-knop */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
          <nav aria-label="Kruimelpad" className="flex items-center gap-2">
            <Link to="/" className="hover:text-accent transition-colors">
              Home
            </Link>
            <span>/</span>
            {isExplainer ? (
              currentVideo.wijkSlug ? (
                <>
                  <Link to="/wijken-en-kernen" className="hover:text-accent transition-colors">
                    Wijken &amp; Kernen
                  </Link>
                  <span>/</span>
                  <Link
                    to={`/wijken-en-kernen/${currentVideo.wijkSlug}`}
                    className="hover:text-accent transition-colors"
                  >
                    {formattedWijkLabel}
                  </Link>
                </>
              ) : (
                <Link to="/nieuws" className="hover:text-accent transition-colors">
                  Explainers &amp; Nieuws
                </Link>
              )
            ) : (
              <>
                <Link to="/fractie" className="hover:text-accent transition-colors">
                  Fractie
                </Link>
                {speaker && (
                  <>
                    <span>/</span>
                    <Link
                      to={`/raadsleden/${speaker.id}`}
                      className="hover:text-accent transition-colors"
                    >
                      {speaker.name}
                    </Link>
                  </>
                )}
              </>
            )}
            <span>/</span>
            <span className="text-foreground font-medium truncate max-w-[200px] sm:max-w-md">
              {displayTitle}
            </span>
          </nav>

          <Link
            to={
              isExplainer
                ? currentVideo.wijkSlug
                  ? `/wijken-en-kernen/${currentVideo.wijkSlug}`
                  : "/nieuws"
                : speaker
                  ? `/raadsleden/${speaker.id}`
                  : "/fractie"
            }
            className="inline-flex items-center gap-1.5 font-semibold text-accent hover:text-accent/80 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>
              Terug naar{" "}
              {isExplainer
                ? currentVideo.wijkSlug
                  ? formattedWijkLabel
                  : "overzicht"
                : speaker
                  ? speaker.name
                  : "overzicht"}
            </span>
          </Link>
        </div>

        {/* Hoofdindeling: Video links (8 cols), Standpunt & Willekeurige carrousel rechts (4 cols) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
          {/* LINKER KOLOM: Grote videospeler, titel, deelknoppen, beschrijving en spreker profiel */}
          <div className="lg:col-span-8 space-y-6">
            {/* Videospeler container */}
            <div className="aspect-video bg-black rounded-xl overflow-hidden shadow-2xl relative border border-border">
              <VideoPlayer
                key={currentVideo.id}
                url={currentVideo.videoUrl}
                title={displayTitle}
                poster={effectivePoster}
                subtitleUrl={currentVideo.subtitleUrl}
                hasBurnedSubtitles={Boolean((currentVideo as any).hasBurnedSubtitles)}
                videoId={currentVideo.id}
                memberId={effectiveSpeakerId}
                visitToken={videoVisitToken}
                autoPlay={shouldAutoPlay}
                onEnded={handleVideoEnded}
                onPlayStart={handleVideoPlayStart}
                replaySignal={replaySignal}
                endScreenOverlay={endScreenOverlayNode}
              />
            </div>

            {/* Titel en Metadata */}
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground mb-2.5">
                <span className="px-2.5 py-0.5 rounded-sm bg-accent/15 border border-accent/30 text-[11px] uppercase tracking-wider text-accent font-semibold flex items-center gap-1">
                  <Tag className="w-3 h-3" />
                  {currentVideo.category || (isExplainer ? "Explainer" : isBurger ? "Burgerraadslid" : "Raadsdebat")}
                </span>

                <span className="flex items-center gap-1">
                  <Calendar className="w-3 h-3 text-muted-foreground" />
                  <span>{formattedDate}</span>
                </span>

                {currentVideo.wijkSlug && (
                  <Link
                    to={`/wijken-en-kernen/${currentVideo.wijkSlug}`}
                    className="flex items-center gap-1 text-muted-foreground hover:text-accent transition-colors"
                  >
                    <MapPin className="w-3 h-3 text-accent" />
                    <span className="capitalize">{currentVideo.wijkSlug.replace(/-/g, " ")}</span>
                  </Link>
                )}

                {linkedStandpunt && (
                  <Link
                    to={`/standpunten?hoofdstuk=${linkedStandpunt.hoofdstuk.nr}&standpunt=${linkedStandpunt.standpunt.nr}`}
                    className="flex items-center gap-1 text-muted-foreground hover:text-accent transition-colors"
                  >
                    <BookOpen className="w-3 h-3 text-accent" />
                    <span>
                      Standpunt H{linkedStandpunt.hoofdstuk.nr}.{linkedStandpunt.standpunt.nr}
                    </span>
                  </Link>
                )}
              </div>

              <h1 className="font-display text-2xl sm:text-3xl md:text-4xl font-bold text-foreground leading-tight">
                {displayTitle}
              </h1>
            </div>

            {/* Actiebalk: Alleen de deelknop met alle opties in de dialoog */}
            <div className="py-2.5 px-4 bg-card rounded-lg border border-border flex items-center justify-between gap-3 shadow-sm">
              <span className="text-xs text-muted-foreground font-medium">
                {isExplainer
                  ? "Vind je deze explainer waardevol? Deel hem met anderen:"
                  : "Vind je deze bijdrage waardevol? Deel hem met anderen:"}
              </span>
              <Button
                type="button"
                onClick={() => setShareDialogOpen(true)}
                variant="outline"
                size="sm"
                className="border-border hover:border-accent text-foreground hover:text-accent font-semibold text-xs gap-2 shrink-0 cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5 text-accent" />
                <span>Video delen</span>
              </Button>
            </div>

            {/* Beschrijving */}
            {currentVideo.description && (
              <div className="bg-card rounded-lg border border-border p-5 shadow-sm space-y-3">
                <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                  Toelichting & Context
                </h3>
                <div
                  className={`text-sm text-foreground/90 leading-relaxed whitespace-pre-wrap ${
                    !descExpanded && currentVideo.description.length > 250
                      ? "line-clamp-3"
                      : ""
                  }`}
                >
                  {currentVideo.description}
                </div>
                {currentVideo.description.length > 250 && (
                  <button
                    type="button"
                    onClick={() => setDescExpanded(!descExpanded)}
                    className="text-xs font-semibold text-accent hover:underline cursor-pointer"
                  >
                    {descExpanded ? "Toon minder" : "Toon meer..."}
                  </button>
                )}
              </div>
            )}

            {/* Spreker / Raadslid Profielbalk (zoals kanaalbox in FVD referentie) */}
            {speaker && (
              <div className="bg-gradient-to-r from-card via-card to-secondary/30 rounded-xl border border-border p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm">
                <div className="flex items-center gap-3.5 min-w-0">
                  <Link
                    to={`/raadsleden/${speaker.id}`}
                    className="w-14 h-14 rounded-full overflow-hidden bg-muted border-2 border-accent/40 shrink-0 hover:border-accent transition-colors block"
                    title={`Bekijk profiel van ${speaker.name}`}
                  >
                    {speaker.imgUrl ? (
                      <img
                        src={speaker.imgUrl}
                        alt={speaker.name}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = "/assets/silhouette.png";
                        }}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-accent/20 text-accent font-bold">
                        {speaker.name.charAt(0)}
                      </div>
                    )}
                  </Link>

                  <div>
                    <h3 className="font-display text-lg font-bold hover:text-accent transition-colors">
                      <Link to={`/raadsleden/${speaker.id}`}>{speaker.name}</Link>
                    </h3>
                    <p className="text-xs text-muted-foreground flex items-center gap-1.5 mt-0.5">
                      <span className="font-semibold text-accent uppercase tracking-wider text-[10px]">
                        {isBurger ? "Burgerraadslid" : (speaker.role || "Gemeenteraadslid")}
                      </span>
                      <span>•</span>
                      <span>Onafhankelijk Steenwijkerland (OSL)</span>
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 self-stretch sm:self-auto shrink-0">
                  <Button
                    asChild
                    variant="outline"
                    size="sm"
                    className="text-xs uppercase tracking-wider font-semibold border-border hover:border-accent"
                  >
                    <Link to={`/raadsleden/${speaker.id}`}>
                      <span>Bekijk profiel & alle video's</span>
                    </Link>
                  </Button>

                  <Button
                    size="sm"
                    onClick={() => setBelOpen(true)}
                    className="bg-accent text-accent-foreground hover:bg-accent/90 text-xs uppercase tracking-wider font-semibold flex items-center gap-1.5"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    <span>Belafspraak</span>
                  </Button>
                </div>
              </div>
            )}

            {/* Explainer contextbalk (zonder raadslid) */}
            {isExplainer && (
              <div className="bg-gradient-to-r from-card via-card to-secondary/30 rounded-xl border border-border p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-12 h-12 rounded-xl bg-accent/15 border border-accent/30 flex items-center justify-center text-accent shrink-0">
                    <VideoIcon className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[10px] font-semibold uppercase tracking-widest text-accent">
                      Explainer • {party.partyName}
                    </div>
                    <h3 className="font-display text-base sm:text-lg font-bold text-foreground leading-snug">
                      {currentVideo.wijkSlug
                        ? `Uitleg over een casus in ${formattedWijkLabel}`
                        : `Achtergrond & uitleg voor ${party.municipalityName}`}
                    </h3>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Heldere toelichting op wat er speelt en wat dit betekent voor inwoners.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 self-stretch sm:self-auto shrink-0">
                  {currentVideo.wijkSlug && (
                    <Button
                      asChild
                      size="sm"
                      className="bg-accent text-accent-foreground hover:bg-accent/90 text-xs uppercase tracking-wider font-semibold"
                    >
                      <Link to={`/wijken-en-kernen/${currentVideo.wijkSlug}`}>
                        <MapPin className="w-3.5 h-3.5 mr-1.5" />
                        <span>Meer over {formattedWijkLabel}</span>
                      </Link>
                    </Button>
                  )}
                  <Button
                    asChild
                    variant="outline"
                    size="sm"
                    className="text-xs uppercase tracking-wider font-semibold border-border hover:border-accent"
                  >
                    <Link to="/standpunten">
                      <span>Bekijk standpunten</span>
                    </Link>
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* RECHTER KOLOM: Gekoppeld Standpunt (boven Meer Video's) + Verticale Carrousel */}
          <aside
            className="lg:col-span-4 space-y-6"
            aria-label="Gekoppeld standpunt en meer video's"
          >
            {/* Gekoppeld Standpunt (boven Meer Video's) */}
            {linkedStandpunt && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
                  <div className="min-w-0">
                    <h2 className="font-display text-xl font-bold flex items-center gap-2">
                      <BookOpen className="w-5 h-5 text-accent shrink-0" />
                      <span>Gekoppeld Standpunt</span>
                    </h2>
                    <p className="text-[11px] text-muted-foreground truncate">
                      Hoofdstuk {linkedStandpunt.hoofdstuk.nr}: {linkedStandpunt.hoofdstuk.titel}
                    </p>
                  </div>
                  <span className="px-2 py-0.5 rounded-sm bg-accent/15 border border-accent/30 text-[11px] font-bold text-accent shrink-0">
                    H{linkedStandpunt.hoofdstuk.nr}.{linkedStandpunt.standpunt.nr}
                  </span>
                </div>

                <div className="bg-card border border-accent/30 rounded-xl p-4 sm:p-5 shadow-sm space-y-3.5">
                  <div className="flex items-start gap-3">
                    <div className="font-display text-2xl sm:text-3xl text-accent leading-none shrink-0 pt-0.5">
                      {linkedStandpunt.standpunt.nr.toString().padStart(2, "0")}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] uppercase tracking-widest text-accent font-semibold mb-0.5">
                        Ons standpunt
                      </div>
                      <h3 className="font-display text-lg sm:text-xl font-bold text-foreground leading-snug">
                        {linkedStandpunt.standpunt.titel}
                      </h3>
                    </div>
                  </div>

                  <p className="text-xs sm:text-sm text-foreground/85 leading-relaxed">
                    {linkedStandpunt.standpunt.standpunt}
                  </p>

                  <div className="pt-1">
                    <Button
                      asChild
                      size="sm"
                      className="w-full bg-accent text-accent-foreground hover:bg-accent/90 font-semibold text-xs uppercase tracking-wider flex items-center justify-center gap-2"
                    >
                      <Link
                        to={`/standpunten?hoofdstuk=${linkedStandpunt.hoofdstuk.nr}&standpunt=${linkedStandpunt.standpunt.nr}`}
                      >
                        <span>Bekijk meer over dit standpunt</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Carrousel met Meer Video's */}
            <div className="space-y-4">
              {/* Carrousel Header met shuffle & navigatieknoppen */}
              <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
                <div>
                  <h2 className="font-display text-xl font-bold flex items-center gap-2">
                    <VideoIcon className="w-5 h-5 text-accent" />
                    <span>Meer Video's</span>
                  </h2>
                  <p className="text-[11px] text-muted-foreground">
                    Willekeurige video&apos;s en explainers
                  </p>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {/* Shuffle knop */}
                  <button
                    type="button"
                    onClick={shuffleVideos}
                    title="Video's willekeurig husselen"
                    className="w-7 h-7 rounded-sm border border-border hover:border-accent text-muted-foreground hover:text-accent flex items-center justify-center transition-colors"
                    aria-label="Video's willekeurig husselen"
                  >
                    <Shuffle className="w-3.5 h-3.5" />
                  </button>

                  {totalCarouselPages > 1 && (
                    <>
                      {/* Vorige pagina */}
                      <button
                        type="button"
                        onClick={goToPrevCarousel}
                        title="Vorige video's"
                        className="w-7 h-7 rounded-sm border border-border hover:border-accent text-foreground hover:text-accent flex items-center justify-center transition-colors bg-secondary/30 hover:bg-secondary/70"
                        aria-label="Vorige video's"
                      >
                        <ChevronUp className="w-3.5 h-3.5" />
                      </button>

                      {/* Volgende pagina */}
                      <button
                        type="button"
                        onClick={goToNextCarousel}
                        title="Volgende video's"
                        className="w-7 h-7 rounded-sm border border-border hover:border-accent text-foreground hover:text-accent flex items-center justify-center transition-colors bg-secondary/30 hover:bg-secondary/70"
                        aria-label="Volgende video's"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

            {/* Lijst met willekeurige video's (verticale carrousel items) */}
            {shuffledVideos.length === 0 ? (
              <div className="bg-card border border-border rounded-lg p-6 text-center text-xs text-muted-foreground">
                Er zijn geen andere video's gevonden.
              </div>
            ) : (
              <div className="space-y-2.5">
                <div
                  key={carouselPage}
                  className="space-y-2.5 animate-fade-up"
                >
                  {visibleCarouselVideos.map((v) => {
                    const vSpeaker = getSpeakerForVideo(v);
                    const vSpeakerName = vSpeaker?.name || party.partyName || "Onafhankelijk Steenwijkerland";
                    const { displayTitle: vTitle } = formatVideoDisplayTitle(v, vSpeakerName);
                    const vPoster =
                      getVideoThumbnail(
                        v.videoUrl,
                        v.thumbnailUrl,
                        v.id,
                        v.isExplainer ? undefined : vSpeaker?.id
                      ) || `/api/videos/${v.id}/thumbnail.jpg`;

                    const vDate = v.date
                      ? new Date(v.date).toLocaleDateString("nl-NL", {
                          day: "numeric",
                          month: "short",
                        })
                      : "Recent";

                    return (
                      <Link
                        key={v.id}
                        to={`/video/${v.id}`}
                        onClick={(e) => {
                          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                            e.preventDefault();
                            navigateToVideo(v, {
                              autoPlay: false,
                              direction: "ltr",
                              label: v.isExplainer ? "Explainer laden" : "Video laden",
                            });
                          }
                        }}
                        className="group bg-card hover:bg-secondary/30 border border-border hover:border-accent/60 rounded-lg p-2.5 flex gap-3 items-stretch transition-all shadow-sm"
                        title={vTitle}
                      >
                        {/* Thumbnail met play-icoon overlay */}
                        <div className="aspect-video w-32 sm:w-36 rounded-md bg-black relative shrink-0 overflow-hidden">
                          <img
                            src={vPoster}
                            alt={vTitle}
                            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105 opacity-90 group-hover:opacity-100"
                            onError={(e) => {
                              (e.target as HTMLImageElement).src = "/assets/markt-steenwijk.jpg";
                            }}
                          />
                          <div className="absolute inset-0 bg-black/30 group-hover:bg-black/10 transition-colors flex items-center justify-center">
                            <div className="w-7 h-7 rounded-full bg-accent/90 text-accent-foreground flex items-center justify-center shadow group-hover:scale-110 transition-transform">
                              <Play className="w-3.5 h-3.5 fill-current translate-x-0.5" />
                            </div>
                          </div>
                          {(v.isExplainer || v.category) && (
                            <span className="absolute bottom-1 right-1 bg-black/80 backdrop-blur-sm text-accent text-[9px] font-semibold px-1 py-0.5 rounded">
                              {v.isExplainer ? "Explainer" : v.category}
                            </span>
                          )}
                        </div>

                        {/* Video metadata rechts */}
                        <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                          <div>
                            <h3 className="font-display font-semibold text-xs sm:text-sm text-foreground line-clamp-2 leading-snug group-hover:text-accent transition-colors">
                              {vTitle}
                            </h3>

                            {v.isExplainer ? (
                              <p className="text-[11px] text-muted-foreground mt-1 truncate flex items-center gap-1">
                                <VideoIcon className="w-2.5 h-2.5 text-accent shrink-0" />
                                <span className="font-medium text-foreground/80 truncate">
                                  Explainer{v.wijkSlug ? ` • ${v.wijkSlug.replace(/-/g, " ")}` : ""}
                                </span>
                              </p>
                            ) : vSpeaker ? (
                              <p className="text-[11px] text-muted-foreground mt-1 truncate flex items-center gap-1">
                                <User className="w-2.5 h-2.5 text-accent shrink-0" />
                                <span className="font-medium text-foreground/80 truncate">
                                  {vSpeaker.name}
                                </span>
                              </p>
                            ) : null}
                          </div>

                          <div className="flex items-center justify-between text-[10px] text-muted-foreground mt-1">
                            <span>{vDate}</span>
                            <span className="font-semibold text-accent group-hover:underline">
                              {v.isExplainer ? "Bekijk explainer →" : "Bekijk video →"}
                            </span>
                          </div>
                        </div>
                      </Link>
                    );
                  })}
                </div>

                {/* Carrousel paginering footer */}
                {totalCarouselPages > 1 && (
                  <div className="flex items-center justify-between pt-2 text-[11px] text-muted-foreground px-1 border-t border-border/50">
                    <span>
                      Pagina {carouselPage + 1} van {totalCarouselPages}
                    </span>

                    <div className="flex items-center gap-1">
                      {Array.from({ length: totalCarouselPages }).map((_, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setCarouselPage(idx)}
                          className={`transition-all rounded-full ${
                            idx === carouselPage
                              ? "w-4 h-1.5 bg-accent"
                              : "w-1.5 h-1.5 bg-muted-foreground/30 hover:bg-muted-foreground/60"
                          }`}
                          aria-label={`Ga naar pagina ${idx + 1}`}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            </div>
          </aside>
        </div>
      </motion.div>

      {/* Social Share Dialog */}
      <ShareDialog
        open={shareDialogOpen}
        onOpenChange={setShareDialogOpen}
        title={`${displayTitle} | ${party.partyName}`}
        description={
          currentVideo.description ||
          (isExplainer
            ? `Bekijk deze explainer van ${party.partyName} over ${cleanVideoTitle} in ${party.municipalityName}.`
            : `Bekijk hoe ${speaker?.name || party.partyName} spreekt over ‘${cleanVideoTitle}’ in de gemeenteraad van ${party.municipalityName}.`)
        }
        url={shareUrl}
        imageUrl={effectivePoster}
      />

      {/* Belafspraak Dialog */}
      {speaker && (
        <BelafspraakDialog
          open={belOpen}
          onOpenChange={setBelOpen}
          defaultRaadslid={`${speaker.name} — ${speaker.role}`}
        />
      )}
    </div>
  );
}
