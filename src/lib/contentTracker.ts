/**
 * AVG-compliant (cookie-free, zero-PII, zero-localStorage) client engagement tracker
 * for videos and news articles.
 *
 * - Stores NOTHING in cookies, localStorage, or sessionStorage.
 * - Uses only an ephemeral in-memory random visit token per page/player view.
 * - Automatically respects Do-Not-Track (DNT) and Global Privacy Control (GPC).
 * - Automatically skips internal /admin and /raadspaneel pages so previews never skew metrics.
 * - Counts only active visible seconds (pauses when tab is hidden or visitor is idle).
 */

export type TrackedContentType = "video" | "article";

export interface EngagementBeaconPayload {
  contentType: TrackedContentType;
  contentId: string;
  visitToken: string;
  title?: string;
  memberId?: string;
  dwellSeconds?: number;
  watchSeconds?: number;
  durationSeconds?: number;
  progressPct?: number;
}

export function shouldSkipPrivacyTracking(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return true;

  // Respect Do-Not-Track and Global Privacy Control (AVG / ePrivacy)
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  const win = window as Window & { doNotTrack?: string };
  if (
    nav.doNotTrack === "1" ||
    win.doNotTrack === "1" ||
    nav.msDoNotTrack === "1" ||
    nav.globalPrivacyControl === true
  ) {
    return true;
  }

  // Never track admin/internal previews
  const pathname = window.location?.pathname || "";
  if (pathname.startsWith("/admin") || pathname.startsWith("/raadspaneel")) {
    return true;
  }

  return false;
}

export function createEphemeralVisitToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function deriveFallbackVideoId(url?: string, title?: string, memberId?: string): string {
  const cleanSrc = String(url || "").trim().split("?")[0];
  const base = cleanSrc
    ? cleanSrc.split("/").filter(Boolean).pop() || cleanSrc
    : String(title || "video");
  const slug = base
    .toLowerCase()
    .replace(/\.(mp4|webm|ogg|mov|m4v)$/i, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const prefix = memberId ? `vid-${memberId}-` : "vid-";
  return `${prefix}${slug || "item"}`;
}

export function sendEngagementBeacon(
  payload: EngagementBeaconPayload,
  useBeaconPrefer = false
): void {
  if (shouldSkipPrivacyTracking()) return;
  if (!payload.contentId || !payload.visitToken) return;

  const bodyStr = JSON.stringify(payload);
  const endpoint = "/api/analytics/engagement";

  try {
    if (useBeaconPrefer && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([bodyStr], { type: "text/plain;charset=UTF-8" });
      if (navigator.sendBeacon(endpoint, blob)) {
        return;
      }
    }
  } catch {
    // Fallback to keepalive fetch
  }

  try {
    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyStr,
      keepalive: true,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    }).catch(() => {});
  } catch {
    // Ignore silently — analytics must never break UX
  }
}

/**
 * Tracks active visible reading time and scroll depth on a news article.
 * Returns a cleanup function that flushes the final beacon on unmount.
 */
export function startArticleEngagementTracker(opts: {
  articleId: string;
  title?: string;
}): () => void {
  if (shouldSkipPrivacyTracking() || !opts.articleId) {
    return () => {};
  }

  const visitToken = createEphemeralVisitToken();
  let activeDwellSeconds = 0;
  let maxScrollPct = 0;
  let lastTickMs = Date.now();
  let lastActivityMs = Date.now();
  let lastSentDwell = -1;
  let lastSentScroll = -1;
  let stopped = false;

  const IDLE_THRESHOLD_MS = 60_000; // Pause counting after 60s of zero interaction

  const computeScrollPct = () => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const docEl = document.documentElement;
    const scrollTop = window.scrollY || docEl.scrollTop || 0;
    const scrollable = Math.max(1, docEl.scrollHeight - window.innerHeight);
    const pct = Math.min(100, Math.max(0, Math.round(((scrollTop + window.innerHeight * 0.25) / (scrollable + window.innerHeight * 0.25)) * 100)));
    if (pct > maxScrollPct) {
      maxScrollPct = pct;
    }
  };

  const markActivity = () => {
    lastActivityMs = Date.now();
  };

  const accumulateActiveTime = () => {
    const now = Date.now();
    const deltaMs = now - lastTickMs;
    lastTickMs = now;
    if (
      document.visibilityState === "visible" &&
      now - lastActivityMs <= IDLE_THRESHOLD_MS &&
      deltaMs > 0 &&
      deltaMs < 30_000
    ) {
      activeDwellSeconds += deltaMs / 1000;
    }
  };

  const flush = (useBeacon = false, force = false) => {
    accumulateActiveTime();
    computeScrollPct();
    const roundedDwell = Math.round(activeDwellSeconds);
    if (!force && roundedDwell === lastSentDwell && maxScrollPct === lastSentScroll) {
      return;
    }
    lastSentDwell = roundedDwell;
    lastSentScroll = maxScrollPct;

    sendEngagementBeacon(
      {
        contentType: "article",
        contentId: opts.articleId,
        visitToken,
        title: opts.title,
        dwellSeconds: roundedDwell,
        progressPct: maxScrollPct,
      },
      useBeacon
    );
  };

  // Record initial visit immediately
  computeScrollPct();
  flush(false, true);

  const tickInterval = window.setInterval(() => {
    if (!stopped) accumulateActiveTime();
  }, 1000);

  const heartbeatInterval = window.setInterval(() => {
    if (!stopped && document.visibilityState === "visible") {
      flush(false, false);
    }
  }, 15_000);

  const onScroll = () => {
    markActivity();
    computeScrollPct();
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      flush(true, false);
    } else {
      lastTickMs = Date.now();
      markActivity();
    }
  };

  const onPageHide = () => {
    flush(true, true);
  };

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("mousemove", markActivity, { passive: true });
  window.addEventListener("keydown", markActivity, { passive: true });
  window.addEventListener("touchstart", markActivity, { passive: true });
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onPageHide);

  return () => {
    stopped = true;
    window.clearInterval(tickInterval);
    window.clearInterval(heartbeatInterval);
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("mousemove", markActivity);
    window.removeEventListener("keydown", markActivity);
    window.removeEventListener("touchstart", markActivity);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", onPageHide);
    flush(true, true);
  };
}

