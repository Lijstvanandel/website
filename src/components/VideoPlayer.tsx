import React, { useState, useEffect, useRef } from "react";
import { Play } from "lucide-react";
import { getVideoThumbnailFallbackUrl } from "@/lib/videoUtils";
import {
  createVideoEngagementController,
  deriveFallbackVideoId,
  type VideoEngagementController,
} from "@/lib/contentTracker";

interface VideoPlayerProps {
  url?: string;
  title?: string;
  className?: string;
  poster?: string;
  subtitleUrl?: string;
  hasBurnedSubtitles?: boolean;
  videoId?: string;
  memberId?: string;
  visitToken?: string;
  disableTracking?: boolean;
  autoPlay?: boolean;
  onEnded?: () => void;
  onPlayStart?: () => void;
  replaySignal?: number;
  endScreenOverlay?: React.ReactNode;
}

function parseVideoUrl(rawUrl?: string): {
  type: "youtube" | "vimeo" | "native" | "unknown";
  src: string;
} {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { type: "unknown", src: "" };
  }

  const url = rawUrl.trim();

  // YouTube match: standard watch, short URL, embed, or shorts
  const ytRegex = /(?:youtube\.com\/(?:[^/\n\s]+\/\S+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i;
  const ytMatch = url.match(ytRegex);
  if (ytMatch && ytMatch[1]) {
    return {
      type: "youtube",
      src: `https://www.youtube-nocookie.com/embed/${ytMatch[1]}?rel=0&modestbranding=1&enablejsapi=1`,
    };
  }

  // Vimeo match
  const vimeoRegex = /(?:vimeo\.com\/(?:video\/)?)([0-9]+)/i;
  const vimeoMatch = url.match(vimeoRegex);
  if (vimeoMatch && vimeoMatch[1]) {
    return {
      type: "vimeo",
      src: `https://player.vimeo.com/video/${vimeoMatch[1]}?api=1`,
    };
  }

  // Check for common video file extensions or local uploads
  const isVideoFile =
    url.startsWith("/uploads/") ||
    url.startsWith("/videos/") ||
    /\.(mp4|webm|ogg|mov|m4v)(\?.*)?$/i.test(url);

  if (isVideoFile || url.startsWith("http") || url.startsWith("/")) {
    return {
      type: "native",
      src: url,
    };
  }

  return { type: "unknown", src: url };
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  url,
  title = "Video",
  className = "",
  poster,
  subtitleUrl,
  hasBurnedSubtitles = false,
  videoId,
  memberId,
  visitToken,
  disableTracking = false,
  autoPlay = false,
  onEnded,
  onPlayStart,
  replaySignal = 0,
  endScreenOverlay,
}) => {
  const [isPlaying, setIsPlaying] = useState(Boolean(autoPlay));
  const [activePoster, setActivePoster] = useState<string | undefined>(poster);
  const [didFallback, setDidFallback] = useState(false);
  const [iframeNonce, setIframeNonce] = useState(0);
  const trackerRef = useRef<VideoEngagementController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const onEndedRef = useRef(onEnded);
  const onPlayStartRef = useRef(onPlayStart);
  const prevReplaySignalRef = useRef(replaySignal);

  onEndedRef.current = onEnded;
  onPlayStartRef.current = onPlayStart;

  const effectiveSubtitleUrl = hasBurnedSubtitles ? undefined : subtitleUrl;

  useEffect(() => {
    setActivePoster(poster);
    setDidFallback(false);
  }, [poster]);

  // Sync play state cleanly whenever video source or autoplay intent changes
  useEffect(() => {
    setIsPlaying(Boolean(autoPlay));
    setIframeNonce(0);
  }, [url, videoId, autoPlay]);

  const { type, src } = parseVideoUrl(url);
  const effectiveVideoId = videoId || deriveFallbackVideoId(url, title, memberId);

  // Handle explicit replay requests from end-screen overlay
  useEffect(() => {
    if (replaySignal === prevReplaySignalRef.current) return;
    prevReplaySignalRef.current = replaySignal;
    if (replaySignal <= 0) return;

    setIsPlaying(true);
    if (type === "native" && videoRef.current) {
      try {
        videoRef.current.currentTime = 0;
        const playPromise = videoRef.current.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {});
        }
      } catch {
        // ignore browser playback error
      }
    } else if (type === "youtube" || type === "vimeo") {
      setIframeNonce((n) => n + 1);
    }
    onPlayStartRef.current?.();
  }, [replaySignal, type]);

  // Listen to YouTube & Vimeo iframe postMessage events so end-screen & 10s autoplay also work on embeds
  useEffect(() => {
    if (!isPlaying || (type !== "youtube" && type !== "vimeo")) return;

    const handleMessage = (event: MessageEvent) => {
      const origin = String(event.origin || "");
      const isYoutubeOrigin =
        origin.includes("youtube.com") || origin.includes("youtube-nocookie.com");
      const isVimeoOrigin = origin.includes("vimeo.com");
      if (!isYoutubeOrigin && !isVimeoOrigin) return;

      let data: any = event.data;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      if (!data || typeof data !== "object") return;

      if (type === "youtube" && isYoutubeOrigin) {
        const playerState =
          data.event === "onStateChange"
            ? data.info
            : data.event === "infoDelivery" && data.info && typeof data.info === "object"
              ? data.info.playerState
              : undefined;
        if (playerState === 0) {
          trackerRef.current?.markEnded();
          onEndedRef.current?.();
        } else if (playerState === 1) {
          onPlayStartRef.current?.();
        }
      } else if (type === "vimeo" && isVimeoOrigin) {
        if (data.event === "finish" || data.event === "ended") {
          trackerRef.current?.markEnded();
          onEndedRef.current?.();
        } else if (data.event === "play") {
          onPlayStartRef.current?.();
        }
      }
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, [isPlaying, type]);

  // Deduplicate HTML5 textTracks so an embedded MP4 mov_text track and external WebVTT <track>
  // never render on top of each other (also fixes clips generated before `-sn` was enforced).
  useEffect(() => {
    if (!isPlaying || type !== "native") return;
    const videoEl = videoRef.current;
    if (!videoEl || !videoEl.textTracks) return;

    const syncTracks = () => {
      const tracks = videoEl.textTracks;
      if (!tracks || tracks.length === 0) return;

      if (hasBurnedSubtitles) {
        for (let i = 0; i < tracks.length; i++) {
          tracks[i].mode = "disabled";
        }
        return;
      }

      if (effectiveSubtitleUrl) {
        let preferredIdx = -1;
        for (let i = 0; i < tracks.length; i++) {
          if (tracks[i].label === "Nederlands (CC)") {
            preferredIdx = i;
            break;
          }
        }
        if (preferredIdx === -1) preferredIdx = tracks.length - 1;

        for (let i = 0; i < tracks.length; i++) {
          tracks[i].mode = i === preferredIdx ? "showing" : "disabled";
        }
      }
    };

    syncTracks();
    const textTracks = videoEl.textTracks;
    textTracks.addEventListener?.("addtrack", syncTracks);
    return () => {
      textTracks.removeEventListener?.("addtrack", syncTracks);
    };
  }, [isPlaying, type, effectiveSubtitleUrl, hasBurnedSubtitles]);

  // Start AVG-safe video engagement tracker once user initiates playback
  useEffect(() => {
    if (!isPlaying || disableTracking || !src) return;

    const controller = createVideoEngagementController({
      videoId: effectiveVideoId,
      title,
      memberId,
      visitToken,
      isEmbedPlayer: type === "youtube" || type === "vimeo",
    });
    trackerRef.current = controller;
    controller.markPlayStarted();

    return () => {
      controller.destroy();
      trackerRef.current = null;
    };
  }, [isPlaying, disableTracking, effectiveVideoId, title, memberId, visitToken, type, src]);

  if (!src) {
    return (
      <div className={`w-full h-full bg-black/60 flex flex-col items-center justify-center text-muted-foreground p-4 ${className}`}>
        <Play className="w-8 h-8 mb-2 opacity-40" />
        <span className="text-xs">Geen video beschikbaar</span>
      </div>
    );
  }

  // Ultra-lightweight click-to-play facade: eliminates 10MB+ video buffering overhead on page load
  if (!isPlaying) {
    const webpPoster =
      !didFallback &&
      activePoster &&
      !activePoster.startsWith("/api/") &&
      /\.(jpg|jpeg|png)(\?.*)?$/i.test(activePoster)
        ? activePoster.replace(/\.(jpg|jpeg|png)(\?.*)?$/i, ".webp$2")
        : undefined;

    const handlePosterError = (e: React.SyntheticEvent<HTMLImageElement>) => {
      const currentSrc = activePoster || (e.currentTarget && e.currentTarget.src) || "";
      if (videoId) {
        const nextSrc = getVideoThumbnailFallbackUrl(videoId, memberId, currentSrc);
        if (nextSrc && nextSrc !== currentSrc) {
          setDidFallback(true);
          setActivePoster(nextSrc);
          return;
        }
      }
      if (currentSrc && !currentSrc.includes("/assets/markt-steenwijk.jpg")) {
        setDidFallback(true);
        setActivePoster("/assets/markt-steenwijk.jpg");
      }
    };

    const startPlayback = () => {
      setIsPlaying(true);
      onPlayStartRef.current?.();
    };

    return (
      <div
        className={`relative w-full h-full bg-black overflow-hidden group cursor-pointer select-none ${className}`}
        onClick={startPlayback}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            startPlayback();
          }
        }}
        aria-label={`Speel video af: ${title}`}
      >
        {activePoster ? (
          <picture className="w-full h-full">
            {webpPoster && <source srcSet={webpPoster} type="image/webp" />}
            <img
              src={activePoster}
              alt={title}
              loading="lazy"
              decoding="async"
              width="640"
              height="360"
              onError={handlePosterError}
              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105 opacity-85 group-hover:opacity-100"
            />
          </picture>
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-neutral-900 to-black" />
        )}
        <div className="absolute inset-0 bg-black/30 group-hover:bg-black/10 transition-colors flex items-center justify-center">
          <div className="w-14 h-14 rounded-full bg-accent/90 text-accent-foreground group-hover:bg-accent group-hover:scale-110 transition-all flex items-center justify-center shadow-lg ring-4 ring-black/40">
            <Play className="w-6 h-6 ml-0.5 fill-current" />
          </div>
          {(subtitleUrl || hasBurnedSubtitles) && (
            <span
              className="absolute bottom-2.5 right-2.5 px-1.5 py-0.5 rounded bg-black/80 text-white text-[10px] font-bold tracking-wider border border-white/25"
              title="Nederlandse ondertiteling (CC) beschikbaar"
            >
              CC
            </span>
          )}
        </div>
      </div>
    );
  }

  if (type === "youtube" || type === "vimeo") {
    const originParam =
      type === "youtube" && typeof window !== "undefined"
        ? `&origin=${encodeURIComponent(window.location.origin)}`
        : "";
    const embedUrl = src.includes("?")
      ? `${src}&autoplay=1${originParam}`
      : `${src}?autoplay=1${originParam}`;

    const handleEmbedLoad = () => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      try {
        if (type === "youtube") {
          win.postMessage(JSON.stringify({ event: "listening", id: effectiveVideoId }), "*");
          win.postMessage(
            JSON.stringify({ event: "command", func: "addEventListener", args: ["onStateChange"] }),
            "*"
          );
        } else if (type === "vimeo") {
          win.postMessage(JSON.stringify({ method: "addEventListener", value: "finish" }), "*");
          win.postMessage(JSON.stringify({ method: "addEventListener", value: "play" }), "*");
        }
      } catch {
        // ignore cross-origin postMessage setup errors
      }
    };

    return (
      <div className={`relative w-full h-full bg-black overflow-hidden ${className}`}>
        <iframe
          key={`${embedUrl}_${iframeNonce}`}
          ref={iframeRef}
          src={embedUrl}
          title={title}
          onLoad={handleEmbedLoad}
          className="w-full h-full border-0 absolute inset-0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          autoFocus
        />
        {endScreenOverlay}
      </div>
    );
  }

  return (
    <div className={`relative w-full h-full bg-black overflow-hidden ${className}`}>
      <video
        ref={videoRef}
        src={src}
        controls
        autoPlay
        playsInline
        preload="auto"
        poster={poster}
        onLoadedMetadata={(e) => {
          const tracks = e.currentTarget.textTracks;
          if (!tracks || tracks.length === 0) return;
          if (hasBurnedSubtitles) {
            for (let i = 0; i < tracks.length; i++) {
              tracks[i].mode = "disabled";
            }
            return;
          }
          if (effectiveSubtitleUrl) {
            let preferredIdx = -1;
            for (let i = 0; i < tracks.length; i++) {
              if (tracks[i].label === "Nederlands (CC)") {
                preferredIdx = i;
                break;
              }
            }
            if (preferredIdx === -1) preferredIdx = tracks.length - 1;
            for (let i = 0; i < tracks.length; i++) {
              tracks[i].mode = i === preferredIdx ? "showing" : "disabled";
            }
          }
        }}
        onPlay={() => {
          trackerRef.current?.markPlayingState(true);
          onPlayStartRef.current?.();
        }}
        onPause={() => trackerRef.current?.markPlayingState(false)}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          trackerRef.current?.reportPlaybackProgress(el.currentTime, el.duration);
        }}
        onEnded={() => {
          trackerRef.current?.markEnded();
          onEndedRef.current?.();
        }}
        className="w-full h-full object-cover"
      >
        {effectiveSubtitleUrl && (
          <track
            kind="subtitles"
            src={effectiveSubtitleUrl}
            srcLang="nl"
            label="Nederlands (CC)"
            default
          />
        )}
        <p className="text-xs text-white p-4">
          Uw browser ondersteunt deze video niet.{" "}
          <a href={src} target="_blank" rel="noopener noreferrer" className="underline text-accent">
            Klik hier om direct te bekijken
          </a>
        </p>
      </video>
      {endScreenOverlay}
    </div>
  );
};

export default VideoPlayer;