export interface VideoEngagementController {
  visitToken: string;
  markPlayStarted: () => void;
  markPlayingState: (isPlaying: boolean) => void;
  reportPlaybackProgress: (currentTimeSec: number, durationSec: number) => void;
  markEnded: () => void;
  flush: (useBeacon?: boolean, force?: boolean) => void;
  destroy: () => void;
}

/**
 * Tracks video unique visitors, active page/player dwell time, actual watch seconds,
 * and video retention progress (25/50/75/100%).
 * Supports sharing a `visitToken` between a video detail page and its embedded VideoPlayer
 * so page visit + playback count as one cohesive visit.
 */
export function createVideoEngagementController(opts: {
  videoId: string;
  title?: string;
  memberId?: string;
  visitToken?: string;
  countPageDwell?: boolean;
  isEmbedPlayer?: boolean;
}): VideoEngagementController {
  const visitToken = opts.visitToken || createEphemeralVisitToken();
  const disabled = shouldSkipPrivacyTracking() || !opts.videoId;

  let dwellSeconds = 0;
  let watchSeconds = 0;
  let durationSeconds = 0;
  let maxProgressPct = 0;
  let playing = false;
  let embedPlaying = false;
  let hasStarted = Boolean(opts.countPageDwell);
  let lastTickMs = Date.now();
  let lastSentKey = "";
  let destroyed = false;

  const tick = () => {
    if (disabled || destroyed) return;
    const now = Date.now();
    const deltaMs = now - lastTickMs;
    lastTickMs = now;

    if (document.visibilityState !== "visible" || deltaMs <= 0 || deltaMs >= 30_000) {
      return;
    }

    const deltaSec = deltaMs / 1000;
    if (opts.countPageDwell || playing || embedPlaying) {
      dwellSeconds += deltaSec;
    }
    if (playing || embedPlaying) {
      watchSeconds += deltaSec;
    }
  };

  const flush = (useBeacon = false, force = false) => {
    if (disabled || !hasStarted) return;
    tick();
    const roundedDwell = Math.round(Math.max(dwellSeconds, watchSeconds));
    const roundedWatch = Math.round(watchSeconds);
    const roundedDur = Math.round(durationSeconds);
    const roundedPct = Math.round(maxProgressPct);
    const key = `${roundedDwell}|${roundedWatch}|${roundedPct}`;
    if (!force && key === lastSentKey) return;
    lastSentKey = key;

    sendEngagementBeacon(
      {
        contentType: "video",
        contentId: opts.videoId,
        visitToken,
        title: opts.title,
        memberId: opts.memberId,
        dwellSeconds: roundedDwell,
        watchSeconds: roundedWatch,
        durationSeconds: roundedDur,
        progressPct: roundedPct,
      },
      useBeacon
    );
  };

  const tickInterval = !disabled
    ? window.setInterval(() => {
        tick();
      }, 1000)
    : null;

  const heartbeatInterval = !disabled
    ? window.setInterval(() => {
        if (!destroyed && hasStarted && document.visibilityState === "visible") {
          flush(false, false);
        }
      }, 12_000)
    : null;

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      flush(true, false);
    } else {
      lastTickMs = Date.now();
    }
  };

  const onPageHide = () => {
    flush(true, true);
  };

  if (!disabled) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    if (opts.countPageDwell) {
      flush(false, true);
    }
  }

  return {
    visitToken,
    markPlayStarted: () => {
      if (disabled || destroyed) return;
      hasStarted = true;
      lastTickMs = Date.now();
      if (opts.isEmbedPlayer) {
        embedPlaying = true;
      } else {
        playing = true;
      }
      flush(false, true);
    },
    markPlayingState: (isNowPlaying: boolean) => {
      if (disabled || destroyed) return;
      tick();
      playing = isNowPlaying;
      if (isNowPlaying) {
        hasStarted = true;
        flush(false, false);
      } else {
        flush(false, false);
      }
    },
    reportPlaybackProgress: (currentTimeSec: number, durSec: number) => {
      if (disabled || destroyed) return;
      if (Number.isFinite(durSec) && durSec > 0) {
        durationSeconds = durSec;
        const pct = Math.min(100, Math.max(0, (currentTimeSec / durSec) * 100));
        if (pct > maxProgressPct) {
          const prevMilestone = Math.floor(maxProgressPct / 25);
          maxProgressPct = pct;
          const nextMilestone = Math.floor(maxProgressPct / 25);
          if (nextMilestone > prevMilestone) {
            flush(false, true);
          }
        }
      }
    },
    markEnded: () => {
      if (disabled || destroyed) return;
      tick();
      playing = false;
      embedPlaying = false;
      maxProgressPct = 100;
      flush(false, true);
    },
    flush,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (tickInterval !== null) window.clearInterval(tickInterval);
      if (heartbeatInterval !== null) window.clearInterval(heartbeatInterval);
      if (!disabled) {
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("pagehide", onPageHide);
        flush(true, true);
      }
    },
  };
}
